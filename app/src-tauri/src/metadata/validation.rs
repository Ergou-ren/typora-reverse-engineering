//! Input validation, anchor schema checks, and file hashing helpers for metadata.

use super::types::{
    AnnotationExportFile, AnnotationUpsertInput, ExportedAnnotation, ValidatedAnnotation,
    ALLOWED_ANNOTATION_COLORS, ALLOWED_ANNOTATION_KINDS, ANNOTATION_EXPORT_FORMAT, HASH_BUF_SIZE,
    MAX_ANCHOR_JSON_BYTES, MAX_ANCHOR_RECTS, MAX_EPUB_CFI_BYTES, MAX_EPUB_CHAPTER_TITLE_BYTES,
    MAX_NOTE_BYTES, MAX_PAGE_NUMBER, MAX_QUOTE_CONTEXT_BYTES, MAX_QUOTE_EXACT_BYTES,
};
use crate::{canonicalize_lossy, canonicalize_strict};
use serde_json::Value;
use sha2::Digest;
use std::collections::HashSet;
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub(super) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub(super) fn new_doc_id() -> String {
    let mut buf = [0u8; 16];
    getrandom::fill(&mut buf).expect("getrandom failed");
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

pub(super) fn validate_doc_id(id: &str) -> Result<(), String> {
    if !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err("invalid document id".to_string())
    }
}

pub(super) fn validate_kind(kind: &str) -> Result<(), String> {
    if !kind.is_empty()
        && kind.len() <= 32
        && kind
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        Ok(())
    } else {
        Err("invalid document kind".to_string())
    }
}

pub(super) fn validate_annotation_id(id: &str) -> Result<(), String> {
    if !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        Ok(())
    } else {
        Err("invalid annotation id".to_string())
    }
}

pub(super) fn validate_anchor_quote(obj: &serde_json::Map<String, Value>) -> Result<(), String> {
    let quote = obj
        .get("quote")
        .and_then(|v| v.as_object())
        .ok_or_else(|| "invalid anchor_json: missing 'quote' object".to_string())?;
    for key in quote.keys() {
        if !matches!(key.as_str(), "exact" | "prefix" | "suffix") {
            return Err(format!(
                "invalid anchor_json: unexpected quote field '{key}'"
            ));
        }
    }
    let exact = quote
        .get("exact")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "invalid anchor_json: quote.exact must be a string".to_string())?;
    if exact.trim().is_empty() || exact.len() > MAX_QUOTE_EXACT_BYTES {
        return Err(
            "invalid anchor_json: quote.exact must be non-empty and within size limit".to_string(),
        );
    }
    let prefix = quote
        .get("prefix")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "invalid anchor_json: quote.prefix must be a string".to_string())?;
    if prefix.len() > MAX_QUOTE_CONTEXT_BYTES {
        return Err("invalid anchor_json: quote.prefix exceeds size limit".to_string());
    }
    let suffix = quote
        .get("suffix")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "invalid anchor_json: quote.suffix must be a string".to_string())?;
    if suffix.len() > MAX_QUOTE_CONTEXT_BYTES {
        return Err("invalid anchor_json: quote.suffix exceeds size limit".to_string());
    }
    Ok(())
}

