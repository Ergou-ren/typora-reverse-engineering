//! Session persistence (ADR 0004 §2.8): an internal, versioned JSON file in
//! the app data dir. Security invariant: `session_save` drops any path that
//! is not currently granted, so a compromised frontend cannot persist an
//! ungranted path to have it auto-granted at next launch. `session_load`
//! re-grants only paths that still exist (owner decision: same reasoning as
//! ADR 0003 §2.5).

use crate::{atomic_write_bytes, canonicalize_lossy, Grants};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub const SESSION_VERSION: u64 = 1;

fn session_path(dir: &Path) -> PathBuf {
    dir.join("session.json")
}

/// Collects every path the session references: the workspace root plus each
/// card's file path.
fn session_paths(json: &Value) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(root) = json.get("workspaceRoot").and_then(|v| v.as_str()) {
        if !root.is_empty() {
            out.push(root.to_string());
        }
    }
    if let Some(cards) = json.get("cards").and_then(|v| v.as_object()) {
        for card in cards.values() {
            if let Some(p) = card.get("path").and_then(|v| v.as_str()) {
                out.push(p.to_string());
            }
        }
    }
    out
}

/// Removes card entries (and nulls the workspace root) for paths that fail
/// the predicate. Returns how many card entries were dropped.
fn filter_session(json: &mut Value, keep: impl Fn(&str) -> bool) -> usize {
    let mut dropped = 0;
    if let Some(root) = json
        .get("workspaceRoot")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
    {
        if !root.is_empty() && !keep(&root) {
            if let Some(obj) = json.as_object_mut() {
                obj.insert("workspaceRoot".to_string(), Value::Null);
            }
        }
    }
    if let Some(cards) = json.get("cards").and_then(|v| v.as_object()) {
        let bad: Vec<String> = cards
            .iter()
            .filter(|(_, card)| {
                card.get("path")
                    .and_then(|v| v.as_str())
                    .map(|p| !keep(p))
                    .unwrap_or(false)
            })
            .map(|(k, _)| k.clone())
            .collect();
        dropped = bad.len();
        if let Some(obj) = json.get_mut("cards").and_then(|v| v.as_object_mut()) {
            for key in bad {
                obj.remove(&key);
            }
        }
    }
    dropped
}

pub(crate) fn save_session_file(dir: &Path, json_str: &str, grants: &Grants) -> Result<(), String> {
    let mut json: Value =
        serde_json::from_str(json_str).map_err(|e| format!("session json: {e}"))?;
    if json.get("version").and_then(|v| v.as_u64()) != Some(SESSION_VERSION) {
        return Err("session version mismatch".to_string());
    }
    // Drop every path that is not currently granted — persisting one would
    // turn the session file into a grant-escalation vector.
    filter_session(&mut json, |p| grants.is_granted_pub(Path::new(p)));
    std::fs::create_dir_all(dir).map_err(|e| format!("session dir: {e}"))?;
    let bytes = serde_json::to_vec(&json).map_err(|e| format!("session encode: {e}"))?;
    atomic_write_bytes(&session_path(dir), &bytes, Some(0o600))
}

/// Reads and validates the session file; grants every referenced path that
/// still exists (workspace root as a directory grant, card paths as file
/// grants). Missing/corrupt/old-version ⇒ None.
pub(crate) fn load_session_file(dir: &Path, grants: &Grants) -> Option<String> {
    let path = session_path(dir);
    let bytes = std::fs::read(&path).ok()?;
    let mut json: Value = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("[session] corrupt session.json ignored: {e}");
            return None;
        }
    };
    if json.get("version").and_then(|v| v.as_u64()) != Some(SESSION_VERSION) {
        eprintln!("[session] version mismatch — starting with an empty workbench");
        return None;
    }
    // Do not watch or grant a removed workspace or a file that replaced it.
    if let Some(root) = json.get("workspaceRoot").and_then(Value::as_str) {
        if !Path::new(root).is_dir() {
            json["workspaceRoot"] = Value::Null;
        }
    }
    for p in session_paths(&json) {
        let path = Path::new(&p);
        // Grant only paths that still exist; missing ones are skipped (the
        // frontend drops their cards and shows the "N 个文件无法恢复" toast).
        if path.exists() {
            grants.grant(&canonicalize_lossy(path));
        }
    }
    serde_json::to_string(&json).ok()
}

