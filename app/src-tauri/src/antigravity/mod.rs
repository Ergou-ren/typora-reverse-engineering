//! Antigravity CLI (`agy acp --stdio --sandbox`) native stdio JSON-RPC 2.0
//! bridge (ADR 0025, Issue #332).
//!
//! Security & lifecycle invariants:
//! - Zero new Rust crates, zero shell invocation (`sh -c`), zero credential storage.
//! - Always spawns `agy acp --stdio --sandbox`; NEVER passes
//!   `--dangerously-skip-permissions` or disables sandbox/approval prompts.
//! - Every workspace command enforces `check_grant(&grants, ...)` BEFORE spawning
//!   or touching paths; `current_dir` is locked to the canonical granted root.
//! - `@file` context attachments reject absolute paths, `..`, NUL, and newlines.
//! - Binary probing inspects standard macOS/Unix/Windows filesystem paths and
//!   injects an enriched `PATH` via `std::env::join_paths` so Finder-launched
//!   `.app` bundles resolve `#!/usr/bin/env` shims reliably.
//! - `connect_lock` serializes connect races, `Option::replace` shuts down
//!   displaced sessions, `Drop for AntigravitySession` reaps children cleanly,
//!   and `shutdown_all()` runs on disconnect, `finish_leave`, and `RunEvent::Exit`.

use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::OsString;
use std::io::{BufRead, BufReader, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};

use crate::{check_grant, Grants};

pub const ANTIGRAVITY_EVENT_NAME: &str = "antigravity-event";
const ACP_PROTOCOL_VERSION: u32 = 1;
const CLIENT_NAME: &str = "pica";
const CLIENT_VERSION: &str = env!("CARGO_PKG_VERSION");
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const RPC_DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);
const RPC_PROMPT_TIMEOUT: Duration = Duration::from_secs(600);
const SHUTDOWN_WAIT_TIMEOUT: Duration = Duration::from_millis(350);
const STDERR_RING_LIMIT: usize = 24;

