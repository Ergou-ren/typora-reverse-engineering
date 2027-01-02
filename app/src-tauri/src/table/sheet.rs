//! Per-sheet backing storage (streaming CSV, in-memory CSV, Excel/ODS), queries, and mutations.

use super::csv_engine::CsvIndexedFile;
use super::query::{
    compare_sort_keys, matches_byte_record, matches_excel_row, matches_string_row,
    slice_excel_row_cols, slice_row_cols, ActiveQuery, SortKey,
};
use super::types::{
    TableFilterOp, TableFilterSpec, TableSheetMeta, TableSortSpec, TableWindowResult,
    MAX_WINDOW_COLS, MAX_WINDOW_ROWS,
};
use super::xlsx_engine::ExcelCell;
use std::borrow::Cow;
use std::cmp::Ordering;

pub(super) enum SheetBacking {
    /// Unedited CSV/TSV backed by sparse byte-offset index on disk.
    StreamingCsv(CsvIndexedFile),
    /// In-memory CSV/TSV grid (materialized on first mutation).
    InMemoryCsv {
        rows: Vec<Vec<String>>,
        col_count: usize,
    },
    /// In-memory Excel/ODS grid preserving native cell values and types.
    Excel {
        rows: Vec<Vec<ExcelCell>>,
        col_count: usize,
    },
}

pub(super) struct TableSheet {
    pub(super) name: String,
    pub(super) has_formulas: bool,
    pub(super) formula_count: usize,
    pub(super) backing: SheetBacking,
    pub(super) query: ActiveQuery,
}

impl TableSheet {
    pub(super) fn raw_row_count(&self) -> usize {
        match &self.backing {
            SheetBacking::StreamingCsv(csv) => csv.total_rows,
            SheetBacking::InMemoryCsv { rows, .. } => rows.len(),
            SheetBacking::Excel { rows, .. } => rows.len(),
        }
    }

    pub(super) fn col_count(&self) -> usize {
        match &self.backing {
            SheetBacking::StreamingCsv(csv) => csv.total_cols,
            SheetBacking::InMemoryCsv { col_count, .. } => *col_count,
            SheetBacking::Excel { col_count, .. } => *col_count,
        }
    }

    pub(super) fn visible_row_count(&self) -> usize {
        match &self.query.view_rows {
            Some(v) => v.len(),
            None => self.raw_row_count(),
        }
    }

    pub(super) fn meta(&self, index: usize) -> TableSheetMeta {
        TableSheetMeta {
            index,
            name: self.name.clone(),
            row_count: self.raw_row_count(),
            col_count: self.col_count(),
            has_formulas: self.has_formulas,
            formula_count: self.formula_count,
        }
    }

    pub(super) fn materialize_csv_if_needed(&mut self) -> Result<(), String> {
        if let SheetBacking::StreamingCsv(csv) = &self.backing {
            let rows = csv.load_all_rows()?;
            let col_count = csv.total_cols;
            self.backing = SheetBacking::InMemoryCsv { rows, col_count };
        }
        Ok(())
    }

    pub(super) fn recompute_col_count(&mut self) {
        match &mut self.backing {
            SheetBacking::InMemoryCsv { rows, col_count } => {
                *col_count = rows.iter().map(Vec::len).max().unwrap_or(0);
            }
            SheetBacking::Excel { rows, col_count } => {
                *col_count = rows.iter().map(Vec::len).max().unwrap_or(0);
            }
            SheetBacking::StreamingCsv(_) => {}
        }
    }

    pub(super) fn set_cell(&mut self, row: usize, col: usize, value: String) -> Result<(), String> {
        self.materialize_csv_if_needed()?;
        match &mut self.backing {
            SheetBacking::InMemoryCsv { rows, .. } => {
                if row >= rows.len() {
                    return Err(format!("TABLE_ROW_OUT_OF_RANGE: {row}"));
                }
                if col >= 16_384 {
                    return Err(format!("TABLE_COL_OUT_OF_RANGE: {col}"));
                }
                let target_row = &mut rows[row];
                if col >= target_row.len() {
                    target_row.resize(col + 1, String::new());
                }
                target_row[col] = value;
            }
            SheetBacking::Excel { rows, .. } => {
                if row >= rows.len() {
                    return Err(format!("TABLE_ROW_OUT_OF_RANGE: {row}"));
                }
                if col >= 16_384 {
                    return Err(format!("TABLE_COL_OUT_OF_RANGE: {col}"));
                }
                let target_row = &mut rows[row];
                if col >= target_row.len() {
                    target_row.resize(col + 1, ExcelCell::Empty);
                }
                if target_row[col].display_text() != value {
                    target_row[col] = ExcelCell::from_edited(value);
                }
            }
            SheetBacking::StreamingCsv(_) => unreachable!(),
        }
        self.recompute_col_count();
        Ok(())
    }

