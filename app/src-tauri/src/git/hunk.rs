//! Hunk-level partial Git operations (`git_stage_hunk`, `git_unstage_hunk`,
//! `git_discard_hunk`) with strict boundary and context verification (ADR 0023 Phase 2, Issue #359).

use std::cell::RefCell;
use std::path::Path;

use git2::{Diff, DiffOptions, IndexEntry, IndexTime, Repository, Status};

use crate::{atomic_write_bytes, check_grant, Grants};

use super::{is_probably_binary, open_granted_repo, validate_rel_path, MAX_DIFF_BYTES};

struct RawHunkLine {
    origin: char,
    content: Vec<u8>,
}

struct RawHunk {
    old_start: u32,
    old_lines: u32,
    new_start: u32,
    new_lines: u32,
    lines: Vec<RawHunkLine>,
}

/// Splits bytes into raw line slices preserving each line's exact ending (`\n` / `\r\n` / none).
fn split_raw_lines(bytes: &[u8]) -> Vec<&[u8]> {
    if bytes.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut start = 0;
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'\n' {
            out.push(&bytes[start..=i]);
            start = i + 1;
        }
    }
    if start < bytes.len() {
        out.push(&bytes[start..]);
    }
    out
}

fn collect_raw_hunks(diff: &Diff<'_>) -> Result<Vec<RawHunk>, String> {
    let is_binary = RefCell::new(false);
    let hunks: RefCell<Vec<RawHunk>> = RefCell::new(Vec::new());

    diff.foreach(
        &mut |delta, _| {
            if delta.flags().is_binary() {
                *is_binary.borrow_mut() = true;
            }
            true
        },
        Some(&mut |_delta, _bin| {
            *is_binary.borrow_mut() = true;
            true
        }),
        Some(&mut |_delta, hunk| {
            hunks.borrow_mut().push(RawHunk {
                old_start: hunk.old_start(),
                old_lines: hunk.old_lines(),
                new_start: hunk.new_start(),
                new_lines: hunk.new_lines(),
                lines: Vec::new(),
            });
            true
        }),
        Some(&mut |_delta, _hunk, line| {
            let origin = line.origin();
            if origin == ' ' || origin == '+' || origin == '-' {
                if let Some(cur) = hunks.borrow_mut().last_mut() {
                    cur.lines.push(RawHunkLine {
                        origin,
                        content: line.content().to_vec(),
                    });
                }
            }
            true
        }),
    )
    .map_err(|e| format!("inspect diff hunks: {}", e.message()))?;

    if *is_binary.borrow() {
        return Err("hunk operations are not supported on binary files".to_string());
    }
    Ok(hunks.into_inner())
}

/// Applies `hunk` forward onto `old_bytes` (producing the partial new buffer).
fn apply_hunk_forward(old_bytes: &[u8], hunk: &RawHunk) -> Result<Vec<u8>, String> {
    let old_lines = split_raw_lines(old_bytes);
    let (start_idx, end_idx) = if hunk.old_lines == 0 {
        let pos = hunk.old_start as usize;
        (pos, pos)
    } else {
        if hunk.old_start == 0 {
            return Err("invalid hunk old_start boundary".to_string());
        }
        let start = (hunk.old_start - 1) as usize;
        let end = start
            .checked_add(hunk.old_lines as usize)
            .ok_or_else(|| "hunk range overflow".to_string())?;
        (start, end)
    };

    if end_idx > old_lines.len() || start_idx > end_idx {
        return Err("hunk boundaries exceed file length; file may have changed".to_string());
    }

    let expected_old: Vec<&[u8]> = hunk
        .lines
        .iter()
        .filter(|l| l.origin == ' ' || l.origin == '-')
        .map(|l| l.content.as_slice())
        .collect();
    if expected_old.len() != end_idx - start_idx {
        return Err("hunk old line count mismatch".to_string());
    }
    for (i, expected) in expected_old.iter().enumerate() {
        if old_lines[start_idx + i] != *expected {
            return Err("hunk context mismatch; file may have changed".to_string());
        }
    }

    let mut out = Vec::with_capacity(old_bytes.len() + 256);
    for line in &old_lines[..start_idx] {
        out.extend_from_slice(line);
    }
    for line in &hunk.lines {
        if line.origin == ' ' || line.origin == '+' {
            out.extend_from_slice(&line.content);
        }
    }
    for line in &old_lines[end_idx..] {
        out.extend_from_slice(line);
    }
    Ok(out)
}

