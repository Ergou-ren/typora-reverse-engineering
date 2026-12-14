//! OTA auto-updater commands backed by `tauri-plugin-updater` and
//! `tauri-plugin-process` (ADR 0014).
//!
//! All network checks, signature verification, downloads, and bundle swaps
//! stay on the Rust side so the frontend WebView CSP never needs widening.

use serde::Serialize;
use std::sync::atomic::Ordering;
use std::time::Instant;
use tauri::{Emitter, State};
use tauri_plugin_updater::{Update, UpdaterExt};

const PROGRESS_THROTTLE_MS: u128 = 100;

struct PendingUpdate {
    update: Update,
    downloaded_bytes: Option<Vec<u8>>,
}

#[derive(Default)]
pub struct UpdaterState {
    pending: tauri::async_runtime::Mutex<Option<PendingUpdate>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub version: String,
    pub body: Option<String>,
    pub date: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressEvent {
    pub downloaded: u64,
    pub total: Option<u64>,
    pub percent: Option<u8>,
}

/// Computes an integer 0..=100 progress percentage, or `None` when total size
/// is unknown or zero.
pub fn compute_progress_percent(downloaded: u64, total: Option<u64>) -> Option<u8> {
    let total = total?;
    if total == 0 {
        return None;
    }
    let pct = downloaded.saturating_mul(100) / total;
    Some(pct.min(100) as u8)
}

/// Decides whether to emit a progress event so IPC is not flooded per chunk.
pub fn should_emit_progress(
    prev_percent: Option<u8>,
    next_percent: Option<u8>,
    elapsed_ms: u128,
) -> bool {
    match (prev_percent, next_percent) {
        (None, Some(_)) => true,
        (Some(prev), Some(next)) if next != prev => true,
        _ => elapsed_ms >= PROGRESS_THROTTLE_MS,
    }
}

/// Trims release notes and collapses empty/whitespace-only bodies to `None`.
pub fn normalize_release_notes(body: Option<&str>) -> Option<String> {
    let trimmed = body?.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Attaches phase context so frontend error messages explain where the update
/// stopped without exposing internal implementation noise.
pub fn format_updater_error(phase: &str, err: impl std::fmt::Display) -> String {
    format!("updater {phase}: {err}")
}

#[tauri::command]
pub async fn updater_check(
    app: tauri::AppHandle,
    state: State<'_, UpdaterState>,
) -> Result<Option<UpdateInfo>, String> {
    let updater = app.updater().map_err(|e| format_updater_error("init", e))?;
    let maybe_update = updater
        .check()
        .await
        .map_err(|e| format_updater_error("check", e))?;

    let mut guard = state.pending.lock().await;
    match maybe_update {
        Some(update) => {
            let info = UpdateInfo {
                current_version: update.current_version.clone(),
                version: update.version.clone(),
                body: normalize_release_notes(update.body.as_deref()),
                date: update.date.map(|d| d.to_string()),
            };
            // Preserve already-downloaded bytes if checking again finds the
            // exact same version (e.g. after cancelling an unsaved-doc restart).
            let existing_bytes = guard.take().and_then(|prev| {
                if prev.update.version == update.version {
                    prev.downloaded_bytes
                } else {
                    None
                }
            });
            *guard = Some(PendingUpdate {
                update,
                downloaded_bytes: existing_bytes,
            });
            Ok(Some(info))
        }
        None => {
            *guard = None;
            Ok(None)
        }
    }
}

#[tauri::command]
pub async fn updater_download(
    app: tauri::AppHandle,
    state: State<'_, UpdaterState>,
) -> Result<(), String> {
    let mut guard = state.pending.lock().await;
    let pending = guard
        .as_mut()
        .ok_or_else(|| "updater download: no pending update available".to_string())?;

    if let Some(bytes) = &pending.downloaded_bytes {
        let len = bytes.len() as u64;
        let _ = app.emit(
            "updater-progress",
            UpdateProgressEvent {
                downloaded: len,
                total: Some(len),
                percent: Some(100),
            },
        );
        return Ok(());
    }

    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();
    let mut last_percent: Option<u8> = None;
    let app_chunk = app.clone();
    let app_finish = app.clone();

    // `Update::download` fetches the archive and verifies the minisign
    // signature against `plugins.updater.pubkey` before returning bytes.
    let bytes = pending
        .update
        .download(
            move |chunk_length, content_length| {
                downloaded = downloaded.saturating_add(chunk_length as u64);
                let percent = compute_progress_percent(downloaded, content_length);
                let elapsed = last_emit.elapsed().as_millis();
                if should_emit_progress(last_percent, percent, elapsed) {
                    last_percent = percent;
                    last_emit = Instant::now();
                    let _ = app_chunk.emit(
                        "updater-progress",
                        UpdateProgressEvent {
                            downloaded,
                            total: content_length,
                            percent,
                        },
                    );
                }
            },
            move || {
                let _ = app_finish.emit(
                    "updater-progress",
                    UpdateProgressEvent {
                        downloaded,
                        total: Some(downloaded),
                        percent: Some(100),
                    },
                );
            },
        )
        .await
        .map_err(|e| format_updater_error("download", e))?;

    pending.downloaded_bytes = Some(bytes);
    Ok(())
}

#[tauri::command]
pub async fn updater_install_and_restart(
    app: tauri::AppHandle,
    state: State<'_, UpdaterState>,
    allow_exit: State<'_, crate::AllowExit>,
) -> Result<(), String> {
    let mut guard = state.pending.lock().await;
    let pending = guard
        .as_mut()
        .ok_or_else(|| "updater install: no pending update available".to_string())?;
    let bytes = pending
        .downloaded_bytes
        .take()
        .ok_or_else(|| "updater install: update has not been downloaded yet".to_string())?;
    let update = pending.update.clone();

    let install_res = tauri::async_runtime::spawn_blocking(move || update.install(bytes))
        .await
        .map_err(|e| format_updater_error("install task", e))?;

    if let Err(e) = install_res {
        return Err(format_updater_error("install", e));
    }

    *guard = None;
    drop(guard);

    // Bypass the close/quit unsaved-changes interceptor because the frontend
    // already confirmed every dirty card before invoking install+restart.
    allow_exit.0.store(true, Ordering::SeqCst);
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_percent_handles_known_unknown_zero_and_overflow() {
        assert_eq!(compute_progress_percent(0, None), None);
        assert_eq!(compute_progress_percent(100, Some(0)), None);
        assert_eq!(compute_progress_percent(0, Some(1000)), Some(0));
        assert_eq!(compute_progress_percent(250, Some(1000)), Some(25));
        assert_eq!(compute_progress_percent(1000, Some(1000)), Some(100));
        assert_eq!(compute_progress_percent(1500, Some(1000)), Some(100));
        assert_eq!(compute_progress_percent(u64::MAX, Some(10)), Some(100));
    }

    #[test]
    fn progress_emit_throttles_identical_percents_until_window() {
        assert!(should_emit_progress(None, Some(1), 0));
        assert!(should_emit_progress(Some(10), Some(11), 5));
        assert!(!should_emit_progress(Some(10), Some(10), 20));
        assert!(should_emit_progress(
            Some(10),
            Some(10),
            PROGRESS_THROTTLE_MS
        ));
        assert!(!should_emit_progress(None, None, 10));
        assert!(should_emit_progress(None, None, PROGRESS_THROTTLE_MS));
    }

    #[test]
    fn release_notes_trimmed_and_blank_dropped() {
        assert_eq!(normalize_release_notes(None), None);
        assert_eq!(normalize_release_notes(Some("   \n\t ")), None);
        assert_eq!(
            normalize_release_notes(Some("  Fix crash\n- Faster typing  ")),
            Some("Fix crash\n- Faster typing".to_string())
        );
    }

    #[test]
    fn updater_error_includes_phase_and_reason() {
        assert_eq!(
            format_updater_error("check", "network unreachable"),
            "updater check: network unreachable"
        );
    }
}