    pub(super) fn insert_row(&mut self, at: usize) -> Result<(), String> {
        let col_count = self.col_count();
        self.materialize_csv_if_needed()?;
        match &mut self.backing {
            SheetBacking::InMemoryCsv { rows, .. } => {
                let pos = at.min(rows.len());
                rows.insert(pos, vec![String::new(); col_count]);
            }
            SheetBacking::Excel { rows, .. } => {
                let pos = at.min(rows.len());
                rows.insert(pos, vec![ExcelCell::Empty; col_count]);
            }
            SheetBacking::StreamingCsv(_) => unreachable!(),
        }
        self.recompute_col_count();
        Ok(())
    }

    pub(super) fn delete_row(&mut self, at: usize) -> Result<(), String> {
        self.materialize_csv_if_needed()?;
        match &mut self.backing {
            SheetBacking::InMemoryCsv { rows, .. } => {
                if at >= rows.len() {
                    return Err(format!("TABLE_ROW_OUT_OF_RANGE: {at}"));
                }
                rows.remove(at);
            }
            SheetBacking::Excel { rows, .. } => {
                if at >= rows.len() {
                    return Err(format!("TABLE_ROW_OUT_OF_RANGE: {at}"));
                }
                rows.remove(at);
            }
            SheetBacking::StreamingCsv(_) => unreachable!(),
        }
        self.recompute_col_count();
        Ok(())
    }

    pub(super) fn insert_col(&mut self, at: usize) -> Result<(), String> {
        self.materialize_csv_if_needed()?;
        match &mut self.backing {
            SheetBacking::InMemoryCsv { rows, .. } => {
                for row in rows.iter_mut() {
                    let pos = at.min(row.len());
                    if pos == row.len() && at > row.len() {
                        row.resize(at, String::new());
                        row.push(String::new());
                    } else {
                        row.insert(pos, String::new());
                    }
                }
            }
            SheetBacking::Excel { rows, .. } => {
                for row in rows.iter_mut() {
                    let pos = at.min(row.len());
                    if pos == row.len() && at > row.len() {
                        row.resize(at, ExcelCell::Empty);
                        row.push(ExcelCell::Empty);
                    } else {
                        row.insert(pos, ExcelCell::Empty);
                    }
                }
            }
            SheetBacking::StreamingCsv(_) => unreachable!(),
        }
        self.recompute_col_count();
        Ok(())
    }

    pub(super) fn delete_col(&mut self, at: usize) -> Result<(), String> {
        self.materialize_csv_if_needed()?;
        match &mut self.backing {
            SheetBacking::InMemoryCsv { rows, .. } => {
                for row in rows.iter_mut() {
                    if at < row.len() {
                        row.remove(at);
                    }
                }
            }
            SheetBacking::Excel { rows, .. } => {
                for row in rows.iter_mut() {
                    if at < row.len() {
                        row.remove(at);
                    }
                }
            }
            SheetBacking::StreamingCsv(_) => unreachable!(),
        }
        self.recompute_col_count();
        Ok(())
    }