/// Reverts `hunk` on `new_bytes` back to `old` (keeping all other hunks untouched).
fn revert_hunk_reverse(new_bytes: &[u8], hunk: &RawHunk) -> Result<Vec<u8>, String> {
    let new_lines = split_raw_lines(new_bytes);
    let (start_idx, end_idx) = if hunk.new_lines == 0 {
        let pos = hunk.new_start as usize;
        (pos, pos)
    } else {
        if hunk.new_start == 0 {
            return Err("invalid hunk new_start boundary".to_string());
        }
        let start = (hunk.new_start - 1) as usize;
        let end = start
            .checked_add(hunk.new_lines as usize)
            .ok_or_else(|| "hunk range overflow".to_string())?;
        (start, end)
    };

    if end_idx > new_lines.len() || start_idx > end_idx {
        return Err("hunk boundaries exceed file length; file may have changed".to_string());
    }

    let expected_new: Vec<&[u8]> = hunk
        .lines
        .iter()
        .filter(|l| l.origin == ' ' || l.origin == '+')
        .map(|l| l.content.as_slice())
        .collect();
    if expected_new.len() != end_idx - start_idx {
        return Err("hunk new line count mismatch".to_string());
    }
    for (i, expected) in expected_new.iter().enumerate() {
        if new_lines[start_idx + i] != *expected {
            return Err("hunk context mismatch; file may have changed".to_string());
        }
    }

    let mut out = Vec::with_capacity(new_bytes.len());
    for line in &new_lines[..start_idx] {
        out.extend_from_slice(line);
    }
    for line in &hunk.lines {
        if line.origin == ' ' || line.origin == '-' {
            out.extend_from_slice(&line.content);
        }
    }
    for line in &new_lines[end_idx..] {
        out.extend_from_slice(line);
    }
    Ok(out)
}

fn read_index_blob(repo: &Repository, rel: &str) -> Result<Option<(Vec<u8>, u32)>, String> {
    let index = repo
        .index()
        .map_err(|e| format!("open git index: {}", e.message()))?;
    let Some(entry) = index.get_path(Path::new(rel), 0) else {
        return Ok(None);
    };
    let blob = repo
        .find_blob(entry.id)
        .map_err(|e| format!("read index blob for {rel}: {}", e.message()))?;
    if (blob.size() as u64) > MAX_DIFF_BYTES {
        return Err("file exceeds maximum diff size limit".to_string());
    }
    let content = blob.content();
    if is_probably_binary(content) {
        return Err("hunk operations are not supported on binary files".to_string());
    }
    Ok(Some((content.to_vec(), entry.mode)))
}

fn read_head_blob(repo: &Repository, rel: &str) -> Result<Option<(Vec<u8>, u32)>, String> {
    let Some(head_tree) = repo.head().ok().and_then(|h| h.peel_to_tree().ok()) else {
        return Ok(None);
    };
    let Ok(entry) = head_tree.get_path(Path::new(rel)) else {
        return Ok(None);
    };
    let blob = repo
        .find_blob(entry.id())
        .map_err(|e| format!("read HEAD blob for {rel}: {}", e.message()))?;
    if (blob.size() as u64) > MAX_DIFF_BYTES {
        return Err("file exceeds maximum diff size limit".to_string());
    }
    let content = blob.content();
    if is_probably_binary(content) {
        return Err("hunk operations are not supported on binary files".to_string());
    }
    Ok(Some((content.to_vec(), entry.filemode() as u32)))
}

fn write_blob_to_index(
    repo: &Repository,
    rel: &str,
    bytes: &[u8],
    mode: u32,
) -> Result<(), String> {
    let blob_oid = repo
        .blob(bytes)
        .map_err(|e| format!("write blob for {rel}: {}", e.message()))?;
    let mut index = repo
        .index()
        .map_err(|e| format!("open git index: {}", e.message()))?;
    let entry = IndexEntry {
        ctime: IndexTime::new(0, 0),
        mtime: IndexTime::new(0, 0),
        dev: 0,
        ino: 0,
        mode,
        uid: 0,
        gid: 0,
        file_size: bytes.len() as u32,
        id: blob_oid,
        flags: 0,
        flags_extended: 0,
        path: rel.as_bytes().to_vec(),
    };
    index
        .add(&entry)
        .map_err(|e| format!("update index entry for {rel}: {}", e.message()))?;
    index
        .write()
        .map_err(|e| format!("write git index: {}", e.message()))?;
    Ok(())
}

