//! Streaming CSV / TSV parser, sparse byte-offset indexer, and atomic writer
//! (ADR 0019 §2.3, Issue #206).
//!
//! Design goals:
//! - Never serialize a 100k-row CSV across IPC in one shot: `open()` performs a
//!   single zero-String-allocation `csv::ByteRecord` scan recording a byte
//!   position every `SPARSE_STRIDE` rows (~12 KiB for 100k rows).
//! - `read_window()` seeks directly to the nearest indexed block and reads only
//!   the requested viewport slice (`O(SPARSE_STRIDE + row_limit)`).
//! - Safety caps guard against OOM from malformed multi-megabyte cells or
//!   unbounded files (`MAX_FILE_BYTES`, `MAX_CELL_BYTES`, `MAX_ROW_BYTES`,
//!   `MAX_EDITABLE_ROWS`, `MAX_EDITABLE_BYTES`).

use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

/// One byte-offset checkpoint per 64 rows (~1,563 entries for 100,000 rows).
pub const SPARSE_STRIDE: usize = 64;

/// Maximum file size we will index/read (256 MiB).
pub const MAX_FILE_BYTES: u64 = 256 * 1024 * 1024;

/// Maximum bytes allowed in a single CSV field (1 MiB).
pub const MAX_CELL_BYTES: usize = 1024 * 1024;

/// Maximum total bytes allowed in a single CSV record (4 MiB).
pub const MAX_ROW_BYTES: usize = 4 * 1024 * 1024;

/// Above either threshold, the CSV opens in read-only streaming mode so
/// editing never attempts to materialize an oversized grid into RAM.
pub const MAX_EDITABLE_ROWS: usize = 200_000;
pub const MAX_EDITABLE_BYTES: u64 = 50 * 1024 * 1024;

const UTF8_BOM: [u8; 3] = [0xEF, 0xBB, 0xBF];

#[derive(Debug, Clone)]
pub struct CsvCheckpoint {
    pub byte: u64,
    pub line: u64,
    pub record: u64,
}

#[derive(Debug, Clone)]
pub struct CsvIndexedFile {
    pub path: PathBuf,
    pub delimiter: u8,
    pub has_bom: bool,
    pub total_rows: usize,
    pub total_cols: usize,
    pub read_only: bool,
    pub checkpoints: Vec<CsvCheckpoint>,
}

/// Detects the delimiter for a CSV/TSV file path.
/// `.tsv` always defaults to `\t`; `.csv` defaults to `,`.
pub fn detect_delimiter(path: &Path) -> u8 {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("tsv") => b'\t',
        _ => b',',
    }
}

fn build_reader(
    file: File,
    delimiter: u8,
    has_bom: bool,
) -> Result<csv::Reader<BufReader<File>>, String> {
    let mut reader = BufReader::with_capacity(64 * 1024, file);
    if has_bom {
        reader
            .seek(SeekFrom::Start(UTF8_BOM.len() as u64))
            .map_err(|e| format!("seek past UTF-8 BOM: {e}"))?;
    }
    Ok(csv::ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .delimiter(delimiter)
        .from_reader(reader))
}

fn validate_record_limits(rec: &csv::ByteRecord, row_idx: usize) -> Result<(), String> {
    let mut row_bytes = 0usize;
    for (col_idx, field) in rec.iter().enumerate() {
        if field.len() > MAX_CELL_BYTES {
            return Err(format!(
                "CSV_LIMIT_EXCEEDED: cell at row {}, col {} exceeds {} byte limit",
                row_idx + 1,
                col_idx + 1,
                MAX_CELL_BYTES
            ));
        }
        row_bytes = row_bytes.saturating_add(field.len());
        if row_bytes > MAX_ROW_BYTES {
            return Err(format!(
                "CSV_LIMIT_EXCEEDED: row {} exceeds {} byte limit",
                row_idx + 1,
                MAX_ROW_BYTES
            ));
        }
    }
    Ok(())
}

fn decode_record(rec: &csv::ByteRecord, col_offset: usize, col_limit: usize) -> Vec<String> {
    if col_limit == 0 || col_offset >= rec.len() {
        return Vec::new();
    }
    let end = rec.len().min(col_offset.saturating_add(col_limit));
    let mut out = Vec::with_capacity(end - col_offset);
    for idx in col_offset..end {
        let bytes = rec.get(idx).unwrap_or(&[]);
        out.push(String::from_utf8_lossy(bytes).into_owned());
    }
    out
}

