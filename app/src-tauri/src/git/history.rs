//! Git commit history pagination (`git_log`) and historical commit diff
//! (`git_commit_diff`) backed by `git2` (ADR 0023 Phase 2, Issue #359).

use std::cell::RefCell;
use std::collections::HashMap;
use std::path::Path;

use git2::{DiffFindOptions, DiffOptions, ErrorCode, Repository, Tree};

use crate::Grants;

use super::{
    collect_diff_hunks, open_granted_repo, short_oid, validate_rel_path, GitCommitDiffResult,
    GitCommitFileEntry, GitFileDiffResult, GitLogEntry, GitLogResult, MAX_DIFF_BYTES,
};

const MAX_LOG_LIMIT: usize = 200;
const DEFAULT_LOG_LIMIT: usize = 30;

fn validate_commit_sha(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.len() < 4 || trimmed.len() > 40 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(format!("invalid commit sha: {raw}"));
    }
    Ok(trimmed.to_string())
}

fn delta_status_code(status: git2::Delta) -> &'static str {
    match status {
        git2::Delta::Added => "A",
        git2::Delta::Deleted => "D",
        git2::Delta::Renamed => "R",
        git2::Delta::Untracked => "U",
        git2::Delta::Conflicted => "C",
        _ => "M",
    }
}

fn blob_exceeds_limit(repo: &Repository, tree: Option<&Tree<'_>>, rel: &str) -> bool {
    let Some(t) = tree else {
        return false;
    };
    let Ok(entry) = t.get_path(Path::new(rel)) else {
        return false;
    };
    let Ok(blob) = repo.find_blob(entry.id()) else {
        return false;
    };
    (blob.size() as u64) > MAX_DIFF_BYTES
}

pub(crate) fn git_log_impl(
    grants: &Grants,
    workspace_root: &str,
    skip: usize,
    limit: usize,
) -> Result<GitLogResult, String> {
    let (_root, repo) = open_granted_repo(grants, workspace_root)?;
    let clamped_limit = if limit == 0 {
        DEFAULT_LOG_LIMIT
    } else {
        limit.min(MAX_LOG_LIMIT)
    };

    if repo.head().is_err() {
        return Ok(GitLogResult {
            commits: Vec::new(),
            has_more: false,
        });
    }

    let mut revwalk = repo
        .revwalk()
        .map_err(|e| format!("create git revwalk: {}", e.message()))?;
    match revwalk.push_head() {
        Ok(()) => {}
        Err(e) if e.code() == ErrorCode::UnbornBranch || e.code() == ErrorCode::NotFound => {
            return Ok(GitLogResult {
                commits: Vec::new(),
                has_more: false,
            });
        }
        Err(e) => return Err(format!("walk git history: {}", e.message())),
    }
    let _ = revwalk.set_sorting(git2::Sort::TIME | git2::Sort::TOPOLOGICAL);

    let mut oids = Vec::with_capacity(clamped_limit + 1);
    for oid_res in revwalk.skip(skip).take(clamped_limit + 1) {
        let oid = oid_res.map_err(|e| format!("read commit oid: {}", e.message()))?;
        oids.push(oid);
    }

    let has_more = oids.len() > clamped_limit;
    oids.truncate(clamped_limit);

    let mut commits = Vec::with_capacity(oids.len());
    for oid in oids {
        let commit = repo
            .find_commit(oid)
            .map_err(|e| format!("load commit {oid}: {}", e.message()))?;
        let title = commit
            .summary()
            .ok()
            .flatten()
            .unwrap_or("")
            .trim()
            .to_string();
        let body = commit
            .body()
            .ok()
            .flatten()
            .unwrap_or("")
            .trim()
            .to_string();
        let author = commit.author().name().unwrap_or("").to_string();
        let timestamp = commit.time().seconds();

        let files_changed = match commit.tree() {
            Ok(commit_tree) => {
                let parent_tree = commit.parent(0).ok().and_then(|p| p.tree().ok());
                repo.diff_tree_to_tree(parent_tree.as_ref(), Some(&commit_tree), None)
                    .map(|d| d.deltas().len())
                    .unwrap_or(0)
            }
            Err(_) => 0,
        };

        commits.push(GitLogEntry {
            sha: oid.to_string(),
            short_sha: short_oid(oid),
            title,
            body,
            author,
            timestamp,
            files_changed,
        });
    }

    Ok(GitLogResult { commits, has_more })
}

