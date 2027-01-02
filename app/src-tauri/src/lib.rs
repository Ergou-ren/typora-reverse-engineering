mod antigravity;
mod codex;
mod epub;
mod fs_ops;
mod git;
mod import_image;
mod metadata;
mod recovery;
mod search;
mod session;
mod settings;
#[cfg(target_os = "macos")]
mod snapshot;
mod table;
mod terminal;
mod updater;
mod wbepub;
mod wbfile;
mod workspace;

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{Manager, State};

static START: OnceLock<Instant> = OnceLock::new();
static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Default)]
struct MenuFocusState(Mutex<PreferencesFocusState>);

/// Shared state for the on-demand workspace search: the currently running
/// request's cooperative cancel flag (search.rs).
pub struct SearchState {
    pub current: Mutex<Option<(u32, std::sync::Arc<std::sync::atomic::AtomicBool>)>>,
}

/// Paths the user has granted access to (via dialogs or the dev override),
/// canonicalized.
pub struct Grants {
    paths: Mutex<HashSet<PathBuf>>,
}

impl Default for Grants {
    fn default() -> Self {
        Self::new()
    }
}

impl Grants {
    pub fn new() -> Self {
        Grants {
            paths: Mutex::new(HashSet::new()),
        }
    }

    pub(crate) fn grant(&self, path: &Path) {
        let canon = canonicalize_lossy(path);
        self.paths.lock().unwrap().insert(canon);
    }

    #[allow(dead_code)]
    pub(crate) fn is_granted_pub(&self, path: &Path) -> bool {
        self.is_granted(path)
    }

    /// True when `canon` (already canonicalized) is a top-level granted directory
    /// root itself (used to refuse renaming or trashing an active workspace root).
    pub(crate) fn is_granted_root_dir(&self, canon: &Path) -> bool {
        if !canon.is_dir() {
            return false;
        }
        let guard = self.paths.lock().unwrap();
        guard.contains(canon)
            && !guard
                .iter()
                .any(|other| other != canon && workspace::contained_in(other, canon))
    }

    /// Returns a cloned snapshot of the current grants for safe use inside
    /// `spawn_blocking` tasks (e.g. recursive symlink verification).
    pub(crate) fn snapshot_clone(&self) -> Grants {
        let guard = self.paths.lock().unwrap();
        Grants {
            paths: Mutex::new(guard.clone()),
        }
    }

    /// True when both already-canonicalized paths fall inside the same granted
    /// root (e.g. a shared workspace directory grant).
    pub(crate) fn share_granted_root(&self, canon_a: &Path, canon_b: &Path) -> bool {
        let guard = self.paths.lock().unwrap();
        guard
            .iter()
            .any(|g| workspace::contained_in(g, canon_a) && workspace::contained_in(g, canon_b))
    }

    /// Exact grant or inside a granted directory. canonicalize_strict
    /// resolves symlinks with kernel semantics for the existing prefix and
    /// refuses unresolved `.`/`..` tails, so neither symlinks nor traversal
    /// can escape a granted directory; unresolvable paths are not granted.
    /// On Windows, remote UNC paths are pre-checked against granted UNC
    /// `(host, share)` roots before canonicalization so an unauthorized link
    /// cannot trigger outbound SMB authentication to an attacker host.
    fn is_granted(&self, path: &Path) -> bool {
        #[cfg(windows)]
        {
            let guard = self.paths.lock().unwrap();
            if !unc_path_allowed_by_grants(&path.to_string_lossy(), guard.iter()) {
                return false;
            }
        }
        let canon = match canonicalize_strict(path) {
            Some(c) => c,
            None => return false,
        };
        let guard = self.paths.lock().unwrap();
        workspace::granted_contains_iter(guard.iter(), &canon)
    }
}

/// Parses a Windows remote UNC (or non-drive device namespace) prefix from
/// `raw`, returning `Some((host_lower, share_lower))`. Returns `None` for
/// ordinary local paths (POSIX `/...`, Windows drive `C:\...`, and local
/// extended-length drive paths `\\?\C:\...`). Pure string check — performs no
/// filesystem or network I/O.
#[cfg_attr(not(windows), allow(dead_code))]
fn parse_remote_unc(raw: &str) -> Option<(String, Option<String>)> {
    let bytes = raw.as_bytes();
    if bytes.len() < 2 {
        return None;
    }
    let is_sep = |b: u8| b == b'\\' || b == b'/';
    if !(is_sep(bytes[0]) && is_sep(bytes[1])) {
        return None;
    }
    let rest = &raw[2..];
    let mut segs = rest.split(['\\', '/']).filter(|s| !s.is_empty());
    let first = match segs.next() {
        Some(s) => s,
        None => return Some((String::new(), None)),
    };
    if first == "?" || first == "." {
        let second = match segs.next() {
            Some(s) => s,
            None => return Some((String::new(), None)),
        };
        if second.eq_ignore_ascii_case("UNC") {
            let host = segs.next().unwrap_or("").to_ascii_lowercase();
            let share = segs.next().map(|s| s.to_ascii_lowercase());
            return Some((host, share));
        }
        // Local extended-length drive path (`\\?\C:\...`): not remote SMB.
        let sb = second.as_bytes();
        if first == "?" && sb.len() == 2 && sb[0].is_ascii_alphabetic() && sb[1] == b':' {
            return None;
        }
        // Other device namespaces (e.g. `\\?\GLOBALROOT\...`): fail closed.
        return Some((String::new(), None));
    }
    let host = first.to_ascii_lowercase();
    let share = segs.next().map(|s| s.to_ascii_lowercase());
    Some((host, share))
}

/// Pure pre-check used on Windows before calling `canonicalize_strict`:
/// returns `true` for non-UNC local paths, or for remote UNC paths whose
/// `(host, share)` matches an already-granted UNC root (case-insensitive).
/// Returns `false` for unauthorized remote UNC hosts/shares without touching
/// the OS filesystem or network.
#[cfg_attr(not(windows), allow(dead_code))]
fn unc_path_allowed_by_grants<'a>(
    path_str: &str,
    mut granted: impl Iterator<Item = &'a PathBuf>,
) -> bool {
    let Some((target_host, target_share)) = parse_remote_unc(path_str) else {
        return true;
    };
    let Some(target_share) = target_share else {
        return false;
    };
    if target_host.is_empty() || target_share.is_empty() {
        return false;
    }
    granted.any(|g| {
        matches!(
            parse_remote_unc(&g.to_string_lossy()),
            Some((h, Some(s))) if h == target_host && s == target_share
        )
    })
}

/// Canonicalize a path if it exists; for not-yet-existing files canonicalize
/// the parent directory and re-attach the file name. Used for non-security
/// purposes (fingerprint keys, event paths) after the grant check has run —
/// the grant boundary itself uses canonicalize_strict.
pub(crate) fn canonicalize_lossy(path: &Path) -> PathBuf {
    if let Ok(c) = path.canonicalize() {
        return c;
    }
    if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
        if let Ok(c) = parent.canonicalize() {
            return c.join(name);
        }
    }
    path.to_path_buf()
}

/// Canonicalization for the grant boundary. Finds the nearest existing
/// ancestor (canonicalized with kernel symlink semantics — including any
/// `..` the kernel can already resolve because everything up to that point
/// exists) and re-appends the remaining components verbatim. Returns None
/// when any remaining component is `.` or `..`: resolving it textually
/// would be wrong if a not-yet-existing intermediate component later
/// becomes a symlink, so such paths are treated as not granted.
pub(crate) fn canonicalize_strict(path: &Path) -> Option<PathBuf> {
    use std::path::Component;
    if let Ok(c) = path.canonicalize() {
        return Some(c);
    }
    for ancestor in path.ancestors().skip(1) {
        if let Ok(canon) = ancestor.canonicalize() {
            let prefix_len = ancestor.components().count();
            let rest: Vec<Component> = path.components().skip(prefix_len).collect();
            let mut out = canon;
            for comp in rest {
                match comp {
                    Component::Normal(part) => out.push(part),
                    // CurDir/ParentDir/RootDir/Prefix in the unresolved
                    // tail: refuse to resolve them textually.
                    _ => return None,
                }
            }
            return Some(out);
        }
    }
    None
}

pub(crate) fn check_grant(grants: &Grants, path: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(path);
    if grants.is_granted(&p) {
        Ok(p)
    } else {
        Err(format!(
            "access denied: {path} was not granted via a file dialog"
        ))
    }
}

/// Validates an external URL before handing it to the OS launcher:
/// only `http:` and `https:` URLs with a non-empty host and no control
/// characters are allowed; `javascript:`, `file:`, `data:`, etc. are rejected.
fn validate_external_url(raw: &str) -> Result<String, String> {
    if raw.chars().any(|c| c.is_control()) {
        return Err("external url contains control characters".to_string());
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("external url is empty".to_string());
    }
    let parsed = tauri::Url::parse(trimmed).map_err(|e| format!("invalid url: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => {
            return Err(format!(
                "disallowed url scheme '{other}': only http and https are allowed"
            ))
        }
    }
    if !parsed.has_host() {
        return Err("external url must include a host".to_string());
    }
    Ok(parsed.to_string())
}

#[tauri::command]
async fn open_external_url(url: String) -> Result<(), String> {
    let validated = validate_external_url(&url)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        let status = std::process::Command::new("/usr/bin/open")
            .arg(&validated)
            .status()
            .map_err(|e| format!("open {validated}: {e}"))?;
        #[cfg(target_os = "linux")]
        let status = std::process::Command::new("xdg-open")
            .arg(&validated)
            .status()
            .map_err(|e| format!("xdg-open {validated}: {e}"))?;
        #[cfg(target_os = "windows")]
        let status = std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &validated])
            .status()
            .map_err(|e| format!("open {validated}: {e}"))?;

        if !status.success() {
            return Err(format!("open {validated}: launcher exited with {status}"));
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("open external url task: {e}"))?
}

#[tauri::command]
async fn is_path_granted(grants: State<'_, Grants>, path: String) -> Result<bool, String> {
    Ok(grants.is_granted(Path::new(&path)))
}

