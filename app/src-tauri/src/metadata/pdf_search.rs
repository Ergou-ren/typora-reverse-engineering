//! PDF full-text (FTS5) and annotation search over `metadata.sqlite` (ADR 0005 §2.5, ADR 0009 §2.6).
//!
//! All reads/writes run on the dedicated `metadata-db` thread. Selective NFKC
//! and cross-line normalization (`text_norm`) ensure line breaks, line-ending
//! hyphens, Kangxi radicals, and ligatures match consistently while mapping
//! highlight ranges back to exact UTF-16 code-unit positions inside snippets.

use rusqlite::{Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};

use super::text_norm::{contains_cjk, normalize_pdf_search_text};

pub const MAX_PDF_BATCH_PAGES: usize = 200;
pub const MAX_PDF_PAGE_TEXT_BYTES: usize = 512 * 1024;
const MAX_MATCHES_PER_PDF_FILE: usize = 5;
const MAX_MATCHES_PER_SNIPPET: usize = 32;
const MAX_TOTAL_PDF_MATCHES: usize = 2000;
const SNIPPET_MAX_CHARS: usize = 200;
const SNIPPET_CONTEXT_BEFORE_CHARS: usize = 40;
const MAX_QUERY_BYTES: usize = 1024;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfTextPageInput {
    pub page_index: i64,
    pub text: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfSearchOptions {
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default)]
    pub regex: bool,
    #[serde(default)]
    pub whole_word: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PdfSearchMatch {
    /// `"page"` for indexed PDF page text, `"annotation"` for annotation quote or note.
    pub kind: String,
    /// 1-based PDF page number.
    pub page: i64,
    /// Snippet text clipped cleanly on Unicode character boundaries.
    pub snippet: String,
    /// UTF-16 code-unit highlight spans `(start, end)` within `snippet`.
    pub ranges: Vec<(usize, usize)>,
    pub clipped_start: bool,
    pub clipped_end: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub annotation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub annotation_field: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PdfSearchDocumentResult {
    pub document_id: String,
    pub path: String,
    pub matches: Vec<PdfSearchMatch>,
    pub total_in_file: usize,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PdfSearchResponse {
    pub results: Vec<PdfSearchDocumentResult>,
    pub truncated: bool,
    pub regex_skipped: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notice: Option<String>,
}

impl PdfSearchResponse {
    pub(crate) fn empty() -> Self {
        Self {
            results: Vec::new(),
            truncated: false,
            regex_skipped: false,
            notice: None,
        }
    }
}

pub fn validate_pdf_pages(pages: &[PdfTextPageInput], max_page_number: i64) -> Result<(), String> {
    if pages.len() > MAX_PDF_BATCH_PAGES {
        return Err(format!(
            "pdf text batch exceeds maximum size ({MAX_PDF_BATCH_PAGES} pages)"
        ));
    }
    for p in pages {
        if p.page_index < 0 || p.page_index >= max_page_number {
            return Err(format!("invalid pageIndex {}", p.page_index));
        }
        if p.text.len() > MAX_PDF_PAGE_TEXT_BYTES {
            return Err(format!(
                "page {} text exceeds maximum size ({MAX_PDF_PAGE_TEXT_BYTES} bytes)",
                p.page_index
            ));
        }
    }
    Ok(())
}

pub fn handle_pdf_text_status(conn: &Connection, document_id: &str) -> Result<Vec<i64>, String> {
    let mut stmt = conn
        .prepare("SELECT page_index FROM pdf_text WHERE document_id = ?1 ORDER BY page_index ASC")
        .map_err(|e| format!("prepare pdf_text_status: {e}"))?;
    let rows = stmt
        .query_map([document_id], |row| row.get::<_, i64>(0))
        .map_err(|e| format!("query pdf_text_status: {e}"))?;
    let mut out = Vec::new();
    for item in rows {
        out.push(item.map_err(|e| format!("read pdf_text_status row: {e}"))?);
    }
    Ok(out)
}

pub fn handle_pdf_text_upsert_batch(
    conn: &mut Connection,
    document_id: &str,
    pages: &[PdfTextPageInput],
) -> Result<(), String> {
    if pages.is_empty() {
        return Ok(());
    }
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("begin pdf_text_upsert_batch: {e}"))?;
    {
        let mut stmt = tx
            .prepare(
                "INSERT INTO pdf_text (document_id, page_index, text)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(document_id, page_index) DO UPDATE SET text = excluded.text",
            )
            .map_err(|e| format!("prepare pdf_text upsert: {e}"))?;
        for page in pages {
            let normalized = normalize_pdf_search_text(&page.text).text;
            stmt.execute((document_id, page.page_index, &normalized))
                .map_err(|e| format!("upsert pdf_text page {}: {e}", page.page_index))?;
        }
    }
    tx.commit()
        .map_err(|e| format!("commit pdf_text_upsert_batch: {e}"))?;
    Ok(())
}

fn is_word_char(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_'
}

fn check_word_boundaries(haystack: &str, start: usize, end: usize, needle: &str) -> bool {
    let first_is_word = needle.chars().next().map(is_word_char).unwrap_or(false);
    let last_is_word = needle.chars().last().map(is_word_char).unwrap_or(false);
    if first_is_word {
        if let Some(prev) = haystack[..start].chars().next_back() {
            if is_word_char(prev) {
                return false;
            }
        }
    }
    if last_is_word {
        if let Some(next) = haystack[end..].chars().next() {
            if is_word_char(next) {
                return false;
            }
        }
    }
    true
}

/// Builds a char-by-char lowercased version of `s` (folding Greek final sigma
/// `ς` to `σ` so uppercase `Σ` and lowercase `ς`/`σ` match symmetrically)
/// together with per-byte maps back to `s`'s original UTF-8 byte spans, safely
/// handling Unicode chars whose lowercase expansion changes byte length (e.g. `İ`).
fn lowercase_with_map(s: &str) -> (String, Vec<usize>, Vec<usize>) {
    let mut lower = String::with_capacity(s.len());
    let mut starts = Vec::with_capacity(s.len());
    let mut ends = Vec::with_capacity(s.len());
    for (idx, ch) in s.char_indices() {
        let end = idx + ch.len_utf8();
        for raw_lc in ch.to_lowercase() {
            let lc = if raw_lc == '\u{03C2}' {
                '\u{03C3}'
            } else {
                raw_lc
            };
            lower.push(lc);
            for _ in 0..lc.len_utf8() {
                starts.push(idx);
                ends.push(end);
            }
        }
    }
    (lower, starts, ends)
}

/// Finds all non-overlapping matches of already-normalized `norm_query` inside
/// already-normalized `norm_text` without re-normalizing, returning exact UTF-8
/// byte spans inside `norm_text`.
pub(crate) fn find_matches_in_normalized(
    norm_text: &str,
    norm_query: &str,
    case_sensitive: bool,
    whole_word: bool,
) -> Vec<(usize, usize)> {
    if norm_query.is_empty() || norm_text.is_empty() {
        return Vec::new();
    }

    let mut out = Vec::new();
    if case_sensitive {
        let mut from = 0usize;
        while from <= norm_text.len().saturating_sub(norm_query.len()) {
            let Some(rel) = norm_text[from..].find(norm_query) else {
                break;
            };
            let start = from + rel;
            let end = start + norm_query.len();
            if !whole_word || check_word_boundaries(norm_text, start, end, norm_query) {
                out.push((start, end));
                from = end;
            } else {
                let step = norm_text[start..]
                    .chars()
                    .next()
                    .map(|c| c.len_utf8())
                    .unwrap_or(1);
                from = start + step;
            }
        }
    } else {
        let (hay_lower, low_starts, low_ends) = lowercase_with_map(norm_text);
        let (needle_lower, _, _) = lowercase_with_map(norm_query);
        if needle_lower.is_empty() {
            return Vec::new();
        }
        let mut from = 0usize;
        while from <= hay_lower.len().saturating_sub(needle_lower.len()) {
            let Some(rel) = hay_lower[from..].find(&needle_lower) else {
                break;
            };
            let lstart = from + rel;
            let lend = lstart + needle_lower.len();
            let norm_start = low_starts[lstart];
            let norm_end = low_ends[lend - 1];
            if !whole_word || check_word_boundaries(norm_text, norm_start, norm_end, norm_query) {
                out.push((norm_start, norm_end));
                // Advance past any remaining bytes of a multi-char lowercase expansion
                // (e.g. `İ` -> `i\u{0307}`) so matches never overlap in `norm_text`.
                let mut next_from = lend;
                while next_from < low_starts.len() && low_starts[next_from] < norm_end {
                    next_from += 1;
                }
                from = next_from;
            } else {
                let step = hay_lower[lstart..]
                    .chars()
                    .next()
                    .map(|c| c.len_utf8())
                    .unwrap_or(1);
                from = lstart + step;
            }
        }
    }
    out
}

/// Finds all non-overlapping matches of normalized `norm_query` inside
/// `raw_text` (applying selective NFKC + cross-line normalization before
/// matching) and returns exact UTF-8 byte spans inside `raw_text`.
pub(crate) fn find_matches_in_original(
    raw_text: &str,
    norm_query: &str,
    case_sensitive: bool,
    whole_word: bool,
) -> Vec<(usize, usize)> {
    if norm_query.is_empty() || raw_text.is_empty() {
        return Vec::new();
    }
    let norm = normalize_pdf_search_text(raw_text);
    if norm.text.is_empty() {
        return Vec::new();
    }

    let mut out = Vec::new();
    let mut last_orig_end = 0usize;
    for (start, end) in
        find_matches_in_normalized(&norm.text, norm_query, case_sensitive, whole_word)
    {
        if let Some((orig_start, orig_end)) = norm.map_range(start, end) {
            if orig_start >= last_orig_end {
                out.push((orig_start, orig_end));
                last_orig_end = orig_end;
            }
        }
    }
    out
}

fn byte_offset_to_utf16(s: &str, byte_idx: usize) -> usize {
    let clamped = byte_idx.min(s.len());
    s[..clamped].encode_utf16().count()
}

/// Builds a display snippet around the first match in `text` (clipped on
/// Unicode char boundaries) and converts highlight ranges to UTF-16 code-unit
/// offsets for JS rendering.
pub(crate) fn build_snippet(
    text: &str,
    orig_ranges: &[(usize, usize)],
) -> (String, Vec<(usize, usize)>, bool, bool) {
    let char_indices: Vec<(usize, char)> = text.char_indices().collect();
    let total_chars = char_indices.len();
    if total_chars == 0 {
        return (String::new(), Vec::new(), false, false);
    }

    let first_byte = orig_ranges.first().map(|r| r.0).unwrap_or(0);
    let first_char_idx = char_indices
        .binary_search_by_key(&first_byte, |(b, _)| *b)
        .unwrap_or_else(|i| i.saturating_sub(1));

    let (win_char_start, win_char_end) = if total_chars <= SNIPPET_MAX_CHARS {
        (0, total_chars)
    } else {
        let start = first_char_idx.saturating_sub(SNIPPET_CONTEXT_BEFORE_CHARS);
        let end = (start + SNIPPET_MAX_CHARS).min(total_chars);
        let adjusted_start = end.saturating_sub(SNIPPET_MAX_CHARS);
        (adjusted_start, end)
    };

    let win_byte_start = char_indices[win_char_start].0;
    let win_byte_end = if win_char_end < total_chars {
        char_indices[win_char_end].0
    } else {
        text.len()
    };

    let snippet = text[win_byte_start..win_byte_end].to_string();
    let mut utf16_ranges = Vec::new();
    for &(s, e) in orig_ranges.iter().take(MAX_MATCHES_PER_SNIPPET) {
        if e <= win_byte_start || s >= win_byte_end {
            continue;
        }
        let rel_s = s.saturating_sub(win_byte_start);
        let rel_e = e.min(win_byte_end).saturating_sub(win_byte_start);
        if rel_e > rel_s {
            utf16_ranges.push((
                byte_offset_to_utf16(&snippet, rel_s),
                byte_offset_to_utf16(&snippet, rel_e),
            ));
        }
    }

    (
        snippet,
        utf16_ranges,
        win_byte_start > 0,
        win_byte_end < text.len(),
    )
}

/// Extracts alphanumeric tokens and constructs a safe FTS5 MATCH expression.
/// Returns `None` when the query contains CJK (where `unicode61` does not
/// segment mid-compound substrings) or has no indexable alphanumeric tokens.
pub(crate) fn build_fts5_query(norm_query: &str, whole_word: bool) -> Option<String> {
    if contains_cjk(norm_query) {
        return None;
    }
    let tokens: Vec<&str> = norm_query
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty())
        .collect();
    if tokens.is_empty() {
        return None;
    }
    let mut parts = Vec::with_capacity(tokens.len());
    for (idx, tok) in tokens.iter().enumerate() {
        let escaped = tok.replace('"', "\"\"");
        if !whole_word && idx + 1 == tokens.len() {
            parts.push(format!("\"{escaped}\"*"));
        } else {
            parts.push(format!("\"{escaped}\""));
        }
    }
    Some(parts.join(" "))
}