pub const DEFAULT_INSTALL_HINT: &str =
    "npm install -g @google/antigravity-cli || brew install antigravity-cli";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AntigravityProbeResult {
    pub available: bool,
    pub binary_path: Option<String>,
    pub version: Option<String>,
    pub authenticated: bool,
    pub install_hint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AntigravityModelInfo {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AntigravityModeInfo {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AntigravityHistoryMessage {
    pub role: String,
    pub text: String,
    #[serde(default)]
    pub thinking: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AntigravitySessionSummary {
    pub session_id: String,
    pub title: String,
    pub cwd: String,
    pub updated_at: Option<String>,
    #[serde(default)]
    pub available_models: Vec<AntigravityModelInfo>,
    #[serde(default)]
    pub current_model_id: Option<String>,
    #[serde(default)]
    pub available_modes: Vec<AntigravityModeInfo>,
    #[serde(default)]
    pub current_mode_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AntigravitySessionLoadResult {
    pub session_id: String,
    pub title: String,
    pub cwd: String,
    pub available_models: Vec<AntigravityModelInfo>,
    pub current_model_id: Option<String>,
    pub available_modes: Vec<AntigravityModeInfo>,
    pub current_mode_id: Option<String>,
    pub messages: Vec<AntigravityHistoryMessage>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AntigravityConnectResult {
    pub connected: bool,
    pub workspace_root: String,
    pub protocol_version: u32,
    pub agent_name: String,
    pub agent_version: Option<String>,
    pub sandbox_enabled: bool,
    pub session_id: String,
    pub sessions: Vec<AntigravitySessionSummary>,
    pub available_models: Vec<AntigravityModelInfo>,
    pub current_model_id: Option<String>,
    pub available_modes: Vec<AntigravityModeInfo>,
    pub current_mode_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AntigravityFileRef {
    pub rel_path: String,
    pub start_line: Option<u32>,
    pub end_line: Option<u32>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AntigravityPromptResult {
    pub turn_id: String,
    pub session_id: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AntigravityPermissionDecision {
    AllowOnce,
    AllowSession,
    Reject,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AntigravityPermissionOption {
    pub option_id: String,
    pub name: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AntigravityEvent {
    #[serde(rename_all = "camelCase")]
    StatusChanged {
        status: String,
        message: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    SessionUpdated {
        session_id: String,
        title: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    AssistantDelta {
        session_id: String,
        turn_id: String,
        delta: String,
    },
    #[serde(rename_all = "camelCase")]
    ThinkingDelta {
        session_id: String,
        turn_id: String,
        delta: String,
    },
    #[serde(rename_all = "camelCase")]
    UserMessageReplay { session_id: String, text: String },
    #[serde(rename_all = "camelCase")]
    ConfigUpdated {
        session_id: String,
        current_model_id: Option<String>,
        current_mode_id: Option<String>,
        available_models: Option<Vec<AntigravityModelInfo>>,
        available_modes: Option<Vec<AntigravityModeInfo>>,
    },
    #[serde(rename_all = "camelCase")]
    ToolCall {
        session_id: String,
        turn_id: String,
        tool_call_id: String,
        title: String,
        kind: String,
        status: String,
        input: Option<String>,
        output: Option<String>,
        locations: Vec<String>,
    },
    #[serde(rename_all = "camelCase")]
    FileChanged {
        session_id: String,
        turn_id: String,
        rel_path: String,
        status: String,
    },
    #[serde(rename_all = "camelCase")]
    PermissionRequest {
        request_id: String,
        session_id: String,
        turn_id: Option<String>,
        tool_call_id: String,
        title: String,
        kind: String,
        detail: Option<String>,
        locations: Vec<String>,
        options: Vec<AntigravityPermissionOption>,
    },
    #[serde(rename_all = "camelCase")]
    TurnCompleted {
        session_id: String,
        turn_id: String,
        stop_reason: String,
    },
    #[serde(rename_all = "camelCase")]
    TurnError {
        session_id: String,
        turn_id: Option<String>,
        message: String,
        auth_required: bool,
    },
}

type EventSink = Arc<dyn Fn(AntigravityEvent) + Send + Sync>;
type PendingRpcMap = Arc<Mutex<HashMap<u64, mpsc::Sender<Result<Value, String>>>>>;

#[derive(Debug, Clone)]
struct PendingPermission {
    rpc_id: Value,
    session_id: String,
    options: Vec<AntigravityPermissionOption>,
}

#[derive(Debug, Clone)]
struct ActiveTurn {
    session_id: String,
    turn_id: String,
}

/// Manages the single active Antigravity ACP child process for the app.
#[derive(Clone)]
pub struct AntigravityManager {
    /// Serializes connect calls so concurrent clicks cannot race and leak a child.
    connect_lock: Arc<Mutex<()>>,
    active: Arc<Mutex<Option<Arc<AntigravitySession>>>>,
}

impl Default for AntigravityManager {
    fn default() -> Self {
        Self::new()
    }
}

impl AntigravityManager {
    pub fn new() -> Self {
        Self {
            connect_lock: Arc::new(Mutex::new(())),
            active: Arc::new(Mutex::new(None)),
        }
    }

    pub fn shutdown_all(&self) {
        let displaced = {
            let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
            guard.take()
        };
        if let Some(session) = displaced {
            session.shutdown();
        }
    }

    fn current_session(&self) -> Result<Arc<AntigravitySession>, String> {
        let guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .as_ref()
            .filter(|s| !s.is_closed())
            .cloned()
            .ok_or_else(|| "Antigravity ACP is not connected".to_string())
    }

    fn install_session(&self, session: Arc<AntigravitySession>) {
        let displaced = {
            let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
            guard.replace(session)
        };
        if let Some(old) = displaced {
            old.shutdown();
        }
    }

    fn connect_with_program(
        &self,
        workspace_root: PathBuf,
        program: &Path,
        args: &[&str],
        enriched_path: Option<OsString>,
        sink: EventSink,
    ) -> Result<AntigravityConnectResult, String> {
        let _connect_guard = self.connect_lock.lock().unwrap_or_else(|e| e.into_inner());

        // Tear down any existing session before spawning a fresh one.
        self.shutdown_all();

        sink(AntigravityEvent::StatusChanged {
            status: "connecting".to_string(),
            message: None,
        });

        let session = match AntigravitySession::spawn(
            workspace_root.clone(),
            program,
            args,
            enriched_path,
            sink.clone(),
        ) {
            Ok(s) => s,
            Err(err) => {
                sink(AntigravityEvent::StatusChanged {
                    status: "error".to_string(),
                    message: Some(err.clone()),
                });
                return Err(err);
            }
        };

        let init_res = match session.initialize() {
            Ok(r) => r,
            Err(err) => {
                session.shutdown();
                sink(AntigravityEvent::StatusChanged {
                    status: "error".to_string(),
                    message: Some(err.clone()),
                });
                return Err(err);
            }
        };

        let created_session = match session.create_session(&workspace_root) {
            Ok(s) => s,
            Err(err) => {
                session.shutdown();
                sink(AntigravityEvent::StatusChanged {
                    status: "error".to_string(),
                    message: Some(err.clone()),
                });
                return Err(err);
            }
        };

        let sessions = session.list_sessions_best_effort(&workspace_root);
        self.install_session(session);

        sink(AntigravityEvent::StatusChanged {
            status: "connected".to_string(),
            message: None,
        });

        let available_models = if !created_session.available_models.is_empty() {
            created_session.available_models
        } else {
            init_res.available_models
        };
        let current_model_id = created_session
            .current_model_id
            .or(init_res.current_model_id);
        let available_modes = if !created_session.available_modes.is_empty() {
            created_session.available_modes
        } else {
            init_res.available_modes
        };
        let current_mode_id = created_session.current_mode_id.or(init_res.current_mode_id);

        Ok(AntigravityConnectResult {
            connected: true,
            workspace_root: workspace_root.to_string_lossy().to_string(),
            protocol_version: init_res.protocol_version,
            agent_name: init_res.agent_name,
            agent_version: init_res.agent_version,
            sandbox_enabled: true,
            session_id: created_session.session_id,
            sessions,
            available_models,
            current_model_id,
            available_modes,
            current_mode_id,
        })
    }
}

struct InitResult {
    protocol_version: u32,
    agent_name: String,
    agent_version: Option<String>,
    available_models: Vec<AntigravityModelInfo>,
    current_model_id: Option<String>,
    available_modes: Vec<AntigravityModeInfo>,
    current_mode_id: Option<String>,
}

struct AntigravitySession {
    workspace_root: PathBuf,
    child: Mutex<Option<Child>>,
    writer_tx: Mutex<Option<mpsc::Sender<String>>>,
    next_rpc_id: AtomicU64,
    next_turn_seq: AtomicU64,
    next_perm_seq: AtomicU64,
    pending_rpc: PendingRpcMap,
    pending_permissions: Arc<Mutex<HashMap<String, PendingPermission>>>,
    active_turn: Arc<Mutex<Option<ActiveTurn>>>,
    known_sessions: Arc<Mutex<Vec<AntigravitySessionSummary>>>,
    tool_kinds: Arc<Mutex<HashMap<String, String>>>,
    stderr_ring: Arc<Mutex<VecDeque<String>>>,
    sink: EventSink,
    closed: Arc<AtomicBool>,
}

impl Drop for AntigravitySession {
    fn drop(&mut self) {
        self.shutdown();
    }
}

impl AntigravitySession {
    fn spawn(
        workspace_root: PathBuf,
        program: &Path,
        args: &[&str],
        enriched_path: Option<OsString>,
        sink: EventSink,
    ) -> Result<Arc<Self>, String> {
        let mut cmd = Command::new(program);
        cmd.args(args)
            .current_dir(&workspace_root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(path_env) = enriched_path {
            cmd.env("PATH", path_env);
        }

        let mut child = cmd.spawn().map_err(|e| {
            format!(
                "failed to start Antigravity CLI ({}): {e}",
                program.display()
            )
        })?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Antigravity CLI stdin unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Antigravity CLI stdout unavailable".to_string())?;
        let stderr = child.stderr.take();

        let (writer_tx, writer_rx) = mpsc::channel::<String>();

        let session = Arc::new(Self {
            workspace_root,
            child: Mutex::new(Some(child)),
            writer_tx: Mutex::new(Some(writer_tx)),
            next_rpc_id: AtomicU64::new(1),
            next_turn_seq: AtomicU64::new(1),
            next_perm_seq: AtomicU64::new(1),
            pending_rpc: Arc::new(Mutex::new(HashMap::new())),
            pending_permissions: Arc::new(Mutex::new(HashMap::new())),
            active_turn: Arc::new(Mutex::new(None)),
            known_sessions: Arc::new(Mutex::new(Vec::new())),
            tool_kinds: Arc::new(Mutex::new(HashMap::new())),
            stderr_ring: Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_RING_LIMIT))),
            sink,
            closed: Arc::new(AtomicBool::new(false)),
        });

        // Writer thread: serializes outbound JSONL lines and closes stdin cleanly on drop.
        std::thread::Builder::new()
            .name("agy-acp-writer".to_string())
            .spawn(move || {
                let mut stdin = stdin;
                while let Ok(line) = writer_rx.recv() {
                    if stdin.write_all(line.as_bytes()).is_err() {
                        break;
                    }
                    if stdin.write_all(b"\n").is_err() {
                        break;
                    }
                    if stdin.flush().is_err() {
                        break;
                    }
                }
            })
            .map_err(|e| format!("failed to spawn ACP writer thread: {e}"))?;

        // Stderr drain thread: keeps pipe drained and retains tail diagnostics.
        if let Some(stderr) = stderr {
            let stderr_ring = Arc::clone(&session.stderr_ring);
            let _ = std::thread::Builder::new()
                .name("agy-acp-stderr".to_string())
                .spawn(move || {
                    let reader = BufReader::new(stderr);
                    for line in reader.lines().map_while(Result::ok) {
                        let trimmed = line.trim().to_string();
                        if trimmed.is_empty() {
                            continue;
                        }
                        let mut ring = stderr_ring.lock().unwrap_or_else(|e| e.into_inner());
                        if ring.len() >= STDERR_RING_LIMIT {
                            ring.pop_front();
                        }
                        ring.push_back(trimmed);
                    }
                });
        }

        // Reader thread: parses inbound JSON-RPC responses, notifications, and server requests.
        let session_weak = Arc::downgrade(&session);
        std::thread::Builder::new()
            .name("agy-acp-reader".to_string())
            .spawn(move || {
                let reader = BufReader::new(stdout);
                for line in reader.lines().map_while(Result::ok) {
                    let Some(sess) = session_weak.upgrade() else {
                        break;
                    };
                    sess.handle_inbound_line(&line);
                }
                if let Some(sess) = session_weak.upgrade() {
                    sess.handle_stdout_eof();
                }
            })
            .map_err(|e| format!("failed to spawn ACP reader thread: {e}"))?;

        Ok(session)
    }

    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }

    fn ensure_workspace(&self, granted_root: &Path) -> Result<(), String> {
        if self.workspace_root == granted_root {
            Ok(())
        } else {
            Err(format!(
                "workspace root mismatch: active Antigravity session belongs to `{}` rather than `{}`",
                self.workspace_root.display(),
                granted_root.display()
            ))
        }
    }

    fn send_raw_json(&self, value: &Value) -> Result<(), String> {
        let encoded =
            serde_json::to_string(value).map_err(|e| format!("JSON encode error: {e}"))?;
        let guard = self.writer_tx.lock().unwrap_or_else(|e| e.into_inner());
        let tx = guard
            .as_ref()
            .ok_or_else(|| "Antigravity ACP connection closed".to_string())?;
        tx.send(encoded)
            .map_err(|_| "Antigravity ACP writer closed".to_string())
    }

    fn call_rpc(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        if self.is_closed() {
            return Err("Antigravity ACP connection closed".to_string());
        }
        let id = self.next_rpc_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = mpsc::channel();
        {
            let mut pending = self.pending_rpc.lock().unwrap_or_else(|e| e.into_inner());
            pending.insert(id, tx);
        }

        let payload = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });

        if let Err(err) = self.send_raw_json(&payload) {
            let mut pending = self.pending_rpc.lock().unwrap_or_else(|e| e.into_inner());
            pending.remove(&id);
            return Err(err);
        }

        match rx.recv_timeout(timeout) {
            Ok(res) => res,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let mut pending = self.pending_rpc.lock().unwrap_or_else(|e| e.into_inner());
                pending.remove(&id);
                Err(format!("Antigravity ACP request `{method}` timed out"))
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                let stderr_hint = self.stderr_summary();
                if stderr_hint.is_empty() {
                    Err(format!("Antigravity ACP disconnected during `{method}`"))
                } else {
                    Err(format!(
                        "Antigravity ACP disconnected during `{method}`: {stderr_hint}"
                    ))
                }
            }
        }
    }

    fn send_notification(&self, method: &str, params: Value) -> Result<(), String> {
        let payload = json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        });
        self.send_raw_json(&payload)
    }

    fn initialize(&self) -> Result<InitResult, String> {
        let res = self.call_rpc(
            "initialize",
            json!({
                "protocolVersion": ACP_PROTOCOL_VERSION,
                "clientCapabilities": {},
                "clientInfo": {
                    "name": CLIENT_NAME,
                    "version": CLIENT_VERSION,
                }
            }),
            RPC_DEFAULT_TIMEOUT,
        )?;

        let protocol_version = res
            .get("protocolVersion")
            .or_else(|| res.get("protocol_version"))
            .and_then(Value::as_u64)
            .unwrap_or(u64::from(ACP_PROTOCOL_VERSION)) as u32;

        let agent_info = res.get("agentInfo").or_else(|| res.get("agent_info"));
        let agent_name = agent_info
            .and_then(|v| v.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("Antigravity ACP")
            .to_string();
        let agent_version = agent_info
            .and_then(|v| v.get("version"))
            .and_then(Value::as_str)
            .map(ToString::to_string);

        let (available_models, current_model_id) = parse_session_models(&res);
        let (available_modes, current_mode_id) = parse_session_modes(&res);

        Ok(InitResult {
            protocol_version,
            agent_name,
            agent_version,
            available_models,
            current_model_id,
            available_modes,
            current_mode_id,
        })
    }

    fn create_session(&self, workspace_root: &Path) -> Result<AntigravitySessionSummary, String> {
        let cwd = workspace_root.to_string_lossy().to_string();
        let res = self.call_rpc(
            "session/new",
            json!({
                "cwd": cwd,
                "mcpServers": [],
            }),
            RPC_DEFAULT_TIMEOUT,
        )?;

        let session_id = res
            .get("sessionId")
            .or_else(|| res.get("session_id"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "ACP session/new returned no sessionId".to_string())?
            .to_string();

        let title = res
            .get("title")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|| default_session_title(&session_id));

        let (available_models, current_model_id) = parse_session_models(&res);
        let (available_modes, current_mode_id) = parse_session_modes(&res);

        let summary = AntigravitySessionSummary {
            session_id: session_id.clone(),
            title,
            cwd: workspace_root.to_string_lossy().to_string(),
            updated_at: None,
            available_models,
            current_model_id,
            available_modes,
            current_mode_id,
        };
        self.upsert_known_session(summary.clone());
        Ok(summary)
    }

    fn load_session(
        &self,
        workspace_root: &Path,
        session_id: &str,
    ) -> Result<AntigravitySessionLoadResult, String> {
        self.ensure_workspace(workspace_root)?;
        let sid = session_id.trim();
        if sid.is_empty() {
            return Err("session_id cannot be empty".to_string());
        }
        let cwd = workspace_root.to_string_lossy().to_string();

        let res = match self.call_rpc(
            "session/load",
            json!({
                "sessionId": sid,
                "cwd": cwd,
                "mcpServers": [],
            }),
            RPC_DEFAULT_TIMEOUT,
        ) {
            Ok(v) => v,
            Err(err) if is_method_not_found_error(&err) => self.call_rpc(
                "session/resume",
                json!({
                    "sessionId": sid,
                    "cwd": cwd,
                }),
                RPC_DEFAULT_TIMEOUT,
            )?,
            Err(err) => return Err(err),
        };

        let resolved_id = res
            .get("sessionId")
            .or_else(|| res.get("session_id"))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(sid)
            .to_string();

        let existing_title = self
            .known_sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|s| s.session_id == resolved_id)
            .map(|s| s.title.clone());

        let title = res
            .get("title")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.trim().to_string())
            .or(existing_title)
            .unwrap_or_else(|| default_session_title(&resolved_id));

        let (available_models, current_model_id) = parse_session_models(&res);
        let (available_modes, current_mode_id) = parse_session_modes(&res);
        let messages = parse_history_messages(&res);

        let summary = AntigravitySessionSummary {
            session_id: resolved_id.clone(),
            title: title.clone(),
            cwd: cwd.clone(),
            updated_at: None,
            available_models: available_models.clone(),
            current_model_id: current_model_id.clone(),
            available_modes: available_modes.clone(),
            current_mode_id: current_mode_id.clone(),
        };
        self.upsert_known_session(summary);

        Ok(AntigravitySessionLoadResult {
            session_id: resolved_id,
            title,
            cwd,
            available_models,
            current_model_id,
            available_modes,
            current_mode_id,
            messages,
        })
    }

    fn set_config(
        &self,
        workspace_root: &Path,
        session_id: &str,
        model_id: Option<&str>,
        mode_id: Option<&str>,
    ) -> Result<(), String> {
        self.ensure_workspace(workspace_root)?;
        let sid = session_id.trim();
        if sid.is_empty() {
            return Err("session_id cannot be empty".to_string());
        }
        if let Some(mid) = model_id.map(str::trim).filter(|s| !s.is_empty()) {
            match self.call_rpc(
                "session/set_model",
                json!({
                    "sessionId": sid,
                    "modelId": mid,
                }),
                RPC_DEFAULT_TIMEOUT,
            ) {
                Ok(_) => {}
                Err(err) if is_method_not_found_error(&err) => {}
                Err(err) => return Err(err),
            }
        }
        if let Some(mode) = mode_id.map(str::trim).filter(|s| !s.is_empty()) {
            match self.call_rpc(
                "session/set_mode",
                json!({
                    "sessionId": sid,
                    "modeId": mode,
                }),
                RPC_DEFAULT_TIMEOUT,
            ) {
                Ok(_) => {}
                Err(err) if is_method_not_found_error(&err) => {}
                Err(err) => return Err(err),
            }
        }
        Ok(())
    }

    fn list_sessions_best_effort(&self, workspace_root: &Path) -> Vec<AntigravitySessionSummary> {
        let cwd = workspace_root.to_string_lossy().to_string();
        if let Ok(res) = self.call_rpc(
            "session/list",
            json!({ "cwd": cwd }),
            Duration::from_secs(5),
        ) {
            let parsed = parse_session_list(&res, workspace_root);
            if !parsed.is_empty() {
                let mut known = self
                    .known_sessions
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let mut merged = parsed;
                for local in known.iter() {
                    if !merged.iter().any(|s| s.session_id == local.session_id) {
                        merged.push(local.clone());
                    }
                }
                *known = merged.clone();
                return merged;
            }
        }
        self.known_sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    fn upsert_known_session(&self, summary: AntigravitySessionSummary) {
        let mut known = self
            .known_sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = known
            .iter_mut()
            .find(|s| s.session_id == summary.session_id)
        {
            *existing = summary;
        } else {
            known.insert(0, summary);
        }
    }

    fn start_prompt(
        self: &Arc<Self>,
        session_id: String,
        prompt: String,
        file_refs: Vec<AntigravityFileRef>,
    ) -> Result<AntigravityPromptResult, String> {
        if self.is_closed() {
            return Err("Antigravity ACP is not connected".to_string());
        }
        let formatted_prompt = format_prompt_with_refs(&prompt, &file_refs)?;
        if formatted_prompt.trim().is_empty() {
            return Err("prompt cannot be empty".to_string());
        }

        let seq = self.next_turn_seq.fetch_add(1, Ordering::SeqCst);
        let turn_id = format!("turn-{seq}");

        {
            let mut active = self.active_turn.lock().unwrap_or_else(|e| e.into_inner());
            if active.is_some() {
                return Err("another Antigravity turn is already running".to_string());
            }
            *active = Some(ActiveTurn {
                session_id: session_id.clone(),
                turn_id: turn_id.clone(),
            });
        }

        // Update local session title from first prompt line if still generic.
        self.update_session_title_from_prompt(&session_id, &prompt);

        let session_arc = Arc::clone(self);
        let sid = session_id.clone();
        let tid = turn_id.clone();
        std::thread::Builder::new()
            .name(format!("agy-turn-{seq}"))
            .spawn(move || {
                let res = session_arc.call_rpc(
                    "session/prompt",
                    json!({
                        "sessionId": sid,
                        "prompt": [
                            {
                                "type": "text",
                                "text": formatted_prompt,
                            }
                        ]
                    }),
                    RPC_PROMPT_TIMEOUT,
                );

                // Clear active turn only if it still matches this turn.
                {
                    let mut active = session_arc
                        .active_turn
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    if active.as_ref().is_some_and(|t| t.turn_id == tid) {
                        *active = None;
                    }
                }

                match res {
                    Ok(value) => {
                        let stop_reason = value
                            .get("stopReason")
                            .or_else(|| value.get("stop_reason"))
                            .and_then(Value::as_str)
                            .unwrap_or("end_turn")
                            .to_string();
                        (session_arc.sink)(AntigravityEvent::TurnCompleted {
                            session_id: sid,
                            turn_id: tid,
                            stop_reason,
                        });
                    }
                    Err(message) => {
                        let auth_required = looks_like_auth_error(&message);
                        (session_arc.sink)(AntigravityEvent::TurnError {
                            session_id: sid,
                            turn_id: Some(tid),
                            message,
                            auth_required,
                        });
                    }
                }
            })
            .map_err(|e| {
                let mut active = self.active_turn.lock().unwrap_or_else(|e| e.into_inner());
                if active.as_ref().is_some_and(|t| t.turn_id == turn_id) {
                    *active = None;
                }
                format!("failed to start prompt worker: {e}")
            })?;

        Ok(AntigravityPromptResult {
            turn_id,
            session_id,
        })
    }

    fn update_session_title_from_prompt(&self, session_id: &str, prompt: &str) {
        let first_line = prompt.lines().next().unwrap_or("").trim();
        if first_line.is_empty() {
            return;
        }
        let truncated: String = first_line.chars().take(48).collect();
        let mut known = self
            .known_sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = known.iter_mut().find(|s| s.session_id == session_id) {
            if entry.title.starts_with("Session ") {
                entry.title = truncated.clone();
                (self.sink)(AntigravityEvent::SessionUpdated {
                    session_id: session_id.to_string(),
                    title: Some(truncated),
                });
            }
        }
    }

    fn cancel_prompt(&self, session_id: &str) -> Result<(), String> {
        // Cancel any pending permission requests for this session so the server can unwind.
        let to_cancel: Vec<PendingPermission> = {
            let mut perms = self
                .pending_permissions
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let keys: Vec<String> = perms
                .iter()
                .filter(|(_, p)| p.session_id == session_id)
                .map(|(k, _)| k.clone())
                .collect();
            keys.into_iter().filter_map(|k| perms.remove(&k)).collect()
        };
        for perm in to_cancel {
            let _ = self.send_raw_json(&json!({
                "jsonrpc": "2.0",
                "id": perm.rpc_id,
                "result": {
                    "outcome": { "outcome": "cancelled" }
                }
            }));
        }

        self.send_notification("session/cancel", json!({ "sessionId": session_id }))
    }

    fn respond_permission(
        &self,
        request_id: &str,
        decision: AntigravityPermissionDecision,
    ) -> Result<(), String> {
        let perm = {
            let mut perms = self
                .pending_permissions
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            perms.remove(request_id)
        }
        .ok_or_else(|| format!("unknown or already resolved permission request: {request_id}"))?;

        let outcome = select_permission_outcome(&perm.options, decision);
        self.send_raw_json(&json!({
            "jsonrpc": "2.0",
            "id": perm.rpc_id,
            "result": {
                "outcome": outcome,
            }
        }))
    }

    fn handle_inbound_line(&self, raw_line: &str) {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || !trimmed.starts_with('{') {
            return;
        }
        let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
            return;
        };

        let has_id = msg.get("id").is_some_and(|v| !v.is_null());
        let method = msg.get("method").and_then(Value::as_str);

        match (has_id, method) {
            // Client -> Server RPC response
            (true, None) => {
                if let Some(id) = msg.get("id").and_then(Value::as_u64) {
                    let waiter = {
                        let mut pending =
                            self.pending_rpc.lock().unwrap_or_else(|e| e.into_inner());
                        pending.remove(&id)
                    };
                    if let Some(tx) = waiter {
                        if let Some(err) = msg.get("error") {
                            let err_msg = format_rpc_error(err);
                            let _ = tx.send(Err(err_msg));
                        } else {
                            let result = msg.get("result").cloned().unwrap_or(Value::Null);
                            let _ = tx.send(Ok(result));
                        }
                    }
                }
            }
            // Server -> Client RPC request (e.g. session/request_permission)
            (true, Some(method_name)) => {
                let rpc_id = msg.get("id").cloned().unwrap_or(Value::Null);
                let params = msg.get("params").cloned().unwrap_or(Value::Null);
                if method_name == "session/request_permission" {
                    self.handle_permission_request(rpc_id, &params);
                } else {
                    let _ = self.send_raw_json(&json!({
                        "jsonrpc": "2.0",
                        "id": rpc_id,
                        "error": {
                            "code": -32601,
                            "message": format!("Method not supported by Pica client: {method_name}")
                        }
                    }));
                }
            }
            // Server -> Client Notification (e.g. session/update)
            (false, Some("session/update")) => {
                let params = msg.get("params").cloned().unwrap_or(Value::Null);
                self.handle_session_update(&params);
            }
            _ => {}
        }
    }

    fn handle_permission_request(&self, rpc_id: Value, params: &Value) {
        let active_snapshot = self
            .active_turn
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();

        let session_id = params
            .get("sessionId")
            .or_else(|| params.get("session_id"))
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .or_else(|| active_snapshot.as_ref().map(|t| t.session_id.clone()))
            .unwrap_or_default();

        let turn_id = active_snapshot
            .filter(|t| t.session_id == session_id || session_id.is_empty())
            .map(|t| t.turn_id);

        let tool_call = params
            .get("toolCall")
            .or_else(|| params.get("tool_call"))
            .unwrap_or(&Value::Null);

        let tool_call_id = tool_call
            .get("toolCallId")
            .or_else(|| tool_call.get("tool_call_id"))
            .and_then(Value::as_str)
            .unwrap_or("tool-permission")
            .to_string();

        let title = tool_call
            .get("title")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("Tool execution approval")
            .to_string();

        let kind = tool_call
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or("execute")
            .to_string();

        let detail = extract_tool_detail(tool_call);
        let locations = extract_locations(tool_call, &self.workspace_root);
        let options = parse_permission_options(params.get("options"));

        let seq = self.next_perm_seq.fetch_add(1, Ordering::SeqCst);
        let request_id = format!("perm-{seq}");

        {
            let mut perms = self
                .pending_permissions
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            perms.insert(
                request_id.clone(),
                PendingPermission {
                    rpc_id,
                    session_id: session_id.clone(),
                    options: options.clone(),
                },
            );
        }

        (self.sink)(AntigravityEvent::PermissionRequest {
            request_id,
            session_id,
            turn_id,
            tool_call_id,
            title,
            kind,
            detail,
            locations,
            options,
        });
    }

    fn handle_session_update(&self, params: &Value) {
        let active_snapshot = self
            .active_turn
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();

        let session_id = params
            .get("sessionId")
            .or_else(|| params.get("session_id"))
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .or_else(|| active_snapshot.as_ref().map(|t| t.session_id.clone()))
            .unwrap_or_default();

        let turn_id = active_snapshot
            .filter(|t| t.session_id == session_id || session_id.is_empty())
            .map(|t| t.turn_id)
            .unwrap_or_else(|| "turn-0".to_string());

        let update = params.get("update").unwrap_or(params);
        let update_kind = update
            .get("sessionUpdate")
            .or_else(|| update.get("session_update"))
            .or_else(|| update.get("type"))
            .and_then(Value::as_str)
            .unwrap_or("");

        match update_kind {
            "agent_message_chunk" | "agentMessageChunk" => {
                if let Some(delta) = extract_text_content(update) {
                    if !delta.is_empty() {
                        (self.sink)(AntigravityEvent::AssistantDelta {
                            session_id,
                            turn_id,
                            delta,
                        });
                    }
                }
            }
            "agent_thought_chunk"
            | "agentThoughtChunk"
            | "thought_chunk"
            | "thoughtChunk"
            | "reasoning_delta"
            | "reasoningDelta" => {
                if let Some(delta) = extract_text_content(update) {
                    if !delta.is_empty() {
                        (self.sink)(AntigravityEvent::ThinkingDelta {
                            session_id,
                            turn_id,
                            delta,
                        });
                    }
                }
            }
            "user_message_chunk" | "userMessageChunk" => {
                if let Some(text) = extract_text_content(update) {
                    if !text.is_empty() {
                        (self.sink)(AntigravityEvent::UserMessageReplay { session_id, text });
                    }
                }
            }
            "current_mode_update"
            | "currentModeUpdate"
            | "config_option_update"
            | "configOptionUpdate" => {
                let (models, current_model_from_obj) = parse_session_models(update);
                let (modes, current_mode_from_obj) = parse_session_modes(update);
                let current_mode_id = current_mode_from_obj.or_else(|| {
                    update
                        .get("currentModeId")
                        .or_else(|| update.get("current_mode_id"))
                        .or_else(|| update.get("modeId"))
                        .or_else(|| update.get("mode_id"))
                        .and_then(Value::as_str)
                        .filter(|s| !s.trim().is_empty())
                        .map(|s| s.trim().to_string())
                });
                let current_model_id = current_model_from_obj.or_else(|| {
                    update
                        .get("currentModelId")
                        .or_else(|| update.get("current_model_id"))
                        .or_else(|| update.get("modelId"))
                        .or_else(|| update.get("model_id"))
                        .and_then(Value::as_str)
                        .filter(|s| !s.trim().is_empty())
                        .map(|s| s.trim().to_string())
                });
                (self.sink)(AntigravityEvent::ConfigUpdated {
                    session_id,
                    current_model_id,
                    current_mode_id,
                    available_models: if models.is_empty() {
                        None
                    } else {
                        Some(models)
                    },
                    available_modes: if modes.is_empty() { None } else { Some(modes) },
                });
            }
            "tool_call" | "toolCall" | "tool_call_update" | "toolCallUpdate" => {
                let tool_call_id = update
                    .get("toolCallId")
                    .or_else(|| update.get("tool_call_id"))
                    .and_then(Value::as_str)
                    .unwrap_or("tool-0")
                    .to_string();

                let raw_kind = update.get("kind").and_then(Value::as_str);
                let kind = {
                    let mut map = self.tool_kinds.lock().unwrap_or_else(|e| e.into_inner());
                    if let Some(k) = raw_kind {
                        map.insert(tool_call_id.clone(), k.to_string());
                        k.to_string()
                    } else {
                        map.get(&tool_call_id)
                            .cloned()
                            .unwrap_or_else(|| "other".to_string())
                    }
                };

                let title = update
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or(&tool_call_id)
                    .to_string();
                let status = update
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or(
                        if update_kind.contains("update") || update_kind.contains("Update") {
                            "in_progress"
                        } else {
                            "pending"
                        },
                    )
                    .to_string();

                let input = extract_tool_detail(update);
                let output = extract_tool_output(update);
                let locations = extract_locations(update, &self.workspace_root);

                let is_file_mutation = matches!(
                    kind.as_str(),
                    "edit" | "write" | "delete" | "move" | "create"
                ) || has_diff_content(update);

                (self.sink)(AntigravityEvent::ToolCall {
                    session_id: session_id.clone(),
                    turn_id: turn_id.clone(),
                    tool_call_id,
                    title,
                    kind: kind.clone(),
                    status: status.clone(),
                    input,
                    output,
                    locations: locations.clone(),
                });

                if is_file_mutation && !locations.is_empty() && status != "failed" {
                    let file_status = match kind.as_str() {
                        "create" => "A",
                        "delete" => "D",
                        _ => "M",
                    };
                    for rel_path in locations {
                        (self.sink)(AntigravityEvent::FileChanged {
                            session_id: session_id.clone(),
                            turn_id: turn_id.clone(),
                            rel_path,
                            status: file_status.to_string(),
                        });
                    }
                }
            }
            "session_info_update" | "sessionInfoUpdate" => {
                let title = update
                    .get("title")
                    .and_then(Value::as_str)
                    .map(ToString::to_string);
                (self.sink)(AntigravityEvent::SessionUpdated { session_id, title });
            }
            _ => {}
        }
    }

    fn handle_stdout_eof(&self) {
        let was_closed = self.closed.swap(true, Ordering::SeqCst);
        let stderr_hint = self.stderr_summary();
        let err_msg = if stderr_hint.is_empty() {
            "Antigravity ACP process exited".to_string()
        } else {
            format!("Antigravity ACP process exited: {stderr_hint}")
        };

        // Fail any pending RPC waiters immediately.
        let waiters: Vec<_> = {
            let mut pending = self.pending_rpc.lock().unwrap_or_else(|e| e.into_inner());
            pending.drain().map(|(_, tx)| tx).collect()
        };
        for tx in waiters {
            let _ = tx.send(Err(err_msg.clone()));
        }

        // Clear any stale pending permissions.
        {
            let mut perms = self
                .pending_permissions
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            perms.clear();
        }

        if !was_closed {
            (self.sink)(AntigravityEvent::StatusChanged {
                status: "disconnected".to_string(),
                message: if stderr_hint.is_empty() {
                    None
                } else {
                    Some(stderr_hint)
                },
            });
        }
    }

    fn stderr_summary(&self) -> String {
        let ring = self.stderr_ring.lock().unwrap_or_else(|e| e.into_inner());
        ring.iter()
            .rev()
            .take(3)
            .cloned()
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join(" | ")
    }

    /// Idempotent, bounded shutdown that cancels active work, closes stdin,
    /// waits briefly, and force-kills + reaps any remaining child process.
    fn shutdown(&self) {
        let already_closed = self.closed.swap(true, Ordering::SeqCst);

        if !already_closed {
            let active_sid = self
                .active_turn
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_ref()
                .map(|t| t.session_id.clone());
            if let Some(sid) = active_sid {
                let _ = self.send_notification("session/cancel", json!({ "sessionId": sid }));
            }
        }

        // Drop writer sender to close child stdin (EOF).
        {
            let mut tx = self.writer_tx.lock().unwrap_or_else(|e| e.into_inner());
            tx.take();
        }

        // Unblock any pending RPC waiters & permissions.
        {
            let mut pending = self.pending_rpc.lock().unwrap_or_else(|e| e.into_inner());
            for (_, tx) in pending.drain() {
                let _ = tx.send(Err("Antigravity ACP disconnected".to_string()));
            }
        }
        {
            let mut perms = self
                .pending_permissions
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            perms.clear();
        }
        {
            let mut active = self.active_turn.lock().unwrap_or_else(|e| e.into_inner());
            *active = None;
        }

        // Bounded wait -> kill -> wait (zero zombie/orphan processes).
        let child_opt = {
            let mut guard = self.child.lock().unwrap_or_else(|e| e.into_inner());
            guard.take()
        };
        if let Some(mut child) = child_opt {
            let deadline = Instant::now() + SHUTDOWN_WAIT_TIMEOUT;
            loop {
                match child.try_wait() {
                    Ok(Some(_)) => break,
                    Ok(None) if Instant::now() < deadline => {
                        std::thread::sleep(Duration::from_millis(15));
                    }
                    _ => {
                        let _ = child.kill();
                        let _ = child.wait();
                        break;
                    }
                }
            }
        }

        if !already_closed {
            (self.sink)(AntigravityEvent::StatusChanged {
                status: "disconnected".to_string(),
                message: None,
            });
        }
    }
}

// ---- Validation, probing & parsing helpers ----

/// Validates an `@file` relative path strictly against traversal, absolute
/// paths, NUL bytes, and newlines.
pub(crate) fn validate_rel_path(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("attachment relative path cannot be empty".to_string());
    }
    if trimmed.contains('\0') || trimmed.contains('\n') || trimmed.contains('\r') {
        return Err("attachment path contains forbidden control characters".to_string());
    }
    let normalized = trimmed.replace('\\', "/");
    if normalized.starts_with('/') {
        return Err(format!("attachment path must be relative: {raw}"));
    }

    let mut clean_parts: Vec<String> = Vec::new();
    for comp in Path::new(&normalized).components() {
        match comp {
            Component::Normal(part) => {
                let s = part.to_string_lossy();
                if s.is_empty() {
                    continue;
                }
                clean_parts.push(s.to_string());
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("attachment path escapes workspace root: {raw}"));
            }
        }
    }
    if clean_parts.is_empty() {
        return Err(format!("attachment path is invalid: {raw}"));
    }
    Ok(clean_parts.join("/"))
}

pub(crate) fn format_prompt_with_refs(
    prompt: &str,
    file_refs: &[AntigravityFileRef],
) -> Result<String, String> {
    if file_refs.is_empty() {
        return Ok(prompt.to_string());
    }
    let mut header_lines = Vec::with_capacity(file_refs.len());
    for file_ref in file_refs {
        let clean_rel = validate_rel_path(&file_ref.rel_path)?;
        let line_suffix = match (file_ref.start_line, file_ref.end_line) {
            (Some(start), Some(end)) if start > 0 && end >= start => {
                if start == end {
                    format!(" (L{start})")
                } else {
                    format!(" (L{start}-L{end})")
                }
            }
            (Some(start), _) if start > 0 => format!(" (L{start})"),
            _ => String::new(),
        };
        header_lines.push(format!("@{clean_rel}{line_suffix}"));
    }
    let context_block = header_lines.join("\n");
    if prompt.trim().is_empty() {
        Ok(context_block)
    } else {
        Ok(format!("{context_block}\n\n{prompt}"))
    }
}

fn user_home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

fn collect_search_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let mut seen = HashSet::new();

    let mut push_unique = |dir: PathBuf| {
        if !dir.as_os_str().is_empty() && seen.insert(dir.clone()) {
            dirs.push(dir);
        }
    };

    if let Some(path_os) = std::env::var_os("PATH") {
        for p in std::env::split_paths(&path_os) {
            push_unique(p);
        }
    }

    if let Some(home) = user_home_dir() {
        push_unique(home.join(".local/bin"));
        push_unique(PathBuf::from("/opt/homebrew/bin"));
        push_unique(PathBuf::from("/usr/local/bin"));

        // Inspect nvm node installations (newest first)
        let nvm_versions = home.join(".nvm/versions/node");
        if let Ok(entries) = std::fs::read_dir(&nvm_versions) {
            let mut node_bins: Vec<PathBuf> = entries
                .filter_map(Result::ok)
                .map(|e| e.path().join("bin"))
                .filter(|p| p.is_dir())
                .collect();
            node_bins.sort();
            node_bins.reverse();
            for bin in node_bins {
                push_unique(bin);
            }
        }

        push_unique(home.join(".npm-global/bin"));
        push_unique(home.join(".cargo/bin"));
        push_unique(home.join("Library/pnpm"));
        push_unique(home.join(".fnm/aliases/default/bin"));
        push_unique(home.join(".asdf/shims"));
        push_unique(home.join(".mise/shims"));
        push_unique(home.join(".local/share/mise/shims"));
        push_unique(home.join(".nodenv/shims"));
    } else {
        push_unique(PathBuf::from("/opt/homebrew/bin"));
        push_unique(PathBuf::from("/usr/local/bin"));
    }

    dirs
}

/// Builds an enriched `PATH` `OsString` prepending `binary_dir` and standard
/// user/system binary directories so Finder-launched `.app` bundles can resolve
/// `#!/usr/bin/env node` and CLI helper tools reliably.
pub(crate) fn build_enriched_path(binary_dir: Option<&Path>, extra_dirs: &[PathBuf]) -> OsString {
    let mut dirs = Vec::new();
    let mut seen = HashSet::new();
    let mut push_unique = |dir: PathBuf| {
        if !dir.as_os_str().is_empty() && seen.insert(dir.clone()) {
            dirs.push(dir);
        }
    };

    if let Some(dir) = binary_dir {
        push_unique(dir.to_path_buf());
    }
    for d in extra_dirs {
        push_unique(d.clone());
    }
    for d in collect_search_dirs() {
        push_unique(d);
    }

    std::env::join_paths(dirs).unwrap_or_else(|_| std::env::var_os("PATH").unwrap_or_default())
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

pub(crate) fn find_agy_binary_in_dirs(dirs: &[PathBuf]) -> Option<PathBuf> {
    #[cfg(windows)]
    let candidates = ["agy.exe", "agy.cmd", "agy.bat", "agy"];
    #[cfg(not(windows))]
    let candidates = ["agy"];

    for dir in dirs {
        for name in candidates {
            let candidate = dir.join(name);
            if is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

fn has_local_agy_login_state() -> bool {
    let Some(home) = user_home_dir() else {
        return false;
    };
    let cli_dir = home.join(".gemini/antigravity-cli");
    if !cli_dir.is_dir() {
        return false;
    }
    // Never read or return token values — only inspect non-sensitive file presence.
    let markers = [
        "google_accounts.json",
        "oauth_creds.json",
        "settings.json",
        "installation_id",
        "user_id",
    ];
    if markers.iter().any(|m| cli_dir.join(m).is_file()) {
        return true;
    }
    std::fs::read_dir(&cli_dir)
        .ok()
        .map(|mut rd| rd.next().is_some())
        .unwrap_or(false)
}

fn probe_binary_version(binary: &Path, enriched_path: &OsString) -> Option<String> {
    let mut child = Command::new(binary)
        .arg("--version")
        .env("PATH", enriched_path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    let deadline = Instant::now() + PROBE_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(20));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }

    let output = child.wait_with_output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let first = text.lines().next()?.trim();
    if first.is_empty() {
        None
    } else {
        Some(first.to_string())
    }
}

pub(crate) fn probe_antigravity_cli() -> AntigravityProbeResult {
    let search_dirs = collect_search_dirs();
    let binary = find_agy_binary_in_dirs(&search_dirs);
    match binary {
        Some(bin_path) => {
            let enriched_path = build_enriched_path(bin_path.parent(), &[]);
            let version = probe_binary_version(&bin_path, &enriched_path);
            let authenticated = has_local_agy_login_state();
            AntigravityProbeResult {
                available: true,
                binary_path: Some(bin_path.to_string_lossy().to_string()),
                version,
                authenticated,
                install_hint: DEFAULT_INSTALL_HINT.to_string(),
            }
        }
        None => AntigravityProbeResult {
            available: false,
            binary_path: None,
            version: None,
            authenticated: false,
            install_hint: DEFAULT_INSTALL_HINT.to_string(),
        },
    }
}

fn parse_session_models(res: &Value) -> (Vec<AntigravityModelInfo>, Option<String>) {
    let Some(models_obj) = res.get("models") else {
        return (Vec::new(), None);
    };
    let current_model_id = models_obj
        .get("currentModelId")
        .or_else(|| models_obj.get("current_model_id"))
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.trim().to_string());

    let raw_list = models_obj
        .get("availableModels")
        .or_else(|| models_obj.get("available_models"))
        .and_then(Value::as_array);

    let mut out = Vec::new();
    if let Some(items) = raw_list {
        for item in items {
            let Some(id) = item
                .get("modelId")
                .or_else(|| item.get("model_id"))
                .or_else(|| item.get("id"))
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
            else {
                continue;
            };
            let name = item
                .get("name")
                .or_else(|| item.get("displayName"))
                .or_else(|| item.get("display_name"))
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(id)
                .to_string();
            let description = item
                .get("description")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(ToString::to_string);
            out.push(AntigravityModelInfo {
                id: id.to_string(),
                name,
                description,
            });
        }
    }
    (out, current_model_id)
}

fn parse_session_modes(res: &Value) -> (Vec<AntigravityModeInfo>, Option<String>) {
    let Some(modes_obj) = res.get("modes") else {
        return (Vec::new(), None);
    };
    let current_mode_id = modes_obj
        .get("currentModeId")
        .or_else(|| modes_obj.get("current_mode_id"))
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.trim().to_string());

    let raw_list = modes_obj
        .get("availableModes")
        .or_else(|| modes_obj.get("available_modes"))
        .and_then(Value::as_array);

    let mut out = Vec::new();
    if let Some(items) = raw_list {
        for item in items {
            let Some(id) = item
                .get("id")
                .or_else(|| item.get("modeId"))
                .or_else(|| item.get("mode_id"))
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
            else {
                continue;
            };
            let name = item
                .get("name")
                .or_else(|| item.get("displayName"))
                .or_else(|| item.get("display_name"))
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(id)
                .to_string();
            let description = item
                .get("description")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(ToString::to_string);
            out.push(AntigravityModeInfo {
                id: id.to_string(),
                name,
                description,
            });
        }
    }
    (out, current_mode_id)
}

fn parse_history_messages(res: &Value) -> Vec<AntigravityHistoryMessage> {
    let arr = res
        .get("messages")
        .or_else(|| res.get("history"))
        .and_then(Value::as_array);
    let Some(items) = arr else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items {
        let raw_role = item
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or("assistant");
        let role = if raw_role.eq_ignore_ascii_case("user") {
            "user".to_string()
        } else {
            "assistant".to_string()
        };
        let text = item
            .get("text")
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .or_else(|| extract_text_content(item))
            .unwrap_or_default();
        let thinking = item
            .get("thinking")
            .or_else(|| item.get("reasoning"))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(ToString::to_string);
        if text.is_empty() && thinking.is_none() {
            continue;
        }
        out.push(AntigravityHistoryMessage {
            role,
            text,
            thinking,
        });
    }
    out
}

fn default_session_title(session_id: &str) -> String {
    let short: String = session_id.chars().take(8).collect();
    format!("Session {short}")
}

fn parse_session_list(value: &Value, workspace_root: &Path) -> Vec<AntigravitySessionSummary> {
    let arr = value
        .get("sessions")
        .and_then(Value::as_array)
        .or_else(|| value.as_array());
    let Some(items) = arr else {
        return Vec::new();
    };
    let default_cwd = workspace_root.to_string_lossy().to_string();
    let mut out = Vec::new();
    for item in items {
        let Some(sid) = item
            .get("sessionId")
            .or_else(|| item.get("session_id"))
            .or_else(|| item.get("id"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let title = item
            .get("title")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|| default_session_title(sid));
        let cwd = item
            .get("cwd")
            .and_then(Value::as_str)
            .unwrap_or(&default_cwd)
            .to_string();
        let updated_at = item
            .get("updatedAt")
            .or_else(|| item.get("updated_at"))
            .and_then(Value::as_str)
            .map(ToString::to_string);
        out.push(AntigravitySessionSummary {
            session_id: sid.to_string(),
            title,
            cwd,
            updated_at,
            available_models: Vec::new(),
            current_model_id: None,
            available_modes: Vec::new(),
            current_mode_id: None,
        });
    }
    out
}

fn extract_text_content(update: &Value) -> Option<String> {
    if let Some(content) = update.get("content") {
        if let Some(text) = content.get("text").and_then(Value::as_str) {
            return Some(text.to_string());
        }
        if let Some(text) = content.as_str() {
            return Some(text.to_string());
        }
    }
    update
        .get("delta")
        .or_else(|| update.get("text"))
        .and_then(Value::as_str)
        .map(ToString::to_string)
}

fn extract_tool_detail(val: &Value) -> Option<String> {
    let raw = val
        .get("rawInput")
        .or_else(|| val.get("raw_input"))
        .or_else(|| val.get("input"))?;
    if let Some(s) = raw.as_str() {
        let trimmed = s.trim();
        return if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }
    if let Some(cmd) = raw.get("command").and_then(Value::as_str) {
        return Some(cmd.to_string());
    }
    if let Some(path) = raw.get("path").and_then(Value::as_str) {
        return Some(path.to_string());
    }
    if raw.is_null() {
        None
    } else {
        serde_json::to_string(raw).ok()
    }
}

fn extract_tool_output(val: &Value) -> Option<String> {
    if let Some(raw) = val
        .get("rawOutput")
        .or_else(|| val.get("raw_output"))
        .or_else(|| val.get("output"))
    {
        if let Some(s) = raw.as_str() {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.chars().take(2000).collect());
            }
        } else if !raw.is_null() {
            if let Ok(encoded) = serde_json::to_string(raw) {
                return Some(encoded.chars().take(2000).collect());
            }
        }
    }
    if let Some(items) = val.get("content").and_then(Value::as_array) {
        let mut parts = Vec::new();
        for item in items {
            if let Some(text) = item
                .get("content")
                .and_then(|c| c.get("text"))
                .and_then(Value::as_str)
            {
                parts.push(text.to_string());
            } else if let Some(text) = item.get("text").and_then(Value::as_str) {
                parts.push(text.to_string());
            }
        }
        if !parts.is_empty() {
            return Some(parts.join("\n").chars().take(2000).collect());
        }
    }
    None
}

fn has_diff_content(val: &Value) -> bool {
    val.get("content")
        .and_then(Value::as_array)
        .is_some_and(|arr| {
            arr.iter()
                .any(|item| item.get("type").and_then(Value::as_str) == Some("diff"))
        })
}

fn normalize_location_path(raw: &str, workspace_root: &Path) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let path = Path::new(trimmed);
    if path.is_absolute() {
        let rel = path.strip_prefix(workspace_root).ok()?;
        let s = rel.to_string_lossy().replace('\\', "/");
        if s.is_empty() {
            None
        } else {
            validate_rel_path(&s).ok()
        }
    } else {
        validate_rel_path(trimmed).ok()
    }
}

