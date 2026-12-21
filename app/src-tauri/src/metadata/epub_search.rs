//! EPUB full-text (FTS5) extraction, indexing, and search over `metadata.sqlite`
//! (ADR 0005 §2.5, ADR 0016 §2.4, Issue #151).
//!
//! Chapters are extracted streaming one spine entry at a time on a background
//! thread using the existing `zip` + `quick-xml` parser (`crate::epub`),
//! stripped of `<script>`/`<style>`/`<head>` content, normalized via
//! `text_norm::normalize_pdf_search_text`, and written in batches to
//! `epub_text` / `epub_text_fts` on the dedicated `metadata-db` thread.

use quick_xml::escape::unescape;
use quick_xml::events::Event;
use quick_xml::Reader;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::sync::atomic::AtomicU64;
use zip::ZipArchive;

use crate::epub::{parse_epub_archive, read_zip_entry_bounded, MAX_CHAPTER_BYTES};

use super::pdf_search::{
    build_fts5_query, build_snippet, find_matches_in_normalized, find_matches_in_original,
    is_search_cancelled, sql_scan_prefilter, PdfSearchOptions,
};
use super::text_norm::normalize_pdf_search_text;

pub const MAX_EPUB_BATCH_CHAPTERS: usize = 16;
pub const MAX_EPUB_CHAPTER_TEXT_BYTES: usize = 512 * 1024;
const MAX_MATCHES_PER_EPUB_FILE: usize = 5;
const MAX_TOTAL_EPUB_MATCHES: usize = 2000;
const MAX_QUERY_BYTES: usize = 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EpubTextChapterInput {
    pub spine_index: i64,
    pub chapter_title: String,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EpubSearchMatch {
    /// `"chapter"` for indexed EPUB chapter text, `"annotation"` for annotation quote or note.
    pub kind: String,
    /// 0-based spine index of the chapter.
    pub spine_index: i64,
    /// Human-readable chapter title (empty when the spine item has no TOC label).
    pub chapter_title: String,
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
pub struct EpubSearchDocumentResult {
    pub document_id: String,
    pub path: String,
    pub matches: Vec<EpubSearchMatch>,
    pub total_in_file: usize,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EpubSearchResponse {
    pub results: Vec<EpubSearchDocumentResult>,
    pub truncated: bool,
    pub regex_skipped: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notice: Option<String>,
}

impl EpubSearchResponse {
    pub(crate) fn empty() -> Self {
        Self {
            results: Vec::new(),
            truncated: false,
            regex_skipped: false,
            notice: None,
        }
    }
}

fn is_skipped_tag(local_lower: &str) -> bool {
    matches!(
        local_lower,
        "script" | "style" | "noscript" | "head" | "title" | "svg"
    )
}

fn is_block_tag(local_lower: &str) -> bool {
    matches!(
        local_lower,
        "p" | "div"
            | "section"
            | "article"
            | "header"
            | "footer"
            | "aside"
            | "nav"
            | "main"
            | "blockquote"
            | "pre"
            | "h1"
            | "h2"
            | "h3"
            | "h4"
            | "h5"
            | "h6"
            | "ul"
            | "ol"
            | "li"
            | "dl"
            | "dt"
            | "dd"
            | "table"
            | "thead"
            | "tbody"
            | "tfoot"
            | "tr"
            | "td"
            | "th"
            | "figure"
            | "figcaption"
            | "br"
            | "hr"
    )
}

fn decode_general_ref(name: &str) -> String {
    match name {
        "amp" => "&".to_string(),
        "lt" => "<".to_string(),
        "gt" => ">".to_string(),
        "quot" => "\"".to_string(),
        "apos" => "'".to_string(),
        "nbsp" => " ".to_string(),
        "mdash" => "\u{2014}".to_string(),
        "ndash" => "\u{2013}".to_string(),
        "hellip" => "\u{2026}".to_string(),
        "ldquo" => "\u{201C}".to_string(),
        "rdquo" => "\u{201D}".to_string(),
        "lsquo" => "\u{2018}".to_string(),
        "rsquo" => "\u{2019}".to_string(),
        _ => {
            let wrapped = format!("&{name};");
            unescape(&wrapped)
                .map(|c| c.into_owned())
                .unwrap_or(wrapped)
        }
    }
}

fn decode_xhtml_entities(raw: &str) -> String {
    if !raw.contains('&') {
        return raw.to_string();
    }
    // Pre-expand common HTML named entities that XML `unescape` does not know,
    // then run `quick_xml::escape::unescape` for standard XML + numeric entities.
    let pre = raw
        .replace("&nbsp;", " ")
        .replace("&mdash;", "\u{2014}")
        .replace("&ndash;", "\u{2013}")
        .replace("&hellip;", "\u{2026}")
        .replace("&ldquo;", "\u{201C}")
        .replace("&rdquo;", "\u{201D}")
        .replace("&lsquo;", "\u{2018}")
        .replace("&rsquo;", "\u{2019}");
    unescape(&pre).map(|c| c.into_owned()).unwrap_or(pre)
}

fn truncate_utf8_bytes(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

fn push_space_boundary(out: &mut String) {
    if !out.is_empty() && !out.ends_with(' ') && !out.ends_with('\n') {
        out.push(' ');
    }
}

/// Strips `<script>`/`<style>`/`<noscript>`/`<head>`/`<title>`/`<svg>` subtrees
/// from chapter XHTML, inserts whitespace around block elements, decodes
/// entities, normalizes via `normalize_pdf_search_text`, and caps at
/// `MAX_EPUB_CHAPTER_TEXT_BYTES`.
pub fn extract_xhtml_plain_text(xhtml: &str) -> String {
    let mut reader = Reader::from_str(xhtml);
    reader.config_mut().check_end_names = false;
    reader.config_mut().trim_text(false);

    let mut raw = String::with_capacity(xhtml.len().min(32 * 1024));
    let mut skip_depth: usize = 0;

    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) => {
                let local = e.name().local_name().as_ref().to_ascii_lowercase();
                if skip_depth > 0 {
                    if is_skipped_tag(&local) {
                        skip_depth += 1;
                    }
                } else if is_skipped_tag(&local) {
                    skip_depth = 1;
                } else if is_block_tag(&local) {
                    push_space_boundary(&mut raw);
                }
            }
            Ok(Event::Empty(ref e)) => {
                if skip_depth == 0 {
                    let local = e.name().local_name().as_ref().to_ascii_lowercase();
                    if is_block_tag(&local) {
                        push_space_boundary(&mut raw);
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let local = e.name().local_name().as_ref().to_ascii_lowercase();
                if skip_depth > 0 {
                    if is_skipped_tag(&local) {
                        skip_depth = skip_depth.saturating_sub(1);
                    }
                } else if is_block_tag(&local) {
                    push_space_boundary(&mut raw);
                }
            }
            Ok(Event::Text(ref t)) if skip_depth == 0 => {
                let decoded = decode_xhtml_entities(t.as_ref());
                raw.push_str(&decoded);
            }
            Ok(Event::GeneralRef(ref r)) if skip_depth == 0 => {
                raw.push_str(&decode_general_ref(r.as_ref()));
            }
            Ok(Event::CData(ref c)) if skip_depth == 0 => {
                raw.push_str(c.as_ref());
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
        // Stop reading early once raw text comfortably exceeds the normalized cap.
        if raw.len() >= MAX_EPUB_CHAPTER_TEXT_BYTES * 2 {
            break;
        }
    }

    let normalized = normalize_pdf_search_text(&raw).text;
    truncate_utf8_bytes(&normalized, MAX_EPUB_CHAPTER_TEXT_BYTES).to_string()
}

fn is_text_spine_media_type(media_type: &str) -> bool {
    let mt = media_type.to_ascii_lowercase();
    !mt.starts_with("image/") && (mt.contains("html") || mt.contains("xml") || mt.is_empty())
}

/// Streams all readable spine chapters from an EPUB archive one by one with
/// bounded decompression (`MAX_CHAPTER_BYTES`), returning normalized plain text
/// paired with each chapter's TOC title.
pub fn extract_epub_chapters_from_reader<R: Read + Seek>(
    mut reader: R,
    display_path: &str,
) -> Result<Vec<EpubTextChapterInput>, String> {
    reader
        .seek(SeekFrom::Start(0))
        .map_err(|e| format!("seek epub archive: {e}"))?;
    let meta = parse_epub_archive(&mut reader, display_path)?;
    reader
        .seek(SeekFrom::Start(0))
        .map_err(|e| format!("rewind epub archive: {e}"))?;
    let mut archive =
        ZipArchive::new(reader).map_err(|e| format!("reopen epub archive for indexing: {e}"))?;

    let mut chapters = Vec::with_capacity(meta.spine.len());
    for item in &meta.spine {
        if !is_text_spine_media_type(&item.media_type) {
            continue;
        }
        let Ok(bytes) = read_zip_entry_bounded(&mut archive, &item.href, MAX_CHAPTER_BYTES) else {
            // Skip malformed or oversized individual chapter entries gracefully.
            continue;
        };
        let xhtml = String::from_utf8_lossy(&bytes);
        let text = extract_xhtml_plain_text(&xhtml);
        chapters.push(EpubTextChapterInput {
            spine_index: item.spine_index as i64,
            chapter_title: item.title.clone(),
            text,
        });
    }
    Ok(chapters)
}

pub fn handle_epub_text_status(conn: &Connection, document_id: &str) -> Result<Vec<i64>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT spine_index FROM epub_text WHERE document_id = ?1 ORDER BY spine_index ASC",
        )
        .map_err(|e| format!("prepare epub_text_status: {e}"))?;
    let rows = stmt
        .query_map([document_id], |row| row.get::<_, i64>(0))
        .map_err(|e| format!("query epub_text_status: {e}"))?;
    let mut out = Vec::new();
    for item in rows {
        out.push(item.map_err(|e| format!("read epub_text_status row: {e}"))?);
    }
    Ok(out)
}

pub fn handle_epub_text_upsert_batch(
    conn: &mut Connection,
    document_id: &str,
    chapters: &[EpubTextChapterInput],
) -> Result<(), String> {
    if chapters.is_empty() {
        return Ok(());
    }
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("begin epub_text_upsert_batch: {e}"))?;
    {
        // Guard against writing to a document that was deleted or merged away
        // while background extraction was in flight.
        let doc_exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM documents WHERE id = ?1)",
                [document_id],
                |row| row.get(0),
            )
            .map_err(|e| format!("check epub document existence: {e}"))?;
        if !doc_exists {
            return Ok(());
        }
        let mut stmt = tx
            .prepare(
                "INSERT INTO epub_text (document_id, spine_index, chapter_title, text)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(document_id, spine_index)
                 DO UPDATE SET chapter_title = excluded.chapter_title, text = excluded.text",
            )
            .map_err(|e| format!("prepare epub_text upsert: {e}"))?;
        for ch in chapters {
            let normalized = normalize_pdf_search_text(&ch.text).text;
            let capped = truncate_utf8_bytes(&normalized, MAX_EPUB_CHAPTER_TEXT_BYTES);
            stmt.execute((document_id, ch.spine_index, &ch.chapter_title, capped))
                .map_err(|e| format!("upsert epub_text spine {}: {e}", ch.spine_index))?;
        }
    }
    tx.commit()
        .map_err(|e| format!("commit epub_text_upsert_batch: {e}"))?;
    Ok(())
}

