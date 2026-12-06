//! Unsaved-content recovery (ADR 0003): per-document-session snapshot files
//! in the app data directory, guarded by held file locks so orphaned
//! snapshots can be detected after a crash or unclean exit.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::{atomic_write_bytes, canonicalize_lossy, check_grant, Grants};

pub struct RecoveryState {
    dir: PathBuf,
    sessions: Mutex<HashMap<String, File>>,
    /// Canonical path -> fingerprint of the disk version edits are based on,
    /// recorded at load/save time.
    fingerprints: std::sync::Arc<Mutex<HashMap<PathBuf, Fingerprint>>>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub struct Fingerprint {
    #[serde(rename = "mtimeMs")]
    pub mtime_ms: u64,
    pub size: u64,
    pub hash: String,
}

#[derive(Serialize)]
pub struct OrphanInfo {
    pub id: String,
    pub path: Option<String>,
    pub title: String,
    #[serde(rename = "savedAt")]
    pub saved_at: u64,
    #[serde(rename = "diskChanged")]
    pub disk_changed: bool,
    #[serde(rename = "diskMissing")]
    pub disk_missing: bool,
}

#[derive(Serialize, Deserialize)]
struct Meta {
    version: u32,
    path: Option<String>,
    title: String,
    #[serde(rename = "savedAt")]
    saved_at: u64,
    base: Option<Fingerprint>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

impl RecoveryState {
    pub fn new(dir: PathBuf) -> Self {
        if let Err(e) = std::fs::create_dir_all(&dir) {
            eprintln!("[recovery] cannot create {}: {e}", dir.display());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
        }
        RecoveryState {
            dir,
            sessions: Mutex::new(HashMap::new()),
            fingerprints: std::sync::Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn fingerprints_arc(&self) -> std::sync::Arc<Mutex<HashMap<PathBuf, Fingerprint>>> {
        std::sync::Arc::clone(&self.fingerprints)
    }

    fn md_path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.md"))
    }
    fn json_path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.json"))
    }
    fn lock_path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.lock"))
    }

    /// Records the fingerprint of the disk version a document was loaded
    /// from or saved to. Production code records through the Arc accessor in
    /// detached tasks; this direct form is used by tests.
    #[cfg(test)]
    pub fn record_fingerprint(&self, canonical_path: &Path, fp: Fingerprint) {
        self.fingerprints
            .lock()
            .unwrap()
            .insert(canonical_path.to_path_buf(), fp);
    }

    pub fn lookup_fingerprint(&self, path: &Path) -> Option<Fingerprint> {
        self.fingerprints
            .lock()
            .unwrap()
            .get(&canonicalize_lossy(path))
            .cloned()
    }