fn extract_locations(val: &Value, workspace_root: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut push_path = |raw: &str| {
        if let Some(clean) = normalize_location_path(raw, workspace_root) {
            if seen.insert(clean.clone()) {
                out.push(clean);
            }
        }
    };

    if let Some(locs) = val.get("locations").and_then(Value::as_array) {
        for loc in locs {
            if let Some(p) = loc.get("path").and_then(Value::as_str) {
                push_path(p);
            } else if let Some(p) = loc.as_str() {
                push_path(p);
            }
        }
    }
    if let Some(items) = val.get("content").and_then(Value::as_array) {
        for item in items {
            if item.get("type").and_then(Value::as_str) == Some("diff") {
                if let Some(p) = item.get("path").and_then(Value::as_str) {
                    push_path(p);
                }
            }
        }
    }
    out
}

fn parse_permission_options(val: Option<&Value>) -> Vec<AntigravityPermissionOption> {
    let Some(items) = val.and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let option_id = item
                .get("optionId")
                .or_else(|| item.get("option_id"))
                .and_then(Value::as_str)?
                .to_string();
            let name = item
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(&option_id)
                .to_string();
            let kind = item
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("allow_once")
                .to_string();
            Some(AntigravityPermissionOption {
                option_id,
                name,
                kind,
            })
        })
        .collect()
}

