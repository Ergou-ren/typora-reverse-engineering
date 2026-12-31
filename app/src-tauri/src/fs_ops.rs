//! Granted filesystem operations for the File Tree context menu (Issue #316):
//! `create_dir`, `rename_entry`, `copy_entry`, `trash_entry`, and
//! `reveal_in_file_manager`.
//!
//! Security boundary:
//! - Every command enforces `check_grant` BEFORE touching the filesystem.
//! - Symlink escapes, `..` traversals, overwriting distinct targets, self/descendant
//!   directory copy cycles, and renaming/trashing a granted workspace root are all
//!   strictly rejected.
//! - Zero new external crates: macOS trash uses `NSFileManager` via already-pinned
//!   `objc2-foundation = "=0.3.2"`; Windows trash uses `SHFileOperationW` via
//!   already-pinned `windows-sys = "=0.61.2"`; Linux uses `gio trash` with XDG
//!   Trash fallback.

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};

use crate::{canonicalize_lossy, check_grant, workspace, Grants};

fn canonical_string(path: &Path) -> String {
    workspace::normalize_components(&canonicalize_lossy(path))
        .to_string_lossy()
        .to_string()
}

/// Validates a single entry name (no path separators, `.`, `..`, NUL, or empty).
fn validate_single_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return Err("invalid entry name".to_string());
    }
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains('\0') {
        return Err("entry name cannot contain path separators".to_string());
    }
    let mut comps = Path::new(trimmed).components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => Ok(trimmed.to_string()),
        _ => Err("invalid entry name".to_string()),
    }
}

/// Splits a filename into `(stem, extension_with_dot)` for collision-safe copy naming.
/// Directories keep their full name as `stem` (e.g. `docs.v1` -> `("docs.v1", "")`).
fn split_copy_name(name: &str, is_dir: bool) -> (String, String) {
    if is_dir {
        return (name.to_string(), String::new());
    }
    if let Some(dot) = name.rfind('.') {
        if dot > 0 && dot + 1 < name.len() {
            return (name[..dot].to_string(), name[dot..].to_string());
        }
    }
    (name.to_string(), String::new())
}

/// Picks a non-colliding path inside `dest_dir` for `base_name`:
/// `name`, `stem copy.ext`, `stem copy 2.ext`, `stem copy 3.ext`, ...
fn pick_unique_dest(dest_dir: &Path, base_name: &str, is_dir: bool) -> Result<PathBuf, String> {
    let direct = dest_dir.join(base_name);
    if std::fs::symlink_metadata(&direct).is_err() {
        return Ok(direct);
    }
    let (stem, ext) = split_copy_name(base_name, is_dir);
    for idx in 1..=10_000u32 {
        let candidate_name = if idx == 1 {
            format!("{stem} copy{ext}")
        } else {
            format!("{stem} copy {idx}{ext}")
        };
        let candidate = dest_dir.join(&candidate_name);
        if std::fs::symlink_metadata(&candidate).is_err() {
            return Ok(candidate);
        }
    }
    Err("could not allocate a unique copy name".to_string())
}

#[cfg(unix)]
fn is_same_filesystem_entry(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let (Ok(ma), Ok(mb)) = (std::fs::symlink_metadata(a), std::fs::symlink_metadata(b)) else {
        return false;
    };
    ma.dev() == mb.dev() && ma.ino() == mb.ino()
}

#[cfg(not(unix))]
fn is_same_filesystem_entry(a: &Path, b: &Path) -> bool {
    let (Some(pa), Some(pb), Some(na), Some(nb)) =
        (a.parent(), b.parent(), a.file_name(), b.file_name())
    else {
        return false;
    };
    let (Ok(cpa), Ok(cpb)) = (pa.canonicalize(), pb.canonicalize()) else {
        return false;
    };
    cpa == cpb
        && na
            .to_string_lossy()
            .eq_ignore_ascii_case(&nb.to_string_lossy())
}

// ---------- create_dir ----------

pub(crate) fn create_dir_impl(grants: &Grants, path: &str) -> Result<String, String> {
    let p = check_grant(grants, path)?;
    if std::fs::symlink_metadata(&p).is_ok() {
        return Err(format!("destination already exists: {}", p.display()));
    }
    std::fs::create_dir(&p).map_err(|e| format!("create dir {}: {e}", p.display()))?;
    Ok(canonical_string(&p))
}