pub(super) fn validate_anchor_v1(anchor: &Value, expected_page_index: i64) -> Result<(), String> {
    let obj = anchor
        .as_object()
        .ok_or_else(|| "invalid anchor_json: expected JSON object".to_string())?;
    for key in obj.keys() {
        if !matches!(key.as_str(), "v" | "page" | "rects" | "quote") {
            return Err(format!("invalid anchor_json: unexpected field '{key}'"));
        }
    }

    let version = obj
        .get("v")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| "invalid anchor_json: missing integer version 'v'".to_string())?;
    if version != 1 {
        return Err(format!(
            "invalid anchor_json: unsupported version {version}"
        ));
    }

    let page = obj
        .get("page")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| "invalid anchor_json: missing integer 'page'".to_string())?;
    if !(1..=MAX_PAGE_NUMBER).contains(&page) {
        return Err(format!("invalid anchor_json: page {page} out of range"));
    }
    if expected_page_index != page - 1 {
        return Err(format!(
            "invalid pageIndex {expected_page_index}: must equal anchor.page - 1 ({})",
            page - 1
        ));
    }

    let rects = obj
        .get("rects")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "invalid anchor_json: missing 'rects' array".to_string())?;
    if rects.is_empty() || rects.len() > MAX_ANCHOR_RECTS {
        return Err(format!(
            "invalid anchor_json: rects count must be in 1..={MAX_ANCHOR_RECTS}"
        ));
    }
    for (i, rect_val) in rects.iter().enumerate() {
        let coords = rect_val
            .as_array()
            .ok_or_else(|| format!("invalid anchor_json: rects[{i}] must be [x1, y1, x2, y2]"))?;
        if coords.len() != 4 {
            return Err(format!(
                "invalid anchor_json: rects[{i}] must have 4 coordinates"
            ));
        }
        let mut nums = [0.0_f64; 4];
        for (j, c) in coords.iter().enumerate() {
            let n = c
                .as_f64()
                .ok_or_else(|| format!("invalid anchor_json: rects[{i}][{j}] must be a number"))?;
            if !n.is_finite() {
                return Err(format!(
                    "invalid anchor_json: rects[{i}][{j}] must be finite"
                ));
            }
            nums[j] = n;
        }
        if !(nums[2] > nums[0] && nums[3] > nums[1]) {
            return Err(format!(
                "invalid anchor_json: rects[{i}] must satisfy x2 > x1 and y2 > y1"
            ));
        }
    }

    validate_anchor_quote(obj)
}

pub(super) fn validate_anchor_epub_v2(
    anchor: &Value,
    expected_page_index: i64,
) -> Result<(), String> {
    let obj = anchor
        .as_object()
        .ok_or_else(|| "invalid anchor_json: expected JSON object".to_string())?;
    for key in obj.keys() {
        if !matches!(
            key.as_str(),
            "v" | "kind" | "spineIndex" | "chapterTitle" | "cfi" | "quote"
        ) {
            return Err(format!("invalid anchor_json: unexpected field '{key}'"));
        }
    }

    let version = obj
        .get("v")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| "invalid anchor_json: missing integer version 'v'".to_string())?;
    if version != 2 {
        return Err(format!(
            "invalid anchor_json: unsupported version {version}"
        ));
    }

    let kind = obj
        .get("kind")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "invalid anchor_json: missing string 'kind'".to_string())?;
    if kind != "epub" {
        return Err(format!("invalid anchor_json: unsupported v2 kind '{kind}'"));
    }

    let spine_index = obj
        .get("spineIndex")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| "invalid anchor_json: missing integer 'spineIndex'".to_string())?;
    if !(0..MAX_PAGE_NUMBER).contains(&spine_index) {
        return Err(format!(
            "invalid anchor_json: spineIndex {spine_index} out of range"
        ));
    }
    if expected_page_index != spine_index {
        return Err(format!(
            "invalid pageIndex {expected_page_index}: must equal anchor.spineIndex ({spine_index})"
        ));
    }

    let chapter_title = obj
        .get("chapterTitle")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "invalid anchor_json: chapterTitle must be a string".to_string())?;
    if chapter_title.len() > MAX_EPUB_CHAPTER_TITLE_BYTES {
        return Err(format!(
            "invalid anchor_json: chapterTitle exceeds maximum size ({MAX_EPUB_CHAPTER_TITLE_BYTES} bytes)"
        ));
    }

    let cfi = obj
        .get("cfi")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "invalid anchor_json: cfi must be a string".to_string())?;
    if cfi.len() > MAX_EPUB_CFI_BYTES {
        return Err(format!(
            "invalid anchor_json: cfi exceeds maximum size ({MAX_EPUB_CFI_BYTES} bytes)"
        ));
    }
    let Some(inner) = cfi
        .strip_prefix("epubcfi(")
        .and_then(|s| s.strip_suffix(')'))
    else {
        return Err("invalid anchor_json: cfi must be wrapped in epubcfi(...)".to_string());
    };
    if inner.trim().is_empty() || cfi.chars().any(|c| c.is_control()) {
        return Err(
            "invalid anchor_json: cfi must be non-empty without control characters".to_string(),
        );
    }

    validate_anchor_quote(obj)
}