fn select_permission_outcome(
    options: &[AntigravityPermissionOption],
    decision: AntigravityPermissionDecision,
) -> Value {
    let find_kind = |k: &str| {
        options
            .iter()
            .find(|o| o.kind == k)
            .map(|o| o.option_id.clone())
    };
    let chosen_id = match decision {
        AntigravityPermissionDecision::AllowOnce => {
            find_kind("allow_once").or_else(|| find_kind("allow_always"))
        }
        AntigravityPermissionDecision::AllowSession => {
            find_kind("allow_always").or_else(|| find_kind("allow_once"))
        }
        AntigravityPermissionDecision::Reject => {
            find_kind("reject_once").or_else(|| find_kind("reject_always"))
        }
    };
    match chosen_id {
        Some(option_id) => json!({
            "outcome": "selected",
            "optionId": option_id,
        }),
        None => json!({
            "outcome": "cancelled",
        }),
    }
}

fn format_rpc_error(err: &Value) -> String {
    let code = err.get("code").and_then(Value::as_i64);
    let msg = err
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("ACP request failed");
    let base = if let Some(detail) = err.get("data").and_then(|d| {
        d.as_str()
            .or_else(|| d.get("details").and_then(Value::as_str))
    }) {
        format!("{msg}: {detail}")
    } else {
        msg.to_string()
    };
    if code == Some(-32601) && !base.contains("-32601") {
        format!("{base} (-32601)")
    } else {
        base
    }
}