pub(crate) fn git_stage_hunk_impl(
    grants: &Grants,
    workspace_root: &str,
    rel_path: &str,
    hunk_index: usize,
) -> Result<(), String> {
    let (root, repo) = open_granted_repo(grants, workspace_root)?;
    let rel = validate_rel_path(rel_path)?;

    let file_status = repo.status_file(Path::new(&rel)).unwrap_or(Status::empty());
    if file_status.contains(Status::CONFLICTED) {
        return Err("cannot stage hunk while file has unresolved merge conflicts".to_string());
    }

    // Untracked file has a single synthetic hunk (index 0): stage the whole file.
    if file_status.contains(Status::WT_NEW) {
        if hunk_index != 0 {
            return Err(format!("hunk index {hunk_index} out of range (total: 1)"));
        }
        let full = root.join(&rel);
        let checked = check_grant(grants, &full.to_string_lossy())?;
        let bytes = std::fs::read(&checked).map_err(|e| format!("read {rel}: {e}"))?;
        if (bytes.len() as u64) > MAX_DIFF_BYTES {
            return Err("file exceeds maximum diff size limit".to_string());
        }
        if is_probably_binary(&bytes) {
            return Err("hunk operations are not supported on binary files".to_string());
        }
        let mut index = repo
            .index()
            .map_err(|e| format!("open git index: {}", e.message()))?;
        index
            .add_path(Path::new(&rel))
            .map_err(|e| format!("stage {rel}: {}", e.message()))?;
        index
            .write()
            .map_err(|e| format!("write git index: {}", e.message()))?;
        return Ok(());
    }

    let full = root.join(&rel);
    if std::fs::symlink_metadata(&full).is_ok() {
        let checked = check_grant(grants, &full.to_string_lossy())?;
        if let Ok(meta) = std::fs::metadata(&checked) {
            if meta.len() > MAX_DIFF_BYTES {
                return Err("file exceeds maximum diff size limit".to_string());
            }
        }
    }

    let mut diff_opts = DiffOptions::new();
    diff_opts
        .pathspec(&rel)
        .map_err(|e| format!("configure diff pathspec: {}", e.message()))?
        .disable_pathspec_match(true)
        .context_lines(3);
    let diff = repo
        .diff_index_to_workdir(None, Some(&mut diff_opts))
        .map_err(|e| format!("compute working diff for {rel}: {}", e.message()))?;
    let hunks = collect_raw_hunks(&diff)?;
    let hunk = hunks.get(hunk_index).ok_or_else(|| {
        format!(
            "hunk index {hunk_index} out of range (total: {})",
            hunks.len()
        )
    })?;

    // Deleted in working tree: staging the sole deletion hunk removes the path from index.
    if file_status.contains(Status::WT_DELETED) && hunks.len() == 1 {
        let mut index = repo
            .index()
            .map_err(|e| format!("open git index: {}", e.message()))?;
        index
            .remove_path(Path::new(&rel))
            .map_err(|e| format!("stage deletion for {rel}: {}", e.message()))?;
        index
            .write()
            .map_err(|e| format!("write git index: {}", e.message()))?;
        return Ok(());
    }

    let (old_bytes, mode) = read_index_blob(&repo, &rel)?.unwrap_or((Vec::new(), 0o100644));
    let next_index_bytes = apply_hunk_forward(&old_bytes, hunk)?;
    write_blob_to_index(&repo, &rel, &next_index_bytes, mode)
}

