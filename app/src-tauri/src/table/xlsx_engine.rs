//! Excel (`.xlsx` / `.xls` / `.ods`) workbook reader via `calamine` (with
//! formula cell detection) and `.xlsx` atomic writer via `rust_xlsxwriter`
//! (ADR 0019 §2.1–2.2, Issue #206).

use calamine::{
    open_workbook_auto, CellErrorType, Data, ExcelDateTime as CalamineDateTime, Reader,
};
use rust_xlsxwriter::{ExcelDateTime as WriterDateTime, Format, Workbook, Worksheet};
use std::borrow::Cow;
use std::path::Path;

/// Maximum `.xlsx`/`.xls`/`.ods` file size accepted for loading (128 MiB).
pub const MAX_XLSX_FILE_BYTES: u64 = 128 * 1024 * 1024;

/// Maximum total grid cells materialized across all sheets in a workbook
/// (protects against compressed XML dimension-bomb spreadsheets).
pub const MAX_XLSX_TOTAL_CELLS: usize = 5_000_000;

/// Maximum single cell UTF-8 byte length materialized from Excel.
pub const MAX_XLSX_CELL_BYTES: usize = 1024 * 1024;

/// Maximum exact integer magnitude representable losslessly in IEEE 754 `f64` (`2^53`).
const MAX_EXACT_F64_INT: i64 = 9_007_199_254_740_992;

/// Native Excel/ODS cell value preserved across load, structural mutations,
/// and `.xlsx` write-back so untouched cells retain their exact original
/// Excel type and value instead of undergoing string round-trip inference.
#[derive(Debug, Clone, PartialEq)]
pub enum ExcelCell {
    Empty,
    String(String),
    Int(i64),
    Float(f64),
    Bool(bool),
    DateTime(CalamineDateTime),
    Time(CalamineDateTime),
    DateTimeIso(String),
    DurationIso(String),
    Error(CellErrorType),
    /// User-edited cell (or CSV/TSV string cell exported to `.xlsx`).
    Edited(String),
}

impl ExcelCell {
    pub fn from_calamine(cell: &Data) -> Self {
        match cell {
            Data::Empty => ExcelCell::Empty,
            Data::String(s) => ExcelCell::String(s.clone()),
            Data::Int(i) => ExcelCell::Int(*i),
            Data::Float(f) => ExcelCell::Float(*f),
            Data::Bool(b) => ExcelCell::Bool(*b),
            Data::DateTime(dt) => ExcelCell::DateTime(*dt),
            Data::DateTimeIso(s) => ExcelCell::DateTimeIso(s.clone()),
            Data::DurationIso(s) => ExcelCell::DurationIso(s.clone()),
            Data::Error(err) => ExcelCell::Error(err.clone()),
        }
    }

    pub fn from_edited(value: String) -> Self {
        if value.is_empty() {
            ExcelCell::Empty
        } else {
            ExcelCell::Edited(value)
        }
    }

    pub fn display_text(&self) -> Cow<'_, str> {
        match self {
            ExcelCell::Empty => Cow::Borrowed(""),
            ExcelCell::String(s)
            | ExcelCell::DateTimeIso(s)
            | ExcelCell::DurationIso(s)
            | ExcelCell::Edited(s) => Cow::Borrowed(s.as_str()),
            ExcelCell::Int(i) => Cow::Owned(i.to_string()),
            ExcelCell::Float(f) => Cow::Owned(format_float(*f)),
            ExcelCell::Bool(true) => Cow::Borrowed("TRUE"),
            ExcelCell::Bool(false) => Cow::Borrowed("FALSE"),
            ExcelCell::DateTime(dt) => Cow::Owned(format_datetime(dt)),
            ExcelCell::Time(dt) => Cow::Owned(format_clock(dt)),
            ExcelCell::Error(err) => Cow::Owned(format!("{err}")),
        }
    }

    pub fn byte_len(&self) -> usize {
        match self {
            ExcelCell::String(s)
            | ExcelCell::DateTimeIso(s)
            | ExcelCell::DurationIso(s)
            | ExcelCell::Edited(s) => s.len(),
            ExcelCell::Empty
            | ExcelCell::Int(_)
            | ExcelCell::Float(_)
            | ExcelCell::Bool(_)
            | ExcelCell::DateTime(_)
            | ExcelCell::Time(_)
            | ExcelCell::Error(_) => 0,
        }
    }
}

