use serde::{Deserialize, Serialize};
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
        std::fs::rename(&tmp, &target).map_err(|e| format!("rename over {}: {e}", target.display()))
    })();

    if write_result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    write_result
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
    DevConfig {
        open_path,
        bench: std::env::var("WORKBENCH_BENCH").as_deref() == Ok("1"),
        mode: std::env::var("WORKBENCH_MODE")
            .ok()
            .filter(|m| !m.is_empty()),
        debug_commands: std::env::var("WORKBENCH_DEBUG_CMDS").as_deref() == Ok("1"),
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
    },
    Predefined {
        name: String,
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
) -> Result<tauri::menu::MenuItemKind<tauri::Wry>, String> {
    use tauri::menu::{MenuItemKind, PredefinedMenuItem};
    let item = match name {
        "copy" => PredefinedMenuItem::copy(app, None),
        "cut" => PredefinedMenuItem::cut(app, None),
        "paste" => PredefinedMenuItem::paste(app, None),
        "select_all" => PredefinedMenuItem::select_all(app, None),
        "undo" => PredefinedMenuItem::undo(app, None),
        "redo" => PredefinedMenuItem::redo(app, None),
        "minimize" => PredefinedMenuItem::minimize(app, None),
        "maximize" => PredefinedMenuItem::maximize(app, None),
        "fullscreen" => PredefinedMenuItem::fullscreen(app, None),
        "hide" => PredefinedMenuItem::hide(app, None),
        "hide_others" => PredefinedMenuItem::hide_others(app, None),
        "show_all" => PredefinedMenuItem::show_all(app, None),
        "close_window" => PredefinedMenuItem::close_window(app, None),
        "quit" => PredefinedMenuItem::quit(app, None),
        "about" => PredefinedMenuItem::about(app, None, None),
        "services" => PredefinedMenuItem::services(app, None),
        "bring_all_to_front" => PredefinedMenuItem::bring_all_to_front(app, None),
        other => return Err(format!("unknown predefined menu item: {other}")),
    }
    .map_err(|e| format!("predefined item {name}: {e}"))?;
    Ok(MenuItemKind::Predefined(item))
}

#[tauri::command]
fn set_menu(app: tauri::AppHandle, spec: MenuSpec) -> Result<(), String> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind, Submenu};
    let mut submenus: Vec<Submenu<tauri::Wry>> = Vec::new();
    for sub in &spec.submenus {
        let submenu = Submenu::new(&app, &sub.title, true).map_err(|e| format!("submenu: {e}"))?;
        for item in &sub.items {
            match item {
                MenuItemSpec::Command {
                    id,
                    title,
                    accelerator,
                } => {
                    let mi =
                        MenuItem::with_id(&app, id.as_str(), title, true, accelerator.as_deref())
                            .map_err(|e| format!("menu item {id}: {e}"))?;
                    submenu
                        .append(&MenuItemKind::MenuItem(mi))
                        .map_err(|e| format!("append {id}: {e}"))?;
                }
                MenuItemSpec::Predefined { name } => {
                    let kind = predefined_item(&app, name)?;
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
            save_markdown_dialog,
            read_keybindings,
            open_keybindings_file,
            set_menu
        ])
        .on_menu_event(|app, event| {
            use tauri::Emitter;
            let _ = app.emit("menu-command", event.id().0.clone());
        })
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
}
