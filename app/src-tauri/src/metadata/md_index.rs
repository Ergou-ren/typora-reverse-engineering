//! Derived Markdown link, heading, and task index (ADR 0017, Issue #176).
//!
//! Disk `.md` / `.markdown` files are the sole source of truth (ADR 0005).
//! The `md_index_files`, `md_links`, and `md_tasks` tables in `metadata.sqlite`
//! (schema v5) are rebuildable derived caches updated incrementally via
//! `ignore::WalkBuilder` and `notify` single-file refreshes.
//!
//! Closed-file task toggling uses `toggle_markdown_task` with path grant
//! verification, SHA-256 line-hash optimistic concurrency guard, byte-exact
//! LF/CRLF preservation, and atomic write-back.

use rusqlite::{params, Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::Digest;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use crate::workspace::normalize_components;
use crate::{atomic_write_bytes, canonicalize_lossy};

/// Skip abnormally huge non-note files (e.g. generated logs) during workspace indexing.
pub const MAX_INDEX_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_CONTEXT_CHARS: usize = 240;

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MdIndexSyncStats {
    pub workspace_root: String,
    pub total_files: usize,
    pub indexed_files: usize,
    pub skipped_files: usize,
    pub removed_files: usize,
    pub duration_ms: u64,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MdIndexedFileInfo {
    pub path: String,
    pub rel_path: String,
    pub title: String,
    pub headings: Vec<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MdBacklinkItem {
    pub source_path: String,
    pub source_title: String,
    pub line: usize,
    pub col: usize,
    pub target_raw: String,
    pub heading: String,
    pub alias: String,
    pub kind: String,
    pub context: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MdTasksFilter {
    #[serde(default)]
    pub checked: Option<bool>,
    #[serde(default)]
    pub due_from: Option<String>,
    #[serde(default)]
    pub due_to: Option<String>,
    #[serde(default)]
    pub has_due_date: Option<bool>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MdTaskItem {
    pub source_path: String,
    pub source_title: String,
    pub line: usize,
    pub checked: bool,
    pub text: String,
    pub due_date: Option<String>,
    pub raw_line_hash: String,
}

#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MdDateTaskCount {
    pub total: usize,
    pub open: usize,
    pub completed: usize,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MdTasksQueryResult {
    pub tasks: Vec<MdTaskItem>,
    pub counts_by_date: HashMap<String, MdDateTaskCount>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ToggleMarkdownTaskResult {
    pub updated: bool,
    pub conflict: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conflict_reason: Option<String>,
    pub checked: bool,
    pub new_line_hash: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedLink {
    pub line: usize,
    pub col: usize,
    pub target_raw: String,
    pub heading: String,
    pub alias: String,
    pub kind: &'static str,
    pub context: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedTask {
    pub line: usize,
    pub checked: bool,
    pub text: String,
    pub due_date: Option<String>,
    pub raw_line_hash: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ParsedMarkdownDoc {
    pub title: String,
    pub headings: Vec<String>,
    pub links: Vec<ParsedLink>,
    pub tasks: Vec<ParsedTask>,
}

#[derive(Clone, Debug)]
pub(crate) struct ResolvedLinkRow {
    pub line: usize,
    pub col: usize,
    pub target_raw: String,
    pub target_norm: String,
    pub heading: String,
    pub alias: String,
    pub kind: String,
    pub context: String,
}

#[derive(Clone, Debug)]
pub(crate) struct IndexedFileWrite {
    pub path: String,
    pub workspace_root: String,
    pub mtime: i64,
    pub size: i64,
    pub title: String,
    pub headings_json: String,
    pub links: Vec<ResolvedLinkRow>,
    pub tasks: Vec<ParsedTask>,
}

// ---------- Path normalization & file filtering ----------

pub fn is_markdown_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown"))
        .unwrap_or(false)
}

/// Mirrors `collect_workspace_markdown_files` exclusion rules so single-file
/// `notify` / `md_index_refresh_file` updates never pollute the index with
/// hidden paths (`.git/`, `.trash/`, dotfiles) or `node_modules/`.
pub(crate) fn is_indexable_workspace_rel_path(rel_posix: &str) -> bool {
    if rel_posix.is_empty() {
        return false;
    }
    for seg in rel_posix.split('/') {
        if seg.is_empty() || seg.starts_with('.') || seg == "node_modules" {
            return false;
        }
    }
    true
}

/// Canonical storage key for paths in SQLite (strips Win32 `\\?\` prefix and
/// normalizes backslashes to `/` so cross-platform comparisons stay uniform).
pub fn normalize_path_key(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let stripped = strip_windows_verbatim(&raw);
    let unified = stripped.replace('\\', "/");
    if unified.len() > 1 && !is_windows_drive_root(&unified) {
        unified.trim_end_matches('/').to_string()
    } else {
        unified
    }
}

fn strip_windows_verbatim(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.to_string()
    }
}

fn is_windows_drive_root(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'/'
}

pub fn relative_posix_path(workspace_root: &str, file_path: &str) -> Option<String> {
    let ws = workspace_root.trim_end_matches('/');
    if file_path == ws {
        return Some(String::new());
    }
    let prefix = format!("{ws}/");
    if let Some(rel) = file_path.strip_prefix(&prefix) {
        return Some(rel.to_string());
    }
    #[cfg(windows)]
    {
        let ws_lower = ws.to_ascii_lowercase();
        let file_lower = file_path.to_ascii_lowercase();
        let prefix_lower = format!("{ws_lower}/");
        if file_lower.starts_with(&prefix_lower) {
            return Some(file_path[prefix_lower.len()..].to_string());
        }
    }
    None
}

pub fn strip_markdown_ext(path: &str) -> &str {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".markdown") {
        &path[..path.len() - ".markdown".len()]
    } else if lower.ends_with(".md") {
        &path[..path.len() - ".md".len()]
    } else {
        path
    }
}

pub fn normalize_rel_no_ext(rel: &str) -> String {
    let unified = rel.replace('\\', "/");
    let trimmed = unified.trim().trim_start_matches("./").trim_matches('/');
    strip_markdown_ext(trimmed).to_lowercase()
}

pub fn normalize_basename_no_ext(rel: &str) -> String {
    let unified = rel.replace('\\', "/");
    let trimmed = unified.trim().trim_end_matches('/');
    let base = trimmed.rsplit('/').next().unwrap_or(trimmed);
    strip_markdown_ext(base).to_lowercase()
}

fn parent_dir_posix(rel: &str) -> &str {
    match rel.rfind('/') {
        Some(idx) => &rel[..idx],
        None => "",
    }
}

fn resolve_relative_posix(base_dir: &str, target: &str) -> Option<String> {
    let combined = if base_dir.is_empty() {
        target.to_string()
    } else {
        format!("{base_dir}/{target}")
    };
    let mut stack: Vec<&str> = Vec::new();
    for seg in combined.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                // Reject traversal escaping above the workspace root.
                stack.pop()?;
            }
            other => stack.push(other),
        }
    }
    if stack.is_empty() {
        None
    } else {
        Some(stack.join("/"))
    }
}

// ---------- Workspace file catalog & link disambiguation ----------

#[derive(Clone, Debug, Default)]
pub struct WorkspaceCatalog {
    rel_norm_set: HashSet<String>,
    by_basename: HashMap<String, Vec<String>>,
}

impl WorkspaceCatalog {
    pub fn from_rel_paths<I, S>(paths: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let mut rel_norm_set = HashSet::new();
        let mut by_basename: HashMap<String, Vec<String>> = HashMap::new();
        for p in paths {
            let rel = p.as_ref().replace('\\', "/");
            let norm = normalize_rel_no_ext(&rel);
            if norm.is_empty() {
                continue;
            }
            rel_norm_set.insert(norm);
            let base = normalize_basename_no_ext(&rel);
            if !base.is_empty() {
                by_basename.entry(base).or_default().push(rel);
            }
        }
        Self {
            rel_norm_set,
            by_basename,
        }
    }

    /// Resolves a parsed link from `source_rel` into a canonical `target_norm` key
    /// per ADR 0017 §2.1:
    /// - Empty target (`[[#heading]]`) -> current file's normalized relative path
    /// - Path link (`/` or leading `.` or standard Markdown link) -> resolve relative
    ///   to source dir first, falling back to workspace-root for path-qualified wikilinks
    /// - Bare wikilink basename -> disambiguate: same directory -> shortest relative path -> lexicographical
    pub fn resolve_target(&self, source_rel: &str, target_raw: &str, kind: &str) -> String {
        let trimmed = target_raw.trim().replace('\\', "/");
        if trimmed.is_empty() {
            return normalize_rel_no_ext(source_rel);
        }

        let source_dir = parent_dir_posix(source_rel);
        let is_path_like = kind == "markdown" || trimmed.contains('/') || trimmed.starts_with('.');

        if is_path_like {
            let cleaned = trimmed.trim_start_matches('/');
            if trimmed.starts_with('/') {
                return normalize_rel_no_ext(cleaned);
            }
            if let Some(rel_from_source) = resolve_relative_posix(source_dir, &trimmed) {
                let norm_from_source = normalize_rel_no_ext(&rel_from_source);
                if self.rel_norm_set.contains(&norm_from_source) || kind == "markdown" {
                    return norm_from_source;
                }
                // For path-qualified wikilinks (e.g. `[[docs/guide]]` inside `sub/a.md`),
                // prefer an existing workspace-root match if relative-to-source didn't exist.
                if let Some(rel_from_root) = resolve_relative_posix("", &trimmed) {
                    let norm_from_root = normalize_rel_no_ext(&rel_from_root);
                    if self.rel_norm_set.contains(&norm_from_root) {
                        return norm_from_root;
                    }
                }
                return norm_from_source;
            }
            return normalize_rel_no_ext(&trimmed);
        }

        // Bare wikilink basename lookup with deterministic ADR 0017 tie-breaking.
        let base_key = normalize_basename_no_ext(&trimmed);
        if let Some(candidates) = self.by_basename.get(&base_key) {
            if let Some(best) = candidates.iter().min_by(|a, b| {
                let a_same = usize::from(parent_dir_posix(a) != source_dir);
                let b_same = usize::from(parent_dir_posix(b) != source_dir);
                (a_same, a.len(), a.to_lowercase()).cmp(&(b_same, b.len(), b.to_lowercase()))
            }) {
                return normalize_rel_no_ext(best);
            }
        }

        base_key
    }
}

// ---------- Pure Markdown scanner ----------

pub fn sha256_hex_bytes(data: &[u8]) -> String {
    let digest = sha2::Sha256::digest(data);
    let mut hex = String::with_capacity(digest.len() * 2);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

fn trim_context(line: &str) -> String {
    let trimmed = line.trim();
    if trimmed.chars().count() <= MAX_CONTEXT_CHARS {
        return trimmed.to_string();
    }
    let mut out = String::new();
    for ch in trimmed.chars().take(MAX_CONTEXT_CHARS) {
        out.push(ch);
    }
    out
}

fn is_valid_calendar_date(year: u32, month: u32, day: u32) -> bool {
    if !(1900..=2999).contains(&year) || !(1..=12).contains(&month) || day == 0 {
        return false;
    }
    let is_leap = (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400);
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap {
                29
            } else {
                28
            }
        }
        _ => return false,
    };
    day <= max_day
}

fn parse_yyyy_mm_dd(s: &str) -> Option<String> {
    let b = s.as_bytes();
    if b.len() < 10 {
        return None;
    }
    if !(b[0].is_ascii_digit()
        && b[1].is_ascii_digit()
        && b[2].is_ascii_digit()
        && b[3].is_ascii_digit()
        && b[4] == b'-'
        && b[5].is_ascii_digit()
        && b[6].is_ascii_digit()
        && b[7] == b'-'
        && b[8].is_ascii_digit()
        && b[9].is_ascii_digit())
    {
        return None;
    }
    let year: u32 = s[0..4].parse().ok()?;
    let month: u32 = s[5..7].parse().ok()?;
    let day: u32 = s[8..10].parse().ok()?;
    if is_valid_calendar_date(year, month, day) {
        Some(format!("{year:04}-{month:02}-{day:02}"))
    } else {
        None
    }
}

/// Computes byte ranges `[start, end)` occupied by inline backtick code spans
/// and inline `$...$` math spans on a single line.
fn compute_inline_excluded_ranges(line: &str) -> Vec<(usize, usize)> {
    let bytes = line.as_bytes();
    let len = bytes.len();
    let mut ranges = Vec::new();
    let mut i = 0;

    while i < len {
        if bytes[i] == b'`' {
            let start = i;
            while i < len && bytes[i] == b'`' {
                i += 1;
            }
            let tick_len = i - start;
            let mut j = i;
            let mut found = None;
            while j < len {
                if bytes[j] == b'`' {
                    let close_start = j;
                    while j < len && bytes[j] == b'`' {
                        j += 1;
                    }
                    if j - close_start == tick_len {
                        found = Some(j);
                        break;
                    }
                } else {
                    j += 1;
                }
            }
            if let Some(end) = found {
                ranges.push((start, end));
                i = end;
            }
        } else if bytes[i] == b'$' {
            let escaped = i > 0 && bytes[i - 1] == b'\\';
            if !escaped
                && i + 1 < len
                && bytes[i + 1] != b'$'
                && !bytes[i + 1].is_ascii_whitespace()
            {
                let start = i;
                let mut j = i + 1;
                let mut found = None;
                while j < len {
                    if bytes[j] == b'$'
                        && bytes[j - 1] != b'\\'
                        && !bytes[j - 1].is_ascii_whitespace()
                        && (j + 1 >= len || !bytes[j + 1].is_ascii_digit())
                    {
                        found = Some(j + 1);
                        break;
                    }
                    j += 1;
                }
                if let Some(end) = found {
                    ranges.push((start, end));
                    i = end;
                    continue;
                }
            }
            i += 1;
        } else {
            i += 1;
        }
    }

    ranges
}

fn in_excluded(pos: usize, ranges: &[(usize, usize)]) -> bool {
    ranges.iter().any(|&(s, e)| pos >= s && pos < e)
}

/// Extracts the first valid due date (`📅 YYYY-MM-DD` or `@YYYY-MM-DD`) outside
/// inline code/math spans.
pub fn extract_task_due_date(body: &str) -> Option<String> {
    let excluded = compute_inline_excluded_ranges(body);
    let bytes = body.as_bytes();
    let calendar_emoji = "📅";
    let emoji_len = calendar_emoji.len();
    let mut i = 0;

    while i < bytes.len() {
        if in_excluded(i, &excluded) {
            i += 1;
            continue;
        }
        let rest = &body[i..];
        if rest.starts_with(calendar_emoji) {
            let mut pos = i + emoji_len;
            // Optional UTF-8 Variation Selector-16 (U+FE0F: EF B8 8F)
            if body[pos..].starts_with('\u{FE0F}') {
                pos += '\u{FE0F}'.len_utf8();
            }
            if body[pos..].starts_with(' ') {
                pos += 1;
            }
            if let Some(date) = parse_yyyy_mm_dd(&body[pos..]) {
                let after = pos + 10;
                if after >= bytes.len() || !bytes[after].is_ascii_digit() {
                    return Some(date);
                }
            }
            i += emoji_len;
            continue;
        }
        if bytes[i] == b'@' {
            let prev_ok = i == 0 || bytes[i - 1].is_ascii_whitespace();
            if prev_ok {
                let pos = i + 1;
                if let Some(date) = parse_yyyy_mm_dd(&body[pos..]) {
                    let after = pos + 10;
                    let next_ok = after >= bytes.len()
                        || (!bytes[after].is_ascii_alphanumeric() && bytes[after] != b'-');
                    if next_ok {
                        return Some(date);
                    }
                }
            }
        }
        // Advance to next UTF-8 char boundary.
        let ch_len = rest.chars().next().map(char::len_utf8).unwrap_or(1);
        i += ch_len;
    }

    None
}

/// Detects a GFM task line and returns `(checked, checkbox_char_byte_offset, body_start_offset)`.
fn parse_task_line_structure(raw_line: &str) -> Option<(bool, usize, usize)> {
    let bytes = raw_line.as_bytes();
    let mut i = 0;
    // Allow UTF-8 BOM on line 1.
    if raw_line.starts_with('\u{FEFF}') {
        i += '\u{FEFF}'.len_utf8();
    }
    while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
        i += 1;
    }
    if i >= bytes.len() {
        return None;
    }
    match bytes[i] {
        b'-' | b'*' | b'+' => {
            i += 1;
        }
        b'0'..=b'9' => {
            let start_digits = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() && i - start_digits < 9 {
                i += 1;
            }
            if i < bytes.len() && (bytes[i] == b'.' || bytes[i] == b')') {
                i += 1;
            } else {
                return None;
            }
        }
        _ => return None,
    }
    let space_start = i;
    while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
        i += 1;
    }
    if i == space_start || i + 3 > bytes.len() {
        return None;
    }
    if bytes[i] != b'[' || bytes[i + 2] != b']' {
        return None;
    }
    let checked = match bytes[i + 1] {
        b' ' => false,
        b'x' | b'X' => true,
        _ => return None,
    };
    let checkbox_offset = i + 1;
    let after_bracket = i + 3;
    if after_bracket < bytes.len() && bytes[after_bracket] != b' ' && bytes[after_bracket] != b'\t'
    {
        return None;
    }
    let mut body_start = after_bracket;
    while body_start < bytes.len() && (bytes[body_start] == b' ' || bytes[body_start] == b'\t') {
        body_start += 1;
    }
    Some((checked, checkbox_offset, body_start))
}