// ---- window geometry clamping (pure) ----

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

/// Clamps a restored window rect so it is visible on the union of the
/// current monitor work areas: if less than half the window (or fewer than
/// 100px in either axis) intersects any single monitor, it is moved onto the
/// first monitor, preserving size where it fits.
pub fn clamp_geometry(win: Rect, monitors: &[Rect]) -> Rect {
    if monitors.is_empty() {
        return win;
    }
    let intersects_well = monitors.iter().any(|m| {
        let ix = win.x.max(m.x);
        let iy = win.y.max(m.y);
        let iw = (win.x + win.w).min(m.x + m.w) - ix;
        let ih = (win.y + win.h).min(m.y + m.h) - iy;
        if iw < 100 || ih < 100 {
            return false;
        }
        // A sliver of overlap is not "on screen": require at least half of
        // the window area to be inside this monitor.
        let overlap = (iw.max(0) as i64) * (ih.max(0) as i64);
        let area = (win.w.max(1) as i64) * (win.h.max(1) as i64);
        overlap * 2 >= area
    });
    if intersects_well {
        return win;
    }
    // Move onto the first monitor, keeping the size when it fits.
    let m = monitors[0];
    let w = win.w.min(m.w);
    let h = win.h.min(m.h);
    Rect {
        x: m.x + (m.w - w).max(0) / 2,
        y: m.y + (m.h - h).max(0) / 2,
        w,
        h,
    }
}

// ---- tauri commands ----

fn session_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    app.path()
        .app_data_dir()
        .map_err(|e| format!("app data dir: {e}"))
}

#[tauri::command]
pub fn session_save(
    app: tauri::AppHandle,
    grants: tauri::State<'_, Grants>,
    json: String,
) -> Result<(), String> {
    save_session_file(&session_dir(&app)?, &json, &grants)
}

#[tauri::command]
pub fn session_load(app: tauri::AppHandle, grants: tauri::State<'_, Grants>) -> Option<String> {
    session_dir(&app)
        .ok()
        .and_then(|dir| load_session_file(&dir, &grants))
}

#[tauri::command]
pub fn clamp_window_geometry(
    app: tauri::AppHandle,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
) -> Result<(i32, i32, i32, i32), String> {
    use tauri::Manager;
    let window = app.get_webview_window("main").ok_or("no main window")?;
    let mut monitors = Vec::new();
    if let Ok(Some(primary)) = window.primary_monitor().map_err(|e| e.to_string()) {
        let pos = primary.position();
        let size = primary.size();
        let scale = primary.scale_factor();
        monitors.push(Rect {
            x: (pos.x as f64 / scale) as i32,
            y: (pos.y as f64 / scale) as i32,
            w: (size.width as f64 / scale) as i32,
            h: (size.height as f64 / scale) as i32,
        });
    }
    if let Ok(others) = window.available_monitors() {
        for mon in others {
            let pos = mon.position();
            let size = mon.size();
            let scale = mon.scale_factor();
            let r = Rect {
                x: (pos.x as f64 / scale) as i32,
                y: (pos.y as f64 / scale) as i32,
                w: (size.width as f64 / scale) as i32,
                h: (size.height as f64 / scale) as i32,
            };
            if !monitors.contains(&r) {
                monitors.push(r);
            }
        }
    }
    let clamped = clamp_geometry(Rect { x, y, w, h }, &monitors);
    eprintln!("[session] clamp ({x},{y},{w},{h}) + {monitors:?} -> {clamped:?}");
    // Apply before the window finishes first paint where possible.
    if let Err(e) = window.set_position(tauri::LogicalPosition::new(clamped.x, clamped.y)) {
        eprintln!("[session] set_position failed: {e}");
    }
    if let Err(e) = window.set_size(tauri::LogicalSize::new(clamped.w, clamped.h)) {
        eprintln!("[session] set_size failed: {e}");
    }
    Ok((clamped.x, clamped.y, clamped.w, clamped.h))
}