#[derive(Debug, Clone)]
pub struct LoadedSheet {
    pub name: String,
    pub rows: Vec<Vec<ExcelCell>>,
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

fn format_float(f: f64) -> String {
    if f.is_finite() && f.fract() == 0.0 && f.abs() < 1e15 {
        if f == 0.0 {
            "0".to_string()
        } else {
            format!("{:.0}", f)
        }
    } else {
        f.to_string()
    }
}

// Excel uses the same fractional serial for a time and for a date/time on
// the first day of the 1904 epoch. Ignore quoted labels, escapes and colors.
fn clock_format(code: &str) -> bool {
    let mut chars = code.chars();
    let mut clock = false;
    while let Some(ch) = chars.next() {
        match ch.to_ascii_lowercase() {
            '"' => {
                chars.by_ref().find(|&c| c == '"');
            }
            '[' => {
                chars.by_ref().find(|&c| c == ']');
            }
            '\\' | '_' | '*' => {
                chars.next();
            }
            'y' | 'd' => return false,
            'h' | 's' => clock = true,
            ';' => break,
            _ => {}
        }
    }
    clock
}

fn format_clock(dt: &CalamineDateTime) -> String {
    let (_, _, _, h, mi, s, ms) = dt.to_ymd_hms_milli();
    if ms == 0 {
        format!("{h:02}:{mi:02}:{s:02}")
    } else {
        format!("{h:02}:{mi:02}:{s:02}.{ms:03}")
    }
}

fn format_datetime(dt: &CalamineDateTime) -> String {
    if dt.is_duration() {
        let total_secs = (dt.as_f64() * 86_400.0).round() as i64;
        let sign = if total_secs < 0 { "-" } else { "" };
        let abs = total_secs.unsigned_abs();
        let h = abs / 3600;
        let m = (abs % 3600) / 60;
        let s = abs % 60;
        format!("{sign}{h:02}:{m:02}:{s:02}")
    } else {
        let (y, mo, d, h, mi, s, ms) = dt.to_ymd_hms_milli();
        if h == 0 && mi == 0 && s == 0 && ms == 0 {
            format!("{y:04}-{mo:02}-{d:02}")
        } else {
            format!("{y:04}-{mo:02}-{d:02} {}", format_clock(dt))
        }
    }
}

/// Opens an Excel/ODS workbook using `calamine`, extracting typed cached cell
/// values and scanning each sheet's formula range (`worksheet_formula`).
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

    let xlsx = matches!(workbook, calamine::Sheets::Xlsx(_));
    let sheet_names: Vec<String> = workbook.sheet_names().to_vec();
    let mut sheets = Vec::with_capacity(sheet_names.len());
    let mut total_formulas = 0usize;
    let mut total_cells = 0usize;

