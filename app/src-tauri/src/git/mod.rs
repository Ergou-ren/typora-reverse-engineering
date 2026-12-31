//! Embedded Git integration backed by `git2` / vendored `libgit2` (ADR 0023, Issue #318).
//!
//! Security boundary:
//! - Every Tauri command enforces `check_grant(&grants, ...)` BEFORE touching disk.
//! - Uses `Repository::open(&granted_root)` exclusively — NEVER `Repository::discover` —
//!   so an untrusted workspace can never walk upward into a parent directory's `.git`.
//! - All repo-relative paths are validated against absolute prefixes, `..`, NUL, and `.git`.
//! - Remote authentication callbacks cap retries at 3 attempts and never log secrets.
//! - All blocking Git I/O runs inside `tauri::async_runtime::spawn_blocking`.

use std::cell::Cell;
use std::path::{Component, Path, PathBuf};

use git2::{
    BranchType, Cred, CredentialType, DiffOptions, Direction, ErrorCode, FetchOptions,
    IndexAddOption, PushOptions, RemoteCallbacks, Repository, RepositoryInitOptions, Status,
    StatusOptions,
};
use serde::Serialize;

use crate::{atomic_write_bytes, canonicalize_lossy, check_grant, Grants};

const MAX_AUTH_ATTEMPTS: u8 = 3;
const MAX_DIFF_BYTES: u64 = 1_048_576; // 1 MiB
const MAX_DIFF_LINES: usize = 6_000;
const RECENT_COMMITS_LIMIT: usize = 5;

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
    pub recent_commits: Vec<GitCommitSummary>,
}

