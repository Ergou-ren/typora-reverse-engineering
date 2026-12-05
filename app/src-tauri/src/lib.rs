use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;
use tauri::State;

static START: OnceLock<Instant> = OnceLock::new();
static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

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

    fn grant(&self, path: &Path) {
        let canon = canonicalize_lossy(path);
        self.paths.lock().unwrap().insert(canon);
    }

    fn is_granted(&self, path: &Path) -> bool {
        let canon = canonicalize_lossy(path);
        self.paths.lock().unwrap().contains(&canon)
    }
}

/// Canonicalize a path if it exists; for not-yet-existing files canonicalize
/// the parent directory and re-attach the file name.
fn canonicalize_lossy(path: &Path) -> PathBuf {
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

fn check_grant(grants: &Grants, path: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(path);
    if grants.is_granted(&p) {
        Ok(p)
    } else {
        Err(format!(
            "access denied: {path} was not granted via a file dialog"
        ))
    }
}

#[tauri::command]
async fn read_text_file(grants: State<'_, Grants>, path: String) -> Result<String, String> {
    let p = check_grant(&grants, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::read_to_string(&p).map_err(|e| format!("read {}: {e}", p.display()))
    })
    .await
    .map_err(|e| format!("read task: {e}"))?
}

#[tauri::command]
async fn write_text_file(
    grants: State<'_, Grants>,
    path: String,
    text: String,
) -> Result<(), String> {
    let p = check_grant(&grants, &path)?;
    tauri::async_runtime::spawn_blocking(move || atomic_write(&p, &text))
        .await
        .map_err(|e| format!("write task: {e}"))?
}

/// Atomic write: unique temp file in the same directory, permissions copied
/// from the existing target, fsync, then rename. Symlinks in the target path
/// are resolved first so we replace the real file.
fn atomic_write(target: &Path, text: &str) -> Result<(), String> {
    let target = if target.exists() {
        target
            .canonicalize()
            .map_err(|e| format!("canonicalize {}: {e}", target.display()))?
    } else {
        target.to_path_buf()
    };
    let dir = target
        .parent()
        .unwrap_or_else(|| Path::new("."));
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
        let mut f = std::fs::File::create(&tmp).map_err(|e| format!("create {}: {e}", tmp.display()))?;
        // Carry over the existing file's permissions.
        if target.exists() {
            if let Ok(meta) = std::fs::metadata(&target) {
                let _ = f.set_permissions(meta.permissions());
            }
        }
        f.write_all(text.as_bytes())
            .map_err(|e| format!("write {}: {e}", tmp.display()))?;
        f.sync_all()
            .map_err(|e| format!("sync {}: {e}", tmp.display()))?;
        drop(f);
        std::fs::rename(&tmp, &target)
            .map_err(|e| format!("rename over {}: {e}", target.display()))
    })();

    if write_result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    write_result
}

#[tauri::command]
fn startup_elapsed_ms() -> u64 {
    START.get()
        .map(|t| t.elapsed().as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Serialize)]
pub struct DevConfig {
    open_path: Option<String>,
    bench: bool,
    mode: Option<String>,
}

/// Dev-only config: startup file (`WORKBENCH_OPEN` or `--open <path>`),
/// typing benchmark (`WORKBENCH_BENCH=1`), initial mode (`WORKBENCH_MODE`).
#[tauri::command]
fn dev_config(grants: State<'_, Grants>) -> DevConfig {
    let mut open_path = std::env::var("WORKBENCH_OPEN").ok().filter(|p| !p.is_empty());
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
    DevConfig {
        open_path,
        bench: std::env::var("WORKBENCH_BENCH").as_deref() == Ok("1"),
        mode: std::env::var("WORKBENCH_MODE").ok().filter(|m| !m.is_empty()),
    }
}

#[tauri::command]
async fn open_markdown_dialog(
    app: tauri::AppHandle,
    grants: State<'_, Grants>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .add_filter("Markdown", &["md", "markdown", "mdown", "txt"])
        .pick_file(move |result| {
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

#[tauri::command]
async fn save_markdown_dialog(
    app: tauri::AppHandle,
    grants: State<'_, Grants>,
    suggested_name: String,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .add_filter("Markdown", &["md", "markdown"])
        .set_file_name(&suggested_name)
        .save_file(move |result| {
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

pub fn run() {
    START.set(Instant::now()).ok();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Grants::new())
        .invoke_handler(tauri::generate_handler![
            read_text_file,
            write_text_file,
            startup_elapsed_ms,
            dev_config,
            open_markdown_dialog,
            save_markdown_dialog
        ])
        .run(tauri::generate_context!())
        .expect("error while running Workbench");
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

    #[test]
    fn atomic_write_through_symlink_writes_target() {
        let dir = tmpdir();
        let real = dir.join("real.md");
        let link = dir.join("link.md");
        std::fs::write(&real, "old").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&real, &link).unwrap();
        atomic_write(&link, "new").unwrap();
        assert_eq!(std::fs::read_to_string(&real).unwrap(), "new");
        // the symlink itself still exists as a link
        assert!(link.symlink_metadata().unwrap().file_type().is_symlink());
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
        assert!(leftovers.is_empty(), "temp files left behind: {leftovers:?}");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "hello");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
