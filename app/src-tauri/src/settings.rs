//! Settings service: `settings.json` in `app_config_dir()`. Internal
//! versioned format — NOT a hand-edited contract (unlike keybindings.json);
//! the GUI is the only supported editor. `settings_set` merges a patch,
//! validates known keys/enums, writes atomically, and emits
//! `settings-changed` to all windows. Unknown keys and invalid values fall
//! back to defaults.

use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};

const VERSION: u32 = 1;

/// Defaults for every known key. Enum-valued keys validate against these
/// tables; anything else in the file or in a patch is dropped.
fn defaults() -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("language".into(), json!("system"));
    m.insert("theme".into(), json!("light"));
    m.insert("theme.palette".into(), json!("pure"));
    m.insert("shelf.displayMode".into(), json!("autoHide"));
    m.insert("shelf.hoverEffect".into(), json!("dock"));
    m.insert("motion.swap".into(), json!("stage"));
    m.insert("motion.slow".into(), json!(false));
    m.insert("export.keepRawHtml".into(), json!(false));
    m.insert("editor.focusParagraph".into(), json!(false));
    m.insert("editor.typewriterMode".into(), json!(false));
    m.insert("editor.fontSize".into(), json!("14"));
    m.insert("editor.lineWidth".into(), json!("standard"));
    m.insert("editor.tabSize".into(), json!("tab"));
    m.insert("editor.codeBlockTheme".into(), json!("follow"));
    m.insert("dailyNotes.folder".into(), json!("daily"));
    m.insert("dailyNotes.format".into(), json!("YYYY-MM-DD"));
    m.insert("epub.paperTone".into(), json!("default"));
    m.insert("terminal.surfaceTone".into(), json!("default"));
    m.insert("agent.defaultTarget".into(), json!("lastActive"));
    m
}

fn valid_values(key: &str) -> Option<&'static [&'static str]> {
    match key {
        "language" => Some(&["system", "zh", "en"]),
        "theme" => Some(&["system", "light", "dark"]),
        "theme.palette" => Some(&["warm", "pure"]),
        "shelf.displayMode" => Some(&["autoHide", "float", "floatAvoid"]),
        "shelf.hoverEffect" => Some(&["dock", "fan", "pull"]),
        "motion.swap" => Some(&["morph", "stage", "flip", "fade", "none"]),
        "editor.fontSize" => Some(&["12", "13", "14", "15", "16", "17", "18", "20"]),
        "editor.lineWidth" => Some(&["narrow", "standard", "wide", "full"]),
        "editor.tabSize" => Some(&["2", "4", "8", "tab"]),
        "editor.codeBlockTheme" => Some(&["follow", "dark"]),
        "dailyNotes.format" => Some(&["YYYY-MM-DD", "YYYY/MM/YYYY-MM-DD", "YYYY/YYYY-MM-DD"]),
        "epub.paperTone" => Some(&["default", "ivory", "warm", "sage"]),
        "terminal.surfaceTone" => Some(&["default", "mist", "slate"]),
        "agent.defaultTarget" => Some(&["lastActive", "antigravity", "codex"]),
        _ => None,
    }
}

/// Validates a relative workspace subdirectory for `dailyNotes.folder` (ADR 0017 §2.4).
/// Empty string means workspace root. Rejects absolute paths, drive letters, backslashes,
/// `..`/`.` traversal segments, leading/trailing slashes, control characters, and lengths > 128.
pub(crate) fn is_valid_daily_notes_folder(raw: &str) -> bool {
    if raw.is_empty() {
        return true;
    }
    if raw.len() > 128 {
        return false;
    }
    if raw.starts_with('/') || raw.ends_with('/') {
        return false;
    }
    if raw.chars().any(|c| c.is_control() || c == '\\' || c == ':') {
        return false;
    }
    for seg in raw.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." || seg.trim() != seg {
            return false;
        }
    }
    true
}

fn bool_keys() -> &'static [&'static str] {
    &[
        "motion.slow",
        "export.keepRawHtml",
        "editor.focusParagraph",
        "editor.typewriterMode",
    ]
}

