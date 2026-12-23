//! Password-free SSH bookmark store (`ssh-hosts.json`, ADR 0018 §2.2, Issue #193).
//!
//! Stored in `app_config_dir()/ssh-hosts.json` using atomic write (`.tmp` +
//! `rename`) and POSIX `0600` permissions. Schema strictly forbids passwords,
//! passphrases, private key paths, or raw SSH flags (`deny_unknown_fields`).

use crate::terminal::ssh_config::{
    validate_display_label, validate_ssh_host, validate_ssh_port, validate_ssh_user,
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

const VERSION: u32 = 1;
const FILE_NAME: &str = "ssh-hosts.json";
const MAX_SAVED_HOSTS: usize = 256;
const MAX_ID_LEN: usize = 64;

static ID_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshSavedHost {
    pub id: String,
    pub name: String,
    pub host: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SshSavedHostInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub host: String,
    #[serde(default)]
    pub user: Option<String>,
    #[serde(default)]
    pub port: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SshHostsFile {
    version: u32,
    hosts: Vec<SshSavedHost>,
}

fn hosts_path(dir: &Path) -> PathBuf {
    dir.join(FILE_NAME)
}

fn config_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    app.path()
        .app_config_dir()
        .map_err(|e| format!("app config dir: {e}"))
}

fn validate_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_ID_LEN {
        return Err("SSH bookmark id must be 1..=64 characters".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("SSH bookmark id contains invalid characters".to_string());
    }
    Ok(trimmed.to_string())
}

fn next_bookmark_id() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let seq = ID_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("ssh-{ms}-{seq}")
}

fn validate_saved_entry(entry: &SshSavedHost) -> bool {
    if validate_id(&entry.id).is_err() {
        return false;
    }
    if validate_display_label(&entry.name, "SSH bookmark name").is_err() {
        return false;
    }
    if validate_ssh_host(&entry.host).is_err() {
        return false;
    }
    if let Some(u) = entry.user.as_deref() {
        if validate_ssh_user(u).is_err() {
            return false;
        }
    }
    if let Some(p) = entry.port {
        if validate_ssh_port(p as u32).is_err() {
            return false;
        }
    }
    true
}

/// Reads and sanitizes `ssh-hosts.json`. Missing, corrupt, or version-mismatched
/// files fall back cleanly to an empty list.
pub fn read_saved_hosts(dir: &Path) -> Vec<SshSavedHost> {
    let Ok(bytes) = fs::read(hosts_path(dir)) else {
        return Vec::new();
    };
    let Ok(parsed) = serde_json::from_slice::<SshHostsFile>(&bytes) else {
        return Vec::new();
    };
    if parsed.version != VERSION {
        return Vec::new();
    }
    let mut seen = std::collections::HashSet::new();
    parsed
        .hosts
        .into_iter()
        .filter(|h| validate_saved_entry(h) && seen.insert(h.id.clone()))
        .take(MAX_SAVED_HOSTS)
        .collect()
}

fn write_atomic(dir: &Path, hosts: &[SshSavedHost]) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("ssh hosts dir: {e}"))?;
    let payload = SshHostsFile {
        version: VERSION,
        hosts: hosts.to_vec(),
    };
    let body = serde_json::to_vec_pretty(&payload).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!(
        "{FILE_NAME}.{}.{}.tmp",
        std::process::id(),
        ID_SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    fs::write(&tmp, body).map_err(|e| format!("ssh hosts write: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, hosts_path(dir)).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("ssh hosts rename: {e}")
    })?;
    Ok(())
}

pub fn upsert_saved_host(dir: &Path, input: SshSavedHostInput) -> Result<SshSavedHost, String> {
    let name = validate_display_label(&input.name, "SSH bookmark name")?;
    let host = validate_ssh_host(input.host.trim())?;
    let user = match input
        .user
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(u) => Some(validate_ssh_user(u)?),
        None => None,
    };
    let port = match input.port {
        Some(p) => Some(validate_ssh_port(p)?),
        None => None,
    };
    let id = match input.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw_id) => validate_id(raw_id)?,
        None => next_bookmark_id(),
    };

    let record = SshSavedHost {
        id: id.clone(),
        name,
        host,
        user,
        port,
    };

    let mut hosts = read_saved_hosts(dir);
    if let Some(existing) = hosts.iter_mut().find(|h| h.id == id) {
        *existing = record.clone();
    } else {
        if hosts.len() >= MAX_SAVED_HOSTS {
            return Err(format!(
                "SSH bookmarks limit reached ({MAX_SAVED_HOSTS} hosts)"
            ));
        }
        hosts.push(record.clone());
    }
    write_atomic(dir, &hosts)?;
    Ok(record)
}