#[tauri::command]
pub async fn create_dir(grants: tauri::State<'_, Grants>, path: String) -> Result<String, String> {
    let grants_snapshot = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || create_dir_impl(&grants_snapshot, &path))
        .await
        .map_err(|e| format!("create dir task: {e}"))?
}

// ---------- rename_entry ----------

pub(crate) fn rename_entry_impl(grants: &Grants, from: &str, to: &str) -> Result<String, String> {
    let from_p = check_grant(grants, from)?;
    let to_p = check_grant(grants, to)?;

    if std::fs::symlink_metadata(&from_p).is_err() {
        return Err(format!("source does not exist: {}", from_p.display()));
    }
    let canon_from = canonicalize_lossy(&from_p);
    if grants.is_granted_root_dir(&canon_from) {
        return Err("cannot rename the granted workspace root".to_string());
    }

    if from_p == to_p {
        return Ok(canonical_string(&from_p));
    }

    if std::fs::symlink_metadata(&to_p).is_ok() && !is_same_filesystem_entry(&from_p, &to_p) {
        return Err(format!("destination already exists: {}", to_p.display()));
    }

    std::fs::rename(&from_p, &to_p)
        .map_err(|e| format!("rename {} -> {}: {e}", from_p.display(), to_p.display()))?;
    Ok(canonical_string(&to_p))
}

#[tauri::command]
pub async fn rename_entry(
    grants: tauri::State<'_, Grants>,
    from: String,
    to: String,
) -> Result<String, String> {
    let grants_snapshot = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || rename_entry_impl(&grants_snapshot, &from, &to))
        .await
        .map_err(|e| format!("rename task: {e}"))?
}

// ---------- copy_entry ----------

fn copy_dir_recursive(
    grants: &Grants,
    src_dir: &Path,
    dest_dir: &Path,
    visited: &mut HashSet<PathBuf>,
) -> Result<(), String> {
    let canon_src = src_dir
        .canonicalize()
        .map_err(|e| format!("canonicalize {}: {e}", src_dir.display()))?;
    if !grants.is_granted_pub(&canon_src) {
        return Err(format!(
            "access denied: {} escapes granted workspace",
            src_dir.display()
        ));
    }
    if !visited.insert(canon_src) {
        return Err(format!(
            "cannot copy cyclic directory link: {}",
            src_dir.display()
        ));
    }

    std::fs::create_dir(dest_dir).map_err(|e| format!("create dir {}: {e}", dest_dir.display()))?;

    let entries =
        std::fs::read_dir(src_dir).map_err(|e| format!("read dir {}: {e}", src_dir.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("read dir entry {}: {e}", src_dir.display()))?;
        let child_src = entry.path();
        let child_meta = std::fs::symlink_metadata(&child_src)
            .map_err(|e| format!("stat {}: {e}", child_src.display()))?;

        let target_meta = if child_meta.file_type().is_symlink() {
            let resolved = child_src
                .canonicalize()
                .map_err(|e| format!("resolve symlink {}: {e}", child_src.display()))?;
            if !grants.is_granted_pub(&resolved) {
                return Err(format!(
                    "access denied: symlink {} points outside granted workspace",
                    child_src.display()
                ));
            }
            std::fs::metadata(&resolved)
                .map_err(|e| format!("stat symlink target {}: {e}", resolved.display()))?
        } else {
            child_meta
        };

        let child_dest = dest_dir.join(entry.file_name());
        if target_meta.is_dir() {
            copy_dir_recursive(grants, &child_src, &child_dest, visited)?;
        } else if target_meta.is_file() {
            std::fs::copy(&child_src, &child_dest).map_err(|e| {
                format!(
                    "copy {} -> {}: {e}",
                    child_src.display(),
                    child_dest.display()
                )
            })?;
        }
    }
    Ok(())
}

