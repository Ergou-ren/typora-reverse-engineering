//! Git repository status, staging, committing, branching, remote sync,
//! working-tree diff, `.gitignore` append, and soft commit undo (ADR 0023).

use std::collections::HashSet;
use std::path::Path;

use git2::{
    BranchType, DiffOptions, Direction, ErrorCode, FetchOptions, IndexAddOption, PushOptions,
    Repository, RepositoryInitOptions, Status, StatusOptions,
};

use crate::{atomic_write_bytes, canonicalize_lossy, check_grant, Grants};

use super::{
    build_remote_callbacks, collect_diff_hunks, current_head_meta, is_probably_binary,
    open_granted_repo, short_oid, validate_rel_path, GitBranchInfo, GitCommitSummary, GitDiffHunk,
    GitDiffLine, GitFileDiffResult, GitFileStatus, GitIgnoreAppendResult, GitStatusResult,
    GitSyncResult, GitUndoCommitResult, MAX_DIFF_BYTES, MAX_DIFF_LINES, RECENT_COMMITS_LIMIT,
};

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
    let mut conflicted = Vec::new();
    let mut conflicted_paths: HashSet<String> = HashSet::new();

    // Collect index conflict entries first so every conflicted path is captured reliably.
    if let Ok(index) = repo.index() {
        if index.has_conflicts() {
            if let Ok(conflicts) = index.conflicts() {
                for conflict in conflicts.flatten() {
                    let entry_opt = conflict
                        .our
                        .as_ref()
                        .or(conflict.their.as_ref())
                        .or(conflict.ancestor.as_ref());
                    if let Some(entry) = entry_opt {
                        if let Ok(path_str) = std::str::from_utf8(&entry.path) {
                            let path = path_str.to_string();
                            if conflicted_paths.insert(path.clone()) {
                                conflicted.push(GitFileStatus {
                                    path,
                                    code: "C".to_string(),
                                    old_path: None,
                                });
                            }
                        }
                    }
                }
            }
        }
    }

    for entry in statuses.iter() {
        let st = entry.status();
        let Ok(path) = entry.path().map(str::to_string) else {
            continue;
        };

        if st.contains(Status::CONFLICTED) || conflicted_paths.contains(&path) {
            if conflicted_paths.insert(path.clone()) {
                conflicted.push(GitFileStatus {
                    path,
                    code: "C".to_string(),
                    old_path: None,
                });
            }
            continue;
        }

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
    conflicted.sort_by(|a, b| a.path.cmp(&b.path));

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
        conflicted,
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

    let out = collect_diff_hunks(&diff);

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
