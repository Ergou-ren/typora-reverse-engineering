//! Sorting, filtering, and row-slicing helpers for table views.

use super::types::{TableFilterOp, TableFilterSpec, TableSortDirection, TableSortSpec};
use super::xlsx_engine::ExcelCell;
use std::borrow::Cow;
use std::cmp::Ordering;

#[derive(Debug, Clone, Default)]
pub(super) struct ActiveQuery {
    pub(super) sort: Option<TableSortSpec>,
    pub(super) filters: Vec<TableFilterSpec>,
    pub(super) preserve_header_row: bool,
    /// Ordered underlying row indices matching `filters` and ordered by `sort`.
    /// `None` means natural unfiltered order (`0..row_count`).
    pub(super) view_rows: Option<Vec<usize>>,
}

#[derive(Debug, Clone)]
pub(super) enum SortKey {
    Empty,
    Number(f64, String),
    Text { lower: String, raw: String },
}

impl SortKey {
    pub(super) fn from_str(raw: &str) -> Self {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return SortKey::Empty;
        }
        if let Ok(n) = trimmed.parse::<f64>() {
            if n.is_finite() {
                return SortKey::Number(n, raw.to_string());
            }
        }
        SortKey::Text {
            lower: trimmed.to_lowercase(),
            raw: raw.to_string(),
        }
    }
}

/// Natural spreadsheet comparison: empty cells ALWAYS sort to the bottom in both
/// ascending and descending directions; numbers compare numerically; text
/// compares case-insensitively with raw tie-breaker.
pub(super) fn compare_sort_keys(a: &SortKey, b: &SortKey, dir: TableSortDirection) -> Ordering {
    match (a, b) {
        (SortKey::Empty, SortKey::Empty) => Ordering::Equal,
        (SortKey::Empty, _) => Ordering::Greater,
        (_, SortKey::Empty) => Ordering::Less,
        (SortKey::Number(na, ra), SortKey::Number(nb, rb)) => {
            let base = na.total_cmp(nb).then_with(|| ra.cmp(rb));
            if dir == TableSortDirection::Asc {
                base
            } else {
                base.reverse()
            }
        }
        (SortKey::Number(_, _), SortKey::Text { .. }) => {
            if dir == TableSortDirection::Asc {
                Ordering::Less
            } else {
                Ordering::Greater
            }
        }
        (SortKey::Text { .. }, SortKey::Number(_, _)) => {
            if dir == TableSortDirection::Asc {
                Ordering::Greater
            } else {
                Ordering::Less
            }
        }
        (SortKey::Text { lower: la, raw: ra }, SortKey::Text { lower: lb, raw: rb }) => {
            let base = la.cmp(lb).then_with(|| ra.cmp(rb));
            if dir == TableSortDirection::Asc {
                base
            } else {
                base.reverse()
            }
        }
    }
}

pub(super) fn cell_matches_filter(cell: &str, op: TableFilterOp, needle_lower: &str) -> bool {
    let hay = cell.to_lowercase();
    match op {
        TableFilterOp::Contains => hay.contains(needle_lower),
        TableFilterOp::Equals => hay.trim() == needle_lower.trim(),
    }
}

pub(super) fn matches_string_row(
    row: &[String],
    filters: &[(usize, TableFilterOp, String)],
) -> bool {
    for (col, op, needle) in filters {
        let cell = row.get(*col).map(String::as_str).unwrap_or("");
        if !cell_matches_filter(cell, *op, needle) {
            return false;
        }
    }
    true
}

pub(super) fn matches_excel_row(
    row: &[ExcelCell],
    filters: &[(usize, TableFilterOp, String)],
) -> bool {
    for (col, op, needle) in filters {
        let cell = row
            .get(*col)
            .map(ExcelCell::display_text)
            .unwrap_or(Cow::Borrowed(""));
        if !cell_matches_filter(cell.as_ref(), *op, needle) {
            return false;
        }
    }
    true
}

pub(super) fn matches_byte_record(
    rec: &csv::ByteRecord,
    filters: &[(usize, TableFilterOp, String)],
) -> bool {
    for (col, op, needle) in filters {
        let cell = rec
            .get(*col)
            .map(|b| String::from_utf8_lossy(b))
            .unwrap_or_default();
        if !cell_matches_filter(cell.as_ref(), *op, needle) {
            return false;
        }
    }
    true
}

pub(super) fn slice_row_cols(row: &[String], col_offset: usize, col_limit: usize) -> Vec<String> {
    if col_limit == 0 || col_offset >= row.len() {
        return Vec::new();
    }
    let end = row.len().min(col_offset.saturating_add(col_limit));
    row[col_offset..end].to_vec()
}

pub(super) fn slice_excel_row_cols(
    row: &[ExcelCell],
    col_offset: usize,
    col_limit: usize,
) -> Vec<String> {
    if col_limit == 0 || col_offset >= row.len() {
        return Vec::new();
    }
    let end = row.len().min(col_offset.saturating_add(col_limit));
    row[col_offset..end]
        .iter()
        .map(|cell| cell.display_text().into_owned())
        .collect()
}