impl GitStatusResult {
    fn not_a_repo() -> Self {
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

// ---------- Security & path helpers ----------

fn open_granted_repo(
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

fn validate_rel_path(raw: &str) -> Result<String, String> {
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

fn short_oid(oid: git2::Oid) -> String {
    let s = oid.to_string();
    s.chars().take(7).collect()
}

fn current_head_meta(repo: &Repository) -> (Option<String>, bool, Option<String>) {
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

fn build_remote_callbacks<'a>(repo: &'a Repository) -> RemoteCallbacks<'a> {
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

// ---------- Core implementations (directly unit-testable) ----------

pub(crate) fn git_status_impl(
    grants: &Grants,
    workspace_root: &str,
) -> Result<GitStatusResult, String> {
    let granted = check_grant(grants, workspace_root)?;
    let repo = match Repository::open(&granted) {
        Ok(r) => r,
        Err(e) if e.code() == ErrorCode::NotFound => return Ok(GitStatusResult::not_a_repo()),
        Err(e) => return Err(format!("open git repo: {}", e.message())),
    };
    let Some(workdir) = repo.workdir() else {
        return Ok(GitStatusResult::not_a_repo());
    };
    if canonicalize_lossy(&granted) != canonicalize_lossy(workdir) {
        return Ok(GitStatusResult::not_a_repo());
    }

    let (branch, detached, head_short) = current_head_meta(&repo);

    let mut upstream: Option<String> = None;
    let mut ahead: usize = 0;
    let mut behind: usize = 0;
    if let Some(ref branch_name) = branch {
        if let Ok(local_branch) = repo.find_branch(branch_name, BranchType::Local) {
            if let Ok(up) = local_branch.upstream() {
                upstream = up.name().ok().map(str::to_string);
                if let (Some(local_oid), Some(up_oid)) =
                    (local_branch.get().target(), up.get().target())
                {
                    if let Ok((a, b)) = repo.graph_ahead_behind(local_oid, up_oid) {
                        ahead = a;
                        behind = b;
                    }
                }
            }
        }
    }

    let mut opts = StatusOptions::new();
    opts.include_untracked(true)
        .recurse_untracked_dirs(true)
        .renames_head_to_index(true)
        .include_ignored(false);

    let statuses = repo
        .statuses(Some(&mut opts))
        .map_err(|e| format!("read git status: {}", e.message()))?;

    let mut staged = Vec::new();
    let mut unstaged = Vec::new();
    let mut untracked = Vec::new();

    for entry in statuses.iter() {
        let st = entry.status();
        let Ok(path) = entry.path().map(str::to_string) else {
            continue;
        };

        if st.intersects(
            Status::INDEX_NEW
                | Status::INDEX_MODIFIED
                | Status::INDEX_DELETED
                | Status::INDEX_RENAMED
                | Status::INDEX_TYPECHANGE,
        ) {
            let (code, old_path) = if st.contains(Status::INDEX_RENAMED) {
                let old = entry
                    .head_to_index()
                    .and_then(|d| d.old_file().path())
                    .and_then(|p| p.to_str())
                    .map(str::to_string);
                ("R", old)
            } else if st.contains(Status::INDEX_NEW) {
                ("A", None)
            } else if st.contains(Status::INDEX_DELETED) {
                ("D", None)
            } else {
                ("M", None)
            };
            staged.push(GitFileStatus {
                path: path.clone(),
                code: code.to_string(),
                old_path,
            });
        }

        if st.contains(Status::WT_NEW) {
            untracked.push(GitFileStatus {
                path,
                code: "U".to_string(),
                old_path: None,
            });
        } else if st.intersects(
            Status::WT_MODIFIED | Status::WT_DELETED | Status::WT_RENAMED | Status::WT_TYPECHANGE,
        ) {
            let code = if st.contains(Status::WT_DELETED) {
                "D"
            } else if st.contains(Status::WT_RENAMED) {
                "R"
            } else {
                "M"
            };
            unstaged.push(GitFileStatus {
                path,
                code: code.to_string(),
                old_path: None,
            });
        }
    }

    staged.sort_by(|a, b| a.path.cmp(&b.path));
    unstaged.sort_by(|a, b| a.path.cmp(&b.path));
    untracked.sort_by(|a, b| a.path.cmp(&b.path));

    let mut recent_commits = Vec::new();
    if let Ok(mut revwalk) = repo.revwalk() {
        if revwalk.push_head().is_ok() {
            let _ = revwalk.set_sorting(git2::Sort::TIME);
            for oid in revwalk.flatten().take(RECENT_COMMITS_LIMIT) {
                if let Ok(commit) = repo.find_commit(oid) {
                    let sha = oid.to_string();
                    let short_sha = short_oid(oid);
                    let message = commit
                        .summary()
                        .ok()
                        .flatten()
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let author = commit.author().name().unwrap_or("").to_string();
                    let timestamp = commit.time().seconds();
                    recent_commits.push(GitCommitSummary {
                        sha,
                        short_sha,
                        message,
                        author,
                        timestamp,
                    });
                }
            }
        }
    }

    Ok(GitStatusResult {
        is_repo: true,
        branch,
        detached,
        head_short,
        upstream,
        ahead,
        behind,
        staged,
        unstaged,
        untracked,
        recent_commits,
    })
}

pub(crate) fn git_init_impl(
    grants: &Grants,
    workspace_root: &str,
) -> Result<GitStatusResult, String> {
    let granted = check_grant(grants, workspace_root)?;
    if Repository::open(&granted).is_err() {
        let mut opts = RepositoryInitOptions::new();
        opts.initial_head("main")
            .map_err(|e| format!("configure initial branch: {}", e.message()))?;
        Repository::init_opts(&granted, &opts)
            .map_err(|e| format!("init git repo: {}", e.message()))?;
    }
    git_status_impl(grants, workspace_root)
}

pub(crate) fn git_stage_impl(
    grants: &Grants,
    workspace_root: &str,
    paths: &[String],
) -> Result<(), String> {
    let (root, repo) = open_granted_repo(grants, workspace_root)?;
    let mut index = repo
        .index()
        .map_err(|e| format!("open git index: {}", e.message()))?;

    if paths.is_empty() {
        index
            .add_all(["*"].iter(), IndexAddOption::DEFAULT, None)
            .map_err(|e| format!("stage all files: {}", e.message()))?;
        index
            .update_all(["*"].iter(), None)
            .map_err(|e| format!("update staged deletions: {}", e.message()))?;
    } else {
        for raw in paths {
            let rel = validate_rel_path(raw)?;
            let full = root.join(&rel);
            if std::fs::symlink_metadata(&full).is_ok() {
                // Ensure symlink targets don't escape the granted workspace.
                let _ = check_grant(grants, &full.to_string_lossy())?;
                index
                    .add_path(Path::new(&rel))
                    .map_err(|e| format!("stage {rel}: {}", e.message()))?;
            } else {
                index
                    .remove_path(Path::new(&rel))
                    .map_err(|e| format!("stage deletion {rel}: {}", e.message()))?;
            }
        }
    }

    index
        .write()
        .map_err(|e| format!("write git index: {}", e.message()))?;
    Ok(())
}

pub(crate) fn git_unstage_impl(
    grants: &Grants,
    workspace_root: &str,
    paths: &[String],
) -> Result<(), String> {
    let (_root, repo) = open_granted_repo(grants, workspace_root)?;
    let validated: Vec<String> = paths
        .iter()
        .map(|p| validate_rel_path(p))
        .collect::<Result<_, _>>()?;

    let head_commit = repo.head().ok().and_then(|h| h.peel_to_commit().ok());
    if let Some(commit) = head_commit {
        let obj = commit.as_object();
        if validated.is_empty() {
            repo.reset_default(Some(obj), ["*"].iter())
                .map_err(|e| format!("unstage all files: {}", e.message()))?;
        } else {
            repo.reset_default(Some(obj), validated.iter())
                .map_err(|e| format!("unstage files: {}", e.message()))?;
        }
    } else {
        // Unborn HEAD: remove entries directly from index.
        let mut index = repo
            .index()
            .map_err(|e| format!("open git index: {}", e.message()))?;
        if validated.is_empty() {
            index
                .clear()
                .map_err(|e| format!("clear git index: {}", e.message()))?;
        } else {
            for rel in &validated {
                let _ = index.remove_path(Path::new(rel));
            }
        }
        index
            .write()
            .map_err(|e| format!("write git index: {}", e.message()))?;
    }
    Ok(())
}

pub(crate) fn git_discard_impl(
    grants: &Grants,
    workspace_root: &str,
    paths: &[String],
) -> Result<(), String> {
    let (root, repo) = open_granted_repo(grants, workspace_root)?;
    let targets: Vec<String> = if paths.is_empty() {
        let status = git_status_impl(grants, workspace_root)?;
        status
            .unstaged
            .into_iter()
            .chain(status.untracked)
            .map(|f| f.path)
            .collect()
    } else {
        paths
            .iter()
            .map(|p| validate_rel_path(p))
            .collect::<Result<_, _>>()?
    };

    for rel in &targets {
        let st = repo.status_file(Path::new(rel)).unwrap_or(Status::empty());
        if st.contains(Status::WT_NEW) {
            let full = root.join(rel);
            let meta = match std::fs::symlink_metadata(&full) {
                Ok(m) => m,
                Err(_) => continue,
            };
            // Verify parent (and target when not symlink) is inside granted root.
            if meta.file_type().is_symlink() {
                if let Some(parent) = full.parent() {
                    let _ = check_grant(grants, &parent.to_string_lossy())?;
                }
                std::fs::remove_file(&full)
                    .map_err(|e| format!("discard untracked symlink {rel}: {e}"))?;
            } else {
                let checked = check_grant(grants, &full.to_string_lossy())?;
                if meta.is_dir() {
                    std::fs::remove_dir_all(&checked)
                        .map_err(|e| format!("discard untracked dir {rel}: {e}"))?;
                } else {
                    std::fs::remove_file(&checked)
                        .map_err(|e| format!("discard untracked file {rel}: {e}"))?;
                }
            }
        } else {
            let mut cb = git2::build::CheckoutBuilder::new();
            cb.force();
            cb.path(rel)
                .map_err(|e| format!("select discard path {rel}: {}", e.message()))?;
            repo.checkout_index(None, Some(&mut cb))
                .map_err(|e| format!("discard changes in {rel}: {}", e.message()))?;
        }
    }
    Ok(())
}

pub(crate) fn git_commit_impl(
    grants: &Grants,
    workspace_root: &str,
    message: &str,
    amend: bool,
) -> Result<GitCommitSummary, String> {
    let (_root, repo) = open_granted_repo(grants, workspace_root)?;
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return Err("commit message cannot be empty".to_string());
    }

    let sig = repo.signature().map_err(|_| {
        "Git user.name or user.email is not configured. Run `git config --global user.name` and `user.email` first.".to_string()
    })?;

    let mut index = repo
        .index()
        .map_err(|e| format!("open git index: {}", e.message()))?;
    let tree_oid = index
        .write_tree()
        .map_err(|e| format!("write git tree: {}", e.message()))?;
    let tree = repo
        .find_tree(tree_oid)
        .map_err(|e| format!("find git tree: {}", e.message()))?;

    let head_commit = repo.head().ok().and_then(|h| h.peel_to_commit().ok());

    let commit_oid = if amend {
        let head =
            head_commit.ok_or_else(|| "cannot amend: repository has no commits yet".to_string())?;
        head.amend(
            Some("HEAD"),
            None,
            Some(&sig),
            None,
            Some(trimmed),
            Some(&tree),
        )
        .map_err(|e| format!("amend commit: {}", e.message()))?
    } else if let Some(parent) = head_commit {
        if parent.tree_id() == tree_oid {
            return Err("nothing staged to commit".to_string());
        }
        repo.commit(Some("HEAD"), &sig, &sig, trimmed, &tree, &[&parent])
            .map_err(|e| format!("create commit: {}", e.message()))?
    } else {
        if index.is_empty() {
            return Err("nothing staged to commit".to_string());
        }
        repo.commit(Some("HEAD"), &sig, &sig, trimmed, &tree, &[])
            .map_err(|e| format!("create initial commit: {}", e.message()))?
    };

    let created = repo
        .find_commit(commit_oid)
        .map_err(|e| format!("load created commit: {}", e.message()))?;
    let summary = created
        .summary()
        .ok()
        .flatten()
        .unwrap_or(trimmed)
        .trim()
        .to_string();
    let author = created.author().name().unwrap_or("").to_string();
    let timestamp = created.time().seconds();
    Ok(GitCommitSummary {
        sha: commit_oid.to_string(),
        short_sha: short_oid(commit_oid),
        message: summary,
        author,
        timestamp,
    })
}

pub(crate) fn git_branches_impl(
    grants: &Grants,
    workspace_root: &str,
) -> Result<Vec<GitBranchInfo>, String> {
    let (_root, repo) = open_granted_repo(grants, workspace_root)?;
    let mut out = Vec::new();
    let branches = repo
        .branches(Some(BranchType::Local))
        .map_err(|e| format!("list branches: {}", e.message()))?;

    for item in branches {
        let (branch, _) = item.map_err(|e| format!("read branch: {}", e.message()))?;
        let Ok(name) = branch.name().map(str::to_string) else {
            continue;
        };
        let is_current = branch.is_head();
        let upstream = branch
            .upstream()
            .ok()
            .and_then(|u| u.name().ok().map(str::to_string));
        let short_sha = branch.get().target().map(short_oid);
        out.push(GitBranchInfo {
            name,
            is_current,
            upstream,
            short_sha,
        });
    }

    // Handle unborn repo (no commits yet, so branches() is empty but HEAD names a branch).
    if out.is_empty() {
        let (branch_opt, detached, _) = current_head_meta(&repo);
        if !detached {
            if let Some(name) = branch_opt {
                out.push(GitBranchInfo {
                    name,
                    is_current: true,
                    upstream: None,
                    short_sha: None,
                });
            }
        }
    }

    out.sort_by(|a, b| {
        b.is_current
            .cmp(&a.is_current)
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(out)
}

pub(crate) fn git_checkout_branch_impl(
    grants: &Grants,
    workspace_root: &str,
    name: &str,
) -> Result<(), String> {
    let (_root, repo) = open_granted_repo(grants, workspace_root)?;
    let trimmed = name.trim();
    if trimmed.is_empty() || !git2::Branch::name_is_valid(trimmed).unwrap_or(false) {
        return Err(format!("invalid branch name: {name}"));
    }
    let refname = format!("refs/heads/{trimmed}");
    let obj = repo
        .revparse_single(&refname)
        .map_err(|e| format!("branch '{trimmed}' not found: {}", e.message()))?;
    let mut cb = git2::build::CheckoutBuilder::new();
    cb.safe();
    repo.checkout_tree(&obj, Some(&mut cb))
        .map_err(|e| format!("checkout '{trimmed}': {}", e.message()))?;
    repo.set_head(&refname)
        .map_err(|e| format!("switch HEAD to '{trimmed}': {}", e.message()))?;
    Ok(())
}

pub(crate) fn git_create_branch_impl(
    grants: &Grants,
    workspace_root: &str,
    name: &str,
    checkout: bool,
) -> Result<GitBranchInfo, String> {
    let (_root, repo) = open_granted_repo(grants, workspace_root)?;
    let trimmed = name.trim();
    if trimmed.is_empty() || !git2::Branch::name_is_valid(trimmed).unwrap_or(false) {
        return Err(format!("invalid branch name: {name}"));
    }
    let head = repo
        .head()
        .map_err(|_| "cannot create branch: repository has no commits yet".to_string())?;
    let commit = head
        .peel_to_commit()
        .map_err(|e| format!("resolve HEAD commit: {}", e.message()))?;
    let short_sha = Some(short_oid(commit.id()));
    repo.branch(trimmed, &commit, false)
        .map_err(|e| format!("create branch '{trimmed}': {}", e.message()))?;

    if checkout {
        let refname = format!("refs/heads/{trimmed}");
        repo.set_head(&refname)
            .map_err(|e| format!("switch HEAD to '{trimmed}': {}", e.message()))?;
    }

    Ok(GitBranchInfo {
        name: trimmed.to_string(),
        is_current: checkout,
        upstream: None,
        short_sha,
    })
}

fn resolve_remote_and_branch(repo: &Repository) -> Result<(String, String), String> {
    let head = repo
        .head()
        .map_err(|_| "cannot sync: repository has no commits yet".to_string())?;
    if !head.is_branch() {
        return Err("cannot sync while HEAD is detached".to_string());
    }
    let branch_name = head
        .shorthand()
        .map_err(|_| "invalid branch name".to_string())?
        .to_string();

    if let Ok(local) = repo.find_branch(&branch_name, BranchType::Local) {
        if let Ok(up) = local.upstream() {
            if let Ok(up_name) = up.name() {
                if let Some((remote_name, _)) = up_name.split_once('/') {
                    return Ok((remote_name.to_string(), branch_name));
                }
            }
        }
    }

    if repo.find_remote("origin").is_ok() {
        return Ok(("origin".to_string(), branch_name));
    }

    let remotes = repo
        .remotes()
        .map_err(|e| format!("list remotes: {}", e.message()))?;
    if let Ok(Some(first)) = remotes.get(0) {
        return Ok((first.to_string(), branch_name));
    }
    Err("no Git remote configured (expected 'origin')".to_string())
}

pub(crate) fn git_fetch_impl(
    grants: &Grants,
    workspace_root: &str,
) -> Result<GitSyncResult, String> {
    let (_root, repo) = open_granted_repo(grants, workspace_root)?;
    let (remote_name, branch_name) = resolve_remote_and_branch(&repo)?;
    let mut remote = repo
        .find_remote(&remote_name)
        .map_err(|e| format!("find remote '{remote_name}': {}", e.message()))?;

    let mut fetch_opts = FetchOptions::new();
    fetch_opts.remote_callbacks(build_remote_callbacks(&repo));
    remote
        .fetch(&[&branch_name], Some(&mut fetch_opts), None)
        .map_err(|e| format!("fetch from '{remote_name}': {}", e.message()))?;

    let (_, _, head_short) = current_head_meta(&repo);
    Ok(GitSyncResult {
        summary: format!("Fetched {remote_name}/{branch_name}"),
        updated: true,
        head_short,
    })
}

pub(crate) fn git_pull_impl(
    grants: &Grants,
    workspace_root: &str,
) -> Result<GitSyncResult, String> {
    let (_root, repo) = open_granted_repo(grants, workspace_root)?;
    let (remote_name, branch_name) = resolve_remote_and_branch(&repo)?;
    let mut remote = repo
        .find_remote(&remote_name)
        .map_err(|e| format!("find remote '{remote_name}': {}", e.message()))?;

    let mut fetch_opts = FetchOptions::new();
    fetch_opts.remote_callbacks(build_remote_callbacks(&repo));
    remote
        .fetch(&[&branch_name], Some(&mut fetch_opts), None)
        .map_err(|e| format!("fetch before pull: {}", e.message()))?;

    let fetch_head = repo
        .find_reference("FETCH_HEAD")
        .map_err(|e| format!("read FETCH_HEAD: {}", e.message()))?;
    let fetch_commit = repo
        .reference_to_annotated_commit(&fetch_head)
        .map_err(|e| format!("resolve FETCH_HEAD: {}", e.message()))?;

    let (analysis, _) = repo
        .merge_analysis(&[&fetch_commit])
        .map_err(|e| format!("analyze pull merge: {}", e.message()))?;

    if analysis.is_up_to_date() {
        let (_, _, head_short) = current_head_meta(&repo);
        return Ok(GitSyncResult {
            summary: format!("{branch_name} is already up to date"),
            updated: false,
            head_short,
        });
    }

    if !analysis.is_fast_forward() {
        return Err(
            "cannot fast-forward pull: local and remote branches have diverged; resolve manually to avoid losing changes".to_string(),
        );
    }

    let target_oid = fetch_commit.id();
    let target_obj = repo
        .find_object(target_oid, None)
        .map_err(|e| format!("load pulled commit: {}", e.message()))?;

    // Safe checkout ensures uncommitted local conflicts abort without data loss.
    let mut cb = git2::build::CheckoutBuilder::new();
    cb.safe();
    repo.checkout_tree(&target_obj, Some(&mut cb))
        .map_err(|e| {
            format!(
                "pull checkout aborted (dirty working tree): {}",
                e.message()
            )
        })?;

    let refname = format!("refs/heads/{branch_name}");
    let mut reference = repo
        .find_reference(&refname)
        .map_err(|e| format!("find branch ref '{refname}': {}", e.message()))?;
    reference
        .set_target(target_oid, "Pica fast-forward pull")
        .map_err(|e| format!("update branch ref: {}", e.message()))?;
    repo.set_head(&refname)
        .map_err(|e| format!("update HEAD: {}", e.message()))?;

    Ok(GitSyncResult {
        summary: format!("Fast-forwarded {branch_name} to {}", short_oid(target_oid)),
        updated: true,
        head_short: Some(short_oid(target_oid)),
    })
}

pub(crate) fn git_push_impl(
    grants: &Grants,
    workspace_root: &str,
) -> Result<GitSyncResult, String> {
    let (_root, repo) = open_granted_repo(grants, workspace_root)?;
    let (remote_name, branch_name) = resolve_remote_and_branch(&repo)?;
    let mut remote = repo
        .find_remote(&remote_name)
        .map_err(|e| format!("find remote '{remote_name}': {}", e.message()))?;

    let push_err: std::cell::RefCell<Option<String>> = std::cell::RefCell::new(None);
    {
        let mut callbacks = build_remote_callbacks(&repo);
        callbacks.push_update_reference(|refname, status| {
            if let Some(msg) = status {
                *push_err.borrow_mut() = Some(format!("remote rejected {refname}: {msg}"));
            }
            Ok(())
        });

        let mut push_opts = PushOptions::new();
        push_opts.remote_callbacks(callbacks);
        let refspec = format!("refs/heads/{branch_name}:refs/heads/{branch_name}");
        remote
            .push(&[&refspec], Some(&mut push_opts))
            .map_err(|e| format!("push to '{remote_name}': {}", e.message()))?;
    }

    if let Some(err) = push_err.into_inner() {
        return Err(err);
    }

    // Ensure upstream tracking is linked on first push if not yet set.
    if let Ok(mut local) = repo.find_branch(&branch_name, BranchType::Local) {
        if local.upstream().is_err() {
            let _ = local.set_upstream(Some(&format!("{remote_name}/{branch_name}")));
        }
    }

    // Disconnect gracefully if still connected.
    if remote.connected() {
        let _ = remote.disconnect();
    }
    let _ = Direction::Push;

    let (_, _, head_short) = current_head_meta(&repo);
    Ok(GitSyncResult {
        summary: format!("Pushed {branch_name} to {remote_name}"),
        updated: true,
        head_short,
    })
}

fn is_probably_binary(bytes: &[u8]) -> bool {
    let check_len = bytes.len().min(8192);
    bytes[..check_len].contains(&0)
}

pub(crate) fn git_file_diff_impl(
    grants: &Grants,
    workspace_root: &str,
    rel_path: &str,
    staged: bool,
) -> Result<GitFileDiffResult, String> {
    let (root, repo) = open_granted_repo(grants, workspace_root)?;
    let rel = validate_rel_path(rel_path)?;
    let (_, _, head_short) = current_head_meta(&repo);

    let file_status = repo.status_file(Path::new(&rel)).unwrap_or(Status::empty());

    // Untracked working tree file: synthesize a clean all-added hunk with binary & size guards.
    if !staged && file_status.contains(Status::WT_NEW) {
        let full = root.join(&rel);
        let checked = check_grant(grants, &full.to_string_lossy())?;
        let meta =
            std::fs::metadata(&checked).map_err(|e| format!("stat untracked file {rel}: {e}"))?;
        if meta.len() > MAX_DIFF_BYTES {
            return Ok(GitFileDiffResult {
                path: rel,
                staged: false,
                status: "U".to_string(),
                is_binary: false,
                is_too_large: true,
                added: 0,
                deleted: 0,
                head_short,
                old_label: "HEAD".to_string(),
                new_label: "Working Tree".to_string(),
                hunks: Vec::new(),
            });
        }
        let bytes =
            std::fs::read(&checked).map_err(|e| format!("read untracked file {rel}: {e}"))?;
        if is_probably_binary(&bytes) {
            return Ok(GitFileDiffResult {
                path: rel,
                staged: false,
                status: "U".to_string(),
                is_binary: true,
                is_too_large: false,
                added: 0,
                deleted: 0,
                head_short,
                old_label: "HEAD".to_string(),
                new_label: "Working Tree".to_string(),
                hunks: Vec::new(),
            });
        }
        let text = String::from_utf8_lossy(&bytes);
        let raw_lines: Vec<&str> = text.lines().collect();
        if raw_lines.len() > MAX_DIFF_LINES {
            return Ok(GitFileDiffResult {
                path: rel,
                staged: false,
                status: "U".to_string(),
                is_binary: false,
                is_too_large: true,
                added: raw_lines.len(),
                deleted: 0,
                head_short,
                old_label: "HEAD".to_string(),
                new_label: "Working Tree".to_string(),
                hunks: Vec::new(),
            });
        }
        let added = raw_lines.len();
        let lines = raw_lines
            .into_iter()
            .enumerate()
            .map(|(idx, line)| GitDiffLine {
                kind: "add".to_string(),
                old_line: None,
                new_line: Some((idx + 1) as u32),
                content: line.trim_end_matches('\r').to_string(),
            })
            .collect();
        let hunks = if added > 0 {
            vec![GitDiffHunk {
                header: format!("@@ -0,0 +1,{added} @@"),
                old_start: 0,
                old_lines: 0,
                new_start: 1,
                new_lines: added as u32,
                lines,
            }]
        } else {
            Vec::new()
        };
        return Ok(GitFileDiffResult {
            path: rel,
            staged: false,
            status: "U".to_string(),
            is_binary: false,
            is_too_large: false,
            added,
            deleted: 0,
            head_short,
            old_label: "HEAD".to_string(),
            new_label: "Working Tree".to_string(),
            hunks,
        });
    }

    // Check working file size guard before diffing huge files.
    let full = root.join(&rel);
    if let Ok(meta) = std::fs::metadata(&full) {
        if meta.len() > MAX_DIFF_BYTES {
            return Ok(GitFileDiffResult {
                path: rel,
                staged,
                status: "M".to_string(),
                is_binary: false,
                is_too_large: true,
                added: 0,
                deleted: 0,
                head_short,
                old_label: if staged { "HEAD" } else { "Index" }.to_string(),
                new_label: if staged { "Staged" } else { "Working Tree" }.to_string(),
                hunks: Vec::new(),
            });
        }
    }

    let mut diff_opts = DiffOptions::new();
    diff_opts
        .pathspec(&rel)
        .map_err(|e| format!("configure diff pathspec: {}", e.message()))?
        .disable_pathspec_match(true)
        .context_lines(3);

    let diff = if staged {
        let head_tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
        repo.diff_tree_to_index(head_tree.as_ref(), None, Some(&mut diff_opts))
            .map_err(|e| format!("compute staged diff for {rel}: {}", e.message()))?
    } else {
        repo.diff_index_to_workdir(None, Some(&mut diff_opts))
            .map_err(|e| format!("compute working diff for {rel}: {}", e.message()))?
    };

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

    Ok(GitFileDiffResult {
        path: rel,
        staged,
        status: out.status_code,
        is_binary: out.is_binary,
        is_too_large: out.is_too_large,
        added: out.added,
        deleted: out.deleted,
        head_short,
        old_label: if staged { "HEAD" } else { "Index" }.to_string(),
        new_label: if staged { "Staged" } else { "Working Tree" }.to_string(),
        hunks: out.hunks,
    })
}

fn validate_gitignore_pattern(raw: &str) -> Result<String, String> {
    if raw.contains('\0') || raw.contains('\n') || raw.contains('\r') {
        return Err("invalid .gitignore pattern: control characters are not allowed".to_string());
    }
    let normalized = raw.replace('\\', "/");
    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        return Err("invalid .gitignore pattern: pattern cannot be empty".to_string());
    }
    if trimmed.starts_with('/') {
        return Err("pattern must be relative to workspace root".to_string());
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err("pattern must be relative to workspace root".to_string());
    }

    let trailing_slash = trimmed.ends_with('/');
    let mut rest = trimmed;
    while let Some(stripped) = rest.strip_prefix("./") {
        rest = stripped;
    }

    let mut parts: Vec<&str> = Vec::new();
    for seg in rest.split('/') {
        if seg.is_empty() {
            continue;
        }
        if seg == "." || seg == ".." {
            return Err("path traversal is not allowed in .gitignore pattern".to_string());
        }
        if parts.is_empty() && seg.eq_ignore_ascii_case(".git") {
            return Err("cannot add .git internals to .gitignore".to_string());
        }
        parts.push(seg);
    }

    if parts.is_empty() {
        return Err("invalid .gitignore pattern".to_string());
    }

    let mut out = parts.join("/");
    if trailing_slash {
        out.push('/');
    }
    Ok(out)
}

pub(crate) fn git_ignore_append_impl(
    grants: &Grants,
    workspace_root: &str,
    pattern: &str,
) -> Result<GitIgnoreAppendResult, String> {
    let (root, _repo) = open_granted_repo(grants, workspace_root)?;
    let normalized = validate_gitignore_pattern(pattern)?;
    let gitignore_path = root.join(".gitignore");
    let checked = check_grant(grants, &gitignore_path.to_string_lossy())?;
    if checked.is_dir() {
        return Err("cannot write .gitignore: path is a directory".to_string());
    }

    if std::fs::symlink_metadata(&checked).is_ok() {
        let existing =
            std::fs::read_to_string(&checked).map_err(|e| format!("read .gitignore: {e}"))?;
        if existing.lines().any(|line| line.trim() == normalized) {
            return Ok(GitIgnoreAppendResult {
                added: false,
                pattern: normalized,
            });
        }
        let eol = if existing.contains("\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        let mut next = existing;
        if !next.is_empty() && !next.ends_with('\n') {
            next.push_str(eol);
        }
        next.push_str(&normalized);
        next.push_str(eol);
        atomic_write_bytes(&checked, next.as_bytes(), None)?;
    } else {
        let content = format!("{normalized}\n");
        atomic_write_bytes(&checked, content.as_bytes(), None)?;
    }

    Ok(GitIgnoreAppendResult {
        added: true,
        pattern: normalized,
    })
}

pub(crate) fn git_undo_last_commit_impl(
    grants: &Grants,
    workspace_root: &str,
) -> Result<GitUndoCommitResult, String> {
    let (_root, repo) = open_granted_repo(grants, workspace_root)?;
    let state = repo.state();
    if state != git2::RepositoryState::Clean {
        return Err(format!(
            "cannot undo last commit while repository is in {state:?} state; finish or abort the ongoing operation first"
        ));
    }
    let head = repo
        .head()
        .map_err(|_| "cannot undo last commit: repository has no commits yet".to_string())?;
    if repo.head_detached().unwrap_or(false) || !head.is_branch() {
        return Err("cannot undo last commit while HEAD is detached".to_string());
    }
    let head_commit = head
        .peel_to_commit()
        .map_err(|e| format!("resolve HEAD commit: {}", e.message()))?;
    if head_commit.parent_count() == 0 {
        return Err("cannot undo initial commit: HEAD has no parent commit".to_string());
    }
    let parent = head_commit
        .parent(0)
        .map_err(|e| format!("load parent commit: {}", e.message()))?;

    let undone_sha = head_commit.id().to_string();
    let undone_short_sha = short_oid(head_commit.id());
    let undone_message = head_commit
        .summary()
        .ok()
        .flatten()
        .unwrap_or("")
        .trim()
        .to_string();
    let head_short = short_oid(parent.id());

    repo.reset(parent.as_object(), git2::ResetType::Soft, None)
        .map_err(|e| format!("soft reset HEAD to parent: {}", e.message()))?;

    Ok(GitUndoCommitResult {
        undone_sha,
        undone_short_sha,
        undone_message,
        head_short,
    })
}

// ---------- Tauri commands (all async + spawn_blocking) ----------

#[tauri::command]
pub async fn git_status(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
) -> Result<GitStatusResult, String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || git_status_impl(&g, &workspace_root))
        .await
        .map_err(|e| format!("git status task: {e}"))?
}

#[tauri::command]
pub async fn git_init(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
) -> Result<GitStatusResult, String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || git_init_impl(&g, &workspace_root))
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
    tauri::async_runtime::spawn_blocking(move || git_stage_impl(&g, &workspace_root, &paths))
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
    tauri::async_runtime::spawn_blocking(move || git_unstage_impl(&g, &workspace_root, &paths))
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
    tauri::async_runtime::spawn_blocking(move || git_discard_impl(&g, &workspace_root, &paths))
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
        git_commit_impl(&g, &workspace_root, &message, amend)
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
    tauri::async_runtime::spawn_blocking(move || git_branches_impl(&g, &workspace_root))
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
        git_checkout_branch_impl(&g, &workspace_root, &name)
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
        git_create_branch_impl(&g, &workspace_root, &name, checkout)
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
    tauri::async_runtime::spawn_blocking(move || git_fetch_impl(&g, &workspace_root))
        .await
        .map_err(|e| format!("git fetch task: {e}"))?
}

#[tauri::command]
pub async fn git_pull(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
) -> Result<GitSyncResult, String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || git_pull_impl(&g, &workspace_root))
        .await
        .map_err(|e| format!("git pull task: {e}"))?
}

