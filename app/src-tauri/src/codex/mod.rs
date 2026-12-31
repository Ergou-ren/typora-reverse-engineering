// Codex app-server bidirectional stdio JSON-RPC 2.0 integration (ADR 0024, Issue #324).
//
// Security & reliability invariants:
// - Zero new Cargo crates: pure std::process + threads + serde_json + Tauri events.
// - Zero API key / token storage: delegates auth to the user's `codex login` & `~/.codex`.
// - Strict workspace grant boundary: every workspace-scoped call checks `check_grant`
//   and locks `codex app-server` cwd to the canonical granted workspace root.
// - Safe binary discovery: enumerates executable files directly across PATH and standard
//   directories; never passes strings through a shell.
// - Zero silent auto-approval: server->client approval requests are surfaced to the user
//   and answered only via explicit `codex_respond_approval`; `"never"` policy is rejected.
// - Zero orphan processes: child stdin close + kill + wait on disconnect, workspace switch,
//   `RunEvent::Exit`, and `Drop`.

use crate::{check_grant, Grants};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

/// Event channel emitted from Rust to the frontend for streaming Codex updates.
pub const CODEX_EVENT_NAME: &str = "codex-event";

/// Maximum accepted JSON-RPC line length (8 MiB) to guard against runaway stdout frames.
const MAX_JSONRPC_LINE_BYTES: usize = 8 * 1024 * 1024;
/// Default RPC round-trip timeout for control requests (`initialize`, `thread/*`, `turn/*`).
const RPC_TIMEOUT: Duration = Duration::from_secs(20);
/// Bounded wait when probing `codex --version`.
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
/// Grace period after closing child stdin before sending SIGKILL / TerminateProcess.
const CHILD_EXIT_GRACE: Duration = Duration::from_millis(300);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodexProbeResult {
    pub available: bool,
    pub binary_path: Option<String>,
    pub version: Option<String>,
    pub error: Option<String>,
    pub available_installers: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodexInstallStarted {
    pub method: String,
    pub command_preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodexConnectionInfo {
    pub connected: bool,
    pub workspace_root: String,
    pub binary_path: String,
    pub server_name: Option<String>,
    pub server_version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodexThreadSummary {
    pub id: String,
    pub title: String,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
    pub cwd: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodexModelInfo {
    pub id: String,
    pub display_name: String,
    pub description: Option<String>,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodexContextFile {
    pub path: String,
    pub start_line: Option<u32>,
    pub end_line: Option<u32>,
    pub excerpt: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodexTurnStartResult {
    pub thread_id: String,
    pub turn_id: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodexChangedFile {
    pub path: String,
    pub added: u32,
    pub deleted: u32,
    pub kind: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum CodexEvent {
    #[serde(rename_all = "camelCase")]
    ConnectionState {
        connected: bool,
        workspace_root: Option<String>,
        server_version: Option<String>,
        reason: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    ThreadUpdated { thread: CodexThreadSummary },
    #[serde(rename_all = "camelCase")]
    TurnStarted { thread_id: String, turn_id: String },
    #[serde(rename_all = "camelCase")]
    AssistantDelta {
        thread_id: Option<String>,
        turn_id: Option<String>,
        item_id: Option<String>,
        delta: String,
    },
    #[serde(rename_all = "camelCase")]
    ToolActivity {
        thread_id: Option<String>,
        turn_id: Option<String>,
        item_id: String,
        kind: String,
        title: String,
        detail: Option<String>,
        status: String,
    },
    #[serde(rename_all = "camelCase")]
    FileChanges {
        thread_id: Option<String>,
        turn_id: Option<String>,
        files: Vec<CodexChangedFile>,
    },
    #[serde(rename_all = "camelCase")]
    ApprovalRequest {
        request_id: String,
        thread_id: Option<String>,
        turn_id: Option<String>,
        kind: String,
        title: String,
        command: Option<String>,
        patch: Option<String>,
        paths: Vec<String>,
    },
    #[serde(rename_all = "camelCase")]
    ApprovalResolved {
        request_id: String,
        decision: String,
    },
    #[serde(rename_all = "camelCase")]
    TurnCompleted {
        thread_id: Option<String>,
        turn_id: Option<String>,
        status: String,
        final_text: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Error {
        thread_id: Option<String>,
        turn_id: Option<String>,
        message: String,
    },
    #[serde(rename_all = "camelCase")]
    InstallOutput {
        method: String,
        line: String,
        stream: String,
    },
    #[serde(rename_all = "camelCase")]
    InstallFinished {
        method: String,
        success: bool,
        exit_code: Option<i32>,
        cancelled: bool,
        error: Option<String>,
    },
}

type EventSink = Arc<dyn Fn(CodexEvent) + Send + Sync>;

type PendingResultPair = Arc<(Mutex<Option<Result<Value, String>>>, Condvar)>;

struct PendingCall {
    pair: PendingResultPair,
}

struct PendingApproval {
    rpc_id: Value,
    method: String,
}

#[derive(Debug, Clone, PartialEq)]
enum ParsedInbound {
    Response {
        id: u64,
        result: Result<Value, String>,
    },
    ServerRequest {
        id: Value,
        method: String,
        params: Value,
    },
    Notification {
        method: String,
        params: Value,
    },
}

/// Pure JSON-RPC 2.0 line parser. Returns `Ok(None)` for empty/non-JSON noise lines.
fn parse_jsonrpc_line(line: &str) -> Result<Option<ParsedInbound>, String> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > MAX_JSONRPC_LINE_BYTES {
        return Err(format!(
            "codex app-server frame exceeded {} bytes",
            MAX_JSONRPC_LINE_BYTES
        ));
    }
    let val: Value = match serde_json::from_str(trimmed) {
        Ok(v) => v,
        Err(_) => return Ok(None),
    };
    let Some(obj) = val.as_object() else {
        return Ok(None);
    };

    let method = obj
        .get("method")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let id_val = obj.get("id").cloned();

    match (method, id_val) {
        (Some(method), Some(id)) => {
            let params = obj.get("params").cloned().unwrap_or(Value::Null);
            Ok(Some(ParsedInbound::ServerRequest { id, method, params }))
        }
        (Some(method), None) => {
            let params = obj.get("params").cloned().unwrap_or(Value::Null);
            Ok(Some(ParsedInbound::Notification { method, params }))
        }
        (None, Some(id)) => {
            let numeric_id = id
                .as_u64()
                .or_else(|| id.as_str().and_then(|s| s.parse::<u64>().ok()))
                .ok_or_else(|| format!("unexpected non-numeric JSON-RPC response id: {id}"))?;
            if let Some(err) = obj.get("error") {
                let code = err.get("code").and_then(|c| c.as_i64());
                let raw_msg = err
                    .get("message")
                    .and_then(|m| m.as_str())
                    .map(str::to_string)
                    .unwrap_or_else(|| err.to_string());
                let msg = if code == Some(-32601)
                    && !raw_msg.contains("-32601")
                    && !raw_msg.to_ascii_lowercase().contains("method not found")
                {
                    format!("{raw_msg} (code -32601)")
                } else {
                    raw_msg
                };
                Ok(Some(ParsedInbound::Response {
                    id: numeric_id,
                    result: Err(msg),
                }))
            } else {
                let result = obj.get("result").cloned().unwrap_or(Value::Null);
                Ok(Some(ParsedInbound::Response {
                    id: numeric_id,
                    result: Ok(result),
                }))
            }
        }
        (None, None) => Ok(None),
    }
}

fn encode_jsonrpc_request(id: u64, method: &str, params: Value) -> Result<String, String> {
    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    });
    let mut line = serde_json::to_string(&payload).map_err(|e| format!("encode rpc: {e}"))?;
    line.push('\n');
    Ok(line)
}

fn encode_jsonrpc_notification(method: &str, params: Value) -> Result<String, String> {
    let payload = json!({
        "jsonrpc": "2.0",
        "method": method,
        "params": params,
    });
    let mut line = serde_json::to_string(&payload).map_err(|e| format!("encode rpc: {e}"))?;
    line.push('\n');
    Ok(line)
}

fn encode_jsonrpc_response(id: &Value, result: Value) -> Result<String, String> {
    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    });
    let mut line = serde_json::to_string(&payload).map_err(|e| format!("encode rpc: {e}"))?;
    line.push('\n');
    Ok(line)
}

/// Validates and maps Pica approval decision strings to official codex app-server decisions.
fn map_approval_decision(decision: &str, method: &str) -> Result<Value, String> {
    match decision {
        "allow_once" => {
            if method.contains("execCommand") || method.contains("applyPatch") {
                Ok(json!({ "decision": "approved" }))
            } else {
                Ok(json!({ "decision": "accept" }))
            }
        }
        "allow_session" => {
            if method.contains("execCommand") || method.contains("applyPatch") {
                Ok(json!({ "decision": "approved_for_session" }))
            } else {
                Ok(json!({ "decision": "acceptForSession" }))
            }
        }
        "decline" => {
            if method.contains("execCommand") || method.contains("applyPatch") {
                Ok(json!({ "decision": "denied" }))
            } else {
                Ok(json!({ "decision": "decline" }))
            }
        }
        other => Err(format!(
            "unsupported approval decision '{other}' (expected allow_once, allow_session, or decline)"
        )),
    }
}

/// Validates approval policy so Pica never silently auto-approves (`"never"` is refused).
fn validate_approval_policy(policy: Option<&str>) -> Result<&'static str, String> {
    match policy.map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("on-request") => Ok("on-request"),
        Some("untrusted") => Ok("untrusted"),
        Some("on-failure") => Ok("on-failure"),
        Some(other) => Err(format!(
            "unsupported approval policy '{other}': Pica requires interactive approval (on-request, untrusted, or on-failure)"
        )),
    }
}

/// Validates a context file path against the canonical workspace root and returns
/// a clean forward-slash relative path for display/prompt inclusion.
fn sanitize_context_path(workspace_root: &Path, raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err("invalid empty context file path".into());
    }
    let p = Path::new(trimmed);
    let rel = if p.is_absolute() {
        let canon = crate::canonicalize_strict(p)
            .ok_or_else(|| format!("context path cannot be resolved: {trimmed}"))?;
        canon
            .strip_prefix(workspace_root)
            .map_err(|_| format!("context path is outside the granted workspace: {trimmed}"))?
            .to_path_buf()
    } else {
        let mut clean = PathBuf::new();
        for comp in p.components() {
            match comp {
                Component::Normal(part) => clean.push(part),
                Component::CurDir => {}
                Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                    return Err(format!("context path traversal is not allowed: {trimmed}"));
                }
            }
        }
        if clean.as_os_str().is_empty() {
            return Err("invalid empty relative context path".into());
        }
        clean
    };

    let joined = workspace_root.join(&rel);
    let canon = crate::canonicalize_strict(&joined)
        .ok_or_else(|| format!("context path cannot be resolved: {trimmed}"))?;
    if !crate::workspace::contained_in(workspace_root, &canon) {
        return Err(format!(
            "context path escapes the granted workspace: {trimmed}"
        ));
    }

    Ok(rel
        .components()
        .filter_map(|c| match c {
            Component::Normal(os) => Some(os.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/"))
}

fn format_turn_prompt(
    workspace_root: &Path,
    input: &str,
    context_files: &[CodexContextFile],
) -> Result<String, String> {
    let body = input.trim();
    if body.is_empty() {
        return Err("prompt cannot be empty".into());
    }
    if context_files.is_empty() {
        return Ok(body.to_string());
    }

    let mut out = String::new();
    out.push_str("Referenced workspace context:\n");
    for file in context_files {
        let rel = sanitize_context_path(workspace_root, &file.path)?;
        match (file.start_line, file.end_line) {
            (Some(s), Some(e)) if s > 0 && e >= s => {
                out.push_str(&format!("- @{rel} (lines {s}-{e})\n"));
            }
            (Some(s), _) if s > 0 => {
                out.push_str(&format!("- @{rel} (line {s})\n"));
            }
            _ => {
                out.push_str(&format!("- @{rel}\n"));
            }
        }
        if let Some(excerpt) = file.excerpt.as_deref().map(str::trim) {
            if !excerpt.is_empty() {
                let capped: String = excerpt.chars().take(4000).collect();
                out.push_str("```\n");
                out.push_str(&capped);
                if !capped.ends_with('\n') {
                    out.push('\n');
                }
                out.push_str("```\n");
            }
        }
    }
    out.push('\n');
    out.push_str(body);
    Ok(out)
}

fn is_executable_file(path: &Path) -> bool {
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

fn candidate_binary_names() -> &'static [&'static str] {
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
fn collect_search_dirs(path_env: Option<&std::ffi::OsStr>, home: Option<&Path>) -> Vec<PathBuf> {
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

fn find_named_binary_in_dirs(dirs: &[PathBuf], names: &[&str]) -> Option<PathBuf> {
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

fn find_codex_binary_in_dirs(dirs: &[PathBuf]) -> Option<PathBuf> {
    find_named_binary_in_dirs(dirs, candidate_binary_names())
}

fn npm_binary_names() -> &'static [&'static str] {
    #[cfg(windows)]
    {
        &["npm.cmd", "npm.exe", "npm"]
    }
    #[cfg(not(windows))]
    {
        &["npm"]
    }
}

fn brew_binary_names() -> &'static [&'static str] {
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
fn resolve_installer_spec(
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

fn detect_available_installers_in_dirs(dirs: &[PathBuf]) -> Vec<String> {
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
fn build_enriched_path(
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

fn enriched_path_for_binary(binary: &Path) -> Option<std::ffi::OsString> {
    let path_env = std::env::var_os("PATH");
    let home = user_home_dir();
    build_enriched_path(binary, path_env.as_deref(), home.as_deref())
}

fn user_home_dir() -> Option<PathBuf> {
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

fn run_version_probe(binary: &Path) -> Result<String, String> {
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

fn str_field<'a>(obj: &'a Value, keys: &[&str]) -> Option<&'a str> {
    for k in keys {
        if let Some(s) = obj.get(*k).and_then(|v| v.as_str()) {
            return Some(s);
        }
    }
    None
}

fn parse_thread_summary(val: &Value) -> Option<CodexThreadSummary> {
    let obj = val.get("thread").unwrap_or(val);
    let id = str_field(obj, &["id", "threadId"])?.to_string();
    let title = str_field(obj, &["title", "name", "preview", "summary"])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(120).collect::<String>())
        .unwrap_or_else(|| "New thread".to_string());
    let created_at = str_field(obj, &["createdAt", "created_at"]).map(str::to_string);
    let updated_at = str_field(obj, &["updatedAt", "updated_at"]).map(str::to_string);
    let cwd = str_field(obj, &["cwd", "workspacePath", "workspace_path"]).map(str::to_string);
    Some(CodexThreadSummary {
        id,
        title,
        created_at,
        updated_at,
        cwd,
    })
}

fn parse_changed_files(val: &Value) -> Vec<CodexChangedFile> {
    let arr = val
        .get("files")
        .or_else(|| val.get("changes"))
        .or_else(|| val.get("diffs"))
        .and_then(|v| v.as_array());
    let Some(items) = arr else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items {
        let Some(path) = str_field(item, &["path", "file", "filePath", "relativePath"]) else {
            continue;
        };
        let added = item
            .get("added")
            .or_else(|| item.get("additions"))
            .or_else(|| item.get("linesAdded"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as u32;
        let deleted = item
            .get("deleted")
            .or_else(|| item.get("deletions"))
            .or_else(|| item.get("linesDeleted"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as u32;
        let kind = str_field(item, &["kind", "status", "changeType"]).map(str::to_string);
        out.push(CodexChangedFile {
            path: path.to_string(),
            added,
            deleted,
            kind,
        });
    }
    out
}

fn parse_unified_diff_stats(diff_text: &str) -> Vec<CodexChangedFile> {
    let mut out: Vec<CodexChangedFile> = Vec::new();
    let mut current: Option<CodexChangedFile> = None;

    for line in diff_text.lines() {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            if let Some(prev) = current.take() {
                out.push(prev);
            }
            let path = rest
                .split_whitespace()
                .nth(1)
                .map(|s| s.trim_start_matches("b/"))
                .unwrap_or("")
                .to_string();
            if !path.is_empty() {
                current = Some(CodexChangedFile {
                    path,
                    added: 0,
                    deleted: 0,
                    kind: Some("modified".into()),
                });
            }
        } else if let Some(ref mut cur) = current {
            if line.starts_with("new file mode") {
                cur.kind = Some("added".into());
            } else if line.starts_with("deleted file mode") {
                cur.kind = Some("deleted".into());
            } else if line.starts_with('+') && !line.starts_with("+++") {
                cur.added = cur.added.saturating_add(1);
            } else if line.starts_with('-') && !line.starts_with("---") {
                cur.deleted = cur.deleted.saturating_add(1);
            }
        }
    }
    if let Some(prev) = current.take() {
        out.push(prev);
    }
    out
}

/// Translates a server notification into zero or more structured frontend `CodexEvent`s.
fn translate_notification(method: &str, params: &Value) -> Vec<CodexEvent> {
    let thread_id = str_field(params, &["threadId", "thread_id"]).map(str::to_string);
    let turn_id = str_field(params, &["turnId", "turn_id"]).map(str::to_string);

    match method {
        "turn/started" => {
            let tid = thread_id.unwrap_or_default();
            let turn = turn_id
                .or_else(|| {
                    params
                        .get("turn")
                        .and_then(|t| str_field(t, &["id"]))
                        .map(str::to_string)
                })
                .unwrap_or_default();
            vec![CodexEvent::TurnStarted {
                thread_id: tid,
                turn_id: turn,
            }]
        }
        "item/agentMessage/delta" | "agentMessage/delta" | "turn/delta" => {
            let delta = str_field(params, &["delta", "text"])
                .unwrap_or("")
                .to_string();
            if delta.is_empty() {
                return Vec::new();
            }
            let item_id = str_field(params, &["itemId", "item_id"]).map(str::to_string);
            vec![CodexEvent::AssistantDelta {
                thread_id,
                turn_id,
                item_id,
                delta,
            }]
        }
        "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
            let delta = str_field(params, &["delta", "text"])
                .unwrap_or("")
                .to_string();
            if delta.is_empty() {
                return Vec::new();
            }
            let item_id = str_field(params, &["itemId", "item_id"])
                .unwrap_or("reasoning")
                .to_string();
            vec![CodexEvent::ToolActivity {
                thread_id,
                turn_id,
                item_id,
                kind: "reasoning".into(),
                title: "Reasoning".into(),
                detail: Some(delta),
                status: "running".into(),
            }]
        }
        "item/commandExecution/outputDelta" => {
            let delta = str_field(params, &["delta", "output"])
                .unwrap_or("")
                .to_string();
            if delta.is_empty() {
                return Vec::new();
            }
            let item_id = str_field(params, &["itemId", "item_id"])
                .unwrap_or("command")
                .to_string();
            vec![CodexEvent::ToolActivity {
                thread_id,
                turn_id,
                item_id,
                kind: "command".into(),
                title: "Command output".into(),
                detail: Some(delta),
                status: "running".into(),
            }]
        }
        "item/started" | "item/completed" => {
            let status = if method == "item/completed" {
                "completed"
            } else {
                "running"
            };
            let item = params.get("item").unwrap_or(params);
            let item_type = str_field(item, &["type", "kind"]).unwrap_or("tool");
            let item_id = str_field(item, &["id", "itemId"])
                .unwrap_or("item")
                .to_string();
            let mut events = Vec::new();

            if item_type == "agentMessage" {
                if status == "completed" {
                    if let Some(text) = str_field(item, &["text", "content"]) {
                        if !text.is_empty() {
                            events.push(CodexEvent::AssistantDelta {
                                thread_id: thread_id.clone(),
                                turn_id: turn_id.clone(),
                                item_id: Some(item_id),
                                delta: String::new(),
                            });
                        }
                    }
                }
                return events;
            }

            let title = str_field(item, &["title", "command", "name", "summary"])
                .map(str::to_string)
                .or_else(|| {
                    item.get("command")
                        .and_then(|c| c.as_array())
                        .map(|parts| {
                            parts
                                .iter()
                                .filter_map(|p| p.as_str())
                                .collect::<Vec<_>>()
                                .join(" ")
                        })
                        .filter(|s| !s.is_empty())
                })
                .unwrap_or_else(|| item_type.to_string());
            let detail = str_field(item, &["detail", "output", "path", "aggregatedOutput"])
                .map(|s| s.chars().take(2000).collect::<String>());

            events.push(CodexEvent::ToolActivity {
                thread_id: thread_id.clone(),
                turn_id: turn_id.clone(),
                item_id,
                kind: item_type.to_string(),
                title,
                detail,
                status: status.to_string(),
            });

            let mut changed = parse_changed_files(item);
            if changed.is_empty() {
                if let Some(diff_text) = str_field(item, &["diff", "unifiedDiff", "patch"]) {
                    changed = parse_unified_diff_stats(diff_text);
                }
            }
            if !changed.is_empty() {
                events.push(CodexEvent::FileChanges {
                    thread_id,
                    turn_id,
                    files: changed,
                });
            }
            events
        }
        "turn/diff/updated" => {
            let mut files = parse_changed_files(params);
            if files.is_empty() {
                if let Some(diff_text) = str_field(params, &["diff", "unifiedDiff"]) {
                    files = parse_unified_diff_stats(diff_text);
                }
            }
            if files.is_empty() {
                Vec::new()
            } else {
                vec![CodexEvent::FileChanges {
                    thread_id,
                    turn_id,
                    files,
                }]
            }
        }
        "turn/completed" => {
            let turn_obj = params.get("turn").unwrap_or(params);
            let status = str_field(turn_obj, &["status"])
                .unwrap_or("completed")
                .to_string();
            let final_text = str_field(turn_obj, &["finalText", "text"]).map(str::to_string);
            let resolved_turn_id =
                turn_id.or_else(|| str_field(turn_obj, &["id"]).map(str::to_string));
            vec![CodexEvent::TurnCompleted {
                thread_id,
                turn_id: resolved_turn_id,
                status,
                final_text,
            }]
        }
        "thread/started" | "thread/name/updated" => parse_thread_summary(params)
            .map(|thread| vec![CodexEvent::ThreadUpdated { thread }])
            .unwrap_or_default(),
        "error" | "turn/error" => {
            let msg = str_field(params, &["message", "error"])
                .map(str::to_string)
                .unwrap_or_else(|| params.to_string());
            vec![CodexEvent::Error {
                thread_id,
                turn_id,
                message: msg,
            }]
        }
        _ => Vec::new(),
    }
}

fn translate_approval_request(request_id: String, method: &str, params: &Value) -> CodexEvent {
    let thread_id = str_field(params, &["threadId", "thread_id"]).map(str::to_string);
    let turn_id = str_field(params, &["turnId", "turn_id"]).map(str::to_string);
    let action = params.get("action").unwrap_or(params);

    let kind = if method.contains("fileChange")
        || method.contains("applyPatch")
        || str_field(action, &["type"]) == Some("fileChange")
    {
        "fileChange".to_string()
    } else {
        "commandExecution".to_string()
    };

    let command = str_field(action, &["command", "parsedCmd", "cmd"])
        .map(str::to_string)
        .or_else(|| {
            action
                .get("command")
                .and_then(|c| c.as_array())
                .map(|parts| {
                    parts
                        .iter()
                        .filter_map(|p| p.as_str())
                        .collect::<Vec<_>>()
                        .join(" ")
                })
                .filter(|s| !s.is_empty())
        })
        .or_else(|| str_field(params, &["command"]).map(str::to_string));

    let patch = str_field(action, &["patch", "diff", "unifiedDiff"])
        .or_else(|| str_field(params, &["patch", "diff"]))
        .map(|s| s.chars().take(8000).collect::<String>());

    let mut paths: Vec<String> = Vec::new();
    if let Some(arr) = action
        .get("paths")
        .or_else(|| params.get("paths"))
        .and_then(|v| v.as_array())
    {
        for p in arr {
            if let Some(s) = p.as_str() {
                paths.push(s.to_string());
            }
        }
    }
    if let Some(single) = str_field(action, &["path", "filePath"]) {
        if !paths.iter().any(|p| p == single) {
            paths.push(single.to_string());
        }
    }

    let title = str_field(params, &["reason", "title"])
        .map(str::to_string)
        .unwrap_or_else(|| {
            if kind == "fileChange" {
                "Apply file changes".to_string()
            } else {
                "Run command".to_string()
            }
        });

    CodexEvent::ApprovalRequest {
        request_id,
        thread_id,
        turn_id,
        kind,
        title,
        command,
        patch,
        paths,
    }
}

struct SessionShared {
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    pending: Mutex<HashMap<u64, PendingCall>>,
    pending_approvals: Mutex<HashMap<String, PendingApproval>>,
    next_id: AtomicU64,
    next_approval_seq: AtomicU64,
    alive: AtomicBool,
}

impl SessionShared {
    fn write_frame(&self, line: &str) -> Result<(), String> {
        let mut guard = self.writer.lock().unwrap_or_else(|e| e.into_inner());
        let Some(ref mut w) = *guard else {
            return Err("codex session is closed".into());
        };
        w.write_all(line.as_bytes())
            .and_then(|()| w.flush())
            .map_err(|e| format!("write to codex app-server failed: {e}"))
    }

    fn close_writer(&self) {
        let mut guard = self.writer.lock().unwrap_or_else(|e| e.into_inner());
        *guard = None;
    }

    fn fail_all_pending(&self, reason: &str) {
        self.alive.store(false, Ordering::SeqCst);
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        for (_, call) in pending.drain() {
            let (lock, cvar) = &*call.pair;
            let mut slot = lock.lock().unwrap_or_else(|e| e.into_inner());
            if slot.is_none() {
                *slot = Some(Err(reason.to_string()));
                cvar.notify_all();
            }
        }
        let mut approvals = self
            .pending_approvals
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        approvals.clear();
    }
}

struct CodexSession {
    workspace_root: PathBuf,
    binary_path: String,
    server_name: Option<String>,
    server_version: Option<String>,
    shared: Arc<SessionShared>,
    loaded_threads: Mutex<HashSet<String>>,
    child: Mutex<Option<Child>>,
    reader_thread: Mutex<Option<JoinHandle<()>>>,
    stderr_thread: Mutex<Option<JoinHandle<()>>>,
    emit: EventSink,
}

fn is_method_not_found_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("-32601")
        || lower.contains("method not found")
        || lower.contains("unknown method")
}

fn is_thread_not_found_error(err: &str) -> bool {
    err.to_ascii_lowercase().contains("thread not found")
}

impl CodexSession {
    /// Starts a session over an arbitrary stdio-compatible reader/writer pair (used by both
    /// real child processes and offline mock transports in `cargo test`).
    fn start_with_transport(
        workspace_root: PathBuf,
        binary_path: String,
        reader: Box<dyn BufRead + Send>,
        writer: Box<dyn Write + Send>,
        child: Option<Child>,
        stderr_thread: Option<JoinHandle<()>>,
        emit: EventSink,
    ) -> Result<Arc<Self>, String> {
        let shared = Arc::new(SessionShared {
            writer: Mutex::new(Some(writer)),
            pending: Mutex::new(HashMap::new()),
            pending_approvals: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            next_approval_seq: AtomicU64::new(1),
            alive: AtomicBool::new(true),
        });

        let reader_shared = Arc::clone(&shared);
        let reader_emit = Arc::clone(&emit);
        let ws_display = workspace_root.to_string_lossy().into_owned();
        let reader_handle = std::thread::Builder::new()
            .name("codex-rpc-reader".into())
            .spawn(move || {
                Self::reader_loop(reader, reader_shared, reader_emit, ws_display);
            })
            .map_err(|e| format!("spawn codex reader thread: {e}"))?;

        let session = Arc::new(Self {
            workspace_root,
            binary_path,
            server_name: None,
            server_version: None,
            shared,
            loaded_threads: Mutex::new(HashSet::new()),
            child: Mutex::new(child),
            reader_thread: Mutex::new(Some(reader_handle)),
            stderr_thread: Mutex::new(stderr_thread),
            emit,
        });

        // Perform the official JSON-RPC 2.0 initialize -> initialized handshake.
        let init_result = session.call_method(
            "initialize",
            json!({
                "clientInfo": {
                    "name": "pica",
                    "title": "Pica",
                    "version": env!("CARGO_PKG_VERSION"),
                }
            }),
            RPC_TIMEOUT,
        );

        let init_val = match init_result {
            Ok(v) => v,
            Err(err) => {
                session.shutdown(Some("initialize failed"));
                return Err(format!("codex initialize failed: {err}"));
            }
        };

        if let Err(err) = session.send_notification("initialized", json!({})) {
            session.shutdown(Some("initialized notification failed"));
            return Err(err);
        }

        let server_info = init_val.get("serverInfo").unwrap_or(&init_val);
        let server_name = str_field(server_info, &["name"]).map(str::to_string);
        let server_version = str_field(server_info, &["version"]).map(str::to_string);

        let mut finalized = Arc::try_unwrap(session).map_err(|_| "session still referenced")?;
        finalized.server_name = server_name;
        finalized.server_version = server_version.clone();

        (finalized.emit)(CodexEvent::ConnectionState {
            connected: true,
            workspace_root: Some(finalized.workspace_root.to_string_lossy().into_owned()),
            server_version,
            reason: None,
        });

        Ok(Arc::new(finalized))
    }

    fn reader_loop(
        mut reader: Box<dyn BufRead + Send>,
        shared: Arc<SessionShared>,
        emit: EventSink,
        ws_display: String,
    ) {
        let mut buf = Vec::new();
        loop {
            buf.clear();
            let read_res = reader.read_until(b'\n', &mut buf);
            match read_res {
                Ok(0) => {
                    // EOF from codex app-server stdout.
                    let was_alive = shared.alive.swap(false, Ordering::SeqCst);
                    shared.fail_all_pending("codex app-server disconnected");
                    if was_alive {
                        emit(CodexEvent::ConnectionState {
                            connected: false,
                            workspace_root: Some(ws_display),
                            server_version: None,
                            reason: Some("disconnected".into()),
                        });
                    }
                    break;
                }
                Ok(_) => {
                    if buf.len() > MAX_JSONRPC_LINE_BYTES {
                        emit(CodexEvent::Error {
                            thread_id: None,
                            turn_id: None,
                            message: "codex app-server emitted an oversized frame".into(),
                        });
                        continue;
                    }
                    let line = String::from_utf8_lossy(&buf);
                    match parse_jsonrpc_line(&line) {
                        Ok(None) => {}
                        Ok(Some(ParsedInbound::Response { id, result })) => {
                            let waiter = shared
                                .pending
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .remove(&id);
                            if let Some(call) = waiter {
                                let (lock, cvar) = &*call.pair;
                                let mut slot = lock.lock().unwrap_or_else(|e| e.into_inner());
                                *slot = Some(result);
                                cvar.notify_all();
                            }
                        }
                        Ok(Some(ParsedInbound::ServerRequest { id, method, params })) => {
                            let seq = shared.next_approval_seq.fetch_add(1, Ordering::Relaxed);
                            let request_id = format!("approval-{seq}");
                            shared
                                .pending_approvals
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .insert(
                                    request_id.clone(),
                                    PendingApproval {
                                        rpc_id: id,
                                        method: method.clone(),
                                    },
                                );
                            emit(translate_approval_request(request_id, &method, &params));
                        }
                        Ok(Some(ParsedInbound::Notification { method, params })) => {
                            for ev in translate_notification(&method, &params) {
                                emit(ev);
                            }
                        }
                        Err(err) => {
                            emit(CodexEvent::Error {
                                thread_id: None,
                                turn_id: None,
                                message: err,
                            });
                        }
                    }
                }
                Err(err) => {
                    let was_alive = shared.alive.swap(false, Ordering::SeqCst);
                    shared.fail_all_pending(&format!("codex stdout read error: {err}"));
                    if was_alive {
                        emit(CodexEvent::ConnectionState {
                            connected: false,
                            workspace_root: Some(ws_display),
                            server_version: None,
                            reason: Some(format!("read error: {err}")),
                        });
                    }
                    break;
                }
            }
        }
    }

    fn is_alive(&self) -> bool {
        self.shared.alive.load(Ordering::SeqCst)
    }

    fn is_thread_loaded(&self, thread_id: &str) -> bool {
        self.loaded_threads
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains(thread_id)
    }

    fn mark_thread_loaded(&self, thread_id: &str) {
        self.loaded_threads
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(thread_id.to_string());
    }

    fn unmark_thread_loaded(&self, thread_id: &str) {
        self.loaded_threads
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(thread_id);
    }

    /// Loads a persisted historical thread into `codex app-server` memory via JSON-RPC
    /// `thread/resume`. Gracefully degrades when older servers return `-32601` /
    /// `method not found`.
    fn resume_thread(&self, thread_id: &str, approval_policy: &str) -> Result<(), String> {
        let params = json!({
            "threadId": thread_id,
            "cwd": self.workspace_root.to_string_lossy(),
            "approvalPolicy": approval_policy,
        });
        match self.call_method("thread/resume", params, RPC_TIMEOUT) {
            Ok(_) => {
                self.mark_thread_loaded(thread_id);
                Ok(())
            }
            Err(err) if is_method_not_found_error(&err) => {
                // Legacy codex app-server does not require/implement `thread/resume`;
                // cache the thread so we do not repeatedly probe on every turn.
                self.mark_thread_loaded(thread_id);
                Ok(())
            }
            Err(err) => Err(err),
        }
    }

    fn ensure_thread_loaded(&self, thread_id: &str, approval_policy: &str) -> Result<(), String> {
        if self.is_thread_loaded(thread_id) {
            return Ok(());
        }
        self.resume_thread(thread_id, approval_policy)
    }

    fn call_method(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        if !self.is_alive() {
            return Err("codex app-server is not connected".into());
        }
        let id = self.shared.next_id.fetch_add(1, Ordering::Relaxed);
        let pair = Arc::new((Mutex::new(None), Condvar::new()));
        self.shared
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(
                id,
                PendingCall {
                    pair: Arc::clone(&pair),
                },
            );

        let frame = encode_jsonrpc_request(id, method, params)?;
        if let Err(err) = self.shared.write_frame(&frame) {
            self.shared
                .pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&id);
            return Err(err);
        }

        let (lock, cvar) = &*pair;
        let deadline = Instant::now() + timeout;
        let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        while guard.is_none() {
            let now = Instant::now();
            if now >= deadline {
                self.shared
                    .pending
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&id);
                return Err(format!("codex RPC '{method}' timed out"));
            }
            let remaining = deadline.saturating_duration_since(now);
            let (next_guard, wait_res) = cvar
                .wait_timeout(guard, remaining)
                .unwrap_or_else(|e| e.into_inner());
            guard = next_guard;
            if wait_res.timed_out() && guard.is_none() {
                self.shared
                    .pending
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&id);
                return Err(format!("codex RPC '{method}' timed out"));
            }
        }
        guard
            .take()
            .unwrap_or_else(|| Err("codex RPC response missing".into()))
    }

    fn send_notification(&self, method: &str, params: Value) -> Result<(), String> {
        if !self.is_alive() {
            return Err("codex app-server is not connected".into());
        }
        let frame = encode_jsonrpc_notification(method, params)?;
        self.shared.write_frame(&frame)
    }

    fn respond_approval(&self, request_id: &str, decision: &str) -> Result<(), String> {
        let pending = self
            .shared
            .pending_approvals
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(request_id)
            .ok_or_else(|| {
                format!("approval request '{request_id}' not found or already resolved")
            })?;

        let result_payload = map_approval_decision(decision, &pending.method)?;
        let frame = encode_jsonrpc_response(&pending.rpc_id, result_payload)?;
        self.shared.write_frame(&frame)?;
        (self.emit)(CodexEvent::ApprovalResolved {
            request_id: request_id.to_string(),
            decision: decision.to_string(),
        });
        Ok(())
    }

    fn shutdown(&self, reason: Option<&str>) {
        let was_alive = self.shared.alive.swap(false, Ordering::SeqCst);
        self.shared.close_writer();
        self.shared
            .fail_all_pending(reason.unwrap_or("disconnected"));

        if let Some(mut child) = self.child.lock().unwrap_or_else(|e| e.into_inner()).take() {
            // Give the child a brief grace period to exit cleanly on stdin EOF, then kill + wait.
            let deadline = Instant::now() + CHILD_EXIT_GRACE;
            let mut exited = false;
            while Instant::now() < deadline {
                match child.try_wait() {
                    Ok(Some(_)) => {
                        exited = true;
                        break;
                    }
                    Ok(None) => std::thread::sleep(Duration::from_millis(15)),
                    Err(_) => break,
                }
            }
            if !exited {
                let _ = child.kill();
                let _ = child.wait();
            }
        }

        if let Some(handle) = self
            .reader_thread
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            let _ = handle.join();
        }
        if let Some(handle) = self
            .stderr_thread
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            let _ = handle.join();
        }

        if was_alive {
            (self.emit)(CodexEvent::ConnectionState {
                connected: false,
                workspace_root: Some(self.workspace_root.to_string_lossy().into_owned()),
                server_version: None,
                reason: reason.map(str::to_string),
            });
        }
    }
}

impl Drop for CodexSession {
    fn drop(&mut self) {
        self.shutdown(None);
    }
}

/// Active single-flight installer child process managed by `CodexManager`.
struct InstallJob {
    child: Mutex<Option<Child>>,
    cancelled: AtomicBool,
    finished: AtomicBool,
}

impl InstallJob {
    fn cancel_and_reap(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        let mut guard = self.child.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(ref mut child) = *guard {
            let _ = child.kill();
            let _ = child.wait();
        }
        *guard = None;
    }
}

impl Drop for InstallJob {
    fn drop(&mut self) {
        self.cancel_and_reap();
    }
}

/// Global Tauri-managed Codex app-server lifecycle manager.
pub struct CodexManager {
    session: Mutex<Option<Arc<CodexSession>>>,
    connect_lock: Mutex<()>,
    install_job: Mutex<Option<Arc<InstallJob>>>,
}

impl Default for CodexManager {
    fn default() -> Self {
        Self::new()
    }
}

impl CodexManager {
    pub fn new() -> Self {
        Self {
            session: Mutex::new(None),
            connect_lock: Mutex::new(()),
            install_job: Mutex::new(None),
        }
    }

    pub fn disconnect_all(&self) {
        self.cancel_install();
        let prev = self
            .session
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        if let Some(session) = prev {
            session.shutdown(Some("disconnected"));
        }
    }

    pub fn cancel_install(&self) {
        let prev = self
            .install_job
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        if let Some(job) = prev {
            job.cancel_and_reap();
        }
    }

    fn start_install(&self, method: &str, emit: EventSink) -> Result<CodexInstallStarted, String> {
        let path_env = std::env::var_os("PATH");
        let home = user_home_dir();
        let dirs = collect_search_dirs(path_env.as_deref(), home.as_deref());
        let (binary, args, preview) = resolve_installer_spec(method, &dirs)?;
        self.start_install_with_command(method, &binary, args, preview, emit)
    }

    fn start_install_with_command(
        &self,
        method: &str,
        binary: &Path,
        args: &[&str],
        command_preview: &str,
        emit: EventSink,
    ) -> Result<CodexInstallStarted, String> {
        {
            let mut guard = self.install_job.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(ref existing) = *guard {
                if !existing.finished.load(Ordering::SeqCst) {
                    return Err("a Codex CLI installation is already in progress".into());
                }
            }
            *guard = None;
        }

        let mut cmd = Command::new(binary);
        cmd.args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(enriched_path) = enriched_path_for_binary(binary) {
            cmd.env("PATH", enriched_path);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("failed to start {method} installer: {e}"))?;

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        let job = Arc::new(InstallJob {
            child: Mutex::new(Some(child)),
            cancelled: AtomicBool::new(false),
            finished: AtomicBool::new(false),
        });
        {
            let mut guard = self.install_job.lock().unwrap_or_else(|e| e.into_inner());
            *guard = Some(Arc::clone(&job));
        }

        let spawn_pipe_reader = |pipe: Box<dyn std::io::Read + Send>,
                                 stream: &'static str,
                                 method_name: String,
                                 sink: EventSink|
         -> Arc<AtomicBool> {
            let done = Arc::new(AtomicBool::new(false));
            let done_clone = Arc::clone(&done);
            let spawned = std::thread::Builder::new()
                .name(format!("codex-install-{stream}"))
                .spawn(move || {
                    let mut reader = BufReader::new(pipe);
                    let mut buf = Vec::new();
                    loop {
                        buf.clear();
                        match reader.read_until(b'\n', &mut buf) {
                            Ok(0) | Err(_) => break,
                            Ok(_) => {
                                let raw = String::from_utf8_lossy(&buf);
                                let line = raw
                                    .trim_end_matches(['\r', '\n'])
                                    .chars()
                                    .take(512)
                                    .collect::<String>();
                                if !line.is_empty() {
                                    sink(CodexEvent::InstallOutput {
                                        method: method_name.clone(),
                                        line,
                                        stream: stream.to_string(),
                                    });
                                }
                            }
                        }
                    }
                    done_clone.store(true, Ordering::SeqCst);
                });
            if spawned.is_err() {
                done.store(true, Ordering::SeqCst);
            }
            done
        };

        let out_done = stdout.map(|p| {
            spawn_pipe_reader(Box::new(p), "stdout", method.to_string(), Arc::clone(&emit))
        });
        let err_done = stderr.map(|p| {
            spawn_pipe_reader(Box::new(p), "stderr", method.to_string(), Arc::clone(&emit))
        });

        let wait_job = Arc::clone(&job);
        let wait_method = method.to_string();
        let wait_emit = Arc::clone(&emit);
        let _ = std::thread::Builder::new()
            .name("codex-install-wait".into())
            .spawn(move || {
                let mut exit_code: Option<i32> = None;
                let mut success = false;
                let mut error: Option<String> = None;

                loop {
                    if wait_job.cancelled.load(Ordering::SeqCst) {
                        wait_job.cancel_and_reap();
                        break;
                    }
                    let poll_res = {
                        let mut guard = wait_job.child.lock().unwrap_or_else(|e| e.into_inner());
                        match guard.as_mut() {
                            Some(child) => match child.try_wait() {
                                Ok(Some(status)) => {
                                    *guard = None;
                                    Some(Ok(status))
                                }
                                Ok(None) => None,
                                Err(err) => {
                                    *guard = None;
                                    Some(Err(err.to_string()))
                                }
                            },
                            None => Some(Err("installer process already reaped".into())),
                        }
                    };
                    match poll_res {
                        Some(Ok(status)) => {
                            exit_code = status.code();
                            success = status.success();
                            if !success && !wait_job.cancelled.load(Ordering::SeqCst) {
                                error = Some(format!(
                                    "installer exited with status {}",
                                    exit_code
                                        .map(|c| c.to_string())
                                        .unwrap_or_else(|| "signal".into())
                                ));
                            }
                            break;
                        }
                        Some(Err(msg)) => {
                            if !wait_job.cancelled.load(Ordering::SeqCst) {
                                error = Some(msg);
                            }
                            break;
                        }
                        None => std::thread::sleep(Duration::from_millis(30)),
                    }
                }

                // Drain remaining buffered stdout/stderr lines with a bounded grace window
                // so a background grandchild (e.g. brew/npm helper) inheriting pipe FDs can
                // never block InstallFinished or leave single-flight locked.
                let drain_deadline = std::time::Instant::now() + Duration::from_millis(250);
                while std::time::Instant::now() < drain_deadline {
                    let out_ok = out_done
                        .as_ref()
                        .map(|d| d.load(Ordering::SeqCst))
                        .unwrap_or(true);
                    let err_ok = err_done
                        .as_ref()
                        .map(|d| d.load(Ordering::SeqCst))
                        .unwrap_or(true);
                    if out_ok && err_ok {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(5));
                }
                wait_job.finished.store(true, Ordering::SeqCst);
                let cancelled = wait_job.cancelled.load(Ordering::SeqCst);
                wait_emit(CodexEvent::InstallFinished {
                    method: wait_method,
                    success: success && !cancelled,
                    exit_code,
                    cancelled,
                    error: if cancelled { None } else { error },
                });
            });

        Ok(CodexInstallStarted {
            method: method.to_string(),
            command_preview: command_preview.to_string(),
        })
    }

    fn install_session(&self, next: Arc<CodexSession>) {
        let displaced = {
            let mut guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
            guard.replace(next)
        };
        if let Some(old) = displaced {
            old.shutdown(Some("replaced"));
        }
    }

    fn current_session(&self) -> Result<Arc<CodexSession>, String> {
        let guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
        let Some(ref session) = *guard else {
            return Err("codex app-server is not connected".into());
        };
        if !session.is_alive() {
            return Err("codex app-server connection is closed".into());
        }
        Ok(Arc::clone(session))
    }

    fn connect_spawn(
        &self,
        grants: &Grants,
        workspace_root: &str,
        emit: EventSink,
    ) -> Result<CodexConnectionInfo, String> {
        let _connect_guard = self.connect_lock.lock().unwrap_or_else(|e| e.into_inner());
        let granted = check_grant(grants, workspace_root)?;
        let canon_root = crate::canonicalize_strict(&granted)
            .ok_or_else(|| format!("workspace path could not be resolved: {workspace_root}"))?;
        if !canon_root.is_dir() {
            return Err(format!(
                "codex workspace root is not a directory: {workspace_root}"
            ));
        }

        // Reuse existing healthy session for the same workspace root.
        {
            let guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(ref existing) = *guard {
                if existing.is_alive() && existing.workspace_root == canon_root {
                    return Ok(CodexConnectionInfo {
                        connected: true,
                        workspace_root: canon_root.to_string_lossy().into_owned(),
                        binary_path: existing.binary_path.clone(),
                        server_name: existing.server_name.clone(),
                        server_version: existing.server_version.clone(),
                    });
                }
            }
        }

        // Always tear down any previous workspace session before spawning a new one.
        self.disconnect_all();

        let binary = find_codex_binary().ok_or_else(|| {
            "codex CLI not found in PATH or standard install directories".to_string()
        })?;
        let binary_str = binary.to_string_lossy().into_owned();

        let mut cmd = Command::new(&binary);
        cmd.arg("app-server")
            .current_dir(&canon_root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(enriched_path) = enriched_path_for_binary(&binary) {
            cmd.env("PATH", enriched_path);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("failed to spawn codex app-server: {e}"))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "codex app-server stdin unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "codex app-server stdout unavailable".to_string())?;
        let stderr = child.stderr.take();

        // Drain stderr quietly in a background thread so the OS pipe never stalls
        // and no potential auth tokens or debug noise are logged.
        let stderr_thread = stderr.and_then(|err_pipe| {
            std::thread::Builder::new()
                .name("codex-stderr-drain".into())
                .spawn(move || {
                    let mut reader = BufReader::new(err_pipe);
                    let mut sink = Vec::new();
                    loop {
                        sink.clear();
                        match reader.read_until(b'\n', &mut sink) {
                            Ok(0) | Err(_) => break,
                            Ok(_) => {}
                        }
                    }
                })
                .ok()
        });

        let session = CodexSession::start_with_transport(
            canon_root.clone(),
            binary_str.clone(),
            Box::new(BufReader::new(stdout)),
            Box::new(stdin),
            Some(child),
            stderr_thread,
            emit,
        )?;

        let info = CodexConnectionInfo {
            connected: true,
            workspace_root: canon_root.to_string_lossy().into_owned(),
            binary_path: binary_str,
            server_name: session.server_name.clone(),
            server_version: session.server_version.clone(),
        };

        self.install_session(session);
        Ok(info)
    }

    fn model_list(&self) -> Result<Vec<CodexModelInfo>, String> {
        let session = self.current_session()?;
        match session.call_method("model/list", json!({ "includeHidden": false }), RPC_TIMEOUT) {
            Ok(val) => Ok(parse_model_list(&val)),
            // Older codex versions may not expose `model/list`; degrade gracefully to empty list
            // so the UI falls back to Codex's own ~/.codex/config.toml default model.
            Err(_) => Ok(Vec::new()),
        }
    }

    fn thread_list(
        &self,
        grants: &Grants,
        workspace_root: &str,
    ) -> Result<Vec<CodexThreadSummary>, String> {
        let granted = check_grant(grants, workspace_root)?;
        let canon = crate::canonicalize_strict(&granted)
            .ok_or_else(|| format!("workspace path could not be resolved: {workspace_root}"))?;
        let session = self.current_session()?;
        if session.workspace_root != canon {
            return Err("codex is connected to a different workspace".into());
        }
        let val = session.call_method(
            "thread/list",
            json!({
                "cwd": canon.to_string_lossy(),
                "limit": 30,
            }),
            RPC_TIMEOUT,
        )?;
        let arr = val
            .get("data")
            .or_else(|| val.get("threads"))
            .or_else(|| val.as_array().map(|_| &val))
            .and_then(|v| v.as_array());
        let mut threads = Vec::new();
        if let Some(items) = arr {
            for item in items {
                if let Some(summary) = parse_thread_summary(item) {
                    threads.push(summary);
                }
            }
        }
        Ok(threads)
    }

    fn thread_start(
        &self,
        grants: &Grants,
        workspace_root: &str,
    ) -> Result<CodexThreadSummary, String> {
        let granted = check_grant(grants, workspace_root)?;
        let canon = crate::canonicalize_strict(&granted)
            .ok_or_else(|| format!("workspace path could not be resolved: {workspace_root}"))?;
        let session = self.current_session()?;
        if session.workspace_root != canon {
            return Err("codex is connected to a different workspace".into());
        }
        let val = session.call_method(
            "thread/start",
            json!({
                "cwd": canon.to_string_lossy(),
                "workspacePath": canon.to_string_lossy(),
                "approvalPolicy": "on-request",
            }),
            RPC_TIMEOUT,
        )?;
        let summary = parse_thread_summary(&val)
            .ok_or_else(|| "codex thread/start returned no thread id".to_string())?;
        session.mark_thread_loaded(&summary.id);
        Ok(summary)
    }

    fn turn_start(
        &self,
        thread_id: &str,
        input: &str,
        context_files: &[CodexContextFile],
        model: Option<&str>,
        approval_policy: Option<&str>,
    ) -> Result<CodexTurnStartResult, String> {
        if thread_id.trim().is_empty() {
            return Err("thread_id cannot be empty".into());
        }
        let session = self.current_session()?;
        let policy = validate_approval_policy(approval_policy)?;
        let prompt = format_turn_prompt(&session.workspace_root, input, context_files)?;

        // Ensure historical threads returned by `thread/list` are loaded in server memory
        // before issuing `turn/start` (Issue #350).
        session.ensure_thread_loaded(thread_id, policy)?;

        let mut params = json!({
            "threadId": thread_id,
            "input": [{ "type": "text", "text": prompt }],
            "approvalPolicy": policy,
        });
        if let Some(m) = model.map(str::trim).filter(|s| !s.is_empty()) {
            params["model"] = Value::String(m.to_string());
        }

        let val = match session.call_method("turn/start", params.clone(), RPC_TIMEOUT) {
            Ok(v) => v,
            Err(err) if is_thread_not_found_error(&err) => {
                // Single self-healing retry: evict cache, call `thread/resume` once, then
                // retry `turn/start` once. Never loop.
                session.unmark_thread_loaded(thread_id);
                if let Err(resume_err) = session.resume_thread(thread_id, policy) {
                    if is_thread_not_found_error(&resume_err) {
                        return Err(resume_err);
                    }
                    return Err(format!(
                        "thread not found: {thread_id} (resume failed: {resume_err})"
                    ));
                }
                match session.call_method("turn/start", params, RPC_TIMEOUT) {
                    Ok(v) => v,
                    Err(retry_err) => {
                        session.unmark_thread_loaded(thread_id);
                        return Err(retry_err);
                    }
                }
            }
            Err(err) => return Err(err),
        };
        let turn_obj = val.get("turn").unwrap_or(&val);
        let turn_id = str_field(turn_obj, &["id", "turnId"])
            .unwrap_or("turn-active")
            .to_string();
        let status = str_field(turn_obj, &["status"])
            .unwrap_or("in_progress")
            .to_string();

        Ok(CodexTurnStartResult {
            thread_id: thread_id.to_string(),
            turn_id,
            status,
        })
    }

    fn turn_interrupt(&self, thread_id: &str, turn_id: Option<&str>) -> Result<(), String> {
        if thread_id.trim().is_empty() {
            return Err("thread_id cannot be empty".into());
        }
        let session = self.current_session()?;
        let mut params = json!({ "threadId": thread_id });
        if let Some(tid) = turn_id.map(str::trim).filter(|s| !s.is_empty()) {
            params["turnId"] = Value::String(tid.to_string());
        }
        let _ = session.call_method("turn/interrupt", params, RPC_TIMEOUT)?;
        Ok(())
    }

    fn respond_approval(&self, request_id: &str, decision: &str) -> Result<(), String> {
        let session = self.current_session()?;
        session.respond_approval(request_id, decision)
    }
}

impl Drop for CodexManager {
    fn drop(&mut self) {
        self.disconnect_all();
    }
}

/// Parses `model/list` JSON-RPC results across codex app-server versions:
/// accepts `result.data`, `result.models`, or a top-level array; filters out
/// `hidden: true` entries; preserves order and deduplicates by model identifier.
fn parse_model_list(val: &Value) -> Vec<CodexModelInfo> {
    let arr = val
        .get("data")
        .or_else(|| val.get("models"))
        .or_else(|| val.as_array().map(|_| val))
        .and_then(|v| v.as_array());
    let Some(items) = arr else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for item in items {
        if let Some(raw_id) = item.as_str() {
            let trimmed = raw_id.trim();
            if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
                out.push(CodexModelInfo {
                    id: trimmed.to_string(),
                    display_name: trimmed.to_string(),
                    description: None,
                    is_default: false,
                });
            }
            continue;
        }
        if item.get("hidden").and_then(|v| v.as_bool()) == Some(true) {
            continue;
        }
        let Some(id) = str_field(item, &["model", "id"])
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        if !seen.insert(id.to_string()) {
            continue;
        }
        let display_name = str_field(item, &["displayName", "display_name", "name"])
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(id)
            .to_string();
        let description = str_field(item, &["description"])
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let is_default = item
            .get("isDefault")
            .or_else(|| item.get("is_default"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        out.push(CodexModelInfo {
            id: id.to_string(),
            display_name,
            description,
            is_default,
        });
    }
    out
}

fn app_event_sink(app: AppHandle) -> EventSink {
    Arc::new(move |ev: CodexEvent| {
        let _ = app.emit(CODEX_EVENT_NAME, ev);
    })
}

#[tauri::command]
pub async fn codex_probe() -> Result<CodexProbeResult, String> {
    tauri::async_runtime::spawn_blocking(probe_codex_sync)
        .await
        .map_err(|e| format!("codex probe task failed: {e}"))
}

#[tauri::command]
pub async fn codex_install(
    app: AppHandle,
    manager: State<'_, Arc<CodexManager>>,
    method: String,
) -> Result<CodexInstallStarted, String> {
    let mgr = Arc::clone(&*manager);
    let sink = app_event_sink(app);
    tauri::async_runtime::spawn_blocking(move || mgr.start_install(&method, sink))
        .await
        .map_err(|e| format!("codex install task failed: {e}"))?
}

#[tauri::command]
pub async fn codex_cancel_install(manager: State<'_, Arc<CodexManager>>) -> Result<(), String> {
    let mgr = Arc::clone(&*manager);
    tauri::async_runtime::spawn_blocking(move || {
        mgr.cancel_install();
    })
    .await
    .map_err(|e| format!("codex cancel install task failed: {e}"))
}

#[tauri::command]
pub async fn codex_connect(
    app: AppHandle,
    grants: State<'_, Grants>,
    manager: State<'_, Arc<CodexManager>>,
    workspace_root: String,
) -> Result<CodexConnectionInfo, String> {
    let grants_snap = grants.snapshot_clone();
    let mgr = Arc::clone(&*manager);
    let sink = app_event_sink(app);
    tauri::async_runtime::spawn_blocking(move || {
        mgr.connect_spawn(&grants_snap, &workspace_root, sink)
    })
    .await
    .map_err(|e| format!("codex connect task failed: {e}"))?
}

#[tauri::command]
pub async fn codex_disconnect(manager: State<'_, Arc<CodexManager>>) -> Result<(), String> {
    let mgr = Arc::clone(&*manager);
    tauri::async_runtime::spawn_blocking(move || {
        mgr.disconnect_all();
    })
    .await
    .map_err(|e| format!("codex disconnect task failed: {e}"))
}

#[tauri::command]
pub async fn codex_model_list(
    manager: State<'_, Arc<CodexManager>>,
) -> Result<Vec<CodexModelInfo>, String> {
    let mgr = Arc::clone(&*manager);
    tauri::async_runtime::spawn_blocking(move || mgr.model_list())
        .await
        .map_err(|e| format!("codex model list task failed: {e}"))?
}

#[tauri::command]
pub async fn codex_thread_list(
    grants: State<'_, Grants>,
    manager: State<'_, Arc<CodexManager>>,
    workspace_root: String,
) -> Result<Vec<CodexThreadSummary>, String> {
    let grants_snap = grants.snapshot_clone();
    let mgr = Arc::clone(&*manager);
    tauri::async_runtime::spawn_blocking(move || mgr.thread_list(&grants_snap, &workspace_root))
        .await
        .map_err(|e| format!("codex thread list task failed: {e}"))?
}

#[tauri::command]
pub async fn codex_thread_start(
    grants: State<'_, Grants>,
    manager: State<'_, Arc<CodexManager>>,
    workspace_root: String,
) -> Result<CodexThreadSummary, String> {
    let grants_snap = grants.snapshot_clone();
    let mgr = Arc::clone(&*manager);
    tauri::async_runtime::spawn_blocking(move || mgr.thread_start(&grants_snap, &workspace_root))
        .await
        .map_err(|e| format!("codex thread start task failed: {e}"))?
}

#[tauri::command]
pub async fn codex_turn_start(
    manager: State<'_, Arc<CodexManager>>,
    thread_id: String,
    input: String,
    context_files: Vec<CodexContextFile>,
    model: Option<String>,
    approval_policy: Option<String>,
) -> Result<CodexTurnStartResult, String> {
    let mgr = Arc::clone(&*manager);
    tauri::async_runtime::spawn_blocking(move || {
        mgr.turn_start(
            &thread_id,
            &input,
            &context_files,
            model.as_deref(),
            approval_policy.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("codex turn start task failed: {e}"))?
}

#[tauri::command]
pub async fn codex_turn_interrupt(
    manager: State<'_, Arc<CodexManager>>,
    thread_id: String,
    turn_id: Option<String>,
) -> Result<(), String> {
    let mgr = Arc::clone(&*manager);
    tauri::async_runtime::spawn_blocking(move || mgr.turn_interrupt(&thread_id, turn_id.as_deref()))
        .await
        .map_err(|e| format!("codex turn interrupt task failed: {e}"))?
}

#[tauri::command]
pub async fn codex_respond_approval(
    manager: State<'_, Arc<CodexManager>>,
    request_id: String,
    decision: String,
) -> Result<(), String> {
    let mgr = Arc::clone(&*manager);
    tauri::async_runtime::spawn_blocking(move || mgr.respond_approval(&request_id, &decision))
        .await
        .map_err(|e| format!("codex respond approval task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::io::{self, Read};

    /// Pure in-memory blocking byte pipe for deterministic offline JSON-RPC tests.
    #[derive(Clone)]
    struct MemPipe {
        inner: Arc<(Mutex<MemPipeState>, Condvar)>,
    }

    struct MemPipeState {
        buf: VecDeque<u8>,
        closed: bool,
    }

    struct MemReader(MemPipe);
    struct MemWriter(MemPipe);

    fn mem_pipe() -> (MemWriter, MemReader) {
        let pipe = MemPipe {
            inner: Arc::new((
                Mutex::new(MemPipeState {
                    buf: VecDeque::new(),
                    closed: false,
                }),
                Condvar::new(),
            )),
        };
        (MemWriter(pipe.clone()), MemReader(pipe))
    }

    impl Write for MemWriter {
        fn write(&mut self, data: &[u8]) -> io::Result<usize> {
            let (lock, cvar) = &*self.0.inner;
            let mut state = lock.lock().unwrap();
            if state.closed {
                return Err(io::Error::new(io::ErrorKind::BrokenPipe, "pipe closed"));
            }
            state.buf.extend(data);
            cvar.notify_all();
            Ok(data.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    impl Drop for MemWriter {
        fn drop(&mut self) {
            let (lock, cvar) = &*self.0.inner;
            let mut state = lock.lock().unwrap();
            state.closed = true;
            cvar.notify_all();
        }
    }

    impl Read for MemReader {
        fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
            let (lock, cvar) = &*self.0.inner;
            let mut state = lock.lock().unwrap();
            while state.buf.is_empty() && !state.closed {
                state = cvar.wait(state).unwrap();
            }
            let mut n = 0;
            while n < out.len() {
                let Some(b) = state.buf.pop_front() else {
                    break;
                };
                out[n] = b;
                n += 1;
            }
            Ok(n)
        }
    }

    fn tmpdir(tag: &str) -> PathBuf {
        static SEQ: AtomicU64 = AtomicU64::new(1);
        let dir = std::env::temp_dir().join(format!(
            "pica-codex-test-{}-{tag}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir.canonicalize().unwrap()
    }

    #[test]
    fn jsonrpc_framing_parses_responses_requests_notifications_and_skips_noise() {
        assert_eq!(parse_jsonrpc_line("   \n").unwrap(), None);
        assert_eq!(parse_jsonrpc_line("non-json startup banner").unwrap(), None);

        let req_line = encode_jsonrpc_request(7, "thread/start", json!({"cwd": "/ws"})).unwrap();
        assert!(req_line.ends_with('\n'));
        let parsed = parse_jsonrpc_line(&req_line).unwrap().unwrap();
        assert!(matches!(
            parsed,
            ParsedInbound::ServerRequest { ref method, .. } if method == "thread/start"
        ));

        let resp = parse_jsonrpc_line(r#"{"jsonrpc":"2.0","id":7,"result":{"ok":true}}"#)
            .unwrap()
            .unwrap();
        assert_eq!(
            resp,
            ParsedInbound::Response {
                id: 7,
                result: Ok(json!({"ok": true}))
            }
        );

        let err_resp = parse_jsonrpc_line(
            r#"{"jsonrpc":"2.0","id":8,"error":{"code":-32000,"message":"Not initialized"}}"#,
        )
        .unwrap()
        .unwrap();
        assert_eq!(
            err_resp,
            ParsedInbound::Response {
                id: 8,
                result: Err("Not initialized".into())
            }
        );

        let notif = parse_jsonrpc_line(
            r#"{"jsonrpc":"2.0","method":"item/agentMessage/delta","params":{"threadId":"t1","delta":"hello"}}"#,
        )
        .unwrap()
        .unwrap();
        assert!(matches!(
            notif,
            ParsedInbound::Notification { ref method, .. } if method == "item/agentMessage/delta"
        ));
    }

    #[test]
    fn mock_transport_handles_handshake_threads_streaming_approval_and_interrupt() {
        let ws = tmpdir("mock-rpc");
        let doc = ws.join("design.md");
        std::fs::write(&doc, "# Architecture\nline 2\n").unwrap();

        let (c2s_w, c2s_r) = mem_pipe();
        let (mut s2c_w, s2c_r) = mem_pipe();

        let server_decisions: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let server_decisions_clone = Arc::clone(&server_decisions);
        let interrupted: Arc<AtomicBool> = Arc::new(AtomicBool::new(false));
        let interrupted_clone = Arc::clone(&interrupted);

        // Simulated codex app-server thread over in-memory stdio pipes.
        let server_handle = std::thread::spawn(move || {
            let mut reader = BufReader::new(c2s_r);
            let mut line = String::new();
            let mut initialized = false;
            loop {
                line.clear();
                if reader.read_line(&mut line).unwrap_or(0) == 0 {
                    break;
                }
                let Ok(val) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if let Some(method) = val.get("method").and_then(|m| m.as_str()) {
                    let id = val.get("id").cloned();
                    match method {
                        "initialize" => {
                            let resp = json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": {
                                    "serverInfo": { "name": "codex-app-server", "version": "0.180.0-mock" }
                                }
                            });
                            writeln!(s2c_w, "{resp}").unwrap();
                        }
                        "initialized" => {
                            initialized = true;
                        }
                        "thread/list" => {
                            assert!(initialized);
                            let resp = json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": {
                                    "data": [{
                                        "id": "thr-1",
                                        "title": "Architecture doc polish",
                                        "createdAt": "2026-12-31T10:00:00Z"
                                    }]
                                }
                            });
                            writeln!(s2c_w, "{resp}").unwrap();
                        }
                        "thread/start" => {
                            let resp = json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": {
                                    "thread": {
                                        "id": "thr-2",
                                        "title": "Fresh session",
                                        "createdAt": "2026-12-31T10:05:00Z"
                                    }
                                }
                            });
                            writeln!(s2c_w, "{resp}").unwrap();
                        }
                        "thread/resume" => {
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"result":{"thread":{"id":val["params"]["threadId"]}}})
                            )
                            .unwrap();
                        }
                        "turn/start" => {
                            let params = &val["params"];
                            assert_eq!(params["approvalPolicy"], "on-request");
                            let text = params["input"][0]["text"].as_str().unwrap();
                            assert!(text.contains("@design.md (lines 1-2)"));
                            let resp = json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": { "turn": { "id": "turn-42", "status": "in_progress" } }
                            });
                            writeln!(s2c_w, "{resp}").unwrap();

                            // Stream tool activity, assistant delta, file diff, then pause for approval.
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","method":"turn/started","params":{"threadId":"thr-2","turnId":"turn-42"}})
                            )
                            .unwrap();
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","method":"item/started","params":{"threadId":"thr-2","turnId":"turn-42","item":{"id":"tool-1","type":"fileRead","title":"Read design.md"}}})
                            )
                            .unwrap();
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","method":"item/agentMessage/delta","params":{"threadId":"thr-2","turnId":"turn-42","itemId":"msg-1","delta":"Updated section 2."}})
                            )
                            .unwrap();
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","method":"turn/diff/updated","params":{"threadId":"thr-2","turnId":"turn-42","diff":"diff --git a/design.md b/design.md\n--- a/design.md\n+++ b/design.md\n@@ -1 +1,2 @@\n # Architecture\n+New diagram\n"}})
                            )
                            .unwrap();
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({
                                    "jsonrpc": "2.0",
                                    "id": 9001,
                                    "method": "item/commandExecution/requestApproval",
                                    "params": {
                                        "threadId": "thr-2",
                                        "turnId": "turn-42",
                                        "action": {
                                            "type": "commandExecution",
                                            "command": "npm run lint -- docs/"
                                        }
                                    }
                                })
                            )
                            .unwrap();
                        }
                        "turn/interrupt" => {
                            interrupted_clone.store(true, Ordering::SeqCst);
                            let resp = json!({"jsonrpc":"2.0","id": id,"result":{"ok": true}});
                            writeln!(s2c_w, "{resp}").unwrap();
                        }
                        _ => {}
                    }
                } else if val.get("id") == Some(&json!(9001)) {
                    // Client responded to our server->client approval request!
                    server_decisions_clone
                        .lock()
                        .unwrap()
                        .push(val["result"].clone());
                    writeln!(
                        s2c_w,
                        "{}",
                        json!({"jsonrpc":"2.0","method":"turn/completed","params":{"threadId":"thr-2","turnId":"turn-42","status":"completed"}})
                    )
                    .unwrap();
                }
            }
        });

        let events: Arc<Mutex<Vec<CodexEvent>>> = Arc::new(Mutex::new(Vec::new()));
        let events_clone = Arc::clone(&events);
        let sink: EventSink = Arc::new(move |ev| {
            events_clone.lock().unwrap().push(ev);
        });

        let session = CodexSession::start_with_transport(
            ws.clone(),
            "/mock/codex".into(),
            Box::new(BufReader::new(s2c_r)),
            Box::new(c2s_w),
            None,
            None,
            sink,
        )
        .unwrap();
        assert_eq!(session.server_version.as_deref(), Some("0.180.0-mock"));

        let mgr = CodexManager::new();
        *mgr.session.lock().unwrap() = Some(session);

        let grants = Grants::new();
        grants.grant(&ws);

        let listed = mgr.thread_list(&grants, &ws.to_string_lossy()).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, "thr-1");

        let started = mgr.thread_start(&grants, &ws.to_string_lossy()).unwrap();
        assert_eq!(started.id, "thr-2");

        let turn = mgr
            .turn_start(
                "thr-2",
                "Polish section 2",
                &[CodexContextFile {
                    path: "design.md".into(),
                    start_line: Some(1),
                    end_line: Some(2),
                    excerpt: None,
                }],
                Some("gpt-5-codex"),
                Some("on-request"),
            )
            .unwrap();
        assert_eq!(turn.turn_id, "turn-42");

        // Wait until the approval request arrives.
        let mut approval_req_id = None;
        for _ in 0..100 {
            let guard = events.lock().unwrap();
            for ev in guard.iter() {
                if let CodexEvent::ApprovalRequest {
                    request_id,
                    command,
                    ..
                } = ev
                {
                    assert_eq!(command.as_deref(), Some("npm run lint -- docs/"));
                    approval_req_id = Some(request_id.clone());
                }
            }
            if approval_req_id.is_some() {
                break;
            }
            drop(guard);
            std::thread::sleep(Duration::from_millis(10));
        }
        let req_id = approval_req_id.expect("expected approval request event");

        // User explicitly approves once -> server receives decision and finishes turn.
        mgr.respond_approval(&req_id, "allow_once").unwrap();

        let mut completed = false;
        for _ in 0..100 {
            let guard = events.lock().unwrap();
            if guard.iter().any(
                |e| matches!(e, CodexEvent::TurnCompleted { status, .. } if status == "completed"),
            ) {
                completed = true;
                break;
            }
            drop(guard);
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(completed, "expected turn/completed after approval");
        assert_eq!(
            server_decisions.lock().unwrap().as_slice(),
            &[json!({ "decision": "accept" })]
        );

        // Verify FileChanges and AssistantDelta arrived.
        {
            let guard = events.lock().unwrap();
            assert!(guard.iter().any(|e| matches!(
                e,
                CodexEvent::AssistantDelta { delta, .. } if delta == "Updated section 2."
            )));
            assert!(guard.iter().any(|e| matches!(
                e,
                CodexEvent::FileChanges { files, .. }
                    if files.len() == 1 && files[0].path == "design.md" && files[0].added == 1
            )));
        }

        // Verify turn/interrupt works cleanly.
        mgr.turn_interrupt("thr-2", Some("turn-42")).unwrap();
        assert!(interrupted.load(Ordering::SeqCst));

        // Clean disconnect shuts down reader thread & server pipe without deadlock.
        mgr.disconnect_all();
        server_handle.join().unwrap();
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn enforces_grant_boundary_context_traversal_and_no_silent_auto_approval() {
        let ws = tmpdir("grant");
        let outside = tmpdir("outside");
        let outside_file = outside.join("secret.md");
        std::fs::write(&outside_file, "secret").unwrap();

        let grants = Grants::new();
        let mgr = CodexManager::new();
        let sink: EventSink = Arc::new(|_| {});

        // Ungranted workspace must be refused before spawning anything.
        let err = mgr
            .connect_spawn(&grants, &ws.to_string_lossy(), sink)
            .unwrap_err();
        assert!(err.contains("access denied"));

        // Policy "never" must be rejected to prevent silent auto-approval.
        assert!(validate_approval_policy(Some("never")).is_err());
        assert_eq!(validate_approval_policy(None).unwrap(), "on-request");
        assert_eq!(
            validate_approval_policy(Some("untrusted")).unwrap(),
            "untrusted"
        );

        // Path traversal & outside absolute context paths must be rejected.
        assert!(sanitize_context_path(&ws, "../outside/secret.md").is_err());
        assert!(sanitize_context_path(&ws, &outside_file.to_string_lossy()).is_err());

        let inside = ws.join("docs").join("guide.md");
        std::fs::create_dir_all(inside.parent().unwrap()).unwrap();
        std::fs::write(&inside, "# Guide").unwrap();
        assert_eq!(
            sanitize_context_path(&ws, &inside.to_string_lossy()).unwrap(),
            "docs/guide.md"
        );
        assert_eq!(
            sanitize_context_path(&ws, "./docs/guide.md").unwrap(),
            "docs/guide.md"
        );

        let _ = std::fs::remove_dir_all(&ws);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    #[cfg(unix)]
    fn safe_binary_discovery_prefers_newest_nvm_and_skips_non_executable() {
        use std::os::unix::fs::PermissionsExt;

        let fake_home = tmpdir("fake-home");
        let old_bin = fake_home.join(".nvm/versions/node/v20.10.0/bin");
        let new_bin = fake_home.join(".nvm/versions/node/v22.14.0/bin");
        let local_bin = fake_home.join(".local/bin");
        std::fs::create_dir_all(&old_bin).unwrap();
        std::fs::create_dir_all(&new_bin).unwrap();
        std::fs::create_dir_all(&local_bin).unwrap();

        // Non-executable file in local_bin must be skipped.
        let non_exec = local_bin.join("codex");
        std::fs::write(&non_exec, "#!/bin/sh\necho no\n").unwrap();
        std::fs::set_permissions(&non_exec, std::fs::Permissions::from_mode(0o644)).unwrap();

        let old_codex = old_bin.join("codex");
        std::fs::write(&old_codex, "#!/bin/sh\necho old\n").unwrap();
        std::fs::set_permissions(&old_codex, std::fs::Permissions::from_mode(0o755)).unwrap();

        let new_codex = new_bin.join("codex");
        std::fs::write(&new_codex, "#!/bin/sh\necho new\n").unwrap();
        std::fs::set_permissions(&new_codex, std::fs::Permissions::from_mode(0o755)).unwrap();

        let dirs = collect_search_dirs(None, Some(&fake_home));
        // Filter to fake_home dirs only so host-installed codex doesn't affect the test.
        let isolated_dirs: Vec<PathBuf> = dirs
            .into_iter()
            .filter(|d| d.starts_with(&fake_home))
            .collect();
        let found = find_codex_binary_in_dirs(&isolated_dirs).unwrap();
        assert_eq!(found, new_codex);

        let _ = std::fs::remove_dir_all(&fake_home);
    }

    #[test]
    #[cfg(unix)]
    fn disconnect_reaps_real_child_process_leaving_zero_orphans() {
        let ws = tmpdir("reap-child");
        // Spawn a harmless blocking child (`/bin/cat`) attached to pipes; closing stdin + kill/wait
        // must cleanly terminate and reap it.
        let mut child = Command::new("/bin/cat")
            .current_dir(&ws)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let pid = child.id();
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();

        let shared = Arc::new(SessionShared {
            writer: Mutex::new(Some(Box::new(stdin))),
            pending: Mutex::new(HashMap::new()),
            pending_approvals: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            next_approval_seq: AtomicU64::new(1),
            alive: AtomicBool::new(true),
        });
        let reader_shared = Arc::clone(&shared);
        let sink: EventSink = Arc::new(|_| {});
        let reader_sink = Arc::clone(&sink);
        let ws_display = ws.to_string_lossy().into_owned();
        let reader_thread = std::thread::spawn(move || {
            CodexSession::reader_loop(
                Box::new(BufReader::new(stdout)),
                reader_shared,
                reader_sink,
                ws_display,
            );
        });
        let session = Arc::new(CodexSession {
            workspace_root: ws.clone(),
            binary_path: "/bin/cat".into(),
            server_name: None,
            server_version: None,
            shared,
            loaded_threads: Mutex::new(HashSet::new()),
            child: Mutex::new(Some(child)),
            reader_thread: Mutex::new(Some(reader_thread)),
            stderr_thread: Mutex::new(None),
            emit: sink,
        });

        session.shutdown(Some("test cleanup"));
        assert!(!session.is_alive());
        // `kill(pid, 0)` on Unix returns ESRCH once the child has been reaped.
        let rc = unsafe { libc::kill(pid as libc::pid_t, 0) };
        assert_ne!(rc, 0, "child process {pid} must be reaped after shutdown");

        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    #[cfg(unix)]
    fn enriched_path_prepends_binary_parent_and_resolves_env_shebang_under_minimal_path() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tmpdir("enriched-path");
        let bin_dir = dir.join("custom-node-bin");
        std::fs::create_dir_all(&bin_dir).unwrap();

        // Create a sibling fake interpreter `pica-fake-node` and a `codex` wrapper using
        // `#!/usr/bin/env pica-fake-node` (mirrors real npm/nvm `#!/usr/bin/env node`).
        let fake_interp = bin_dir.join("pica-fake-node");
        std::fs::write(&fake_interp, "#!/bin/sh\necho codex-mock-0.180.0\n").unwrap();
        std::fs::set_permissions(&fake_interp, std::fs::Permissions::from_mode(0o755)).unwrap();

        let fake_codex = bin_dir.join("codex");
        std::fs::write(&fake_codex, "#!/usr/bin/env pica-fake-node\n").unwrap();
        std::fs::set_permissions(&fake_codex, std::fs::Permissions::from_mode(0o755)).unwrap();

        // Even when inherited PATH is Finder's minimal `/usr/bin:/bin`, build_enriched_path
        // places `bin_dir` first so `#!/usr/bin/env pica-fake-node` executes cleanly.
        let minimal = std::ffi::OsStr::new("/usr/bin:/bin");
        let enriched = build_enriched_path(&fake_codex, Some(minimal), None).unwrap();
        let parts: Vec<PathBuf> = std::env::split_paths(&enriched).collect();
        assert_eq!(parts[0], bin_dir);

        let out = Command::new(&fake_codex)
            .arg("--version")
            .env("PATH", &enriched)
            .output()
            .unwrap();
        assert!(out.status.success());
        assert_eq!(
            String::from_utf8_lossy(&out.stdout).trim(),
            "codex-mock-0.180.0"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[cfg(unix)]
    fn replacing_or_dropping_session_reaps_displaced_child_without_orphans() {
        let ws = tmpdir("replace-reap");
        let spawn_cat_session = |root: &Path| -> (u32, Arc<CodexSession>) {
            let mut child = Command::new("/bin/cat")
                .current_dir(root)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .unwrap();
            let pid = child.id();
            let stdin = child.stdin.take().unwrap();
            let stdout = child.stdout.take().unwrap();
            let shared = Arc::new(SessionShared {
                writer: Mutex::new(Some(Box::new(stdin))),
                pending: Mutex::new(HashMap::new()),
                pending_approvals: Mutex::new(HashMap::new()),
                next_id: AtomicU64::new(1),
                next_approval_seq: AtomicU64::new(1),
                alive: AtomicBool::new(true),
            });
            let reader_shared = Arc::clone(&shared);
            let sink: EventSink = Arc::new(|_| {});
            let reader_sink = Arc::clone(&sink);
            let ws_display = root.to_string_lossy().into_owned();
            let reader_thread = std::thread::spawn(move || {
                CodexSession::reader_loop(
                    Box::new(BufReader::new(stdout)),
                    reader_shared,
                    reader_sink,
                    ws_display,
                );
            });
            (
                pid,
                Arc::new(CodexSession {
                    workspace_root: root.to_path_buf(),
                    binary_path: "/bin/cat".into(),
                    server_name: None,
                    server_version: None,
                    shared,
                    loaded_threads: Mutex::new(HashSet::new()),
                    child: Mutex::new(Some(child)),
                    reader_thread: Mutex::new(Some(reader_thread)),
                    stderr_thread: Mutex::new(None),
                    emit: sink,
                }),
            )
        };

        let mgr = CodexManager::new();
        let (pid1, s1) = spawn_cat_session(&ws);
        mgr.install_session(s1);

        // Installing a second session MUST cleanly shut down & reap the first child.
        let (pid2, s2) = spawn_cat_session(&ws);
        mgr.install_session(s2);
        let rc1 = unsafe { libc::kill(pid1 as libc::pid_t, 0) };
        assert_ne!(rc1, 0, "displaced child {pid1} must be reaped");

        // Dropping the manager (which drops the last Arc<CodexSession>) MUST reap the second child.
        drop(mgr);
        let rc2 = unsafe { libc::kill(pid2 as libc::pid_t, 0) };
        assert_ne!(rc2, 0, "dropped child {pid2} must be reaped via Drop");

        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    #[cfg(unix)]
    fn install_allowlist_and_expanded_version_manager_dirs_work_safely() {
        use std::os::unix::fs::PermissionsExt;

        let fake_home = tmpdir("installer-dirs");
        let mise_shims = fake_home.join(".local/share/mise/shims");
        let fnm_bin = fake_home.join(".fnm/aliases/default/bin");
        let pnpm_dir = fake_home.join("Library/pnpm");
        std::fs::create_dir_all(&mise_shims).unwrap();
        std::fs::create_dir_all(&fnm_bin).unwrap();
        std::fs::create_dir_all(&pnpm_dir).unwrap();

        let fake_npm = fnm_bin.join("npm");
        std::fs::write(&fake_npm, "#!/bin/sh\necho npm\n").unwrap();
        std::fs::set_permissions(&fake_npm, std::fs::Permissions::from_mode(0o755)).unwrap();

        let fake_brew = mise_shims.join("brew");
        std::fs::write(&fake_brew, "#!/bin/sh\necho brew\n").unwrap();
        std::fs::set_permissions(&fake_brew, std::fs::Permissions::from_mode(0o755)).unwrap();

        let dirs: Vec<PathBuf> = collect_search_dirs(None, Some(&fake_home))
            .into_iter()
            .filter(|d| d.starts_with(&fake_home))
            .collect();
        assert!(dirs.contains(&pnpm_dir));
        assert!(dirs.contains(&fnm_bin));
        assert!(dirs.contains(&mise_shims));
        assert!(dirs.contains(&fake_home.join(".asdf/shims")));
        assert!(dirs.contains(&fake_home.join(".mise/shims")));
        assert!(dirs.contains(&fake_home.join(".nodenv/shims")));

        assert_eq!(
            detect_available_installers_in_dirs(&dirs),
            vec!["npm".to_string(), "brew".to_string()]
        );

        // Strict allowlist refuses arbitrary methods or shell injection strings.
        assert!(resolve_installer_spec("curl", &dirs).is_err());
        assert!(resolve_installer_spec("npm; rm -rf /", &dirs).is_err());
        let (npm_bin, npm_args, npm_preview) = resolve_installer_spec("npm", &dirs).unwrap();
        assert_eq!(npm_bin, fake_npm);
        assert_eq!(npm_args, &["install", "-g", "@openai/codex"]);
        assert_eq!(npm_preview, "npm install -g @openai/codex");

        let (brew_bin, brew_args, brew_preview) = resolve_installer_spec("brew", &dirs).unwrap();
        assert_eq!(brew_bin, fake_brew);
        assert_eq!(brew_args, &["install", "--cask", "codex"]);
        assert_eq!(brew_preview, "brew install --cask codex");

        let _ = std::fs::remove_dir_all(&fake_home);
    }

    #[test]
    #[cfg(unix)]
    fn mock_installer_streams_logs_enforces_single_flight_and_reaps_on_cancel() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tmpdir("mock-install");
        let ok_script = dir.join("fake-npm-ok");
        std::fs::write(
            &ok_script,
            "#!/bin/sh\necho \"installing $1 $2 $3\"\necho \"warn line\" >&2\nexit 0\n",
        )
        .unwrap();
        std::fs::set_permissions(&ok_script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let events: Arc<Mutex<Vec<CodexEvent>>> = Arc::new(Mutex::new(Vec::new()));
        let events_clone = Arc::clone(&events);
        let sink: EventSink = Arc::new(move |ev| {
            events_clone.lock().unwrap().push(ev);
        });

        let mgr = CodexManager::new();
        let started = mgr
            .start_install_with_command(
                "npm",
                &ok_script,
                &["install", "-g", "@openai/codex"],
                "npm install -g @openai/codex",
                Arc::clone(&sink),
            )
            .unwrap();
        assert_eq!(started.method, "npm");

        // Wait for InstallFinished.
        let mut finished = false;
        for _ in 0..100 {
            if events
                .lock()
                .unwrap()
                .iter()
                .any(|e| matches!(e, CodexEvent::InstallFinished { success: true, .. }))
            {
                finished = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(
            finished,
            "expected InstallFinished(success=true), got events: {:?}",
            events.lock().unwrap()
        );
        {
            let guard = events.lock().unwrap();
            assert!(guard.iter().any(|e| matches!(
                e,
                CodexEvent::InstallOutput { stream, line, .. }
                    if stream == "stdout" && line.contains("@openai/codex")
            )));
            assert!(guard.iter().any(|e| matches!(
                e,
                CodexEvent::InstallOutput { stream, line, .. }
                    if stream == "stderr" && line.contains("warn line")
            )));
        }

        // Now launch a long-running installer and verify single-flight rejection + cancel reaping.
        let slow_script = dir.join("fake-npm-slow");
        std::fs::write(&slow_script, "#!/bin/sh\nexec /bin/sleep 30\n").unwrap();
        std::fs::set_permissions(&slow_script, std::fs::Permissions::from_mode(0o755)).unwrap();

        events.lock().unwrap().clear();
        mgr.start_install_with_command(
            "npm",
            &slow_script,
            &[],
            "npm install -g @openai/codex",
            Arc::clone(&sink),
        )
        .unwrap();

        // Capture child PID while running, and verify a second concurrent install is rejected.
        let child_pid = mgr
            .install_job
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .child
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .id();
        let dup_err = mgr
            .start_install_with_command(
                "npm",
                &ok_script,
                &[],
                "npm install -g @openai/codex",
                Arc::clone(&sink),
            )
            .unwrap_err();
        assert!(dup_err.contains("already in progress"));

        // Cancel must kill + reap the child leaving zero orphans and emit cancelled=true.
        mgr.cancel_install();
        let rc = unsafe { libc::kill(child_pid as libc::pid_t, 0) };
        assert_ne!(rc, 0, "cancelled install child {child_pid} must be reaped");

        let mut saw_cancelled = false;
        for _ in 0..100 {
            if events.lock().unwrap().iter().any(|e| {
                matches!(
                    e,
                    CodexEvent::InstallFinished {
                        success: false,
                        cancelled: true,
                        ..
                    }
                )
            }) {
                saw_cancelled = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(saw_cancelled, "expected InstallFinished(cancelled=true)");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn model_list_parses_data_models_default_hidden_and_degrades_gracefully() {
        // 1. Official `result.data` shape with `model`, `displayName`, `isDefault`, and `hidden`.
        let parsed_data = parse_model_list(&json!({
            "data": [
                {
                    "id": "gpt-5.3-codex",
                    "model": "gpt-5.3-codex",
                    "displayName": "GPT-5.3 Codex",
                    "description": "Latest agentic coding model",
                    "isDefault": true,
                    "hidden": false
                },
                {
                    "id": "internal-hidden",
                    "model": "internal-hidden",
                    "displayName": "Internal Hidden",
                    "hidden": true
                },
                {
                    "id": "gpt-5.4",
                    "displayName": "GPT-5.4",
                    "isDefault": false
                },
                {
                    "id": "gpt-5.3-codex",
                    "displayName": "Duplicate should be ignored"
                }
            ]
        }));
        assert_eq!(parsed_data.len(), 2);
        assert_eq!(parsed_data[0].id, "gpt-5.3-codex");
        assert_eq!(parsed_data[0].display_name, "GPT-5.3 Codex");
        assert_eq!(
            parsed_data[0].description.as_deref(),
            Some("Latest agentic coding model")
        );
        assert!(parsed_data[0].is_default);
        assert_eq!(parsed_data[1].id, "gpt-5.4");
        assert!(!parsed_data[1].is_default);

        // 2. Alternate `result.models` shape with snake_case `is_default` and `name`.
        let parsed_models = parse_model_list(&json!({
            "models": [
                { "id": "o3", "name": "o3 Reasoning", "is_default": true }
            ]
        }));
        assert_eq!(parsed_models.len(), 1);
        assert_eq!(parsed_models[0].id, "o3");
        assert_eq!(parsed_models[0].display_name, "o3 Reasoning");
        assert!(parsed_models[0].is_default);

        // 3. Live mock transport: verifies `model/list` RPC, graceful degradation on unsupported
        // RPC error (-32601), and omitting `model` on `turn/start` when None/empty.
        let ws = tmpdir("codex-models-ws");
        let (c2s_w, c2s_r) = mem_pipe();
        let (mut s2c_w, s2c_r) = mem_pipe();
        let fail_models = Arc::new(AtomicBool::new(false));
        let fail_models_srv = Arc::clone(&fail_models);
        let saw_turn_without_model = Arc::new(AtomicBool::new(false));
        let saw_turn_without_model_srv = Arc::clone(&saw_turn_without_model);

        let srv = std::thread::spawn(move || {
            let mut reader = BufReader::new(c2s_r);
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap_or(0) > 0 {
                let val: Value = serde_json::from_str(&line).unwrap();
                line.clear();
                let id = val.get("id").cloned();
                if let Some(method) = val.get("method").and_then(|v| v.as_str()) {
                    match method {
                        "initialize" => {
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"result":{"serverInfo":{"name":"mock","version":"0.181.0"}}})
                            )
                            .unwrap();
                        }
                        "model/list" => {
                            if fail_models_srv.load(Ordering::SeqCst) {
                                writeln!(
                                    s2c_w,
                                    "{}",
                                    json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Method not found"}})
                                )
                                .unwrap();
                            } else {
                                writeln!(
                                    s2c_w,
                                    "{}",
                                    json!({
                                        "jsonrpc":"2.0",
                                        "id":id,
                                        "result": {
                                            "data": [
                                                { "id": "gpt-5.3-codex", "displayName": "GPT-5.3 Codex", "isDefault": true },
                                                { "id": "hidden-m", "displayName": "Hidden", "hidden": true }
                                            ]
                                        }
                                    })
                                )
                                .unwrap();
                            }
                        }
                        "thread/resume" => {
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"result":{"thread":{"id":val["params"]["threadId"]}}})
                            )
                            .unwrap();
                        }
                        "turn/start" => {
                            if val["params"].get("model").is_none() {
                                saw_turn_without_model_srv.store(true, Ordering::SeqCst);
                            }
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"result":{"turn":{"id":"turn-m1","status":"in_progress"}}})
                            )
                            .unwrap();
                        }
                        _ => {}
                    }
                }
            }
        });

        let session = CodexSession::start_with_transport(
            ws.clone(),
            "/mock/codex".into(),
            Box::new(BufReader::new(s2c_r)),
            Box::new(c2s_w),
            None,
            None,
            Arc::new(|_| {}),
        )
        .unwrap();
        let mgr = CodexManager::new();
        mgr.install_session(session);

        let models = mgr.model_list().unwrap();
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "gpt-5.3-codex");
        assert!(models[0].is_default);

        // When older CLI returns Method Not Found, model_list returns empty Vec without error.
        fail_models.store(true, Ordering::SeqCst);
        let fallback = mgr.model_list().unwrap();
        assert!(fallback.is_empty());

        // When model is empty/None, turn_start omits `model` so ~/.codex/config.toml default applies.
        mgr.turn_start("thr-1", "hi", &[], Some(""), Some("on-request"))
            .unwrap();
        assert!(saw_turn_without_model.load(Ordering::SeqCst));

        mgr.disconnect_all();
        let _ = srv.join();
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn historical_thread_auto_resumes_once_and_caches_subsequent_turns() {
        let ws = tmpdir("codex-resume-once");
        let canon = crate::canonicalize_strict(&ws).unwrap();
        let canon_str = canon.to_string_lossy().into_owned();
        let grants = Grants::default();
        grants.grant(&ws);

        let (c2s_w, c2s_r) = mem_pipe();
        let (mut s2c_w, s2c_r) = mem_pipe();
        let recorded_methods: Arc<Mutex<Vec<(String, Value)>>> = Arc::new(Mutex::new(Vec::new()));
        let recorded_srv = Arc::clone(&recorded_methods);

        let srv = std::thread::spawn(move || {
            let mut reader = BufReader::new(c2s_r);
            let mut line = String::new();
            let mut loaded = HashSet::new();
            loop {
                line.clear();
                if reader.read_line(&mut line).unwrap_or(0) == 0 {
                    break;
                }
                let Ok(val) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if let Some(method) = val.get("method").and_then(|m| m.as_str()) {
                    let id = val.get("id").cloned();
                    let params = val.get("params").cloned().unwrap_or(Value::Null);
                    recorded_srv
                        .lock()
                        .unwrap()
                        .push((method.to_string(), params.clone()));
                    match method {
                        "initialize" => {
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"result":{"serverInfo":{"name":"mock","version":"0.182.0"}}})
                            )
                            .unwrap();
                        }
                        "thread/list" => {
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"result":{"data":[{"id":"thr-hist-1","title":"Old chat"}]}})
                            )
                            .unwrap();
                        }
                        "thread/resume" => {
                            let tid = params["threadId"].as_str().unwrap().to_string();
                            loaded.insert(tid.clone());
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"result":{"thread":{"id":tid}}})
                            )
                            .unwrap();
                        }
                        "turn/start" => {
                            let tid = params["threadId"].as_str().unwrap();
                            if !loaded.contains(tid) {
                                writeln!(
                                    s2c_w,
                                    "{}",
                                    json!({"jsonrpc":"2.0","id":id,"error":{"code":-32000,"message":format!("thread not found: {tid}")}})
                                )
                                .unwrap();
                            } else {
                                writeln!(
                                    s2c_w,
                                    "{}",
                                    json!({"jsonrpc":"2.0","id":id,"result":{"turn":{"id":"turn-ok","status":"in_progress"}}})
                                )
                                .unwrap();
                            }
                        }
                        _ => {}
                    }
                }
            }
        });

        let session = CodexSession::start_with_transport(
            canon.clone(),
            "/mock/codex".into(),
            Box::new(BufReader::new(s2c_r)),
            Box::new(c2s_w),
            None,
            None,
            Arc::new(|_| {}),
        )
        .unwrap();
        let mgr = CodexManager::new();
        mgr.install_session(session);

        let threads = mgr.thread_list(&grants, &canon_str).unwrap();
        assert_eq!(threads.len(), 1);
        assert_eq!(threads[0].id, "thr-hist-1");

        // 1. First turn on historical thread -> calls thread/resume with cwd & policy, then turn/start.
        let r1 = mgr
            .turn_start("thr-hist-1", "First message", &[], None, Some("on-request"))
            .unwrap();
        assert_eq!(r1.turn_id, "turn-ok");

        // 2. Second turn on same thread -> cached in loaded_threads, MUST NOT call thread/resume again.
        let r2 = mgr
            .turn_start(
                "thr-hist-1",
                "Second message",
                &[],
                None,
                Some("on-request"),
            )
            .unwrap();
        assert_eq!(r2.turn_id, "turn-ok");

        let log = recorded_methods.lock().unwrap();
        let relevant: Vec<&str> = log
            .iter()
            .map(|(m, _)| m.as_str())
            .filter(|m| *m == "thread/resume" || *m == "turn/start")
            .collect();
        assert_eq!(relevant, vec!["thread/resume", "turn/start", "turn/start"]);

        let resume_params = &log.iter().find(|(m, _)| m == "thread/resume").unwrap().1;
        assert_eq!(resume_params["threadId"], "thr-hist-1");
        assert_eq!(resume_params["cwd"], canon_str);
        assert_eq!(resume_params["approvalPolicy"], "on-request");

        mgr.disconnect_all();
        let _ = srv.join();
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn turn_start_self_heals_evicted_thread_on_thread_not_found_once() {
        let ws = tmpdir("codex-evicted-retry");
        let canon = crate::canonicalize_strict(&ws).unwrap();
        let canon_str = canon.to_string_lossy().into_owned();
        let grants = Grants::default();
        grants.grant(&ws);

        let (c2s_w, c2s_r) = mem_pipe();
        let (mut s2c_w, s2c_r) = mem_pipe();
        let methods: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let methods_srv = Arc::clone(&methods);

        let srv = std::thread::spawn(move || {
            let mut reader = BufReader::new(c2s_r);
            let mut line = String::new();
            let mut turn_attempts = 0usize;
            loop {
                line.clear();
                if reader.read_line(&mut line).unwrap_or(0) == 0 {
                    break;
                }
                let Ok(val) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if let Some(method) = val.get("method").and_then(|m| m.as_str()) {
                    let id = val.get("id").cloned();
                    methods_srv.lock().unwrap().push(method.to_string());
                    match method {
                        "initialize" => {
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"result":{"serverInfo":{"name":"mock","version":"0.182.0"}}})
                            )
                            .unwrap();
                        }
                        "thread/start" => {
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"result":{"thread":{"id":"thr-evicted","title":"Fresh"}}})
                            )
                            .unwrap();
                        }
                        "thread/resume" => {
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"result":{"thread":{"id":"thr-evicted"}}})
                            )
                            .unwrap();
                        }
                        "turn/start" => {
                            turn_attempts += 1;
                            if turn_attempts == 1 {
                                // Simulate server having evicted the previously started thread.
                                writeln!(
                                    s2c_w,
                                    "{}",
                                    json!({"jsonrpc":"2.0","id":id,"error":{"code":-32000,"message":"Thread Not Found: thr-evicted"}})
                                )
                                .unwrap();
                            } else {
                                writeln!(
                                    s2c_w,
                                    "{}",
                                    json!({"jsonrpc":"2.0","id":id,"result":{"turn":{"id":"turn-recovered","status":"in_progress"}}})
                                )
                                .unwrap();
                            }
                        }
                        _ => {}
                    }
                }
            }
        });

        let session = CodexSession::start_with_transport(
            canon.clone(),
            "/mock/codex".into(),
            Box::new(BufReader::new(s2c_r)),
            Box::new(c2s_w),
            None,
            None,
            Arc::new(|_| {}),
        )
        .unwrap();
        let mgr = CodexManager::new();
        mgr.install_session(session);

        // Starting the thread populates `loaded_threads` without calling `thread/resume`.
        let started = mgr.thread_start(&grants, &canon_str).unwrap();
        assert_eq!(started.id, "thr-evicted");

        // First `turn/start` fails with `Thread Not Found`, triggers one `thread/resume`, then retries and succeeds.
        let res = mgr
            .turn_start("thr-evicted", "Retry me", &[], None, Some("on-request"))
            .unwrap();
        assert_eq!(res.turn_id, "turn-recovered");

        let log = methods.lock().unwrap();
        let seq: Vec<&str> = log
            .iter()
            .map(|s| s.as_str())
            .filter(|m| matches!(*m, "thread/start" | "thread/resume" | "turn/start"))
            .collect();
        assert_eq!(
            seq,
            vec!["thread/start", "turn/start", "thread/resume", "turn/start"]
        );

        mgr.disconnect_all();
        let _ = srv.join();
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn legacy_server_method_not_found_on_thread_resume_degrades_gracefully() {
        let ws = tmpdir("codex-legacy-resume");
        let canon = crate::canonicalize_strict(&ws).unwrap();

        let (c2s_w, c2s_r) = mem_pipe();
        let (mut s2c_w, s2c_r) = mem_pipe();
        let methods: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let methods_srv = Arc::clone(&methods);

        let srv = std::thread::spawn(move || {
            let mut reader = BufReader::new(c2s_r);
            let mut line = String::new();
            loop {
                line.clear();
                if reader.read_line(&mut line).unwrap_or(0) == 0 {
                    break;
                }
                let Ok(val) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if let Some(method) = val.get("method").and_then(|m| m.as_str()) {
                    let id = val.get("id").cloned();
                    methods_srv.lock().unwrap().push(method.to_string());
                    match method {
                        "initialize" => {
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"result":{"serverInfo":{"name":"mock","version":"0.150.0"}}})
                            )
                            .unwrap();
                        }
                        "thread/resume" => {
                            // Standard JSON-RPC -32601 with custom wording.
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unsupported RPC"}})
                            )
                            .unwrap();
                        }
                        "turn/start" => {
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"result":{"turn":{"id":"turn-legacy","status":"in_progress"}}})
                            )
                            .unwrap();
                        }
                        _ => {}
                    }
                }
            }
        });

        let session = CodexSession::start_with_transport(
            canon,
            "/mock/codex".into(),
            Box::new(BufReader::new(s2c_r)),
            Box::new(c2s_w),
            None,
            None,
            Arc::new(|_| {}),
        )
        .unwrap();
        let mgr = CodexManager::new();
        mgr.install_session(session);

        let r1 = mgr
            .turn_start("thr-legacy", "Hello legacy", &[], None, Some("on-request"))
            .unwrap();
        assert_eq!(r1.turn_id, "turn-legacy");

        // Subsequent turn does not re-probe `thread/resume`.
        let r2 = mgr
            .turn_start("thr-legacy", "Second legacy", &[], None, Some("on-request"))
            .unwrap();
        assert_eq!(r2.turn_id, "turn-legacy");

        let log = methods.lock().unwrap();
        let seq: Vec<&str> = log
            .iter()
            .map(|s| s.as_str())
            .filter(|m| *m == "thread/resume" || *m == "turn/start")
            .collect();
        assert_eq!(seq, vec!["thread/resume", "turn/start", "turn/start"]);

        mgr.disconnect_all();
        let _ = srv.join();
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn permanently_deleted_thread_returns_clear_error_without_infinite_retry() {
        let ws = tmpdir("codex-deleted-thread");
        let canon = crate::canonicalize_strict(&ws).unwrap();

        let (c2s_w, c2s_r) = mem_pipe();
        let (mut s2c_w, s2c_r) = mem_pipe();
        let methods: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let methods_srv = Arc::clone(&methods);

        let srv = std::thread::spawn(move || {
            let mut reader = BufReader::new(c2s_r);
            let mut line = String::new();
            loop {
                line.clear();
                if reader.read_line(&mut line).unwrap_or(0) == 0 {
                    break;
                }
                let Ok(val) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if let Some(method) = val.get("method").and_then(|m| m.as_str()) {
                    let id = val.get("id").cloned();
                    methods_srv.lock().unwrap().push(method.to_string());
                    match method {
                        "initialize" => {
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"result":{"serverInfo":{"name":"mock","version":"0.182.0"}}})
                            )
                            .unwrap();
                        }
                        "thread/resume" | "turn/start" => {
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"error":{"code":-32000,"message":"thread not found: thr-gone"}})
                            )
                            .unwrap();
                        }
                        _ => {}
                    }
                }
            }
        });

        let session = CodexSession::start_with_transport(
            canon,
            "/mock/codex".into(),
            Box::new(BufReader::new(s2c_r)),
            Box::new(c2s_w),
            None,
            None,
            Arc::new(|_| {}),
        )
        .unwrap();
        let mgr = CodexManager::new();
        mgr.install_session(session);

        let err = mgr
            .turn_start(
                "thr-gone",
                "Ping deleted thread",
                &[],
                None,
                Some("on-request"),
            )
            .unwrap_err();
        assert!(
            err.to_ascii_lowercase().contains("thread not found"),
            "expected clear thread-not-found error, got: {err}"
        );

        let log = methods.lock().unwrap();
        let resume_count = log.iter().filter(|m| m.as_str() == "thread/resume").count();
        let turn_count = log.iter().filter(|m| m.as_str() == "turn/start").count();
        assert_eq!(resume_count, 1, "must not retry thread/resume in a loop");
        assert_eq!(
            turn_count, 0,
            "must not call turn/start after resume already failed"
        );

        mgr.disconnect_all();
        let _ = srv.join();
        let _ = std::fs::remove_dir_all(&ws);
    }
}
