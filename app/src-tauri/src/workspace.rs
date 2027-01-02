//! Workspace support: directory grants, directory listing for the file
//! tree, filesystem watching (workspace + open documents), and
//! external-change classification against the recorded fingerprints.
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use crate::recovery::{self, RecoveryState};
use crate::{canonicalize_lossy, check_grant, Grants};

/// Textual normalization of `.` / `..` components (no filesystem access).
/// Applied after canonicalize_lossy so paths that do not exist — and
/// therefore skipped full canonicalization — can never smuggle a `..`
/// past the component-wise `starts_with` containment check.
pub fn normalize_components(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for c in path.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                // Keep leading `..` of relative paths; pop otherwise.
                if !out.pop() {
                    out.push("..");
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// True when `canon` is inside (or equal to) any granted path. Both sides
/// must already be canonical + textually normalized.
pub fn contained_in(granted: &Path, canon: &Path) -> bool {
    canon.starts_with(granted)
}

pub fn granted_contains_iter<'a>(mut it: impl Iterator<Item = &'a PathBuf>, canon: &Path) -> bool {
    it.any(|g| contained_in(g, canon))
}

// ---------- list_dir ----------

#[derive(Serialize, Clone)]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    #[serde(rename = "isDir")]
    pub is_dir: bool,
}

fn list_dir_impl(path: &Path, extensions: &[String]) -> Result<Vec<DirEntry>, String> {
    let rd = std::fs::read_dir(path).map_err(|e| format!("list {}: {e}", path.display()))?;
    let mut dirs: Vec<DirEntry> = Vec::new();
    let mut files: Vec<DirEntry> = Vec::new();
    for entry in rd {
        let entry = entry.map_err(|e| format!("list {}: {e}", path.display()))?;
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let p = entry.path();
        let is_dir = entry
            .file_type()
            .map(|t| t.is_dir())
            .unwrap_or_else(|_| p.is_dir());
        if is_dir {
            if name == "node_modules" {
                continue;
            }
            dirs.push(DirEntry {
                name,
                path: p.to_string_lossy().to_string(),
                is_dir: true,
            });
        } else {
            let ext = p
                .extension()
                .map(|e| e.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            if extensions.iter().any(|x| x == &ext) {
                files.push(DirEntry {
                    name,
                    path: p.to_string_lossy().to_string(),
                    is_dir: false,
                });
            }
        }
    }
    let key = |e: &DirEntry| e.name.to_lowercase();
    dirs.sort_by_key(|e| key(e));
    files.sort_by_key(|e| key(e));
    dirs.extend(files);
    Ok(dirs)
}

#[tauri::command]
pub async fn list_dir(
    grants: tauri::State<'_, Grants>,
    path: String,
    extensions: Vec<String>,
) -> Result<Vec<DirEntry>, String> {
    let p = check_grant(&grants, &path)?;
    tauri::async_runtime::spawn_blocking(move || list_dir_impl(&p, &extensions))
        .await
        .map_err(|e| format!("list task: {e}"))?
}

// ---------- external-change classification ----------

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct DiskChangeDetail {
    /// `"unchanged" | "changed" | "deleted"`
    pub status: String,
    /// Content fingerprint `"<size>:<sha256>"` of the current file on disk
    /// (`None` when `status == "deleted"`). Used to bind "Keep mine" to the
    /// exact external disk version the user acknowledged (Issue #222).
    pub fingerprint: Option<String>,
}

/// Compares the file on disk with the fingerprint recorded when we last
/// read or wrote it. Our own atomic saves update the fingerprint, so they
/// always classify as 'unchanged'. No recorded fingerprint ⇒ 'changed'
/// (conservative: the user decides). Enforces `check_grant` before touching
/// the filesystem (AGENTS.md / development-guide.md §4.5).
#[tauri::command]
pub async fn check_disk_change(
    grants: tauri::State<'_, Grants>,
    recovery: tauri::State<'_, RecoveryState>,
    path: String,
) -> Result<String, String> {
    let p = check_grant(&grants, &path)?;
    let canon = normalize_components(&canonicalize_lossy(&p));
    // The fingerprint lookup is a quick mutex read — do it before the
    // blocking task so no State reference escapes into it.
    let base = recovery.lookup_fingerprint(&canon);
    tauri::async_runtime::spawn_blocking(move || classify_disk(&p, base.as_ref()))
        .await
        .map_err(|e| format!("check task: {e}"))?
}

/// Richer external-change probe returning both status and content fingerprint
/// so the frontend can bind "Keep mine" to a specific disk revision and fail
/// closed on read/permission errors (Issue #222). Enforces `check_grant`
/// before touching the filesystem.
#[tauri::command]
pub async fn check_disk_change_detail(
    grants: tauri::State<'_, Grants>,
    recovery: tauri::State<'_, RecoveryState>,
    path: String,
) -> Result<DiskChangeDetail, String> {
    let p = check_grant(&grants, &path)?;
    let canon = normalize_components(&canonicalize_lossy(&p));
    let base = recovery.lookup_fingerprint(&canon);
    tauri::async_runtime::spawn_blocking(move || classify_disk_detail(&p, base.as_ref()))
        .await
        .map_err(|e| format!("check task: {e}"))?
}

#[cfg(test)]
fn check_disk_change_detail_granted(
    grants: &Grants,
    recovery: &RecoveryState,
    path: &str,
) -> Result<DiskChangeDetail, String> {
    let p = check_grant(grants, path)?;
    let canon = normalize_components(&canonicalize_lossy(&p));
    let base = recovery.lookup_fingerprint(&canon);
    classify_disk_detail(&p, base.as_ref())
}

/// Pure classification with content fingerprint: does the file on disk match
/// the recorded base? Uses `std::fs::metadata` instead of `Path::exists` so
/// permission errors fail closed instead of silently looking like `"deleted"`.
/// No recorded base ⇒ `"changed"` (conservative — the user decides).
pub fn classify_disk_detail(
    path: &Path,
    base: Option<&recovery::Fingerprint>,
) -> Result<DiskChangeDetail, String> {
    match std::fs::metadata(path) {
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(DiskChangeDetail {
                status: "deleted".to_string(),
                fingerprint: None,
            });
        }
        Err(e) => return Err(format!("stat {}: {e}", path.display())),
    }
    let fp = recovery::fingerprint_file(path)?;
    let unchanged = match base {
        Some(b) => b.size == fp.size && b.hash == fp.hash,
        None => false,
    };
    Ok(DiskChangeDetail {
        status: if unchanged { "unchanged" } else { "changed" }.to_string(),
        fingerprint: Some(format!("{}:{}", fp.size, fp.hash)),
    })
}