fn is_list_item_start(trimmed_start: &str) -> bool {
    let b = trimmed_start.as_bytes();
    if b.len() >= 2 && matches!(b[0], b'-' | b'*' | b'+') && matches!(b[1], b' ' | b'\t') {
        return true;
    }
    let mut i = 0;
    while i < b.len() && b[i].is_ascii_digit() && i < 9 {
        i += 1;
    }
    i > 0 && i + 1 < b.len() && matches!(b[i], b'.' | b')') && matches!(b[i + 1], b' ' | b'\t')
}

fn parse_fence_open(line: &str) -> Option<(u8, usize)> {
    let bytes = line.as_bytes();
    let mut indent = 0;
    while indent < bytes.len() && indent < 3 && bytes[indent] == b' ' {
        indent += 1;
    }
    if indent >= bytes.len() {
        return None;
    }
    let ch = bytes[indent];
    if ch != b'`' && ch != b'~' {
        return None;
    }
    let mut j = indent;
    while j < bytes.len() && bytes[j] == ch {
        j += 1;
    }
    let run = j - indent;
    if run < 3 {
        return None;
    }
    // CommonMark: backtick fence info string may not contain backticks.
    if ch == b'`' && bytes[j..].contains(&b'`') {
        return None;
    }
    Some((ch, run))
}