fn decode_full_record(rec: &csv::ByteRecord) -> Vec<String> {
    let mut out = Vec::with_capacity(rec.len());
    for field in rec.iter() {
        out.push(String::from_utf8_lossy(field).into_owned());
    }
    out
}

/// Streams through a CSV/TSV file once to build a sparse byte-offset index.
pub fn index_csv_file(path: &Path) -> Result<CsvIndexedFile, String> {
    let meta =
        std::fs::metadata(path).map_err(|e| format!("read metadata {}: {e}", path.display()))?;
    let file_bytes = meta.len();
    if file_bytes > MAX_FILE_BYTES {
        return Err(format!(
            "CSV_LIMIT_EXCEEDED: file size ({file_bytes} bytes) exceeds {} MiB limit",
            MAX_FILE_BYTES / (1024 * 1024)
        ));
    }

    let delimiter = detect_delimiter(path);
    let mut probe = File::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
    let mut bom_buf = [0u8; 3];
    let n = probe
        .read(&mut bom_buf)
        .map_err(|e| format!("read header {}: {e}", path.display()))?;
    let has_bom = n == 3 && bom_buf == UTF8_BOM;
    probe
        .seek(SeekFrom::Start(0))
        .map_err(|e| format!("rewind {}: {e}", path.display()))?;

    let bom_offset = if has_bom { UTF8_BOM.len() as u64 } else { 0 };
    let mut rdr = build_reader(probe, delimiter, has_bom)?;
    let mut rec = csv::ByteRecord::new();
    let mut checkpoints = Vec::new();
    let mut total_rows = 0usize;
    let mut total_cols = 0usize;

    loop {
        let pos = rdr.position().clone();
        let got = rdr
            .read_byte_record(&mut rec)
            .map_err(|e| format!("parse CSV row {}: {e}", total_rows + 1))?;
        if !got {
            break;
        }
        validate_record_limits(&rec, total_rows)?;
        if total_rows.is_multiple_of(SPARSE_STRIDE) {
            // `csv::Reader::position().byte()` is relative to where `from_reader`
            // started (after the UTF-8 BOM), while `csv::Reader::seek` seeks the
            // underlying File from byte 0. Add `bom_offset` so every checkpoint
            // stores the true absolute file byte offset.
            checkpoints.push(CsvCheckpoint {
                byte: pos.byte().saturating_add(bom_offset),
                line: pos.line(),
                record: pos.record(),
            });
        }
        if rec.len() > total_cols {
            total_cols = rec.len();
        }
        total_rows += 1;
    }

    let read_only = total_rows > MAX_EDITABLE_ROWS || file_bytes > MAX_EDITABLE_BYTES;

    Ok(CsvIndexedFile {
        path: path.to_path_buf(),
        delimiter,
        has_bom,
        total_rows,
        total_cols,
        read_only,
        checkpoints,
    })
}

impl CsvIndexedFile {
    /// Reads a contiguous window of rows `[row_offset..row_offset+row_limit]`
    /// by seeking to the nearest sparse checkpoint.
    pub fn read_contiguous_window(
        &self,
        row_offset: usize,
        row_limit: usize,
        col_offset: usize,
        col_limit: usize,
    ) -> Result<Vec<Vec<String>>, String> {
        if row_limit == 0 || row_offset >= self.total_rows || self.checkpoints.is_empty() {
            return Ok(Vec::new());
        }

        let block_idx = (row_offset / SPARSE_STRIDE).min(self.checkpoints.len() - 1);
        let skip = row_offset - block_idx * SPARSE_STRIDE;
        let cp = &self.checkpoints[block_idx];

        let file =
            File::open(&self.path).map_err(|e| format!("open {}: {e}", self.path.display()))?;
        let mut rdr = build_reader(file, self.delimiter, self.has_bom)?;

        let mut pos = csv::Position::new();
        pos.set_byte(cp.byte)
            .set_line(cp.line)
            .set_record(cp.record);
        rdr.seek(pos)
            .map_err(|e| format!("seek CSV block {block_idx}: {e}"))?;

        let mut rec = csv::ByteRecord::new();
        for _ in 0..skip {
            let got = rdr
                .read_byte_record(&mut rec)
                .map_err(|e| format!("skip CSV row: {e}"))?;
            if !got {
                return Ok(Vec::new());
            }
        }

        let want = row_limit.min(self.total_rows - row_offset);
        let mut rows = Vec::with_capacity(want);
        for _ in 0..want {
            let got = rdr
                .read_byte_record(&mut rec)
                .map_err(|e| format!("read CSV window: {e}"))?;
            if !got {
                break;
            }
            rows.push(decode_record(&rec, col_offset, col_limit));
        }
        Ok(rows)
    }