fn is_method_not_found_error(err: &str) -> bool {
    let lower = err.to_lowercase();
    lower.contains("-32601")
        || lower.contains("method not found")
        || lower.contains("not implemented")
        || lower.contains("unimplemented")
        || lower.contains("unsupported method")
}

fn looks_like_auth_error(message: &str) -> bool {
    let lower = message.to_lowercase();
    lower.contains("auth")
        || lower.contains("login")
        || lower.contains("unauthenticated")
        || lower.contains("unauthorized")
        || lower.contains("credential")
}

fn tauri_event_sink(app: AppHandle) -> EventSink {
    Arc::new(move |ev: AntigravityEvent| {
        let _ = app.emit(ANTIGRAVITY_EVENT_NAME, &ev);
    })
}

// ---- 8 Tauri IPC Commands ----

#[tauri::command]
pub async fn antigravity_probe() -> Result<AntigravityProbeResult, String> {
    tauri::async_runtime::spawn_blocking(probe_antigravity_cli)
        .await
        .map_err(|e| format!("probe task failed: {e}"))
}

#[tauri::command]
pub async fn antigravity_connect(
    app: AppHandle,
    grants: State<'_, Grants>,
    manager: State<'_, AntigravityManager>,
    workspace_root: String,
) -> Result<AntigravityConnectResult, String> {
    let granted_root = check_grant(&grants, &workspace_root)?;
    let mgr = manager.inner().clone();
    let sink = tauri_event_sink(app);

    tauri::async_runtime::spawn_blocking(move || {
        let search_dirs = collect_search_dirs();
        let binary = find_agy_binary_in_dirs(&search_dirs).ok_or_else(|| {
            format!("Antigravity CLI (`agy`) not found. Install it first: {DEFAULT_INSTALL_HINT}")
        })?;
        let enriched_path = build_enriched_path(binary.parent(), &[]);
        // Strictly pass `--stdio --sandbox` — NEVER `--dangerously-skip-permissions`.
        mgr.connect_with_program(
            granted_root,
            &binary,
            &["acp", "--stdio", "--sandbox"],
            Some(enriched_path),
            sink,
        )
    })
    .await
    .map_err(|e| format!("connect task failed: {e}"))?
}