fn known_keys() -> &'static [&'static str] {
    &[
        "language",
        "theme",
        "theme.palette",
        "shelf.displayMode",
        "shelf.hoverEffect",
        "motion.swap",
        "motion.slow",
        "export.keepRawHtml",
        "editor.focusParagraph",
        "editor.typewriterMode",
        "editor.fontSize",
        "editor.lineWidth",
        "editor.tabSize",
        "editor.codeBlockTheme",
        "dailyNotes.folder",
        "dailyNotes.format",
        "epub.paperTone",
        "terminal.surfaceTone",
        "agent.defaultTarget",
    ]
}

fn settings_path(dir: &Path) -> PathBuf {
    dir.join("settings.json")
}

/// Validates one key/value pair: unknown keys and wrong-typed or
/// out-of-enum values are dropped (the caller falls back to the default).
fn valid_entry(key: &str, value: &Value) -> bool {
    if bool_keys().contains(&key) {
        return value.is_boolean();
    }
    if key == "dailyNotes.folder" {
        return value
            .as_str()
            .map(is_valid_daily_notes_folder)
            .unwrap_or(false);
    }
    if let Some(allowed) = valid_values(key) {
        return value
            .as_str()
            .map(|s| allowed.contains(&s))
            .unwrap_or(false);
    }
    false
}

fn sanitize(map: &Map<String, Value>) -> Map<String, Value> {
    let mut out = Map::new();
    for key in known_keys() {
        if let Some(v) = map.get(*key) {
            if valid_entry(key, v) {
                out.insert(key.to_string(), v.clone());
            }
        }
    }
    out
}

fn wrap(values: Map<String, Value>) -> Value {
    let mut out = Map::new();
    out.insert("version".into(), json!(VERSION));
    out.insert("values".into(), Value::Object(values));
    Value::Object(out)
}

/// Reads + validates the file. Missing/corrupt/version-mismatch ⇒ defaults.
fn read_settings(dir: &Path) -> Map<String, Value> {
    let fallback = defaults();
    let Ok(bytes) = fs::read(settings_path(dir)) else {
        return fallback;
    };
    let Ok(parsed) = serde_json::from_slice::<Value>(&bytes) else {
        return fallback;
    };
    if parsed.get("version").and_then(Value::as_u64) != Some(VERSION as u64) {
        return fallback;
    }
    let Some(values) = parsed.get("values").and_then(Value::as_object) else {
        return fallback;
    };
    let mut merged = defaults();
    for (k, v) in sanitize(values) {
        merged.insert(k, v);
    }
    merged
}

fn write_atomic(dir: &Path, values: &Map<String, Value>) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("settings dir: {e}"))?;
    let tmp = dir.join("settings.json.tmp");
    let body = serde_json::to_vec_pretty(&wrap(values.clone())).map_err(|e| e.to_string())?;
    fs::write(&tmp, body).map_err(|e| format!("settings write: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, settings_path(dir)).map_err(|e| format!("settings rename: {e}"))?;
    Ok(())
}

fn config_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    app.path()
        .app_config_dir()
        .map_err(|e| format!("app config dir: {e}"))
}

fn values_json(values: &Map<String, Value>) -> Value {
    let mut out = Map::new();
    for (k, v) in values {
        out.insert(k.clone(), v.clone());
    }
    Value::Object(out)
}

#[tauri::command]
pub fn settings_get(app: tauri::AppHandle) -> Result<String, String> {
    let dir = config_dir(&app)?;
    Ok(values_json(&read_settings(&dir)).to_string())
}

