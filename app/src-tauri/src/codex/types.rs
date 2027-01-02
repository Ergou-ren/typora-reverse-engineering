//! Public DTOs, events, constants, and internal JSON-RPC types for Codex integration.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

/// Event channel emitted from Rust to the frontend for streaming Codex updates.
pub const CODEX_EVENT_NAME: &str = "codex-event";

/// Maximum accepted JSON-RPC line length (8 MiB) to guard against runaway stdout frames.
pub(super) const MAX_JSONRPC_LINE_BYTES: usize = 8 * 1024 * 1024;
/// Default RPC round-trip timeout for control requests (`initialize`, `thread/*`, `turn/*`).
pub(super) const RPC_TIMEOUT: Duration = Duration::from_secs(20);
/// Bounded wait when probing `codex --version`.
pub(super) const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
/// Grace period after closing child stdin before sending SIGKILL / TerminateProcess.
pub(super) const CHILD_EXIT_GRACE: Duration = Duration::from_millis(300);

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

pub(super) type EventSink = Arc<dyn Fn(CodexEvent) + Send + Sync>;

pub(super) type PendingResultPair = Arc<(Mutex<Option<Result<Value, String>>>, Condvar)>;

pub(super) struct PendingCall {
    pub(super) pair: PendingResultPair,
}

pub(super) struct PendingApproval {
    pub(super) rpc_id: Value,
    pub(super) method: String,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) enum ParsedInbound {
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