    /// Reads an arbitrary ordered list of row indices (used when a sorted or
    /// filtered view requests a viewport page without loading the whole CSV).
    pub fn read_indexed_rows(
        &self,
        row_indices: &[usize],
        col_offset: usize,
        col_limit: usize,
    ) -> Result<Vec<Vec<String>>, String> {
        if row_indices.is_empty() || self.checkpoints.is_empty() {
            return Ok(Vec::new());
        }

        // Group requested rows by sparse block so we seek cleanly per block.
        let mut order: Vec<(usize, usize)> = row_indices.iter().copied().enumerate().collect();
        order.sort_by_key(|&(_, row_idx)| row_idx);

        let file =
            File::open(&self.path).map_err(|e| format!("open {}: {e}", self.path.display()))?;
        let mut rdr = build_reader(file, self.delimiter, self.has_bom)?;
        let mut rec = csv::ByteRecord::new();
        let mut results: Vec<Vec<String>> = vec![Vec::new(); row_indices.len()];

        let mut current_row: Option<usize> = None;
        for (out_slot, target_row) in order {
            if target_row >= self.total_rows {
                continue;
            }
            let target_block = (target_row / SPARSE_STRIDE).min(self.checkpoints.len() - 1);
            let need_seek = match current_row {
                None => true,
                Some(cur) => target_row < cur || target_row - cur > SPARSE_STRIDE,
            };
            if need_seek {
                let cp = &self.checkpoints[target_block];
                let mut pos = csv::Position::new();
                pos.set_byte(cp.byte)
                    .set_line(cp.line)
                    .set_record(cp.record);
                rdr.seek(pos)
                    .map_err(|e| format!("seek CSV block {target_block}: {e}"))?;
                current_row = Some(target_block * SPARSE_STRIDE);
            }
            let mut cur = current_row.unwrap_or(0);
            while cur <= target_row {
                let got = rdr
                    .read_byte_record(&mut rec)
                    .map_err(|e| format!("read CSV row {cur}: {e}"))?;
                if !got {
                    break;
                }
                if cur == target_row {
                    results[out_slot] = decode_record(&rec, col_offset, col_limit);
                }
                cur += 1;
            }
            current_row = Some(cur);
        }

        Ok(results)
    }

    /// Streams every row to `visitor(row_idx, &rec)` without materializing the
    /// entire file in RAM (used for sort/filter index construction on large CSVs).
    pub fn scan_records<F>(&self, mut visitor: F) -> Result<(), String>
    where
        F: FnMut(usize, &csv::ByteRecord),
    {
        let file =
            File::open(&self.path).map_err(|e| format!("open {}: {e}", self.path.display()))?;
        let mut rdr = build_reader(file, self.delimiter, self.has_bom)?;
        let mut rec = csv::ByteRecord::new();
        let mut row_idx = 0usize;
        while rdr
            .read_byte_record(&mut rec)
            .map_err(|e| format!("scan CSV row {}: {e}", row_idx + 1))?
        {
            visitor(row_idx, &rec);
            row_idx += 1;
        }
        Ok(())
    }

    /// Materializes all rows into an in-memory mutable grid (only allowed when
    /// `!self.read_only`).
    pub fn load_all_rows(&self) -> Result<Vec<Vec<String>>, String> {
        if self.read_only {
            return Err("TABLE_READ_ONLY: file exceeds editable threshold".to_string());
        }
        let mut rows = Vec::with_capacity(self.total_rows);
        self.scan_records(|_, rec| {
            rows.push(decode_full_record(rec));
        })?;
        Ok(rows)
    }
}

/// Serializes a 2D string grid to CSV/TSV bytes, optionally prepending a UTF-8 BOM.
pub fn serialize_csv_bytes(
    rows: &[Vec<String>],
    delimiter: u8,
    include_bom: bool,
) -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    if include_bom {
        buf.extend_from_slice(&UTF8_BOM);
    }
    {
        let mut wtr = csv::WriterBuilder::new()
            .delimiter(delimiter)
            .from_writer(&mut buf);
        for row in rows {
            wtr.write_record(row)
                .map_err(|e| format!("write CSV record: {e}"))?;
        }
        wtr.flush().map_err(|e| format!("flush CSV writer: {e}"))?;
    }
    Ok(buf)
}
