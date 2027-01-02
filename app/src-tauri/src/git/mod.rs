//! Embedded Git integration backed by `git2` / vendored `libgit2` (ADR 0023, Issues #318, #359).
//!
//! Module layout:
//! - `mod.rs`: shared types, security/path/diff helpers, Tauri command wrappers, and unit tests.
//! - `status.rs`: repository status (with conflict detection), staging, committing, branching,
//!   remote sync, working/staged diff, `.gitignore` append, and soft commit undo.
//! - `history.rs`: paginated `git_log` and historical `git_commit_diff`.
//! - `stash.rs`: `git_stash_{list,save,apply,pop,drop}`.
//! - `hunk.rs`: partial hunk-level `git_{stage,unstage,discard}_hunk`.
//!
//! Security boundary:
//! - Every Tauri command enforces `check_grant(&grants, ...)` BEFORE touching disk.
//! - Uses `Repository::open(&granted_root)` exclusively — NEVER `Repository::discover` —
//!   so an untrusted workspace can never walk upward into a parent directory's `.git`.
//! - All repo-relative paths are validated against absolute prefixes, `..`, NUL, and `.git`.
//! - Remote authentication callbacks cap retries at 3 attempts and never log secrets.
//! - All blocking Git I/O runs inside `tauri::async_runtime::spawn_blocking`.

pub(crate) mod history;
pub(crate) mod hunk;
pub(crate) mod stash;
pub(crate) mod status;

use std::cell::Cell;
use std::path::{Component, Path, PathBuf};

use git2::{Cred, CredentialType, Diff, ErrorCode, RemoteCallbacks, Repository};
use serde::Serialize;

use crate::{canonicalize_lossy, check_grant, Grants};

