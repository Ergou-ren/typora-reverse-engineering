//! Excel (`.xlsx` / `.xls` / `.ods`) workbook reader via `calamine` (with
//! formula cell detection) and `.xlsx` atomic writer via `rust_xlsxwriter`
//! (ADR 0019 §2.1–2.2, Issue #206).

use calamine::{open_workbook_auto, Data, Reader};
use rust_xlsxwriter::Workbook;
use std::path::Path;

/// Maximum `.xlsx`/`.xls`/`.ods` file size accepted for loading (128 MiB).
pub const MAX_XLSX_FILE_BYTES: u64 = 128 * 1024 * 1024;

/// Maximum total grid cells materialized across all sheets in a workbook
/// (protects against compressed XML dimension-bomb spreadsheets).
pub const MAX_XLSX_TOTAL_CELLS: usize = 5_000_000;

/// Maximum single cell UTF-8 byte length materialized from Excel.
pub const MAX_XLSX_CELL_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone)]
pub struct LoadedSheet {
    pub name: String,
    pub rows: Vec<Vec<String>>,
    pub col_count: usize,
    pub has_formulas: bool,
    pub formula_count: usize,
}

#[derive(Debug, Clone)]
pub struct LoadedWorkbook {
    pub sheets: Vec<LoadedSheet>,
    pub has_formulas: bool,
    pub formula_count: usize,
}

fn format_cell_data(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.clone(),
        Data::Int(i) => i.to_string(),
        Data::Float(f) => {
            if f.is_finite() && f.fract() == 0.0 && f.abs() < 1e15 {
                format!("{:.0}", f)
            } else {
                f.to_string()
            }
        }
        Data::Bool(b) => {
            if *b {
                "TRUE".to_string()
            } else {
                "FALSE".to_string()
            }
        }
        Data::DateTime(dt) => {
            if dt.is_duration() {
                let total_secs = (dt.as_f64() * 86_400.0).round() as i64;
                let sign = if total_secs < 0 { "-" } else { "" };
                let abs = total_secs.unsigned_abs();
                let h = abs / 3600;
                let m = (abs % 3600) / 60;
                let s = abs % 60;
                format!("{sign}{h:02}:{m:02}:{s:02}")
            } else {
                let (y, mo, d, h, mi, s, _ms) = dt.to_ymd_hms_milli();
                if h == 0 && mi == 0 && s == 0 {
                    format!("{y:04}-{mo:02}-{d:02}")
                } else {
                    format!("{y:04}-{mo:02}-{d:02} {h:02}:{mi:02}:{s:02}")
                }
            }
        }
        Data::DateTimeIso(s) | Data::DurationIso(s) => s.clone(),
        Data::Error(err) => format!("{err}"),
    }
}

/// Opens an Excel/ODS workbook using `calamine`, extracting cached cell values
/// and scanning each sheet's formula range (`worksheet_formula`).
pub fn read_excel_workbook(path: &Path) -> Result<LoadedWorkbook, String> {
    let meta =
        std::fs::metadata(path).map_err(|e| format!("read metadata {}: {e}", path.display()))?;
    if meta.len() > MAX_XLSX_FILE_BYTES {
        return Err(format!(
            "XLSX_LIMIT_EXCEEDED: file size ({} bytes) exceeds {} MiB limit",
            meta.len(),
            MAX_XLSX_FILE_BYTES / (1024 * 1024)
        ));
    }

    let mut workbook = open_workbook_auto(path)
        .map_err(|e| format!("open spreadsheet {}: {e}", path.display()))?;

    let sheet_names: Vec<String> = workbook.sheet_names().to_vec();
    let mut sheets = Vec::with_capacity(sheet_names.len());
    let mut total_formulas = 0usize;
    let mut total_cells = 0usize;

    for name in sheet_names {
        let range = workbook
            .worksheet_range(&name)
            .map_err(|e| format!("read worksheet '{name}': {e}"))?;

        let (height, width) = range.get_size();
        let sheet_cells = height.saturating_mul(width);
        total_cells = total_cells.saturating_add(sheet_cells);
        if total_cells > MAX_XLSX_TOTAL_CELLS {
            return Err(format!(
                "XLSX_LIMIT_EXCEEDED: workbook cell count exceeds {} cell limit",
                MAX_XLSX_TOTAL_CELLS
            ));
        }

        let mut rows = Vec::with_capacity(height);
        for r in 0..height {
            let mut row = Vec::with_capacity(width);
            for c in 0..width {
                let val = range.get((r, c)).map(format_cell_data).unwrap_or_default();
                if val.len() > MAX_XLSX_CELL_BYTES {
                    return Err(format!(
                        "XLSX_LIMIT_EXCEEDED: cell ({}, {}) in sheet '{name}' exceeds {} byte limit",
                        r + 1,
                        c + 1,
                        MAX_XLSX_CELL_BYTES
                    ));
                }
                row.push(val);
            }
            rows.push(row);
        }

        let formula_count = match workbook.worksheet_formula(&name) {
            Ok(formula_range) => formula_range
                .used_cells()
                .filter(|(_, _, f)| !f.trim().is_empty())
                .count(),
            Err(_) => 0,
        };
        let has_formulas = formula_count > 0;
        total_formulas = total_formulas.saturating_add(formula_count);

        sheets.push(LoadedSheet {
            name,
            rows,
            col_count: width,
            has_formulas,
            formula_count,
        });
    }

    if sheets.is_empty() {
        sheets.push(LoadedSheet {
            name: "Sheet1".to_string(),
            rows: Vec::new(),
            col_count: 0,
            has_formulas: false,
            formula_count: 0,
        });
    }

    Ok(LoadedWorkbook {
        sheets,
        has_formulas: total_formulas > 0,
        formula_count: total_formulas,
    })
}