    for name in sheet_names {
        let range = workbook
            .worksheet_range(&name)
            .map_err(|e| format!("read worksheet '{name}': {e}"))?;

        let (start_row, start_col, height, width) = match range.start() {
            Some((sr, sc)) => {
                let (h, w) = range.get_size();
                (sr as usize, sc as usize, h, w)
            }
            None => (0, 0, 0, 0),
        };
        let (total_rows, total_cols) = if height == 0 || width == 0 {
            (0, 0)
        } else {
            let rows_end = start_row.checked_add(height).ok_or_else(|| {
                format!("XLSX_LIMIT_EXCEEDED: sheet '{name}' row offset overflow")
            })?;
            let cols_end = start_col.checked_add(width).ok_or_else(|| {
                format!("XLSX_LIMIT_EXCEEDED: sheet '{name}' column offset overflow")
            })?;
            (rows_end, cols_end)
        };

        let sheet_cells = total_rows.saturating_mul(total_cols);
        total_cells = total_cells.saturating_add(sheet_cells);
        if total_cells > MAX_XLSX_TOTAL_CELLS {
            return Err(format!(
                "XLSX_LIMIT_EXCEEDED: workbook cell count exceeds {} cell limit",
                MAX_XLSX_TOTAL_CELLS
            ));
        }

        let mut rows = Vec::with_capacity(total_rows);
        let mut has_clock_candidates = false;
        if total_rows > 0 && total_cols > 0 {
            for _ in 0..start_row {
                rows.push(vec![ExcelCell::Empty; total_cols]);
            }
            for r in 0..height {
                let mut row = Vec::with_capacity(total_cols);
                row.resize(start_col, ExcelCell::Empty);
                for c in 0..width {
                    let mut cell = range
                        .get((r, c))
                        .map(ExcelCell::from_calamine)
                        .unwrap_or(ExcelCell::Empty);
                    if cell.byte_len() > MAX_XLSX_CELL_BYTES {
                        return Err(format!(
                            "XLSX_LIMIT_EXCEEDED: cell ({}, {}) in sheet '{name}' exceeds {} byte limit",
                            start_row + r + 1,
                            start_col + c + 1,
                            MAX_XLSX_CELL_BYTES
                        ));
                    }
                    if let ExcelCell::DateTime(dt) = cell {
                        if !dt.is_duration() && (0.0..1.0).contains(&dt.as_f64()) {
                            if xlsx {
                                has_clock_candidates = true;
                            } else if dt.to_ymd_hms_milli().0 < 1900 {
                                // Legacy readers do not expose XLSX style IDs.
                                cell = ExcelCell::Time(dt);
                            }
                        }
                    }
                    row.push(cell);
                }
                rows.push(row);
            }
        }

        if let (true, calamine::Sheets::Xlsx(xlsx)) = (has_clock_candidates, &mut workbook) {
            // Stream just the style IDs. Blank styled cells can lie outside the data range.
            let style_error = |e| format!("read worksheet '{name}' number formats: {e}");
            let mut reader = xlsx.worksheet_cells_reader(&name).map_err(style_error)?;
            while let Some((r, c, style)) = reader.next_style_id().map_err(style_error)? {
                let Some(cell) = rows
                    .get_mut(r as usize)
                    .and_then(|row| row.get_mut(c as usize))
                else {
                    continue;
                };
                let ExcelCell::DateTime(dt) = cell else {
                    continue;
                };
                if dt.is_duration() || !(0.0..1.0).contains(&dt.as_f64()) {
                    continue;
                }
                if reader.styles()[style]
                    .number_format
                    .as_ref()
                    .is_some_and(|fmt| {
                        matches!(fmt.format_id, Some(32 | 33)) || clock_format(&fmt.format_code)
                    })
                {
                    *cell = ExcelCell::Time(*dt);
                }
            }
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
            col_count: total_cols,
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

/// Decides whether an edited/CSV string value can be written as a native
/// numeric cell in `.xlsx` without losing precision or formatting.
///
/// Rejects identifiers and formatted strings such as `"00007"`, `"+123"`,
/// `"1.20"`, `"12E3"`, `"-0"`, whitespace-padded strings, and any number with
/// more than 15 significant decimal digits (e.g. 16- or 18-digit IDs) that
/// IEEE 754 `f64` / Excel cannot represent losslessly.
fn parse_clean_excel_number(raw: &str) -> Option<f64> {
    if raw.is_empty() {
        return None;
    }
    let unsigned = raw.strip_prefix('-').unwrap_or(raw);
    if unsigned.is_empty() {
        return None;
    }

    let (int_part, frac_part) = match unsigned.split_once('.') {
        Some((i, f)) => {
            if i.is_empty() || f.is_empty() || f.contains('.') {
                return None;
            }
            if !i.bytes().all(|b| b.is_ascii_digit()) || !f.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            // Preserve trailing fractional zeros (e.g. `"1.20"`, `"10.0"`) as text.
            if f.ends_with('0') {
                return None;
            }
            (i, Some(f))
        }
        None => {
            if !unsigned.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            (unsigned, None)
        }
    };

    // Preserve leading zeros (`"00007"`, `"01.5"`) as text.
    if int_part.len() > 1 && int_part.starts_with('0') {
        return None;
    }
    // Preserve `"-0"` as text.
    if raw.starts_with('-') && int_part == "0" && frac_part.is_none() {
        return None;
    }
    // Never coerce >15-digit integers (IDs / card numbers) into Excel floats.
    if int_part.len() > 15 {
        return None;
    }

    let sig_digits = if int_part == "0" {
        frac_part
            .map(|f| f.trim_start_matches('0').len())
            .unwrap_or(1)
    } else {
        int_part.len() + frac_part.map_or(0, str::len)
    };
    if sig_digits > 15 {
        return None;
    }

    let n = raw.parse::<f64>().ok()?;
    if n.is_finite() && format_float(n) == raw {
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

struct DateTimeFormats {
    date: Format,
    datetime: Format,
    datetime_ms: Format,
    time: Format,
    time_ms: Format,
    duration: Format,
}

impl DateTimeFormats {
    fn new() -> Self {
        Self {
            date: Format::new().set_num_format("yyyy-mm-dd"),
            datetime: Format::new().set_num_format("yyyy-mm-dd hh:mm:ss"),
            datetime_ms: Format::new().set_num_format("yyyy-mm-dd hh:mm:ss.000"),
            time: Format::new().set_num_format("hh:mm:ss"),
            time_ms: Format::new().set_num_format("hh:mm:ss.000"),
            duration: Format::new().set_num_format("[h]:mm:ss"),
        }
    }
}

fn write_datetime_cell(
    ws: &mut Worksheet,
    r: u32,
    c: u16,
    dt: &CalamineDateTime,
    formats: &DateTimeFormats,
) -> Result<(), String> {
    if dt.is_duration() {
        if dt.as_f64().is_finite() {
            ws.write_number_with_format(r, c, dt.as_f64(), &formats.duration)
                .map_err(|e| format!("write duration ({r},{c}): {e}"))?;
        } else {
            ws.write_string(r, c, format_datetime(dt))
                .map_err(|e| format!("write duration string ({r},{c}): {e}"))?;
        }
        return Ok(());
    }

    let (y, mo, d, h, mi, s, ms) = dt.to_ymd_hms_milli();
    if let Ok(writer_dt) = WriterDateTime::from_ymd(y, mo, d)
        .and_then(|base| base.and_hms_milli(u16::from(h), mi, s, ms))
    {
        let fmt = if h == 0 && mi == 0 && s == 0 && ms == 0 {
            &formats.date
        } else if ms == 0 {
            &formats.datetime
        } else {
            &formats.datetime_ms
        };
        ws.write_datetime_with_format(r, c, &writer_dt, fmt)
            .map_err(|e| format!("write datetime ({r},{c}): {e}"))?;
        return Ok(());
    } else if dt.as_f64().is_finite() {
        if let Ok(writer_dt) = WriterDateTime::from_serial_datetime(dt.as_f64()) {
            ws.write_datetime_with_format(r, c, &writer_dt, &formats.datetime)
                .map_err(|e| format!("write serial datetime ({r},{c}): {e}"))?;
            return Ok(());
        }
    }

    ws.write_string(r, c, format_datetime(dt))
        .map_err(|e| format!("write datetime fallback ({r},{c}): {e}"))?;
    Ok(())
}

fn write_excel_cell(
    ws: &mut Worksheet,
    r: u32,
    c: u16,
    cell: &ExcelCell,
    formats: &DateTimeFormats,
) -> Result<(), String> {
    match cell {
        ExcelCell::Empty => Ok(()),
        ExcelCell::String(s) | ExcelCell::DateTimeIso(s) | ExcelCell::DurationIso(s) => {
            ws.write_string(r, c, s)
                .map_err(|e| format!("write string ({r},{c}): {e}"))?;
            Ok(())
        }
        ExcelCell::Int(i) => {
            if (-MAX_EXACT_F64_INT..=MAX_EXACT_F64_INT).contains(i) {
                ws.write_number(r, c, *i as f64)
                    .map_err(|e| format!("write int ({r},{c}): {e}"))?;
            } else {
                ws.write_string(r, c, i.to_string())
                    .map_err(|e| format!("write big int string ({r},{c}): {e}"))?;
            }
            Ok(())
        }
        ExcelCell::Float(f) => {
            if f.is_finite() {
                ws.write_number(r, c, *f)
                    .map_err(|e| format!("write number ({r},{c}): {e}"))?;
            } else {
                ws.write_string(r, c, f.to_string())
                    .map_err(|e| format!("write non-finite float string ({r},{c}): {e}"))?;
            }
            Ok(())
        }
        ExcelCell::Bool(b) => {
            ws.write_boolean(r, c, *b)
                .map_err(|e| format!("write bool ({r},{c}): {e}"))?;
            Ok(())
        }
        ExcelCell::DateTime(dt) => write_datetime_cell(ws, r, c, dt, formats),
        ExcelCell::Time(dt) => {
            let fmt = if dt.to_ymd_hms_milli().6 == 0 {
                &formats.time
            } else {
                &formats.time_ms
            };
            ws.write_number_with_format(r, c, dt.as_f64(), fmt)
                .map_err(|e| format!("write time ({r},{c}): {e}"))?;
            Ok(())
        }
        ExcelCell::Error(err) => {
            ws.write_string(r, c, format!("{err}"))
                .map_err(|e| format!("write error string ({r},{c}): {e}"))?;
            Ok(())
        }
        ExcelCell::Edited(val) => {
            if val.is_empty() {
                return Ok(());
            }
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
            Ok(())
        }
    }
}

/// Serializes one or more typed sheets as pure values into `.xlsx` bytes via `rust_xlsxwriter`.
/// Untouched cells preserve their exact original Excel type (never coercing original `String`
/// cells to numbers/booleans); always uses `write_string` for text (never `write_formula`) so
/// output is a pure-value workbook.
pub fn serialize_xlsx_bytes(sheets: &[(String, &[Vec<ExcelCell>])]) -> Result<Vec<u8>, String> {
    let mut workbook = Workbook::new();
    let mut used_names = std::collections::HashSet::<String>::new();
    let formats = DateTimeFormats::new();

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
            for (c_idx, cell) in row.iter().enumerate() {
                if matches!(cell, ExcelCell::Empty) {
                    continue;
                }
                let c = u16::try_from(c_idx)
                    .map_err(|_| format!("column index {c_idx} exceeds XLSX 16,384 limit"))?;
                write_excel_cell(ws, r, c, cell, &formats)?;
            }
        }
    }

    workbook
        .save_to_buffer()
        .map_err(|e| format!("serialize XLSX workbook: {e}"))
}