pub(super) const MAX_AUTH_ATTEMPTS: u8 = 3;
pub(super) const MAX_DIFF_BYTES: u64 = 1_048_576; // 1 MiB
pub(super) const MAX_DIFF_LINES: usize = 6_000;
pub(super) const RECENT_COMMITS_LIMIT: usize = 5;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitFileStatus {
    pub path: String,
    pub code: String,
    pub old_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitSummary {
    pub sha: String,
    pub short_sha: String,
    pub message: String,
    pub author: String,
    pub timestamp: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusResult {
    pub is_repo: bool,
    pub branch: Option<String>,
    pub detached: bool,
    pub head_short: Option<String>,
    pub upstream: Option<String>,
    pub ahead: usize,
    pub behind: usize,
    pub staged: Vec<GitFileStatus>,
    pub unstaged: Vec<GitFileStatus>,
    pub untracked: Vec<GitFileStatus>,
    pub conflicted: Vec<GitFileStatus>,
    pub recent_commits: Vec<GitCommitSummary>,
}

impl GitStatusResult {
    pub(super) fn not_a_repo() -> Self {
        Self {
            is_repo: false,
            branch: None,
            detached: false,
            head_short: None,
            upstream: None,
            ahead: 0,
            behind: 0,
            staged: Vec::new(),
            unstaged: Vec::new(),
            untracked: Vec::new(),
            conflicted: Vec::new(),
            recent_commits: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchInfo {
    pub name: String,
    pub is_current: bool,
    pub upstream: Option<String>,
    pub short_sha: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffLine {
    pub kind: String,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffHunk {
    pub header: String,
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub lines: Vec<GitDiffLine>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileDiffResult {
    pub path: String,
    pub staged: bool,
    pub status: String,
    pub is_binary: bool,
    pub is_too_large: bool,
    pub added: usize,
    pub deleted: usize,
    pub head_short: Option<String>,
    pub old_label: String,
    pub new_label: String,
    pub hunks: Vec<GitDiffHunk>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitSyncResult {
    pub summary: String,
    pub updated: bool,
    pub head_short: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitIgnoreAppendResult {
    pub added: bool,
    pub pattern: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitUndoCommitResult {
    pub undone_sha: String,
    pub undone_short_sha: String,
    pub undone_message: String,
    pub head_short: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitLogEntry {
    pub sha: String,
    pub short_sha: String,
    pub title: String,
    pub body: String,
    pub author: String,
    pub timestamp: i64,
    pub files_changed: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitLogResult {
    pub commits: Vec<GitLogEntry>,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitFileEntry {
    pub path: String,
    pub code: String,
    pub old_path: Option<String>,
    pub added: usize,
    pub deleted: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitDiffResult {
    pub sha: String,
    pub short_sha: String,
    pub title: String,
    pub body: String,
    pub author: String,
    pub timestamp: i64,
    pub files: Vec<GitCommitFileEntry>,
    pub selected_file: Option<GitFileDiffResult>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitStashEntry {
    pub index: usize,
    pub sha: String,
    pub short_sha: String,
    pub message: String,
}

// ---------- Shared security, path & diff helpers ----------

pub(super) fn open_granted_repo(
    grants: &Grants,
    workspace_root: &str,
) -> Result<(PathBuf, Repository), String> {
    let granted = check_grant(grants, workspace_root)?;
    let repo = Repository::open(&granted).map_err(|e| format!("open git repo: {}", e.message()))?;
    let workdir = repo
        .workdir()
        .ok_or_else(|| "bare repositories are not supported".to_string())?;
    let canon_granted = canonicalize_lossy(&granted);
    let canon_workdir = canonicalize_lossy(workdir);
    if canon_granted != canon_workdir {
        return Err("git workdir does not match granted workspace root".to_string());
    }
    Ok((canon_granted, repo))
}

pub(super) fn validate_rel_path(raw: &str) -> Result<String, String> {
    let normalized = raw.replace('\\', "/");
    let trimmed = normalized.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err("invalid relative path".to_string());
    }
    if trimmed.starts_with('/') {
        return Err("path must be relative to workspace root".to_string());
    }
    let mut parts: Vec<&str> = Vec::new();
    for comp in Path::new(trimmed).components() {
        match comp {
            Component::Normal(seg) => {
                let s = seg
                    .to_str()
                    .ok_or_else(|| "path contains invalid UTF-8".to_string())?;
                if parts.is_empty() && s.eq_ignore_ascii_case(".git") {
                    return Err("access to .git internals is forbidden".to_string());
                }
                parts.push(s);
            }
            _ => return Err("path traversal is not allowed".to_string()),
        }
    }
    if parts.is_empty() {
        return Err("invalid relative path".to_string());
    }
    Ok(parts.join("/"))
}

pub(super) fn short_oid(oid: git2::Oid) -> String {
    let s = oid.to_string();
    s.chars().take(7).collect()
}

pub(super) fn current_head_meta(repo: &Repository) -> (Option<String>, bool, Option<String>) {
    match repo.head() {
        Ok(head) => {
            let short = head.target().map(short_oid);
            if head.is_branch() {
                (head.shorthand().ok().map(str::to_string), false, short)
            } else {
                (None, true, short)
            }
        }
        Err(e) if e.code() == ErrorCode::UnbornBranch || e.code() == ErrorCode::NotFound => {
            let unborn = repo
                .find_reference("HEAD")
                .ok()
                .and_then(|r| r.symbolic_target().ok().flatten().map(str::to_string))
                .map(|target| {
                    target
                        .strip_prefix("refs/heads/")
                        .unwrap_or(&target)
                        .to_string()
                });
            (unborn, false, None)
        }
        Err(_) => (None, false, None),
    }
}

pub(super) fn build_remote_callbacks<'a>(repo: &'a Repository) -> RemoteCallbacks<'a> {
    let mut callbacks = RemoteCallbacks::new();
    let attempts = Cell::new(0u8);
    callbacks.credentials(move |url, username_from_url, allowed| {
        let count = attempts.get().saturating_add(1);
        attempts.set(count);
        if count > MAX_AUTH_ATTEMPTS {
            return Err(git2::Error::from_str(
                "authentication failed after maximum retry attempts",
            ));
        }

        let user = username_from_url.unwrap_or("git");

        if allowed.contains(CredentialType::SSH_KEY) {
            if count == 1 {
                if let Ok(cred) = Cred::ssh_key_from_agent(user) {
                    return Ok(cred);
                }
            }
            if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))
            {
                let ssh_dir = PathBuf::from(home).join(".ssh");
                for key_name in ["id_ed25519", "id_rsa"] {
                    let key_path = ssh_dir.join(key_name);
                    if key_path.is_file() {
                        if let Ok(cred) = Cred::ssh_key(user, None, &key_path, None) {
                            return Ok(cred);
                        }
                    }
                }
            }
        }

        if allowed.contains(CredentialType::USER_PASS_PLAINTEXT) {
            if let Ok(cfg) = repo.config() {
                if let Ok(cred) = Cred::credential_helper(&cfg, url, username_from_url) {
                    return Ok(cred);
                }
            }
        }

        if allowed.contains(CredentialType::DEFAULT) {
            return Cred::default();
        }

        Err(git2::Error::from_str(
            "remote authentication credentials unavailable",
        ))
    });
    callbacks
}

pub(super) fn is_probably_binary(bytes: &[u8]) -> bool {
    let check_len = bytes.len().min(8192);
    bytes[..check_len].contains(&0)
}

pub(super) struct CollectedDiffHunks {
    pub is_binary: bool,
    pub is_too_large: bool,
    pub status_code: String,
    pub added: usize,
    pub deleted: usize,
    pub hunks: Vec<GitDiffHunk>,
}

pub(super) fn collect_diff_hunks(diff: &Diff<'_>) -> CollectedDiffHunks {
    struct DiffAcc {
        is_binary: bool,
        is_too_large: bool,
        status_code: String,
        added: usize,
        deleted: usize,
        total_lines: usize,
        hunks: Vec<GitDiffHunk>,
    }

    let acc = std::cell::RefCell::new(DiffAcc {
        is_binary: false,
        is_too_large: false,
        status_code: "M".to_string(),
        added: 0,
        deleted: 0,
        total_lines: 0,
        hunks: Vec::new(),
    });

    let _ = diff.foreach(
        &mut |delta, _| {
            let mut st = acc.borrow_mut();
            if delta.flags().is_binary() {
                st.is_binary = true;
            }
            st.status_code = match delta.status() {
                git2::Delta::Added => "A",
                git2::Delta::Deleted => "D",
                git2::Delta::Renamed => "R",
                git2::Delta::Untracked => "U",
                git2::Delta::Conflicted => "C",
                _ => "M",
            }
            .to_string();
            true
        },
        Some(&mut |_delta, _bin| {
            acc.borrow_mut().is_binary = true;
            true
        }),
        Some(&mut |_delta, hunk| {
            let mut st = acc.borrow_mut();
            if st.total_lines >= MAX_DIFF_LINES {
                st.is_too_large = true;
                return false;
            }
            let header = String::from_utf8_lossy(hunk.header())
                .trim_end_matches(['\r', '\n'])
                .to_string();
            st.hunks.push(GitDiffHunk {
                header,
                old_start: hunk.old_start(),
                old_lines: hunk.old_lines(),
                new_start: hunk.new_start(),
                new_lines: hunk.new_lines(),
                lines: Vec::new(),
            });
            true
        }),
        Some(&mut |_delta, _hunk, line| {
            let mut st = acc.borrow_mut();
            if st.total_lines >= MAX_DIFF_LINES {
                st.is_too_large = true;
                return false;
            }
            let kind = match line.origin() {
                '+' => {
                    st.added += 1;
                    "add"
                }
                '-' => {
                    st.deleted += 1;
                    "del"
                }
                ' ' => "context",
                _ => return true,
            };
            st.total_lines += 1;
            let content = String::from_utf8_lossy(line.content())
                .trim_end_matches(['\r', '\n'])
                .to_string();
            if let Some(cur_hunk) = st.hunks.last_mut() {
                cur_hunk.lines.push(GitDiffLine {
                    kind: kind.to_string(),
                    old_line: line.old_lineno(),
                    new_line: line.new_lineno(),
                    content,
                });
            }
            true
        }),
    );

    let mut out = acc.into_inner();
    if out.is_binary || out.is_too_large {
        out.hunks.clear();
    }

    CollectedDiffHunks {
        is_binary: out.is_binary,
        is_too_large: out.is_too_large,
        status_code: out.status_code,
        added: out.added,
        deleted: out.deleted,
        hunks: out.hunks,
    }
}

// ---------- Tauri commands (all async + spawn_blocking) ----------

#[tauri::command]
pub async fn git_status(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
) -> Result<GitStatusResult, String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || status::git_status_impl(&g, &workspace_root))
        .await
        .map_err(|e| format!("git status task: {e}"))?
}

#[tauri::command]
pub async fn git_init(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
) -> Result<GitStatusResult, String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || status::git_init_impl(&g, &workspace_root))
        .await
        .map_err(|e| format!("git init task: {e}"))?
}

#[tauri::command]
pub async fn git_stage(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
    paths: Vec<String>,
) -> Result<(), String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || {
        status::git_stage_impl(&g, &workspace_root, &paths)
    })
    .await
    .map_err(|e| format!("git stage task: {e}"))?
}

#[tauri::command]
pub async fn git_unstage(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
    paths: Vec<String>,
) -> Result<(), String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || {
        status::git_unstage_impl(&g, &workspace_root, &paths)
    })
    .await
    .map_err(|e| format!("git unstage task: {e}"))?
}

#[tauri::command]
pub async fn git_discard(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
    paths: Vec<String>,
) -> Result<(), String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || {
        status::git_discard_impl(&g, &workspace_root, &paths)
    })
    .await
    .map_err(|e| format!("git discard task: {e}"))?
}

#[tauri::command]
pub async fn git_commit(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
    message: String,
    amend: bool,
) -> Result<GitCommitSummary, String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || {
        status::git_commit_impl(&g, &workspace_root, &message, amend)
    })
    .await
    .map_err(|e| format!("git commit task: {e}"))?
}