pub(crate) fn copy_entry_impl(
    grants: &Grants,
    src: &str,
    dest_dir: &str,
    dest_name: Option<&str>,
) -> Result<String, String> {
    let src_p = check_grant(grants, src)?;
    let dest_dir_p = check_grant(grants, dest_dir)?;

    let src_link_meta = std::fs::symlink_metadata(&src_p)
        .map_err(|e| format!("source does not exist {}: {e}", src_p.display()))?;
    let canon_src = src_p
        .canonicalize()
        .map_err(|e| format!("canonicalize {}: {e}", src_p.display()))?;
    if !grants.is_granted_pub(&canon_src) {
        return Err(format!(
            "access denied: {} points outside granted workspace",
            src_p.display()
        ));
    }
    let src_meta = if src_link_meta.file_type().is_symlink() {
        std::fs::metadata(&canon_src)
            .map_err(|e| format!("stat symlink target {}: {e}", canon_src.display()))?
    } else {
        src_link_meta
    };

    let dest_dir_meta = std::fs::metadata(&dest_dir_p).map_err(|e| {
        format!(
            "destination dir does not exist {}: {e}",
            dest_dir_p.display()
        )
    })?;
    if !dest_dir_meta.is_dir() {
        return Err(format!(
            "destination is not a directory: {}",
            dest_dir_p.display()
        ));
    }
    let canon_dest_dir = dest_dir_p
        .canonicalize()
        .map_err(|e| format!("canonicalize {}: {e}", dest_dir_p.display()))?;

    let is_dir = src_meta.is_dir();
    if is_dir && canon_dest_dir.starts_with(&canon_src) {
        return Err("cannot copy a folder into itself or its subfolder".to_string());
    }

    let raw_name = match dest_name {
        Some(n) => validate_single_name(n)?,
        None => {
            let fname = src_p
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or_else(|| "cannot determine source filename".to_string())?;
            validate_single_name(fname)?
        }
    };

    let dest_path = pick_unique_dest(&canon_dest_dir, &raw_name, is_dir)?;
    check_grant(grants, &dest_path.to_string_lossy())?;

    if is_dir {
        let mut visited = HashSet::new();
        if let Err(err) = copy_dir_recursive(grants, &canon_src, &dest_path, &mut visited) {
            let _ = std::fs::remove_dir_all(&dest_path);
            return Err(err);
        }
    } else {
        std::fs::copy(&canon_src, &dest_path).map_err(|e| {
            format!(
                "copy {} -> {}: {e}",
                canon_src.display(),
                dest_path.display()
            )
        })?;
    }

    Ok(canonical_string(&dest_path))
}

#[tauri::command]
pub async fn copy_entry(
    grants: tauri::State<'_, Grants>,
    src: String,
    dest_dir: String,
    dest_name: Option<String>,
) -> Result<String, String> {
    // Snapshot granted roots before entering spawn_blocking so recursive
    // symlink checks still enforce the exact grant set.
    let grants_snapshot = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || {
        copy_entry_impl(&grants_snapshot, &src, &dest_dir, dest_name.as_deref())
    })
    .await
    .map_err(|e| format!("copy task: {e}"))?
}

// ---------- trash_entry ----------

#[cfg(target_os = "macos")]
fn move_to_os_trash(path: &Path) -> Result<(), String> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};
    let path_str = path.to_string_lossy();
    let ns_path = NSString::from_str(&path_str);
    let url = NSURL::fileURLWithPath(&ns_path);
    let fm = NSFileManager::defaultManager();
    fm.trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(|err| {
            format!(
                "move to Trash {}: {}",
                path.display(),
                err.localizedDescription()
            )
        })
}

#[cfg(target_os = "windows")]
fn strip_windows_verbatim(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.into_owned()
    }
}