pub fn delete_saved_host(dir: &Path, id: &str) -> Result<bool, String> {
    let clean_id = validate_id(id)?;
    let mut hosts = read_saved_hosts(dir);
    let before = hosts.len();
    hosts.retain(|h| h.id != clean_id);
    if hosts.len() == before {
        return Ok(false);
    }
    write_atomic(dir, &hosts)?;
    Ok(true)
}

#[tauri::command]
pub fn ssh_saved_hosts_list(app: tauri::AppHandle) -> Result<Vec<SshSavedHost>, String> {
    let dir = config_dir(&app)?;
    Ok(read_saved_hosts(&dir))
}

#[tauri::command]
pub fn ssh_saved_host_upsert(
    app: tauri::AppHandle,
    input: SshSavedHostInput,
) -> Result<SshSavedHost, String> {
    let dir = config_dir(&app)?;
    upsert_saved_host(&dir, input)
}

#[tauri::command]
pub fn ssh_saved_host_delete(app: tauri::AppHandle, id: String) -> Result<bool, String> {
    let dir = config_dir(&app)?;
    delete_saved_host(&dir, &id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU32;

    fn tempdir() -> PathBuf {
        static N: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "wb-ssh-hosts-test-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn upsert_list_update_delete_roundtrip_and_0600_mode() {
        let dir = tempdir();
        assert!(read_saved_hosts(&dir).is_empty());

        let created = upsert_saved_host(
            &dir,
            SshSavedHostInput {
                id: None,
                name: "Prod Web".into(),
                host: "10.0.0.5".into(),
                user: Some("deploy".into()),
                port: Some(2222),
            },
        )
        .unwrap();
        assert!(!created.id.is_empty());
        assert_eq!(created.name, "Prod Web");
        assert_eq!(created.host, "10.0.0.5");
        assert_eq!(created.user.as_deref(), Some("deploy"));
        assert_eq!(created.port, Some(2222));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(hosts_path(&dir)).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        // Update existing bookmark in place by id.
        let updated = upsert_saved_host(
            &dir,
            SshSavedHostInput {
                id: Some(created.id.clone()),
                name: "Prod Web Primary".into(),
                host: "10.0.0.6".into(),
                user: Some("   ".into()), // blank trims to None
                port: None,
            },
        )
        .unwrap();
        assert_eq!(updated.id, created.id);
        assert_eq!(updated.user, None);
        assert_eq!(updated.port, None);
        assert_eq!(read_saved_hosts(&dir), vec![updated.clone()]);

        // Delete existing & non-existent.
        assert!(delete_saved_host(&dir, &created.id).unwrap());
        assert!(!delete_saved_host(&dir, &created.id).unwrap());
        assert!(read_saved_hosts(&dir).is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_or_wrong_version_json_falls_back_to_empty() {
        let dir = tempdir();
        fs::write(hosts_path(&dir), "{ not valid json").unwrap();
        assert!(read_saved_hosts(&dir).is_empty());

        fs::write(hosts_path(&dir), r#"{"version":99,"hosts":[]}"#).unwrap();
        assert!(read_saved_hosts(&dir).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_invalid_host_user_port_and_unknown_credential_fields() {
        let dir = tempdir();

        assert!(upsert_saved_host(
            &dir,
            SshSavedHostInput {
                id: None,
                name: "Bad".into(),
                host: "-oProxyCommand=id".into(),
                user: None,
                port: None,
            }
        )
        .is_err());

        assert!(upsert_saved_host(
            &dir,
            SshSavedHostInput {
                id: None,
                name: "Bad Port 0".into(),
                host: "example.com".into(),
                user: None,
                port: Some(0),
            }
        )
        .is_err());

        assert!(upsert_saved_host(
            &dir,
            SshSavedHostInput {
                id: None,
                name: "Bad Port 70000".into(),
                host: "example.com".into(),
                user: None,
                port: Some(70000),
            }
        )
        .is_err());

        // deny_unknown_fields blocks password / privateKey injection at deserialization time.
        let with_password = r#"{"name":"Prod","host":"10.0.0.5","password":"secret"}"#;
        assert!(serde_json::from_str::<SshSavedHostInput>(with_password).is_err());
        let with_key = r#"{"name":"Prod","host":"10.0.0.5","privateKey":"/tmp/id_rsa"}"#;
        assert!(serde_json::from_str::<SshSavedHostInput>(with_key).is_err());

        let _ = fs::remove_dir_all(&dir);
    }
}
