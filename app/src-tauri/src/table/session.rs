//! Bounded table session manager, file opening, and formula-safe atomic write-back.

use super::csv_engine::{self, index_csv_file, serialize_csv_bytes};
use super::query::ActiveQuery;
use super::sheet::{SheetBacking, TableSheet};
use super::types::{
    TableFormat, TableMutateResult, TableMutation, TableOpenInfo, TableQueryResult, TableQuerySpec,
    TableReadOnlyReason, TableSaveAsOptions, TableSaveResult, TableSaveScope, TableWindowResult,
    MAX_SESSIONS,
};
use super::xlsx_engine::{read_excel_workbook, serialize_xlsx_bytes, ExcelCell};
use crate::{atomic_write_bytes, canonicalize_lossy, ensure_parent_dir_for_write};
#[cfg(test)]
use crate::{check_grant, Grants};
use std::borrow::Cow;
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex};

pub(super) struct TableSession {
    pub(super) id: String,
    pub(super) path: PathBuf,
    pub(super) format: TableFormat,
    pub(super) delimiter: Option<u8>,
    pub(super) has_bom: bool,
    pub(super) read_only: bool,
    pub(super) read_only_reason: Option<TableReadOnlyReason>,
    pub(super) has_formulas: bool,
    pub(super) formula_count: usize,
    pub(super) dirty: bool,
    pub(super) sheets: Vec<TableSheet>,
}

impl TableSession {
    pub(super) fn open_info(&self) -> TableOpenInfo {
        TableOpenInfo {
            session_id: self.id.clone(),
            path: self.path.to_string_lossy().into_owned(),
            format: self.format,
            delimiter: self.delimiter.map(|b| (b as char).to_string()),
            has_bom: self.has_bom,
            read_only: self.read_only,
            read_only_reason: self.read_only_reason,
            has_formulas: self.has_formulas,
            formula_count: self.formula_count,
            dirty: self.dirty,
            sheets: self
                .sheets
                .iter()
                .enumerate()
                .map(|(i, s)| s.meta(i))
                .collect(),
        }
    }
}

pub(super) struct TableManagerInner {
    pub(super) next_id: AtomicU64,
    pub(super) sessions: Mutex<HashMap<String, Arc<Mutex<TableSession>>>>,
    pub(super) order: Mutex<VecDeque<String>>,
}

impl TableManagerInner {
    pub(super) fn new() -> Self {
        Self {
            next_id: AtomicU64::new(1),
            sessions: Mutex::new(HashMap::new()),
            order: Mutex::new(VecDeque::new()),
        }
    }

    pub(super) fn next_session_id(&self) -> String {
        let seq = self.next_id.fetch_add(1, AtomicOrdering::Relaxed);
        format!("tbl-{seq}")
    }

    pub(super) fn get(&self, session_id: &str) -> Result<Arc<Mutex<TableSession>>, String> {
        let map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        map.get(session_id)
            .cloned()
            .ok_or_else(|| format!("TABLE_NOT_FOUND: session '{session_id}'"))
    }

    pub(super) fn insert(&self, session: TableSession) -> TableOpenInfo {
        let info = session.open_info();
        let id = session.id.clone();
        let mut map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let mut order = self.order.lock().unwrap_or_else(|e| e.into_inner());
        while map.len() >= MAX_SESSIONS {
            if let Some(oldest) = order.pop_front() {
                map.remove(&oldest);
            } else {
                break;
            }
        }
        map.insert(id.clone(), Arc::new(Mutex::new(session)));
        order.push_back(id);
        info
    }

    pub(super) fn close(&self, session_id: &str) -> bool {
        let mut map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let mut order = self.order.lock().unwrap_or_else(|e| e.into_inner());
        order.retain(|id| id != session_id);
        map.remove(session_id).is_some()
    }

