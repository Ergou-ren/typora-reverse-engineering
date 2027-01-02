//! Tauri IPC commands for Codex integration.

use super::manager::CodexManager;
use super::probe::probe_codex_sync;
use super::types::{
    CodexConnectionInfo, CodexContextFile, CodexEvent, CodexInstallStarted, CodexModelInfo,
    CodexProbeResult, CodexThreadSummary, CodexTurnStartResult, EventSink, CODEX_EVENT_NAME,
};
use crate::Grants;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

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
