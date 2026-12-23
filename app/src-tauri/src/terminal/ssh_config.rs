//! Read-only `$HOME/.ssh/config` host parser and shared SSH token validators
//! (ADR 0018 §2.1 & §2.2, Issue #193).
//!
//! Security boundary:
//! - Strictly read-only access confined inside canonicalized `$HOME/.ssh/`.
//! - `Include` directives reject `..` / absolute paths / symlinks escaping
//!   `$HOME/.ssh/`, enforce max recursion depth <= 4, cycle detection via
//!   canonical path set, total bytes cap <= 1 MiB, and host count cap <= 512.
//! - Explicitly refuses private key / credential filenames (`id_*`, `*.pem`,
//!   `*.key`, `*.pub`, `known_hosts*`, `authorized_keys*`).
//! - Never modifies `$HOME/.ssh/config` and never parses or exposes private keys.

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

pub const MAX_SSH_TOKEN_LEN: usize = 255;
pub const MAX_BOOKMARK_NAME_LEN: usize = 128;
pub const MAX_INCLUDE_DEPTH: usize = 4;
pub const MAX_TOTAL_CONFIG_BYTES: usize = 1024 * 1024;
pub const MAX_CONFIG_HOSTS: usize = 512;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshConfigHost {
    pub alias: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
}

const DISALLOWED_SHELL_CHARS: &[char] = &[
    '\\', ';', '|', '&', '$', '`', '(', ')', '<', '>', '"', '\'', '!', '*', '?',
];

fn validate_common_ssh_token(raw: &str, label: &str) -> Result<String, String> {
    if raw.is_empty() {
        return Err(format!("SSH {label} must not be empty"));
    }
    if raw.len() > MAX_SSH_TOKEN_LEN {
        return Err(format!(
            "SSH {label} exceeds {MAX_SSH_TOKEN_LEN} byte limit"
        ));
    }
    if raw.starts_with('-') {
        return Err(format!(
            "SSH {label} must not start with '-' (option injection rejected)"
        ));
    }
    for ch in raw.chars() {
        if ch == '\0' || ch.is_control() || ch.is_whitespace() {
            return Err(format!(
                "SSH {label} contains disallowed whitespace or control characters"
            ));
        }
        if DISALLOWED_SHELL_CHARS.contains(&ch) {
            return Err(format!("SSH {label} contains disallowed character '{ch}'"));
        }
    }
    Ok(raw.to_string())
}

/// Validates an OpenSSH config `Host` alias before passing to `ssh -- <alias>`.
pub fn validate_ssh_alias(raw: &str) -> Result<String, String> {
    let token = validate_common_ssh_token(raw, "alias")?;
    if token.contains('/') {
        return Err("SSH alias must not contain '/'".to_string());
    }
    Ok(token)
}

/// Validates a direct SSH hostname / IP literal (rejects `@` and `/`).
pub fn validate_ssh_host(raw: &str) -> Result<String, String> {
    let token = validate_common_ssh_token(raw, "host")?;
    if token.contains('@') || token.contains('/') {
        return Err("SSH host must not contain '@' or '/'".to_string());
    }
    Ok(token)
}

/// Validates an SSH username (rejects `@`, `:`, and `/`).
pub fn validate_ssh_user(raw: &str) -> Result<String, String> {
    let token = validate_common_ssh_token(raw, "user")?;
    if token.contains('@') || token.contains(':') || token.contains('/') {
        return Err("SSH user must not contain '@', ':', or '/'".to_string());
    }
    Ok(token)
}

/// Validates an SSH TCP port strictly within `1..=65535`.
pub fn validate_ssh_port(port: u32) -> Result<u16, String> {
    if port == 0 || port > u16::MAX as u32 {
        return Err(format!("SSH port must be between 1 and 65535 (got {port})"));
    }
    Ok(port as u16)
}

/// Validates a display name / label for bookmarks or direct sessions.
pub fn validate_display_label(raw: &str, field: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("{field} must not be empty"));
    }
    if trimmed.len() > MAX_BOOKMARK_NAME_LEN {
        return Err(format!(
            "{field} exceeds {MAX_BOOKMARK_NAME_LEN} byte limit"
        ));
    }
    if trimmed.chars().any(|c| c == '\0' || c.is_control()) {
        return Err(format!("{field} contains disallowed control characters"));
    }
    Ok(trimmed.to_string())
}