    fn create_lock_file(&self, id: &str) -> Result<File, String> {
        let path = self.lock_path(id);
        let mut opts = OpenOptions::new();
        opts.create(true).write(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        opts.open(&path)
            .map_err(|e| format!("open lock {}: {e}", path.display()))
    }
}

/// Fingerprint of a file's current on-disk state.
pub fn fingerprint_file(path: &Path) -> Result<Fingerprint, String> {
    let data = std::fs::read(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    let meta = std::fs::metadata(path).map_err(|e| format!("stat {}: {e}", path.display()))?;
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Ok(fingerprint_bytes(&data, mtime_ms))
}

pub fn fingerprint_bytes(data: &[u8], mtime_ms: u64) -> Fingerprint {
    use sha2::Digest;
    let mut hasher = sha2::Sha256::new();
    hasher.update(data);
    Fingerprint {
        mtime_ms,
        size: data.len() as u64,
        hash: format!("{:x}", hasher.finalize()),
    }
}

fn new_session_id() -> String {
    let mut buf = [0u8; 16];
    getrandom::fill(&mut buf).expect("getrandom failed");
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

#[tauri::command]
pub fn recovery_begin_session(state: tauri::State<'_, RecoveryState>) -> Result<String, String> {
    let id = new_session_id();
    let file = state.create_lock_file(&id)?;
    if file.try_lock().is_err() {
        return Err("fresh session lock unexpectedly held".to_string());
    }
    state.sessions.lock().unwrap().insert(id.clone(), file);
    Ok(id)
}

fn remove_file_quiet(path: &Path) {
    if path.exists() {
        let _ = std::fs::remove_file(path);
    }
}

#[tauri::command]
pub fn recovery_end_session(
    state: tauri::State<'_, RecoveryState>,
    id: String,
) -> Result<(), String> {
    if !valid_id(&id) {
        return Err("invalid session id".to_string());
    }
    // Drop the held lock (unknown ids — e.g. orphans — simply have none).
    state.sessions.lock().unwrap().remove(&id);
    remove_file_quiet(&state.md_path(&id));
    remove_file_quiet(&state.json_path(&id));
    remove_file_quiet(&state.lock_path(&id));
    Ok(())
}

#[tauri::command]
pub fn recovery_delete(state: tauri::State<'_, RecoveryState>, id: String) -> Result<(), String> {
    if !valid_id(&id) {
        return Err("invalid session id".to_string());
    }
    // Snapshot files go, the session lock stays held: the document is clean
    // but the session continues.
    remove_file_quiet(&state.md_path(&id));
    remove_file_quiet(&state.json_path(&id));
    Ok(())
}

async fn write_snapshot(
    state: &RecoveryState,
    grants: &Grants,
    id: &str,
    text: &[u8],
    path: Option<String>,
) -> Result<(), String> {
    if !valid_id(id) {
        return Err("invalid session id".to_string());
    }
    if !state.sessions.lock().unwrap().contains_key(id) {
        return Err("unknown session id".to_string());
    }
    let mut canonical = None;
    if let Some(p) = &path {
        let checked = check_grant(grants, p)?;
        canonical = Some(canonicalize_lossy(&checked));
    }
    let base = canonical.as_ref().and_then(|c| state.lookup_fingerprint(c));
    let title = path
        .as_ref()
        .and_then(|p| {
            Path::new(p)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
        })
        .unwrap_or_else(|| "Untitled".to_string());
    let meta = Meta {
        version: 1,
        path: canonical.as_ref().map(|c| c.to_string_lossy().to_string()),
        title,
        saved_at: now_ms(),
        base,
    };
    let json = serde_json::to_string_pretty(&meta).map_err(|e| format!("meta json: {e}"))?;
    let (md, jp) = (state.md_path(id), state.json_path(id));
    let data = text.to_vec();
    tauri::async_runtime::spawn_blocking(move || {
        // .md first, then .json: the meta file existing implies the body is
        // complete. Both are 0600 from creation.
        atomic_write_bytes(&md, &data, Some(0o600))?;
        atomic_write_bytes(&jp, json.as_bytes(), Some(0o600))?;
        Ok(())
    })
    .await
    .map_err(|e| format!("recovery write task: {e}"))?
}

/// Raw-body transport: the snapshot text is the request body
/// (`application/octet-stream`), metadata travels in headers. JSON-encoding
/// a 10MB document string costs over 100ms of IPC time; raw bytes avoid it
/// (ADR 0003 §2.7).
#[tauri::command]
pub async fn recovery_write(
    request: tauri::ipc::Request<'_>,
    state: tauri::State<'_, RecoveryState>,
    grants: tauri::State<'_, Grants>,
) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected a raw body".to_string());
    };
    let headers = request.headers();
    let header_str = |name: &str| -> Option<String> {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string())
    };
    let id =
        header_str("x-recovery-id").ok_or_else(|| "missing x-recovery-id header".to_string())?;
    let path = match header_str("x-recovery-path") {
        Some(enc) if !enc.is_empty() => {
            Some(crate::percent_decode(&enc).ok_or_else(|| "bad path encoding".to_string())?)
        }
        _ => None,
    };
    write_snapshot(&state, &grants, &id, bytes, path).await
}

#[tauri::command]
pub fn recovery_list_orphaned(
    state: tauri::State<'_, RecoveryState>,
) -> Result<Vec<OrphanInfo>, String> {
    scan_orphaned(&state)
}

fn scan_orphaned(state: &RecoveryState) -> Result<Vec<OrphanInfo>, String> {
    let entries = std::fs::read_dir(&state.dir).map_err(|e| format!("read recovery dir: {e}"))?;
    let mut json_ids: Vec<String> = Vec::new();
    let mut lock_ids: Vec<String> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if let Some(id) = name.strip_suffix(".json") {
            json_ids.push(id.to_string());
        } else if let Some(id) = name.strip_suffix(".lock") {
            lock_ids.push(id.to_string());
        }
    }