pub(crate) fn git_commit_diff_impl(
    grants: &Grants,
    workspace_root: &str,
    sha: &str,
    rel_path: Option<&str>,
) -> Result<GitCommitDiffResult, String> {
    let (_root, repo) = open_granted_repo(grants, workspace_root)?;
    let clean_sha = validate_commit_sha(sha)?;
    let obj = repo
        .revparse_single(&clean_sha)
        .map_err(|e| format!("commit '{clean_sha}' not found: {}", e.message()))?;
    let commit = obj
        .peel_to_commit()
        .map_err(|e| format!("resolve commit '{clean_sha}': {}", e.message()))?;

    let commit_sha = commit.id().to_string();
    let commit_short = short_oid(commit.id());
    let title = commit
        .summary()
        .ok()
        .flatten()
        .unwrap_or("")
        .trim()
        .to_string();
    let body = commit
        .body()
        .ok()
        .flatten()
        .unwrap_or("")
        .trim()
        .to_string();
    let author = commit.author().name().unwrap_or("").to_string();
    let timestamp = commit.time().seconds();

    let commit_tree = commit
        .tree()
        .map_err(|e| format!("read commit tree: {}", e.message()))?;
    let parent_commit = commit.parent(0).ok();
    let parent_short = parent_commit.as_ref().map(|p| short_oid(p.id()));
    let parent_tree = parent_commit.as_ref().and_then(|p| p.tree().ok());

    let mut summary_diff = repo
        .diff_tree_to_tree(parent_tree.as_ref(), Some(&commit_tree), None)
        .map_err(|e| format!("diff commit {commit_short}: {}", e.message()))?;
    let mut find_opts = DiffFindOptions::new();
    find_opts.renames(true);
    let _ = summary_diff.find_similar(Some(&mut find_opts));

    let files_cell: RefCell<Vec<GitCommitFileEntry>> = RefCell::new(Vec::new());
    let index_by_path: RefCell<HashMap<String, usize>> = RefCell::new(HashMap::new());

    let _ = summary_diff.foreach(
        &mut |delta, _| {
            let new_path = delta
                .new_file()
                .path()
                .and_then(|p| p.to_str())
                .map(str::to_string);
            let old_path = delta
                .old_file()
                .path()
                .and_then(|p| p.to_str())
                .map(str::to_string);
            let Some(path) = new_path.clone().or_else(|| old_path.clone()) else {
                return true;
            };
            let code = delta_status_code(delta.status()).to_string();
            let rename_old = if delta.status() == git2::Delta::Renamed {
                old_path
            } else {
                None
            };
            let mut files = files_cell.borrow_mut();
            let idx = files.len();
            files.push(GitCommitFileEntry {
                path: path.clone(),
                code,
                old_path: rename_old,
                added: 0,
                deleted: 0,
            });
            index_by_path.borrow_mut().insert(path, idx);
            true
        },
        None,
        None,
        Some(&mut |delta, _hunk, line| {
            let key = delta
                .new_file()
                .path()
                .or_else(|| delta.old_file().path())
                .and_then(|p| p.to_str());
            let Some(path) = key else {
                return true;
            };
            if let Some(&idx) = index_by_path.borrow().get(path) {
                let mut files = files_cell.borrow_mut();
                match line.origin() {
                    '+' => files[idx].added += 1,
                    '-' => files[idx].deleted += 1,
                    _ => {}
                }
            }
            true
        }),
    );

    let mut files = files_cell.into_inner();
    files.sort_by(|a, b| a.path.cmp(&b.path));

    let requested_path = match rel_path.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(validate_rel_path(raw)?),
        None => files.first().map(|f| f.path.clone()),
    };

    let selected_file = if let Some(target_rel) = requested_path {
        let old_label = parent_short.clone().unwrap_or_else(|| "Empty".to_string());
        let new_label = commit_short.clone();

        if blob_exceeds_limit(&repo, parent_tree.as_ref(), &target_rel)
            || blob_exceeds_limit(&repo, Some(&commit_tree), &target_rel)
        {
            Some(GitFileDiffResult {
                path: target_rel,
                staged: false,
                status: "M".to_string(),
                is_binary: false,
                is_too_large: true,
                added: 0,
                deleted: 0,
                head_short: Some(commit_short.clone()),
                old_label,
                new_label,
                hunks: Vec::new(),
            })
        } else {
            let mut diff_opts = DiffOptions::new();
            diff_opts
                .pathspec(&target_rel)
                .map_err(|e| format!("configure commit diff pathspec: {}", e.message()))?
                .disable_pathspec_match(true)
                .context_lines(3);
            let file_diff = repo
                .diff_tree_to_tree(
                    parent_tree.as_ref(),
                    Some(&commit_tree),
                    Some(&mut diff_opts),
                )
                .map_err(|e| format!("compute commit diff for {target_rel}: {}", e.message()))?;
            let out = collect_diff_hunks(&file_diff);
            Some(GitFileDiffResult {
                path: target_rel,
                staged: false,
                status: out.status_code,
                is_binary: out.is_binary,
                is_too_large: out.is_too_large,
                added: out.added,
                deleted: out.deleted,
                head_short: Some(commit_short.clone()),
                old_label,
                new_label,
                hunks: out.hunks,
            })
        }
    } else {
        None
    };

    Ok(GitCommitDiffResult {
        sha: commit_sha,
        short_sha: commit_short,
        title,
        body,
        author,
        timestamp,
        files,
        selected_file,
    })
}