fn is_forbidden_ssh_filename(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return true;
    };
    let lower = name.to_ascii_lowercase();
    lower.starts_with("id_")
        || lower.starts_with("known_hosts")
        || lower.starts_with("authorized_keys")
        || lower.ends_with(".pem")
        || lower.ends_with(".key")
        || lower.ends_with(".pub")
        || lower.ends_with(".ppk")
}

/// Simple `*` / `?` wildcard matcher for a single filename segment (no new crates).
fn simple_glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_pi, mut star_ti) = (None, 0usize);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_pi = Some(pi);
            star_ti = ti;
            pi += 1;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_ti += 1;
            ti = star_ti;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

/// Resolves an OpenSSH `Include` token against `home` and `canon_ssh_dir`,
/// expanding a filename-level `*`/`?` glob when present. All returned paths are
/// canonicalized and strictly verified to stay inside `canon_ssh_dir`.
fn resolve_include_candidates(
    pattern: &str,
    home_dir: &Path,
    canon_ssh_dir: &Path,
) -> Vec<PathBuf> {
    let trimmed = pattern.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Vec::new();
    }

    let raw_path = if let Some(rest) = trimmed.strip_prefix("~/") {
        home_dir.join(rest)
    } else if let Some(rest) = trimmed.strip_prefix("~\\") {
        home_dir.join(rest)
    } else {
        let p = Path::new(trimmed);
        if p.is_absolute() {
            p.to_path_buf()
        } else {
            canon_ssh_dir.join(p)
        }
    };

    let has_glob = trimmed.contains('*') || trimmed.contains('?');
    if !has_glob {
        return vec![raw_path];
    }

    let Some(parent) = raw_path.parent() else {
        return Vec::new();
    };
    let Some(file_pat) = raw_path.file_name().and_then(|s| s.to_str()) else {
        return Vec::new();
    };
    let Ok(canon_parent) = fs::canonicalize(parent) else {
        return Vec::new();
    };
    if !canon_parent.starts_with(canon_ssh_dir) {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(&canon_parent) else {
        return Vec::new();
    };
    let mut matched = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if simple_glob_match(file_pat, name_str) {
            matched.push(entry.path());
        }
    }
    matched.sort();
    matched
}

/// Splits an OpenSSH config line into keyword + argument tokens, handling
/// quotes, `=` separator, and `#` comments outside quotes.
fn tokenize_ssh_config_line(line: &str) -> Option<(String, Vec<String>)> {
    // Strip comments starting at `#` outside double quotes.
    let mut cleaned = String::with_capacity(line.len());
    let mut in_quotes = false;
    for ch in line.chars() {
        if ch == '"' {
            in_quotes = !in_quotes;
            cleaned.push(ch);
        } else if ch == '#' && !in_quotes {
            break;
        } else {
            cleaned.push(ch);
        }
    }
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return None;
    }

    // Parse tokens: quotes group spaces; `=` separates keyword from first value
    // (e.g. `Port=2222`, `Port = 2222`).
    let mut tokens: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    let mut chars = trimmed.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '"' {
            quoted = !quoted;
            continue;
        }
        if !quoted && ch.is_whitespace() {
            if !cur.is_empty() {
                tokens.push(std::mem::take(&mut cur));
            }
            continue;
        }
        if !quoted && ch == '=' && (tokens.is_empty() || (tokens.len() == 1 && cur.is_empty())) {
            if !cur.is_empty() {
                tokens.push(std::mem::take(&mut cur));
            }
            // Consume any whitespace immediately after `=`.
            while let Some(&next) = chars.peek() {
                if next.is_whitespace() {
                    chars.next();
                } else {
                    break;
                }
            }
            continue;
        }
        cur.push(ch);
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }
    if tokens.is_empty() {
        return None;
    }
    let keyword = tokens.remove(0).to_ascii_lowercase();
    Some((keyword, tokens))
}

struct ParseCtx<'a> {
    home_dir: &'a Path,
    canon_ssh_dir: &'a Path,
    visited: HashSet<PathBuf>,
    bytes_remaining: usize,
    hosts: Vec<SshConfigHost>,
    alias_to_idx: HashMap<String, usize>,
}