    pub(super) fn read_window(
        &self,
        sheet_index: usize,
        row_offset: usize,
        row_limit: usize,
        col_offset: usize,
        col_limit: usize,
    ) -> Result<TableWindowResult, String> {
        let clamped_rows = row_limit.min(MAX_WINDOW_ROWS);
        let clamped_cols = col_limit.min(MAX_WINDOW_COLS);
        let total_rows = self.visible_row_count();
        let raw_row_count = self.raw_row_count();
        let total_cols = self.col_count();

        if clamped_rows == 0 || row_offset >= total_rows {
            return Ok(TableWindowResult {
                sheet_index,
                row_offset,
                col_offset,
                total_rows,
                raw_row_count,
                total_cols,
                rows: Vec::new(),
                source_row_indices: Vec::new(),
            });
        }

        let end = total_rows.min(row_offset.saturating_add(clamped_rows));
        let (rows, source_row_indices) = match (&self.backing, &self.query.view_rows) {
            (SheetBacking::StreamingCsv(csv), None) => {
                let slice = csv.read_contiguous_window(
                    row_offset,
                    end - row_offset,
                    col_offset,
                    clamped_cols,
                )?;
                let indices = (row_offset..row_offset + slice.len()).collect();
                (slice, indices)
            }
            (SheetBacking::StreamingCsv(csv), Some(view)) => {
                let wanted = &view[row_offset..end];
                let slice = csv.read_indexed_rows(wanted, col_offset, clamped_cols)?;
                (slice, wanted.to_vec())
            }
            (SheetBacking::InMemoryCsv { rows, .. }, None) => {
                let mut out = Vec::with_capacity(end - row_offset);
                let mut indices = Vec::with_capacity(end - row_offset);
                for (idx, row) in rows[row_offset..end].iter().enumerate() {
                    out.push(slice_row_cols(row, col_offset, clamped_cols));
                    indices.push(row_offset + idx);
                }
                (out, indices)
            }
            (SheetBacking::InMemoryCsv { rows, .. }, Some(view)) => {
                let wanted = &view[row_offset..end];
                let mut out = Vec::with_capacity(wanted.len());
                for &src_idx in wanted {
                    if let Some(row) = rows.get(src_idx) {
                        out.push(slice_row_cols(row, col_offset, clamped_cols));
                    } else {
                        out.push(Vec::new());
                    }
                }
                (out, wanted.to_vec())
            }
            (SheetBacking::Excel { rows, .. }, None) => {
                let mut out = Vec::with_capacity(end - row_offset);
                let mut indices = Vec::with_capacity(end - row_offset);
                for (idx, row) in rows[row_offset..end].iter().enumerate() {
                    out.push(slice_excel_row_cols(row, col_offset, clamped_cols));
                    indices.push(row_offset + idx);
                }
                (out, indices)
            }
            (SheetBacking::Excel { rows, .. }, Some(view)) => {
                let wanted = &view[row_offset..end];
                let mut out = Vec::with_capacity(wanted.len());
                for &src_idx in wanted {
                    if let Some(row) = rows.get(src_idx) {
                        out.push(slice_excel_row_cols(row, col_offset, clamped_cols));
                    } else {
                        out.push(Vec::new());
                    }
                }
                (out, wanted.to_vec())
            }
        };

        Ok(TableWindowResult {
            sheet_index,
            row_offset,
            col_offset,
            total_rows,
            raw_row_count,
            total_cols,
            rows,
            source_row_indices,
        })
    }

