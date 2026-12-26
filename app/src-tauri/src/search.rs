//! Workspace file listing and on-demand global search (ADR 0004 §2.5 owns
//! watchers; search is scan-on-demand with the ripgrep libraries — no
//! index). Both commands are restricted to granted roots like every other
//! filesystem command.
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

use grep_regex::RegexMatcherBuilder;
use grep_searcher::sinks::UTF8;
use grep_searcher::SearcherBuilder;
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::{canonicalize_lossy, Grants};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WsFileEntry {
    path: String,
    rel_path: String,
    name: String,
}

fn is_supported(path: &Path, extensions: &[String]) -> bool {
    if extensions.is_empty() {
        return true;
    }
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| extensions.iter().any(|x| x.eq_ignore_ascii_case(e)))
        .unwrap_or(false)
}

fn collect_files(root: &Path, extensions: &[String]) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let walker = ignore::WalkBuilder::new(root)
        .hidden(true) // skip dotfiles/dot-dirs
        .git_ignore(true)
        .require_git(false) // respect .gitignore even outside git repos
        .git_global(true)
        .git_exclude(true)
        .filter_entry(|e| e.file_name() != "node_modules")
        .build();
    for entry in walker.flatten() {
        if entry.file_type().map(|t| t.is_file()).unwrap_or(false)
            && is_supported(entry.path(), extensions)
        {
            out.push(entry.path().to_path_buf());
        }
    }
    out
}

fn rel_path(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| path.to_string_lossy().to_string())
}