impl<'a> ParseCtx<'a> {
    fn read_confined(&mut self, candidate: &Path) -> Option<String> {
        if self.bytes_remaining == 0 {
            return None;
        }
        let canon = fs::canonicalize(candidate).ok()?;
        if !canon.starts_with(self.canon_ssh_dir) {
            return None;
        }
        if is_forbidden_ssh_filename(&canon) {
            return None;
        }
        let meta = fs::metadata(&canon).ok()?;
        if !meta.is_file() {
            return None;
        }
        if !self.visited.insert(canon.clone()) {
            // Cycle guard: already parsed this canonical file.
            return None;
        }
        let file = File::open(&canon).ok()?;
        let mut buf = Vec::new();
        let limit = self.bytes_remaining as u64;
        file.take(limit).read_to_end(&mut buf).ok()?;
        self.bytes_remaining = self.bytes_remaining.saturating_sub(buf.len());
        Some(String::from_utf8_lossy(&buf).into_owned())
    }

    fn parse_file(&mut self, candidate: &Path, depth: usize) {
        if depth > MAX_INCLUDE_DEPTH || self.hosts.len() >= MAX_CONFIG_HOSTS {
            return;
        }
        let Some(content) = self.read_confined(candidate) else {
            return;
        };

        let mut active_indices: Vec<usize> = Vec::new();
        let mut in_match = false;

        for line in content.lines() {
            let Some((kw, args)) = tokenize_ssh_config_line(line) else {
                continue;
            };
            match kw.as_str() {
                "match" => {
                    in_match = true;
                    active_indices.clear();
                }
                "include" => {
                    if in_match || depth >= MAX_INCLUDE_DEPTH {
                        continue;
                    }
                    for pat in args {
                        let candidates =
                            resolve_include_candidates(&pat, self.home_dir, self.canon_ssh_dir);
                        for next_path in candidates {
                            self.parse_file(&next_path, depth + 1);
                            if self.hosts.len() >= MAX_CONFIG_HOSTS || self.bytes_remaining == 0 {
                                return;
                            }
                        }
                    }
                }
                "host" => {
                    in_match = false;
                    active_indices.clear();
                    for pat in args {
                        if pat.contains('*') || pat.contains('?') || pat.contains('!') {
                            continue;
                        }
                        let Ok(alias) = validate_ssh_alias(&pat) else {
                            continue;
                        };
                        if let Some(&existing_idx) = self.alias_to_idx.get(&alias) {
                            active_indices.push(existing_idx);
                        } else if self.hosts.len() < MAX_CONFIG_HOSTS {
                            let idx = self.hosts.len();
                            self.alias_to_idx.insert(alias.clone(), idx);
                            self.hosts.push(SshConfigHost {
                                alias,
                                host_name: None,
                                user: None,
                                port: None,
                            });
                            active_indices.push(idx);
                        }
                    }
                }
                "hostname" => {
                    if in_match || active_indices.is_empty() {
                        continue;
                    }
                    if let Some(val) = args.first() {
                        if let Ok(clean) = validate_ssh_host(val) {
                            for &idx in &active_indices {
                                if self.hosts[idx].host_name.is_none() {
                                    self.hosts[idx].host_name = Some(clean.clone());
                                }
                            }
                        }
                    }
                }
                "user" => {
                    if in_match || active_indices.is_empty() {
                        continue;
                    }
                    if let Some(val) = args.first() {
                        if let Ok(clean) = validate_ssh_user(val) {
                            for &idx in &active_indices {
                                if self.hosts[idx].user.is_none() {
                                    self.hosts[idx].user = Some(clean.clone());
                                }
                            }
                        }
                    }
                }
                "port" => {
                    if in_match || active_indices.is_empty() {
                        continue;
                    }
                    if let Some(val) = args.first() {
                        if let Ok(raw_port) = val.parse::<u32>() {
                            if let Ok(valid_port) = validate_ssh_port(raw_port) {
                                for &idx in &active_indices {
                                    if self.hosts[idx].port.is_none() {
                                        self.hosts[idx].port = Some(valid_port);
                                    }
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }
}

/// Parses `$HOME/.ssh/config` strictly read-only for the given `home_dir`.
/// Returns an empty list when `~/.ssh` or `~/.ssh/config` does not exist.
pub fn parse_ssh_config_for_home(home_dir: &Path) -> Vec<SshConfigHost> {
    let ssh_dir = home_dir.join(".ssh");
    let Ok(canon_ssh_dir) = fs::canonicalize(&ssh_dir) else {
        return Vec::new();
    };
    if !canon_ssh_dir.is_dir() {
        return Vec::new();
    }
    let root_config = canon_ssh_dir.join("config");
    let mut ctx = ParseCtx {
        home_dir,
        canon_ssh_dir: &canon_ssh_dir,
        visited: HashSet::new(),
        bytes_remaining: MAX_TOTAL_CONFIG_BYTES,
        hosts: Vec::new(),
        alias_to_idx: HashMap::new(),
    };
    ctx.parse_file(&root_config, 0);
    ctx.hosts
}

#[tauri::command]
pub fn ssh_list_config_hosts() -> Result<Vec<SshConfigHost>, String> {
    let Some(home) = super::home_dir_from_env() else {
        return Ok(Vec::new());
    };
    Ok(parse_ssh_config_for_home(&home))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    fn make_temp_home() -> PathBuf {
        static N: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "wb-ssh-config-test-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join(".ssh")).unwrap();
        dir
    }

    #[test]
    fn missing_ssh_config_returns_empty() {
        let home = make_temp_home();
        assert!(parse_ssh_config_for_home(&home).is_empty());
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn parses_multiple_hosts_case_insensitive_comments_and_filters_wildcards_and_match() {
        let home = make_temp_home();
        let config = r#"
# Top comment
Host prod-web prod-api # inline comment
    HostName 10.0.0.5
    USER deploy
    port = 2222

Host *
    ServerAliveInterval 60
    IdentityFile ~/.ssh/id_ed25519

Host *.staging !blocked-host bastion
    hostname=bastion.example.com
    User ops

Match host prod-web exec "true"
    HostName overridden.invalid
    User root
    Port 9999

Host -oProxyCommand=id bad-dash
    HostName 127.0.0.1

HOST db-primary
    HostName 192.168.1.20
    Port 54322
"#;
        fs::write(home.join(".ssh/config"), config).unwrap();
        let hosts = parse_ssh_config_for_home(&home);
        assert_eq!(
            hosts,
            vec![
                SshConfigHost {
                    alias: "prod-web".into(),
                    host_name: Some("10.0.0.5".into()),
                    user: Some("deploy".into()),
                    port: Some(2222),
                },
                SshConfigHost {
                    alias: "prod-api".into(),
                    host_name: Some("10.0.0.5".into()),
                    user: Some("deploy".into()),
                    port: Some(2222),
                },
                SshConfigHost {
                    alias: "bastion".into(),
                    host_name: Some("bastion.example.com".into()),
                    user: Some("ops".into()),
                    port: None,
                },
                SshConfigHost {
                    alias: "bad-dash".into(),
                    host_name: Some("127.0.0.1".into()),
                    user: None,
                    port: None,
                },
                SshConfigHost {
                    alias: "db-primary".into(),
                    host_name: Some("192.168.1.20".into()),
                    user: None,
                    port: Some(54322),
                },
            ]
        );
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn resolves_confined_subdir_include_glob_and_stops_cycles_and_depth_limit() {
        let home = make_temp_home();
        let conf_d = home.join(".ssh/config.d");
        fs::create_dir_all(&conf_d).unwrap();

        // Depth chain: config (0) -> d1 (1) -> d2 (2) -> d3 (3) -> d4 (4) -> d5 (5, truncated)
        fs::write(
            home.join(".ssh/config"),
            "Include config.d/*.conf\nInclude d1.conf\nHost root-host\n  HostName 1.1.1.1\n",
        )
        .unwrap();
        fs::write(
            conf_d.join("a.conf"),
            "Host sub-a\n  HostName 10.1.1.1\n  User alice\n",
        )
        .unwrap();
        // Cycle back to root config must terminate cleanly.
        fs::write(
            conf_d.join("b.conf"),
            "Include ../config\nHost sub-b\n  HostName 10.1.1.2\n",
        )
        .unwrap();
        fs::write(home.join(".ssh/d1.conf"), "Include d2.conf\nHost h1\n").unwrap();
        fs::write(home.join(".ssh/d2.conf"), "Include d3.conf\nHost h2\n").unwrap();
        fs::write(home.join(".ssh/d3.conf"), "Include d4.conf\nHost h3\n").unwrap();
        fs::write(home.join(".ssh/d4.conf"), "Include d5.conf\nHost h4\n").unwrap();
        fs::write(home.join(".ssh/d5.conf"), "Host h5-too-deep\n").unwrap();

        let aliases: Vec<String> = parse_ssh_config_for_home(&home)
            .into_iter()
            .map(|h| h.alias)
            .collect();
        assert_eq!(
            aliases,
            vec!["sub-a", "sub-b", "h4", "h3", "h2", "h1", "root-host"]
        );
        assert!(!aliases.contains(&"h5-too-deep".to_string()));
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn rejects_include_outside_ssh_dir_and_forbidden_key_files() {
        let home = make_temp_home();
        let outside = home.join("outside.conf");
        fs::write(&outside, "Host leaked-outside\n  HostName 9.9.9.9\n").unwrap();
        // Private key / known_hosts inside .ssh must never be read even if explicitly Included.
        fs::write(home.join(".ssh/id_ed25519"), "Host leaked-key\n").unwrap();
        fs::write(home.join(".ssh/known_hosts"), "Host leaked-known\n").unwrap();

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, home.join(".ssh/escape-link.conf")).unwrap();
        }

        let config = format!(
            "Include /etc/passwd\nInclude ../outside.conf\nInclude {}\nInclude escape-link.conf\nInclude id_ed25519\nInclude known_hosts\nHost safe-host\n  HostName 10.0.0.1\n",
            outside.display()
        );
        fs::write(home.join(".ssh/config"), config).unwrap();

        let aliases: Vec<String> = parse_ssh_config_for_home(&home)
            .into_iter()
            .map(|h| h.alias)
            .collect();
        assert_eq!(aliases, vec!["safe-host"]);
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn enforces_total_bytes_budget() {
        let home = make_temp_home();
        // Create a config larger than 1 MiB with a host at the very end.
        let mut big = String::with_capacity(MAX_TOTAL_CONFIG_BYTES + 1024);
        big.push_str("Host first-host\n  HostName 10.0.0.1\n");
        while big.len() < MAX_TOTAL_CONFIG_BYTES + 256 {
            big.push_str("# padding line to exceed one megabyte cap safely\n");
        }
        big.push_str("Host past-cap-host\n  HostName 10.0.0.2\n");
        fs::write(home.join(".ssh/config"), big).unwrap();

        let aliases: Vec<String> = parse_ssh_config_for_home(&home)
            .into_iter()
            .map(|h| h.alias)
            .collect();
        assert_eq!(aliases, vec!["first-host"]);
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn validator_rejects_option_injection_and_malformed_inputs() {
        assert!(validate_ssh_alias("prod-web.us_1").is_ok());
        assert!(validate_ssh_host("10.0.0.5").is_ok());
        assert!(validate_ssh_host("example.com").is_ok());
        assert!(validate_ssh_host("2001:db8::1").is_ok());
        assert!(validate_ssh_user("alice_ops").is_ok());
        assert_eq!(validate_ssh_port(22).unwrap(), 22);
        assert_eq!(validate_ssh_port(65535).unwrap(), 65535);

        for bad in [
            "",
            "-oProxyCommand=id",
            "--help",
            "-p",
            "host name",
            "host\nname",
            "host\0name",
            "host;id",
            "host|cat",
            "host&id",
            "host$USER",
            "host`id`",
            "host\\name",
            "../etc",
        ] {
            assert!(
                validate_ssh_alias(bad).is_err(),
                "alias should reject {bad:?}"
            );
            assert!(
                validate_ssh_host(bad).is_err(),
                "host should reject {bad:?}"
            );
            assert!(
                validate_ssh_user(bad).is_err(),
                "user should reject {bad:?}"
            );
        }

        assert!(validate_ssh_host("alice@example.com").is_err());
        assert!(validate_ssh_user("alice@example.com").is_err());
        assert!(validate_ssh_user("alice:22").is_err());
        assert!(validate_ssh_port(0).is_err());
        assert!(validate_ssh_port(65536).is_err());
        assert!(validate_ssh_port(70000).is_err());
    }
}
