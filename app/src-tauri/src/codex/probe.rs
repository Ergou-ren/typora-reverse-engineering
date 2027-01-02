//! Safe Codex CLI binary discovery, enriched PATH construction, and version probing.

use super::types::{CodexProbeResult, PROBE_TIMEOUT};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub(super) fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        (meta.permissions().mode() & 0o111) != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

pub(super) fn candidate_binary_names() -> &'static [&'static str] {
    #[cfg(windows)]
    {
        &["codex.exe", "codex.cmd", "codex.bat", "codex"]
    }
    #[cfg(not(windows))]
    {
        &["codex"]
    }
}

/// Builds the ordered list of safe search directories for `codex` without invoking any shell.
pub(super) fn collect_search_dirs(
    path_env: Option<&std::ffi::OsStr>,
    home: Option<&Path>,
) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let mut push_unique = |dir: PathBuf| {
        if !dir.as_os_str().is_empty() && !dirs.iter().any(|existing| existing == &dir) {
            dirs.push(dir);
        }
    };

    if let Some(raw_path) = path_env {
        for dir in std::env::split_paths(raw_path) {
            push_unique(dir);
        }
    }

    #[cfg(not(windows))]
    {
        push_unique(PathBuf::from("/opt/homebrew/bin"));
        push_unique(PathBuf::from("/usr/local/bin"));
        if let Some(home_dir) = home {
            // ~/.nvm/versions/node/*/bin sorted descending so the newest installed node wins.
            let nvm_nodes = home_dir.join(".nvm").join("versions").join("node");
            if let Ok(entries) = std::fs::read_dir(&nvm_nodes) {
                let mut version_dirs: Vec<PathBuf> = entries
                    .filter_map(|e| e.ok())
                    .map(|e| e.path())
                    .filter(|p| p.is_dir())
                    .collect();
                version_dirs.sort_by(|a, b| b.file_name().cmp(&a.file_name()));
                for ver in version_dirs {
                    push_unique(ver.join("bin"));
                }
            }
            push_unique(home_dir.join(".npm-global").join("bin"));
            push_unique(home_dir.join(".local").join("bin"));
            push_unique(home_dir.join(".cargo").join("bin"));
            push_unique(home_dir.join(".volta").join("bin"));
            push_unique(home_dir.join(".bun").join("bin"));
            push_unique(home_dir.join(".pnpm-global").join("bin"));
            push_unique(home_dir.join("Library").join("pnpm"));
            push_unique(
                home_dir
                    .join(".fnm")
                    .join("aliases")
                    .join("default")
                    .join("bin"),
            );
            push_unique(home_dir.join(".asdf").join("shims"));
            push_unique(home_dir.join(".mise").join("shims"));
            push_unique(
                home_dir
                    .join(".local")
                    .join("share")
                    .join("mise")
                    .join("shims"),
            );
            push_unique(home_dir.join(".nodenv").join("shims"));
        }
    }

    #[cfg(windows)]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            push_unique(PathBuf::from(appdata).join("npm"));
        }
        if let Some(local_appdata) = std::env::var_os("LOCALAPPDATA") {
            push_unique(PathBuf::from(local_appdata).join("Programs"));
        }
        if let Some(home_dir) = home {
            push_unique(home_dir.join(".cargo").join("bin"));
            push_unique(home_dir.join(".volta").join("bin"));
        }
    }

    dirs
}

pub(super) fn find_named_binary_in_dirs(dirs: &[PathBuf], names: &[&str]) -> Option<PathBuf> {
    for dir in dirs {
        for name in names {
            let candidate = dir.join(name);
            if is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

pub(super) fn find_codex_binary_in_dirs(dirs: &[PathBuf]) -> Option<PathBuf> {
    find_named_binary_in_dirs(dirs, candidate_binary_names())
}

pub(super) fn npm_binary_names() -> &'static [&'static str] {
    #[cfg(windows)]
    {
        &["npm.cmd", "npm.exe", "npm"]
    }
    #[cfg(not(windows))]
    {
        &["npm"]
    }
}

pub(super) fn brew_binary_names() -> &'static [&'static str] {
    #[cfg(windows)]
    {
        &[]
    }
    #[cfg(not(windows))]
    {
        &["brew"]
    }
}

/// Strictly allowlisted package-manager specs for one-click Codex CLI installation.
/// Never accepts arbitrary command strings or invokes a shell.
pub(super) fn resolve_installer_spec(
    method: &str,
    dirs: &[PathBuf],
) -> Result<(PathBuf, &'static [&'static str], &'static str), String> {
    match method {
        "npm" => {
            let bin = find_named_binary_in_dirs(dirs, npm_binary_names()).ok_or_else(|| {
                "npm was not found in PATH or standard install directories".to_string()
            })?;
            Ok((
                bin,
                &["install", "-g", "@openai/codex"],
                "npm install -g @openai/codex",
            ))
        }
        "brew" => {
            let bin = find_named_binary_in_dirs(dirs, brew_binary_names()).ok_or_else(|| {
                "brew was not found in PATH or standard install directories".to_string()
            })?;
            Ok((
                bin,
                &["install", "--cask", "codex"],
                "brew install --cask codex",
            ))
        }
        other => Err(format!(
            "unsupported install method '{other}' (allowed: npm, brew)"
        )),
    }
}