#[tauri::command]
pub async fn antigravity_disconnect(manager: State<'_, AntigravityManager>) -> Result<(), String> {
    let mgr = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        mgr.shutdown_all();
    })
    .await
    .map_err(|e| format!("disconnect task failed: {e}"))
}

#[tauri::command]
pub async fn antigravity_session_new(
    grants: State<'_, Grants>,
    manager: State<'_, AntigravityManager>,
    workspace_root: String,
) -> Result<AntigravitySessionSummary, String> {
    let granted_root = check_grant(&grants, &workspace_root)?;
    let session = manager.current_session()?;
    session.ensure_workspace(&granted_root)?;
    tauri::async_runtime::spawn_blocking(move || session.create_session(&granted_root))
        .await
        .map_err(|e| format!("session/new task failed: {e}"))?
}

#[tauri::command]
pub async fn antigravity_session_list(
    grants: State<'_, Grants>,
    manager: State<'_, AntigravityManager>,
    workspace_root: String,
) -> Result<Vec<AntigravitySessionSummary>, String> {
    let granted_root = check_grant(&grants, &workspace_root)?;
    let session = manager.current_session()?;
    session.ensure_workspace(&granted_root)?;
    tauri::async_runtime::spawn_blocking(move || session.list_sessions_best_effort(&granted_root))
        .await
        .map_err(|e| format!("session/list task failed: {e}"))
}

#[tauri::command]
pub async fn antigravity_session_load(
    grants: State<'_, Grants>,
    manager: State<'_, AntigravityManager>,
    workspace_root: String,
    session_id: String,
) -> Result<AntigravitySessionLoadResult, String> {
    let granted_root = check_grant(&grants, &workspace_root)?;
    let session = manager.current_session()?;
    session.ensure_workspace(&granted_root)?;
    tauri::async_runtime::spawn_blocking(move || session.load_session(&granted_root, &session_id))
        .await
        .map_err(|e| format!("session/load task failed: {e}"))?
}