#[tauri::command]
pub fn settings_set(app: tauri::AppHandle, patch: String) -> Result<String, String> {
    use tauri::Emitter;
    let dir = config_dir(&app)?;
    let parsed: Value = serde_json::from_str(&patch).map_err(|e| format!("patch json: {e}"))?;
    let patch_obj = parsed.as_object().ok_or("patch must be an object")?;
    let mut current = read_settings(&dir);
    for (k, v) in patch_obj {
        if valid_entry(k, v) {
            current.insert(k.clone(), v.clone());
        }
        // invalid keys/values are silently dropped — defaults apply
    }
    write_atomic(&dir, &current)?;
    let out = values_json(&current);
    let _ = app.emit("settings-changed", out.clone());
    Ok(out.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tempdir() -> PathBuf {
        use std::sync::atomic::{AtomicU32, Ordering};
        static N: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "wbsettings-test-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn missing_file_yields_defaults() {
        let dir = tempdir();
        let values = read_settings(&dir);
        assert_eq!(values["language"], json!("system"));
        assert_eq!(values["theme"], json!("light"));
        assert_eq!(values["theme.palette"], json!("pure"));
        assert_eq!(values["shelf.displayMode"], json!("autoHide"));
        assert_eq!(values["shelf.hoverEffect"], json!("dock"));
        assert_eq!(values["motion.swap"], json!("stage"));
        assert_eq!(values["motion.slow"], json!(false));
        assert_eq!(values["export.keepRawHtml"], json!(false));
        assert_eq!(values["editor.focusParagraph"], json!(false));
        assert_eq!(values["editor.typewriterMode"], json!(false));
        assert_eq!(values["editor.fontSize"], json!("14"));
        assert_eq!(values["editor.lineWidth"], json!("standard"));
        assert_eq!(values["editor.tabSize"], json!("tab"));
        assert_eq!(values["editor.codeBlockTheme"], json!("follow"));
        assert_eq!(values["dailyNotes.folder"], json!("daily"));
        assert_eq!(values["dailyNotes.format"], json!("YYYY-MM-DD"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_read_roundtrip() {
        let dir = tempdir();
        let mut values = defaults();
        values.insert("theme".into(), json!("dark"));
        values.insert("theme.palette".into(), json!("warm"));
        values.insert("editor.fontSize".into(), json!("18"));
        values.insert("editor.lineWidth".into(), json!("wide"));
        write_atomic(&dir, &values).unwrap();
        let read = read_settings(&dir);
        assert_eq!(read["theme"], json!("dark"));
        assert_eq!(read["theme.palette"], json!("warm"));
        assert_eq!(read["editor.fontSize"], json!("18"));
        assert_eq!(read["editor.lineWidth"], json!("wide"));
        for choice in ["2", "4", "8", "tab"] {
            values.insert("editor.tabSize".into(), json!(choice));
            write_atomic(&dir, &values).unwrap();
            assert_eq!(read_settings(&dir)["editor.tabSize"], json!(choice));
        }
        for choice in ["follow", "dark"] {
            values.insert("editor.codeBlockTheme".into(), json!(choice));
            write_atomic(&dir, &values).unwrap();
            assert_eq!(read_settings(&dir)["editor.codeBlockTheme"], json!(choice));
        }
        assert_eq!(read["language"], json!("system")); // untouched default
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn invalid_enum_falls_back_to_default() {
        let dir = tempdir();
        let mut values = defaults();
        values.insert("theme".into(), json!("dark"));
        write_atomic(&dir, &values).unwrap();
        // corrupt the file with an invalid enum + unknown key + missing editor.tabSize
        let raw = json!({
            "version": 1,
            "values": {
                "theme": "neon",
                "theme.palette": "cyber",
                "editor.codeBlockTheme": "midnight",
                "hacked": true,
                "motion.slow": true
            }
        });
        fs::write(settings_path(&dir), raw.to_string()).unwrap();
        let read = read_settings(&dir);
        assert_eq!(read["theme"], json!("light")); // invalid ⇒ default
        assert_eq!(read["editor.codeBlockTheme"], json!("follow")); // invalid ⇒ default
        assert_eq!(read["theme.palette"], json!("pure")); // invalid ⇒ default
        assert_eq!(read["motion.slow"], json!(true)); // valid survives
        assert_eq!(read["editor.tabSize"], json!("tab")); // missing legacy key ⇒ default
        assert!(!read.contains_key("hacked"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn wrong_type_falls_back() {
        let dir = tempdir();
        let raw = json!({
            "version": 1,
            "values": {
                "motion.slow": "yes",
                "language": 42,
                "theme.palette": 123,
                "export.keepRawHtml": 1,
                "editor.focusParagraph": "true",
                "editor.typewriterMode": 1,
                "editor.fontSize": 18,
                "editor.lineWidth": "extra-huge",
                "editor.tabSize": 4
            }
        });
        fs::write(settings_path(&dir), raw.to_string()).unwrap();
        let read = read_settings(&dir);
        assert_eq!(read["motion.slow"], json!(false));
        assert_eq!(read["language"], json!("system"));
        assert_eq!(read["theme.palette"], json!("pure"));
        assert_eq!(read["export.keepRawHtml"], json!(false));
        assert_eq!(read["editor.focusParagraph"], json!(false));
        assert_eq!(read["editor.typewriterMode"], json!(false));
        assert_eq!(read["editor.fontSize"], json!("14"));
        assert_eq!(read["editor.lineWidth"], json!("standard"));
        assert_eq!(read["editor.tabSize"], json!("tab"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn version_mismatch_yields_defaults() {
        let dir = tempdir();
        let raw = json!({ "version": 99, "values": { "theme": "dark" } });
        fs::write(settings_path(&dir), raw.to_string()).unwrap();
        let read = read_settings(&dir);
        assert_eq!(read["theme"], json!("light"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_json_yields_defaults() {
        let dir = tempdir();
        fs::write(settings_path(&dir), "{{{").unwrap();
        let read = read_settings(&dir);
        assert_eq!(read["theme"], json!("light"));
        assert_eq!(read["theme.palette"], json!("pure"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn valid_entry_checks() {
        assert!(valid_entry("theme", &json!("dark")));
        assert!(!valid_entry("theme", &json!("blue")));
        assert!(valid_entry("theme.palette", &json!("warm")));
        assert!(valid_entry("theme.palette", &json!("pure")));
        assert!(!valid_entry("theme.palette", &json!("mono")));
        assert!(!valid_entry("theme.palette", &json!(1)));
        assert!(valid_entry("motion.slow", &json!(true)));
        assert!(!valid_entry("motion.slow", &json!("true")));
        assert!(valid_entry("export.keepRawHtml", &json!(true)));
        assert!(valid_entry("export.keepRawHtml", &json!(false)));
        assert!(!valid_entry("export.keepRawHtml", &json!("true")));
        assert!(valid_entry("editor.focusParagraph", &json!(true)));
        assert!(!valid_entry("editor.focusParagraph", &json!("yes")));
        assert!(valid_entry("editor.typewriterMode", &json!(true)));
        assert!(!valid_entry("editor.typewriterMode", &json!(1)));
        assert!(valid_entry("editor.fontSize", &json!("12")));
        assert!(valid_entry("editor.fontSize", &json!("13")));
        assert!(valid_entry("editor.fontSize", &json!("14")));
        assert!(valid_entry("editor.fontSize", &json!("16")));
        assert!(valid_entry("editor.fontSize", &json!("20")));
        assert!(!valid_entry("editor.fontSize", &json!("11")));
        assert!(!valid_entry("editor.fontSize", &json!("99")));
        assert!(!valid_entry("editor.fontSize", &json!(14)));
        assert!(valid_entry("editor.lineWidth", &json!("narrow")));
        assert!(valid_entry("editor.lineWidth", &json!("full")));
        assert!(!valid_entry("editor.lineWidth", &json!("huge")));
        assert!(valid_entry("editor.tabSize", &json!("2")));
        assert!(valid_entry("editor.tabSize", &json!("4")));
        assert!(valid_entry("editor.tabSize", &json!("8")));
        assert!(valid_entry("editor.tabSize", &json!("tab")));
        assert!(!valid_entry("editor.tabSize", &json!("3")));
        assert!(!valid_entry("editor.tabSize", &json!("0")));
        assert!(!valid_entry("editor.tabSize", &json!("16")));
        assert!(!valid_entry("editor.tabSize", &json!(4)));
        assert!(valid_entry("dailyNotes.folder", &json!("")));
        assert!(valid_entry("dailyNotes.folder", &json!("daily")));
        assert!(valid_entry("dailyNotes.folder", &json!("notes/daily")));
        assert!(valid_entry("dailyNotes.folder", &json!("Daily Notes")));
        assert!(!valid_entry("dailyNotes.folder", &json!("../escape")));
        assert!(!valid_entry("dailyNotes.folder", &json!("daily/../other")));
        assert!(!valid_entry("dailyNotes.folder", &json!("/etc/passwd")));
        assert!(!valid_entry("dailyNotes.folder", &json!("daily\\sub")));
        assert!(!valid_entry("dailyNotes.folder", &json!("C:/daily")));
        assert!(!valid_entry("dailyNotes.folder", &json!("daily\0x")));
        assert!(!valid_entry("dailyNotes.folder", &json!("daily/")));
        assert!(!valid_entry("dailyNotes.folder", &json!(42)));
        assert!(valid_entry("dailyNotes.format", &json!("YYYY-MM-DD")));
        assert!(valid_entry(
            "dailyNotes.format",
            &json!("YYYY/MM/YYYY-MM-DD")
        ));
        assert!(valid_entry("dailyNotes.format", &json!("YYYY/YYYY-MM-DD")));
        assert!(!valid_entry("dailyNotes.format", &json!("DD-MM-YYYY")));
        assert!(!valid_entry("dailyNotes.format", &json!(2026)));
        assert!(valid_entry("epub.paperTone", &json!("default")));
        assert!(valid_entry("epub.paperTone", &json!("ivory")));
        assert!(valid_entry("epub.paperTone", &json!("warm")));
        assert!(valid_entry("epub.paperTone", &json!("sage")));
        assert!(!valid_entry("epub.paperTone", &json!("sepia")));
        assert!(!valid_entry("epub.paperTone", &json!(123)));
        assert!(valid_entry("terminal.surfaceTone", &json!("default")));
        assert!(valid_entry("terminal.surfaceTone", &json!("mist")));
        assert!(valid_entry("terminal.surfaceTone", &json!("slate")));
        assert!(!valid_entry("terminal.surfaceTone", &json!("dark")));
        assert!(!valid_entry("terminal.surfaceTone", &json!(42)));
        assert!(!valid_entry("unknown.key", &json!("x")));
    }

    #[test]
    fn terminal_surface_tone_persists_valid_values_and_falls_back_on_invalid() {
        let dir = tempdir();
        let raw = json!({
            "version": 1,
            "values": {
                "terminal.surfaceTone": "obsidian"
            }
        });
        fs::write(settings_path(&dir), raw.to_string()).unwrap();
        let read = read_settings(&dir);
        assert_eq!(read["terminal.surfaceTone"], json!("default"));

        for tone in ["default", "mist", "slate"] {
            let mut valid = defaults();
            valid.insert("terminal.surfaceTone".into(), json!(tone));
            write_atomic(&dir, &valid).unwrap();
            let read_valid = read_settings(&dir);
            assert_eq!(read_valid["terminal.surfaceTone"], json!(tone));
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn epub_paper_tone_persists_valid_values_and_falls_back_on_invalid() {
        let dir = tempdir();
        let raw = json!({
            "version": 1,
            "values": {
                "epub.paperTone": "neon-green"
            }
        });
        fs::write(settings_path(&dir), raw.to_string()).unwrap();
        let read = read_settings(&dir);
        assert_eq!(read["epub.paperTone"], json!("default"));

        for tone in ["default", "ivory", "warm", "sage"] {
            let mut valid = defaults();
            valid.insert("epub.paperTone".into(), json!(tone));
            write_atomic(&dir, &valid).unwrap();
            let read_valid = read_settings(&dir);
            assert_eq!(read_valid["epub.paperTone"], json!(tone));
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn daily_notes_invalid_folder_and_format_fall_back_to_defaults() {
        let dir = tempdir();
        let raw = json!({
            "version": 1,
            "values": {
                "dailyNotes.folder": "../escape",
                "dailyNotes.format": "MM/DD/YYYY"
            }
        });
        fs::write(settings_path(&dir), raw.to_string()).unwrap();
        let read = read_settings(&dir);
        assert_eq!(read["dailyNotes.folder"], json!("daily"));
        assert_eq!(read["dailyNotes.format"], json!("YYYY-MM-DD"));

        let mut valid = defaults();
        valid.insert("dailyNotes.folder".into(), json!("journal/2026"));
        valid.insert("dailyNotes.format".into(), json!("YYYY/MM/YYYY-MM-DD"));
        write_atomic(&dir, &valid).unwrap();
        let read_valid = read_settings(&dir);
        assert_eq!(read_valid["dailyNotes.folder"], json!("journal/2026"));
        assert_eq!(read_valid["dailyNotes.format"], json!("YYYY/MM/YYYY-MM-DD"));
        let _ = fs::remove_dir_all(&dir);
    }
}