fn is_fence_close(line: &str, fence_ch: u8, fence_len: usize) -> bool {
    let bytes = line.as_bytes();
    let mut indent = 0;
    while indent < bytes.len() && indent < 3 && bytes[indent] == b' ' {
        indent += 1;
    }
    let mut j = indent;
    while j < bytes.len() && bytes[j] == fence_ch {
        j += 1;
    }
    let run = j - indent;
    run >= fence_len && line[j..].trim().is_empty()
}

fn parse_atx_heading(line: &str) -> Option<(usize, String)> {
    let bytes = line.as_bytes();
    let mut indent = 0;
    while indent < bytes.len() && indent < 3 && bytes[indent] == b' ' {
        indent += 1;
    }
    let mut j = indent;
    while j < bytes.len() && bytes[j] == b'#' && j - indent < 6 {
        j += 1;
    }
    let level = j - indent;
    if level == 0 {
        return None;
    }
    if j < bytes.len() && bytes[j] != b' ' && bytes[j] != b'\t' {
        return None;
    }
    let mut text = line[j..].trim().to_string();
    // Strip optional closing `###` sequence preceded by whitespace.
    let trimmed_end = text.trim_end_matches('#');
    if trimmed_end.len() < text.len()
        && (trimmed_end.is_empty() || trimmed_end.ends_with(' ') || trimmed_end.ends_with('\t'))
    {
        text = trimmed_end.trim().to_string();
    }
    if text.is_empty() {
        return None;
    }
    Some((level, text))
}

fn percent_decode_utf8(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| input.to_string())
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn has_url_scheme(dest: &str) -> bool {
    if dest.starts_with("//") {
        return true;
    }
    let bytes = dest.as_bytes();
    for (idx, &b) in bytes.iter().enumerate() {
        if b == b':' {
            return idx > 0;
        }
        if b == b'/' || b == b'#' || b == b'?' {
            return false;
        }
    }
    false
}

fn split_unescaped_pipe(inner: &str) -> (String, String) {
    let bytes = inner.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 1 < bytes.len() && bytes[i + 1] == b'|' {
            i += 2;
            continue;
        }
        if bytes[i] == b'|' {
            let left = inner[..i].replace(r"\|", "|");
            let right = inner[i + 1..].replace(r"\|", "|");
            return (left, right);
        }
        i += 1;
    }
    (inner.replace(r"\|", "|"), String::new())
}

fn extract_links_from_line(line: &str, line_no: usize, out: &mut Vec<ParsedLink>) {
    let excluded = compute_inline_excluded_ranges(line);
    let bytes = line.as_bytes();
    let len = bytes.len();
    let context = trim_context(line);
    let mut i = 0;

    while i < len {
        if in_excluded(i, &excluded) {
            i += 1;
            continue;
        }

        // 1. Wikilink `[[...]]` (skip `![[...]]` embeds and `\[]` escapes).
        if i + 1 < len && bytes[i] == b'[' && bytes[i + 1] == b'[' {
            let prev = if i > 0 { Some(bytes[i - 1]) } else { None };
            if prev == Some(b'!') || prev == Some(b'\\') {
                i += 2;
                continue;
            }
            let content_start = i + 2;
            let mut j = content_start;
            let mut valid = true;
            while j + 1 < len {
                if bytes[j] == b']' && bytes[j + 1] == b']' {
                    break;
                }
                if bytes[j] == b'[' || bytes[j] == b']' {
                    valid = false;
                    break;
                }
                j += 1;
            }
            if valid && j + 1 < len && bytes[j] == b']' && bytes[j + 1] == b']' {
                let inner = &line[content_start..j];
                let (link_part, alias_raw) = split_unescaped_pipe(inner);
                let (target_part, heading_part) = match link_part.find('#') {
                    Some(h) => (&link_part[..h], &link_part[h + 1..]),
                    None => (link_part.as_str(), ""),
                };
                let target_raw = target_part.trim().to_string();
                let heading = heading_part.trim().to_string();
                let alias = alias_raw.trim().to_string();
                if !target_raw.is_empty() || !heading.is_empty() {
                    out.push(ParsedLink {
                        line: line_no,
                        col: i,
                        target_raw,
                        heading,
                        alias,
                        kind: "wikilink",
                        context: context.clone(),
                    });
                }
                i = j + 2;
                continue;
            }
            i += 2;
            continue;
        }

        // 2. Standard Markdown relative `.md` link `[text](dest)` (skip `![img](...)`).
        if bytes[i] == b'[' {
            let prev = if i > 0 { Some(bytes[i - 1]) } else { None };
            if prev == Some(b'!') || prev == Some(b'\\') || prev == Some(b'[') {
                i += 1;
                continue;
            }
            // Find matching `]` on the same line (ignoring escaped `\]`).
            let mut j = i + 1;
            let mut depth = 1usize;
            while j < len && depth > 0 {
                if bytes[j] == b'\\' && j + 1 < len {
                    j += 2;
                    continue;
                }
                if bytes[j] == b'[' {
                    depth += 1;
                } else if bytes[j] == b']' {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                }
                j += 1;
            }
            if depth == 0 && j + 1 < len && bytes[j + 1] == b'(' {
                let label = line[i + 1..j].trim();
                let dest_start = j + 2;
                if let Some((raw_dest, end_pos)) = parse_markdown_link_dest(line, dest_start) {
                    let trimmed_dest = raw_dest.trim();
                    if !trimmed_dest.is_empty()
                        && !trimmed_dest.starts_with('#')
                        && !trimmed_dest.starts_with('/')
                        && !has_url_scheme(trimmed_dest)
                    {
                        let (path_part, heading_part) = match trimmed_dest.find('#') {
                            Some(h) => (&trimmed_dest[..h], &trimmed_dest[h + 1..]),
                            None => (trimmed_dest, ""),
                        };
                        let decoded_path = percent_decode_utf8(path_part);
                        let path_lower = decoded_path.to_ascii_lowercase();
                        if (path_lower.ends_with(".md") || path_lower.ends_with(".markdown"))
                            && !decoded_path.starts_with('/')
                            && !decoded_path.starts_with('\\')
                        {
                            let decoded_heading = percent_decode_utf8(heading_part);
                            out.push(ParsedLink {
                                line: line_no,
                                col: i,
                                target_raw: decoded_path,
                                heading: decoded_heading.trim().to_string(),
                                alias: label.to_string(),
                                kind: "markdown",
                                context: context.clone(),
                            });
                        }
                    }
                    i = end_pos;
                    continue;
                }
            }
        }

        i += 1;
    }
}

fn parse_markdown_link_dest(line: &str, start: usize) -> Option<(String, usize)> {
    let bytes = line.as_bytes();
    let len = bytes.len();
    let mut i = start;
    while i < len && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if i >= len {
        return None;
    }

    let dest: String;
    if bytes[i] == b'<' {
        i += 1;
        let inner_start = i;
        while i < len && bytes[i] != b'>' {
            if bytes[i] == b'\\' && i + 1 < len {
                i += 2;
                continue;
            }
            i += 1;
        }
        if i >= len {
            return None;
        }
        dest = line[inner_start..i].to_string();
        i += 1;
        while i < len && bytes[i] != b')' {
            i += 1;
        }
        if i >= len {
            return None;
        }
        return Some((dest, i + 1));
    }

    let url_start = i;
    let mut paren_depth = 0usize;
    let mut url_end = None;
    while i < len {
        if bytes[i] == b'\\' && i + 1 < len {
            i += 2;
            continue;
        }
        if bytes[i] == b'(' {
            paren_depth += 1;
            i += 1;
            continue;
        }
        if bytes[i] == b')' {
            if paren_depth == 0 {
                return Some((line[url_start..i].to_string(), i + 1));
            }
            paren_depth -= 1;
            i += 1;
            continue;
        }
        if bytes[i].is_ascii_whitespace() {
            url_end = Some(i);
            break;
        }
        i += 1;
    }

    let end_of_url = url_end?;
    while i < len && bytes[i] != b')' {
        if bytes[i] == b'\\' && i + 1 < len {
            i += 2;
            continue;
        }
        i += 1;
    }
    if i >= len {
        return None;
    }
    Some((line[url_start..end_of_url].to_string(), i + 1))
}