#[tauri::command]
async fn read_text_file(
    grants: State<'_, Grants>,
    recovery: State<'_, recovery::RecoveryState>,
    path: String,
) -> Result<String, String> {
    let p = check_grant(&grants, &path)?;
    let (text, mtime_ms) = tauri::async_runtime::spawn_blocking(move || {
        let text = std::fs::read_to_string(&p).map_err(|e| format!("read {}: {e}", p.display()))?;
        let mtime_ms = std::fs::metadata(&p)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        Ok::<(String, u64), String>((text, mtime_ms))
    })
    .await
    .map_err(|e| format!("read task: {e}"))??;
    // Fingerprint hashing must not delay the open reply: hash a copy of the
    // bytes in a detached task. A snapshot written before it lands simply
    // records base: null.
    let fp_arc = recovery.fingerprints_arc();
    let canon = workspace::normalize_components(&canonicalize_lossy(Path::new(&path)));
    let copy = text.clone();
    tauri::async_runtime::spawn(async move {
        tauri::async_runtime::spawn_blocking(move || {
            let fp = recovery::fingerprint_bytes(copy.as_bytes(), mtime_ms);
            fp_arc.lock().unwrap().insert(canon, fp);
        })
        .await
        .ok();
    });
    Ok(text)
}

#[tauri::command]
async fn write_text_file(
    grants: State<'_, Grants>,
    recovery: State<'_, recovery::RecoveryState>,
    path: String,
    text: String,
) -> Result<(), String> {
    let p = check_grant(&grants, &path)?;
    let fp_arc = recovery.fingerprints_arc();
    // Update the recorded fingerprint synchronously inside the blocking write
    // task before returning Ok(()) so consecutive queued saves never race with
    // a stale base fingerprint on pre-save check_disk_change_detail (Issue #222).
    tauri::async_runtime::spawn_blocking(move || {
        ensure_parent_dir_for_write(&p)?;
        atomic_write(&p, &text)?;
        let mtime_ms = std::fs::metadata(&p)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let canon = workspace::normalize_components(&canonicalize_lossy(&p));
        let fp = recovery::fingerprint_bytes(text.as_bytes(), mtime_ms);
        fp_arc.lock().unwrap().insert(canon, fp);
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| format!("write task: {e}"))??;
    Ok(())
}

struct TempFileGuard {
    path: Option<PathBuf>,
}

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path: Some(path) }
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if let Some(p) = self.path.take() {
            let _ = std::fs::remove_file(p);
        }
    }
}

fn open_unique_temp_file_in(dir: &Path) -> Result<(PathBuf, std::fs::File), String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let pid = std::process::id();
    for _ in 0..64 {
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let candidate = dir.join(format!(".workbench-create-{pid}-{n}.tmp"));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => return Ok((candidate, file)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("create temp {}: {e}", candidate.display())),
        }
    }
    Err(format!(
        "create temp in {}: exhausted unique filename attempts",
        dir.display()
    ))
}

fn create_text_file_if_absent_with_hooks<W, B>(
    p: &Path,
    text: &str,
    write_fn: W,
    before_publish: B,
) -> Result<(bool, u64), String>
where
    W: FnOnce(&mut std::fs::File, &[u8]) -> std::io::Result<()>,
    B: FnOnce(),
{
    // Fast-path: if any file, symlink, or directory already exists at `p`, leave
    // it completely untouched (never clobber UTF-16 / unreadable / existing files).
    if std::fs::symlink_metadata(p).is_ok() {
        return Ok((false, 0));
    }
    ensure_parent_dir_for_write(p)?;
    let parent = p
        .parent()
        .filter(|d| !d.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));

    // Write complete contents + fsync to a private hidden temp file in the same
    // directory before publishing, so no concurrent reader can ever see a 0-byte
    // or half-written file at `p`, and error cleanup only ever removes `tmp_path`.
    let (tmp_path, mut tmp_file) = open_unique_temp_file_in(parent)?;
    let _tmp_guard = TempFileGuard::new(tmp_path.clone());

    write_fn(&mut tmp_file, text.as_bytes())
        .map_err(|e| format!("write {}: {e}", tmp_path.display()))?;
    tmp_file
        .sync_all()
        .map_err(|e| format!("sync {}: {e}", tmp_path.display()))?;
    drop(tmp_file);

    before_publish();

    // Atomically publish `tmp_path` to `p` with fail-if-destination-exists
    // (`link(2)` on POSIX, `CreateHardLinkW` on Windows). Never overwrites `p`.
    match std::fs::hard_link(&tmp_path, p) {
        Ok(()) => {
            let mtime_ms = std::fs::metadata(p)
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            Ok((true, mtime_ms))
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok((false, 0)),
        Err(e) => {
            if std::fs::symlink_metadata(p).is_ok() {
                return Ok((false, 0));
            }
            Err(format!("publish {}: {e}", p.display()))
        }
    }
}

fn create_text_file_if_absent_at(p: &Path, text: &str) -> Result<(bool, u64), String> {
    use std::io::Write;
    create_text_file_if_absent_with_hooks(p, text, |file, bytes| file.write_all(bytes), || {})
}

#[cfg(test)]
pub(crate) fn create_text_file_if_absent_impl(
    grants: &Grants,
    path: &str,
    text: &str,
) -> Result<bool, String> {
    let p = check_grant(grants, path)?;
    let (created, _) = create_text_file_if_absent_at(&p, text)?;
    Ok(created)
}

#[tauri::command]
async fn create_text_file_if_absent(
    grants: State<'_, Grants>,
    recovery: State<'_, recovery::RecoveryState>,
    path: String,
    text: String,
) -> Result<bool, String> {
    let p = check_grant(&grants, &path)?;
    let (created, text, mtime_ms) = tauri::async_runtime::spawn_blocking(move || {
        let (created, mtime_ms) = create_text_file_if_absent_at(&p, &text)?;
        Ok::<(bool, String, u64), String>((created, text, mtime_ms))
    })
    .await
    .map_err(|e| format!("create task: {e}"))??;
    if created {
        let fp_arc = recovery.fingerprints_arc();
        let canon = workspace::normalize_components(&canonicalize_lossy(Path::new(&path)));
        tauri::async_runtime::spawn(async move {
            tauri::async_runtime::spawn_blocking(move || {
                let fp = recovery::fingerprint_bytes(text.as_bytes(), mtime_ms);
                fp_arc.lock().unwrap().insert(canon, fp);
            })
            .await
            .ok();
        });
    }
    Ok(created)
}

const MAX_BINARY_WRITE_BYTES: usize = 50 * 1024 * 1024;

#[cfg(test)]
pub(crate) fn write_binary_file_impl(
    grants: &Grants,
    path: &str,
    bytes: &[u8],
) -> Result<(), String> {
    let p = prepare_binary_write(grants, path, bytes.len())?;
    ensure_parent_dir_for_write(&p)?;
    atomic_write_bytes(&p, bytes, None)
}

fn prepare_binary_write(
    grants: &Grants,
    path: &str,
    byte_len: usize,
) -> Result<std::path::PathBuf, String> {
    if byte_len > MAX_BINARY_WRITE_BYTES {
        return Err(format!(
            "binary payload exceeds limit ({byte_len} bytes, limit {MAX_BINARY_WRITE_BYTES})"
        ));
    }
    check_grant(grants, path)
}

#[tauri::command]
async fn write_binary_file(
    request: tauri::ipc::Request<'_>,
    grants: State<'_, Grants>,
) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected a raw body".to_string());
    };
    let path = request
        .headers()
        .get("x-file-path")
        .and_then(|v| v.to_str().ok())
        .and_then(percent_decode)
        .ok_or_else(|| "missing or bad x-file-path header".to_string())?;
    let p = prepare_binary_write(&grants, &path, bytes.len())?;
    let owned = bytes.to_vec();
    tauri::async_runtime::spawn_blocking(move || {
        ensure_parent_dir_for_write(&p)?;
        atomic_write_bytes(&p, &owned, None)
    })
    .await
    .map_err(|e| format!("write binary task: {e}"))?
}

/// Atomic write: unique temp file in the same directory, fsync, then rename.
/// Symlinks in the target path are resolved first so we replace the real
/// file. When `mode` is given, the temp file is chmod'ed to it *before* any
/// data is written (recovery snapshots must never be world-readable);
/// otherwise the existing target's permissions are carried over.
/// Creates missing parent directories for an already-granted write target
/// (e.g. daily notes in `<workspace>/daily/2026/12/2026-12-23.md`, ADR 0017 §2.4).
fn ensure_parent_dir_for_write(target: &Path) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("create dir {}: {e}", parent.display()))?;
        }
    }
    Ok(())
}

fn atomic_write(target: &Path, text: &str) -> Result<(), String> {
    atomic_write_bytes(target, text.as_bytes(), None)
}

pub(crate) fn atomic_write_bytes(
    target: &Path,
    data: &[u8],
    mode: Option<u32>,
) -> Result<(), String> {
    let target = if target.exists() {
        target
            .canonicalize()
            .map_err(|e| format!("canonicalize {}: {e}", target.display()))?
    } else {
        target.to_path_buf()
    };
    let dir = target.parent().unwrap_or_else(|| Path::new("."));
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("workbench.md");
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp = dir.join(format!(
        ".{file_name}.workbench-tmp-{}-{seq}",
        std::process::id()
    ));

    let write_result = (|| -> Result<(), String> {
        use std::io::Write;
        let mut f =
            std::fs::File::create(&tmp).map_err(|e| format!("create {}: {e}", tmp.display()))?;
        if let Some(m) = mode {
            set_mode(&f, m);
        } else if target.exists() {
            // Carry over the existing file's permissions.
            if let Ok(meta) = std::fs::metadata(&target) {
                let _ = f.set_permissions(meta.permissions());
            }
        }
        f.write_all(data)
            .map_err(|e| format!("write {}: {e}", tmp.display()))?;
        f.sync_all()
            .map_err(|e| format!("sync {}: {e}", tmp.display()))?;
        drop(f);
        std::fs::rename(&tmp, &target).map_err(|e| format!("rename over {}: {e}", target.display()))
    })();

    if write_result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    write_result
}

#[cfg(unix)]
fn set_mode(f: &std::fs::File, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    let _ = f.set_permissions(std::fs::Permissions::from_mode(mode));
}

#[cfg(not(unix))]
fn set_mode(_f: &std::fs::File, _mode: u32) {}

/// Reads plain text from the system clipboard without triggering WKWebView
/// paste confirmation popovers (used by `editor.pasteAsPlainText`, Issue #58).
#[tauri::command]
async fn read_clipboard_text(app: tauri::AppHandle) -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = std::sync::mpsc::channel::<Option<String>>();
        app.run_on_main_thread(move || {
            use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
            let text = unsafe {
                let pb = NSPasteboard::generalPasteboard();
                pb.stringForType(NSPasteboardTypeString)
                    .map(|s| s.to_string())
            };
            let _ = tx.send(text);
        })
        .map_err(|e| format!("read clipboard: {e}"))?;
        tauri::async_runtime::spawn_blocking(move || rx.recv())
            .await
            .map_err(|e| format!("read clipboard join: {e}"))?
            .map_err(|_| "clipboard channel dropped".to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Ok(None)
    }
}