#[tauri::command]
pub async fn antigravity_set_config(
    grants: State<'_, Grants>,
    manager: State<'_, AntigravityManager>,
    workspace_root: String,
    session_id: String,
    model_id: Option<String>,
    mode_id: Option<String>,
) -> Result<(), String> {
    let granted_root = check_grant(&grants, &workspace_root)?;
    let session = manager.current_session()?;
    session.ensure_workspace(&granted_root)?;
    tauri::async_runtime::spawn_blocking(move || {
        session.set_config(
            &granted_root,
            &session_id,
            model_id.as_deref(),
            mode_id.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("session config task failed: {e}"))?
}

#[tauri::command]
pub async fn antigravity_prompt_start(
    grants: State<'_, Grants>,
    manager: State<'_, AntigravityManager>,
    workspace_root: String,
    session_id: String,
    prompt: String,
    file_refs: Option<Vec<AntigravityFileRef>>,
) -> Result<AntigravityPromptResult, String> {
    let granted_root = check_grant(&grants, &workspace_root)?;
    let session = manager.current_session()?;
    session.ensure_workspace(&granted_root)?;
    let refs = file_refs.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || session.start_prompt(session_id, prompt, refs))
        .await
        .map_err(|e| format!("prompt task failed: {e}"))?
}

#[tauri::command]
pub async fn antigravity_prompt_cancel(
    manager: State<'_, AntigravityManager>,
    session_id: String,
) -> Result<(), String> {
    let session = manager.current_session()?;
    tauri::async_runtime::spawn_blocking(move || session.cancel_prompt(&session_id))
        .await
        .map_err(|e| format!("cancel task failed: {e}"))?
}

#[tauri::command]
pub async fn antigravity_respond_permission(
    manager: State<'_, AntigravityManager>,
    request_id: String,
    decision: AntigravityPermissionDecision,
) -> Result<(), String> {
    let session = manager.current_session()?;
    tauri::async_runtime::spawn_blocking(move || session.respond_permission(&request_id, decision))
        .await
        .map_err(|e| format!("permission response task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_file_ref_relative_paths_and_rejects_traversal() {
        assert_eq!(
            validate_rel_path("docs/adr/0025.md").unwrap(),
            "docs/adr/0025.md"
        );
        assert_eq!(validate_rel_path("./notes/a.md").unwrap(), "notes/a.md");
        assert!(validate_rel_path("").is_err());
        assert!(validate_rel_path("/etc/passwd").is_err());
        assert!(validate_rel_path("../secret.txt").is_err());
        assert!(validate_rel_path("docs/../../secret.txt").is_err());
        assert!(validate_rel_path("docs/a\0b.md").is_err());
        assert!(validate_rel_path("docs/a\nb.md").is_err());

        let formatted = format_prompt_with_refs(
            "Summarize this section",
            &[AntigravityFileRef {
                rel_path: "docs/plan.md".to_string(),
                start_line: Some(12),
                end_line: Some(28),
            }],
        )
        .unwrap();
        assert_eq!(
            formatted,
            "@docs/plan.md (L12-L28)\n\nSummarize this section"
        );
    }

    #[test]
    fn enriched_path_prepends_binary_dir_and_deduplicates() {
        let dir_a = PathBuf::from("/tmp/pica-test-agy-bin");
        let dir_b = PathBuf::from("/tmp/pica-test-extra-bin");
        let joined = build_enriched_path(Some(&dir_a), &[dir_a.clone(), dir_b.clone()]);
        let parts: Vec<PathBuf> = std::env::split_paths(&joined).collect();
        assert_eq!(parts.first(), Some(&dir_a));
        assert!(parts.contains(&dir_b));
        assert_eq!(parts.iter().filter(|p| *p == &dir_a).count(), 1);
    }

    #[test]
    fn permission_outcome_selects_expected_acp_option_or_cancelled() {
        let options = vec![
            AntigravityPermissionOption {
                option_id: "opt-once".to_string(),
                name: "Allow once".to_string(),
                kind: "allow_once".to_string(),
            },
            AntigravityPermissionOption {
                option_id: "opt-always".to_string(),
                name: "Allow always".to_string(),
                kind: "allow_always".to_string(),
            },
            AntigravityPermissionOption {
                option_id: "opt-reject".to_string(),
                name: "Reject".to_string(),
                kind: "reject_once".to_string(),
            },
        ];

        assert_eq!(
            select_permission_outcome(&options, AntigravityPermissionDecision::AllowOnce),
            json!({ "outcome": "selected", "optionId": "opt-once" })
        );
        assert_eq!(
            select_permission_outcome(&options, AntigravityPermissionDecision::AllowSession),
            json!({ "outcome": "selected", "optionId": "opt-always" })
        );
        assert_eq!(
            select_permission_outcome(&options, AntigravityPermissionDecision::Reject),
            json!({ "outcome": "selected", "optionId": "opt-reject" })
        );
        assert_eq!(
            select_permission_outcome(&[], AntigravityPermissionDecision::Reject),
            json!({ "outcome": "cancelled" })
        );
    }

    #[cfg(unix)]
    #[test]
    fn mock_acp_stdio_protocol_full_roundtrip_and_zero_orphan_reap() {
        use std::os::unix::fs::PermissionsExt;

        let temp_dir =
            std::env::temp_dir().join(format!("pica-agy-acp-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&temp_dir);
        std::fs::create_dir_all(&temp_dir).unwrap();

        // Create a real executable mock ACP server script (uses python3 if available, else /bin/sh).
        let pid_file = temp_dir.join("child.pid");
        let script_path = temp_dir.join("mock-agy");
        let script = r#"#!/usr/bin/env python3
import json, os, sys

pid_file = os.environ.get("MOCK_ACP_PID_FILE")
if pid_file:
    with open(pid_file, "w") as f:
        f.write(str(os.getpid()))

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

pending_prompt_id = None
pending_session_id = None

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    method = msg.get("method")
    req_id = msg.get("id")
    params = msg.get("params") or {}

    if method == "initialize":
        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": 1,
                "agentInfo": {"name": "Mock Antigravity ACP", "version": "1.6.1-mock"},
            },
        })
    elif method == "session/new":
        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "sessionId": "sess-mock-1",
                "title": "Mock Session",
                "models": {
                    "currentModelId": "gemini-3-pro",
                    "availableModels": [
                        {"modelId": "gemini-3-pro", "name": "Gemini 3 Pro", "description": "Default"},
                        {"modelId": "gemini-3-flash", "name": "Gemini 3 Flash"}
                    ]
                }
            },
        })
    elif method == "session/list":
        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "sessions": [
                    {"sessionId": "sess-mock-1", "title": "Mock Session", "cwd": params.get("cwd", "")}
                ]
            },
        })
    elif method == "session/prompt":
        pending_prompt_id = req_id
        pending_session_id = params.get("sessionId")
        send({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": pending_session_id,
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tc-1",
                    "title": "Edit docs/readme.md",
                    "kind": "edit",
                    "status": "in_progress",
                    "locations": [{"path": "docs/readme.md"}],
                },
            },
        })
        send({
            "jsonrpc": "2.0",
            "id": 9001,
            "method": "session/request_permission",
            "params": {
                "sessionId": pending_session_id,
                "toolCall": {
                    "toolCallId": "tc-1",
                    "title": "Write docs/readme.md",
                    "kind": "edit",
                    "locations": [{"path": "docs/readme.md"}],
                },
                "options": [
                    {"optionId": "allow_once", "name": "Allow once", "kind": "allow_once"},
                    {"optionId": "allow_always", "name": "Allow session", "kind": "allow_always"},
                    {"optionId": "reject_once", "name": "Reject", "kind": "reject_once"},
                ],
            },
        })
    elif req_id == 9001 and "result" in msg:
        outcome = msg["result"]["outcome"]
        chosen = outcome.get("optionId", "cancelled")
        send({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": pending_session_id,
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": {"type": "text", "text": f"Approved via {chosen}"},
                },
            },
        })
        send({
            "jsonrpc": "2.0",
            "id": pending_prompt_id,
            "result": {"stopReason": "end_turn"},
        })
    elif method == "session/cancel":
        if pending_prompt_id is not None:
            send({
                "jsonrpc": "2.0",
                "id": pending_prompt_id,
                "result": {"stopReason": "cancelled"},
            })
            pending_prompt_id = None
"#;
        std::fs::write(&script_path, script).unwrap();
        let mut perms = std::fs::metadata(&script_path).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&script_path, perms).unwrap();

        // Point MOCK_ACP_PID_FILE via env for this test process check.
        // We test both full protocol roundtrip and zero-orphan child reaping on shutdown.
        let (ev_tx, ev_rx) = mpsc::channel::<AntigravityEvent>();
        let sink: EventSink = Arc::new(move |ev| {
            let _ = ev_tx.send(ev);
        });

        let manager = AntigravityManager::new();
        let enriched = build_enriched_path(script_path.parent(), &[]);
        let connected = manager
            .connect_with_program(temp_dir.clone(), &script_path, &[], Some(enriched), sink)
            .expect("mock ACP connect should succeed");

        assert!(connected.connected);
        assert!(connected.sandbox_enabled);
        assert_eq!(connected.agent_name, "Mock Antigravity ACP");
        assert_eq!(connected.session_id, "sess-mock-1");
        assert_eq!(connected.current_model_id.as_deref(), Some("gemini-3-pro"));
        assert_eq!(connected.available_models.len(), 2);
        assert_eq!(connected.available_models[0].name, "Gemini 3 Pro");

        // Trigger a prompt with a validated @file attachment.
        let session = manager.current_session().unwrap();
        let prompt_res = session
            .start_prompt(
                "sess-mock-1".to_string(),
                "Polish docs".to_string(),
                vec![AntigravityFileRef {
                    rel_path: "docs/readme.md".to_string(),
                    start_line: Some(1),
                    end_line: Some(10),
                }],
            )
            .expect("prompt start should succeed");
        assert_eq!(prompt_res.session_id, "sess-mock-1");

        // Collect events until PermissionRequest arrives.
        let mut saw_tool = false;
        let mut saw_file_changed = false;
        let mut perm_request_id: Option<String> = None;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline && perm_request_id.is_none() {
            if let Ok(ev) = ev_rx.recv_timeout(Duration::from_millis(200)) {
                match ev {
                    AntigravityEvent::ToolCall { tool_call_id, .. } if tool_call_id == "tc-1" => {
                        saw_tool = true;
                    }
                    AntigravityEvent::FileChanged { rel_path, .. }
                        if rel_path == "docs/readme.md" =>
                    {
                        saw_file_changed = true;
                    }
                    AntigravityEvent::PermissionRequest { request_id, .. } => {
                        perm_request_id = Some(request_id);
                    }
                    _ => {}
                }
            }
        }
        assert!(saw_tool, "expected tool_call event");
        assert!(saw_file_changed, "expected file_changed event");
        let req_id = perm_request_id.expect("expected permission request");

        // Approve once and verify streamed delta + turn completion.
        session
            .respond_permission(&req_id, AntigravityPermissionDecision::AllowOnce)
            .expect("respond permission should succeed");

        let mut streamed = String::new();
        let mut completed = false;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline && !completed {
            if let Ok(ev) = ev_rx.recv_timeout(Duration::from_millis(200)) {
                match ev {
                    AntigravityEvent::AssistantDelta { delta, .. } => streamed.push_str(&delta),
                    AntigravityEvent::TurnCompleted { stop_reason, .. } => {
                        assert_eq!(stop_reason, "end_turn");
                        completed = true;
                    }
                    _ => {}
                }
            }
        }
        assert_eq!(streamed, "Approved via allow_once");
        assert!(completed);

        // Shut down and verify child is cleanly reaped (no live process left).
        let child_pid = {
            let guard = session.child.lock().unwrap();
            guard.as_ref().map(Child::id)
        };
        manager.shutdown_all();
        assert!(session.is_closed());
        assert!(manager.current_session().is_err());

        if let Some(pid) = child_pid {
            // Confirm `kill -0 <pid>` fails (process exited & reaped).
            let status = Command::new("kill")
                .args(["-0", &pid.to_string()])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            assert!(
                status.is_ok_and(|s| !s.success()),
                "child pid {pid} should be terminated and reaped"
            );
        }

        let _ = std::fs::remove_file(&pid_file);
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn probe_finds_executable_in_custom_dir() {
        let temp_dir =
            std::env::temp_dir().join(format!("pica-agy-probe-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&temp_dir);
        std::fs::create_dir_all(&temp_dir).unwrap();

        #[cfg(windows)]
        let bin_name = "agy.cmd";
        #[cfg(not(windows))]
        let bin_name = "agy";

        let bin_path = temp_dir.join(bin_name);
        std::fs::write(&bin_path, "#!/bin/sh\necho 1.6.1\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = std::fs::metadata(&bin_path).unwrap().permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&bin_path, perms).unwrap();
        }

        let found = find_agy_binary_in_dirs(std::slice::from_ref(&temp_dir));
        assert_eq!(found, Some(bin_path));
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[cfg(unix)]
    #[test]
    fn reconnecting_displaces_and_reaps_previous_child_without_orphans() {
        use std::os::unix::fs::PermissionsExt;

        let temp_dir =
            std::env::temp_dir().join(format!("pica-agy-reap-replace-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&temp_dir);
        std::fs::create_dir_all(&temp_dir).unwrap();

        let script_path = temp_dir.join("mock-agy-replace");
        let script = r#"#!/usr/bin/env python3
import json, sys

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    method = msg.get("method")
    req_id = msg.get("id")
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"protocolVersion": 1, "agentInfo": {"name": "Mock"}}})
    elif method == "session/new":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"sessionId": "s-1"}})
    elif method == "session/list":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"sessions": []}})