/// Parses headings, Wikilinks, standard relative `.md` links, and GFM tasks from
/// Markdown text while skipping YAML frontmatter, fenced/indented code blocks,
/// `$$` math blocks, HTML raw blocks, and inline code/math spans.
pub fn parse_markdown_document(content: &str) -> ParsedMarkdownDoc {
    let mut doc = ParsedMarkdownDoc::default();
    let mut fence: Option<(u8, usize)> = None;
    let mut in_math_block = false;
    let mut in_frontmatter = false;
    let mut html_end_marker: Option<&'static str> = None;
    let mut prev_blank = true;
    let mut in_indented_code = false;
    let mut in_list = false;
    let mut first_h1: Option<String> = None;

    for (idx, raw_line_with_cr) in content.split('\n').enumerate() {
        let line_no = idx + 1;
        let line = raw_line_with_cr
            .strip_suffix('\r')
            .unwrap_or(raw_line_with_cr);
        let line_no_bom = if line_no == 1 {
            line.strip_prefix('\u{FEFF}').unwrap_or(line)
        } else {
            line
        };
        let trimmed = line_no_bom.trim();

        // 1. YAML frontmatter on line 1.
        if line_no == 1 && trimmed == "---" {
            in_frontmatter = true;
            prev_blank = false;
            continue;
        }
        if in_frontmatter {
            if trimmed == "---" || trimmed == "..." {
                in_frontmatter = false;
                prev_blank = true;
            }
            continue;
        }

        // 2. Active fenced code block.
        if let Some((fch, flen)) = fence {
            if is_fence_close(line_no_bom, fch, flen) {
                fence = None;
            }
            continue;
        }

        // 3. Active display math block `$$ ... $$`.
        if in_math_block {
            if trimmed == "$$" || trimmed.ends_with("$$") {
                in_math_block = false;
            }
            continue;
        }

        // 4. Active raw HTML block (`<pre>`, `<script>`, `<style>`, `<!--`).
        if let Some(end_marker) = html_end_marker {
            if line_no_bom.to_ascii_lowercase().contains(end_marker) {
                html_end_marker = None;
            }
            continue;
        }

        if trimmed.is_empty() {
            prev_blank = true;
            in_indented_code = false;
            in_list = false;
            continue;
        }

        // 5. Indented code block (>= 4 spaces or leading tab when not inside a list).
        let is_indented_4 = line_no_bom.starts_with("    ") || line_no_bom.starts_with('\t');
        if is_indented_4 && !in_list && (prev_blank || in_indented_code) {
            in_indented_code = true;
            prev_blank = false;
            continue;
        }
        in_indented_code = false;

        // 6. Opening fenced code block.
        if let Some(open) = parse_fence_open(line_no_bom) {
            fence = Some(open);
            prev_blank = false;
            in_list = false;
            continue;
        }

        // 7. Opening display math block `$$`.
        if trimmed == "$$" || (trimmed.starts_with("$$") && !trimmed[2..].contains("$$")) {
            in_math_block = true;
            prev_blank = false;
            in_list = false;
            continue;
        }

        // 8. Opening raw HTML block.
        let lower_trim = trimmed.to_ascii_lowercase();
        let html_open = if lower_trim.starts_with("<!--") {
            Some("-->")
        } else if lower_trim.starts_with("<pre") {
            Some("</pre>")
        } else if lower_trim.starts_with("<script") {
            Some("</script>")
        } else if lower_trim.starts_with("<style") {
            Some("</style>")
        } else {
            None
        };
        if let Some(end_marker) = html_open {
            if !lower_trim.contains(end_marker) {
                html_end_marker = Some(end_marker);
            }
            prev_blank = false;
            in_list = false;
            continue;
        }

        // Track list context so nested indented tasks (`    - [ ] sub`) are not treated as code.
        if is_list_item_start(trimmed) {
            in_list = true;
        } else if !line_no_bom.starts_with(' ') && !line_no_bom.starts_with('\t') {
            in_list = false;
        }
        prev_blank = false;

        // 9. ATX heading extraction.
        if let Some((level, text)) = parse_atx_heading(line_no_bom) {
            if level == 1 && first_h1.is_none() {
                first_h1 = Some(text.clone());
            }
            doc.headings.push(text);
        }

        // 10. GFM task extraction (hash uses exact raw line bytes before LF/CRLF).
        if let Some((checked, _cb_off, body_start)) = parse_task_line_structure(line) {
            let body = line[body_start..].trim();
            let due_date = extract_task_due_date(body);
            let raw_line_hash = sha256_hex_bytes(line.as_bytes());
            doc.tasks.push(ParsedTask {
                line: line_no,
                checked,
                text: body.to_string(),
                due_date,
                raw_line_hash,
            });
        }

        // 11. Wikilink & standard relative `.md` link extraction.
        extract_links_from_line(line_no_bom, line_no, &mut doc.links);
    }

    doc.title = first_h1
        .or_else(|| doc.headings.first().cloned())
        .unwrap_or_default();
    doc
}

// ---------- Disk scanning & DB handlers ----------

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn file_mtime_size(path: &Path) -> Option<(i64, i64)> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_INDEX_FILE_BYTES {
        return None;
    }
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    Some((mtime, meta.len() as i64))
}

fn fallback_title_from_path(path_key: &str) -> String {
    let base = path_key.rsplit('/').next().unwrap_or(path_key);
    strip_markdown_ext(base).to_string()
}

pub(crate) fn collect_workspace_markdown_files(root: &Path) -> Vec<(String, PathBuf, i64, i64)> {
    let mut out = Vec::new();
    let walker = ignore::WalkBuilder::new(root)
        .hidden(true)
        .follow_links(false)
        .git_ignore(true)
        .require_git(false)
        .git_global(true)
        .git_exclude(true)
        .filter_entry(|e| e.file_name() != "node_modules")
        .build();
    for entry in walker.flatten() {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let path = entry.path();
        if !is_markdown_path(path) {
            continue;
        }
        if let Some((mtime, size)) = file_mtime_size(path) {
            let canon = normalize_components(&canonicalize_lossy(path));
            let key = normalize_path_key(&canon);
            out.push((key, canon, mtime, size));
        }
    }
    out
}

pub(crate) fn handle_md_index_read_existing_meta(
    conn: &Connection,
    workspace_root: &str,
) -> Result<HashMap<String, (i64, i64)>, String> {
    let mut stmt = conn
        .prepare("SELECT path, mtime, size FROM md_index_files WHERE workspace_root = ?1")
        .map_err(|e| format!("prepare md_index_files meta: {e}"))?;
    let rows = stmt
        .query_map(params![workspace_root], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })
        .map_err(|e| format!("query md_index_files meta: {e}"))?;
    let mut out = HashMap::new();
    for row in rows {
        let (path, mtime, size) = row.map_err(|e| format!("read md_index_files meta: {e}"))?;
        out.insert(path, (mtime, size));
    }
    Ok(out)
}