/// Writes plain text to the system clipboard on macOS via `NSPasteboard`
/// directly so WKWebView does not reject async clipboard writes (Issue #60).
#[tauri::command]
async fn write_clipboard_text(app: tauri::AppHandle, text: String) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = std::sync::mpsc::channel::<bool>();
        app.run_on_main_thread(move || {
            use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
            use objc2_foundation::NSString;
            let ok = unsafe {
                let pb = NSPasteboard::generalPasteboard();
                pb.clearContents();
                let ns_text = NSString::from_str(&text);
                pb.setString_forType(&ns_text, NSPasteboardTypeString)
            };
            let _ = tx.send(ok);
        })
        .map_err(|e| format!("write clipboard: {e}"))?;
        tauri::async_runtime::spawn_blocking(move || rx.recv())
            .await
            .map_err(|e| format!("write clipboard join: {e}"))?
            .map_err(|_| "clipboard channel dropped".to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, text);
        Ok(false)
    }
}

#[tauri::command]
fn startup_elapsed_ms() -> u64 {
    START
        .get()
        .map(|t| t.elapsed().as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Serialize)]
pub struct DevConfig {
    open_path: Option<String>,
    bench: bool,
    mode: Option<String>,
    debug_commands: bool,
    workspace: Option<String>,
    lang: Option<String>,
}

/// Dev-only config: startup file (`WORKBENCH_OPEN` or `--open <path>`),
/// typing benchmark (`WORKBENCH_BENCH=1`), initial mode (`WORKBENCH_MODE`).
#[tauri::command]
fn dev_config(grants: State<'_, Grants>) -> DevConfig {
    let mut open_path = std::env::var("WORKBENCH_OPEN")
        .ok()
        .filter(|p| !p.is_empty());
    if open_path.is_none() {
        let args: Vec<String> = std::env::args().collect();
        for i in 0..args.len() {
            if args[i] == "--open" {
                if let Some(p) = args.get(i + 1) {
                    open_path = Some(p.clone());
                }
            }
        }
    }
    if let Some(p) = &open_path {
        grants.grant(Path::new(p));
    }
    // Dev-only workspace folder (`WORKBENCH_WORKSPACE`) — same grant
    // semantics as the folder dialog, for automated GUI runs.
    let workspace = std::env::var("WORKBENCH_WORKSPACE")
        .ok()
        .filter(|p| !p.is_empty());
    if let Some(w) = &workspace {
        grants.grant(Path::new(w));
    }
    DevConfig {
        open_path,
        bench: std::env::var("WORKBENCH_BENCH").as_deref() == Ok("1"),
        mode: std::env::var("WORKBENCH_MODE")
            .ok()
            .filter(|m| !m.is_empty()),
        debug_commands: std::env::var("WORKBENCH_DEBUG_CMDS").as_deref() == Ok("1"),
        workspace,
        lang: std::env::var("WORKBENCH_LANG")
            .ok()
            .filter(|l| !l.is_empty()),
    }
}

#[tauri::command]
async fn open_markdown_dialog(
    app: tauri::AppHandle,
    grants: State<'_, Grants>,
    title: Option<String>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    let mut builder = app.dialog().file().add_filter(
        "Documents",
        &[
            "md", "markdown", "mdown", "txt", "pdf", "epub", "csv", "tsv", "xlsx",
        ],
    );
    if let Some(t) = &title {
        builder = builder.set_title(t);
    }
    builder.pick_file(move |result| {
        let _ = tx.send(result);
    });
    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| format!("dialog task: {e}"))?
        .map_err(|_| "dialog closed unexpectedly".to_string())?;
    let path = picked.and_then(|f| f.into_path().ok());
    if let Some(p) = &path {
        grants.grant(p);
        return Ok(Some(p.to_string_lossy().to_string()));
    }
    Ok(None)
}

// A suggestion must never grant access. Stale or unauthorized hints leave
// the native panel free to choose its usual starting directory.
fn markdown_save_directory(grants: &Grants, hint: Option<String>) -> Option<PathBuf> {
    let dir = PathBuf::from(hint?);
    (dir.is_absolute() && grants.is_granted(&dir) && dir.is_dir()).then_some(dir)
}

#[tauri::command]
async fn save_markdown_dialog(
    app: tauri::AppHandle,
    grants: State<'_, Grants>,
    suggested_name: String,
    title: Option<String>,
    initial_directory: Option<String>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    let mut builder = app
        .dialog()
        .file()
        .add_filter("Markdown", &["md", "markdown"])
        .set_file_name(&suggested_name);
    if let Some(dir) = markdown_save_directory(&grants, initial_directory) {
        builder = builder.set_directory(dir);
    }
    if let Some(t) = &title {
        builder = builder.set_title(t);
    }
    builder.save_file(move |result| {
        let _ = tx.send(result);
    });
    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| format!("dialog task: {e}"))?
        .map_err(|_| "dialog closed unexpectedly".to_string())?;
    let path = picked.and_then(|f| f.into_path().ok());
    if let Some(p) = &path {
        grants.grant(p);
        return Ok(Some(p.to_string_lossy().to_string()));
    }
    Ok(None)
}

/// Save dialog for exports (HTML/PDF): like save_markdown_dialog but with a
/// filter for the target extension and the default directory set to the
/// current document's directory when one is provided.
#[tauri::command]
async fn save_export_dialog(
    app: tauri::AppHandle,
    window: tauri::Window,
    grants: State<'_, Grants>,
    suggested_name: String,
    extension: String,
    doc_path: Option<String>,
    title: Option<String>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    let mut builder = app
        .dialog()
        .file()
        .add_filter(extension.to_uppercase(), &[extension.as_str()])
        .set_file_name(&suggested_name)
        .set_parent(&window);
    if let Some(t) = &title {
        builder = builder.set_title(t);
    }
    if let Some(doc) = &doc_path {
        if let Some(dir) = std::path::Path::new(doc).parent() {
            builder = builder.set_directory(dir);
        }
    }
    builder.save_file(move |result| {
        let _ = tx.send(result);
    });
    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| format!("dialog task: {e}"))?
        .map_err(|_| "dialog closed unexpectedly".to_string())?;
    let path = picked.and_then(|f| f.into_path().ok());
    if let Some(p) = &path {
        grants.grant(p);
        return Ok(Some(p.to_string_lossy().to_string()));
    }
    Ok(None)
}

/// Native JSON picker used for annotation imports; grants only the selected file.
#[tauri::command]
async fn open_json_dialog(
    app: tauri::AppHandle,
    window: tauri::Window,
    grants: State<'_, Grants>,
    title: Option<String>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    let mut builder = app
        .dialog()
        .file()
        .add_filter("JSON", &["json"])
        .set_parent(&window);
    if let Some(t) = &title {
        builder = builder.set_title(t);
    }
    builder.pick_file(move |result| {
        let _ = tx.send(result);
    });
    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| format!("dialog task: {e}"))?
        .map_err(|_| "dialog closed unexpectedly".to_string())?;
    let path = picked.and_then(|f| f.into_path().ok());
    if let Some(p) = &path {
        grants.grant(p);
        return Ok(Some(p.to_string_lossy().to_string()));
    }
    Ok(None)
}

/// Native folder picker (parented); grants the canonical directory so
/// everything inside it becomes readable/listable.
#[tauri::command]
async fn open_folder_dialog(
    app: tauri::AppHandle,
    window: tauri::Window,
    grants: State<'_, Grants>,
    title: Option<String>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    let mut builder = app.dialog().file().set_parent(&window);
    if let Some(t) = &title {
        builder = builder.set_title(t);
    }
    builder.pick_folder(move |result| {
        let _ = tx.send(result);
    });
    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| format!("dialog task: {e}"))?
        .map_err(|_| "dialog closed unexpectedly".to_string())?;
    let path = picked.and_then(|f| f.into_path().ok());
    if let Some(p) = &path {
        grants.grant(p);
        let canon = canonicalize_lossy(p);
        return Ok(Some(canon.to_string_lossy().to_string()));
    }
    Ok(None)
}

fn keybindings_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("app config dir: {e}"))?;
    Ok(dir.join("keybindings.json"))
}

#[derive(Serialize)]
pub struct KeybindingsRead {
    path: String,
    text: Option<String>,
}

#[tauri::command]
async fn read_keybindings(app: tauri::AppHandle) -> Result<KeybindingsRead, String> {
    let path = keybindings_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let text = match std::fs::read_to_string(&path) {
            Ok(t) => Some(t),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(format!("read {}: {e}", path.display())),
        };
        Ok(KeybindingsRead {
            path: path.to_string_lossy().to_string(),
            text,
        })
    })
    .await
    .map_err(|e| format!("read keybindings task: {e}"))?
}

const KEYBINDINGS_TEMPLATE: &str = r#"{
  // Workbench keybindings. Keys use modifiers Shift-Meta-Ctrl-Alt and `Mod`
  // (Cmd on macOS, Ctrl elsewhere), e.g. "Mod-Shift-p". Lowercase letters.
  // "scope" may be "global" or "module:markdown" (defaults to the command's scope).
  "version": 1,
  "bindings": [
    // Rebind save-as to Ctrl+Shift+S everywhere:
    // { "key": "Ctrl-Shift-s", "command": "file.saveAs" },
    // Remove the default Cmd+S binding for file.save:
    // { "key": "Mod-s", "command": "file.save", "unbind": true },
    // Bind a module command in the markdown scope:
    // { "key": "Mod-.", "command": "editor.toggleSourceMode", "scope": "module:markdown" }
  ]
}
"#;

/// Ensures keybindings.json exists: creates the config dir and writes the
/// commented template only when the file is missing (never overwrites).
fn ensure_keybindings_file(path: &Path) -> Result<(), String> {
    if path.exists() {
        return Ok(());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    }
    std::fs::write(path, KEYBINDINGS_TEMPLATE).map_err(|e| format!("write {}: {e}", path.display()))
}

#[tauri::command]
async fn open_keybindings_file(
    app: tauri::AppHandle,
    grants: State<'_, Grants>,
) -> Result<String, String> {
    let path = keybindings_path(&app)?;
    let path2 = path.clone();
    tauri::async_runtime::spawn_blocking(move || ensure_keybindings_file(&path2))
        .await
        .map_err(|e| format!("open keybindings task: {e}"))??;
    grants.grant(&path);
    Ok(path.to_string_lossy().to_string())
}

// ---- native menu ----

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum MenuItemSpec {
    Command {
        id: String,
        title: String,
        accelerator: Option<String>,
        #[serde(default)]
        checked: Option<bool>,
    },
    Predefined {
        name: String,
        title: Option<String>,
    },
    Separator,
}