/// Pure classification: does the file on disk match the recorded base?
/// No recorded base ⇒ "changed" (conservative — the user decides).
pub fn classify_disk(path: &Path, base: Option<&recovery::Fingerprint>) -> Result<String, String> {
    classify_disk_detail(path, base).map(|d| d.status)
}

/// Pure path canonicalization for the frontend (symlink resolution,
/// `..` normalization): keeps tree/card/event paths comparable.
#[tauri::command]
pub async fn canonicalize_path(path: String) -> Result<String, String> {
    let canon = normalize_components(&canonicalize_lossy(std::path::Path::new(&path)));
    Ok(canon.to_string_lossy().to_string())
}

// ---------- watcher ----------

/// Opaque watcher state (ADR 0004 §2.5 — watchers live in Rust). One
/// recursive workspace watcher (replaced on each open) plus one
/// non-recursive watcher per open document path.
pub struct WatcherState {
    inner: Mutex<WatcherInner>,
    workspace_dir: Arc<Mutex<Option<PathBuf>>>,
}

struct WatcherInner {
    workspace: Option<notify::RecommendedWatcher>,
    files: std::collections::HashMap<PathBuf, (notify::RecommendedWatcher, usize)>,
    debounce_tx: Option<std::sync::mpsc::Sender<(PathBuf, String)>>,
}

impl Default for WatcherState {
    fn default() -> Self {
        Self::new()
    }
}

impl WatcherState {
    pub fn new() -> Self {
        WatcherState {
            inner: Mutex::new(WatcherInner {
                workspace: None,
                files: std::collections::HashMap::new(),
                debounce_tx: None,
            }),
            workspace_dir: Arc::new(Mutex::new(None)),
        }
    }
}

fn classify_kind(kind: &notify::EventKind) -> &'static str {
    use notify::EventKind::*;
    match kind {
        Create(_) => "create",
        Remove(_) => "remove",
        Modify(_) => "modify",
        _ => "other",
    }
}