#[cfg(target_os = "windows")]
fn move_to_os_trash(path: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FO_DELETE,
        SHFILEOPSTRUCTW,
    };

    let clean = strip_windows_verbatim(path);
    let wide: Vec<u16> = std::ffi::OsStr::new(&clean)
        .encode_wide()
        .chain(std::iter::once(0))
        .chain(std::iter::once(0))
        .collect();
    let mut op = SHFILEOPSTRUCTW {
        hwnd: std::ptr::null_mut(),
        wFunc: FO_DELETE,
        pFrom: wide.as_ptr(),
        pTo: std::ptr::null(),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT) as u16,
        fAnyOperationsAborted: 0,
        hNameMappings: std::ptr::null_mut(),
        lpszProgressTitle: std::ptr::null(),
    };
    let rc = unsafe { SHFileOperationW(&mut op) };
    if rc != 0 || op.fAnyOperationsAborted != 0 {
        return Err(format!(
            "move to Recycle Bin {} failed (code {rc})",
            path.display()
        ));
    }
    Ok(())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn move_to_os_trash(path: &Path) -> Result<(), String> {
    // Prefer `gio trash` on desktop Linux; fall back to Freedesktop XDG Trash
    // (`$XDG_DATA_HOME/Trash` or `$HOME/.local/share/Trash`) on minimal/CI systems.
    if let Ok(status) = std::process::Command::new("gio")
        .arg("trash")
        .arg("--")
        .arg(path)
        .status()
    {
        if status.success() {
            return Ok(());
        }
    }

    let trash_root = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty())
        .or_else(|| {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .map(|h| h.join(".local").join("share"))
        })
        .ok_or_else(|| "cannot locate XDG trash directory".to_string())?
        .join("Trash");
    let files_dir = trash_root.join("files");
    let info_dir = trash_root.join("info");
    std::fs::create_dir_all(&files_dir)
        .map_err(|e| format!("create {}: {e}", files_dir.display()))?;
    std::fs::create_dir_all(&info_dir)
        .map_err(|e| format!("create {}: {e}", info_dir.display()))?;

    let base = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "invalid trash filename".to_string())?;
    let is_dir = std::fs::symlink_metadata(path)
        .map(|m| m.is_dir())
        .unwrap_or(false);
    let dest = pick_unique_dest(&files_dir, base, is_dir)?;
    let dest_name = dest
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(base)
        .to_string();
    let info_path = info_dir.join(format!("{dest_name}.trashinfo"));
    let info_body = format!(
        "[Trash Info]\nPath={}\nDeletionDate=1970-01-01T00:00:00\n",
        path.to_string_lossy()
    );
    let _ = std::fs::write(&info_path, info_body);
    std::fs::rename(path, &dest).map_err(|e| format!("move {} to trash: {e}", path.display()))?;
    Ok(())
}

pub(crate) fn trash_entry_with<F>(grants: &Grants, path: &str, trash_fn: F) -> Result<(), String>
where
    F: FnOnce(&Path) -> Result<(), String>,
{
    let p = check_grant(grants, path)?;
    let meta = std::fs::symlink_metadata(&p)
        .map_err(|_| format!("path does not exist: {}", p.display()))?;
    let target = if meta.file_type().is_symlink() {
        // Trash the symlink itself, never the target file it points to.
        let parent = p
            .parent()
            .ok_or_else(|| format!("cannot determine parent of {}", p.display()))?;
        let name = p
            .file_name()
            .ok_or_else(|| format!("cannot determine filename of {}", p.display()))?;
        let parent_canon = parent
            .canonicalize()
            .map_err(|e| format!("canonicalize {}: {e}", parent.display()))?;
        if !grants.is_granted_pub(&parent_canon) {
            return Err(format!(
                "access denied: {} is outside granted workspace",
                p.display()
            ));
        }
        parent_canon.join(name)
    } else {
        let canon = canonicalize_lossy(&p);
        if grants.is_granted_root_dir(&canon) {
            return Err("cannot move the granted workspace root to Trash".to_string());
        }
        canon
    };
    trash_fn(&target)
}

#[tauri::command]
pub async fn trash_entry(grants: tauri::State<'_, Grants>, path: String) -> Result<(), String> {
    let grants_snapshot = grants.snapshot_clone();
    tauri::async_runtime::spawn_blocking(move || {
        trash_entry_with(&grants_snapshot, &path, move_to_os_trash)
    })
    .await
    .map_err(|e| format!("trash task: {e}"))?
}

// ---------- reveal_in_file_manager ----------

pub(crate) fn resolve_reveal_target(grants: &Grants, path: &str) -> Result<PathBuf, String> {
    let p = check_grant(grants, path)?;
    if std::fs::symlink_metadata(&p).is_err() {
        return Err(format!("path does not exist: {}", p.display()));
    }
    let canon = p
        .canonicalize()
        .map_err(|e| format!("canonicalize {}: {e}", p.display()))?;
    if !grants.is_granted_pub(&canon) {
        return Err(format!(
            "access denied: {} escapes granted workspace",
            p.display()
        ));
    }
    Ok(canon)
}

