//! Tauri IPC commands for the table session manager.

use super::session::TableSessionManager;
use super::types::{
    TableMutateResult, TableMutation, TableOpenInfo, TableQueryResult, TableQuerySpec,
    TableSaveAsOptions, TableSaveResult, TableWindowResult,
};
use crate::{check_grant, Grants};
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub async fn table_open(
    grants: State<'_, Grants>,
    manager: State<'_, TableSessionManager>,
    path: String,
) -> Result<TableOpenInfo, String> {
    let granted = check_grant(&grants, &path)?;
    let inner = Arc::clone(&manager.inner);
    tauri::async_runtime::spawn_blocking(move || inner.open_path(granted))
        .await
        .map_err(|e| format!("table_open task: {e}"))?
}

#[tauri::command]
pub async fn table_read_window(
    manager: State<'_, TableSessionManager>,
    session_id: String,
    sheet_index: usize,
    row_offset: usize,
    row_limit: usize,
    col_offset: usize,
    col_limit: usize,
) -> Result<TableWindowResult, String> {
    let inner = Arc::clone(&manager.inner);
    tauri::async_runtime::spawn_blocking(move || {
        inner.read_window(
            &session_id,
            sheet_index,
            row_offset,
            row_limit,
            col_offset,
            col_limit,
        )
    })
    .await
    .map_err(|e| format!("table_read_window task: {e}"))?
}

#[tauri::command]
pub async fn table_query(
    manager: State<'_, TableSessionManager>,
    session_id: String,
    query: TableQuerySpec,
) -> Result<TableQueryResult, String> {
    let inner = Arc::clone(&manager.inner);
    tauri::async_runtime::spawn_blocking(move || inner.query(&session_id, query))
        .await
        .map_err(|e| format!("table_query task: {e}"))?
}

#[tauri::command]
pub async fn table_mutate(
    manager: State<'_, TableSessionManager>,
    session_id: String,
    mutation: TableMutation,
) -> Result<TableMutateResult, String> {
    let inner = Arc::clone(&manager.inner);
    tauri::async_runtime::spawn_blocking(move || inner.mutate(&session_id, mutation))
        .await
        .map_err(|e| format!("table_mutate task: {e}"))?
}

#[tauri::command]
pub async fn table_save(
    grants: State<'_, Grants>,
    manager: State<'_, TableSessionManager>,
    session_id: String,
) -> Result<TableSaveResult, String> {
    let path_str = manager.inner.session_path(&session_id)?;
    let granted_path = check_grant(&grants, &path_str)?;
    let inner = Arc::clone(&manager.inner);
    tauri::async_runtime::spawn_blocking(move || {
        inner.save_in_place_granted(&session_id, granted_path)
    })
    .await
    .map_err(|e| format!("table_save task: {e}"))?
}

#[tauri::command]
pub async fn table_save_as(
    grants: State<'_, Grants>,
    manager: State<'_, TableSessionManager>,
    session_id: String,
    dest_path: String,
    options: Option<TableSaveAsOptions>,
) -> Result<TableSaveResult, String> {
    let granted_dest = check_grant(&grants, &dest_path)?;
    let inner = Arc::clone(&manager.inner);
    let opts = options.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        inner.save_as_granted(&session_id, granted_dest, opts)
    })
    .await
    .map_err(|e| format!("table_save_as task: {e}"))?
}

#[tauri::command]
pub fn table_close(manager: State<'_, TableSessionManager>, session_id: String) -> bool {
    manager.inner.close(&session_id)
}