pub(super) fn validate_anchor(anchor: &Value, expected_page_index: i64) -> Result<i64, String> {
    let obj = anchor
        .as_object()
        .ok_or_else(|| "invalid anchor_json: expected JSON object".to_string())?;
    let version = obj
        .get("v")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| "invalid anchor_json: missing integer version 'v'".to_string())?;
    match version {
        1 => {
            validate_anchor_v1(anchor, expected_page_index)?;
            Ok(1)
        }
        2 => {
            validate_anchor_epub_v2(anchor, expected_page_index)?;
            Ok(2)
        }
        _ => Err(format!(
            "invalid anchor_json: unsupported version {version}"
        )),
    }
}

pub(super) fn validate_annotation_input(
    input: AnnotationUpsertInput,
) -> Result<ValidatedAnnotation, String> {
    validate_doc_id(&input.document_id)?;
    let id = match input.id {
        Some(id) => {
            validate_annotation_id(&id)?;
            id
        }
        None => new_doc_id(),
    };
    if !ALLOWED_ANNOTATION_KINDS.contains(&input.kind.as_str()) {
        return Err(format!(
            "invalid annotation kind '{}': expected highlight or note",
            input.kind
        ));
    }
    if !ALLOWED_ANNOTATION_COLORS.contains(&input.color.as_str()) {
        return Err(format!(
            "invalid annotation color '{}': expected one of yellow, green, blue, pink",
            input.color
        ));
    }
    if input.page_index < 0 || input.page_index >= MAX_PAGE_NUMBER {
        return Err(format!("invalid pageIndex {}", input.page_index));
    }
    if input.note.len() > MAX_NOTE_BYTES {
        return Err(format!(
            "annotation note exceeds maximum size ({MAX_NOTE_BYTES} bytes)"
        ));
    }
    let anchor_version = validate_anchor(&input.anchor_json, input.page_index)?;
    let anchor_json_str = serde_json::to_string(&input.anchor_json)
        .map_err(|e| format!("encode anchor_json: {e}"))?;
    if anchor_json_str.len() > MAX_ANCHOR_JSON_BYTES {
        return Err(format!(
            "anchor_json exceeds maximum size ({MAX_ANCHOR_JSON_BYTES} bytes)"
        ));
    }
    Ok(ValidatedAnnotation {
        id,
        document_id: input.document_id,
        kind: input.kind,
        color: input.color,
        page_index: input.page_index,
        anchor_version,
        anchor_json_str,
        anchor_json_val: input.anchor_json,
        note: input.note,
        unlocated: input.unlocated,
    })
}

pub(super) fn validate_content_hash_format(hash: &str) -> Result<(), String> {
    if hash.len() == 64
        && hash
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        Ok(())
    } else {
        Err("invalid annotation export contentHash: expected lowercase SHA-256 hex".to_string())
    }
}

pub(super) fn validate_exported_annotation(ann: &ExportedAnnotation) -> Result<(), String> {
    validate_annotation_id(&ann.id)?;
    if !ALLOWED_ANNOTATION_KINDS.contains(&ann.kind.as_str()) {
        return Err(format!("invalid imported annotation kind '{}'", ann.kind));
    }
    if !ALLOWED_ANNOTATION_COLORS.contains(&ann.color.as_str()) {
        return Err(format!("invalid imported annotation color '{}'", ann.color));
    }
    if ann.page_index < 0 || ann.page_index >= MAX_PAGE_NUMBER {
        return Err(format!("invalid imported pageIndex {}", ann.page_index));
    }
    if ann.note.len() > MAX_NOTE_BYTES {
        return Err("imported annotation note exceeds maximum size".to_string());
    }
    validate_anchor_v1(&ann.anchor_json, ann.page_index)?;
    let anchor_json_len = serde_json::to_string(&ann.anchor_json)
        .map_err(|e| format!("encode imported anchor_json: {e}"))?
        .len();
    if anchor_json_len > MAX_ANCHOR_JSON_BYTES {
        return Err("imported anchor_json exceeds maximum size".to_string());
    }
    if ann.created_at < 0 || ann.updated_at < 0 {
        return Err("imported annotation timestamps must be non-negative".to_string());
    }
    Ok(())
}

