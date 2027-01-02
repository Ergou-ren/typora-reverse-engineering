//! Public DTOs, query/mutation specs, and constants for the table module.

use serde::{Deserialize, Serialize};
use std::path::Path;

/// Maximum number of open table sessions kept in memory per app instance.
pub(super) const MAX_SESSIONS: usize = 32;

/// Maximum rows returned in a single IPC window call (prevents accidental
/// full-table IPC dumps even if a caller passes a huge limit).
pub(super) const MAX_WINDOW_ROWS: usize = 1000;

/// Maximum columns returned in a single IPC window call.
pub(super) const MAX_WINDOW_COLS: usize = 512;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TableFormat {
    Csv,
    Tsv,
    Xlsx,
    Xls,
    Ods,
}

impl TableFormat {
    pub fn from_path(path: &Path) -> Result<Self, String> {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        match ext.as_str() {
            "csv" => Ok(TableFormat::Csv),
            "tsv" => Ok(TableFormat::Tsv),
            "xlsx" => Ok(TableFormat::Xlsx),
            "xls" => Ok(TableFormat::Xls),
            "ods" => Ok(TableFormat::Ods),
            other => Err(format!("TABLE_UNSUPPORTED_FORMAT: .{other}")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TableReadOnlyReason {
    LargeFileReadOnly,
    FormatReadOnly,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TableSheetMeta {
    pub index: usize,
    pub name: String,
    pub row_count: usize,
    pub col_count: usize,
    pub has_formulas: bool,
    pub formula_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableOpenInfo {
    pub session_id: String,
    pub path: String,
    pub format: TableFormat,
    pub delimiter: Option<String>,
    pub has_bom: bool,
    pub read_only: bool,
    pub read_only_reason: Option<TableReadOnlyReason>,
    pub has_formulas: bool,
    pub formula_count: usize,
    pub dirty: bool,
    pub sheets: Vec<TableSheetMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableWindowResult {
    pub sheet_index: usize,
    pub row_offset: usize,
    pub col_offset: usize,
    pub total_rows: usize,
    pub raw_row_count: usize,
    pub total_cols: usize,
    pub rows: Vec<Vec<String>>,
    pub source_row_indices: Vec<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TableSortDirection {
    Asc,
    Desc,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableSortSpec {
    pub col: usize,
    pub direction: TableSortDirection,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TableFilterOp {
    Contains,
    Equals,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableFilterSpec {
    pub col: usize,
    pub op: TableFilterOp,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableQuerySpec {
    pub sheet_index: usize,
    #[serde(default)]
    pub sort: Option<TableSortSpec>,
    #[serde(default)]
    pub filters: Vec<TableFilterSpec>,
    #[serde(default)]
    pub preserve_header_row: bool,
    #[serde(default)]
    pub row_offset: usize,
    #[serde(default = "default_row_limit")]
    pub row_limit: usize,
    #[serde(default)]
    pub col_offset: usize,
    #[serde(default = "default_col_limit")]
    pub col_limit: usize,
}

pub(super) fn default_row_limit() -> usize {
    200
}

pub(super) fn default_col_limit() -> usize {
    128
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableQueryResult {
    pub sheet_index: usize,
    pub matched_rows: usize,
    pub raw_row_count: usize,
    pub window: TableWindowResult,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TableMutation {
    SetCell {
        #[serde(rename = "sheetIndex")]
        sheet_index: usize,
        row: usize,
        col: usize,
        value: String,
    },
    InsertRow {
        #[serde(rename = "sheetIndex")]
        sheet_index: usize,
        at: usize,
    },
    DeleteRow {
        #[serde(rename = "sheetIndex")]
        sheet_index: usize,
        at: usize,
    },
    InsertCol {
        #[serde(rename = "sheetIndex")]
        sheet_index: usize,
        at: usize,
    },
    DeleteCol {
        #[serde(rename = "sheetIndex")]
        sheet_index: usize,
        at: usize,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableMutateResult {
    pub sheet: TableSheetMeta,
    pub filtered_row_count: usize,
    pub dirty: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum TableSaveScope {
    #[default]
    AllSheets,
    ActiveSheet,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TableSaveAsOptions {
    #[serde(default)]
    pub format: Option<TableFormat>,
    #[serde(default)]
    pub sheet_index: Option<usize>,
    #[serde(default)]
    pub scope: TableSaveScope,
    #[serde(default)]
    pub allow_strip_formulas: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableSaveResult {
    pub path: String,
    pub format: TableFormat,
    pub bytes_written: usize,
    pub dirty: bool,
}