    let mut orphans: Vec<OrphanInfo> = Vec::new();
    for id in &json_ids {
        if !valid_id(id) {
            continue;
        }
        // Never list our own live sessions.
        if state.sessions.lock().unwrap().contains_key(id) {
            continue;
        }
        // If the lock can be taken, the process that created it is gone.
        let lock_file = state.create_lock_file(id);
        let orphaned = match lock_file {
            Ok(f) => {
                // Ok means acquired; the lock is released by dropping f here.
                f.try_lock().is_ok()
            }
            Err(_) => false,
        };
        if !orphaned {
            continue;
        }
        let json_raw = match std::fs::read_to_string(state.json_path(id)) {
            Ok(t) => t,
            Err(_) => continue,
        };
        let meta: Meta = match serde_json::from_str(&json_raw) {
            Ok(m) => m,
            Err(_) => continue,
        };
        let mut disk_changed = false;
        let mut disk_missing = false;
        if let Some(p) = &meta.path {
            let cur = Path::new(p);
            if cur.exists() {
                // Compare size+hash only: a touch or a git checkout of
                // identical content must not warn (mtime is informational).
                if let (Some(base), Ok(now)) = (&meta.base, fingerprint_file(cur)) {
                    disk_changed = base.size != now.size || base.hash != now.hash;
                }
            } else {
                disk_missing = true;
            }
        }
        orphans.push(OrphanInfo {
            id: id.clone(),
            path: meta.path,
            title: meta.title,
            saved_at: meta.saved_at,
            disk_changed,
            disk_missing,
        });
    }

    // Lock-only leftovers (no json) whose lock is free: the process died
    // before ever writing a snapshot — clean them up.
    let json_set: std::collections::HashSet<&String> = json_ids.iter().collect();
    for id in &lock_ids {
        if json_set.contains(id) || !valid_id(id) {
            continue;
        }
        if state.sessions.lock().unwrap().contains_key(id) {
            continue;
        }
        if let Ok(f) = state.create_lock_file(id) {
            if f.try_lock().is_ok() {
                drop(f);
                remove_file_quiet(&state.lock_path(id));
            }
        }
    }

    orphans.sort_by_key(|o| std::cmp::Reverse(o.saved_at));
    Ok(orphans)
}

#[derive(Serialize)]
pub struct RecoveryRead {
    pub text: String,
    pub path: Option<String>,
}

#[tauri::command]
pub fn recovery_read(
    state: tauri::State<'_, RecoveryState>,
    grants: tauri::State<'_, Grants>,
    id: String,
) -> Result<RecoveryRead, String> {
    if !valid_id(&id) {
        return Err("invalid session id".to_string());
    }
    let text =
        std::fs::read_to_string(state.md_path(&id)).map_err(|e| format!("read snapshot: {e}"))?;
    let json_raw = std::fs::read_to_string(state.json_path(&id))
        .map_err(|e| format!("read snapshot meta: {e}"))?;
    let meta: Meta = serde_json::from_str(&json_raw).map_err(|e| format!("meta parse: {e}"))?;
    // ADR 0003 §2.5: grant the original path so the recovered document can
    // be saved back to it.
    if let Some(p) = &meta.path {
        grants.grant(Path::new(p));
    }
    Ok(RecoveryRead {
        text,
        path: meta.path,
    })
}