#[derive(Deserialize)]
struct SubmenuSpec {
    title: String,
    items: Vec<MenuItemSpec>,
}

#[derive(Deserialize)]
struct MenuSpec {
    submenus: Vec<SubmenuSpec>,
}

fn predefined_item(
    app: &tauri::AppHandle,
    name: &str,
    title: Option<&str>,
) -> Result<tauri::menu::MenuItemKind<tauri::Wry>, String> {
    use tauri::menu::{MenuItemKind, PredefinedMenuItem};
    let item = match name {
        "copy" => PredefinedMenuItem::copy(app, title),
        "cut" => PredefinedMenuItem::cut(app, title),
        "paste" => PredefinedMenuItem::paste(app, title),
        "select_all" => PredefinedMenuItem::select_all(app, title),
        "undo" => PredefinedMenuItem::undo(app, title),
        "redo" => PredefinedMenuItem::redo(app, title),
        "minimize" => PredefinedMenuItem::minimize(app, title),
        "maximize" => PredefinedMenuItem::maximize(app, title),
        "fullscreen" => PredefinedMenuItem::fullscreen(app, title),
        "hide" => PredefinedMenuItem::hide(app, title),
        "hide_others" => PredefinedMenuItem::hide_others(app, title),
        "show_all" => PredefinedMenuItem::show_all(app, title),
        "close_window" => PredefinedMenuItem::close_window(app, title),
        "quit" => PredefinedMenuItem::quit(app, title),
        "about" => PredefinedMenuItem::about(app, title, None),
        "services" => PredefinedMenuItem::services(app, title),
        "bring_all_to_front" => PredefinedMenuItem::bring_all_to_front(app, title),
        other => return Err(format!("unknown predefined menu item: {other}")),
    }
    .map_err(|e| format!("predefined item {name}: {e}"))?;
    Ok(MenuItemKind::Predefined(item))
}

#[tauri::command]
fn set_menu(app: tauri::AppHandle, spec: MenuSpec) -> Result<(), String> {
    use tauri::menu::{CheckMenuItem, Menu, MenuItem, MenuItemKind, Submenu};
    let mut submenus: Vec<Submenu<tauri::Wry>> = Vec::new();
    for sub in &spec.submenus {
        let submenu = Submenu::new(&app, &sub.title, true).map_err(|e| format!("submenu: {e}"))?;
        for item in &sub.items {
            match item {
                MenuItemSpec::Command {
                    id,
                    title,
                    accelerator,
                    checked,
                } => {
                    let kind = match checked {
                        Some(is_checked) => {
                            let mi = CheckMenuItem::with_id(
                                &app,
                                id.as_str(),
                                title,
                                true,
                                *is_checked,
                                accelerator.as_deref(),
                            )
                            .map_err(|e| format!("check menu item {id}: {e}"))?;
                            MenuItemKind::Check(mi)
                        }
                        None => {
                            let mi = MenuItem::with_id(
                                &app,
                                id.as_str(),
                                title,
                                true,
                                accelerator.as_deref(),
                            )
                            .map_err(|e| format!("menu item {id}: {e}"))?;
                            MenuItemKind::MenuItem(mi)
                        }
                    };
                    submenu
                        .append(&kind)
                        .map_err(|e| format!("append {id}: {e}"))?;
                }
                MenuItemSpec::Predefined { name, title } => {
                    let kind = predefined_item(&app, name, title.as_deref())?;
                    submenu
                        .append(&kind)
                        .map_err(|e| format!("append {name}: {e}"))?;
                }
                MenuItemSpec::Separator => {
                    use tauri::menu::PredefinedMenuItem;
                    let sep =
                        PredefinedMenuItem::separator(&app).map_err(|e| format!("sep: {e}"))?;
                    submenu
                        .append(&MenuItemKind::Predefined(sep))
                        .map_err(|e| format!("append sep: {e}"))?;
                }
            }
        }
        submenus.push(submenu);
    }
    let menu = Menu::new(&app).map_err(|e| format!("menu: {e}"))?;
    for sub in &submenus {
        menu.append(sub).map_err(|e| format!("menu append: {e}"))?;
    }
    app.set_menu(menu).map_err(|e| format!("set menu: {e}"))?;
    Ok(())
}

fn find_check_menu_item(
    items: &[tauri::menu::MenuItemKind<tauri::Wry>],
    id: &str,
) -> Option<tauri::menu::CheckMenuItem<tauri::Wry>> {
    for kind in items {
        match kind {
            tauri::menu::MenuItemKind::Check(check) if check.id().as_ref() == id => {
                return Some(check.clone());
            }
            tauri::menu::MenuItemKind::Submenu(sub) => {
                if let Ok(children) = sub.items() {
                    if let Some(found) = find_check_menu_item(&children, id) {
                        return Some(found);
                    }
                }
            }
            _ => {}
        }
    }
    None
}

#[tauri::command]
fn set_menu_item_checked(app: tauri::AppHandle, id: String, checked: bool) -> Result<(), String> {
    let Some(menu) = app.menu() else {
        return Ok(());
    };
    let items = menu.items().map_err(|e| format!("menu items: {e}"))?;
    if let Some(item) = find_check_menu_item(&items, &id) {
        item.set_checked(checked)
            .map_err(|e| format!("set checked {id}: {e}"))?;
    }
    Ok(())
}