pub(crate) fn handle_md_index_apply_sync(
    conn: &mut Connection,
    workspace_root: &str,
    upserts: &[IndexedFileWrite],
    removals: &[String],
    reresolve_catalog: Option<&WorkspaceCatalog>,
) -> Result<(), String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("begin md_index sync tx: {e}"))?;
    let ts = now_ms();

    for path in removals {
        tx.execute("DELETE FROM md_index_files WHERE path = ?1", params![path])
            .map_err(|e| format!("delete stale md_index_files: {e}"))?;
    }

    for item in upserts {
        tx.execute(
            "INSERT INTO md_index_files (path, workspace_root, mtime, size, title, headings_json, indexed_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(path) DO UPDATE SET
               workspace_root = excluded.workspace_root,
               mtime = excluded.mtime,
               size = excluded.size,
               title = excluded.title,
               headings_json = excluded.headings_json,
               indexed_at = excluded.indexed_at",
            params![
                item.path,
                item.workspace_root,
                item.mtime,
                item.size,
                item.title,
                item.headings_json,
                ts,
            ],
        )
        .map_err(|e| format!("upsert md_index_files: {e}"))?;

        tx.execute(
            "DELETE FROM md_links WHERE source_path = ?1",
            params![item.path],
        )
        .map_err(|e| format!("clear md_links: {e}"))?;
        if !item.links.is_empty() {
            let mut lstmt = tx
                .prepare_cached(
                    "INSERT INTO md_links (source_path, line, col, target_raw, target_norm, heading, alias, kind, context)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                )
                .map_err(|e| format!("prepare insert md_links: {e}"))?;
            for l in &item.links {
                lstmt
                    .execute(params![
                        item.path,
                        l.line as i64,
                        l.col as i64,
                        l.target_raw,
                        l.target_norm,
                        l.heading,
                        l.alias,
                        l.kind,
                        l.context,
                    ])
                    .map_err(|e| format!("insert md_links: {e}"))?;
            }
        }

        tx.execute(
            "DELETE FROM md_tasks WHERE source_path = ?1",
            params![item.path],
        )
        .map_err(|e| format!("clear md_tasks: {e}"))?;
        if !item.tasks.is_empty() {
            let mut tstmt = tx
                .prepare_cached(
                    "INSERT INTO md_tasks (source_path, line, checked, text, due_date, raw_line_hash)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                )
                .map_err(|e| format!("prepare insert md_tasks: {e}"))?;
            for t in &item.tasks {
                tstmt
                    .execute(params![
                        item.path,
                        t.line as i64,
                        i64::from(t.checked),
                        t.text,
                        t.due_date,
                        t.raw_line_hash,
                    ])
                    .map_err(|e| format!("insert md_tasks: {e}"))?;
            }
        }
    }

    // When files were added or removed, re-resolve existing wikilink target_norm
    // values in memory so newly created or renamed targets immediately link up.
    if let Some(catalog) = reresolve_catalog {
        let mut updates: Vec<(i64, String)> = Vec::new();
        {
            let mut stmt = tx
                .prepare(
                    "SELECT l.id, l.source_path, l.target_raw, l.target_norm, l.kind
                     FROM md_links l
                     JOIN md_index_files f ON f.path = l.source_path
                     WHERE f.workspace_root = ?1",
                )
                .map_err(|e| format!("prepare reresolve md_links: {e}"))?;
            let rows = stmt
                .query_map(params![workspace_root], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                    ))
                })
                .map_err(|e| format!("query reresolve md_links: {e}"))?;
            for row in rows {
                let (id, source_path, target_raw, old_norm, kind) =
                    row.map_err(|e| format!("read reresolve md_links: {e}"))?;
                let source_rel =
                    relative_posix_path(workspace_root, &source_path).unwrap_or(source_path);
                let new_norm = catalog.resolve_target(&source_rel, &target_raw, &kind);
                if new_norm != old_norm {
                    updates.push((id, new_norm));
                }
            }
        }
        if !updates.is_empty() {
            let mut ustmt = tx
                .prepare_cached("UPDATE md_links SET target_norm = ?1 WHERE id = ?2")
                .map_err(|e| format!("prepare update reresolve md_links: {e}"))?;
            for (id, norm) in updates {
                ustmt
                    .execute(params![norm, id])
                    .map_err(|e| format!("update reresolve md_links: {e}"))?;
            }
        }
    }

    tx.commit()
        .map_err(|e| format!("commit md_index sync tx: {e}"))
}

pub(crate) fn handle_md_index_files(
    conn: &Connection,
    workspace_root: &str,
) -> Result<Vec<MdIndexedFileInfo>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT path, title, headings_json
             FROM md_index_files
             WHERE workspace_root = ?1
             ORDER BY path ASC",
        )
        .map_err(|e| format!("prepare md_index_files list: {e}"))?;
    let rows = stmt
        .query_map(params![workspace_root], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| format!("query md_index_files list: {e}"))?;
    let mut out = Vec::new();
    for row in rows {
        let (path, title, headings_json) =
            row.map_err(|e| format!("read md_index_files list: {e}"))?;
        let rel_path = relative_posix_path(workspace_root, &path).unwrap_or_else(|| path.clone());
        let headings: Vec<String> = serde_json::from_str(&headings_json).unwrap_or_default();
        out.push(MdIndexedFileInfo {
            path,
            rel_path,
            title,
            headings,
        });
    }
    Ok(out)
}

pub(crate) fn handle_md_index_backlinks(
    conn: &Connection,
    workspace_root: &str,
    target_path: &str,
) -> Result<Vec<MdBacklinkItem>, String> {
    let target_rel =
        relative_posix_path(workspace_root, target_path).unwrap_or_else(|| target_path.to_string());
    let target_norm = normalize_rel_no_ext(&target_rel);
    if target_norm.is_empty() {
        return Ok(Vec::new());
    }

    let mut stmt = conn
        .prepare(
            "SELECT l.source_path, f.title, l.line, l.col, l.target_raw, l.heading, l.alias, l.kind, l.context
             FROM md_links l
             JOIN md_index_files f ON f.path = l.source_path
             WHERE f.workspace_root = ?1 AND l.target_norm = ?2
             ORDER BY l.source_path ASC, l.line ASC, l.col ASC",
        )
        .map_err(|e| format!("prepare md_index_backlinks: {e}"))?;
    let rows = stmt
        .query_map(params![workspace_root, target_norm], |r| {
            Ok(MdBacklinkItem {
                source_path: r.get(0)?,
                source_title: r.get(1)?,
                line: r.get::<_, i64>(2)?.max(0) as usize,
                col: r.get::<_, i64>(3)?.max(0) as usize,
                target_raw: r.get(4)?,
                heading: r.get(5)?,
                alias: r.get(6)?,
                kind: r.get(7)?,
                context: r.get(8)?,
            })
        })
        .map_err(|e| format!("query md_index_backlinks: {e}"))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| format!("read md_index_backlinks: {e}"))?);
    }
    Ok(out)
}

pub(crate) fn handle_md_index_tasks(
    conn: &Connection,
    workspace_root: &str,
    filter: &MdTasksFilter,
) -> Result<MdTasksQueryResult, String> {
    let mut stmt = conn
        .prepare(
            "SELECT t.source_path, f.title, t.line, t.checked, t.text, t.due_date, t.raw_line_hash
             FROM md_tasks t
             JOIN md_index_files f ON f.path = t.source_path
             WHERE f.workspace_root = ?1
             ORDER BY
               CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END ASC,
               t.due_date ASC,
               t.source_path ASC,
               t.line ASC",
        )
        .map_err(|e| format!("prepare md_index_tasks: {e}"))?;

    let rows = stmt
        .query_map(params![workspace_root], |r| {
            Ok(MdTaskItem {
                source_path: r.get(0)?,
                source_title: r.get(1)?,
                line: r.get::<_, i64>(2)?.max(0) as usize,
                checked: r.get::<_, i64>(3)? != 0,
                text: r.get(4)?,
                due_date: r.get(5)?,
                raw_line_hash: r.get(6)?,
            })
        })
        .map_err(|e| format!("query md_index_tasks: {e}"))?;

    let mut tasks = Vec::new();
    let mut counts_by_date: HashMap<String, MdDateTaskCount> = HashMap::new();

    for row in rows {
        let item = row.map_err(|e| format!("read md_index_tasks: {e}"))?;
        if let Some(ref date) = item.due_date {
            let entry = counts_by_date.entry(date.clone()).or_default();
            entry.total += 1;
            if item.checked {
                entry.completed += 1;
            } else {
                entry.open += 1;
            }
        }

        if let Some(want_checked) = filter.checked {
            if item.checked != want_checked {
                continue;
            }
        }
        if let Some(want_due) = filter.has_due_date {
            if item.due_date.is_some() != want_due {
                continue;
            }
        }
        if let Some(ref from) = filter.due_from {
            match item.due_date.as_deref() {
                Some(d) if d >= from.as_str() => {}
                _ => continue,
            }
        }
        if let Some(ref to) = filter.due_to {
            match item.due_date.as_deref() {
                Some(d) if d <= to.as_str() => {}
                _ => continue,
            }
        }

        tasks.push(item);
    }

    Ok(MdTasksQueryResult {
        tasks,
        counts_by_date,
    })
}

pub(crate) fn handle_md_index_update_toggled_task(
    conn: &mut Connection,
    path_key: &str,
    line: usize,
    checked: bool,
    new_line_hash: &str,
    new_mtime: i64,
    new_size: i64,
) -> Result<Option<String>, String> {
    use rusqlite::OptionalExtension;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("begin toggle index update tx: {e}"))?;
    let workspace_root: Option<String> = tx
        .query_row(
            "SELECT workspace_root FROM md_index_files WHERE path = ?1",
            params![path_key],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| format!("lookup workspace_root after toggle: {e}"))?;
    if workspace_root.is_some() {
        tx.execute(
            "UPDATE md_tasks SET checked = ?1, raw_line_hash = ?2 WHERE source_path = ?3 AND line = ?4",
            params![i64::from(checked), new_line_hash, path_key, line as i64],
        )
        .map_err(|e| format!("update md_tasks after toggle: {e}"))?;
        tx.execute(
            "UPDATE md_index_files SET mtime = ?1, size = ?2, indexed_at = ?3 WHERE path = ?4",
            params![new_mtime, new_size, now_ms(), path_key],
        )
        .map_err(|e| format!("update md_index_files after toggle: {e}"))?;
    }
    tx.commit()
        .map_err(|e| format!("commit toggle index update tx: {e}"))?;
    Ok(workspace_root)
}