#[tauri::command]
pub async fn confirm_recovery(
    window: tauri::Window,
    title: String,
    saved_at_text: String,
    disk_changed: bool,
) -> Result<String, String> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};
    let mut message = format!(
        "\u{201c}{title}\u{201d} has unsaved changes from {saved_at_text} that were not saved when Workbench last quit."
    );
    if disk_changed {
        message.push_str(
            "\n\nThe file was changed on disk since then. Saving the recovered version will overwrite those changes.",
        );
    }
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .dialog()
        .message(message)
        .parent(&window)
        .buttons(MessageDialogButtons::YesNoCancelCustom(
            "Recover".to_string(),
            "Discard".to_string(),
            "Later".to_string(),
        ))
        .show_with_result(move |result| {
            let _ = tx.send(result);
        });
    let result = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| format!("dialog task: {e}"))?
        .map_err(|_| "dialog closed unexpectedly".to_string())?;
    Ok(match result {
        MessageDialogResult::Custom(s) if s == "Recover" => "recover".to_string(),
        MessageDialogResult::Custom(s) if s == "Discard" => "discard".to_string(),
        MessageDialogResult::Custom(s) if s == "Later" => "later".to_string(),
        // Cancel-like outcomes (escape/close) mean: ask again next time.
        _ => "later".to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(0);

    fn testdir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "wb-recovery-test-{tag}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    fn hexid(n: u8) -> String {
        format!("{n:02x}")
    }

    fn state(dir: &Path) -> RecoveryState {
        RecoveryState::new(dir.to_path_buf())
    }

    fn begin_at(state: &RecoveryState, id: &str) {
        let f = state.create_lock_file(id).unwrap();
        assert!(f.try_lock().is_ok());
        state.sessions.lock().unwrap().insert(id.to_string(), f);
    }

    #[test]
    fn held_lock_not_orphaned_then_orphaned_after_drop() {
        let dir = testdir("orphan");
        let st = state(&dir);
        let id = hexid(1);
        // Simulate a snapshot written by some session.
        std::fs::write(st.md_path(&id), b"hello").unwrap();
        std::fs::write(
            st.json_path(&id),
            r#"{ "version": 1, "path": null, "title": "Untitled", "savedAt": 100, "base": null }"#,
        )
        .unwrap();
        begin_at(&st, &id);
        assert!(
            list_orphaned_in(&st).is_empty(),
            "held lock must not be orphaned"
        );
        drop(st.sessions.lock().unwrap().remove(&id));
        let list = list_orphaned_in(&st);
        assert_eq!(list.len(), 1, "after drop the snapshot is orphaned");
        assert_eq!(list[0].id, id);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn lock_only_leftover_is_cleaned() {
        let dir = testdir("lockonly");
        let st = state(&dir);
        let id = hexid(2);
        std::fs::write(st.lock_path(&id), b"").unwrap();
        assert!(st.lock_path(&id).exists());
        let _ = list_orphaned_in(&st);
        assert!(
            !st.lock_path(&id).exists(),
            "free lock-only leftover removed"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn lock_only_leftover_kept_when_held() {
        let dir = testdir("lockheld");
        let st = state(&dir);
        let id = hexid(3);
        begin_at(&st, &id);
        let _ = list_orphaned_in(&st);
        assert!(st.lock_path(&id).exists(), "held lock file must stay");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn snapshot_files_are_0600() {
        use std::os::unix::fs::PermissionsExt;
        let dir = testdir("perms");
        let st = state(&dir);
        let id = hexid(4);
        begin_at(&st, &id);
        write_snapshot(&st, &id, "content", None).unwrap();
        for ext in ["md", "json"] {
            let p = st.dir.join(format!("{id}.{ext}"));
            let mode = std::fs::metadata(&p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "{ext} mode");
        }
        let lmode = std::fs::metadata(st.lock_path(&id))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(lmode, 0o600, "lock mode");
        let dmode = std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777;
        assert_eq!(dmode, 0o700, "dir mode");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn delete_keeps_lock_end_removes_all() {
        let dir = testdir("delete");
        let st = state(&dir);
        let id = hexid(5);
        begin_at(&st, &id);
        write_snapshot(&st, &id, "x", None).unwrap();
        remove_file_quiet(&st.md_path(&id));
        remove_file_quiet(&st.json_path(&id));
        assert!(st.lock_path(&id).exists(), "delete keeps the lock");
        // end_session equivalent
        st.sessions.lock().unwrap().remove(&id);
        remove_file_quiet(&st.md_path(&id));
        remove_file_quiet(&st.json_path(&id));
        remove_file_quiet(&st.lock_path(&id));
        assert!(!st.lock_path(&id).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn disk_changed_detects_external_modification() {
        let dir = testdir("diskchg");
        let st = state(&dir);
        // a "user file" the snapshot is based on
        let docdir = testdir("userdoc");
        std::fs::create_dir_all(&docdir).unwrap();
        let doc = docdir.join("a.md");
        std::fs::write(&doc, b"original").unwrap();
        let fp = fingerprint_file(&doc).unwrap();
        st.record_fingerprint(&canonicalize_lossy(&doc), fp.clone());
        let id = hexid(6);
        std::fs::write(st.md_path(&id), b"edited").unwrap();
        let meta = Meta {
            version: 1,
            path: Some(canonicalize_lossy(&doc).to_string_lossy().to_string()),
            title: "a.md".to_string(),
            saved_at: 1,
            base: Some(fp),
        };
        std::fs::write(st.json_path(&id), serde_json::to_string(&meta).unwrap()).unwrap();
        // before external modification: not changed
        assert!(!list_orphaned_in(&st)[0].disk_changed);
        // touch-only: same content rewritten — must NOT flag
        std::fs::write(&doc, b"original").unwrap();
        assert!(
            !list_orphaned_in(&st)[0].disk_changed,
            "touch-only rewrite of identical content must not flag diskChanged"
        );
        // modify externally
        std::fs::write(&doc, b"original plus more").unwrap();
        assert!(
            list_orphaned_in(&st)[0].disk_changed,
            "external edit must flag diskChanged"
        );
        // missing file
        std::fs::remove_file(&doc).unwrap();
        assert!(list_orphaned_in(&st)[0].disk_missing);
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&docdir);
    }

    #[test]
    fn json_written_after_md_implies_complete_body() {
        // Ordering is structural in recovery_write; here we assert the scan
        // skips a json whose contents are corrupt rather than panicking.
        let dir = testdir("corrupt");
        let st = state(&dir);
        let id = hexid(7);
        std::fs::write(st.md_path(&id), b"x").unwrap();
        std::fs::write(st.json_path(&id), b"not json").unwrap();
        assert!(list_orphaned_in(&st).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn list_orphaned_in(st: &RecoveryState) -> Vec<OrphanInfo> {
        scan_orphaned(st).unwrap()
    }

    fn write_snapshot(
        st: &RecoveryState,
        id: &str,
        text: &str,
        path: Option<String>,
    ) -> Result<(), String> {
        let meta = Meta {
            version: 1,
            path,
            title: "Untitled".to_string(),
            saved_at: now_ms(),
            base: None,
        };
        let json = serde_json::to_string(&meta).unwrap();
        crate::atomic_write_bytes(&st.md_path(id), text.as_bytes(), Some(0o600))?;
        crate::atomic_write_bytes(&st.json_path(id), json.as_bytes(), Some(0o600))?;
        Ok(())
    }
}