    pub(super) fn open_path(&self, path: PathBuf) -> Result<TableOpenInfo, String> {
        let format = TableFormat::from_path(&path)?;
        let id = self.next_session_id();

        let session = match format {
            TableFormat::Csv | TableFormat::Tsv => {
                let indexed = index_csv_file(&path)?;
                let sheet_name = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Sheet1")
                    .to_string();
                let read_only = indexed.read_only;
                let read_only_reason = if read_only {
                    Some(TableReadOnlyReason::LargeFileReadOnly)
                } else {
                    None
                };
                let delimiter = Some(indexed.delimiter);
                let has_bom = indexed.has_bom;
                TableSession {
                    id,
                    path,
                    format,
                    delimiter,
                    has_bom,
                    read_only,
                    read_only_reason,
                    has_formulas: false,
                    formula_count: 0,
                    dirty: false,
                    sheets: vec![TableSheet {
                        name: sheet_name,
                        has_formulas: false,
                        formula_count: 0,
                        backing: SheetBacking::StreamingCsv(indexed),
                        query: ActiveQuery::default(),
                    }],
                }
            }
            TableFormat::Xlsx | TableFormat::Xls | TableFormat::Ods => {
                let wb = read_excel_workbook(&path)?;
                let read_only = !matches!(format, TableFormat::Xlsx);
                let read_only_reason = if read_only {
                    Some(TableReadOnlyReason::FormatReadOnly)
                } else {
                    None
                };
                let sheets = wb
                    .sheets
                    .into_iter()
                    .map(|s| TableSheet {
                        name: s.name,
                        has_formulas: s.has_formulas,
                        formula_count: s.formula_count,
                        backing: SheetBacking::Excel {
                            rows: s.rows,
                            col_count: s.col_count,
                        },
                        query: ActiveQuery::default(),
                    })
                    .collect();
                TableSession {
                    id,
                    path,
                    format,
                    delimiter: None,
                    has_bom: false,
                    read_only,
                    read_only_reason,
                    has_formulas: wb.has_formulas,
                    formula_count: wb.formula_count,
                    dirty: false,
                    sheets,
                }
            }
        };

        Ok(self.insert(session))
    }

    pub(super) fn read_window(
        &self,
        session_id: &str,
        sheet_index: usize,
        row_offset: usize,
        row_limit: usize,
        col_offset: usize,
        col_limit: usize,
    ) -> Result<TableWindowResult, String> {
        let sess_arc = self.get(session_id)?;
        let sess = sess_arc.lock().unwrap_or_else(|e| e.into_inner());
        let sheet = sess
            .sheets
            .get(sheet_index)
            .ok_or_else(|| format!("TABLE_SHEET_OUT_OF_RANGE: {sheet_index}"))?;
        sheet.read_window(sheet_index, row_offset, row_limit, col_offset, col_limit)
    }

    pub(super) fn query(
        &self,
        session_id: &str,
        spec: TableQuerySpec,
    ) -> Result<TableQueryResult, String> {
        let sess_arc = self.get(session_id)?;
        let mut sess = sess_arc.lock().unwrap_or_else(|e| e.into_inner());
        let sheet = sess
            .sheets
            .get_mut(spec.sheet_index)
            .ok_or_else(|| format!("TABLE_SHEET_OUT_OF_RANGE: {}", spec.sheet_index))?;
        sheet.apply_query(spec.sort, spec.filters, spec.preserve_header_row)?;
        let window = sheet.read_window(
            spec.sheet_index,
            spec.row_offset,
            spec.row_limit,
            spec.col_offset,
            spec.col_limit,
        )?;
        Ok(TableQueryResult {
            sheet_index: spec.sheet_index,
            matched_rows: window.total_rows,
            raw_row_count: window.raw_row_count,
            window,
        })
    }