pub fn handle_list_epub_documents(conn: &Connection) -> Result<Vec<(String, String)>, String> {
    let mut stmt = conn
        .prepare("SELECT id, path FROM documents WHERE kind = 'epub'")
        .map_err(|e| format!("prepare list_epub_documents: {e}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| format!("query list_epub_documents: {e}"))?;
    let mut out = Vec::new();
    for item in rows {
        out.push(item.map_err(|e| format!("read list_epub_documents row: {e}"))?);
    }
    Ok(out)
}

struct DocAccumulator {
    document_id: String,
    path: String,
    matches: Vec<EpubSearchMatch>,
    total_in_file: usize,
}

fn push_doc_match(
    docs: &mut HashMap<String, DocAccumulator>,
    document_id: &str,
    path: &str,
    hit_count: usize,
    item: EpubSearchMatch,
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

#[allow(clippy::too_many_arguments)]
fn process_chapter_row(
    doc_id: String,
    path: String,
    spine_index: i64,
    chapter_title: String,
    text: String,
    norm_query: &str,
    options: &PdfSearchOptions,
    docs: &mut HashMap<String, DocAccumulator>,
    total_matches: &mut usize,
    truncated: &mut bool,
) {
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
        EpubSearchMatch {
            kind: "chapter".to_string(),
            spine_index,
            chapter_title,
            snippet,
            ranges,
            clipped_start,
            clipped_end,
            annotation_id: None,
            annotation_field: None,
        },
    );
    if *total_matches >= MAX_TOTAL_EPUB_MATCHES {
        *truncated = true;
    }
}

fn lookup_chapter_title(conn: &Connection, document_id: &str, spine_index: i64) -> String {
    conn.query_row(
        "SELECT chapter_title FROM epub_text WHERE document_id = ?1 AND spine_index = ?2",
        (document_id, spine_index),
        |row| row.get::<_, String>(0),
    )
    .optional()
    .ok()
    .flatten()
    .unwrap_or_default()
}

pub fn handle_search_epub(
    conn: &Connection,
    query: &str,
    options: &PdfSearchOptions,
    allowed_document_ids: &[String],
    generation: u64,
    latest_generation: &AtomicU64,
) -> Result<EpubSearchResponse, String> {
    if query.len() > MAX_QUERY_BYTES {
        return Err(format!(
            "search query exceeds maximum size ({MAX_QUERY_BYTES} bytes)"
        ));
    }
    if is_search_cancelled(generation, latest_generation) {
        return Ok(EpubSearchResponse::empty());
    }
    let norm_query = normalize_pdf_search_text(query).text;
    if norm_query.is_empty() || allowed_document_ids.is_empty() {
        return Ok(EpubSearchResponse::empty());
    }
    let allowed_ids_json = serde_json::to_string(allowed_document_ids)
        .map_err(|e| format!("encode allowed_document_ids: {e}"))?;

    let mut docs: HashMap<String, DocAccumulator> = HashMap::new();
    let mut total_matches = 0usize;
    let mut truncated = false;

    // 1. Search indexed EPUB chapter text via FTS5 (falling back to SQL
    //    `instr()` prefiltered scan or full scan for CJK / non-alphanumeric
    //    queries where `unicode61` cannot match mid-compound boundaries).
    if let Some(fts_expr) = build_fts5_query(&norm_query, options.whole_word) {
        let mut stmt = conn
            .prepare(
                "SELECT e.document_id, d.path, e.spine_index, e.chapter_title, e.text
                 FROM epub_text_fts f
                 JOIN epub_text e ON e.rowid = f.rowid
                 JOIN documents d ON d.id = e.document_id
                 WHERE d.kind = 'epub'
                   AND e.document_id IN (SELECT value FROM json_each(?2))
                   AND epub_text_fts MATCH ?1
                 ORDER BY d.path ASC, e.spine_index ASC",
            )
            .map_err(|e| format!("prepare epub_text_fts query: {e}"))?;
        let mut rows = stmt
            .query([&fts_expr, &allowed_ids_json])
            .map_err(|e| format!("execute epub_text_fts query: {e}"))?;
        while let Some(row) = rows
            .next()
            .map_err(|e| format!("read epub_text_fts row: {e}"))?
        {
            if is_search_cancelled(generation, latest_generation) {
                return Ok(EpubSearchResponse::empty());
            }
            let doc_id: String = row.get(0).map_err(|e| format!("read doc_id: {e}"))?;
            let path: String = row.get(1).map_err(|e| format!("read path: {e}"))?;
            let spine_index: i64 = row.get(2).map_err(|e| format!("read spine_index: {e}"))?;
            let chapter_title: String =
                row.get(3).map_err(|e| format!("read chapter_title: {e}"))?;
            let text: String = row.get(4).map_err(|e| format!("read text: {e}"))?;
            process_chapter_row(
                doc_id,
                path,
                spine_index,
                chapter_title,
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
                "SELECT e.document_id, d.path, e.spine_index, e.chapter_title, e.text
                 FROM epub_text e
                 JOIN documents d ON d.id = e.document_id
                 WHERE d.kind = 'epub'
                   AND e.document_id IN (SELECT value FROM json_each(?1))
                   AND instr(e.text, ?2) > 0
                 ORDER BY d.path ASC, e.spine_index ASC",
            )
            .map_err(|e| format!("prepare epub_text prefiltered scan: {e}"))?;
        let mut rows = stmt
            .query([allowed_ids_json.as_str(), prefilter])
            .map_err(|e| format!("execute epub_text prefiltered scan: {e}"))?;
        while let Some(row) = rows
            .next()
            .map_err(|e| format!("read epub_text prefiltered row: {e}"))?
        {
            if is_search_cancelled(generation, latest_generation) {
                return Ok(EpubSearchResponse::empty());
            }
            let doc_id: String = row.get(0).map_err(|e| format!("read doc_id: {e}"))?;
            let path: String = row.get(1).map_err(|e| format!("read path: {e}"))?;
            let spine_index: i64 = row.get(2).map_err(|e| format!("read spine_index: {e}"))?;
            let chapter_title: String =
                row.get(3).map_err(|e| format!("read chapter_title: {e}"))?;
            let text: String = row.get(4).map_err(|e| format!("read text: {e}"))?;
            process_chapter_row(
                doc_id,
                path,
                spine_index,
                chapter_title,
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
                "SELECT e.document_id, d.path, e.spine_index, e.chapter_title, e.text
                 FROM epub_text e
                 JOIN documents d ON d.id = e.document_id
                 WHERE d.kind = 'epub'
                   AND e.document_id IN (SELECT value FROM json_each(?1))
                 ORDER BY d.path ASC, e.spine_index ASC",
            )
            .map_err(|e| format!("prepare epub_text scan: {e}"))?;
        let mut rows = stmt
            .query([&allowed_ids_json])
            .map_err(|e| format!("execute epub_text scan: {e}"))?;
        while let Some(row) = rows
            .next()
            .map_err(|e| format!("read epub_text row: {e}"))?
        {
            if is_search_cancelled(generation, latest_generation) {
                return Ok(EpubSearchResponse::empty());
            }
            let doc_id: String = row.get(0).map_err(|e| format!("read doc_id: {e}"))?;
            let path: String = row.get(1).map_err(|e| format!("read path: {e}"))?;
            let spine_index: i64 = row.get(2).map_err(|e| format!("read spine_index: {e}"))?;
            let chapter_title: String =
                row.get(3).map_err(|e| format!("read chapter_title: {e}"))?;
            let text: String = row.get(4).map_err(|e| format!("read text: {e}"))?;
            process_chapter_row(
                doc_id,
                path,
                spine_index,
                chapter_title,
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

    // 2. Search EPUB annotation quotes (`anchor_json.quote.exact`) and notes (`note`).
    if !truncated {
        if is_search_cancelled(generation, latest_generation) {
            return Ok(EpubSearchResponse::empty());
        }
        let mut stmt = conn
            .prepare(
                "SELECT a.id, a.document_id, d.path, a.page_index, a.anchor_json, a.note
                 FROM annotations a
                 JOIN documents d ON d.id = a.document_id
                 WHERE d.kind = 'epub'
                   AND a.document_id IN (SELECT value FROM json_each(?1))
                 ORDER BY d.path ASC, a.page_index ASC, a.created_at ASC, a.id ASC",
            )
            .map_err(|e| format!("prepare epub annotation search: {e}"))?;
        let mut rows = stmt
            .query([&allowed_ids_json])
            .map_err(|e| format!("execute epub annotation search: {e}"))?;

        while let Some(row) = rows
            .next()
            .map_err(|e| format!("read epub annotation search row: {e}"))?
        {
            if is_search_cancelled(generation, latest_generation) {
                return Ok(EpubSearchResponse::empty());
            }
            let ann_id: String = row.get(0).map_err(|e| format!("read ann_id: {e}"))?;
            let doc_id: String = row.get(1).map_err(|e| format!("read doc_id: {e}"))?;
            let path: String = row.get(2).map_err(|e| format!("read path: {e}"))?;
            let spine_index: i64 = row.get(3).map_err(|e| format!("read spine_index: {e}"))?;
            let anchor_raw: String = row.get(4).map_err(|e| format!("read anchor_json: {e}"))?;
            let note: String = row.get(5).map_err(|e| format!("read note: {e}"))?;

            let anchor_val = serde_json::from_str::<Value>(&anchor_raw).ok();
            let chapter_title = anchor_val
                .as_ref()
                .and_then(|v| v.get("chapterTitle"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| lookup_chapter_title(conn, &doc_id, spine_index));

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
                        EpubSearchMatch {
                            kind: "annotation".to_string(),
                            spine_index,
                            chapter_title: chapter_title.clone(),
                            snippet,
                            ranges,
                            clipped_start,
                            clipped_end,
                            annotation_id: Some(ann_id.clone()),
                            annotation_field: Some("note".to_string()),
                        },
                    );
                    if total_matches >= MAX_TOTAL_EPUB_MATCHES {
                        truncated = true;
                        break;
                    }
                }
            }

            if let Some(exact) = anchor_val
                .as_ref()
                .and_then(|v| v.get("quote"))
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
                            EpubSearchMatch {
                                kind: "annotation".to_string(),
                                spine_index,
                                chapter_title,
                                snippet,
                                ranges,
                                clipped_start,
                                clipped_end,
                                annotation_id: Some(ann_id.clone()),
                                annotation_field: Some("quote".to_string()),
                            },
                        );
                        if total_matches >= MAX_TOTAL_EPUB_MATCHES {
                            truncated = true;
                            break;
                        }
                    }
                }
            }
        }
    }

    let mut results: Vec<EpubSearchDocumentResult> = docs
        .into_values()
        .map(|mut acc| {
            acc.matches.sort_by(|a, b| {
                a.spine_index
                    .cmp(&b.spine_index)
                    .then_with(|| a.kind.cmp(&b.kind))
                    .then_with(|| a.annotation_id.cmp(&b.annotation_id))
            });
            acc.matches.truncate(MAX_MATCHES_PER_EPUB_FILE);
            EpubSearchDocumentResult {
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

    Ok(EpubSearchResponse {
        results,
        truncated,
        regex_skipped: false,
        notice: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::metadata::schema::{open_and_migrate, MIGRATIONS};
    use std::io::{Cursor, Write};
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn build_sample_epub(chapters: &[(&str, &str, &str)]) -> Vec<u8> {
        let mut buf = Cursor::new(Vec::new());
        let mut zip = ZipWriter::new(&mut buf);
        let opts = SimpleFileOptions::default();

        zip.start_file("mimetype", opts).unwrap();
        zip.write_all(b"application/epub+zip").unwrap();

        zip.start_file("META-INF/container.xml", opts).unwrap();
        zip.write_all(
            br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"#,
        )
        .unwrap();

        let mut manifest_items = String::from(
            r#"<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>"#,
        );
        let mut spine_items = String::new();
        let mut nav_links = String::new();
        for (i, (file, title, _body)) in chapters.iter().enumerate() {
            manifest_items.push_str(&format!(
                r#"<item id="ch{i}" href="{file}" media-type="application/xhtml+xml"/>"#
            ));
            spine_items.push_str(&format!(r#"<itemref idref="ch{i}"/>"#));
            nav_links.push_str(&format!(r#"<li><a href="{file}">{title}</a></li>"#));
        }

        zip.start_file("OEBPS/content.opf", opts).unwrap();
        zip.write_all(
            format!(
                r#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Test EPUB Book</dc:title>
  </metadata>
  <manifest>{manifest_items}</manifest>
  <spine>{spine_items}</spine>
</package>"#
            )
            .as_bytes(),
        )
        .unwrap();

        zip.start_file("OEBPS/nav.xhtml", opts).unwrap();
        zip.write_all(
            format!(
                r#"<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<body><nav epub:type="toc"><ol>{nav_links}</ol></nav></body>
</html>"#
            )
            .as_bytes(),
        )
        .unwrap();

        for (file, _title, body) in chapters {
            zip.start_file(format!("OEBPS/{file}"), opts).unwrap();
            zip.write_all(body.as_bytes()).unwrap();
        }

        zip.finish().unwrap();
        buf.into_inner()
    }

    #[test]
    fn extracts_multichapter_cjk_and_english_plain_text_stripping_script_and_style() {
        let epub_bytes = build_sample_epub(&[
            (
                "ch1.xhtml",
                "第一章 分布式共识",
                r#"<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>Hidden Head Title</title><style>body { color: red; }</style></head>
<body>
  <h1>分布式共识基础</h1>
  <script>window.__secret_script_token = "evil";</script>
  <style>.hidden_css_token { display: none; }</style>
  <p>Raft 是一种易于理解的分布式一致性算法 &amp; 状态机复制协议。</p>
  <p>Alpha&nbsp;Beta &mdash; Gamma</p>
</body></html>"#,
            ),
            (
                "ch2.xhtml",
                "Chapter 2 Consensus",
                r#"<html xmlns="http://www.w3.org/1999/xhtml">
<body>
  <h2>Leader Election</h2>
  <p>Consensus protocols tolerate node failures without split-brain.</p>
</body></html>"#,
            ),
        ]);

        let chapters =
            extract_epub_chapters_from_reader(Cursor::new(epub_bytes), "/ws/consensus.epub")
                .unwrap();
        assert_eq!(chapters.len(), 2);

        assert_eq!(chapters[0].spine_index, 0);
        assert_eq!(chapters[0].chapter_title, "第一章 分布式共识");
        assert!(chapters[0].text.contains("分布式共识基础"));
        assert!(chapters[0]
            .text
            .contains("分布式一致性算法 & 状态机复制协议"));
        assert!(chapters[0].text.contains("Alpha Beta — Gamma"));
        assert!(!chapters[0].text.contains("secret_script_token"));
        assert!(!chapters[0].text.contains("hidden_css_token"));
        assert!(!chapters[0].text.contains("Hidden Head Title"));

        assert_eq!(chapters[1].spine_index, 1);
        assert_eq!(chapters[1].chapter_title, "Chapter 2 Consensus");
        assert!(chapters[1]
            .text
            .contains("Consensus protocols tolerate node failures"));
    }

    #[test]
    fn searches_epub_chapters_cjk_whole_word_case_annotations_utf16_and_cancellation() {
        let dir = std::env::temp_dir().join(format!("wb-epub-search-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("metadata.sqlite");
        let mut conn = open_and_migrate(&db, MIGRATIONS).unwrap();

        conn.execute(
            "INSERT INTO documents (id, content_hash, path, kind, size, mtime, last_opened_at)
             VALUES ('epub-1', 'h1', '/ws/books/raft.epub', 'epub', 2048, 100, 1000)",
            [],
        )
        .unwrap();

        handle_epub_text_upsert_batch(
            &mut conn,
            "epub-1",
            &[
                EpubTextChapterInput {
                    spine_index: 0,
                    chapter_title: "第一章 引言".to_string(),
                    text: "🚀 分布式共识算法 Raft 保证日志一致性".to_string(),
                },
                EpubTextChapterInput {
                    spine_index: 1,
                    chapter_title: "Chapter 2 Leader".to_string(),
                    text: "Consensus algorithms handle Cathedral and cat separately".to_string(),
                },
            ],
        )
        .unwrap();

        // Insert an EPUB annotation (v2 anchor with quote + note).
        conn.execute(
            "INSERT INTO annotations (id, document_id, kind, color, page_index, anchor_json, note, created_at, updated_at)
             VALUES ('ann-e1', 'epub-1', 'note', 'yellow', 1, '{\"v\":2,\"kind\":\"epub\",\"spineIndex\":1,\"chapterTitle\":\"Chapter 2 Leader\",\"cfi\":\"/6/4!/4/2:0\",\"quote\":{\"exact\":\"Consensus quote excerpt\",\"prefix\":\"\",\"suffix\":\"\"}}', '重要批注：分布式状态机', 1000, 1000)",
            [],
        )
        .unwrap();

        let allowed = vec!["epub-1".to_string()];
        let gen = AtomicU64::new(1);

        // 1. CJK substring hits chapter 0 + annotation note on spine 1, with exact UTF-16 ranges (emoji surrogate pair = 2 UTF-16 units).
        let res_cjk = handle_search_epub(
            &conn,
            "分布式",
            &PdfSearchOptions::default(),
            &allowed,
            1,
            &gen,
        )
        .unwrap();
        assert_eq!(res_cjk.results.len(), 1);
        assert_eq!(res_cjk.results[0].matches.len(), 2);
        let ch_hit = &res_cjk.results[0].matches[0];
        assert_eq!(ch_hit.kind, "chapter");
        assert_eq!(ch_hit.spine_index, 0);
        assert_eq!(ch_hit.chapter_title, "第一章 引言");
        // "🚀 " is 3 UTF-16 code units (2 for surrogate pair + 1 space), "分布式" is 3 UTF-16 units -> (3, 6).
        assert_eq!(ch_hit.ranges, vec![(3, 6)]);

        let ann_note_hit = &res_cjk.results[0].matches[1];
        assert_eq!(ann_note_hit.kind, "annotation");
        assert_eq!(ann_note_hit.spine_index, 1);
        assert_eq!(ann_note_hit.chapter_title, "Chapter 2 Leader");
        assert_eq!(ann_note_hit.annotation_id.as_deref(), Some("ann-e1"));
        assert_eq!(ann_note_hit.annotation_field.as_deref(), Some("note"));

        // 2. English whole-word & case-sensitive search.
        let res_ww = handle_search_epub(
            &conn,
            "cat",
            &PdfSearchOptions {
                case_sensitive: true,
                regex: false,
                whole_word: true,
            },
            &allowed,
            1,
            &gen,
        )
        .unwrap();
        assert_eq!(res_ww.results.len(), 1);
        assert_eq!(res_ww.results[0].total_in_file, 1);
        assert_eq!(res_ww.results[0].matches[0].spine_index, 1);

        // Case-sensitive miss when casing differs.
        let res_case_miss = handle_search_epub(
            &conn,
            "CAT",
            &PdfSearchOptions {
                case_sensitive: true,
                regex: false,
                whole_word: true,
            },
            &allowed,
            1,
            &gen,
        )
        .unwrap();
        assert!(res_case_miss.results.is_empty());

        // 3. Annotation quote hit.
        let res_quote = handle_search_epub(
            &conn,
            "excerpt",
            &PdfSearchOptions::default(),
            &allowed,
            1,
            &gen,
        )
        .unwrap();
        assert_eq!(res_quote.results.len(), 1);
        assert_eq!(res_quote.results[0].matches[0].kind, "annotation");
        assert_eq!(
            res_quote.results[0].matches[0].annotation_field.as_deref(),
            Some("quote")
        );

        // 4. Stale cancellation generation immediately aborts with empty result.
        gen.store(2, std::sync::atomic::Ordering::Release);
        let res_cancelled = handle_search_epub(
            &conn,
            "Consensus",
            &PdfSearchOptions::default(),
            &allowed,
            1,
            &gen,
        )
        .unwrap();
        assert!(res_cancelled.results.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