/// Decides whether a string cell value should be written as a native numeric
/// cell in `.xlsx` without altering identifiers like `"00123"` or `"+123"`.
fn parse_clean_excel_number(raw: &str) -> Option<f64> {
    let s = raw.trim();
    if s.is_empty() || s != raw {
        return None;
    }
    if s.starts_with('+') {
        return None;
    }
    let unsigned = s.strip_prefix('-').unwrap_or(s);
    if unsigned.len() > 1 && unsigned.starts_with('0') && !unsigned.starts_with("0.") {
        return None;
    }
    let n = s.parse::<f64>().ok()?;
    if n.is_finite() {
        Some(n)
    } else {
        None
    }
}

/// Sanitizes a worksheet name for Excel rules (non-empty, <= 31 chars, no `[]:*?/\\`).
fn sanitize_sheet_name(raw: &str, fallback_idx: usize) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !matches!(c, '[' | ']' | ':' | '*' | '?' | '/' | '\\'))
        .take(31)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        format!("Sheet{}", fallback_idx + 1)
    } else {
        trimmed.to_string()
    }
}

/// Serializes one or more sheets as pure values into `.xlsx` bytes via `rust_xlsxwriter`.
/// Always uses `write_string` for text (never `write_formula`) so output is a pure-value workbook.
pub fn serialize_xlsx_bytes(sheets: &[(String, &[Vec<String>])]) -> Result<Vec<u8>, String> {
    let mut workbook = Workbook::new();
    let mut used_names = std::collections::HashSet::<String>::new();

    for (idx, (raw_name, rows)) in sheets.iter().enumerate() {
        let ws = workbook.add_worksheet();
        let base = sanitize_sheet_name(raw_name, idx);
        let mut name = base.clone();
        let mut suffix = 2usize;
        while !used_names.insert(name.to_ascii_lowercase()) {
            let tag = format!(" ({suffix})");
            let max_base = 31usize.saturating_sub(tag.chars().count());
            let prefix: String = base.chars().take(max_base).collect();
            name = format!("{prefix}{tag}");
            suffix += 1;
        }
        ws.set_name(&name)
            .map_err(|e| format!("set worksheet name '{name}': {e}"))?;

        for (r_idx, row) in rows.iter().enumerate() {
            let r = u32::try_from(r_idx)
                .map_err(|_| format!("row index {r_idx} exceeds XLSX limit"))?;
            for (c_idx, val) in row.iter().enumerate() {
                if val.is_empty() {
                    continue;
                }
                let c = u16::try_from(c_idx)
                    .map_err(|_| format!("column index {c_idx} exceeds XLSX 16,384 limit"))?;
                if val == "TRUE" {
                    ws.write_boolean(r, c, true)
                        .map_err(|e| format!("write bool ({r},{c}): {e}"))?;
                } else if val == "FALSE" {
                    ws.write_boolean(r, c, false)
                        .map_err(|e| format!("write bool ({r},{c}): {e}"))?;
                } else if let Some(num) = parse_clean_excel_number(val) {
                    ws.write_number(r, c, num)
                        .map_err(|e| format!("write number ({r},{c}): {e}"))?;
                } else {
                    ws.write_string(r, c, val)
                        .map_err(|e| format!("write string ({r},{c}): {e}"))?;
                }
            }
        }
    }

    workbook
        .save_to_buffer()
        .map_err(|e| format!("serialize XLSX workbook: {e}"))
}