pub fn run() {
    START.set(Instant::now()).ok();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Grants::new())
        .manage(AllowExit(AtomicBool::new(false)))
        .manage(MenuFocusState::default())
        .manage(workspace::WatcherState::new())
        .manage(updater::UpdaterState::default())
        .setup(|app| {
            use tauri::Manager;
            let app_data = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("workbench-noappdir"));
            // Recovery must never prevent startup: it is a safety net, not
            // a hard dependency. If the directory can't be created the state
            // is still managed; every command then errors, which the
            // frontend logs as a warning.
            app.manage(recovery::RecoveryState::new(app_data.join("recovery")));
            // Metadata DB must never prevent startup either (ADR 0005 §2.2):
            // failed opens or migrations enter an unavailable state where
            // commands return explicit errors.
            app.manage(metadata::MetadataState::open(app_data));
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol("wbimg", |_ctx, request, responder| {
            wbimg_handler(request, responder);
        })
        .register_asynchronous_uri_scheme_protocol("wbfile", |ctx, request, responder| {
            wbfile::handle_request(ctx.app_handle().clone(), request, responder);
        })
        .register_asynchronous_uri_scheme_protocol("wbepub", |ctx, request, responder| {
            wbepub::handle_request(ctx.app_handle().clone(), request, responder);
        })
        .manage(SearchState {
            current: Mutex::new(None),
        })
        .manage(terminal::TerminalManager::new())
        .manage(std::sync::Arc::new(codex::CodexManager::new()))
        .manage(table::TableSessionManager::new())
        .manage(antigravity::AntigravityManager::new())
        .invoke_handler(tauri::generate_handler![
            read_text_file,
            write_text_file,
            create_text_file_if_absent,
            write_binary_file,
            read_clipboard_text,
            write_clipboard_text,
            open_external_url,
            is_path_granted,
            startup_elapsed_ms,
            dev_config,
            open_markdown_dialog,
            save_markdown_dialog,
            save_export_dialog,
            open_json_dialog,
            read_keybindings,
            write_keybindings,
            open_keybindings_file,
            open_preferences,
            settings::settings_get,
            settings::settings_set,
            set_menu,
            set_menu_item_checked,
            set_document_state,
            confirm_dialog,
            confirm_unsaved,
            finish_leave,
            recovery::recovery_begin_session,
            recovery::recovery_end_session,
            recovery::recovery_write,
            import_image::import_image,
            import_image::read_doc_image,
            recovery::recovery_delete,
            recovery::recovery_list_orphaned,
            recovery::recovery_read,
            recovery::confirm_recovery,
            open_folder_dialog,
            workspace::list_dir,
            fs_ops::create_dir,
            fs_ops::rename_entry,
            fs_ops::copy_entry,
            fs_ops::trash_entry,
            fs_ops::reveal_in_file_manager,
            git::git_status,
            git::git_init,
            git::git_stage,
            git::git_unstage,
            git::git_discard,
            git::git_commit,
            git::git_branches,
            git::git_checkout_branch,
            git::git_create_branch,
            git::git_fetch,
            git::git_pull,
            git::git_push,
            git::git_file_diff,
            git::git_ignore_append,
            git::git_undo_last_commit,
            git::git_log,
            git::git_commit_diff,
            git::git_stash_list,
            git::git_stash_save,
            git::git_stash_apply,
            git::git_stash_pop,
            git::git_stash_drop,
            git::git_stage_hunk,
            git::git_unstage_hunk,
            git::git_discard_hunk,
            antigravity::antigravity_probe,
            antigravity::antigravity_connect,
            antigravity::antigravity_disconnect,
            antigravity::antigravity_session_new,
            antigravity::antigravity_session_list,
            antigravity::antigravity_session_load,
            antigravity::antigravity_set_config,
            antigravity::antigravity_prompt_start,
            antigravity::antigravity_prompt_cancel,
            antigravity::antigravity_respond_permission,
            codex::codex_probe,
            codex::codex_install,
            codex::codex_cancel_install,
            codex::codex_connect,
            codex::codex_disconnect,
            codex::codex_model_list,
            codex::codex_thread_list,
            codex::codex_thread_start,
            codex::codex_turn_start,
            codex::codex_turn_interrupt,
            codex::codex_respond_approval,
            workspace::check_disk_change,
            workspace::check_disk_change_detail,
            workspace::watch_workspace,
            workspace::watch_file,
            workspace::unwatch_file,
            workspace::canonicalize_path,
            search::list_workspace_files,
            search::search_workspace,
            session::session_save,
            session::session_load,
            session::clamp_window_geometry,
            session::window_geometry,
            metadata::metadata_resolve_document,
            metadata::metadata_reading_state_get,
            metadata::metadata_reading_state_set,
            metadata::metadata_annotations_list,
            metadata::metadata_annotation_upsert,
            metadata::metadata_annotation_delete,
            metadata::metadata_pdf_text_status,
            metadata::metadata_pdf_text_upsert_batch,
            metadata::metadata_search_pdf,
            metadata::metadata_epub_index_document,
            metadata::metadata_search_epub,
            metadata::metadata_export_annotations,
            metadata::metadata_import_annotations,
            metadata::metadata_cleanup_candidates,
            metadata::metadata_cleanup_documents,
            metadata::md_index_sync_workspace,
            metadata::md_index_refresh_file,
            metadata::md_index_files,
            metadata::md_index_backlinks,
            metadata::md_index_tasks,
            metadata::toggle_markdown_task,
            updater::updater_check,
            updater::updater_download,
            updater::updater_install_and_restart,
            epub::epub_open,
            epub::epub_read_chapter,
            terminal::terminal_spawn,
            terminal::terminal_spawn_ssh,
            terminal::terminal_attach,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_has_foreground_process,
            terminal::terminal_kill,
            terminal::terminal_list,
            terminal::ssh_config::ssh_list_config_hosts,
            terminal::ssh_hosts::ssh_saved_hosts_list,
            terminal::ssh_hosts::ssh_saved_host_upsert,
            terminal::ssh_hosts::ssh_saved_host_delete,
            table::table_open,
            table::table_read_window,
            table::table_query,
            table::table_mutate,
            table::table_save,
            table::table_save_as,
            table::table_close,
            #[cfg(target_os = "macos")]
            snapshot::snapshot_rect
        ])
        .on_menu_event(|app, event| {
            use tauri::{Emitter, Manager};
            // macOS menu accelerators are app-wide and can arrive before the
            // async `open_preferences` invoke or OS focus event settles (e.g.
            // pressing ⌘, followed immediately by ⌘S). Record preferences
            // activation intent synchronously here so follow-up document
            // commands are dropped until `main` regains focus; predefined items
            // (copy/paste) are native and never arrive here.
            let live_prefs_focused = app
                .get_webview_window("preferences")
                .and_then(|w| w.is_focused().ok())
                .unwrap_or(false);
            let menu_focus = app.state::<MenuFocusState>();
            let forwardable = menu_focus
                .0
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .on_menu_command(&event.id().0, live_prefs_focused, Instant::now());
            if !forwardable {
                // Native CheckMenuItem flips its checkmark automatically on
                // click; revert it when the event is dropped so the menu stays
                // in sync with main-window state.
                if let Some(menu) = app.menu() {
                    if let Ok(items) = menu.items() {
                        if let Some(check) = find_check_menu_item(&items, &event.id().0) {
                            if let Ok(cur) = check.is_checked() {
                                let _ = check.set_checked(!cur);
                            }
                        }
                    }
                }
                // ⌘W (`card.close`) while preferences is active targets the
                // preferences window itself: close it instead of forwarding to
                // the main window's card manager. Decide by command id, not by
                // key, so a rebound `card.close` still works.
                if menu_command_closes_preferences(&event.id().0) {
                    if let Some(w) = app.get_webview_window("preferences") {
                        let _ = w.close();
                    }
                }
                return;
            }
            let _ = app.emit("menu-command", event.id().0.clone());
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::Focused(focused) => {
                let menu_focus = window.state::<MenuFocusState>();
                menu_focus
                    .0
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .on_window_focused(window.label(), *focused);
            }
            tauri::WindowEvent::Destroyed => {
                let menu_focus = window.state::<MenuFocusState>();
                menu_focus
                    .0
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .on_window_destroyed(window.label());
            }
            tauri::WindowEvent::CloseRequested { api, .. } => {
                if window.label() != "main" {
                    return;
                }
                let allow = window.state::<AllowExit>();
                if allow.0.load(Ordering::SeqCst) {
                    return;
                }
                api.prevent_close();
                use tauri::Emitter;
                let _ = window.emit("close-requested", "close");
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while building Workbench");
    app.run(|app, event| match event {
        tauri::RunEvent::ExitRequested { api, .. } => {
            let allow = app.state::<AllowExit>();
            if allow.0.load(Ordering::SeqCst) {
                return;
            }
            api.prevent_exit();
            use tauri::Emitter;
            let _ = app.emit("close-requested", "quit");
        }
        tauri::RunEvent::Exit => {
            app.state::<terminal::TerminalManager>().kill_all();
            app.state::<antigravity::AntigravityManager>()
                .shutdown_all();
            app.state::<std::sync::Arc<codex::CodexManager>>()
                .disconnect_all();
        }
        _ => {}
    });
}

/// Upper bound for how long a synchronous preferences activation intent (⌘, or
/// `open_preferences`) suppresses document commands while waiting for OS focus
/// delivery. If preferences never actually comes to the front, forwarding
/// recovers automatically once this window expires.
const PREFS_ACTIVATION_TIMEOUT: Duration = Duration::from_millis(1500);

/// Tracks whether the preferences window is focused or currently activating.
///
/// macOS menu events are app-wide and can arrive before the async
/// `open_preferences` invoke or OS `WindowEvent::Focused` delivery completes,
/// so activation intent is recorded synchronously with a bounded timeout and
/// reconciled on `WindowEvent::Focused` (and window destruction).
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct PreferencesFocusState {
    /// Confirmed by OS focus events: the preferences window is focused.
    prefs_focused: bool,
    /// Activation intent (menu ⌘, or `open_preferences`), valid within
    /// `PREFS_ACTIVATION_TIMEOUT`.
    activating_since: Option<Instant>,
}

impl PreferencesFocusState {
    fn is_activating(&self, now: Instant) -> bool {
        self.activating_since
            .is_some_and(|since| now.saturating_duration_since(since) < PREFS_ACTIVATION_TIMEOUT)
    }

    fn on_menu_command(
        &mut self,
        command_id: &str,
        live_prefs_focused: bool,
        now: Instant,
    ) -> bool {
        if command_id == "app.preferences" {
            self.activating_since = Some(now);
        }
        let activating = self.is_activating(now);
        if !activating {
            self.activating_since = None;
        }
        menu_command_forwardable(
            command_id,
            self.prefs_focused || live_prefs_focused || activating,
        )
    }

    fn on_open_preferences_start(&mut self, now: Instant) {
        self.activating_since = Some(now);
    }

    fn on_open_preferences_failed(&mut self, live_prefs_focused: bool) {
        self.activating_since = None;
        self.prefs_focused = live_prefs_focused;
    }

    fn on_window_focused(&mut self, label: &str, focused: bool) {
        match (label, focused) {
            ("preferences", true) => {
                self.prefs_focused = true;
                self.activating_since = None;
            }
            ("preferences", false) => {
                self.prefs_focused = false;
            }
            ("main", true) => {
                self.prefs_focused = false;
                self.activating_since = None;
            }
            _ => {}
        }
    }

    fn on_window_destroyed(&mut self, label: &str) {
        if label == "preferences" {
            self.prefs_focused = false;
            self.activating_since = None;
        }
    }
}

/// Whether a menu command should be forwarded to the webviews given whether
/// preferences is active (focused or activating). Document/editor commands act
/// on the main window, so they are dropped while preferences is active;
/// app-level commands (preferences, quit) always forward.
fn menu_command_forwardable(command_id: &str, prefs_active: bool) -> bool {
    if !prefs_active {
        return true;
    }
    command_id.starts_with("app.")
}

/// Commands that act on the focused preferences window itself rather than on
/// the main window's cards. `card.close` is the Window menu's Close item and
/// the ⌘W default binding; rebinding the key does not change the id.
fn menu_command_closes_preferences(command_id: &str) -> bool {
    command_id == "card.close"
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmpdir() -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "workbench-test-{}-{}",
            std::process::id(),
            TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&d).unwrap();
        d.canonicalize().unwrap()
    }

    #[test]
    fn grant_check_rejects_ungranted_paths() {
        let grants = Grants::new();
        let dir = tmpdir();
        let file = dir.join("a.md");
        std::fs::write(&file, "x").unwrap();
        assert!(check_grant(&grants, file.to_str().unwrap()).is_err());
        grants.grant(&file);
        assert!(check_grant(&grants, file.to_str().unwrap()).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn markdown_save_directory_only_accepts_existing_granted_directories() {
        let grants = Grants::new();
        let root = tmpdir();
        let workspace = root.join("docs");
        let outside = root.join("other");
        std::fs::create_dir(&workspace).unwrap();
        std::fs::create_dir(&outside).unwrap();
        let file = workspace.join("a.md");
        std::fs::write(&file, "test").unwrap();
        let resolve = |path: &Path| {
            markdown_save_directory(&grants, Some(path.to_string_lossy().into_owned()))
        };

        assert_eq!(markdown_save_directory(&grants, None), None);
        assert_eq!(resolve(&workspace), None);
        assert!(!grants.is_granted(&workspace));
        grants.grant(&workspace);
        assert_eq!(resolve(&workspace).as_ref(), Some(&workspace));
        assert_eq!(resolve(&file), None);
        assert_eq!(resolve(&workspace.join("missing")), None);
        assert_eq!(resolve(&outside), None);
        assert_eq!(resolve(&workspace.join("../other")), None);
        #[cfg(unix)]
        {
            let link = workspace.join("link");
            std::os::unix::fs::symlink(&outside, &link).unwrap();
            assert_eq!(resolve(&link), None);
        }
        assert!(!grants.is_granted(&outside));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn grant_containment_symlink_dotdot_escape_rejected() {
        // ws/link -> outside; the not-yet-existing newdir/file tail LOOKS
        // contained after textual normalization but the kernel resolves it
        // through the symlink to /outside/newdir/file.
        let grants = Grants::new();
        let root = tmpdir();
        let ws = root.join("ws");
        let outside = root.join("outside");
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        grants.grant(&ws);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, ws.join("link")).unwrap();
            let sneaky = ws.join("link/../newdir/file.md");
            assert!(
                check_grant(&grants, sneaky.to_str().unwrap()).is_err(),
                "symlink + .. escape must not be granted"
            );
        }
    }

    #[test]
    fn grant_containment_nonexistent_dotdot_rejected() {
        // nonexist could later become a symlink — `..` after an unresolved
        // component is never resolved textually.
        let grants = Grants::new();
        let root = tmpdir();
        let ws = root.join("ws");
        std::fs::create_dir_all(&ws).unwrap();
        grants.grant(&ws);
        let evil = ws.join("nonexist/../../etc/passwd");
        assert!(check_grant(&grants, evil.to_str().unwrap()).is_err());
    }

    #[test]
    fn grant_containment_new_file_inside_workspace_granted() {
        let grants = Grants::new();
        let root = tmpdir();
        let ws = root.join("ws");
        std::fs::create_dir_all(&ws).unwrap();
        grants.grant(&ws);
        let newfile = ws.join("brand-new.md");
        assert!(check_grant(&grants, newfile.to_str().unwrap()).is_ok());
    }

    #[test]
    fn grant_containment_nested_new_file_granted() {
        let grants = Grants::new();
        let root = tmpdir();
        let ws = root.join("ws");
        std::fs::create_dir_all(ws.join("a")).unwrap();
        grants.grant(&ws);
        let nested = ws.join("a/b/c.md");
        assert!(check_grant(&grants, nested.to_str().unwrap()).is_ok());
    }

    #[test]
    fn atomic_write_preserves_permissions() {
        let dir = tmpdir();
        let file = dir.join("perms.md");
        std::fs::write(&file, "old").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
            atomic_write(&file, "new").unwrap();
            let mode = std::fs::metadata(&file).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
            assert_eq!(std::fs::read_to_string(&file).unwrap(), "new");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    // Symlink creation needs extra privileges on Windows; the behavior under
    // test is the Unix write-through-symlink case.
    #[cfg(unix)]
    #[test]
    fn atomic_write_through_symlink_writes_target() {
        let dir = tmpdir();
        let real = dir.join("real.md");
        let link = dir.join("link.md");
        std::fs::write(&real, "old").unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();
        atomic_write(&link, "new").unwrap();
        assert_eq!(std::fs::read_to_string(&real).unwrap(), "new");
        // the symlink itself still exists as a link
        assert!(link.symlink_metadata().unwrap().file_type().is_symlink());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn keybindings_template_does_not_overwrite_existing() {
        let dir = tmpdir();
        let file = dir.join("keybindings.json");
        ensure_keybindings_file(&file).unwrap();
        assert!(std::fs::read_to_string(&file).unwrap().contains("version"));
        std::fs::write(&file, "custom").unwrap();
        ensure_keybindings_file(&file).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "custom");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn atomic_write_leaves_no_temp_file() {
        let dir = tmpdir();
        let file = dir.join("clean.md");
        atomic_write(&file, "hello").unwrap();
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains("workbench-tmp"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "temp files left behind: {leftovers:?}"
        );
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "hello");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn granted_nested_write_creates_missing_parent_dirs() {
        let dir = tmpdir();
        let grants = Grants::default();
        grants.grant(&dir);
        let nested = dir.join("daily/2026/12/2026-12-23.md");
        let checked = check_grant(&grants, &nested.to_string_lossy()).unwrap();
        ensure_parent_dir_for_write(&checked).unwrap();
        atomic_write(&checked, "# 2026-12-23\n\n").unwrap();
        assert_eq!(
            std::fs::read_to_string(&nested).unwrap(),
            "# 2026-12-23\n\n"
        );
        // Traversal outside the granted workspace is still strictly refused.
        let escape = dir.join("daily/../../outside.md");
        assert!(check_grant(&grants, &escape.to_string_lossy()).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_binary_file_enforces_grant_atomic_write_and_size_limit() {
        let dir = tmpdir();
        let grants = Grants::default();
        let target = dir.join("diagram.png");
        let png_bytes = b"\x89PNG\r\n\x1a\nfake-png";

        // Ungranted path must be rejected before writing.
        assert!(write_binary_file_impl(&grants, &target.to_string_lossy(), png_bytes).is_err());
        assert!(!target.exists());

        // Granted path writes atomically with no temp file leftovers.
        grants.grant(&target);
        write_binary_file_impl(&grants, &target.to_string_lossy(), png_bytes).unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), png_bytes);
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains("workbench-tmp"))
            .collect();
        assert!(leftovers.is_empty());

        // Oversized payload (> 50 MiB) is rejected before disk write.
        let oversized = vec![0u8; MAX_BINARY_WRITE_BYTES + 1];
        let err =
            write_binary_file_impl(&grants, &target.to_string_lossy(), &oversized).unwrap_err();
        assert!(err.contains("limit"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn create_text_file_if_absent_preserves_utf16_and_read_error_leaves_bytes_unchanged() {
        let dir = tmpdir();
        let grants = Grants::default();
        grants.grant(&dir);
        let note = dir.join("daily").join("2026-12-23.md");
        std::fs::create_dir_all(note.parent().unwrap()).unwrap();

        // Exact UTF-16 LE BOM fixture from Issue #242 (56 bytes).
        let text = "# 2026-12-23\n\n保留这篇已有的每日笔记。\n";
        let mut utf16_bytes = vec![0xFFu8, 0xFEu8];
        for unit in text.encode_utf16() {
            utf16_bytes.extend_from_slice(&unit.to_le_bytes());
        }
        assert_eq!(utf16_bytes.len(), 56);
        std::fs::write(&note, &utf16_bytes).unwrap();

        // Reading as UTF-8 fails with an encoding error and leaves bytes untouched.
        let read_err = std::fs::read_to_string(&note).unwrap_err();
        assert_eq!(read_err.kind(), std::io::ErrorKind::InvalidData);
        assert_eq!(std::fs::read(&note).unwrap(), utf16_bytes);

        // create_text_file_if_absent must return Ok(false) and preserve all 56 bytes.
        let created =
            create_text_file_if_absent_impl(&grants, &note.to_string_lossy(), "# 2026-12-23\n\n")
                .unwrap();
        assert!(!created);
        assert_eq!(std::fs::read(&note).unwrap(), utf16_bytes);

        // Direct atomic create_new path also preserves existing bytes on AlreadyExists race.
        let (created_at, _) = create_text_file_if_absent_at(&note, "# overwrite\n").unwrap();
        assert!(!created_at);
        assert_eq!(std::fs::read(&note).unwrap(), utf16_bytes);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn create_text_file_if_absent_creates_once_preserves_existing_and_enforces_grant() {
        let dir = tmpdir();
        let grants = Grants::default();
        let note = dir.join("daily").join("2026-12-25.md");

        // Ungranted path is rejected before creating parent directories or file.
        assert!(create_text_file_if_absent_impl(
            &grants,
            &note.to_string_lossy(),
            "# 2026-12-25\n\n"
        )
        .is_err());
        assert!(!note.exists());

        // Missing file inside granted dir is created once with exact UTF-8 bytes.
        grants.grant(&dir);
        let first =
            create_text_file_if_absent_impl(&grants, &note.to_string_lossy(), "# 2026-12-25\n\n")
                .unwrap();
        assert!(first);
        assert_eq!(std::fs::read_to_string(&note).unwrap(), "# 2026-12-25\n\n");

        // User edits the note; repeated create_text_file_if_absent returns Ok(false) without overwriting.
        let user_text = "# 2026-12-25\n\nImportant user content.\n";
        std::fs::write(&note, user_text).unwrap();
        let second =
            create_text_file_if_absent_impl(&grants, &note.to_string_lossy(), "# 2026-12-25\n\n")
                .unwrap();
        assert!(!second);
        assert_eq!(std::fs::read_to_string(&note).unwrap(), user_text);

        // Concurrently created file via direct create_new race check:
        let race_note = dir.join("daily").join("2026-12-26.md");
        std::fs::write(&race_note, "# 2026-12-26\n\nConcurrent arrival.\n").unwrap();
        let created_race = create_text_file_if_absent_impl(
            &grants,
            &race_note.to_string_lossy(),
            "# 2026-12-26\n\n",
        )
        .unwrap();
        assert!(!created_race);
        assert_eq!(
            std::fs::read_to_string(&race_note).unwrap(),
            "# 2026-12-26\n\nConcurrent arrival.\n"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    fn count_create_temp_leftovers(dir: &Path) -> usize {
        std::fs::read_dir(dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with(".workbench-create-")
            })
            .count()
    }

    #[test]
    fn create_text_file_if_absent_hides_unwritten_file_until_atomic_publish() {
        use std::io::Write;
        use std::sync::mpsc;

        let dir = tmpdir();
        let daily_dir = dir.join("daily");
        let note = daily_dir.join("2026-12-27.md");
        let content = "# 2026-12-27\n\n";
        assert_eq!(content.len(), 14);

        let (entered_tx, entered_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();

        let note_for_thread = note.clone();
        let handle = std::thread::spawn(move || {
            create_text_file_if_absent_with_hooks(
                &note_for_thread,
                content,
                |file, bytes| file.write_all(bytes),
                move || {
                    entered_tx.send(()).unwrap();
                    release_rx.recv().unwrap();
                },
            )
        });

        // Creator has finished writing+syncing its private temp file and is paused
        // right before publishing: readers MUST see NotFound, never a 0-byte file.
        entered_rx.recv().unwrap();
        let err = std::fs::read_to_string(&note).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::NotFound);

        // Release atomic publish: reader immediately sees the complete 14-byte file.
        release_tx.send(()).unwrap();
        let (created, _) = handle.join().unwrap().unwrap();
        assert!(created);
        assert_eq!(std::fs::read_to_string(&note).unwrap(), content);
        assert_eq!(std::fs::read(&note).unwrap().len(), 14);
        assert_eq!(count_create_temp_leftovers(&daily_dir), 0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn create_text_file_if_absent_preserves_concurrent_winner_before_publish() {
        use std::io::Write;
        use std::sync::mpsc;

        let dir = tmpdir();
        let daily_dir = dir.join("daily");
        let note = daily_dir.join("2026-12-28.md");
        let winner_bytes = b"# 2026-12-28\n\nWinner note 35 bytes!";
        assert_eq!(winner_bytes.len(), 35);

        let (entered_tx, entered_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();

        let note_for_thread = note.clone();
        let handle = std::thread::spawn(move || {
            create_text_file_if_absent_with_hooks(
                &note_for_thread,
                "# 2026-12-28\n\n",
                |file, bytes| file.write_all(bytes),
                move || {
                    entered_tx.send(()).unwrap();
                    release_rx.recv().unwrap();
                },
            )
        });

        // Wait until creator passed symlink_metadata and is paused before hard_link.
        entered_rx.recv().unwrap();
        // Another writer publishes a 35-byte file at `note` first.
        std::fs::write(&note, winner_bytes).unwrap();

        // Release creator: hard_link sees AlreadyExists, returns Ok((false, 0)),
        // cleans up ONLY its temp file, and leaves all 35 winner bytes untouched.
        release_tx.send(()).unwrap();
        let (created, _) = handle.join().unwrap().unwrap();
        assert!(!created);
        assert_eq!(std::fs::read(&note).unwrap(), winner_bytes);
        assert_eq!(count_create_temp_leftovers(&daily_dir), 0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn create_text_file_if_absent_write_error_never_deletes_replacement_at_target() {
        let dir = tmpdir();
        let daily_dir = dir.join("daily");
        let note = daily_dir.join("2026-12-29.md");
        let replacement_bytes = b"# 2026-12-29\n\nReplaced note 35 B!!!";
        assert_eq!(replacement_bytes.len(), 35);

        let staging = dir.join("incoming-replacement.md");
        std::fs::write(&staging, replacement_bytes).unwrap();

        let note_for_fault = note.clone();
        let err = create_text_file_if_absent_with_hooks(
            &note,
            "# 2026-12-29\n\n",
            move |_file, _bytes| {
                // Simulate another actor atomically renaming a 35-byte replacement
                // into the final target path right before our write fails.
                std::fs::rename(&staging, &note_for_fault)?;
                Err(std::io::Error::other("injected temp write failure"))
            },
            || {},
        )
        .unwrap_err();

        assert!(err.contains("injected temp write failure"));
        // Cleanup MUST remove only our temp file and NEVER delete the replacement at `note`.
        assert_eq!(std::fs::read(&note).unwrap(), replacement_bytes);
        assert_eq!(count_create_temp_leftovers(&daily_dir), 0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn create_text_file_if_absent_concurrent_stress_never_exposes_empty_file() {
        let dir = tmpdir();
        let daily_dir = dir.join("daily");
        let content = "# 2026-12-30\n\n";
        assert_eq!(content.len(), 14);

        for round in 0..100 {
            let note = daily_dir.join(format!("stress-{round}.md"));
            let n1 = note.clone();
            let n2 = note.clone();
            let t1 = std::thread::spawn(move || {
                let (created, _) = create_text_file_if_absent_at(&n1, content).unwrap();
                if !created {
                    assert_eq!(std::fs::read_to_string(&n1).unwrap(), content);
                }
                created
            });
            let t2 = std::thread::spawn(move || {
                let (created, _) = create_text_file_if_absent_at(&n2, content).unwrap();
                if !created {
                    assert_eq!(std::fs::read_to_string(&n2).unwrap(), content);
                }
                created
            });
            let c1 = t1.join().unwrap();
            let c2 = t2.join().unwrap();
            assert_ne!(c1, c2, "exactly one creator must win in round {round}");
            assert_eq!(std::fs::read_to_string(&note).unwrap(), content);
        }
        assert_eq!(count_create_temp_leftovers(&daily_dir), 0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn wbimg_allows_image_extension() {
        let dir = tmpdir();
        let file = dir.join("ok.png");
        std::fs::write(&file, b"\x89PNG").unwrap();
        let (canon, mime) = validate_image_path(file.to_str().unwrap()).unwrap();
        assert_eq!(mime, "image/png");
        assert!(canon.ends_with("ok.png"));
        let upper = dir.join("UP.PNG");
        std::fs::write(&upper, b"x").unwrap();
        assert!(validate_image_path(upper.to_str().unwrap()).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn wbimg_rejects_non_image_extension() {
        let dir = tmpdir();
        let file = dir.join("notes.txt");
        std::fs::write(&file, "x").unwrap();
        assert!(validate_image_path(file.to_str().unwrap()).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[cfg(unix)]
    fn wbimg_rejects_png_symlink_to_txt() {
        let dir = tmpdir();
        let real = dir.join("secret.txt");
        std::fs::write(&real, "x").unwrap();
        let link = dir.join("evil.png");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert!(validate_image_path(link.to_str().unwrap()).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn wbimg_missing_file_rejected() {
        let dir = tmpdir();
        let missing = dir.join("nope.png");
        assert!(validate_image_path(missing.to_str().unwrap()).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn percent_decode_roundtrip() {
        assert_eq!(
            percent_decode("my%20image%2Fpath.png"),
            Some("my image/path.png".to_string())
        );
        assert_eq!(percent_decode("plain.png"), Some("plain.png".to_string()));
        assert_eq!(percent_decode("bad%2"), None);
    }
    #[test]
    fn menu_routing_forwards_everything_when_main_focused() {
        assert!(menu_command_forwardable("file.save", false));
        assert!(menu_command_forwardable("app.preferences", false));
    }

    #[test]
    fn menu_routing_drops_document_commands_when_prefs_focused() {
        assert!(!menu_command_forwardable("file.save", true));
        assert!(!menu_command_forwardable("edit.undo", true));
        assert!(!menu_command_forwardable("find.open", true));
        assert!(menu_command_forwardable("app.preferences", true));
        assert!(menu_command_forwardable("app.quit", true));
    }

    #[test]
    fn menu_routing_card_close_targets_preferences_instead_of_the_main_window() {
        // Preferences active: card.close (⌘W / Window > Close) is dropped from
        // the menu-command stream so the main window's cards stay untouched;
        // on_menu_event closes the preferences window in that branch.
        assert!(!menu_command_forwardable("card.close", true));
        assert!(menu_command_closes_preferences("card.close"));
        assert!(!menu_command_closes_preferences("file.save"));
        // Main window focused: behaviour is unchanged.
        assert!(menu_command_forwardable("card.close", false));
    }

    #[test]
    fn menu_focus_state_blocks_within_timeout_and_recovers_after_expiry() {
        let t0 = Instant::now();
        let mut state = PreferencesFocusState::default();
        state.on_window_focused("main", true);
        assert!(state.on_menu_command("file.save", false, t0));

        // ⌘, arrives in on_menu_event before open_preferences or OS focus runs.
        assert!(state.on_menu_command("app.preferences", false, t0));
        // Within 1500ms, rapid ⌘S is dropped even while is_focused() still reports main focused.
        assert!(!state.on_menu_command("file.save", false, t0 + Duration::from_millis(50)));
        assert!(!state.on_menu_command("editor.undo", false, t0 + Duration::from_millis(1499)));
        // App-level shortcuts still forward during activation.
        assert!(state.on_menu_command("app.quit", false, t0 + Duration::from_millis(50)));

        // If preferences never actually came to the front, forwarding recovers at >= 1500ms.
        assert!(state.on_menu_command("file.save", false, t0 + Duration::from_millis(1500)));
        assert_eq!(state.activating_since, None);
    }

    #[test]
    fn menu_focus_state_confirmed_focus_outlasts_timeout_and_main_focus_recovers_immediately() {
        let t0 = Instant::now();
        let mut state = PreferencesFocusState::default();
        state.on_window_focused("main", true);

        // Activation followed by OS confirmation of preferences focus.
        assert!(state.on_menu_command("app.preferences", false, t0));
        state.on_open_preferences_start(t0 + Duration::from_millis(5));
        state.on_window_focused("main", false);
        state.on_window_focused("preferences", true);
        assert_eq!(state.activating_since, None);
        assert!(state.prefs_focused);

        // Once preferences is confirmed focused, blocking does not expire after 1500ms.
        assert!(!state.on_menu_command("file.save", false, t0 + Duration::from_secs(60)));
        assert!(state.on_menu_command("app.preferences", true, t0 + Duration::from_secs(60)));
        assert!(state.on_menu_command("app.quit", true, t0 + Duration::from_secs(60)));

        // Re-focusing main immediately restores forwarding (even during an activation window).
        state.on_window_focused("preferences", false);
        state.on_window_focused("main", true);
        assert!(state.on_menu_command("file.save", false, t0 + Duration::from_secs(61)));

        let t1 = t0 + Duration::from_secs(70);
        assert!(state.on_menu_command("app.preferences", false, t1));
        assert!(!state.on_menu_command("file.save", false, t1 + Duration::from_millis(10)));
        state.on_window_focused("main", true);
        assert!(state.on_menu_command("file.save", false, t1 + Duration::from_millis(20)));
    }

    #[test]
    fn menu_focus_state_handles_direct_open_failure_blur_and_destroy() {
        let t0 = Instant::now();
        let mut state = PreferencesFocusState::default();
        state.on_window_focused("main", true);

        // Opening preferences via non-menu trigger (e.g. command palette) blocks within timeout.
        state.on_open_preferences_start(t0);
        assert!(!state.on_menu_command("file.save", false, t0 + Duration::from_millis(100)));

        // Failed window creation/focus restores forwarding if preferences is not focused.
        state.on_open_preferences_failed(false);
        assert!(state.on_menu_command("file.save", false, t0 + Duration::from_millis(120)));

        // First-create where live_prefs_focused is true still blocks even past 1500ms.
        state.on_open_preferences_start(t0 + Duration::from_secs(1));
        assert!(!state.on_menu_command("file.save", true, t0 + Duration::from_secs(10)));

        // Preferences Focused(false) clears prefs_focused; destroy clears both fields.
        state.on_window_focused("preferences", true);
        assert!(!state.on_menu_command("file.save", false, t0 + Duration::from_secs(11)));
        state.on_window_focused("preferences", false);
        assert!(state.on_menu_command("file.save", false, t0 + Duration::from_secs(12)));

        state.on_window_focused("preferences", true);
        state.on_window_destroyed("preferences");
        assert!(state.on_menu_command("file.save", false, t0 + Duration::from_secs(13)));
    }

    #[test]
    fn external_url_validation_allows_only_http_and_https_with_host() {
        assert_eq!(
            validate_external_url("https://example.com/docs?q=1#top").unwrap(),
            "https://example.com/docs?q=1#top"
        );
        assert_eq!(
            validate_external_url("HTTP://EXAMPLE.COM:8080/path").unwrap(),
            "http://example.com:8080/path"
        );
        for bad in [
            "",
            "   ",
            "javascript:alert(1)",
            "JAVASCRIPT:alert(1)",
            "file:///etc/passwd",
            "data:text/html,<script>alert(1)</script>",
            "mailto:user@example.com",
            "ftp://example.com/file.pdf",
            "wbfile://localhost/%2Ftmp%2Fa.pdf",
            "http://",
            "https://example.com/\nfoo",
            "https://example.com/\0foo",
        ] {
            assert!(
                validate_external_url(bad).is_err(),
                "must reject external url: {bad:?}"
            );
        }
    }

    #[test]
    fn unc_precheck_denies_unauthorized_remote_hosts_and_allows_granted_unc_shares() {
        // Non-UNC local paths always pass the UNC pre-check (normal grant checks still apply).
        let local_grants = [PathBuf::from(r"C:\Users\Alice\workspace")];
        assert!(unc_path_allowed_by_grants(
            r"C:\Users\Alice\workspace\paper.pdf",
            local_grants.iter()
        ));
        assert!(unc_path_allowed_by_grants(
            r"\\?\C:\Users\Alice\workspace\paper.pdf",
            local_grants.iter()
        ));
        assert!(unc_path_allowed_by_grants(
            "/Users/alice/workspace/paper.pdf",
            local_grants.iter()
        ));

        // Unauthorized remote UNC paths and non-drive device namespaces are denied immediately.
        for remote in [
            r"\\attacker.evil\share\paper.pdf",
            "//attacker.evil/share/paper.pdf",
            r"\\?\UNC\attacker.evil\share\paper.pdf",
            r"\\.\UNC\attacker.evil\share\paper.pdf",
            r"\\attacker.evil",
            r"\\.\C:",
            r"\\?\GLOBALROOT\Device\Mup\attacker.evil\share\a.pdf",
        ] {
            assert!(
                !unc_path_allowed_by_grants(remote, local_grants.iter()),
                "must deny unauthorized remote UNC path without touching SMB: {remote}"
            );
        }

        // Granted UNC workspace (canonicalized to `\\?\UNC\...` on Windows) permits the same
        // (host, share) case-insensitively, while denying other hosts or shares on the same host.
        let unc_grants = [PathBuf::from(r"\\?\UNC\corp-nas\docs\project")];
        assert!(unc_path_allowed_by_grants(
            "//CORP-NAS/Docs/project/paper.pdf",
            unc_grants.iter()
        ));
        assert!(unc_path_allowed_by_grants(
            r"\\corp-nas\docs\project\sub\a.pdf",
            unc_grants.iter()
        ));
        assert!(!unc_path_allowed_by_grants(
            "//corp-nas/other-share/secret.pdf",
            unc_grants.iter()
        ));
        assert!(!unc_path_allowed_by_grants(
            "//attacker.evil/docs/paper.pdf",
            unc_grants.iter()
        ));
    }

    #[test]
    fn menu_item_spec_deserializes_optional_checked_flag() {
        let json = r#"{
            "submenus": [{
                "title": "View",
                "items": [
                    { "kind": "command", "id": "view.toggleSidebar", "title": "Toggle Sidebar", "accelerator": "CmdOrCtrl+\\" },
                    { "kind": "command", "id": "view.focusMode", "title": "Focus Mode", "accelerator": "CmdOrCtrl+.", "checked": true },
                    { "kind": "command", "id": "view.otherCheck", "title": "Other", "accelerator": null, "checked": false },
                    { "kind": "separator" }
                ]
            }]
        }"#;
        let spec: MenuSpec = serde_json::from_str(json).expect("MenuSpec parses");
        assert_eq!(spec.submenus.len(), 1);
        let items = &spec.submenus[0].items;
        assert_eq!(items.len(), 4);
        match &items[0] {
            MenuItemSpec::Command { id, checked, .. } => {
                assert_eq!(id, "view.toggleSidebar");
                assert_eq!(*checked, None);
            }
            _ => panic!("expected command"),
        }
        match &items[1] {
            MenuItemSpec::Command { id, checked, .. } => {
                assert_eq!(id, "view.focusMode");
                assert_eq!(*checked, Some(true));
            }
            _ => panic!("expected check command"),
        }
        match &items[2] {
            MenuItemSpec::Command { id, checked, .. } => {
                assert_eq!(id, "view.otherCheck");
                assert_eq!(*checked, Some(false));
            }
            _ => panic!("expected unchecked command"),
        }
    }
}

// ---- document lifecycle ----

use std::sync::atomic::AtomicBool;

/// Set when the user has confirmed leaving; close/quit interception is
/// bypassed while this is true.
pub struct AllowExit(pub AtomicBool);

/// Sets the native window title and (macOS) the document-edited dot on the
/// close button.
#[tauri::command]
async fn set_document_state(
    app: tauri::AppHandle,
    window: tauri::Window,
    title: String,
    edited: bool,
) -> Result<(), String> {
    window
        .set_title(&title)
        .map_err(|e| format!("set title: {e}"))?;
    #[cfg(target_os = "macos")]
    {
        let ns_window = window.ns_window().map_err(|e| format!("ns_window: {e}"))? as usize;
        app.run_on_main_thread(move || unsafe {
            let ptr = ns_window as *mut objc2::runtime::AnyObject;
            if !ptr.is_null() {
                let _: () = objc2::msg_send![&*ptr, setDocumentEdited: edited];
            }
        })
        .map_err(|e| format!("main thread: {e}"))?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (edited, &app);
    Ok(())
}

#[tauri::command]
async fn confirm_dialog(
    window: tauri::Window,
    message: String,
    confirm_label: String,
    cancel_label: String,
) -> Result<bool, String> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};
    let confirm_cmp = confirm_label.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .dialog()
        .message(message)
        .parent(&window)
        .buttons(MessageDialogButtons::OkCancelCustom(
            confirm_label,
            cancel_label,
        ))
        .show_with_result(move |result| {
            let _ = tx.send(result);
        });
    let result = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| format!("dialog task: {e}"))?
        .map_err(|_| "dialog closed unexpectedly".to_string())?;
    Ok(match result {
        MessageDialogResult::Ok => true,
        MessageDialogResult::Custom(s) if s == confirm_cmp => true,
        _ => false,
    })
}

#[tauri::command]
async fn confirm_unsaved(
    window: tauri::Window,
    message: String,
    save_label: String,
    discard_label: String,
    cancel_label: String,
) -> Result<String, String> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};
    let (tx, rx) = std::sync::mpsc::channel();
    let save_cmp = save_label.clone();
    let discard_cmp = discard_label.clone();
    window
        .dialog()
        .message(message)
        .parent(&window)
        .buttons(MessageDialogButtons::YesNoCancelCustom(
            save_label,
            discard_label,
            cancel_label,
        ))
        .show_with_result(move |result| {
            let _ = tx.send(result);
        });
    let result = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| format!("dialog task: {e}"))?
        .map_err(|_| "dialog closed unexpectedly".to_string())?;
    let choice = match result {
        MessageDialogResult::Yes => "save",
        MessageDialogResult::No => "discard",
        MessageDialogResult::Custom(s) if s == save_cmp => "save",
        MessageDialogResult::Custom(s) if s == discard_cmp => "discard",
        _ => "cancel",
    };
    Ok(choice.to_string())
}

#[tauri::command]
async fn finish_leave(
    app: tauri::AppHandle,
    window: tauri::Window,
    allow_exit: State<'_, AllowExit>,
    kind: String,
) -> Result<(), String> {
    allow_exit.0.store(true, Ordering::SeqCst);
    let app_for_cleanup = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        app_for_cleanup
            .state::<terminal::TerminalManager>()
            .kill_all();
        app_for_cleanup
            .state::<antigravity::AntigravityManager>()
            .shutdown_all();
    })
    .await;
    if kind == "quit" {
        app.exit(0);
    } else {
        window.close().map_err(|e| format!("close: {e}"))?;
    }
    Ok(())
}

// ---- wbimg: local image serving ----

const IMAGE_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "svg", "ico",
];

pub(crate) fn mime_for_extension(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "ico" => "image/vnd.microsoft.icon",
        _ => "application/octet-stream",
    }
}

pub(crate) fn percent_decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok()?;
            let v = u8::from_str_radix(hex, 16).ok()?;
            out.push(v);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Validates an image path for the wbimg scheme: must be absolute, must
/// canonicalize (rejects symlink tricks since the check runs on the canonical
/// path), and the canonical path's extension must be an image type.
/// Returns (canonical path, mime type).
fn validate_image_path(path: &str) -> Result<(PathBuf, &'static str), String> {
    let p = PathBuf::from(path);
    if !p.is_absolute() {
        return Err("not an absolute path".to_string());
    }
    let canon = p.canonicalize().map_err(|e| format!("canonicalize: {e}"))?;
    if !canon.is_file() {
        return Err("not a file".to_string());
    }
    let ext = canon
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !IMAGE_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!("extension not allowed: {ext}"));
    }
    Ok((canon, mime_for_extension(&ext)))
}

fn wbimg_handler(request: tauri::http::Request<Vec<u8>>, responder: tauri::UriSchemeResponder) {
    // URL shape: wbimg://localhost/<percent-encoded absolute path>
    let raw_path = request.uri().path().to_string();
    std::thread::spawn(move || {
        let response = (|| -> Result<tauri::http::Response<Vec<u8>>, (u16, String)> {
            let decoded = percent_decode(raw_path.trim_start_matches('/'))
                .ok_or((400u16, "bad percent encoding".to_string()))?;
            // The frontend encodes the absolute path; if the leading slash
            // was consumed by the URL itself, re-add it.
            let path = if decoded.starts_with('/') {
                decoded
            } else {
                format!("/{decoded}")
            };
            let (canon, mime) = validate_image_path(&path).map_err(|e| (404u16, e))?;
            let data = std::fs::read(&canon).map_err(|e| (404u16, format!("read: {e}")))?;
            tauri::http::Response::builder()
                .header("Content-Type", mime)
                .header("X-Content-Type-Options", "nosniff")
                .body(data)
                .map_err(|e| (500u16, format!("response: {e}")))
        })();
        match response {
            Ok(r) => responder.respond(r),
            Err((status, msg)) => responder.respond(
                tauri::http::Response::builder()
                    .status(status)
                    .header("Content-Type", "text/plain")
                    .body(msg.into_bytes())
                    .unwrap(),
            ),
        }
    });
}

#[tauri::command]
async fn write_keybindings(app: tauri::AppHandle, text: String) -> Result<String, String> {
    let path = keybindings_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
        }
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, &text).map_err(|e| format!("write {}: {e}", tmp.display()))?;
        std::fs::rename(&tmp, &path).map_err(|e| format!("rename {}: {e}", path.display()))?;
        Ok(path.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("write keybindings task: {e}"))?
}

/// Opens (or focuses) the preferences window: a separate small window that
/// loads the same frontend bundle with `#preferences`, which renders
/// `PreferencesApp` instead of the workbench.
#[tauri::command]
async fn open_preferences(
    app: tauri::AppHandle,
    menu_focus: State<'_, MenuFocusState>,
    title: String,
) -> Result<(), String> {
    use tauri::Manager;
    menu_focus
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .on_open_preferences_start(Instant::now());
    if let Some(win) = app.get_webview_window("preferences") {
        // On macOS, `set_focus()` alone on a minimized window can return Ok
        // while leaving the window minimized (so `main` keeps focus without
        // emitting a new `Focused(true)` event to clear activation state).
        let unminimize_ok = match win.is_minimized() {
            Ok(true) => win.unminimize().is_ok(),
            Ok(false) => true,
            Err(_) => false,
        };
        if !unminimize_ok || win.set_focus().is_err() {
            let live_prefs_focused = win.is_focused().unwrap_or(false);
            menu_focus
                .0
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .on_open_preferences_failed(live_prefs_focused);
        }
        return Ok(());
    }
    if let Err(e) = tauri::WebviewWindowBuilder::new(
        &app,
        "preferences",
        tauri::WebviewUrl::App("index.html#preferences".into()),
    )
    .title(title)
    .inner_size(720.0, 520.0)
    .resizable(true)
    .build()
    {
        let live_prefs_focused = app
            .get_webview_window("preferences")
            .and_then(|w| w.is_focused().ok())
            .unwrap_or(false);
        menu_focus
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .on_open_preferences_failed(live_prefs_focused);
        return Err(format!("open preferences: {e}"));
    }
    Ok(())
}