    pub(super) fn apply_query(
        &mut self,
        sort: Option<TableSortSpec>,
        filters: Vec<TableFilterSpec>,
        preserve_header_row: bool,
    ) -> Result<(), String> {
        let active_filters: Vec<TableFilterSpec> = filters
            .into_iter()
            .filter(|f| !f.value.is_empty())
            .collect();

        if sort.is_none() && active_filters.is_empty() {
            self.query = ActiveQuery {
                sort: None,
                filters: Vec::new(),
                preserve_header_row,
                view_rows: None,
            };
            return Ok(());
        }

        let lower_filters: Vec<(usize, TableFilterOp, String)> = active_filters
            .iter()
            .map(|f| (f.col, f.op, f.value.to_lowercase()))
            .collect();

        let raw_count = self.raw_row_count();
        let has_pinned_header = preserve_header_row && raw_count > 0;
        let data_start = if has_pinned_header { 1 } else { 0 };

        let mut matched: Vec<(usize, Option<SortKey>)> = Vec::new();
        let sort_col = sort.as_ref().map(|s| s.col);

        match &self.backing {
            SheetBacking::StreamingCsv(csv) => {
                csv.scan_records(|row_idx, rec| {
                    if row_idx < data_start {
                        return;
                    }
                    if !matches_byte_record(rec, &lower_filters) {
                        return;
                    }
                    let key = sort_col.map(|c| {
                        let cell = rec
                            .get(c)
                            .map(|b| String::from_utf8_lossy(b))
                            .unwrap_or_default();
                        SortKey::from_str(cell.as_ref())
                    });
                    matched.push((row_idx, key));
                })?;
            }
            SheetBacking::InMemoryCsv { rows, .. } => {
                for (row_idx, row) in rows.iter().enumerate().skip(data_start) {
                    if !matches_string_row(row, &lower_filters) {
                        continue;
                    }
                    let key = sort_col.map(|c| {
                        let cell = row.get(c).map(String::as_str).unwrap_or("");
                        SortKey::from_str(cell)
                    });
                    matched.push((row_idx, key));
                }
            }
            SheetBacking::Excel { rows, .. } => {
                for (row_idx, row) in rows.iter().enumerate().skip(data_start) {
                    if !matches_excel_row(row, &lower_filters) {
                        continue;
                    }
                    let key = sort_col.map(|c| {
                        let cell = row
                            .get(c)
                            .map(ExcelCell::display_text)
                            .unwrap_or(Cow::Borrowed(""));
                        SortKey::from_str(cell.as_ref())
                    });
                    matched.push((row_idx, key));
                }
            }
        }

        if let Some(ref s) = sort {
            let dir = s.direction;
            matched.sort_by(|(idx_a, ka), (idx_b, kb)| {
                let ord = match (ka, kb) {
                    (Some(a), Some(b)) => compare_sort_keys(a, b, dir),
                    _ => Ordering::Equal,
                };
                ord.then_with(|| idx_a.cmp(idx_b))
            });
        }

        let mut view = Vec::with_capacity(matched.len() + usize::from(has_pinned_header));
        if has_pinned_header {
            view.push(0);
        }
        view.extend(matched.into_iter().map(|(idx, _)| idx));

        self.query = ActiveQuery {
            sort,
            filters: active_filters,
            preserve_header_row,
            view_rows: Some(view),
        };
        Ok(())
    }

    pub(super) fn refresh_active_query(&mut self) -> Result<(), String> {
        if self.query.view_rows.is_none() {
            return Ok(());
        }
        let sort = self.query.sort.clone();
        let filters = self.query.filters.clone();
        let preserve = self.query.preserve_header_row;
        self.apply_query(sort, filters, preserve)
    }

    pub(super) fn export_rows(&self) -> Result<Vec<Vec<String>>, String> {
        match &self.backing {
            SheetBacking::InMemoryCsv { rows, .. } => Ok(rows.clone()),
            SheetBacking::Excel { rows, .. } => Ok(rows
                .iter()
                .map(|row| row.iter().map(|c| c.display_text().into_owned()).collect())
                .collect()),
            SheetBacking::StreamingCsv(csv) => {
                let mut rows = Vec::with_capacity(csv.total_rows);
                csv.scan_records(|_, rec| {
                    let mut row = Vec::with_capacity(rec.len());
                    for field in rec.iter() {
                        row.push(String::from_utf8_lossy(field).into_owned());
                    }
                    rows.push(row);
                })?;
                Ok(rows)
            }
        }
    }

    pub(super) fn export_excel_rows(&self) -> Result<Cow<'_, [Vec<ExcelCell>]>, String> {
        match &self.backing {
            SheetBacking::Excel { rows, .. } => Ok(Cow::Borrowed(rows.as_slice())),
            SheetBacking::InMemoryCsv { rows, .. } => Ok(Cow::Owned(
                rows.iter()
                    .map(|row| {
                        row.iter()
                            .cloned()
                            .map(ExcelCell::from_edited)
                            .collect::<Vec<_>>()
                    })
                    .collect(),
            )),
            SheetBacking::StreamingCsv(csv) => {
                let mut rows = Vec::with_capacity(csv.total_rows);
                csv.scan_records(|_, rec| {
                    let mut row = Vec::with_capacity(rec.len());
                    for field in rec.iter() {
                        row.push(ExcelCell::from_edited(
                            String::from_utf8_lossy(field).into_owned(),
                        ));
                    }
                    rows.push(row);
                })?;
                Ok(Cow::Owned(rows))
            }
        }
    }
}