pub(super) fn validate_annotation_export_file(file: &AnnotationExportFile) -> Result<(), String> {
    if file.format != ANNOTATION_EXPORT_FORMAT {
        return Err(format!(
            "unsupported annotation export format '{}'",
            file.format
        ));
    }
    if file.version != 1 {
        return Err(format!(
            "unsupported annotation export version {}",
            file.version
        ));
    }
    let mut hashes = HashSet::new();
    let mut annotation_ids = HashSet::new();
    for doc in &file.documents {
        validate_content_hash_format(&doc.content_hash)?;
        if !hashes.insert(doc.content_hash.as_str()) {
            return Err(format!(
                "duplicate annotation export document for contentHash {}",
                doc.content_hash
            ));
        }
        if doc.file_name.is_empty() || doc.file_name.chars().count() > 512 {
            return Err("invalid annotation export fileName".to_string());
        }
        for ann in &doc.annotations {
            validate_exported_annotation(ann)?;
            if !annotation_ids.insert(ann.id.as_str()) {
                return Err(format!(
                    "duplicate annotation id '{}' in export file",
                    ann.id
                ));
            }
        }
    }
    Ok(())
}

pub(super) fn meta_size_mtime(meta: &std::fs::Metadata) -> (i64, i64) {
    let size = i64::try_from(meta.len()).unwrap_or(i64::MAX);
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    (size, mtime_ms)
}

/// Opens the already-authorized path once (when hashing is needed) so the
/// background hash task operates on the opened handle rather than reopening
/// by path later (eliminating the symlink TOCTOU window).
pub(super) fn open_granted_for_metadata(
    canon: &Path,
    open_for_hash: bool,
) -> (i64, i64, Option<File>) {
    if open_for_hash {
        match File::open(canon) {
            Ok(file) => {
                let (size, mtime_ms) = file
                    .metadata()
                    .map(|m| meta_size_mtime(&m))
                    .unwrap_or((0, 0));
                (size, mtime_ms, Some(file))
            }
            Err(_) => (0, 0, None),
        }
    } else {
        match std::fs::metadata(canon) {
            Ok(meta) => {
                let (size, mtime_ms) = meta_size_mtime(&meta);
                (size, mtime_ms, None)
            }
            Err(_) => (0, 0, None),
        }
    }
}

/// Computes SHA-256 from an already-open file handle using streaming buffered
/// I/O so large PDFs never load entirely into RAM and the path is never
/// reopened.
pub(super) fn hash_open_file(file: File, label: &Path) -> Result<(String, i64, i64), String> {
    let meta = file
        .metadata()
        .map_err(|e| format!("stat {}: {e}", label.display()))?;
    let (_, mtime_ms) = meta_size_mtime(&meta);

    let mut reader = BufReader::with_capacity(HASH_BUF_SIZE, file);
    let mut hasher = sha2::Sha256::new();
    let mut buf = vec![0u8; HASH_BUF_SIZE];
    let mut total: u64 = 0;
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("read {}: {e}", label.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total = total.saturating_add(n as u64);
    }
    let size = i64::try_from(total).unwrap_or(i64::MAX);
    Ok((format!("{:x}", hasher.finalize()), size, mtime_ms))
}

pub(super) fn normalize_document_identity_path(path: &Path) -> PathBuf {
    canonicalize_strict(path).unwrap_or_else(|| canonicalize_lossy(path))
}