    pub(super) fn mutate(
        &self,
        session_id: &str,
        mutation: TableMutation,
    ) -> Result<TableMutateResult, String> {
        let sess_arc = self.get(session_id)?;
        let mut sess = sess_arc.lock().unwrap_or_else(|e| e.into_inner());
        if sess.read_only {
            return Err("TABLE_READ_ONLY: table is open in read-only mode".to_string());
        }

        let sheet_index = match &mutation {
            TableMutation::SetCell { sheet_index, .. }
            | TableMutation::InsertRow { sheet_index, .. }
            | TableMutation::DeleteRow { sheet_index, .. }
            | TableMutation::InsertCol { sheet_index, .. }
            | TableMutation::DeleteCol { sheet_index, .. } => *sheet_index,
        };

        let sheet = sess
            .sheets
            .get_mut(sheet_index)
            .ok_or_else(|| format!("TABLE_SHEET_OUT_OF_RANGE: {sheet_index}"))?;

        match mutation {
            TableMutation::SetCell {
                row, col, value, ..
            } => {
                if value.len() > csv_engine::MAX_CELL_BYTES {
                    return Err(format!(
                        "CSV_LIMIT_EXCEEDED: cell value exceeds {} byte limit",
                        csv_engine::MAX_CELL_BYTES
                    ));
                }
                sheet.set_cell(row, col, value)?;
            }
            TableMutation::InsertRow { at, .. } => {
                sheet.insert_row(at)?;
            }
            TableMutation::DeleteRow { at, .. } => {
                sheet.delete_row(at)?;
            }
            TableMutation::InsertCol { at, .. } => {
                sheet.insert_col(at)?;
            }
            TableMutation::DeleteCol { at, .. } => {
                sheet.delete_col(at)?;
            }
        }

        sheet.refresh_active_query()?;
        let meta = sheet.meta(sheet_index);
        let filtered_row_count = sheet.visible_row_count();
        sess.dirty = true;

        Ok(TableMutateResult {
            sheet: meta,
            filtered_row_count,
            dirty: sess.dirty,
        })
    }

    pub(super) fn session_path(&self, session_id: &str) -> Result<String, String> {
        let sess_arc = self.get(session_id)?;
        let sess = sess_arc.lock().unwrap_or_else(|e| e.into_inner());
        Ok(sess.path.to_string_lossy().into_owned())
    }

    #[cfg(test)]
    pub(super) fn save_in_place(
        &self,
        session_id: &str,
        grants: &Grants,
    ) -> Result<TableSaveResult, String> {
        let path_str = self.session_path(session_id)?;
        let granted_path = check_grant(grants, &path_str)?;
        self.save_in_place_granted(session_id, granted_path)
    }