pub(crate) fn build_indexed_file_write(
    workspace_root: &str,
    path_key: &str,
    disk_path: &Path,
    mtime: i64,
    size: i64,
    catalog: &WorkspaceCatalog,
) -> Result<IndexedFileWrite, String> {
    let bytes = fs::read(disk_path).map_err(|e| format!("read {}: {e}", disk_path.display()))?;
    let content = String::from_utf8_lossy(&bytes);
    let parsed = parse_markdown_document(&content);
    let source_rel =
        relative_posix_path(workspace_root, path_key).unwrap_or_else(|| path_key.to_string());

    let title = if parsed.title.is_empty() {
        fallback_title_from_path(path_key)
    } else {
        parsed.title
    };
    let headings_json =
        serde_json::to_string(&parsed.headings).unwrap_or_else(|_| "[]".to_string());

    let links = parsed
        .links
        .into_iter()
        .map(|l| {
            let target_norm = catalog.resolve_target(&source_rel, &l.target_raw, l.kind);
            ResolvedLinkRow {
                line: l.line,
                col: l.col,
                target_raw: l.target_raw,
                target_norm,
                heading: l.heading,
                alias: l.alias,
                kind: l.kind.to_string(),
                context: l.context,
            }
        })
        .collect();

    Ok(IndexedFileWrite {
        path: path_key.to_string(),
        workspace_root: workspace_root.to_string(),
        mtime,
        size,
        title,
        headings_json,
        links,
        tasks: parsed.tasks,
    })
}

/// Computes incremental workspace diff on disk (off the DB thread) and prepares
/// upserts/removals + catalog for atomic SQLite commit.
pub(crate) fn plan_workspace_sync(
    workspace_root_path: &Path,
    existing: &HashMap<String, (i64, i64)>,
) -> (
    String,
    Vec<IndexedFileWrite>,
    Vec<String>,
    Option<WorkspaceCatalog>,
    MdIndexSyncStats,
) {
    let started = Instant::now();
    let ws_canon = normalize_components(&canonicalize_lossy(workspace_root_path));
    let ws_key = normalize_path_key(&ws_canon);
    let disk_files = collect_workspace_markdown_files(&ws_canon);

    let mut rel_paths = Vec::with_capacity(disk_files.len());
    let mut disk_keys = HashSet::with_capacity(disk_files.len());
    for (key, _, _, _) in &disk_files {
        disk_keys.insert(key.clone());
        if let Some(rel) = relative_posix_path(&ws_key, key) {
            rel_paths.push(rel);
        }
    }
    let catalog = WorkspaceCatalog::from_rel_paths(&rel_paths);

    let mut removals: Vec<String> = existing
        .keys()
        .filter(|k| !disk_keys.contains(*k))
        .cloned()
        .collect();
    removals.sort();

    let mut added_or_removed = !removals.is_empty();
    let mut upserts = Vec::new();
    let mut skipped_files = 0usize;

    for (key, disk_path, mtime, size) in &disk_files {
        match existing.get(key) {
            Some(&(prev_mtime, prev_size)) if prev_mtime == *mtime && prev_size == *size => {
                skipped_files += 1;
                continue;
            }
            None => {
                added_or_removed = true;
            }
            Some(_) => {}
        }
        if let Ok(item) = build_indexed_file_write(&ws_key, key, disk_path, *mtime, *size, &catalog)
        {
            upserts.push(item);
        }
    }

    let stats = MdIndexSyncStats {
        workspace_root: ws_key.clone(),
        total_files: disk_files.len(),
        indexed_files: upserts.len(),
        skipped_files,
        removed_files: removals.len(),
        duration_ms: started.elapsed().as_millis() as u64,
    };

    let reresolve = if added_or_removed {
        Some(catalog)
    } else {
        None
    };

    (ws_key, upserts, removals, reresolve, stats)
}

// ---------- Safe closed-file task toggle (ADR 0017 §2.3) ----------

/// Atomically toggles a single GFM task checkbox (`[ ]` <-> `[x]`) on a closed
/// file after verifying SHA-256 line hash and expected checked state. Preserves
/// every other byte including LF/CRLF line endings and trailing newline status.
pub(crate) fn toggle_markdown_task_on_disk(
    path: &Path,
    line_1based: usize,
    expected_checked: bool,
    expected_line_hash: &str,
) -> Result<(ToggleMarkdownTaskResult, Option<(i64, i64)>), String> {
    let bytes = fs::read(path).map_err(|e| format!("read {}: {e}", path.display()))?;

    // Build exact byte spans `(line_start, content_end)` for every line.
    let mut spans: Vec<(usize, usize)> = Vec::new();
    let mut pos = 0usize;
    while pos <= bytes.len() {
        let next_nl = bytes[pos..].iter().position(|&b| b == b'\n');
        match next_nl {
            Some(rel_nl) => {
                let nl = pos + rel_nl;
                let content_end = if nl > pos && bytes[nl - 1] == b'\r' {
                    nl - 1
                } else {
                    nl
                };
                spans.push((pos, content_end));
                pos = nl + 1;
                if pos == bytes.len() {
                    // Trailing newline does not create an extra content line beyond EOF unless needed.
                    break;
                }
            }
            None => {
                if pos < bytes.len() || spans.is_empty() {
                    spans.push((pos, bytes.len()));
                }
                break;
            }
        }
    }

    if line_1based == 0 || line_1based > spans.len() {
        return Ok((
            ToggleMarkdownTaskResult {
                updated: false,
                conflict: true,
                conflict_reason: Some("line_out_of_bounds".to_string()),
                checked: expected_checked,
                new_line_hash: String::new(),
            },
            None,
        ));
    }

    let (line_start, content_end) = spans[line_1based - 1];
    let raw_line_bytes = &bytes[line_start..content_end];
    let actual_hash = sha256_hex_bytes(raw_line_bytes);
    let raw_line_str = std::str::from_utf8(raw_line_bytes).map_err(|_| {
        format!(
            "line {line_1based} in {} is not valid UTF-8",
            path.display()
        )
    })?;

    let Some((actual_checked, cb_offset, _)) = parse_task_line_structure(raw_line_str) else {
        return Ok((
            ToggleMarkdownTaskResult {
                updated: false,
                conflict: true,
                conflict_reason: Some("not_a_task_line".to_string()),
                checked: expected_checked,
                new_line_hash: actual_hash,
            },
            None,
        ));
    };

    if actual_hash != expected_line_hash {
        return Ok((
            ToggleMarkdownTaskResult {
                updated: false,
                conflict: true,
                conflict_reason: Some("line_hash_mismatch".to_string()),
                checked: actual_checked,
                new_line_hash: actual_hash,
            },
            None,
        ));
    }

    if actual_checked != expected_checked {
        return Ok((
            ToggleMarkdownTaskResult {
                updated: false,
                conflict: true,
                conflict_reason: Some("checked_state_mismatch".to_string()),
                checked: actual_checked,
                new_line_hash: actual_hash,
            },
            None,
        ));
    }

    let next_checked = !actual_checked;
    let replacement_byte = if next_checked { b'x' } else { b' ' };
    let mut updated_bytes = bytes;
    updated_bytes[line_start + cb_offset] = replacement_byte;
    let new_line_hash = sha256_hex_bytes(&updated_bytes[line_start..content_end]);

    atomic_write_bytes(path, &updated_bytes, None)?;
    let meta = file_mtime_size(path);

    Ok((
        ToggleMarkdownTaskResult {
            updated: true,
            conflict: false,
            conflict_reason: None,
            checked: next_checked,
            new_line_hash,
        },
        meta,
    ))
}