pub(crate) fn git_unstage_hunk_impl(
    grants: &Grants,
    workspace_root: &str,
    rel_path: &str,
    hunk_index: usize,
) -> Result<(), String> {
    let (_root, repo) = open_granted_repo(grants, workspace_root)?;
    let rel = validate_rel_path(rel_path)?;

    let file_status = repo.status_file(Path::new(&rel)).unwrap_or(Status::empty());
    if file_status.contains(Status::CONFLICTED) {
        return Err("cannot unstage hunk while file has unresolved merge conflicts".to_string());
    }

    let head_tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
    let mut diff_opts = DiffOptions::new();
    diff_opts
        .pathspec(&rel)
        .map_err(|e| format!("configure diff pathspec: {}", e.message()))?
        .disable_pathspec_match(true)
        .context_lines(3);
    let diff = repo
        .diff_tree_to_index(head_tree.as_ref(), None, Some(&mut diff_opts))
        .map_err(|e| format!("compute staged diff for {rel}: {}", e.message()))?;
    let hunks = collect_raw_hunks(&diff)?;
    let hunk = hunks.get(hunk_index).ok_or_else(|| {
        format!(
            "hunk index {hunk_index} out of range (total: {})",
            hunks.len()
        )
    })?;

    let head_entry = read_head_blob(&repo, &rel)?;
    let index_entry = read_index_blob(&repo, &rel)?;

    // File newly added to index (absent from HEAD): unstaging its sole hunk removes it from index.
    if head_entry.is_none() && hunks.len() == 1 {
        let mut index = repo
            .index()
            .map_err(|e| format!("open git index: {}", e.message()))?;
        index
            .remove_path(Path::new(&rel))
            .map_err(|e| format!("unstage new file {rel}: {}", e.message()))?;
        index
            .write()
            .map_err(|e| format!("write git index: {}", e.message()))?;
        return Ok(());
    }

    // File deleted in index (present in HEAD, absent in index): unstaging sole hunk restores HEAD entry.
    if index_entry.is_none() {
        if let Some((head_bytes, mode)) = head_entry {
            return write_blob_to_index(&repo, &rel, &head_bytes, mode);
        }
        return Err(format!("nothing staged to unstage for {rel}"));
    }

    let (index_bytes, mode) = index_entry.unwrap();
    let next_index_bytes = revert_hunk_reverse(&index_bytes, hunk)?;
    write_blob_to_index(&repo, &rel, &next_index_bytes, mode)
}

pub(crate) fn git_discard_hunk_impl(
    grants: &Grants,
    workspace_root: &str,
    rel_path: &str,
    hunk_index: usize,
) -> Result<(), String> {
    let (root, repo) = open_granted_repo(grants, workspace_root)?;
    let rel = validate_rel_path(rel_path)?;

    let file_status = repo.status_file(Path::new(&rel)).unwrap_or(Status::empty());
    if file_status.contains(Status::CONFLICTED) {
        return Err("cannot discard hunk while file has unresolved merge conflicts".to_string());
    }

    let full = root.join(&rel);

    // Untracked file has a single synthetic hunk (index 0): remove the untracked file safely.
    if file_status.contains(Status::WT_NEW) {
        if hunk_index != 0 {
            return Err(format!("hunk index {hunk_index} out of range (total: 1)"));
        }
        let checked = check_grant(grants, &full.to_string_lossy())?;
        if checked.is_file() {
            std::fs::remove_file(&checked)
                .map_err(|e| format!("discard untracked file {rel}: {e}"))?;
        }
        return Ok(());
    }

    let mut diff_opts = DiffOptions::new();
    diff_opts
        .pathspec(&rel)
        .map_err(|e| format!("configure diff pathspec: {}", e.message()))?
        .disable_pathspec_match(true)
        .context_lines(3);
    let diff = repo
        .diff_index_to_workdir(None, Some(&mut diff_opts))
        .map_err(|e| format!("compute working diff for {rel}: {}", e.message()))?;
    let hunks = collect_raw_hunks(&diff)?;
    let hunk = hunks.get(hunk_index).ok_or_else(|| {
        format!(
            "hunk index {hunk_index} out of range (total: {})",
            hunks.len()
        )
    })?;

    // Deleted in working tree: reverting sole hunk restores index blob to disk.
    if file_status.contains(Status::WT_DELETED) {
        let Some((index_bytes, _)) = read_index_blob(&repo, &rel)? else {
            return Err(format!("index entry not found for {rel}"));
        };
        let checked = check_grant(grants, &full.to_string_lossy())?;
        if let Some(parent) = checked.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        atomic_write_bytes(&checked, &index_bytes, None)?;
        return Ok(());
    }

    let checked = check_grant(grants, &full.to_string_lossy())?;
    let workdir_bytes = std::fs::read(&checked).map_err(|e| format!("read {rel}: {e}"))?;
    if (workdir_bytes.len() as u64) > MAX_DIFF_BYTES {
        return Err("file exceeds maximum diff size limit".to_string());
    }
    if is_probably_binary(&workdir_bytes) {
        return Err("hunk operations are not supported on binary files".to_string());
    }

    let next_workdir_bytes = revert_hunk_reverse(&workdir_bytes, hunk)?;
    atomic_write_bytes(&checked, &next_workdir_bytes, None)
}