/// Lists workspace files for the palette and search, respecting .gitignore,
/// skipping hidden entries and node_modules, filtered to supported kinds.
#[tauri::command]
pub fn list_workspace_files(
    root: String,
    extensions: Vec<String>,
    grants: State<'_, Grants>,
) -> Result<Vec<WsFileEntry>, String> {
    let root_path = PathBuf::from(&root);
    if !grants.is_granted(&root_path) {
        return Err(format!("path not granted: {root}"));
    }
    let root_canon = root_path.canonicalize().unwrap_or(root_path);
    let mut entries: Vec<WsFileEntry> = collect_files(&root_canon, &extensions)
        .iter()
        .map(|p| WsFileEntry {
            path: p.to_string_lossy().to_string(),
            rel_path: rel_path(&root_canon, p),
            name: p
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default(),
        })
        .collect();
    entries.sort_by_key(|e| e.rel_path.to_lowercase());
    Ok(entries)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOptions {
    pub case_sensitive: bool,
    pub regex: bool,
    pub whole_word: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct MatchLine {
    line: String,
    line_number: u64,
    /// UTF-16 code-unit offsets relative to `line` (the possibly clipped snippet).
    ranges: Vec<(usize, usize)>,
    /// Legacy alias kept for compatibility (`clipped_start`).
    clipped: bool,
    clipped_start: bool,
    clipped_end: bool,
    /// UTF-16 code-unit offset where `line` begins inside the full source line.
    snippet_offset: usize,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct FileMatches {
    request_id: u32,
    path: String,
    matches: Vec<MatchLine>,
    total: usize,
}

const MAX_MATCHES_PER_FILE: usize = 5;
const MAX_TOTAL_MATCHES: usize = 2000;
const MAX_LINE: usize = 300;

/// Converts a UTF-8 byte index in `s` into its exact UTF-16 code-unit offset
/// (matching JavaScript `string.slice` and CodeMirror 6 coordinates).
fn byte_to_utf16_offset(s: &str, byte_idx: usize) -> usize {
    let mut safe = byte_idx.min(s.len());
    while safe > 0 && !s.is_char_boundary(safe) {
        safe -= 1;
    }
    s[..safe].encode_utf16().count()
}

pub(crate) struct ClippedLine {
    pub(crate) text: String,
    /// UTF-16 code-unit offsets relative to `text`.
    pub(crate) ranges: Vec<(usize, usize)>,
    pub(crate) clipped_start: bool,
    pub(crate) clipped_end: bool,
    /// UTF-16 code-unit offset where `text` starts in the full source line.
    pub(crate) snippet_offset: usize,
}

/// Clips a long line around the first match (on UTF-8 char boundaries) and
/// converts all match ranges plus the snippet start offset to UTF-16 code units
/// at the IPC boundary so JS/CodeMirror highlighting and click-to-jump match
/// byte-for-byte with Rust search results (Issue #224).
pub(crate) fn clip_line(line: &str, byte_ranges: &[(usize, usize)]) -> ClippedLine {
    let (start, end) = if line.len() <= MAX_LINE {
        (0, line.len())
    } else {
        let first_start = byte_ranges
            .first()
            .map(|r| r.0)
            .unwrap_or(0)
            .min(line.len());
        // Only send the visible part. Jumping re-matches the full source line.
        let mut s = first_start.saturating_sub(40);
        while s > 0 && !line.is_char_boundary(s) {
            s -= 1;
        }
        let mut e = (s + MAX_LINE).min(line.len());
        while e < line.len() && !line.is_char_boundary(e) {
            e -= 1;
        }
        (s, e)
    };
    let snippet = &line[start..end];
    let snippet_offset = byte_to_utf16_offset(line, start);
    let ranges = byte_ranges
        .iter()
        .filter(|r| r.1 > start && r.0 < end)
        .map(|r| {
            let rel_start = r.0.saturating_sub(start);
            let rel_end = r.1.min(end) - start;
            (
                byte_to_utf16_offset(snippet, rel_start),
                byte_to_utf16_offset(snippet, rel_end),
            )
        })
        .collect();
    ClippedLine {
        text: snippet.to_string(),
        ranges,
        clipped_start: start > 0,
        clipped_end: end < line.len(),
        snippet_offset,
    }
}

#[derive(Clone)]
struct FileHit {
    path: String,
    matches: Vec<MatchLine>,
    total: usize,
}

fn search_file(
    searcher: &mut grep_searcher::Searcher,
    matcher: &grep_regex::RegexMatcher,
    path: &Path,
) -> Result<FileHit, String> {
    use grep_matcher::Matcher;
    let mut matches: Vec<MatchLine> = Vec::new();
    let mut total = 0usize;
    searcher
        .search_path(
            matcher,
            path,
            UTF8(|line_number, line| {
                let mut ranges: Vec<(usize, usize)> = Vec::new();
                let trimmed = line.trim_end_matches(['\n', '\r']);
                let show_line = matches.len() < MAX_MATCHES_PER_FILE;
                let mut count = 0;
                let _ = matcher.find_iter(trimmed.as_bytes(), |hit| {
                    count += 1;
                    if show_line && ranges.len() < 64 {
                        ranges.push((hit.start(), hit.end()));
                    }
                    true
                });
                total += count.max(1);
                if show_line {
                    let clipped = clip_line(trimmed, &ranges);
                    matches.push(MatchLine {
                        line: clipped.text,
                        line_number,
                        ranges: clipped.ranges,
                        clipped: clipped.clipped_start,
                        clipped_start: clipped.clipped_start,
                        clipped_end: clipped.clipped_end,
                        snippet_offset: clipped.snippet_offset,
                    });
                }
                // Keep scanning: the per-file total count must be exact.
                Ok(true)
            }),
        )
        .map_err(|e| format!("search {}: {e}", path.display()))?;
    Ok(FileHit {
        path: path.to_string_lossy().to_string(),
        matches,
        total,
    })
}

/// Scans the workspace on demand. Emits `search-result` per file with
/// matches (≤5 lines each) and `search-done` at the end. Cooperative
/// cancel: a newer query sets the previous request's flag.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn search_workspace(
    app: AppHandle,
    state: State<'_, crate::SearchState>,
    request_id: u32,
    root: String,
    query: String,
    options: SearchOptions,
    exclude_paths: Vec<String>,
    extensions: Vec<String>,
    grants: State<'_, Grants>,
) -> Result<(), String> {
    let root_path = PathBuf::from(&root);
    if !grants.is_granted(&root_path) {
        return Err(format!("path not granted: {root}"));
    }
    if query.is_empty() {
        return Err("empty query".to_string());
    }
    let matcher = RegexMatcherBuilder::new()
        .case_insensitive(!options.case_sensitive)
        .fixed_strings(!options.regex)
        .word(options.whole_word)
        .build(&query)
        .map_err(|e| {
            let msg = format!("invalid query: {e}");
            let _ = app.emit(
                "search-error",
                serde_json::json!({ "requestId": request_id, "error": msg }),
            );
            msg
        })?;

    // Cancel any previous search, register this one.
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut guard = state.current.lock().map_err(|_| "lock poisoned")?;
        if let Some((_, flag)) = guard.take() {
            flag.store(true, Ordering::SeqCst);
        }
        *guard = Some((request_id, cancel.clone()));
    }

    let root_canon = root_path.canonicalize().unwrap_or(root_path);
    let exclude: Vec<String> = exclude_paths
        .iter()
        .map(|p| {
            canonicalize_lossy(&PathBuf::from(p))
                .to_string_lossy()
                .to_string()
        })
        .collect();
    let handle = app.clone();
    std::thread::spawn(move || {
        let total_matches = Arc::new(AtomicUsize::new(0));
        let files_with_matches = Arc::new(AtomicUsize::new(0));
        // Parallel scan via ignore's parallel walker: same filters as the
        // listing; each worker owns a grep searcher; results stream out as
        // files complete. Cancel flag is checked per file in every worker.
        let walker = ignore::WalkBuilder::new(&root_canon)
            .hidden(true)
            .git_ignore(true)
            .require_git(false)
            .git_global(true)
            .git_exclude(true)
            .filter_entry(|e| e.file_name() != "node_modules")
            .build_parallel();
        let emit_hit = Arc::new(|hit: &FileHit| {
            let _ = handle.emit(
                "search-result",
                FileMatches {
                    request_id,
                    path: hit.path.clone(),
                    matches: hit.matches.clone(),
                    total: hit.total,
                },
            );
        });
        walker.run(|| {
            let cancel = cancel.clone();
            let total_matches = total_matches.clone();
            let files_with_matches = files_with_matches.clone();
            let exclude = exclude.clone();
            let matcher = matcher.clone();
            let extensions = extensions.clone();
            let emit_hit = emit_hit.clone();
            Box::new(move |entry| {
                use ignore::WalkState;
                if cancel.load(Ordering::SeqCst) {
                    return WalkState::Quit;
                }
                if total_matches.load(Ordering::SeqCst) >= MAX_TOTAL_MATCHES {
                    return WalkState::Quit;
                }
                let entry = match entry {
                    Ok(e) => e,
                    Err(_) => return WalkState::Continue,
                };
                if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
                    return WalkState::Continue;
                }
                let path = entry.path();
                if !is_supported(path, &extensions) {
                    return WalkState::Continue;
                }
                let canon = canonicalize_lossy(path);
                if exclude.iter().any(|e| e == &canon) {
                    return WalkState::Continue;
                }
                let mut searcher = SearcherBuilder::new().build();
                if let Ok(hit) = search_file(&mut searcher, &matcher, path) {
                    if hit.total > 0 {
                        total_matches.fetch_add(hit.total, Ordering::SeqCst);
                        files_with_matches.fetch_add(1, Ordering::SeqCst);
                        emit_hit(&hit);
                    }
                }
                WalkState::Continue
            })
        });
        let matches = total_matches.load(Ordering::SeqCst);
        let cancelled = cancel.load(Ordering::SeqCst);
        let truncated = matches >= MAX_TOTAL_MATCHES;
        let _ = handle.emit(
            "search-done",
            serde_json::json!({
                "requestId": request_id,
                "files": files_with_matches.load(Ordering::SeqCst),
                "matches": matches,
                "truncated": truncated,
                "cancelled": cancelled,
            }),
        );
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clip_short_line_unchanged() {
        let out = clip_line("hello world", &[(0, 5)]);
        assert_eq!(out.text, "hello world");
        assert_eq!(out.ranges, vec![(0, 5)]);
        assert!(!out.clipped_start);
        assert!(!out.clipped_end);
        assert_eq!(out.snippet_offset, 0);
    }

    #[test]
    fn clip_long_line_rebases_ranges() {
        let line = "x".repeat(200) + "match" + &"y".repeat(400);
        let start = 200usize;
        let out = clip_line(&line, &[(start, start + 5)]);
        assert!(out.clipped_start);
        assert!(out.clipped_end);
        assert!(out.text.len() <= MAX_LINE + 5);
        assert!(out.text.contains("match"));
        let (a, b) = out.ranges[0];
        assert_eq!(&out.text[a..b], "match");
        assert_eq!(out.snippet_offset + a, 200);
        assert_eq!(out.snippet_offset + b, 205);
    }

    #[test]
    fn search_file_emits_utf16_ranges_and_clipping_metadata_for_cjk_and_long_lines() {
        let dir = tempdir();

        // 1. Front-clipped Chinese long line: 120 × "中" + " Orbit95 结尾"
        let long_path = dir.join("Long.md");
        let long_line = format!("{} Orbit95 结尾", "中".repeat(120));
        fs::write(&long_path, format!("说明\n{long_line}")).unwrap();
        let hit = search_one(&long_path, "Orbit95", false, false, false);
        assert_eq!(hit.total, 1);
        let m = &hit.matches[0];
        assert_eq!(m.line_number, 2);
        assert!(m.clipped_start);
        assert!(!m.clipped_end);
        assert_eq!(m.ranges.len(), 1);
        let (s, e) = m.ranges[0];
        let u16_snip: Vec<u16> = m.line.encode_utf16().collect();
        assert_eq!(String::from_utf16(&u16_snip[s..e]).unwrap(), "Orbit95");
        // Line 2 UTF-16 offset of Orbit95 is 120 ("中") + 1 (" ") = 121..128.
        assert_eq!(m.snippet_offset + s, 121);
        assert_eq!(m.snippet_offset + e, 128);

        // 2. Tail-clipped Chinese long line: "Orbit95 " + 120 × "中"
        let tail_path = dir.join("Tail.md");
        let tail_line = format!("Orbit95 {}", "中".repeat(120));
        fs::write(&tail_path, &tail_line).unwrap();
        let tail_hit = search_one(&tail_path, "Orbit95", false, false, false);
        let tm = &tail_hit.matches[0];
        assert!(!tm.clipped_start);
        assert!(tm.clipped_end);
        assert_eq!(tm.snippet_offset, 0);
        assert_eq!(tm.ranges, vec![(0, 7)]);

        // 3. Full CJK + ASCII mixed multi-hit line: "中文测试 Spark89 Spark89"
        let mixed_path = dir.join("Mixed.md");
        fs::write(&mixed_path, "说明\n中文测试 Spark89 Spark89").unwrap();
        let mixed_hit = search_one(&mixed_path, "Spark89", false, false, false);
        assert_eq!(mixed_hit.total, 2);
        let mm = &mixed_hit.matches[0];
        assert!(!mm.clipped_start);
        assert!(!mm.clipped_end);
        assert_eq!(mm.snippet_offset, 0);
        // UTF-16 offsets (NOT UTF-8 byte offsets [13,20) / [21,28))!
        assert_eq!(mm.ranges, vec![(5, 12), (13, 20)]);

        // 4. Chinese whole-word match emits UTF-16 [0, 2) (not UTF-8 [0, 6))
        let cn_path = dir.join("CN.md");
        fs::write(&cn_path, "说明\n中文").unwrap();
        let cn_hit = search_one(&cn_path, "中文", false, false, true);
        assert_eq!(cn_hit.total, 1);
        assert_eq!(cn_hit.matches[0].line_number, 2);
        assert_eq!(cn_hit.matches[0].ranges, vec![(0, 2)]);

        fs::remove_dir_all(&dir).ok();
    }

    use std::collections::HashSet;
    use std::fs;
    use std::sync::atomic::AtomicU64;

    static SEQ: AtomicU64 = AtomicU64::new(0);

    fn tempdir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "wbsearch-test-{}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            SEQ.fetch_add(1, Ordering::Relaxed),
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn escape_literal(query: &str) -> String {
        let mut out = String::new();
        for c in query.chars() {
            if "\\^$.|?*+()[]{}".contains(c) {
                out.push('\\');
            }
            out.push(c);
        }
        out
    }

    fn build_matcher(query: &str, case: bool, regex: bool, word: bool) -> grep_regex::RegexMatcher {
        let pattern = if regex {
            query.to_string()
        } else {
            escape_literal(query)
        };
        grep_regex::RegexMatcherBuilder::new()
            .case_insensitive(!case)
            .word(word)
            .build(&pattern)
            .unwrap()
    }

    #[test]
    fn collect_files_respects_gitignore_hidden_and_extensions() {
        let dir = tempdir();
        fs::write(dir.join(".gitignore"), "ignored.md\nbuild/\n").unwrap();
        fs::write(dir.join("keep.md"), "x").unwrap();
        fs::write(dir.join("ignored.md"), "x").unwrap();
        fs::write(dir.join("notes.txt"), "x").unwrap();
        fs::create_dir_all(dir.join(".hidden")).unwrap();
        fs::write(dir.join(".hidden").join("h.md"), "x").unwrap();
        fs::create_dir_all(dir.join("build")).unwrap();
        fs::write(dir.join("build").join("b.md"), "x").unwrap();
        fs::create_dir_all(dir.join("node_modules")).unwrap();
        fs::write(dir.join("node_modules").join("n.md"), "x").unwrap();
        let exts = vec!["md".to_string()];
        let files = collect_files(&dir, &exts);
        let names: Vec<String> = files
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().to_string())
            .collect();
        assert_eq!(names, vec!["keep.md".to_string()]);
        fs::remove_dir_all(&dir).ok();
    }

    fn search_one(path: &Path, query: &str, case: bool, regex: bool, word: bool) -> FileHit {
        let matcher = build_matcher(query, case, regex, word);
        let mut searcher = grep_searcher::Searcher::new();
        search_file(&mut searcher, &matcher, path).unwrap()
    }

    #[test]
    fn search_literal_regex_word_case() {
        let dir = tempdir();
        let f = dir.join("a.md");
        fs::write(&f, "Hello world\nhello again\nfoo123 bar\ncathedral cat\n").unwrap();
        let hit = search_one(&f, "hello", false, false, false);
        assert_eq!(hit.total, 2);
        assert_eq!(hit.matches.len(), 2);
        let hit = search_one(&f, "hello", true, false, false);
        assert_eq!(hit.total, 1);
        let hit = search_one(&f, "foo\\d+", false, true, false);
        assert_eq!(hit.total, 1);
        let hit = search_one(&f, "cat", false, false, true);
        assert_eq!(hit.total, 1); // cathedral excluded, standalone cat counted once
        let hit = search_one(&f, "cat", false, false, false);
        assert_eq!(hit.total, 2);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn snippet_budget_is_independent_of_match_length_and_hit_count() {
        let dir = tempdir();
        let f = dir.join("long.md");
        fs::write(&f, format!("payload={}", "x".repeat(1 << 20))).unwrap();
        let hit = search_one(&f, "^payload=.+", false, true, false);
        let first = &hit.matches[0];
        assert_eq!(first.line.len(), MAX_LINE);
        assert_eq!(first.ranges, vec![(0, MAX_LINE)]);
        assert!(first.clipped_end);
        fs::write(&f, "G42 ".repeat(320)).unwrap();
        let hit = search_one(&f, "G42", false, false, false);
        assert_eq!(hit.total, 320);
        assert_eq!(hit.matches[0].ranges.len(), 64);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn search_caps_sent_lines_but_counts_all() {
        let dir = tempdir();
        let f = dir.join("b.md");
        let text: String = (0..10).map(|i| format!("hit line {i}\n")).collect();
        fs::write(&f, text).unwrap();
        let hit = search_one(&f, "hit", false, false, false);
        assert_eq!(hit.matches.len(), MAX_MATCHES_PER_FILE);
        assert_eq!(hit.total, 10);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn invalid_regex_surfaces_as_error() {
        let result = grep_regex::RegexMatcherBuilder::new().build("([");
        assert!(result.is_err());
    }

    #[test]
    fn parallel_walk_cancel_stops_early() {
        // The cancel flag is checked per file in every worker; a pre-set
        // flag must stop the walk almost immediately even with many files.
        let dir = tempdir();
        for i in 0..200 {
            fs::write(dir.join(format!("f{i}.md")), "needle\n").unwrap();
        }
        let cancel = Arc::new(AtomicBool::new(true));
        let visited = Arc::new(AtomicUsize::new(0));
        let walker = ignore::WalkBuilder::new(&dir)
            .hidden(true)
            .git_ignore(true)
            .require_git(false)
            .filter_entry(|e| e.file_name() != "node_modules")
            .build_parallel();
        walker.run(|| {
            let cancel = cancel.clone();
            let visited = visited.clone();
            Box::new(move |entry| {
                use ignore::WalkState;
                if cancel.load(Ordering::SeqCst) {
                    return WalkState::Quit;
                }
                if entry
                    .map(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
                    .unwrap_or(false)
                {
                    visited.fetch_add(1, Ordering::SeqCst);
                }
                WalkState::Continue
            })
        });
        assert_eq!(visited.load(Ordering::SeqCst), 0);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn tempdir_generates_unique_paths_in_tight_loop() {
        let dirs: Vec<PathBuf> = (0..100).map(|_| tempdir()).collect();
        let unique: HashSet<&PathBuf> = dirs.iter().collect();
        assert_eq!(unique.len(), 100);
        for d in dirs {
            fs::remove_dir_all(d).ok();
        }
    }
}