/// Checks whether a candidate path stays lexically inside `workspace_root`
/// (rejecting `..` traversal before hitting disk).
#[allow(dead_code)]
pub(crate) fn path_inside_workspace(workspace_root: &Path, candidate: &Path) -> bool {
    let norm_ws = normalize_components(&canonicalize_lossy(workspace_root));
    let norm_cand = normalize_components(&canonicalize_lossy(candidate));
    if norm_cand
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return false;
    }
    norm_cand.starts_with(&norm_ws)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::metadata::schema::{open_and_migrate, MIGRATIONS};
    use std::sync::atomic::{AtomicU32, Ordering};

    fn test_dir(tag: &str) -> PathBuf {
        static SEQ: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "pica-md-index-{tag}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn parses_wikilinks_standard_md_links_and_skips_code_and_math_blocks() {
        let md = "\
---
title: Frontmatter [[ignored-fm]]
---
# Main Title

See [[note]], [[note#Sec 1]], [[note|Custom Alias]], [[sub/doc#H2|Label]], and [[#Main Title]].
Also standard [Ref](other.md#Part%201) and [Sub](sub/nested%20file.md) plus external [Web](https://example.com/a.md) and ![Img](pic.md) and ![[embed]].
Inline code `[[fake-code]] [fake](x.md)` and inline math $[[fake-math]]$ must be skipped.

```markdown
[[inside-fenced]]
[inside](fenced.md)
- [ ] fake task inside fence 📅 2026-12-22
```

~~~text
[[inside-tilde]]
- [ ] fake task inside tilde @2026-12-22
~~~

$$
[[inside-math-block]]
- [ ] fake task in math
$$

    [[inside-indented-code]]
    - [ ] fake indented task

<!--
[[inside-html-comment]]
- [ ] fake html comment task
-->

## Real Section
- [ ] Real task one 📅 2026-12-22
  - [x] Nested done task @2024-02-29
    - [ ] Deeply nested list task (4-space indent inside list!)
- [ ] Invalid calendar dates 📅 2026-02-30 and @2026-02-29 and @2026-13-01
- [ ] Email foo@2026-12-22 should not match
- [ ] Undated task with `📅 2026-12-25` inside inline code
1. [ ] Ordered task with emoji variation selector 📅\u{FE0F}2026-12-31
";

        let doc = parse_markdown_document(md);
        assert_eq!(doc.title, "Main Title");
        assert_eq!(doc.headings, vec!["Main Title", "Real Section"]);

        // Links: 5 wikilinks + 2 standard local `.md` links = 7 total.
        assert_eq!(doc.links.len(), 7, "links: {:#?}", doc.links);
        assert_eq!(doc.links[0].kind, "wikilink");
        assert_eq!(doc.links[0].target_raw, "note");
        assert_eq!(doc.links[1].target_raw, "note");
        assert_eq!(doc.links[1].heading, "Sec 1");
        assert_eq!(doc.links[2].alias, "Custom Alias");
        assert_eq!(doc.links[3].target_raw, "sub/doc");
        assert_eq!(doc.links[3].heading, "H2");
        assert_eq!(doc.links[3].alias, "Label");
        assert_eq!(doc.links[4].target_raw, "");
        assert_eq!(doc.links[4].heading, "Main Title");
        assert_eq!(doc.links[5].kind, "markdown");
        assert_eq!(doc.links[5].target_raw, "other.md");
        assert_eq!(doc.links[5].heading, "Part 1");
        assert_eq!(doc.links[6].kind, "markdown");
        assert_eq!(doc.links[6].target_raw, "sub/nested file.md");

        // Tasks: 7 real tasks, 0 fake tasks from code/math/html blocks.
        assert_eq!(doc.tasks.len(), 7, "tasks: {:#?}", doc.tasks);
        assert!(!doc.tasks[0].checked);
        assert_eq!(doc.tasks[0].due_date.as_deref(), Some("2026-12-22"));
        assert!(doc.tasks[1].checked);
        assert_eq!(doc.tasks[1].due_date.as_deref(), Some("2024-02-29"));
        assert!(!doc.tasks[2].checked);
        assert_eq!(doc.tasks[2].due_date, None);
        assert_eq!(doc.tasks[3].due_date, None); // invalid dates rejected
        assert_eq!(doc.tasks[4].due_date, None); // email@date rejected
        assert_eq!(doc.tasks[5].due_date, None); // date inside inline code ignored
        assert_eq!(doc.tasks[6].due_date.as_deref(), Some("2026-12-31"));
    }

    #[test]
    fn disambiguates_duplicate_basenames_same_dir_then_shortest_path() {
        let catalog = WorkspaceCatalog::from_rel_paths([
            "deep/nested/note.md",
            "a/note.md",
            "sub/note.md",
            "sub/caller.md",
            "other/caller.md",
        ]);

        // Caller in `sub/` resolves `[[note]]` to same-directory `sub/note`.
        assert_eq!(
            catalog.resolve_target("sub/caller.md", "note", "wikilink"),
            "sub/note"
        );
        // Caller in `other/` has no same-directory `note.md`, so shortest path `a/note` wins over `sub/note` & `deep/nested/note`.
        assert_eq!(
            catalog.resolve_target("other/caller.md", "note", "wikilink"),
            "a/note"
        );
        // Explicit path overrides basename disambiguation.
        assert_eq!(
            catalog.resolve_target("sub/caller.md", "deep/nested/note", "wikilink"),
            "deep/nested/note"
        );
    }

    #[test]
    fn incremental_sync_skips_unchanged_updates_modified_and_cascades_deletes() {
        let dir = test_dir("incremental");
        let ws = dir.join("ws");
        let db = dir.join("metadata.sqlite");
        fs::create_dir_all(ws.join("sub")).unwrap();

        fs::write(
            ws.join("index.md"),
            "# Index\n\nLink [[target]] and [sub](sub/child.md#S1)\n- [ ] Write docs 📅 2026-12-22\n",
        )
        .unwrap();
        fs::write(ws.join("target.md"), "# Target\n\nBody\n").unwrap();
        fs::write(
            ws.join("sub/child.md"),
            "# Child\n\n## S1\n- [x] Done task @2026-12-23\n",
        )
        .unwrap();

        let mut conn = open_and_migrate(&db, MIGRATIONS).unwrap();
        let ws_key = normalize_path_key(&normalize_components(&canonicalize_lossy(&ws)));

        // 1. Cold sync indexes all 3 files.
        let existing1 = handle_md_index_read_existing_meta(&conn, &ws_key).unwrap();
        let (_, up1, rem1, cat1, stats1) = plan_workspace_sync(&ws, &existing1);
        handle_md_index_apply_sync(&mut conn, &ws_key, &up1, &rem1, cat1.as_ref()).unwrap();
        assert_eq!(stats1.total_files, 3);
        assert_eq!(stats1.indexed_files, 3);
        assert_eq!(stats1.skipped_files, 0);

        // Backlinks for target.md & sub/child.md work immediately.
        let target_key = normalize_path_key(&normalize_components(&canonicalize_lossy(
            &ws.join("target.md"),
        )));
        let bl_target = handle_md_index_backlinks(&conn, &ws_key, &target_key).unwrap();
        assert_eq!(bl_target.len(), 1);
        assert_eq!(bl_target[0].kind, "wikilink");

        let child_key = normalize_path_key(&normalize_components(&canonicalize_lossy(
            &ws.join("sub/child.md"),
        )));
        let bl_child = handle_md_index_backlinks(&conn, &ws_key, &child_key).unwrap();
        assert_eq!(bl_child.len(), 1);
        assert_eq!(bl_child[0].kind, "markdown");
        assert_eq!(bl_child[0].heading, "S1");

        // Tasks query + counts_by_date.
        let tasks = handle_md_index_tasks(&conn, &ws_key, &MdTasksFilter::default()).unwrap();
        assert_eq!(tasks.tasks.len(), 2);
        assert_eq!(tasks.counts_by_date["2026-12-22"].open, 1);
        assert_eq!(tasks.counts_by_date["2026-12-23"].completed, 1);

        // 2. Warm sync without changes skips all 3 files.
        let existing2 = handle_md_index_read_existing_meta(&conn, &ws_key).unwrap();
        let (_, up2, rem2, cat2, stats2) = plan_workspace_sync(&ws, &existing2);
        handle_md_index_apply_sync(&mut conn, &ws_key, &up2, &rem2, cat2.as_ref()).unwrap();
        assert_eq!(stats2.indexed_files, 0);
        assert_eq!(stats2.skipped_files, 3);
        assert_eq!(stats2.removed_files, 0);

        // 3. Delete index.md -> cascade removes its backlinks and task cleanly.
        fs::remove_file(ws.join("index.md")).unwrap();
        let existing3 = handle_md_index_read_existing_meta(&conn, &ws_key).unwrap();
        let (_, up3, rem3, cat3, stats3) = plan_workspace_sync(&ws, &existing3);
        handle_md_index_apply_sync(&mut conn, &ws_key, &up3, &rem3, cat3.as_ref()).unwrap();
        assert_eq!(stats3.removed_files, 1);
        assert!(handle_md_index_backlinks(&conn, &ws_key, &target_key)
            .unwrap()
            .is_empty());
        let tasks_after = handle_md_index_tasks(&conn, &ws_key, &MdTasksFilter::default()).unwrap();
        assert_eq!(tasks_after.tasks.len(), 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn toggle_markdown_task_preserves_lf_and_crlf_and_rejects_hash_drift() {
        let dir = test_dir("toggle");

        // 1. LF file round-trip toggle `[ ]` -> `[x]` -> `[ ]`.
        let lf_path = dir.join("lf.md");
        let lf_orig = "# Tasks\n- [ ] Ship v0.8 📅 2026-12-22\n- [x] Already done\n";
        fs::write(&lf_path, lf_orig).unwrap();
        let parsed_lf = parse_markdown_document(lf_orig);
        let t0 = &parsed_lf.tasks[0];

        let (res1, _) =
            toggle_markdown_task_on_disk(&lf_path, t0.line, false, &t0.raw_line_hash).unwrap();
        assert!(res1.updated);
        assert!(!res1.conflict);
        assert!(res1.checked);
        let after1 = fs::read_to_string(&lf_path).unwrap();
        assert_eq!(
            after1,
            "# Tasks\n- [x] Ship v0.8 📅 2026-12-22\n- [x] Already done\n"
        );

        // Stale hash must be rejected with ZERO bytes modified.
        let (conflict_res, _) =
            toggle_markdown_task_on_disk(&lf_path, t0.line, false, &t0.raw_line_hash).unwrap();
        assert!(!conflict_res.updated);
        assert!(conflict_res.conflict);
        assert_eq!(
            conflict_res.conflict_reason.as_deref(),
            Some("line_hash_mismatch")
        );
        assert_eq!(fs::read_to_string(&lf_path).unwrap(), after1);

        // Toggle back with the new hash.
        let (res2, _) =
            toggle_markdown_task_on_disk(&lf_path, t0.line, true, &res1.new_line_hash).unwrap();
        assert!(res2.updated);
        assert!(!res2.checked);
        assert_eq!(fs::read_to_string(&lf_path).unwrap(), lf_orig);

        // 2. CRLF file preserves exact `\r\n` bytes and no trailing newline.
        let crlf_path = dir.join("crlf.md");
        let crlf_orig = "# Win\r\n- [ ] First @2026-12-22\r\n- [ ] Second";
        fs::write(&crlf_path, crlf_orig.as_bytes()).unwrap();
        let parsed_crlf = parse_markdown_document(crlf_orig);
        let wt = &parsed_crlf.tasks[0];

        let (wres, _) =
            toggle_markdown_task_on_disk(&crlf_path, wt.line, false, &wt.raw_line_hash).unwrap();
        assert!(wres.updated);
        assert_eq!(
            fs::read(&crlf_path).unwrap(),
            b"# Win\r\n- [x] First @2026-12-22\r\n- [ ] Second"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn indexes_1000_markdown_files_cleanly_and_fast_on_warm_sync() {
        let dir = test_dir("bench-1000");
        let ws = dir.join("ws");
        let db = dir.join("metadata.sqlite");
        fs::create_dir_all(&ws).unwrap();

        for i in 0..1000 {
            let body = format!(
                "# Note {i}\n\nLink to [[note-{}]]\n- [ ] Task {i} 📅 2026-12-{:02}\n",
                (i + 1) % 1000,
                (i % 28) + 1
            );
            fs::write(ws.join(format!("note-{i}.md")), body).unwrap();
        }

        let mut conn = open_and_migrate(&db, MIGRATIONS).unwrap();
        let ws_key = normalize_path_key(&normalize_components(&canonicalize_lossy(&ws)));

        let existing1 = handle_md_index_read_existing_meta(&conn, &ws_key).unwrap();
        let (_, up1, rem1, cat1, stats1) = plan_workspace_sync(&ws, &existing1);
        handle_md_index_apply_sync(&mut conn, &ws_key, &up1, &rem1, cat1.as_ref()).unwrap();
        assert_eq!(stats1.total_files, 1000);
        assert_eq!(stats1.indexed_files, 1000);

        let existing2 = handle_md_index_read_existing_meta(&conn, &ws_key).unwrap();
        let (_, up2, rem2, cat2, stats2) = plan_workspace_sync(&ws, &existing2);
        handle_md_index_apply_sync(&mut conn, &ws_key, &up2, &rem2, cat2.as_ref()).unwrap();
        assert_eq!(stats2.total_files, 1000);
        assert_eq!(stats2.indexed_files, 0);
        assert_eq!(stats2.skipped_files, 1000);

        let note0_key = normalize_path_key(&normalize_components(&canonicalize_lossy(
            &ws.join("note-0.md"),
        )));
        let bl = handle_md_index_backlinks(&conn, &ws_key, &note0_key).unwrap();
        assert_eq!(bl.len(), 1);
        assert!(bl[0].source_path.ends_with("note-999.md"));

        let tasks = handle_md_index_tasks(&conn, &ws_key, &MdTasksFilter::default()).unwrap();
        assert_eq!(tasks.tasks.len(), 1000);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn toggle_markdown_task_command_rejects_ungranted_path_and_watcher_refreshes_single_file() {
        let dir = test_dir("grant-and-watcher");
        let ws = dir.join("ws");
        let outside = dir.join("outside.md");
        let app_data = dir.join("appdata");
        fs::create_dir_all(&ws).unwrap();
        fs::create_dir_all(&app_data).unwrap();
        fs::write(&outside, "- [ ] Secret task 📅 2026-12-22\n").unwrap();

        // 1. Grant check strictly rejects ungranted paths before disk write.
        let grants = crate::Grants::new();
        grants.grant(&ws);
        let err = crate::check_grant(&grants, outside.to_str().unwrap()).unwrap_err();
        assert!(err.contains("not granted"));

        // 2. MetadataState::refresh_markdown_file_for_watcher updates single-file index & cascades delete.
        let state = crate::metadata::MetadataState::open(app_data);
        assert!(state.is_available());
        let note_a = ws.join("a.md");
        let note_b = ws.join("b.md");
        fs::write(
            &note_a,
            "# Note A\n\nLinks [[b]]\n- [ ] Task A @2026-12-22\n",
        )
        .unwrap();
        fs::write(&note_b, "# Note B\n").unwrap();

        assert!(state
            .refresh_markdown_file_for_watcher(&ws, &note_b)
            .unwrap());
        assert!(state
            .refresh_markdown_file_for_watcher(&ws, &note_a)
            .unwrap());

        let ws_key = normalize_path_key(&normalize_components(&canonicalize_lossy(&ws)));
        let b_key = normalize_path_key(&normalize_components(&canonicalize_lossy(&note_b)));
        let tx = state.sender().unwrap();
        let (rtx, rrx) = std::sync::mpsc::channel();
        tx.send(crate::metadata::DbMessage::MdIndexBacklinks {
            workspace_root: ws_key.clone(),
            target_path: b_key.clone(),
            reply: rtx,
        })
        .unwrap();
        let bl = rrx.recv().unwrap().unwrap();
        assert_eq!(bl.len(), 1);
        assert_eq!(bl[0].source_title, "Note A");

        // Deleting a.md and refreshing removes its backlink cleanly.
        fs::remove_file(&note_a).unwrap();
        assert!(state
            .refresh_markdown_file_for_watcher(&ws, &note_a)
            .unwrap());
        let (rtx2, rrx2) = std::sync::mpsc::channel();
        tx.send(crate::metadata::DbMessage::MdIndexBacklinks {
            workspace_root: ws_key.clone(),
            target_path: b_key,
            reply: rtx2,
        })
        .unwrap();
        assert!(rrx2.recv().unwrap().unwrap().is_empty());

        // 3. Hidden paths (`.git/`, `.trash/`, dotfiles) and `node_modules/` must never enter the index.
        let excluded_paths = [
            ws.join(".git/COMMIT_EDITMSG.md"),
            ws.join(".trash/deleted.md"),
            ws.join("node_modules/pkg/README.md"),
            ws.join(".hidden.md"),
        ];
        for p in &excluded_paths {
            if let Some(parent) = p.parent() {
                fs::create_dir_all(parent).unwrap();
            }
            fs::write(
                p,
                "# Noise\n\nLinks [[b]]\n- [ ] Hidden task 📅 2026-12-22\n",
            )
            .unwrap();
            assert!(
                !state.refresh_markdown_file_for_watcher(&ws, p).unwrap(),
                "excluded path {} must not pollute index",
                p.display()
            );
        }
        let (ftx, frx) = std::sync::mpsc::channel();
        tx.send(crate::metadata::DbMessage::MdIndexFiles {
            workspace_root: ws_key.clone(),
            reply: ftx,
        })
        .unwrap();
        let indexed_files = frx.recv().unwrap().unwrap();
        assert_eq!(indexed_files.len(), 1);
        assert_eq!(indexed_files[0].rel_path, "b.md");

        // 4. `handle_md_index_update_toggled_task` returns real workspace_root for indexed files
        //    and `None` for unindexed files (so `toggle_markdown_task` emits accurate workspaceRoot).
        let note_c = ws.join("c.md");
        fs::write(&note_c, "# Note C\n- [ ] Toggle me 📅 2026-12-22\n").unwrap();
        assert!(state
            .refresh_markdown_file_for_watcher(&ws, &note_c)
            .unwrap());
        let c_key = normalize_path_key(&normalize_components(&canonicalize_lossy(&note_c)));
        let (utx, urx) = std::sync::mpsc::channel();
        tx.send(crate::metadata::DbMessage::MdIndexUpdateToggledTask {
            path_key: c_key,
            line: 2,
            checked: true,
            new_line_hash: "updated-hash".to_string(),
            new_mtime: 1234,
            new_size: 42,
            reply: utx,
        })
        .unwrap();
        assert_eq!(urx.recv().unwrap().unwrap(), Some(ws_key));

        let (utx2, urx2) = std::sync::mpsc::channel();
        tx.send(crate::metadata::DbMessage::MdIndexUpdateToggledTask {
            path_key: "/unindexed/file.md".to_string(),
            line: 1,
            checked: true,
            new_line_hash: "h".to_string(),
            new_mtime: 1,
            new_size: 1,
            reply: utx2,
        })
        .unwrap();
        assert_eq!(urx2.recv().unwrap().unwrap(), None);

        let _ = fs::remove_dir_all(&dir);
    }
}