struct DocAccumulator {
    document_id: String,
    path: String,
    matches: Vec<PdfSearchMatch>,
    total_in_file: usize,
}

fn push_doc_match(
    docs: &mut HashMap<String, DocAccumulator>,
    document_id: &str,
    path: &str,
    hit_count: usize,
    item: PdfSearchMatch,
) {
    let entry = docs
        .entry(document_id.to_string())
        .or_insert_with(|| DocAccumulator {
            document_id: document_id.to_string(),
            path: path.to_string(),
            matches: Vec::new(),
            total_in_file: 0,
        });
    entry.total_in_file += hit_count;
    entry.matches.push(item);
}

/// Returns the longest contiguous segment of `s` made of characters whose
/// lowercase and uppercase mappings are identical (e.g. CJK, digits,
/// punctuation), excluding U+0307 (which can be synthesized by lowercasing `İ`).
fn longest_case_invariant_segment(s: &str) -> Option<&str> {
    let mut best: Option<&str> = None;
    let mut best_chars = 0usize;
    let mut seg_start: Option<usize> = None;
    let mut seg_chars = 0usize;

    for (idx, ch) in s.char_indices() {
        let invariant = ch != '\u{0307}' && ch.to_lowercase().eq(ch.to_uppercase());
        if invariant {
            if seg_start.is_none() {
                seg_start = Some(idx);
                seg_chars = 0;
            }
            seg_chars += 1;
        } else if let Some(start) = seg_start.take() {
            if seg_chars > best_chars {
                best_chars = seg_chars;
                best = Some(&s[start..idx]);
            }
            seg_chars = 0;
        }
    }
    if let Some(start) = seg_start {
        if seg_chars > best_chars {
            best = Some(&s[start..]);
        }
    }
    best
}