#[tauri::command]
pub async fn git_branches(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
) -> Result<Vec<GitBranchInfo>, String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || status::git_branches_impl(&g, &workspace_root))
        .await
        .map_err(|e| format!("git branches task: {e}"))?
}

#[tauri::command]
pub async fn git_checkout_branch(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
    name: String,
) -> Result<(), String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || {
        status::git_checkout_branch_impl(&g, &workspace_root, &name)
    })
    .await
    .map_err(|e| format!("git checkout task: {e}"))?
}

#[tauri::command]
pub async fn git_create_branch(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
    name: String,
    checkout: bool,
) -> Result<GitBranchInfo, String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || {
        status::git_create_branch_impl(&g, &workspace_root, &name, checkout)
    })
    .await
    .map_err(|e| format!("git create branch task: {e}"))?
}

#[tauri::command]
pub async fn git_fetch(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
) -> Result<GitSyncResult, String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || status::git_fetch_impl(&g, &workspace_root))
        .await
        .map_err(|e| format!("git fetch task: {e}"))?
}

#[tauri::command]
pub async fn git_pull(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
) -> Result<GitSyncResult, String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || status::git_pull_impl(&g, &workspace_root))
        .await
        .map_err(|e| format!("git pull task: {e}"))?
}

#[tauri::command]
pub async fn git_push(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
) -> Result<GitSyncResult, String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || status::git_push_impl(&g, &workspace_root))
        .await
        .map_err(|e| format!("git push task: {e}"))?
}

#[tauri::command]
pub async fn git_file_diff(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
    rel_path: String,
    staged: bool,
) -> Result<GitFileDiffResult, String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || {
        status::git_file_diff_impl(&g, &workspace_root, &rel_path, staged)
    })
    .await
    .map_err(|e| format!("git file diff task: {e}"))?
}

#[tauri::command]
pub async fn git_ignore_append(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
    pattern: String,
) -> Result<GitIgnoreAppendResult, String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || {
        status::git_ignore_append_impl(&g, &workspace_root, &pattern)
    })
    .await
    .map_err(|e| format!("git ignore append task: {e}"))?
}

#[tauri::command]
pub async fn git_undo_last_commit(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
) -> Result<GitUndoCommitResult, String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || {
        status::git_undo_last_commit_impl(&g, &workspace_root)
    })
    .await
    .map_err(|e| format!("git undo last commit task: {e}"))?
}

#[tauri::command]
pub async fn git_log(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
    skip: usize,
    limit: usize,
) -> Result<GitLogResult, String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || {
        history::git_log_impl(&g, &workspace_root, skip, limit)
    })
    .await
    .map_err(|e| format!("git log task: {e}"))?
}

#[tauri::command]
pub async fn git_commit_diff(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
    sha: String,
    rel_path: Option<String>,
) -> Result<GitCommitDiffResult, String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || {
        history::git_commit_diff_impl(&g, &workspace_root, &sha, rel_path.as_deref())
    })
    .await
    .map_err(|e| format!("git commit diff task: {e}"))?
}

#[tauri::command]
pub async fn git_stash_list(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
) -> Result<Vec<GitStashEntry>, String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || stash::git_stash_list_impl(&g, &workspace_root))
        .await
        .map_err(|e| format!("git stash list task: {e}"))?
}

#[tauri::command]
pub async fn git_stash_save(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
    message: Option<String>,
    include_untracked: Option<bool>,
) -> Result<GitStashEntry, String> {
    let g = grants.snapshot_clone();
    let inc_untracked = include_untracked.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        stash::git_stash_save_impl(&g, &workspace_root, message.as_deref(), inc_untracked)
    })
    .await
    .map_err(|e| format!("git stash save task: {e}"))?
}

#[tauri::command]
pub async fn git_stash_apply(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
    index: usize,
) -> Result<(), String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || {
        stash::git_stash_apply_impl(&g, &workspace_root, index)
    })
    .await
    .map_err(|e| format!("git stash apply task: {e}"))?
}

