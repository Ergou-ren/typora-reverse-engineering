//! Git stash management (`list` / `save` / `apply` / `pop` / `drop`)
//! backed by `git2` (ADR 0023 Phase 2, Issue #359).

use git2::{ErrorCode, Repository, StashApplyOptions, StashFlags};

use crate::Grants;

use super::{open_granted_repo, short_oid, GitStashEntry};

fn list_stashes_in_repo(repo: &mut Repository) -> Result<Vec<GitStashEntry>, String> {
    let mut entries = Vec::new();
    let res = repo.stash_foreach(|index, name, oid| {
        entries.push(GitStashEntry {
            index,
            sha: oid.to_string(),
            short_sha: short_oid(*oid),
            message: name.to_string(),
        });
        true
    });
    match res {
        Ok(()) => Ok(entries),
        Err(e) if e.code() == ErrorCode::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("list git stashes: {}", e.message())),
    }
}

fn ensure_stash_index(repo: &mut Repository, index: usize) -> Result<(), String> {
    let entries = list_stashes_in_repo(repo)?;
    if index >= entries.len() {
        return Err(format!(
            "stash index {index} out of range (total: {})",
            entries.len()
        ));
    }
    Ok(())
}

pub(crate) fn git_stash_list_impl(
    grants: &Grants,
    workspace_root: &str,
) -> Result<Vec<GitStashEntry>, String> {
    let (_root, mut repo) = open_granted_repo(grants, workspace_root)?;
    list_stashes_in_repo(&mut repo)
}

pub(crate) fn git_stash_save_impl(
    grants: &Grants,
    workspace_root: &str,
    message: Option<&str>,
    include_untracked: bool,
) -> Result<GitStashEntry, String> {
    let (_root, mut repo) = open_granted_repo(grants, workspace_root)?;
    let sig = repo.signature().map_err(|_| {
        "Git user.name or user.email is not configured. Run `git config --global user.name` and `user.email` first.".to_string()
    })?;

    let trimmed_msg = message.map(str::trim).filter(|s| !s.is_empty());
    let flags = if include_untracked {
        Some(StashFlags::INCLUDE_UNTRACKED)
    } else {
        Some(StashFlags::DEFAULT)
    };

    let oid = repo
        .stash_save(&sig, trimmed_msg.unwrap_or("WIP"), flags)
        .map_err(|e| {
            if e.code() == ErrorCode::NotFound {
                "nothing to stash: working tree has no local changes".to_string()
            } else {
                format!("save git stash: {}", e.message())
            }
        })?;

    let entries = list_stashes_in_repo(&mut repo)?;
    if let Some(first) = entries.into_iter().next() {
        return Ok(first);
    }
    Ok(GitStashEntry {
        index: 0,
        sha: oid.to_string(),
        short_sha: short_oid(oid),
        message: trimmed_msg.unwrap_or("WIP").to_string(),
    })
}

pub(crate) fn git_stash_apply_impl(
    grants: &Grants,
    workspace_root: &str,
    index: usize,
) -> Result<(), String> {
    let (_root, mut repo) = open_granted_repo(grants, workspace_root)?;
    ensure_stash_index(&mut repo, index)?;

    let mut opts = StashApplyOptions::new();
    let mut cb = git2::build::CheckoutBuilder::new();
    cb.safe();
    opts.checkout_options(cb);

    repo.stash_apply(index, Some(&mut opts))
        .map_err(|e| format!("apply stash@{{{index}}} failed: {}", e.message()))
}

pub(crate) fn git_stash_pop_impl(
    grants: &Grants,
    workspace_root: &str,
    index: usize,
) -> Result<(), String> {
    let (_root, mut repo) = open_granted_repo(grants, workspace_root)?;
    ensure_stash_index(&mut repo, index)?;

    let mut opts = StashApplyOptions::new();
    let mut cb = git2::build::CheckoutBuilder::new();
    cb.safe();
    opts.checkout_options(cb);

    repo.stash_pop(index, Some(&mut opts))
        .map_err(|e| format!("pop stash@{{{index}}} failed: {}", e.message()))
}

pub(crate) fn git_stash_drop_impl(
    grants: &Grants,
    workspace_root: &str,
    index: usize,
) -> Result<(), String> {
    let (_root, mut repo) = open_granted_repo(grants, workspace_root)?;
    ensure_stash_index(&mut repo, index)?;
    repo.stash_drop(index)
        .map_err(|e| format!("drop stash@{{{index}}} failed: {}", e.message()))
}