#[tauri::command]
pub async fn reveal_in_file_manager(
    grants: tauri::State<'_, Grants>,
    path: String,
) -> Result<(), String> {
    let canon = resolve_reveal_target(&grants, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let status = std::process::Command::new("/usr/bin/open")
                .arg("-R")
                .arg(&canon)
                .status()
                .map_err(|e| format!("open -R {}: {e}", canon.display()))?;
            if !status.success() {
                return Err(format!("open -R exited with {status}"));
            }
            Ok(())
        }
        #[cfg(target_os = "windows")]
        {
            let clean = strip_windows_verbatim(&canon);
            std::process::Command::new("explorer.exe")
                .arg(format!("/select,{clean}"))
                .spawn()
                .map_err(|e| format!("explorer /select,{clean}: {e}"))?;
            Ok(())
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let dir = if canon.is_dir() {
                canon.as_path()
            } else {
                canon.parent().unwrap_or(canon.as_path())
            };
            let status = std::process::Command::new("xdg-open")
                .arg(dir)
                .status()
                .map_err(|e| format!("xdg-open {}: {e}", dir.display()))?;
            if !status.success() {
                return Err(format!("xdg-open exited with {status}"));
            }
            Ok(())
        }
    })
    .await
    .map_err(|e| format!("reveal task: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(0);

    fn tmpdir(label: &str) -> PathBuf {
        let id = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("wb-fs-ops-{label}-{}-{id}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn create_dir_enforces_grant_and_refuses_overwrite() {
        let dir = tmpdir("mkdir");
        let grants = Grants::new();
        let target = dir.join("notes");

        // Ungranted rejected
        assert!(create_dir_impl(&grants, &target.to_string_lossy()).is_err());
        assert!(!target.exists());

        // Granted creates folder
        grants.grant(&dir);
        let created = create_dir_impl(&grants, &target.to_string_lossy()).unwrap();
        assert!(Path::new(&created).is_dir());

        // Existing folder refused
        assert!(create_dir_impl(&grants, &target.to_string_lossy()).is_err());

        // Existing file refused
        let file = dir.join("a.md");
        std::fs::write(&file, "hi").unwrap();
        assert!(create_dir_impl(&grants, &file.to_string_lossy()).is_err());

        // Traversal outside grant rejected
        let escape = dir.join("..").join("wb-fs-ops-escape-dir");
        assert!(create_dir_impl(&grants, &escape.to_string_lossy()).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rename_entry_protects_workspace_root_refuses_clobber_and_allows_case_only_rename() {
        let dir = tmpdir("rename");
        let grants = Grants::new();
        grants.grant(&dir);

        // Cannot rename workspace root itself
        let root_dest = dir.parent().unwrap().join("renamed-root");
        grants.grant(&root_dest);
        let root_err = rename_entry_impl(
            &grants,
            &dir.to_string_lossy(),
            &root_dest.to_string_lossy(),
        )
        .unwrap_err();
        assert!(root_err.contains("workspace root"));

        let a = dir.join("readme.md");
        let b = dir.join("other.md");
        std::fs::write(&a, "alpha").unwrap();
        std::fs::write(&b, "beta").unwrap();

        // Refuses overwriting distinct existing destination
        assert!(rename_entry_impl(&grants, &a.to_string_lossy(), &b.to_string_lossy()).is_err());
        assert_eq!(std::fs::read_to_string(&a).unwrap(), "alpha");
        assert_eq!(std::fs::read_to_string(&b).unwrap(), "beta");

        // Case-only rename works cleanly on both case-insensitive (APFS) and case-sensitive FS
        let upper = dir.join("README.md");
        let renamed =
            rename_entry_impl(&grants, &a.to_string_lossy(), &upper.to_string_lossy()).unwrap();
        assert!(renamed.ends_with("README.md"));
        assert_eq!(std::fs::read_to_string(&upper).unwrap(), "alpha");

        // Destination outside grant is rejected
        let outside = dir.parent().unwrap().join("ungranted-out.md");
        assert!(rename_entry_impl(
            &grants,
            &upper.to_string_lossy(),
            &outside.to_string_lossy()
        )
        .is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn copy_entry_preserves_binary_bytes_generates_unique_names_and_blocks_folder_cycles() {
        let dir = tmpdir("copy");
        let grants = Grants::new();
        grants.grant(&dir);

        // Binary fidelity test (arbitrary non-UTF-8 bytes)
        let bin_src = dir.join("image.png");
        let raw_bytes: Vec<u8> = (0u8..=255u8).collect();
        std::fs::write(&bin_src, &raw_bytes).unwrap();

        let copy1 = copy_entry_impl(
            &grants,
            &bin_src.to_string_lossy(),
            &dir.to_string_lossy(),
            None,
        )
        .unwrap();
        assert!(copy1.ends_with("image copy.png"));
        assert_eq!(std::fs::read(&copy1).unwrap(), raw_bytes);

        let copy2 = copy_entry_impl(
            &grants,
            &bin_src.to_string_lossy(),
            &dir.to_string_lossy(),
            None,
        )
        .unwrap();
        assert!(copy2.ends_with("image copy 2.png"));
        assert_eq!(std::fs::read(&copy2).unwrap(), raw_bytes);

        // Recursive folder copy + self/descendant cycle guard
        let folder = dir.join("docs");
        let nested = folder.join("sub");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(nested.join("spec.md"), "# Spec\n").unwrap();

        // Copying folder into itself or its subfolder MUST fail
        let self_err = copy_entry_impl(
            &grants,
            &folder.to_string_lossy(),
            &folder.to_string_lossy(),
            None,
        )
        .unwrap_err();
        assert!(self_err.contains("itself"));
        let sub_err = copy_entry_impl(
            &grants,
            &folder.to_string_lossy(),
            &nested.to_string_lossy(),
            None,
        )
        .unwrap_err();
        assert!(sub_err.contains("itself"));

        // Duplicating folder into its parent works cleanly
        let dup_folder = copy_entry_impl(
            &grants,
            &folder.to_string_lossy(),
            &dir.to_string_lossy(),
            None,
        )
        .unwrap();
        assert!(dup_folder.ends_with("docs copy"));
        assert_eq!(
            std::fs::read_to_string(Path::new(&dup_folder).join("sub").join("spec.md")).unwrap(),
            "# Spec\n"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn copy_entry_blocks_symlink_escape_outside_grant() {
        let ws = tmpdir("copy-sym-ws");
        let outside = tmpdir("copy-sym-outside");
        let secret = outside.join("secret.txt");
        std::fs::write(&secret, "top-secret").unwrap();

        let sub = ws.join("bundle");
        std::fs::create_dir_all(&sub).unwrap();
        std::os::unix::fs::symlink(&secret, sub.join("leak.txt")).unwrap();

        let grants = Grants::new();
        grants.grant(&ws);

        let err = copy_entry_impl(&grants, &sub.to_string_lossy(), &ws.to_string_lossy(), None)
            .unwrap_err();
        assert!(err.contains("outside granted workspace") || err.contains("access denied"));
        // Partial destination directory must be cleaned up on mid-copy failure
        assert!(!ws.join("bundle copy").exists());

        let _ = std::fs::remove_dir_all(&ws);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[cfg(unix)]
    #[test]
    fn trash_entry_targets_symlink_itself_not_target_file() {
        let dir = tmpdir("trash-sym");
        let real = dir.join("real.md");
        let link = dir.join("alias.md");
        std::fs::write(&real, "keep me").unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();

        let grants = Grants::new();
        grants.grant(&dir);

        let mut trashed: Option<PathBuf> = None;
        trash_entry_with(&grants, &link.to_string_lossy(), |p| {
            trashed = Some(p.to_path_buf());
            Ok(())
        })
        .unwrap();

        let expected_link = dir.canonicalize().unwrap().join("alias.md");
        assert_eq!(trashed.unwrap(), expected_link);
        assert!(real.exists());
        assert_eq!(std::fs::read_to_string(&real).unwrap(), "keep me");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn trash_entry_enforces_grant_and_protects_workspace_root() {
        let dir = tmpdir("trash");
        let file = dir.join("old.md");
        std::fs::write(&file, "bye").unwrap();
        let grants = Grants::new();

        // Ungranted refused
        assert!(trash_entry_with(&grants, &file.to_string_lossy(), |_| Ok(())).is_err());

        // Workspace root itself refused
        grants.grant(&dir);
        let root_err = trash_entry_with(&grants, &dir.to_string_lossy(), |_| Ok(())).unwrap_err();
        assert!(root_err.contains("workspace root"));

        // Child file passes grant check and invokes trash callback with canonical path
        let mut trashed: Option<PathBuf> = None;
        trash_entry_with(&grants, &file.to_string_lossy(), |p| {
            trashed = Some(p.to_path_buf());
            Ok(())
        })
        .unwrap();
        assert_eq!(trashed.unwrap(), file.canonicalize().unwrap());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reveal_target_enforces_grant_and_existence() {
        let dir = tmpdir("reveal");
        let file = dir.join("note.md");
        std::fs::write(&file, "hi").unwrap();
        let grants = Grants::new();

        assert!(resolve_reveal_target(&grants, &file.to_string_lossy()).is_err());
        grants.grant(&dir);
        let resolved = resolve_reveal_target(&grants, &file.to_string_lossy()).unwrap();
        assert_eq!(resolved, file.canonicalize().unwrap());
        assert!(resolve_reveal_target(&grants, &dir.join("missing.md").to_string_lossy()).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