#[tauri::command]
pub async fn git_stash_pop(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
    index: usize,
) -> Result<(), String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || {
        stash::git_stash_pop_impl(&g, &workspace_root, index)
    })
    .await
    .map_err(|e| format!("git stash pop task: {e}"))?
}

#[tauri::command]
pub async fn git_stash_drop(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
    index: usize,
) -> Result<(), String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || {
        stash::git_stash_drop_impl(&g, &workspace_root, index)
    })
    .await
    .map_err(|e| format!("git stash drop task: {e}"))?
}

#[tauri::command]
pub async fn git_stage_hunk(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
    rel_path: String,
    hunk_index: usize,
) -> Result<(), String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || {
        hunk::git_stage_hunk_impl(&g, &workspace_root, &rel_path, hunk_index)
    })
    .await
    .map_err(|e| format!("git stage hunk task: {e}"))?
}

#[tauri::command]
pub async fn git_unstage_hunk(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
    rel_path: String,
    hunk_index: usize,
) -> Result<(), String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || {
        hunk::git_unstage_hunk_impl(&g, &workspace_root, &rel_path, hunk_index)
    })
    .await
    .map_err(|e| format!("git unstage hunk task: {e}"))?
}

#[tauri::command]
pub async fn git_discard_hunk(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
    rel_path: String,
    hunk_index: usize,
) -> Result<(), String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || {
        hunk::git_discard_hunk_impl(&g, &workspace_root, &rel_path, hunk_index)
    })
    .await
    .map_err(|e| format!("git discard hunk task: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::history::*;
    use super::hunk::*;
    use super::stash::*;
    use super::status::*;
    use super::*;
    use git2::RepositoryInitOptions;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    fn temp_dir(prefix: &str) -> PathBuf {
        let id = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "pica-git-test-{prefix}-{}-{id}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn configure_repo_user(repo_dir: &Path) {
        let repo = Repository::open(repo_dir).unwrap();
        let mut cfg = repo.config().unwrap();
        cfg.set_str("user.name", "Pica Tester").unwrap();
        cfg.set_str("user.email", "tester@pica.local").unwrap();
    }

    #[test]
    fn lifecycle_init_stage_unstage_commit_amend_discard_and_diff() {
        let dir = temp_dir("lifecycle");
        let grants = Grants::new();
        grants.grant(&dir);
        let root = dir.to_string_lossy().to_string();

        // Non-repo initially
        let st0 = git_status_impl(&grants, &root).unwrap();
        assert!(!st0.is_repo);

        // Init repo
        let st1 = git_init_impl(&grants, &root).unwrap();
        assert!(st1.is_repo);
        assert_eq!(st1.branch.as_deref(), Some("main"));
        configure_repo_user(&dir);

        // Create untracked file & inspect synthetic diff
        std::fs::write(dir.join("notes.md"), "# Title\nHello\n").unwrap();
        let st2 = git_status_impl(&grants, &root).unwrap();
        assert_eq!(st2.untracked.len(), 1);
        assert_eq!(st2.untracked[0].code, "U");

        let udiff = git_file_diff_impl(&grants, &root, "notes.md", false).unwrap();
        assert_eq!(udiff.status, "U");
        assert_eq!(udiff.added, 2);
        assert_eq!(udiff.deleted, 0);
        assert!(!udiff.is_binary);

        // Stage -> Unstage (unborn HEAD) -> Re-stage -> Commit
        git_stage_impl(&grants, &root, &["notes.md".to_string()]).unwrap();
        let st3 = git_status_impl(&grants, &root).unwrap();
        assert_eq!(st3.staged.len(), 1);
        assert_eq!(st3.staged[0].code, "A");

        git_unstage_impl(&grants, &root, &["notes.md".to_string()]).unwrap();
        let st3b = git_status_impl(&grants, &root).unwrap();
        assert!(st3b.staged.is_empty());
        assert_eq!(st3b.untracked.len(), 1);

        git_stage_impl(&grants, &root, &["notes.md".to_string()]).unwrap();
        let c1 = git_commit_impl(&grants, &root, "Initial commit", false).unwrap();
        assert_eq!(c1.message, "Initial commit");
        assert_eq!(c1.short_sha.len(), 7);

        // Modify tracked file -> check unstaged diff -> discard restores content
        std::fs::write(dir.join("notes.md"), "# Title\nChanged line\nExtra\n").unwrap();
        let mdiff = git_file_diff_impl(&grants, &root, "notes.md", false).unwrap();
        assert_eq!(mdiff.status, "M");
        assert_eq!(mdiff.added, 2);
        assert_eq!(mdiff.deleted, 1);

        git_discard_impl(&grants, &root, &["notes.md".to_string()]).unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.join("notes.md")).unwrap(),
            "# Title\nHello\n"
        );

        // Stage modification & amend HEAD
        std::fs::write(dir.join("notes.md"), "# Title\nAmended\n").unwrap();
        git_stage_impl(&grants, &root, &["notes.md".to_string()]).unwrap();
        let sdiff = git_file_diff_impl(&grants, &root, "notes.md", true).unwrap();
        assert!(sdiff.staged);
        assert_eq!(sdiff.added, 1);
        assert_eq!(sdiff.deleted, 1);

        let c_amend = git_commit_impl(&grants, &root, "Initial commit (amended)", true).unwrap();
        assert_eq!(c_amend.message, "Initial commit (amended)");
        let st_final = git_status_impl(&grants, &root).unwrap();
        assert_eq!(st_final.recent_commits.len(), 1);
        assert_eq!(
            st_final.recent_commits[0].message,
            "Initial commit (amended)"
        );

        // Untracked discard removes file safely
        std::fs::write(dir.join("temp.txt"), "discard me").unwrap();
        git_discard_impl(&grants, &root, &["temp.txt".to_string()]).unwrap();
        assert!(!dir.join("temp.txt").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn branches_create_switch_and_local_bare_remote_sync() {
        let bare = temp_dir("bare");
        let work_a = temp_dir("work-a");
        let work_b = temp_dir("work-b");

        let mut bare_opts = RepositoryInitOptions::new();
        bare_opts.bare(true).initial_head("main").unwrap();
        Repository::init_opts(&bare, &bare_opts).unwrap();

        let grants = Grants::new();
        grants.grant(&work_a);
        grants.grant(&work_b);
        let root_a = work_a.to_string_lossy().to_string();
        let root_b = work_b.to_string_lossy().to_string();

        // Init work_a, link bare origin, commit & push
        git_init_impl(&grants, &root_a).unwrap();
        configure_repo_user(&work_a);
        {
            let repo_a = Repository::open(&work_a).unwrap();
            repo_a.remote("origin", &bare.to_string_lossy()).unwrap();
        }
        std::fs::write(work_a.join("doc.md"), "v1\n").unwrap();
        git_stage_impl(&grants, &root_a, &["doc.md".to_string()]).unwrap();
        git_commit_impl(&grants, &root_a, "v1", false).unwrap();

        let pushed = git_push_impl(&grants, &root_a).unwrap();
        assert!(pushed.updated);

        // Create & switch branch
        let br = git_create_branch_impl(&grants, &root_a, "docs/draft", true).unwrap();
        assert!(br.is_current);
        let branches = git_branches_impl(&grants, &root_a).unwrap();
        assert_eq!(branches.len(), 2);
        assert_eq!(branches[0].name, "docs/draft");
        git_checkout_branch_impl(&grants, &root_a, "main").unwrap();

        // Clone into work_b, push v2 from work_a, then fetch + pull in work_b
        Repository::clone(&bare.to_string_lossy(), &work_b).unwrap();
        configure_repo_user(&work_b);

        std::fs::write(work_a.join("doc.md"), "v2\n").unwrap();
        git_stage_impl(&grants, &root_a, &["doc.md".to_string()]).unwrap();
        git_commit_impl(&grants, &root_a, "v2", false).unwrap();
        git_push_impl(&grants, &root_a).unwrap();

        let fetched = git_fetch_impl(&grants, &root_b).unwrap();
        assert!(fetched.updated);
        let st_behind = git_status_impl(&grants, &root_b).unwrap();
        assert_eq!(st_behind.behind, 1);
        assert_eq!(st_behind.ahead, 0);

        let pulled = git_pull_impl(&grants, &root_b).unwrap();
        assert!(pulled.updated);
        assert_eq!(
            std::fs::read_to_string(work_b.join("doc.md")).unwrap(),
            "v2\n"
        );

        let _ = std::fs::remove_dir_all(&bare);
        let _ = std::fs::remove_dir_all(&work_a);
        let _ = std::fs::remove_dir_all(&work_b);
    }

    #[test]
    fn enforces_grant_boundary_no_upward_discover_no_traversal_and_binary_guard() {
        let parent = temp_dir("parent-repo");
        let child = parent.join("nested-workspace");
        std::fs::create_dir_all(&child).unwrap();

        // Parent has a .git repo, but ONLY child is granted!
        let mut opts = RepositoryInitOptions::new();
        opts.initial_head("main").unwrap();
        Repository::init_opts(&parent, &opts).unwrap();

        let grants = Grants::new();
        grants.grant(&child);

        // Unauthorized parent must fail check_grant
        assert!(git_status_impl(&grants, &parent.to_string_lossy()).is_err());

        // Granted child MUST NOT walk upward to discover parent's .git!
        let child_st = git_status_impl(&grants, &child.to_string_lossy()).unwrap();
        assert!(!child_st.is_repo);

        // Init child as its own repo, verify traversal & .git access are rejected
        git_init_impl(&grants, &child.to_string_lossy()).unwrap();
        assert!(git_stage_impl(
            &grants,
            &child.to_string_lossy(),
            &["../secret.txt".to_string()]
        )
        .is_err());
        assert!(git_stage_impl(
            &grants,
            &child.to_string_lossy(),
            &[".git/config".to_string()]
        )
        .is_err());
        assert!(
            git_file_diff_impl(&grants, &child.to_string_lossy(), "../outside.md", false).is_err()
        );
        assert!(
            git_stage_hunk_impl(&grants, &child.to_string_lossy(), "../outside.md", 0).is_err()
        );
        assert!(git_unstage_hunk_impl(&grants, &child.to_string_lossy(), ".git/HEAD", 0).is_err());
        assert!(
            git_discard_hunk_impl(&grants, &child.to_string_lossy(), "../outside.md", 0).is_err()
        );

        // Binary file guard
        std::fs::write(child.join("img.bin"), b"\x89PNG\r\n\x1a\n\x00\x00\x00IHDR").unwrap();
        let bdiff =
            git_file_diff_impl(&grants, &child.to_string_lossy(), "img.bin", false).unwrap();
        assert!(bdiff.is_binary);
        assert!(bdiff.hunks.is_empty());

        let _ = std::fs::remove_dir_all(&parent);
    }

    #[test]
    fn git_ignore_append_creates_deduplicates_normalizes_and_rejects_unsafe_patterns() {
        let dir = temp_dir("gitignore");
        let grants = Grants::new();
        grants.grant(&dir);
        let root = dir.to_string_lossy().to_string();

        git_init_impl(&grants, &root).unwrap();

        let r1 = git_ignore_append_impl(&grants, &root, "./notes/draft.md").unwrap();
        assert_eq!(
            r1,
            GitIgnoreAppendResult {
                added: true,
                pattern: "notes/draft.md".to_string()
            }
        );
        assert_eq!(
            std::fs::read_to_string(dir.join(".gitignore")).unwrap(),
            "notes/draft.md\n"
        );

        let r2 = git_ignore_append_impl(&grants, &root, "notes/draft.md").unwrap();
        assert_eq!(
            r2,
            GitIgnoreAppendResult {
                added: false,
                pattern: "notes/draft.md".to_string()
            }
        );

        std::fs::write(dir.join(".gitignore"), "dist/\n*.log").unwrap();
        let r3 = git_ignore_append_impl(&grants, &root, "notes\\drafts\\").unwrap();
        assert_eq!(
            r3,
            GitIgnoreAppendResult {
                added: true,
                pattern: "notes/drafts/".to_string()
            }
        );
        assert_eq!(
            std::fs::read_to_string(dir.join(".gitignore")).unwrap(),
            "dist/\n*.log\nnotes/drafts/\n"
        );

        for bad in [
            "",
            "   ",
            "../secret.md",
            "notes/../secret.md",
            "/etc/passwd",
            "C:\\Windows\\win.ini",
            "notes/a.md\n*.key",
            "notes/a.md\r\n*.key",
            "notes/a\0.md",
            ".git",
            ".git/config",
        ] {
            assert!(
                git_ignore_append_impl(&grants, &root, bad).is_err(),
                "expected pattern `{bad}` to be rejected"
            );
        }

        let ungranted = Grants::new();
        assert!(git_ignore_append_impl(&ungranted, &root, "draft.md").is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_undo_last_commit_soft_resets_safely_and_guards_root_detached_and_merge_states() {
        let dir = temp_dir("undo-commit");
        let grants = Grants::new();
        grants.grant(&dir);
        let root = dir.to_string_lossy().to_string();

        git_init_impl(&grants, &root).unwrap();
        configure_repo_user(&dir);

        assert!(git_undo_last_commit_impl(&grants, &root).is_err());

        std::fs::write(dir.join("a.md"), "v1\n").unwrap();
        git_stage_impl(&grants, &root, &["a.md".to_string()]).unwrap();
        let c1 = git_commit_impl(&grants, &root, "Initial commit", false).unwrap();

        let root_err = git_undo_last_commit_impl(&grants, &root).unwrap_err();
        assert!(root_err.contains("parent") || root_err.contains("initial"));

        std::fs::write(dir.join("a.md"), "v2\n").unwrap();
        std::fs::write(dir.join("b.md"), "added\n").unwrap();
        git_stage_impl(&grants, &root, &["a.md".to_string(), "b.md".to_string()]).unwrap();
        let c2 = git_commit_impl(&grants, &root, "Second commit", false).unwrap();

        {
            let repo = Repository::open(&dir).unwrap();
            let oid = git2::Oid::from_str(&c2.sha).unwrap();
            repo.set_head_detached(oid).unwrap();
        }
        let detached_err = git_undo_last_commit_impl(&grants, &root).unwrap_err();
        assert!(detached_err.contains("detached"));
        {
            let repo = Repository::open(&dir).unwrap();
            repo.set_head("refs/heads/main").unwrap();
        }

        std::fs::write(dir.join(".git").join("MERGE_HEAD"), format!("{}\n", c1.sha)).unwrap();
        let merge_err = git_undo_last_commit_impl(&grants, &root).unwrap_err();
        assert!(merge_err.contains("Merge"));
        std::fs::remove_file(dir.join(".git").join("MERGE_HEAD")).unwrap();

        let undone = git_undo_last_commit_impl(&grants, &root).unwrap();
        assert_eq!(undone.undone_sha, c2.sha);
        assert_eq!(undone.undone_short_sha, c2.short_sha);
        assert_eq!(undone.undone_message, "Second commit");
        assert_eq!(undone.head_short, c1.short_sha);

        let st = git_status_impl(&grants, &root).unwrap();
        assert_eq!(st.recent_commits.len(), 1);
        assert_eq!(st.recent_commits[0].sha, c1.sha);
        assert_eq!(st.staged.len(), 2);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_log_pagination_and_commit_diff_including_root_and_binary() {
        let dir = temp_dir("history");
        let grants = Grants::new();
        grants.grant(&dir);
        let root = dir.to_string_lossy().to_string();

        git_init_impl(&grants, &root).unwrap();
        configure_repo_user(&dir);

        // Unborn repo returns empty log cleanly.
        let empty = git_log_impl(&grants, &root, 0, 10).unwrap();
        assert!(empty.commits.is_empty());
        assert!(!empty.has_more);

        // Commit 1 (root commit with body & 2 files)
        std::fs::write(dir.join("a.md"), "alpha\nbeta\n").unwrap();
        std::fs::write(dir.join("bin.dat"), b"\x00\x01\x02\x03").unwrap();
        git_stage_impl(&grants, &root, &[]).unwrap();
        let c1 =
            git_commit_impl(&grants, &root, "feat: root\n\nDetailed root body", false).unwrap();

        // Commit 2
        std::fs::write(dir.join("a.md"), "alpha\nbeta-updated\ngamma\n").unwrap();
        git_stage_impl(&grants, &root, &["a.md".to_string()]).unwrap();
        let c2 = git_commit_impl(&grants, &root, "fix: update a.md", false).unwrap();

        // Commit 3
        std::fs::write(dir.join("b.md"), "second doc\n").unwrap();
        git_stage_impl(&grants, &root, &["b.md".to_string()]).unwrap();
        let c3 = git_commit_impl(&grants, &root, "docs: add b.md", false).unwrap();

        // Paginate: page 1 (skip=0, limit=2) -> [c3, c2], has_more=true
        let p1 = git_log_impl(&grants, &root, 0, 2).unwrap();
        assert_eq!(p1.commits.len(), 2);
        assert!(p1.has_more);
        assert_eq!(p1.commits[0].sha, c3.sha);
        assert_eq!(p1.commits[0].files_changed, 1);
        assert_eq!(p1.commits[1].sha, c2.sha);

        // Page 2 (skip=2, limit=2) -> [c1], has_more=false
        let p2 = git_log_impl(&grants, &root, 2, 2).unwrap();
        assert_eq!(p2.commits.len(), 1);
        assert!(!p2.has_more);
        assert_eq!(p2.commits[0].sha, c1.sha);
        assert_eq!(p2.commits[0].title, "feat: root");
        assert_eq!(p2.commits[0].body, "Detailed root body");
        assert_eq!(p2.commits[0].files_changed, 2);

        // Commit diff for root commit (a.md + binary guard on bin.dat)
        let root_diff = git_commit_diff_impl(&grants, &root, &c1.sha, Some("a.md")).unwrap();
        assert_eq!(root_diff.files.len(), 2);
        let sel_a = root_diff.selected_file.unwrap();
        assert_eq!(sel_a.path, "a.md");
        assert_eq!(sel_a.old_label, "Empty");
        assert_eq!(sel_a.added, 2);
        assert_eq!(sel_a.deleted, 0);
        assert!(!sel_a.is_binary);

        let bin_diff = git_commit_diff_impl(&grants, &root, &c1.sha, Some("bin.dat")).unwrap();
        let sel_bin = bin_diff.selected_file.unwrap();
        assert!(sel_bin.is_binary);
        assert!(sel_bin.hunks.is_empty());

        // Commit diff for non-root commit c2
        let c2_diff = git_commit_diff_impl(&grants, &root, &c2.sha, None).unwrap();
        assert_eq!(c2_diff.files.len(), 1);
        assert_eq!(c2_diff.files[0].path, "a.md");
        assert_eq!(c2_diff.files[0].added, 2);
        assert_eq!(c2_diff.files[0].deleted, 1);
        let sel_c2 = c2_diff.selected_file.unwrap();
        assert_eq!(sel_c2.old_label, c1.short_sha);
        assert_eq!(sel_c2.new_label, c2.short_sha);
        assert_eq!(sel_c2.hunks.len(), 1);

        // Reject invalid SHA & traversal rel_path & ungranted workspace
        assert!(git_commit_diff_impl(&grants, &root, "HEAD~1", None).is_err());
        assert!(git_commit_diff_impl(&grants, &root, &c2.sha, Some("../etc/passwd")).is_err());
        let ungranted = Grants::new();
        assert!(git_log_impl(&ungranted, &root, 0, 10).is_err());
        assert!(git_commit_diff_impl(&ungranted, &root, &c2.sha, None).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_stash_save_list_apply_pop_drop_and_bounds_check() {
        let dir = temp_dir("stash");
        let grants = Grants::new();
        grants.grant(&dir);
        let root = dir.to_string_lossy().to_string();

        git_init_impl(&grants, &root).unwrap();
        configure_repo_user(&dir);

        std::fs::write(dir.join("doc.md"), "base\n").unwrap();
        git_stage_impl(&grants, &root, &[]).unwrap();
        git_commit_impl(&grants, &root, "base commit", false).unwrap();

        // Empty stash list initially; saving on clean workdir errors cleanly
        assert!(git_stash_list_impl(&grants, &root).unwrap().is_empty());
        assert!(git_stash_save_impl(&grants, &root, Some("empty"), false).is_err());

        // Edit tracked file + untracked file -> save stash with include_untracked=true
        std::fs::write(dir.join("doc.md"), "base\nwip-1\n").unwrap();
        std::fs::write(dir.join("draft.md"), "untracked draft\n").unwrap();
        let s1 = git_stash_save_impl(&grants, &root, Some("save wip 1"), true).unwrap();
        assert_eq!(s1.index, 0);
        assert!(s1.message.contains("save wip 1"));
        assert_eq!(
            std::fs::read_to_string(dir.join("doc.md")).unwrap(),
            "base\n"
        );
        assert!(!dir.join("draft.md").exists());

        // Save second stash (tracked only)
        std::fs::write(dir.join("doc.md"), "base\nwip-2\n").unwrap();
        let _s2 = git_stash_save_impl(&grants, &root, Some("save wip 2"), false).unwrap();
        let list = git_stash_list_impl(&grants, &root).unwrap();
        assert_eq!(list.len(), 2);
        assert!(list[0].message.contains("save wip 2"));
        assert!(list[1].message.contains("save wip 1"));

        // Out-of-range index returns readable error
        assert!(git_stash_apply_impl(&grants, &root, 5).is_err());
        assert!(git_stash_pop_impl(&grants, &root, 5).is_err());
        assert!(git_stash_drop_impl(&grants, &root, 5).is_err());

        // Apply index 0 (keeps stash in list)
        git_stash_apply_impl(&grants, &root, 0).unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.join("doc.md")).unwrap(),
            "base\nwip-2\n"
        );
        assert_eq!(git_stash_list_impl(&grants, &root).unwrap().len(), 2);

        // Drop index 0 -> only 1 stash left ("save wip 1")
        git_stash_drop_impl(&grants, &root, 0).unwrap();
        assert_eq!(git_stash_list_impl(&grants, &root).unwrap().len(), 1);

        // Clean working tree then pop remaining stash (restores doc.md & draft.md and removes stash)
        git_discard_impl(&grants, &root, &["doc.md".to_string()]).unwrap();
        git_stash_pop_impl(&grants, &root, 0).unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.join("doc.md")).unwrap(),
            "base\nwip-1\n"
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("draft.md")).unwrap(),
            "untracked draft\n"
        );
        assert!(git_stash_list_impl(&grants, &root).unwrap().is_empty());

        // Ungranted workspace rejected
        let ungranted = Grants::new();
        assert!(git_stash_list_impl(&ungranted, &root).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_hunk_stage_unstage_and_discard_preserve_other_hunks_losslessly() {
        let dir = temp_dir("hunks");
        let grants = Grants::new();
        grants.grant(&dir);
        let root = dir.to_string_lossy().to_string();

        git_init_impl(&grants, &root).unwrap();
        configure_repo_user(&dir);

        // Build a 25-line file so edits at top, middle, and bottom form 3 separate hunks.
        let base_lines: Vec<String> = (1..=25).map(|i| format!("line-{i:02}")).collect();
        let base_text = format!("{}\n", base_lines.join("\n"));
        std::fs::write(dir.join("multi.md"), &base_text).unwrap();
        git_stage_impl(&grants, &root, &["multi.md".to_string()]).unwrap();
        git_commit_impl(&grants, &root, "base 25 lines", false).unwrap();

        let mut mod_lines = base_lines.clone();
        mod_lines[1] = "line-02-hunk0".to_string(); // Hunk 0
        mod_lines[12] = "line-13-hunk1".to_string(); // Hunk 1
        mod_lines[23] = "line-24-hunk2".to_string(); // Hunk 2
        let mod_text = format!("{}\n", mod_lines.join("\n"));
        std::fs::write(dir.join("multi.md"), &mod_text).unwrap();

        let initial_diff = git_file_diff_impl(&grants, &root, "multi.md", false).unwrap();
        assert_eq!(initial_diff.hunks.len(), 3);

        // Out-of-range hunk index rejected
        assert!(git_stage_hunk_impl(&grants, &root, "multi.md", 3).is_err());

        // 1. Stage ONLY hunk 1 (middle): staged has 1 hunk (line-13-hunk1), unstaged has 2 hunks (0 and 2)
        git_stage_hunk_impl(&grants, &root, "multi.md", 1).unwrap();
        let staged_after_1 = git_file_diff_impl(&grants, &root, "multi.md", true).unwrap();
        let unstaged_after_1 = git_file_diff_impl(&grants, &root, "multi.md", false).unwrap();
        assert_eq!(staged_after_1.hunks.len(), 1);
        assert!(staged_after_1.hunks[0]
            .lines
            .iter()
            .any(|l| l.content == "line-13-hunk1"));
        assert_eq!(unstaged_after_1.hunks.len(), 2);
        // Working file on disk must be completely untouched!
        assert_eq!(
            std::fs::read_to_string(dir.join("multi.md")).unwrap(),
            mod_text
        );

        // 2. Also stage hunk 0 (top) -> now staged has 2 hunks (hunk0 & hunk1), unstaged has 1 hunk (hunk2)
        git_stage_hunk_impl(&grants, &root, "multi.md", 0).unwrap();
        let staged_after_2 = git_file_diff_impl(&grants, &root, "multi.md", true).unwrap();
        let unstaged_after_2 = git_file_diff_impl(&grants, &root, "multi.md", false).unwrap();
        assert_eq!(staged_after_2.hunks.len(), 2);
        assert_eq!(unstaged_after_2.hunks.len(), 1);

        // 3. Unstage ONLY hunk 0 from index -> staged retains ONLY hunk1 (line-13-hunk1), unstaged regains hunk0 + hunk2
        git_unstage_hunk_impl(&grants, &root, "multi.md", 0).unwrap();
        let staged_after_unstage = git_file_diff_impl(&grants, &root, "multi.md", true).unwrap();
        let unstaged_after_unstage = git_file_diff_impl(&grants, &root, "multi.md", false).unwrap();
        assert_eq!(staged_after_unstage.hunks.len(), 1);
        assert!(staged_after_unstage.hunks[0]
            .lines
            .iter()
            .any(|l| l.content == "line-13-hunk1"));
        assert_eq!(unstaged_after_unstage.hunks.len(), 2);
        assert_eq!(
            std::fs::read_to_string(dir.join("multi.md")).unwrap(),
            mod_text
        );

        // 4. Discard ONLY unstaged hunk 1 (which is line-24-hunk2) -> disk reverts line-24 to base while keeping line-02-hunk0 & line-13-hunk1!
        git_discard_hunk_impl(&grants, &root, "multi.md", 1).unwrap();
        let disk_after_discard = std::fs::read_to_string(dir.join("multi.md")).unwrap();
        assert!(disk_after_discard.contains("line-02-hunk0"));
        assert!(disk_after_discard.contains("line-13-hunk1"));
        assert!(disk_after_discard.contains("line-24\n"));
        assert!(!disk_after_discard.contains("line-24-hunk2"));

        let unstaged_final = git_file_diff_impl(&grants, &root, "multi.md", false).unwrap();
        assert_eq!(unstaged_final.hunks.len(), 1);
        assert!(unstaged_final.hunks[0]
            .lines
            .iter()
            .any(|l| l.content == "line-02-hunk0"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_status_detects_merge_conflicts_and_hunk_ops_block_conflicted_files() {
        let dir = temp_dir("conflict");
        let grants = Grants::new();
        grants.grant(&dir);
        let root = dir.to_string_lossy().to_string();

        git_init_impl(&grants, &root).unwrap();
        configure_repo_user(&dir);

        // Base commit on main
        std::fs::write(dir.join("conflict.md"), "shared line\n").unwrap();
        git_stage_impl(&grants, &root, &["conflict.md".to_string()]).unwrap();
        git_commit_impl(&grants, &root, "base", false).unwrap();

        // Create branch `feature` and modify conflict.md
        git_create_branch_impl(&grants, &root, "feature", true).unwrap();
        std::fs::write(dir.join("conflict.md"), "feature change\n").unwrap();
        git_stage_impl(&grants, &root, &["conflict.md".to_string()]).unwrap();
        let feat_commit = git_commit_impl(&grants, &root, "feature edit", false).unwrap();

        // Switch back to main and make conflicting edit
        git_checkout_branch_impl(&grants, &root, "main").unwrap();
        std::fs::write(dir.join("conflict.md"), "main change\n").unwrap();
        git_stage_impl(&grants, &root, &["conflict.md".to_string()]).unwrap();
        git_commit_impl(&grants, &root, "main edit", false).unwrap();

        // Trigger real libgit2 merge conflict in index + workdir
        {
            let repo = Repository::open(&dir).unwrap();
            let feat_oid = git2::Oid::from_str(&feat_commit.sha).unwrap();
            let annotated = repo.find_annotated_commit(feat_oid).unwrap();
            repo.merge(&[&annotated], None, None).unwrap();
        }

        let st = git_status_impl(&grants, &root).unwrap();
        assert_eq!(st.conflicted.len(), 1);
        assert_eq!(st.conflicted[0].path, "conflict.md");
        assert_eq!(st.conflicted[0].code, "C");
        // Conflicted file is NOT duplicated in staged/unstaged/untracked
        assert!(st.staged.iter().all(|f| f.path != "conflict.md"));
        assert!(st.unstaged.iter().all(|f| f.path != "conflict.md"));

        // Hunk operations refuse conflicted files safely
        assert!(git_stage_hunk_impl(&grants, &root, "conflict.md", 0).is_err());
        assert!(git_discard_hunk_impl(&grants, &root, "conflict.md", 0).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