pub(super) fn detect_available_installers_in_dirs(dirs: &[PathBuf]) -> Vec<String> {
    let mut out = Vec::new();
    if find_named_binary_in_dirs(dirs, npm_binary_names()).is_some() {
        out.push("npm".to_string());
    }
    if find_named_binary_in_dirs(dirs, brew_binary_names()).is_some() {
        out.push("brew".to_string());
    }
    out
}

/// Builds a deduplicated `PATH` placing `binary.parent()` first followed by all
/// safe search directories (`PATH`, Homebrew, nvm, npm-global, local, cargo, etc.).
/// Essential on macOS Finder-launched `.app` bundles whose inherited `PATH` is only
/// `/usr/bin:/bin:/usr/sbin:/sbin`, so `#!/usr/bin/env node` wrappers resolve `node`.
pub(super) fn build_enriched_path(
    binary: &Path,
    path_env: Option<&std::ffi::OsStr>,
    home: Option<&Path>,
) -> Option<std::ffi::OsString> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let mut push_unique = |dir: PathBuf| {
        if !dir.as_os_str().is_empty() && !dirs.iter().any(|existing| existing == &dir) {
            dirs.push(dir);
        }
    };
    if let Some(parent) = binary.parent() {
        push_unique(parent.to_path_buf());
    }
    for dir in collect_search_dirs(path_env, home) {
        push_unique(dir);
    }
    std::env::join_paths(dirs).ok()
}

pub(super) fn enriched_path_for_binary(binary: &Path) -> Option<std::ffi::OsString> {
    let path_env = std::env::var_os("PATH");
    let home = user_home_dir();
    build_enriched_path(binary, path_env.as_deref(), home.as_deref())
}

pub(super) fn user_home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("USERPROFILE").map(PathBuf::from)
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("HOME").map(PathBuf::from)
    }
}

pub fn find_codex_binary() -> Option<PathBuf> {
    let path_env = std::env::var_os("PATH");
    let home = user_home_dir();
    let dirs = collect_search_dirs(path_env.as_deref(), home.as_deref());
    find_codex_binary_in_dirs(&dirs)
}

pub(super) fn run_version_probe(binary: &Path) -> Result<String, String> {
    let mut cmd = Command::new(binary);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(enriched_path) = enriched_path_for_binary(binary) {
        cmd.env("PATH", enriched_path);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("failed to launch codex: {e}"))?;

    let deadline = Instant::now() + PROBE_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_status)) => {
                let output = child
                    .wait_with_output()
                    .map_err(|e| format!("read codex --version output: {e}"))?;
                let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
                let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                if output.status.success() {
                    let version = if !stdout.is_empty() {
                        stdout.lines().next().unwrap_or("").trim().to_string()
                    } else {
                        stderr.lines().next().unwrap_or("").trim().to_string()
                    };
                    return Ok(version);
                }
                let detail = if !stderr.is_empty() { stderr } else { stdout };
                return Err(format!("codex --version failed: {detail}"));
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("codex --version timed out".into());
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("codex --version wait failed: {e}"));
            }
        }
    }
}

pub fn probe_codex_sync() -> CodexProbeResult {
    let path_env = std::env::var_os("PATH");
    let home = user_home_dir();
    let dirs = collect_search_dirs(path_env.as_deref(), home.as_deref());
    let available_installers = detect_available_installers_in_dirs(&dirs);

    let Some(bin) = find_codex_binary_in_dirs(&dirs) else {
        return CodexProbeResult {
            available: false,
            binary_path: None,
            version: None,
            error: Some("codex CLI not found in PATH or standard install directories".into()),
            available_installers,
        };
    };
    let bin_str = bin.to_string_lossy().into_owned();
    match run_version_probe(&bin) {
        Ok(version) => CodexProbeResult {
            available: true,
            binary_path: Some(bin_str),
            version: if version.is_empty() {
                None
            } else {
                Some(version)
            },
            error: None,
            available_installers,
        },
        Err(err) => CodexProbeResult {
            available: false,
            binary_path: Some(bin_str),
            version: None,
            error: Some(err),
            available_installers,
        },
    }
}