    pub(super) fn save_in_place_granted(
        &self,
        session_id: &str,
        granted_path: PathBuf,
    ) -> Result<TableSaveResult, String> {
        let sess_arc = self.get(session_id)?;
        let mut sess = sess_arc.lock().unwrap_or_else(|e| e.into_inner());

        if sess.read_only {
            return Err("TABLE_READ_ONLY: table is open in read-only mode".to_string());
        }

        // ADR 0019 (1A) HARD REDLINE: never silently overwrite a formula-bearing `.xlsx`.
        if sess.format == TableFormat::Xlsx && sess.has_formulas {
            return Err(format!(
                "FORMULA_OVERWRITE_BLOCKED: workbook contains {} formula cell(s); use table_save_as to export evaluated values without overwriting the original file",
                sess.formula_count
            ));
        }

        let bytes = match sess.format {
            TableFormat::Csv | TableFormat::Tsv => {
                let sheet = sess
                    .sheets
                    .first()
                    .ok_or_else(|| "TABLE_EMPTY: no sheet to save".to_string())?;
                let rows = sheet.export_rows()?;
                let delim = sess
                    .delimiter
                    .unwrap_or(if sess.format == TableFormat::Tsv {
                        b'\t'
                    } else {
                        b','
                    });
                serialize_csv_bytes(&rows, delim, sess.has_bom)?
            }
            TableFormat::Xlsx => {
                let exported: Vec<(String, Cow<'_, [Vec<ExcelCell>]>)> = sess
                    .sheets
                    .iter()
                    .map(|s| s.export_excel_rows().map(|r| (s.name.clone(), r)))
                    .collect::<Result<_, _>>()?;
                let refs: Vec<(String, &[Vec<ExcelCell>])> = exported
                    .iter()
                    .map(|(n, r)| (n.clone(), r.as_ref()))
                    .collect();
                serialize_xlsx_bytes(&refs)?
            }
            TableFormat::Xls | TableFormat::Ods => {
                return Err(
                    "TABLE_READ_ONLY: saving in place is only supported for .csv, .tsv, and pure-data .xlsx"
                        .to_string(),
                );
            }
        };

        ensure_parent_dir_for_write(&granted_path)?;
        atomic_write_bytes(&granted_path, &bytes, None)?;
        sess.dirty = false;

        Ok(TableSaveResult {
            path: granted_path.to_string_lossy().into_owned(),
            format: sess.format,
            bytes_written: bytes.len(),
            dirty: sess.dirty,
        })
    }

    #[cfg(test)]
    pub(super) fn save_as(
        &self,
        session_id: &str,
        dest_path: &str,
        opts: TableSaveAsOptions,
        grants: &Grants,
    ) -> Result<TableSaveResult, String> {
        let granted_dest = check_grant(grants, dest_path)?;
        self.save_as_granted(session_id, granted_dest, opts)
    }

    pub(super) fn save_as_granted(
        &self,
        session_id: &str,
        granted_dest: PathBuf,
        opts: TableSaveAsOptions,
    ) -> Result<TableSaveResult, String> {
        let sess_arc = self.get(session_id)?;
        let sess = sess_arc.lock().unwrap_or_else(|e| e.into_inner());

        let target_format = match opts.format {
            Some(f) => f,
            None => TableFormat::from_path(&granted_dest)?,
        };

        if matches!(target_format, TableFormat::Xls | TableFormat::Ods) {
            return Err(format!(
                "TABLE_UNSUPPORTED_EXPORT_FORMAT: cannot write {:?}; choose .xlsx, .csv, or .tsv",
                target_format
            ));
        }

        // ADR 0019 (1A): even via `table_save_as`, refuse overwriting the
        // formula-bearing source `.xlsx` in place unless explicitly opted in.
        if sess.has_formulas && !opts.allow_strip_formulas {
            let src_canon = canonicalize_lossy(&sess.path);
            let dst_canon = canonicalize_lossy(&granted_dest);
            if src_canon == dst_canon {
                return Err(format!(
                    "FORMULA_OVERWRITE_BLOCKED: destination equals formula-bearing source workbook ({} formula cell(s)); pick a new path or pass allowStripFormulas: true",
                    sess.formula_count
                ));
            }
        }

        let bytes = match target_format {
            TableFormat::Csv | TableFormat::Tsv => {
                let sheet_idx = opts.sheet_index.unwrap_or(0);
                let sheet = sess
                    .sheets
                    .get(sheet_idx)
                    .ok_or_else(|| format!("TABLE_SHEET_OUT_OF_RANGE: {sheet_idx}"))?;
                let rows = sheet.export_rows()?;
                let delim = if target_format == TableFormat::Tsv {
                    b'\t'
                } else {
                    b','
                };
                serialize_csv_bytes(&rows, delim, false)?
            }
            TableFormat::Xlsx => {
                let indices: Vec<usize> = match opts.scope {
                    TableSaveScope::AllSheets => (0..sess.sheets.len()).collect(),
                    TableSaveScope::ActiveSheet => {
                        let idx = opts.sheet_index.unwrap_or(0);
                        if idx >= sess.sheets.len() {
                            return Err(format!("TABLE_SHEET_OUT_OF_RANGE: {idx}"));
                        }
                        vec![idx]
                    }
                };
                let mut exported: Vec<(String, Cow<'_, [Vec<ExcelCell>]>)> =
                    Vec::with_capacity(indices.len());
                for idx in indices {
                    let s = &sess.sheets[idx];
                    exported.push((s.name.clone(), s.export_excel_rows()?));
                }
                let refs: Vec<(String, &[Vec<ExcelCell>])> = exported
                    .iter()
                    .map(|(n, r)| (n.clone(), r.as_ref()))
                    .collect();
                serialize_xlsx_bytes(&refs)?
            }
            TableFormat::Xls | TableFormat::Ods => unreachable!(),
        };

        ensure_parent_dir_for_write(&granted_dest)?;
        atomic_write_bytes(&granted_dest, &bytes, None)?;

        Ok(TableSaveResult {
            path: granted_dest.to_string_lossy().into_owned(),
            format: target_format,
            bytes_written: bytes.len(),
            dirty: sess.dirty,
        })
    }
}

/// Tauri managed state holding bounded table sessions.
pub struct TableSessionManager {
    pub(super) inner: Arc<TableManagerInner>,
}

impl Default for TableSessionManager {
    fn default() -> Self {
        Self::new()
    }
}

impl TableSessionManager {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(TableManagerInner::new()),
        }
    }
}