const WATCHER_QUIET_WINDOW: std::time::Duration = std::time::Duration::from_millis(150);
const WATCHER_MAX_WAIT: std::time::Duration = std::time::Duration::from_millis(600);
const WATCHER_TRY_RECV_DRAIN_CAP: usize = 4096;

/// Returns true for high-churn noise paths (Git objects/logs/locks, build/package
/// artifacts, OS/editor swap files) that should not trigger full tree/Git refresh storms,
/// while preserving lightweight Git state signals (`.git/HEAD`, `.git/index`, `.git/refs/*`,
/// merge/rebase heads).
pub(crate) fn should_ignore_watcher_path(path: &Path) -> bool {
    let comps: Vec<String> = path
        .components()
        .filter_map(|c| match c {
            std::path::Component::Normal(os) => Some(os.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();

    if let Some(git_idx) = comps.iter().position(|c| c == ".git") {
        let rest = &comps[git_idx + 1..];
        if rest.is_empty() {
            return false;
        }
        if let Some(last) = rest.last() {
            if last.ends_with(".lock") {
                return true;
            }
        }
        let first = rest[0].as_str();
        let is_git_signal = matches!(
            first,
            "HEAD"
                | "index"
                | "refs"
                | "packed-refs"
                | "MERGE_HEAD"
                | "REBASE_HEAD"
                | "CHERRY_PICK_HEAD"
                | "ORIG_HEAD"
                | "FETCH_HEAD"
        );
        return !is_git_signal;
    }

    for comp in &comps {
        if matches!(
            comp.as_str(),
            "node_modules"
                | "target"
                | ".next"
                | ".nuxt"
                | ".turbo"
                | ".cache"
                | ".parcel-cache"
                | ".pytest_cache"
                | "__pycache__"
                | ".venv"
        ) {
            return true;
        }
    }

    if let Some(file_name) = comps.last() {
        let lower = file_name.to_ascii_lowercase();
        if matches!(lower.as_str(), ".ds_store" | "thumbs.db" | "desktop.ini")
            || lower.ends_with(".swp")
            || lower.ends_with(".swo")
            || lower.ends_with(".swx")
            || lower.ends_with('~')
        {
            return true;
        }
    }

    false
}

fn merge_event_kind(existing: &str, incoming: &str) -> String {
    if incoming == "other" {
        return existing.to_string();
    }
    if existing == "other" {
        return incoming.to_string();
    }
    incoming.to_string()
}

#[derive(Debug, Default, PartialEq, Eq)]
struct CoalescedWatcherBatch {
    paths: Vec<String>,
    kinds: Vec<String>,
    md_paths: Vec<PathBuf>,
}

impl CoalescedWatcherBatch {
    fn is_empty(&self) -> bool {
        self.paths.is_empty()
    }
}

fn coalesce_watcher_batch(
    events: impl IntoIterator<Item = (PathBuf, String)>,
) -> CoalescedWatcherBatch {
    let mut by_path: std::collections::BTreeMap<PathBuf, String> =
        std::collections::BTreeMap::new();
    for (p, k) in events {
        if should_ignore_watcher_path(&p) {
            continue;
        }
        by_path
            .entry(p)
            .and_modify(|prev| *prev = merge_event_kind(prev, &k))
            .or_insert(k);
    }

    let mut paths = Vec::with_capacity(by_path.len());
    let mut kinds = Vec::with_capacity(by_path.len());
    let mut md_paths = Vec::new();
    for (p, k) in by_path {
        if crate::metadata::md_index::is_markdown_path(&p) {
            md_paths.push(p.clone());
        }
        paths.push(p.to_string_lossy().to_string());
        kinds.push(k);
    }

    CoalescedWatcherBatch {
        paths,
        kinds,
        md_paths,
    }
}

/// Blocks for the first raw watcher event, then drains incoming events using
/// trailing debounce (`quiet_window`) bounded by `max_wait` so burst writes
/// coalesce cleanly without starving UI updates.
fn drain_debounced_batch(
    rx: &std::sync::mpsc::Receiver<(PathBuf, String)>,
    quiet_window: std::time::Duration,
    max_wait: std::time::Duration,
) -> Option<CoalescedWatcherBatch> {
    let first = rx.recv().ok()?;
    let mut pending = vec![first];
    let first_at = std::time::Instant::now();
    let max_deadline = first_at + max_wait;
    let mut quiet_deadline = (first_at + quiet_window).min(max_deadline);

    loop {
        let now = std::time::Instant::now();
        if now >= quiet_deadline {
            break;
        }
        match rx.recv_timeout(quiet_deadline - now) {
            Ok(ev) => {
                pending.push(ev);
                quiet_deadline = (std::time::Instant::now() + quiet_window).min(max_deadline);
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => break,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }

    // Drain any already-queued events up to a safe cap so burst spikes stay coalesced.
    for _ in 0..WATCHER_TRY_RECV_DRAIN_CAP {
        match rx.try_recv() {
            Ok(ev) => pending.push(ev),
            Err(_) => break,
        }
    }

    Some(coalesce_watcher_batch(pending))
}

/// Starts (once) the debounce pump: raw events pour into a channel; after
/// `WATCHER_QUIET_WINDOW` of quiet (or at most `WATCHER_MAX_WAIT` during
/// sustained bursts) the batch is deduplicated, merged, and emitted once.
fn ensure_debounce_pump(app: &tauri::AppHandle, state: &WatcherState) {
    use tauri::{Emitter, Manager};
    let mut guard = state.inner.lock().unwrap();
    if guard.debounce_tx.is_some() {
        return;
    }
    let (tx, rx) = std::sync::mpsc::channel::<(PathBuf, String)>();
    guard.debounce_tx = Some(tx);
    let handle = app.clone();
    let ws_dir_shared = Arc::clone(&state.workspace_dir);
    std::thread::spawn(move || {
        while let Some(batch) = drain_debounced_batch(&rx, WATCHER_QUIET_WINDOW, WATCHER_MAX_WAIT) {
            if batch.is_empty() {
                continue;
            }
            let _ = handle.emit(
                "fs-changed",
                serde_json::json!({ "paths": batch.paths, "kinds": batch.kinds }),
            );

            // Single-file incremental refresh of the v0.8 derived Markdown index
            // for each unique `.md` file inside the watched workspace (sorted order).
            if !batch.md_paths.is_empty() {
                let ws_dir_opt = ws_dir_shared.lock().unwrap().clone();
                if let (Some(ws_dir), Some(meta)) = (
                    ws_dir_opt,
                    handle.try_state::<crate::metadata::MetadataState>(),
                ) {
                    let ws_canon = normalize_components(&canonicalize_lossy(&ws_dir));
                    let mut any_changed = false;
                    for mp in batch.md_paths {
                        if mp.starts_with(&ws_canon)
                            && meta
                                .refresh_markdown_file_for_watcher(&ws_canon, &mp)
                                .unwrap_or(false)
                        {
                            any_changed = true;
                        }
                    }
                    if any_changed {
                        let ws_key = crate::metadata::md_index::normalize_path_key(&ws_canon);
                        let _ = handle.emit(
                            crate::metadata::EVENT_MD_INDEX_UPDATED,
                            serde_json::json!({ "workspaceRoot": ws_key }),
                        );
                    }
                }
            }
        }
    });
}

fn make_watcher(
    tx: std::sync::mpsc::Sender<(PathBuf, String)>,
) -> Result<notify::RecommendedWatcher, String> {
    let tx2 = tx.clone();
    notify::recommended_watcher(move |res: Result<notify::Event, notify::Error>| {
        if let Ok(ev) = res {
            let kind = classify_kind(&ev.kind);
            for p in ev.paths {
                // Filter obvious build/object storm paths before canonicalization & channel send.
                if should_ignore_watcher_path(&p) {
                    continue;
                }
                // FSEvents reports realpaths while users type symlinked
                // paths (/tmp → /private/tmp) — canonicalize so frontend
                // comparisons are consistent. Deletions still resolve
                // through the parent directory.
                let canon = normalize_components(&canonicalize_lossy(&p));
                if should_ignore_watcher_path(&canon) {
                    continue;
                }
                let _ = tx2.send((canon, kind.to_string()));
            }
        }
    })
    .map_err(|e| format!("watcher: {e}"))
}

#[tauri::command]
pub async fn watch_workspace(
    app: tauri::AppHandle,
    grants: tauri::State<'_, Grants>,
    state: tauri::State<'_, WatcherState>,
    dir: String,
) -> Result<(), String> {
    use notify::Watcher;
    let p = check_grant(&grants, &dir)?;
    ensure_debounce_pump(&app, &state);
    let tx = state.inner.lock().unwrap().debounce_tx.clone().unwrap();
    let mut watcher = make_watcher(tx)?;
    watcher
        .watch(&p, notify::RecursiveMode::Recursive)
        .map_err(|e| format!("watch {}: {e}", p.display()))?;
    let mut guard = state.inner.lock().unwrap();
    guard.workspace = Some(watcher); // dropping the old one un-watches
    *state.workspace_dir.lock().unwrap() = Some(p);
    Ok(())
}

#[tauri::command]
pub async fn watch_file(
    app: tauri::AppHandle,
    grants: tauri::State<'_, Grants>,
    state: tauri::State<'_, WatcherState>,
    path: String,
) -> Result<(), String> {
    let p = check_grant(&grants, &path)?;
    use notify::Watcher;
    let canon = normalize_components(&canonicalize_lossy(&p));
    ensure_debounce_pump(&app, &state);
    {
        let mut guard = state.inner.lock().unwrap();
        // Refcounted: several cards can share one file (or one parent
        // directory); closing one card must not unwatch another's file.
        if let Some(entry) = guard.files.get_mut(&canon) {
            entry.1 += 1;
            return Ok(());
        }
    }
    let tx = state.inner.lock().unwrap().debounce_tx.clone().unwrap();
    let mut watcher = make_watcher(tx)?;
    // Watch the parent directory non-recursively: watching the file itself
    // breaks when atomic saves rename a fresh file over it (the inode the
    // watcher attached to is gone). The frontend filters by path.
    let dir = p
        .parent()
        .map(|x| x.to_path_buf())
        .unwrap_or_else(|| p.clone());
    watcher
        .watch(&dir, notify::RecursiveMode::NonRecursive)
        .map_err(|e| format!("watch {}: {e}", dir.display()))?;
    state
        .inner
        .lock()
        .unwrap()
        .files
        .insert(canon, (watcher, 1));
    Ok(())
}

#[tauri::command]
pub async fn unwatch_file(
    state: tauri::State<'_, WatcherState>,
    path: String,
) -> Result<(), String> {
    let canon = normalize_components(&canonicalize_lossy(Path::new(&path)));
    // Refcounted: only the last unwatch drops the watcher.
    let mut guard = state.inner.lock().unwrap();
    if let Some(entry) = guard.files.get_mut(&canon) {
        if entry.1 > 1 {
            entry.1 -= 1;
        } else {
            guard.files.remove(&canon);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn tmpdir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "wb-ws-test-{}-{}",
            std::process::id(),
            crate::TMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        // macOS tempdir is a symlink (/var → /private/var): tests compare
        // canonicalized paths, so start from the real one.
        canonicalize_lossy(&dir)
    }

    #[test]
    fn grant_containment_inside_and_sibling() {
        let root = tmpdir();
        let granted = root.join("ws");
        std::fs::create_dir_all(&granted).unwrap();
        let inside = granted.join("sub/file.md");
        let canon = normalize_components(&canonicalize_lossy(&inside));
        let mut set = HashSet::new();
        set.insert(canonicalize_lossy(&granted));
        assert!(granted_contains_iter(set.iter(), &canon));
        // sibling directory is not inside
        let sib = root.join("other/file.md");
        let scanon = normalize_components(&canonicalize_lossy(&sib));
        assert!(!granted_contains_iter(set.iter(), &scanon));
    }

    #[test]
    fn grant_containment_dotdot_escape_rejected() {
        let root = tmpdir();
        let granted = root.join("ws");
        std::fs::create_dir_all(&granted).unwrap();
        // textual ../ escape attempt on a not-yet-existing file
        let evil = granted.join("sub/../../outside.md");
        let canon = normalize_components(&canonicalize_lossy(&evil));
        let mut set = HashSet::new();
        set.insert(canonicalize_lossy(&granted));
        assert!(!granted_contains_iter(set.iter(), &canon));
        // sanity: normalized path really leaves the directory
        assert!(canon.ends_with("outside.md"));
        assert!(!canon.starts_with(canonicalize_lossy(&granted)));
    }

    #[test]
    fn grant_containment_symlink_escape_rejected() {
        let root = tmpdir();
        let granted = root.join("ws");
        let outside = root.join("outside");
        std::fs::create_dir_all(&granted).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("secret.md"), "x").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, granted.join("link")).unwrap();
            let through = granted.join("link/secret.md");
            // canonicalize resolves the symlink → outside the granted dir
            let canon = normalize_components(&canonicalize_lossy(&through));
            let mut set = HashSet::new();
            set.insert(canonicalize_lossy(&granted));
            assert!(!granted_contains_iter(set.iter(), &canon));
        }
    }

    #[test]
    fn list_dir_filters_and_sorts() {
        let root = tmpdir();
        std::fs::create_dir_all(root.join("Zeta")).unwrap();
        std::fs::create_dir_all(root.join("alpha")).unwrap();
        std::fs::create_dir_all(root.join("node_modules")).unwrap();
        std::fs::create_dir_all(root.join(".hidden")).unwrap();
        std::fs::write(root.join("b.md"), "x").unwrap();
        std::fs::write(root.join("A.markdown"), "x").unwrap();
        std::fs::write(root.join("notes.txt"), "x").unwrap();
        std::fs::write(root.join(".dotfile.md"), "x").unwrap();
        let exts = vec!["md".to_string(), "markdown".to_string()];
        let rows = list_dir_impl(&root, &exts).unwrap();
        let names: Vec<&str> = rows.iter().map(|r| r.name.as_str()).collect();
        // folders first (case-insensitive), then files; txt/dotfiles/node_modules excluded
        assert_eq!(names, vec!["alpha", "Zeta", "A.markdown", "b.md"]);
        assert!(rows[0].is_dir && !rows[2].is_dir);
    }

    #[test]
    fn disk_classification_own_write_external_edit_delete() {
        let root = tmpdir();
        let f = root.join("doc.md");
        std::fs::write(&f, "one").unwrap();
        // fingerprint of the version we "based edits on"
        let base = recovery::fingerprint_file(&f).unwrap();
        // unchanged: same bytes on disk
        assert_eq!(classify_disk(&f, Some(&base)).unwrap(), "unchanged");
        // external edit: different bytes
        std::fs::write(&f, "two").unwrap();
        assert_eq!(classify_disk(&f, Some(&base)).unwrap(), "changed");
        // deletion
        std::fs::remove_file(&f).unwrap();
        assert_eq!(classify_disk(&f, Some(&base)).unwrap(), "deleted");
        // no recorded base ⇒ conservative "changed"
        std::fs::write(&f, "one").unwrap();
        assert_eq!(classify_disk(&f, None).unwrap(), "changed");
    }

    #[test]
    fn disk_classification_detail_fingerprints_v1_v2_recreate_and_unreadable_fail_closed() {
        let root = tmpdir();
        let f = root.join("doc.md");
        std::fs::write(&f, "base").unwrap();
        let base = recovery::fingerprint_file(&f).unwrap();

        let d0 = classify_disk_detail(&f, Some(&base)).unwrap();
        assert_eq!(d0.status, "unchanged");
        assert!(d0.fingerprint.is_some());

        // External v1 vs v2 produce distinct content fingerprints
        std::fs::write(&f, "external v1").unwrap();
        let d1 = classify_disk_detail(&f, Some(&base)).unwrap();
        assert_eq!(d1.status, "changed");
        assert!(d1.fingerprint.is_some());

        std::fs::write(&f, "external v2").unwrap();
        let d2 = classify_disk_detail(&f, Some(&base)).unwrap();
        assert_eq!(d2.status, "changed");
        assert!(d2.fingerprint.is_some());
        assert_ne!(d1.fingerprint, d2.fingerprint);

        // Deletion reports None fingerprint; recreation reports changed + new fingerprint
        std::fs::remove_file(&f).unwrap();
        let d_del = classify_disk_detail(&f, Some(&base)).unwrap();
        assert_eq!(d_del.status, "deleted");
        assert_eq!(d_del.fingerprint, None);

        std::fs::write(&f, "recreated externally").unwrap();
        let d_reborn = classify_disk_detail(&f, Some(&base)).unwrap();
        assert_eq!(d_reborn.status, "changed");
        assert!(d_reborn.fingerprint.is_some());

        // Unreadable file (chmod 0200 in writable dir) MUST return Err (fail-closed)
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o200)).unwrap();
            let unreadable = std::fs::File::open(&f).is_err();
            if unreadable {
                let res = classify_disk_detail(&f, Some(&base));
                assert!(
                    res.is_err(),
                    "unreadable 0200 file must fail closed, got {res:?}"
                );
            }
            std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
    }

    #[test]
    fn check_disk_change_enforces_grants_and_rejects_symlink_escape() {
        let root = tmpdir();
        let granted_dir = root.join("ws");
        let outside_dir = root.join("outside");
        let rec_dir = root.join("rec");
        std::fs::create_dir_all(&granted_dir).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();

        let granted_file = granted_dir.join("note.md");
        let outside_file = outside_dir.join("secret.md");
        let single_granted = root.join("single.md");
        std::fs::write(&granted_file, "v0").unwrap();
        std::fs::write(&outside_file, "top-secret").unwrap();
        std::fs::write(&single_granted, "solo").unwrap();

        let grants = Grants::default();
        grants.grant(&granted_dir);
        grants.grant(&single_granted);
        let recovery = RecoveryState::new(rec_dir);
        let base_fp = recovery::fingerprint_file(&granted_file).unwrap();
        recovery.record_fingerprint(
            &normalize_components(&canonicalize_lossy(&granted_file)),
            base_fp,
        );

        // 1. Unauthorized path is rejected before probing disk.
        let denied =
            check_disk_change_detail_granted(&grants, &recovery, outside_file.to_str().unwrap());
        assert!(denied.is_err());
        assert!(denied.unwrap_err().contains("access denied"));

        // 2. Symlink inside granted dir pointing outside is rejected.
        #[cfg(unix)]
        {
            let escape_link = granted_dir.join("escape.md");
            std::os::unix::fs::symlink(&outside_file, &escape_link).unwrap();
            let sym_denied =
                check_disk_change_detail_granted(&grants, &recovery, escape_link.to_str().unwrap());
            assert!(sym_denied.is_err());
            assert!(sym_denied.unwrap_err().contains("access denied"));
        }

        // 3. Granted file works across unchanged, changed, deleted, and 0200 fail-closed.
        let d0 =
            check_disk_change_detail_granted(&grants, &recovery, granted_file.to_str().unwrap())
                .unwrap();
        assert_eq!(d0.status, "unchanged");
        assert!(d0.fingerprint.is_some());

        std::fs::write(&granted_file, "v1-external").unwrap();
        let d1 =
            check_disk_change_detail_granted(&grants, &recovery, granted_file.to_str().unwrap())
                .unwrap();
        assert_eq!(d1.status, "changed");
        assert_ne!(d1.fingerprint, d0.fingerprint);

        // Deleted individually-granted file still passes grant check and reports "deleted".
        std::fs::remove_file(&single_granted).unwrap();
        let d_solo_del =
            check_disk_change_detail_granted(&grants, &recovery, single_granted.to_str().unwrap())
                .unwrap();
        assert_eq!(d_solo_del.status, "deleted");
        assert_eq!(d_solo_del.fingerprint, None);

        // Deleted file inside granted dir reports "deleted".
        std::fs::remove_file(&granted_file).unwrap();
        let d_del =
            check_disk_change_detail_granted(&grants, &recovery, granted_file.to_str().unwrap())
                .unwrap();
        assert_eq!(d_del.status, "deleted");
        assert_eq!(d_del.fingerprint, None);

        // Recreated unreadable 0200 file inside granted dir fails closed with Err (not access denied).
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::write(&granted_file, "unreadable-external").unwrap();
            std::fs::set_permissions(&granted_file, std::fs::Permissions::from_mode(0o200))
                .unwrap();
            if std::fs::File::open(&granted_file).is_err() {
                let err = check_disk_change_detail_granted(
                    &grants,
                    &recovery,
                    granted_file.to_str().unwrap(),
                );
                assert!(err.is_err());
                assert!(!err.unwrap_err().contains("access denied"));
            }
            std::fs::set_permissions(&granted_file, std::fs::Permissions::from_mode(0o600))
                .unwrap();
        }
    }

    #[test]
    fn normalize_components_resolves_dotdot_textually() {
        let p = Path::new("/a/b/../c");
        assert_eq!(normalize_components(p), PathBuf::from("/a/c"));
        let rel = Path::new("../x");
        assert_eq!(normalize_components(rel), PathBuf::from("../x"));
    }

    #[test]
    fn watcher_noise_filter_drops_object_and_build_storms_while_keeping_git_signals() {
        // Noise paths that must be ignored
        assert!(should_ignore_watcher_path(Path::new(
            "/ws/.git/objects/ab/123456"
        )));
        assert!(should_ignore_watcher_path(Path::new(
            "/ws/.git/logs/refs/heads/main"
        )));
        assert!(should_ignore_watcher_path(Path::new("/ws/.git/index.lock")));
        assert!(should_ignore_watcher_path(Path::new(
            "/ws/node_modules/pkg/index.js"
        )));
        assert!(should_ignore_watcher_path(Path::new(
            "/ws/app/src-tauri/target/debug/workbench"
        )));
        assert!(should_ignore_watcher_path(Path::new("/ws/.DS_Store")));
        assert!(should_ignore_watcher_path(Path::new(
            "/ws/docs/.note.md.swp"
        )));

        // Lightweight Git state signals and real workspace files must be preserved
        assert!(!should_ignore_watcher_path(Path::new("/ws/.git/HEAD")));
        assert!(!should_ignore_watcher_path(Path::new("/ws/.git/index")));
        assert!(!should_ignore_watcher_path(Path::new(
            "/ws/.git/refs/heads/main"
        )));
        assert!(!should_ignore_watcher_path(Path::new(
            "/ws/.git/MERGE_HEAD"
        )));
        assert!(!should_ignore_watcher_path(Path::new("/ws/docs/guide.md")));
        assert!(!should_ignore_watcher_path(Path::new("/ws/src/main.rs")));
    }

    #[test]
    fn coalesce_watcher_batch_deduplicates_burst_events_and_sorts_md_paths() {
        let mut raw = Vec::new();
        // Simulate 120+ burst events: repeated writes, mixed kinds, and noise storms.
        for i in 0..40 {
            raw.push((PathBuf::from("/ws/docs/z.md"), "modify".to_string()));
            raw.push((PathBuf::from("/ws/docs/a.md"), "create".to_string()));
            raw.push((PathBuf::from("/ws/docs/a.md"), "modify".to_string()));
            raw.push((PathBuf::from("/ws/docs/a.md"), "other".to_string()));
            raw.push((
                PathBuf::from(format!("/ws/.git/objects/{i:02x}/deadbeef")),
                "create".to_string(),
            ));
            raw.push((
                PathBuf::from(format!("/ws/node_modules/dep-{i}/index.js")),
                "modify".to_string(),
            ));
        }
        raw.push((PathBuf::from("/ws/.git/HEAD"), "modify".to_string()));
        raw.push((PathBuf::from("/ws/target/debug/app"), "modify".to_string()));

        let batch = coalesce_watcher_batch(raw);
        assert_eq!(
            batch.paths,
            vec!["/ws/.git/HEAD", "/ws/docs/a.md", "/ws/docs/z.md"]
        );
        // Trailing "other" never clobbers the meaningful "modify" kind on a.md.
        assert_eq!(batch.kinds, vec!["modify", "modify", "modify"]);
        assert_eq!(
            batch.md_paths,
            vec![
                PathBuf::from("/ws/docs/a.md"),
                PathBuf::from("/ws/docs/z.md")
            ]
        );
    }

    #[test]
    fn drain_debounced_batch_enforces_max_wait_under_sustained_burst() {
        use std::time::{Duration, Instant};

        let (tx, rx) = std::sync::mpsc::channel::<(PathBuf, String)>();
        let producer = std::thread::spawn(move || {
            // Stream 120 events spaced 4ms apart (~480ms continuous stream, well over quiet_window=40ms).
            for i in 0..120 {
                let p = PathBuf::from(format!("/ws/docs/file-{}.md", i % 5));
                if tx.send((p, "modify".to_string())).is_err() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(4));
            }
        });

        let started = Instant::now();
        let first_batch =
            drain_debounced_batch(&rx, Duration::from_millis(40), Duration::from_millis(90))
                .expect("first debounced batch should flush");
        let elapsed = started.elapsed();

        // Bounded max_wait must flush well before the 480ms stream completes (no starvation)
        // while still coalescing multiple events into a single deduplicated batch.
        assert!(
            elapsed < Duration::from_millis(300),
            "expected max_wait flush without starvation, took {elapsed:?}"
        );
        assert!(!first_batch.is_empty());
        assert!(first_batch.paths.len() <= 5);

        // Drain remaining batches until producer closes channel; total batches must be far fewer than 120.
        let mut batch_count = 1usize;
        while let Some(batch) =
            drain_debounced_batch(&rx, Duration::from_millis(40), Duration::from_millis(90))
        {
            if !batch.is_empty() {
                batch_count += 1;
            }
        }
        producer.join().unwrap();
        assert!(
            batch_count <= 15,
            "120 burst events must coalesce into bounded batches, got {batch_count}"
        );
    }
}