/// Extracts a safe SQL `instr(p.text, ?)` prefilter substring for the fallback
/// scan path so SQLite filters non-matching pages before rows reach Rust.
pub(crate) fn sql_scan_prefilter(norm_query: &str, case_sensitive: bool) -> Option<&str> {
    if norm_query.is_empty() {
        return None;
    }
    if case_sensitive {
        return Some(norm_query);
    }
    longest_case_invariant_segment(norm_query)
}

#[inline]
pub(crate) fn is_search_cancelled(generation: u64, latest_generation: &AtomicU64) -> bool {
    latest_generation.load(Ordering::Acquire) != generation
}

pub fn handle_list_pdf_documents(conn: &Connection) -> Result<Vec<(String, String)>, String> {
    let mut stmt = conn
        .prepare("SELECT id, path FROM documents WHERE kind = 'pdf'")
        .map_err(|e| format!("prepare list_pdf_documents: {e}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| format!("query list_pdf_documents: {e}"))?;
    let mut out = Vec::new();
    for item in rows {
        out.push(item.map_err(|e| format!("read list_pdf_documents row: {e}"))?);
    }
    Ok(out)
}

#[allow(clippy::too_many_arguments)]
fn process_page_row(
    doc_id: String,
    path: String,
    page_index: i64,
    text: String,
    norm_query: &str,
    options: &PdfSearchOptions,
    docs: &mut HashMap<String, DocAccumulator>,
    total_matches: &mut usize,
    truncated: &mut bool,
) {
    // `pdf_text.text` is already normalized at upsert time; match directly
    // without normalizing a second time.
    let hits = find_matches_in_normalized(
        &text,
        norm_query,
        options.case_sensitive,
        options.whole_word,
    );
    if hits.is_empty() {
        return;
    }
    let hit_count = hits.len();
    *total_matches += hit_count;
    let (snippet, ranges, clipped_start, clipped_end) = build_snippet(&text, &hits);
    push_doc_match(
        docs,
        &doc_id,
        &path,
        hit_count,
        PdfSearchMatch {
            kind: "page".to_string(),
            page: page_index + 1,
            snippet,
            ranges,
            clipped_start,
            clipped_end,
            annotation_id: None,
            annotation_field: None,
        },
    );
    if *total_matches >= MAX_TOTAL_PDF_MATCHES {
        *truncated = true;
    }
}

pub fn handle_search_pdf(
    conn: &Connection,
    query: &str,
    options: &PdfSearchOptions,
    allowed_document_ids: &[String],
    generation: u64,
    latest_generation: &AtomicU64,
) -> Result<PdfSearchResponse, String> {
    if query.len() > MAX_QUERY_BYTES {
        return Err(format!(
            "search query exceeds maximum size ({MAX_QUERY_BYTES} bytes)"
        ));
    }
    if is_search_cancelled(generation, latest_generation) {
        return Ok(PdfSearchResponse::empty());
    }
    let norm_query = normalize_pdf_search_text(query).text;
    if norm_query.is_empty() || allowed_document_ids.is_empty() {
        return Ok(PdfSearchResponse::empty());
    }
    let allowed_ids_json = serde_json::to_string(allowed_document_ids)
        .map_err(|e| format!("encode allowed_document_ids: {e}"))?;

    let mut docs: HashMap<String, DocAccumulator> = HashMap::new();
    let mut total_matches = 0usize;
    let mut truncated = false;

    // 1. Search indexed PDF page text via FTS5 (falling back to SQL-prefiltered
    //    scan for CJK or non-alphanumeric queries where `unicode61` cannot match
    //    arbitrary character boundaries).
    if let Some(fts_expr) = build_fts5_query(&norm_query, options.whole_word) {
        let mut stmt = conn
            .prepare(
                "SELECT p.document_id, d.path, p.page_index, p.text
                 FROM pdf_text_fts f
                 JOIN pdf_text p ON p.rowid = f.rowid
                 JOIN documents d ON d.id = p.document_id
                 WHERE d.kind = 'pdf'
                   AND p.document_id IN (SELECT value FROM json_each(?2))
                   AND pdf_text_fts MATCH ?1
                 ORDER BY d.path ASC, p.page_index ASC",
            )
            .map_err(|e| format!("prepare pdf_text_fts query: {e}"))?;
        let mut rows = stmt
            .query([&fts_expr, &allowed_ids_json])
            .map_err(|e| format!("execute pdf_text_fts query: {e}"))?;
        while let Some(row) = rows
            .next()
            .map_err(|e| format!("read pdf_text_fts row: {e}"))?
        {
            if is_search_cancelled(generation, latest_generation) {
                return Ok(PdfSearchResponse::empty());
            }
            let doc_id: String = row.get(0).map_err(|e| format!("read doc_id: {e}"))?;
            let path: String = row.get(1).map_err(|e| format!("read path: {e}"))?;
            let page_index: i64 = row.get(2).map_err(|e| format!("read page_index: {e}"))?;
            let text: String = row.get(3).map_err(|e| format!("read text: {e}"))?;
            process_page_row(
                doc_id,
                path,
                page_index,
                text,
                &norm_query,
                options,
                &mut docs,
                &mut total_matches,
                &mut truncated,
            );
            if truncated {
                break;
            }
        }
    } else if let Some(prefilter) = sql_scan_prefilter(&norm_query, options.case_sensitive) {
        let mut stmt = conn
            .prepare(
                "SELECT p.document_id, d.path, p.page_index, p.text
                 FROM pdf_text p
                 JOIN documents d ON d.id = p.document_id
                 WHERE d.kind = 'pdf'
                   AND p.document_id IN (SELECT value FROM json_each(?1))
                   AND instr(p.text, ?2) > 0
                 ORDER BY d.path ASC, p.page_index ASC",
            )
            .map_err(|e| format!("prepare pdf_text prefiltered scan: {e}"))?;
        let mut rows = stmt
            .query([allowed_ids_json.as_str(), prefilter])
            .map_err(|e| format!("execute pdf_text prefiltered scan: {e}"))?;
        while let Some(row) = rows
            .next()
            .map_err(|e| format!("read pdf_text prefiltered row: {e}"))?
        {
            if is_search_cancelled(generation, latest_generation) {
                return Ok(PdfSearchResponse::empty());
            }
            let doc_id: String = row.get(0).map_err(|e| format!("read doc_id: {e}"))?;
            let path: String = row.get(1).map_err(|e| format!("read path: {e}"))?;
            let page_index: i64 = row.get(2).map_err(|e| format!("read page_index: {e}"))?;
            let text: String = row.get(3).map_err(|e| format!("read text: {e}"))?;
            process_page_row(
                doc_id,
                path,
                page_index,
                text,
                &norm_query,
                options,
                &mut docs,
                &mut total_matches,
                &mut truncated,
            );
            if truncated {
                break;
            }
        }
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT p.document_id, d.path, p.page_index, p.text
                 FROM pdf_text p
                 JOIN documents d ON d.id = p.document_id
                 WHERE d.kind = 'pdf'
                   AND p.document_id IN (SELECT value FROM json_each(?1))
                 ORDER BY d.path ASC, p.page_index ASC",
            )
            .map_err(|e| format!("prepare pdf_text scan: {e}"))?;
        let mut rows = stmt
            .query([&allowed_ids_json])
            .map_err(|e| format!("execute pdf_text scan: {e}"))?;
        while let Some(row) = rows.next().map_err(|e| format!("read pdf_text row: {e}"))? {
            if is_search_cancelled(generation, latest_generation) {
                return Ok(PdfSearchResponse::empty());
            }
            let doc_id: String = row.get(0).map_err(|e| format!("read doc_id: {e}"))?;
            let path: String = row.get(1).map_err(|e| format!("read path: {e}"))?;
            let page_index: i64 = row.get(2).map_err(|e| format!("read page_index: {e}"))?;
            let text: String = row.get(3).map_err(|e| format!("read text: {e}"))?;
            process_page_row(
                doc_id,
                path,
                page_index,
                text,
                &norm_query,
                options,
                &mut docs,
                &mut total_matches,
                &mut truncated,
            );
            if truncated {
                break;
            }
        }
    }

    // 2. Search PDF annotation quotes (`anchor_json.quote.exact`) and notes (`note`).
    if !truncated {
        if is_search_cancelled(generation, latest_generation) {
            return Ok(PdfSearchResponse::empty());
        }
        let mut stmt = conn
            .prepare(
                "SELECT a.id, a.document_id, d.path, a.page_index, a.anchor_json, a.note
                 FROM annotations a
                 JOIN documents d ON d.id = a.document_id
                 WHERE d.kind = 'pdf'
                   AND a.document_id IN (SELECT value FROM json_each(?1))
                 ORDER BY d.path ASC, a.page_index ASC, a.created_at ASC, a.id ASC",
            )
            .map_err(|e| format!("prepare annotation search: {e}"))?;
        let mut rows = stmt
            .query([&allowed_ids_json])
            .map_err(|e| format!("execute annotation search: {e}"))?;

        while let Some(row) = rows
            .next()
            .map_err(|e| format!("read annotation search row: {e}"))?
        {
            if is_search_cancelled(generation, latest_generation) {
                return Ok(PdfSearchResponse::empty());
            }
            let ann_id: String = row.get(0).map_err(|e| format!("read ann_id: {e}"))?;
            let doc_id: String = row.get(1).map_err(|e| format!("read doc_id: {e}"))?;
            let path: String = row.get(2).map_err(|e| format!("read path: {e}"))?;
            let page_index: i64 = row.get(3).map_err(|e| format!("read page_index: {e}"))?;
            let anchor_raw: String = row.get(4).map_err(|e| format!("read anchor_json: {e}"))?;
            let note: String = row.get(5).map_err(|e| format!("read note: {e}"))?;

            if !note.is_empty() {
                let note_hits = find_matches_in_original(
                    &note,
                    &norm_query,
                    options.case_sensitive,
                    options.whole_word,
                );
                if !note_hits.is_empty() {
                    let hit_count = note_hits.len();
                    total_matches += hit_count;
                    let (snippet, ranges, clipped_start, clipped_end) =
                        build_snippet(&note, &note_hits);
                    push_doc_match(
                        &mut docs,
                        &doc_id,
                        &path,
                        hit_count,
                        PdfSearchMatch {
                            kind: "annotation".to_string(),
                            page: page_index + 1,
                            snippet,
                            ranges,
                            clipped_start,
                            clipped_end,
                            annotation_id: Some(ann_id.clone()),
                            annotation_field: Some("note".to_string()),
                        },
                    );
                    if total_matches >= MAX_TOTAL_PDF_MATCHES {
                        truncated = true;
                        break;
                    }
                }
            }

            if let Ok(anchor_val) = serde_json::from_str::<Value>(&anchor_raw) {
                if let Some(exact) = anchor_val
                    .get("quote")
                    .and_then(|q| q.get("exact"))
                    .and_then(|v| v.as_str())
                {
                    if !exact.is_empty() {
                        let quote_hits = find_matches_in_original(
                            exact,
                            &norm_query,
                            options.case_sensitive,
                            options.whole_word,
                        );
                        if !quote_hits.is_empty() {
                            let hit_count = quote_hits.len();
                            total_matches += hit_count;
                            let (snippet, ranges, clipped_start, clipped_end) =
                                build_snippet(exact, &quote_hits);
                            push_doc_match(
                                &mut docs,
                                &doc_id,
                                &path,
                                hit_count,
                                PdfSearchMatch {
                                    kind: "annotation".to_string(),
                                    page: page_index + 1,
                                    snippet,
                                    ranges,
                                    clipped_start,
                                    clipped_end,
                                    annotation_id: Some(ann_id.clone()),
                                    annotation_field: Some("quote".to_string()),
                                },
                            );
                            if total_matches >= MAX_TOTAL_PDF_MATCHES {
                                truncated = true;
                                break;
                            }
                        }
                    }
                }
            }
        }
    }

    let mut results: Vec<PdfSearchDocumentResult> = docs
        .into_values()
        .map(|mut acc| {
            acc.matches.sort_by(|a, b| {
                a.page
                    .cmp(&b.page)
                    .then_with(|| a.kind.cmp(&b.kind))
                    .then_with(|| a.annotation_id.cmp(&b.annotation_id))
            });
            acc.matches.truncate(MAX_MATCHES_PER_PDF_FILE);
            PdfSearchDocumentResult {
                document_id: acc.document_id,
                path: acc.path,
                matches: acc.matches,
                total_in_file: acc.total_in_file,
            }
        })
        .collect();
    results.sort_by(|a, b| {
        a.path
            .cmp(&b.path)
            .then_with(|| a.document_id.cmp(&b.document_id))
    });

    Ok(PdfSearchResponse {
        results,
        truncated,
        regex_skipped: false,
        notice: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn greek_final_sigma_matches_case_insensitively() {
        let text = "Greek term ΛΟΓΟΣ and lowercase λογος appear here";
        let upper_hits = find_matches_in_original(text, "ΛΟΓΟΣ", false, true);
        assert_eq!(upper_hits.len(), 2);
        assert_eq!(&text[upper_hits[0].0..upper_hits[0].1], "ΛΟΓΟΣ");
        assert_eq!(&text[upper_hits[1].0..upper_hits[1].1], "λογος");

        let lower_hits = find_matches_in_original(text, "λογος", false, true);
        assert_eq!(lower_hits.len(), 2);
        assert_eq!(&text[lower_hits[0].0..lower_hits[0].1], "ΛΟΓΟΣ");
        assert_eq!(&text[lower_hits[1].0..lower_hits[1].1], "λογος");
    }

    #[test]
    fn sql_scan_prefilter_picks_longest_case_invariant_segment() {
        assert_eq!(sql_scan_prefilter("神经网络", false), Some("神经网络"));
        assert_eq!(
            sql_scan_prefilter("Transformer 深度神经网络 v2", false),
            Some(" 深度神经网络 ")
        );
        assert_eq!(
            sql_scan_prefilter("MixedCase 神经网络", true),
            Some("MixedCase 神经网络")
        );
        // Pure Latin letters have distinct upper/lower forms -> no safe case-insensitive prefilter.
        assert_eq!(sql_scan_prefilter("AlphaBeta", false), None);
        // Combining dot above can be produced by lowercasing `İ` -> excluded for case-insensitive prefilter.
        assert_eq!(sql_scan_prefilter("\u{0307}", false), None);
        assert_eq!(sql_scan_prefilter("\u{0307}", true), Some("\u{0307}"));
    }

    #[test]
    fn find_matches_in_normalized_handles_case_expansion_without_overlap() {
        let norm_text = "İstanbul İi";
        let hits = find_matches_in_normalized(norm_text, "i", false, false);
        assert_eq!(hits.len(), 3);
        assert_eq!(&norm_text[hits[0].0..hits[0].1], "İ");
        assert_eq!(&norm_text[hits[1].0..hits[1].1], "İ");
        assert_eq!(&norm_text[hits[2].0..hits[2].1], "i");
        // Strictly non-overlapping byte spans.
        for pair in hits.windows(2) {
            assert!(pair[0].1 <= pair[1].0);
        }
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct SharedTextNormCase {
        name: Option<String>,
        input: String,
        normalized: String,
        query: Option<String>,
        case_sensitive: Option<bool>,
        whole_word: Option<bool>,
        matches: Option<Vec<[usize; 2]>>,
    }

    #[test]
    fn shared_text_norm_fixture_cases_match_rust() {
        let raw = include_str!("../../../fixtures/text-norm/cases.json");
        let cases: Vec<SharedTextNormCase> =
            serde_json::from_str(raw).expect("parse shared text-norm fixture");
        assert!(!cases.is_empty());

        for (idx, case) in cases.iter().enumerate() {
            let label = case.name.as_deref().unwrap_or("unnamed");
            let norm = normalize_pdf_search_text(&case.input);
            assert_eq!(
                norm.text, case.normalized,
                "case #{idx} ({label}): normalized text mismatch"
            );

            if let (Some(query), Some(expected)) = (&case.query, &case.matches) {
                let norm_query = normalize_pdf_search_text(query).text;
                let hits = find_matches_in_original(
                    &case.input,
                    &norm_query,
                    case.case_sensitive.unwrap_or(false),
                    case.whole_word.unwrap_or(false),
                );
                let char_spans: Vec<[usize; 2]> = hits
                    .into_iter()
                    .map(|(b_start, b_end)| {
                        [
                            case.input[..b_start].chars().count(),
                            case.input[..b_end].chars().count(),
                        ]
                    })
                    .collect();
                assert_eq!(
                    &char_spans, expected,
                    "case #{idx} ({label}): match character spans mismatch"
                );
            }
        }
    }
}