#[tauri::command]
pub fn window_geometry(app: tauri::AppHandle) -> Result<(i32, i32, i32, i32), String> {
    use tauri::Manager;
    let window = app.get_webview_window("main").ok_or("no main window")?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    Ok((
        (pos.x as f64 / scale) as i32,
        (pos.y as f64 / scale) as i32,
        (size.width as f64 / scale) as i32,
        (size.height as f64 / scale) as i32,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(0);

    fn tempdir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "wbsession-test-{}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            SEQ.fetch_add(1, Ordering::Relaxed),
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn grants_with(paths: &[&Path]) -> Grants {
        let g = Grants::new();
        for p in paths {
            g.grant(p);
        }
        g
    }

    // Built with serde_json so Windows backslashes are escaped correctly.
    fn session_json(root: &str, cards: &[(&str, &str)]) -> String {
        let mut map = serde_json::Map::new();
        for (r, p) in cards {
            map.insert(
                r.to_string(),
                serde_json::json!({ "path": p, "mode": "hybrid" }),
            );
        }
        serde_json::json!({ "version": 1, "workspaceRoot": root, "cards": map }).to_string()
    }

    #[test]
    fn save_drops_ungranted_card_paths() {
        let dir = tempdir();
        let granted_dir = tempdir();
        let grants = grants_with(&[&granted_dir]);
        let good = granted_dir.join("a.md");
        std::fs::write(&good, "x").unwrap();
        let json = session_json(
            &granted_dir.to_string_lossy(),
            &[("c1", &good.to_string_lossy()), ("c2", "/etc/passwd")],
        );
        save_session_file(&dir, &json, &grants).unwrap();
        let written: Value =
            serde_json::from_slice(&std::fs::read(session_path(&dir)).unwrap()).unwrap();
        let cards = written.get("cards").unwrap().as_object().unwrap();
        assert!(cards.contains_key("c1"));
        assert!(!cards.contains_key("c2"), "ungranted path must be dropped");
        std::fs::remove_dir_all(&dir).ok();
        std::fs::remove_dir_all(&granted_dir).ok();
    }

    #[test]
    fn save_drops_ungranted_workspace_root() {
        let dir = tempdir();
        let grants = Grants::new();
        let json = session_json("/etc", &[]);
        save_session_file(&dir, &json, &grants).unwrap();
        let written: Value =
            serde_json::from_slice(&std::fs::read(session_path(&dir)).unwrap()).unwrap();
        assert!(written.get("workspaceRoot").unwrap().is_null());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn missing_or_replaced_workspace_is_neither_restored_nor_granted() {
        let dir = tempdir();
        let gone = dir.join("removed");
        for present in [false, true] {
            if present {
                std::fs::write(&gone, "now a file").unwrap();
            }
            let json = session_json(&gone.to_string_lossy(), &[]);
            std::fs::write(session_path(&dir), json).unwrap();
            let grants = Grants::new();
            let loaded = load_session_file(&dir, &grants).unwrap();
            let state: Value = serde_json::from_str(&loaded).unwrap();
            assert!(state["workspaceRoot"].is_null());
            assert!(!grants.is_granted_pub(&gone));
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn load_grants_only_existing_paths() {
        let dir = tempdir();
        let ws = tempdir();
        let existing = ws.join("exists.md");
        std::fs::write(&existing, "x").unwrap();
        let missing = ws.join("missing.md");
        let grants = Grants::new();
        let json = session_json(
            &ws.to_string_lossy(),
            &[
                ("c1", &existing.to_string_lossy()),
                ("c2", &missing.to_string_lossy()),
            ],
        );
        std::fs::write(session_path(&dir), &json).unwrap();
        let loaded = load_session_file(&dir, &grants);
        assert!(loaded.is_some());
        assert!(grants.is_granted_pub(&ws), "workspace dir granted");
        assert!(grants.is_granted_pub(&existing), "existing file granted");
        // missing file: its parent dir grant covers it — but the path itself
        // must not be independently canonicalized-granted; check via a file
        // OUTSIDE the workspace that doesn't exist.
        let json2 = session_json(
            &ws.to_string_lossy(),
            &[("c3", "/nonexistent-elsewhere-xyz.md")],
        );
        std::fs::write(session_path(&dir), &json2).unwrap();
        let grants2 = Grants::new();
        load_session_file(&dir, &grants2);
        assert!(
            !grants2.is_granted_pub(Path::new("/nonexistent-elsewhere-xyz.md")),
            "missing file must not be granted"
        );
        std::fs::remove_dir_all(&dir).ok();
        std::fs::remove_dir_all(&ws).ok();
    }

    #[test]
    fn version_mismatch_returns_none() {
        let dir = tempdir();
        std::fs::write(session_path(&dir), r#"{ "version": 99 }"#).unwrap();
        let grants = Grants::new();
        assert!(load_session_file(&dir, &grants).is_none());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn corrupt_returns_none() {
        let dir = tempdir();
        std::fs::write(session_path(&dir), "not json{{{").unwrap();
        let grants = Grants::new();
        assert!(load_session_file(&dir, &grants).is_none());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn geometry_on_screen_unchanged() {
        let mon = Rect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1080,
        };
        let win = Rect {
            x: 100,
            y: 100,
            w: 800,
            h: 600,
        };
        assert_eq!(clamp_geometry(win, &[mon]), win);
    }

    #[test]
    fn geometry_off_screen_moves_to_first_monitor() {
        let mon = Rect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1080,
        };
        // Disconnected-display case: window last at x=2440.
        let win = Rect {
            x: 2440,
            y: 100,
            w: 800,
            h: 600,
        };
        let out = clamp_geometry(win, &[mon]);
        assert!(out.x >= mon.x && out.x + out.w <= mon.x + mon.w);
        assert_eq!(out.w, 800);
    }

    #[test]
    fn geometry_partial_overlap_under_100px_moves() {
        let mon = Rect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1080,
        };
        // Only 50px of width visible.
        let win = Rect {
            x: -750,
            y: 100,
            w: 800,
            h: 600,
        };
        let out = clamp_geometry(win, &[mon]);
        assert!(out.x >= 0);
    }

    #[test]
    fn geometry_keeps_partial_overlap_over_100px() {
        let mon = Rect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1080,
        };
        let win = Rect {
            x: -150,
            y: 100,
            w: 800,
            h: 600,
        }; // 650px visible
        assert_eq!(clamp_geometry(win, &[mon]), win);
    }

    #[test]
    fn geometry_sliver_overlap_moves() {
        // 210 of 1440px width visible: a sliver passes the 100px check but
        // is less than half the window area, so it must come back on screen.
        let mon = Rect {
            x: 0,
            y: 0,
            w: 1710,
            h: 1112,
        };
        let win = Rect {
            x: 1500,
            y: 500,
            w: 1440,
            h: 900,
        };
        let out = clamp_geometry(win, &[mon]);
        assert!(out.x >= mon.x && out.x + out.w <= mon.x + mon.w);
    }

    #[test]
    fn geometry_multi_monitor_union() {
        let mons = [
            Rect {
                x: 0,
                y: 0,
                w: 1920,
                h: 1080,
            },
            Rect {
                x: 1920,
                y: 0,
                w: 2560,
                h: 1440,
            },
        ];
        let win = Rect {
            x: 2000,
            y: 100,
            w: 800,
            h: 600,
        };
        assert_eq!(clamp_geometry(win, &mons), win);
    }

    #[test]
    fn tempdir_generates_unique_paths_in_tight_loop() {
        let dirs: Vec<PathBuf> = (0..100).map(|_| tempdir()).collect();
        let unique: HashSet<&PathBuf> = dirs.iter().collect();
        assert_eq!(unique.len(), 100);
        for d in dirs {
            std::fs::remove_dir_all(d).ok();
        }
    }
}