"#;
        std::fs::write(&script_path, script).unwrap();
        let mut perms = std::fs::metadata(&script_path).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&script_path, perms).unwrap();

        let manager = AntigravityManager::new();
        let sink: EventSink = Arc::new(|_| {});
        let enriched = build_enriched_path(script_path.parent(), &[]);

        manager
            .connect_with_program(
                temp_dir.clone(),
                &script_path,
                &[],
                Some(enriched.clone()),
                sink.clone(),
            )
            .expect("first connect should succeed");
        let first_session = manager.current_session().unwrap();
        let first_pid = first_session.child.lock().unwrap().as_ref().map(Child::id);

        // Second connect replaces the first session and must reap its child process.
        manager
            .connect_with_program(temp_dir.clone(), &script_path, &[], Some(enriched), sink)
            .expect("second connect should succeed");
        assert!(first_session.is_closed());
        if let Some(pid) = first_pid {
            let status = Command::new("kill")
                .args(["-0", &pid.to_string()])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            assert!(
                status.is_ok_and(|s| !s.success()),
                "displaced child pid {pid} should be reaped"
            );
        }

        let second_session = manager.current_session().unwrap();
        let second_pid = second_session.child.lock().unwrap().as_ref().map(Child::id);
        manager.shutdown_all();
        if let Some(pid) = second_pid {
            let status = Command::new("kill")
                .args(["-0", &pid.to_string()])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            assert!(
                status.is_ok_and(|s| !s.success()),
                "second child pid {pid} should be reaped"
            );
        }

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_cross_workspace_session_and_prompt_operations() {
        use std::os::unix::fs::PermissionsExt;

        let base =
            std::env::temp_dir().join(format!("pica-agy-cross-ws-test-{}", std::process::id()));
        let ws_a = base.join("ws-a");
        let ws_b = base.join("ws-b");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&ws_a).unwrap();
        std::fs::create_dir_all(&ws_b).unwrap();

        let script_path = base.join("mock-agy-ws");
        let script = r#"#!/usr/bin/env python3
import json, sys

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    method = msg.get("method")
    req_id = msg.get("id")
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"protocolVersion": 1, "agentInfo": {"name": "Mock"}}})
    elif method == "session/new":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"sessionId": "s-ws-a"}})
    elif method == "session/list":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"sessions": []}})
"#;
        std::fs::write(&script_path, script).unwrap();
        let mut perms = std::fs::metadata(&script_path).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&script_path, perms).unwrap();

        let manager = AntigravityManager::new();
        let sink: EventSink = Arc::new(|_| {});
        let enriched = build_enriched_path(script_path.parent(), &[]);
        manager
            .connect_with_program(ws_a.clone(), &script_path, &[], Some(enriched), sink)
            .expect("connect in ws-a should succeed");

        let session = manager.current_session().unwrap();
        assert!(session.ensure_workspace(&ws_a).is_ok());
        let mismatch = session
            .ensure_workspace(&ws_b)
            .expect_err("foreign workspace root must be rejected");
        assert!(mismatch.contains("workspace root mismatch"));

        manager.shutdown_all();
        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn session_load_restores_history_models_modes_and_thinking_replay() {
        use std::os::unix::fs::PermissionsExt;

        let base =
            std::env::temp_dir().join(format!("pica-agy-session-load-test-{}", std::process::id()));
        let ws = base.join("ws");
        let foreign = base.join("foreign");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::create_dir_all(&foreign).unwrap();

        let script_path = base.join("mock-agy-load");
        let script = r#"#!/usr/bin/env python3
import json, sys

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    method = msg.get("method")
    req_id = msg.get("id")
    params = msg.get("params") or {}
    if method == "initialize":
        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": 1,
                "agentInfo": {"name": "MockAgy", "version": "2.0.0"},
                "models": {
                    "currentModelId": "gemini-2.5-pro",
                    "availableModels": [
                        {"modelId": "gemini-2.5-pro", "name": "Gemini 2.5 Pro"},
                        {"modelId": "gemini-2.5-flash", "name": "Gemini 2.5 Flash"}
                    ]
                },
                "modes": {
                    "currentModeId": "code",
                    "availableModes": [
                        {"id": "code", "name": "Code"},
                        {"id": "plan", "name": "Plan"}
                    ]
                }
            }
        })
    elif method == "session/new":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"sessionId": "s-new"}})
    elif method == "session/list":
        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "sessions": [
                    {"sessionId": "s-old", "title": "Old Architecture Chat"},
                    {"sessionId": "s-new", "title": "New Chat"}
                ]
            }
        })
    elif method == "session/load":
        sid = params.get("sessionId")
        send({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": sid,
                "update": {"sessionUpdate": "user_message_chunk", "content": {"text": "Replay user question"}}
            }
        })
        send({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": sid,
                "update": {"sessionUpdate": "agent_thought_chunk", "content": {"text": "Checking files..."}}
            }
        })
        send({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": sid,
                "update": {"sessionUpdate": "agent_message_chunk", "content": {"text": "Replay assistant answer"}}
            }
        })
        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "sessionId": sid,
                "title": "Old Architecture Chat",
                "models": {
                    "currentModelId": "gemini-2.5-flash",
                    "availableModels": [
                        {"modelId": "gemini-2.5-pro", "name": "Gemini 2.5 Pro"},
                        {"modelId": "gemini-2.5-flash", "name": "Gemini 2.5 Flash"}
                    ]
                },
                "modes": {
                    "currentModeId": "plan",
                    "availableModes": [
                        {"id": "code", "name": "Code"},
                        {"id": "plan", "name": "Plan"}
                    ]
                }
            }
        })
    elif method in ("session/set_model", "session/set_mode"):
        send({"jsonrpc": "2.0", "id": req_id, "result": {}})
"#;
        std::fs::write(&script_path, script).unwrap();
        let mut perms = std::fs::metadata(&script_path).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&script_path, perms).unwrap();

        let events: Arc<Mutex<Vec<AntigravityEvent>>> = Arc::new(Mutex::new(Vec::new()));
        let events_clone = Arc::clone(&events);
        let sink: EventSink = Arc::new(move |ev| {
            events_clone.lock().unwrap().push(ev);
        });

        let manager = AntigravityManager::new();
        let enriched = build_enriched_path(script_path.parent(), &[]);
        let conn = manager
            .connect_with_program(ws.clone(), &script_path, &[], Some(enriched), sink)
            .expect("connect should succeed");
        assert_eq!(conn.available_models.len(), 2);
        assert_eq!(conn.current_model_id.as_deref(), Some("gemini-2.5-pro"));
        assert_eq!(conn.available_modes.len(), 2);
        assert_eq!(conn.current_mode_id.as_deref(), Some("code"));

        let session = manager.current_session().unwrap();
        // Cross-workspace load must be rejected before RPC
        let cross_err = session
            .load_session(&foreign, "s-old")
            .expect_err("foreign workspace must be rejected");
        assert!(cross_err.contains("workspace root mismatch"));

        // Valid workspace load restores models/modes + emits replay events
        let loaded = session
            .load_session(&ws, "s-old")
            .expect("session/load should succeed");
        assert_eq!(loaded.session_id, "s-old");
        assert_eq!(loaded.title, "Old Architecture Chat");
        assert_eq!(loaded.current_model_id.as_deref(), Some("gemini-2.5-flash"));
        assert_eq!(loaded.current_mode_id.as_deref(), Some("plan"));

        // Set config round-trip
        session
            .set_config(&ws, "s-old", Some("gemini-2.5-pro"), Some("code"))
            .expect("set_config should succeed");

        {
            let captured = events.lock().unwrap();
            assert!(captured.iter().any(|ev| matches!(
                ev,
                AntigravityEvent::UserMessageReplay { session_id, text }
                    if session_id == "s-old" && text == "Replay user question"
            )));
            assert!(captured.iter().any(|ev| matches!(
                ev,
                AntigravityEvent::ThinkingDelta { session_id, delta, .. }
                    if session_id == "s-old" && delta == "Checking files..."
            )));
            assert!(captured.iter().any(|ev| matches!(
                ev,
                AntigravityEvent::AssistantDelta { session_id, delta, .. }
                    if session_id == "s-old" && delta == "Replay assistant answer"
            )));
        }

        manager.shutdown_all();
        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn session_load_falls_back_to_session_resume_on_method_not_found() {
        use std::os::unix::fs::PermissionsExt;

        let base = std::env::temp_dir().join(format!(
            "pica-agy-session-resume-fallback-test-{}",
            std::process::id()
        ));
        let ws = base.join("ws");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&ws).unwrap();

        let script_path = base.join("mock-agy-resume");
        let script = r#"#!/usr/bin/env python3
import json, sys

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    method = msg.get("method")
    req_id = msg.get("id")
    params = msg.get("params") or {}
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"protocolVersion": 1, "agentInfo": {"name": "LegacyAgy"}}})
    elif method == "session/new":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"sessionId": "s-1"}})
    elif method == "session/list":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"sessions": []}})
    elif method == "session/load":
        send({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": "Method not found"}})
    elif method == "session/resume":
        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "sessionId": params.get("sessionId"),
                "title": "Resumed Legacy Session",
                "messages": [
                    {"role": "user", "text": "Earlier prompt"},
                    {"role": "assistant", "text": "Earlier reply", "thinking": "Initial thought"}
                ]
            }
        })
    elif method in ("session/set_model", "session/set_mode"):
        send({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": "Method not found"}})
"#;
        std::fs::write(&script_path, script).unwrap();
        let mut perms = std::fs::metadata(&script_path).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&script_path, perms).unwrap();

        let manager = AntigravityManager::new();
        let sink: EventSink = Arc::new(|_| {});
        let enriched = build_enriched_path(script_path.parent(), &[]);
        manager
            .connect_with_program(ws.clone(), &script_path, &[], Some(enriched), sink)
            .expect("connect should succeed");

        let session = manager.current_session().unwrap();
        let resumed = session
            .load_session(&ws, "s-legacy")
            .expect("should fall back to session/resume on -32601");
        assert_eq!(resumed.session_id, "s-legacy");
        assert_eq!(resumed.title, "Resumed Legacy Session");
        assert_eq!(resumed.messages.len(), 2);
        assert_eq!(resumed.messages[0].role, "user");
        assert_eq!(resumed.messages[0].text, "Earlier prompt");
        assert_eq!(
            resumed.messages[1].thinking.as_deref(),
            Some("Initial thought")
        );

        // set_config should gracefully tolerate -32601 on legacy CLI
        session
            .set_config(&ws, "s-legacy", Some("any-model"), Some("any-mode"))
            .expect("set_config should degrade cleanly on -32601");

        manager.shutdown_all();
        let _ = std::fs::remove_dir_all(&base);
    }
}