#[tauri::command]
pub async fn git_push(
    grants: tauri::State<'_, Grants>,
    workspace_root: String,
) -> Result<GitSyncResult, String> {
    let g = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || git_push_impl(&g, &workspace_root))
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
        git_file_diff_impl(&g, &workspace_root, &rel_path, staged)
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
        git_ignore_append_impl(&g, &workspace_root, &pattern)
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
    tauri::async_runtime::spawn_blocking(move || git_undo_last_commit_impl(&g, &workspace_root))
        .await
        .map_err(|e| format!("git undo last commit task: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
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

        // 1. Creates .gitignore on first append with trailing newline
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

        // 2. Idempotent deduplication (does not duplicate existing entry)
        let r2 = git_ignore_append_impl(&grants, &root, "notes/draft.md").unwrap();
        assert_eq!(
            r2,
            GitIgnoreAppendResult {
                added: false,
                pattern: "notes/draft.md".to_string()
            }
        );
        assert_eq!(
            std::fs::read_to_string(dir.join(".gitignore")).unwrap(),
            "notes/draft.md\n"
        );

        // 3. Preserves existing content without trailing newline & keeps trailing `/` for dirs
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

        // 4. Rejects traversal, absolute paths, newline/NUL injection, .git, and empty patterns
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

        // 5. Rejects ungranted workspace root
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

        // Unborn HEAD (no commits yet) -> rejected
        assert!(git_undo_last_commit_impl(&grants, &root).is_err());

        // Commit 1 (initial/root commit)
        std::fs::write(dir.join("a.md"), "v1\n").unwrap();
        git_stage_impl(&grants, &root, &["a.md".to_string()]).unwrap();
        let c1 = git_commit_impl(&grants, &root, "Initial commit", false).unwrap();

        // Root commit has no parent -> rejected without touching repo
        let root_err = git_undo_last_commit_impl(&grants, &root).unwrap_err();
        assert!(root_err.contains("parent") || root_err.contains("initial"));
        let st_after_root_err = git_status_impl(&grants, &root).unwrap();
        assert_eq!(st_after_root_err.recent_commits.len(), 1);
        assert_eq!(st_after_root_err.recent_commits[0].sha, c1.sha);

        // Commit 2
        std::fs::write(dir.join("a.md"), "v2\n").unwrap();
        std::fs::write(dir.join("b.md"), "added\n").unwrap();
        git_stage_impl(&grants, &root, &["a.md".to_string(), "b.md".to_string()]).unwrap();
        let c2 = git_commit_impl(&grants, &root, "Second commit", false).unwrap();

        // Detached HEAD -> rejected without modifying HEAD or files
        {
            let repo = Repository::open(&dir).unwrap();
            let oid = git2::Oid::from_str(&c2.sha).unwrap();
            repo.set_head_detached(oid).unwrap();
        }
        let detached_err = git_undo_last_commit_impl(&grants, &root).unwrap_err();
        assert!(detached_err.contains("detached"));
        // Re-attach HEAD to main
        {
            let repo = Repository::open(&dir).unwrap();
            repo.set_head("refs/heads/main").unwrap();
        }

        // Non-clean repo state (simulated MERGE_HEAD) -> rejected
        std::fs::write(dir.join(".git").join("MERGE_HEAD"), format!("{}\n", c1.sha)).unwrap();
        let merge_err = git_undo_last_commit_impl(&grants, &root).unwrap_err();
        assert!(merge_err.contains("Merge"));
        std::fs::remove_file(dir.join(".git").join("MERGE_HEAD")).unwrap();

        // Normal soft reset on main: HEAD returns to c1, c2 changes stay staged & intact on disk
        let undone = git_undo_last_commit_impl(&grants, &root).unwrap();
        assert_eq!(undone.undone_sha, c2.sha);
        assert_eq!(undone.undone_short_sha, c2.short_sha);
        assert_eq!(undone.undone_message, "Second commit");
        assert_eq!(undone.head_short, c1.short_sha);

        let st = git_status_impl(&grants, &root).unwrap();
        assert_eq!(st.recent_commits.len(), 1);
        assert_eq!(st.recent_commits[0].sha, c1.sha);
        assert_eq!(st.staged.len(), 2);
        assert_eq!(std::fs::read_to_string(dir.join("a.md")).unwrap(), "v2\n");
        assert_eq!(
            std::fs::read_to_string(dir.join("b.md")).unwrap(),
            "added\n"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
