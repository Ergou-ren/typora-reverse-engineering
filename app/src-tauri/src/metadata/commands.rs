//! Tauri IPC commands for metadata, annotations, PDF/EPUB search, and Markdown index.

use super::epub_search::{
    extract_epub_chapters_from_reader, EpubSearchResponse, MAX_EPUB_BATCH_CHAPTERS,
};
use super::md_index::{
    normalize_path_key, plan_workspace_sync, toggle_markdown_task_on_disk, MdBacklinkItem,
    MdIndexSyncStats, MdIndexedFileInfo, MdTasksFilter, MdTasksQueryResult,
    ToggleMarkdownTaskResult,
};
use super::pdf_search::{
    validate_pdf_pages, PdfSearchOptions, PdfSearchResponse, PdfTextPageInput,
};
use super::state::{
    apply_md_sync_via_sender, read_existing_md_meta_via_sender,
    reconcile_hash_if_needed_with_sender, refresh_markdown_file_with_sender, send_resolve_by_path,
    MetadataState,
};
use super::types::{
    AnnotationExportFile, AnnotationImportResult, AnnotationRecord, AnnotationUpsertInput,
    DbMessage, DocumentResolution, EVENT_DOCUMENT_UPDATED, EVENT_MD_INDEX_UPDATED, MAX_PAGE_NUMBER,
    MAX_READING_STATE_BYTES,
};
use super::validation::{
    normalize_document_identity_path, open_granted_for_metadata, validate_annotation_export_file,
    validate_annotation_id, validate_annotation_input, validate_doc_id, validate_kind,
};
use crate::{canonicalize_lossy, check_grant, Grants};
use serde_json::Value;
use std::collections::HashSet;
use std::fs::File;
use std::path::Path;
#[cfg(test)]
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, State};

/// Checks path grant, opens the file handle once (for non-markdown kinds),
/// and resolves the path immediately without hashing.
#[cfg(test)]
pub(super) fn resolve_document_checked(
    state: &MetadataState,
    grants: &Grants,
    path: &str,
    kind: &str,
) -> Result<(DocumentResolution, PathBuf, Option<File>), String> {
    let checked = check_grant(grants, path)?;
    validate_kind(kind)?;
    let canon = normalize_document_identity_path(&checked);
    let canon_str = canon.to_string_lossy().to_string();
    let (size, mtime_ms, open_file) = open_granted_for_metadata(&canon, kind != "markdown");
    let tx = state.sender()?;
    let res = send_resolve_by_path(&tx, canon_str, kind.to_string(), size, mtime_ms)?;
    Ok((res, canon, open_file))
}

#[tauri::command]
pub async fn metadata_resolve_document(
    app: tauri::AppHandle,
    state: State<'_, MetadataState>,
    grants: State<'_, Grants>,
    path: String,
    kind: String,
) -> Result<DocumentResolution, String> {
    let checked = check_grant(&grants, &path)?;
    validate_kind(&kind)?;
    let tx = state.sender()?;

    let canon = normalize_document_identity_path(&checked);
    let canon_str = canon.to_string_lossy().to_string();
    let open_path = canon.clone();
    let needs_hash = kind != "markdown";
    let (size, mtime_ms, open_file) = tauri::async_runtime::spawn_blocking(move || {
        open_granted_for_metadata(&open_path, needs_hash)
    })
    .await
    .map_err(|e| format!("open metadata target task: {e}"))?;

    let tx_phase1 = tx.clone();
    let kind_phase1 = kind.clone();
    let resolution = tauri::async_runtime::spawn_blocking(move || {
        send_resolve_by_path(&tx_phase1, canon_str, kind_phase1, size, mtime_ms)
    })
    .await
    .map_err(|e| format!("resolve_by_path task: {e}"))??;

    // ADR 0005 §2.3: Markdown files are identified by path because they are
    // edited continuously; content-hash reconciliation applies to binary/reader
    // documents (PDF, EPUB, etc.) and runs asynchronously off the open reply
    // using the already-opened file handle (never reopening by path).
    if let Some(file) = open_file {
        let hash_resolution = resolution.clone();
        let epub_indexing = Arc::clone(&state.epub_indexing);
        let is_epub = kind == "epub"
            && canon
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("epub"));
        let epub_index_file = if is_epub { file.try_clone().ok() } else { None };
        tauri::async_runtime::spawn(async move {
            let tx_reconcile = tx.clone();
            let canon_reconcile = canon.clone();
            let fallback_id = hash_resolution.id.clone();
            let result = tauri::async_runtime::spawn_blocking(move || {
                reconcile_hash_if_needed_with_sender(
                    &tx_reconcile,
                    &hash_resolution,
                    &canon_reconcile,
                    kind,
                    Some(file),
                )
            })
            .await;
            let canonical_id = match result {
                Ok(Ok(Some(event))) => {
                    let id = event.id.clone();
                    let _ = app.emit(EVENT_DOCUMENT_UPDATED, &event);
                    id
                }
                Ok(Ok(None)) => fallback_id,
                Ok(Err(e)) => {
                    eprintln!("[metadata] background hash reconcile skipped: {e}");
                    fallback_id
                }
                Err(e) => {
                    eprintln!("[metadata] background hash task failed: {e}");
                    fallback_id
                }
            };
            if let Some(index_file) = epub_index_file {
                let display = canon.to_string_lossy().to_string();
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    if let Err(e) = index_epub_document_from_file(
                        &tx,
                        &epub_indexing,
                        &canonical_id,
                        index_file,
                        &display,
                    ) {
                        eprintln!("[metadata] background epub index skipped: {e}");
                    }
                })
                .await;
            }
        });
    }

    Ok(resolution)
}

#[tauri::command]
pub async fn metadata_reading_state_get(
    state: State<'_, MetadataState>,
    document_id: String,
) -> Result<Option<Value>, String> {
    validate_doc_id(&document_id)?;
    let tx = state.sender()?;
    tauri::async_runtime::spawn_blocking(move || {
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::ReadingStateGet {
            document_id,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    })
    .await
    .map_err(|e| format!("reading_state_get task: {e}"))?
}

#[tauri::command]
pub async fn metadata_reading_state_set(
    state: State<'_, MetadataState>,
    document_id: String,
    json: Value,
) -> Result<(), String> {
    validate_doc_id(&document_id)?;
    let state_json =
        serde_json::to_string(&json).map_err(|e| format!("encode reading state: {e}"))?;
    if state_json.len() > MAX_READING_STATE_BYTES {
        return Err(format!(
            "reading state exceeds maximum size ({MAX_READING_STATE_BYTES} bytes)"
        ));
    }
    let tx = state.sender()?;
    tauri::async_runtime::spawn_blocking(move || {
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::ReadingStateSet {
            document_id,
            state_json,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    })
    .await
    .map_err(|e| format!("reading_state_set task: {e}"))?
}

#[tauri::command]
pub async fn metadata_annotations_list(
    state: State<'_, MetadataState>,
    document_id: String,
) -> Result<Vec<AnnotationRecord>, String> {
    validate_doc_id(&document_id)?;
    let tx = state.sender()?;
    tauri::async_runtime::spawn_blocking(move || {
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::AnnotationsList {
            document_id,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    })
    .await
    .map_err(|e| format!("annotations_list task: {e}"))?
}

#[tauri::command]
pub async fn metadata_annotation_upsert(
    state: State<'_, MetadataState>,
    annotation: AnnotationUpsertInput,
) -> Result<AnnotationRecord, String> {
    let validated = validate_annotation_input(annotation)?;
    let tx = state.sender()?;
    tauri::async_runtime::spawn_blocking(move || {
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::AnnotationUpsert {
            annotation: validated,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    })
    .await
    .map_err(|e| format!("annotation_upsert task: {e}"))?
}

#[tauri::command]
pub async fn metadata_annotation_delete(
    state: State<'_, MetadataState>,
    id: String,
) -> Result<(), String> {
    validate_annotation_id(&id)?;
    let tx = state.sender()?;
    tauri::async_runtime::spawn_blocking(move || {
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::AnnotationDelete {
            id,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    })
    .await
    .map_err(|e| format!("annotation_delete task: {e}"))?
}

#[tauri::command]
pub async fn metadata_pdf_text_status(
    state: State<'_, MetadataState>,
    document_id: String,
) -> Result<Vec<i64>, String> {
    validate_doc_id(&document_id)?;
    let tx = state.sender()?;
    tauri::async_runtime::spawn_blocking(move || {
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::PdfTextStatus {
            document_id,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    })
    .await
    .map_err(|e| format!("pdf_text_status task: {e}"))?
}

#[tauri::command]
pub async fn metadata_pdf_text_upsert_batch(
    state: State<'_, MetadataState>,
    document_id: String,
    pages: Vec<PdfTextPageInput>,
) -> Result<(), String> {
    validate_doc_id(&document_id)?;
    validate_pdf_pages(&pages, MAX_PAGE_NUMBER)?;
    let tx = state.sender()?;
    tauri::async_runtime::spawn_blocking(move || {
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::PdfTextUpsertBatch {
            document_id,
            pages,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    })
    .await
    .map_err(|e| format!("pdf_text_upsert_batch task: {e}"))?
}

/// Filters indexed PDF `(id, path)` records down to those currently granted
/// and still present as regular files on disk. Checked in the command layer
/// before executing the FTS5/annotation query so unauthorized or deleted files
/// never consume result budget.
pub(super) fn filter_authorized_existing_pdfs(
    grants: &Grants,
    docs: Vec<(String, String)>,
) -> Vec<String> {
    docs.into_iter()
        .filter_map(|(id, path)| {
            let p = Path::new(&path);
            if grants.is_granted(p) && std::fs::metadata(p).map(|m| m.is_file()).unwrap_or(false) {
                Some(id)
            } else {
                None
            }
        })
        .collect()
}

#[tauri::command]
pub async fn metadata_search_pdf(
    state: State<'_, MetadataState>,
    grants: State<'_, Grants>,
    query: String,
    options: PdfSearchOptions,
) -> Result<PdfSearchResponse, String> {
    let (generation, latest_generation) = state.next_search_generation();
    if options.regex {
        return Ok(PdfSearchResponse {
            results: Vec::new(),
            truncated: false,
            regex_skipped: true,
            notice: Some("regex search does not include PDF".to_string()),
        });
    }
    let tx = state.sender()?;
    let tx_list = tx.clone();
    let pdf_docs = tauri::async_runtime::spawn_blocking(move || {
        let (reply_tx, reply_rx) = mpsc::channel();
        tx_list
            .send(DbMessage::ListPdfDocuments { reply: reply_tx })
            .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    })
    .await
    .map_err(|e| format!("list_pdf_documents task: {e}"))??;

    if latest_generation.load(Ordering::Acquire) != generation {
        return Ok(PdfSearchResponse::empty());
    }

    let allowed_document_ids = filter_authorized_existing_pdfs(&grants, pdf_docs);

    if latest_generation.load(Ordering::Acquire) != generation {
        return Ok(PdfSearchResponse::empty());
    }

    tauri::async_runtime::spawn_blocking(move || {
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::SearchPdf {
            query,
            options,
            allowed_document_ids,
            generation,
            latest_generation,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    })
    .await
    .map_err(|e| format!("search_pdf task: {e}"))?
}

pub(super) struct InFlightGuard {
    pub(super) set: Arc<Mutex<HashSet<String>>>,
    pub(super) key: String,
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.set.lock() {
            guard.remove(&self.key);
        }
    }
}

/// Streams all chapters of an authorized `.epub` file into `epub_text` /
/// `epub_text_fts` in batches. Skips immediately if already indexed (rows exist
/// in `epub_text`) or if another background task is already indexing the same
/// `document_id`. Returns the number of chapters written (0 when skipped).
pub(super) fn index_epub_document_from_file(
    tx: &Sender<DbMessage>,
    in_flight: &Arc<Mutex<HashSet<String>>>,
    document_id: &str,
    file: File,
    display_path: &str,
) -> Result<usize, String> {
    {
        let mut guard = in_flight.lock().unwrap();
        if !guard.insert(document_id.to_string()) {
            return Ok(0);
        }
    }
    let _guard = InFlightGuard {
        set: Arc::clone(in_flight),
        key: document_id.to_string(),
    };

    // Skip if already indexed (hash changes clear `epub_text` during reconcile).
    let (status_tx, status_rx) = mpsc::channel();
    tx.send(DbMessage::EpubTextStatus {
        document_id: document_id.to_string(),
        reply: status_tx,
    })
    .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
    let existing = status_rx
        .recv()
        .map_err(|_| "metadata unavailable: worker dropped reply".to_string())??;
    if !existing.is_empty() {
        return Ok(0);
    }

    let chapters = extract_epub_chapters_from_reader(file, display_path)?;
    if chapters.is_empty() {
        return Ok(0);
    }

    let mut written = 0usize;
    for chunk in chapters.chunks(MAX_EPUB_BATCH_CHAPTERS) {
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::EpubTextUpsertBatch {
            document_id: document_id.to_string(),
            chapters: chunk.to_vec(),
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())??;
        written += chunk.len();
        std::thread::yield_now();
    }
    Ok(written)
}

#[cfg(test)]
pub(super) fn index_epub_document_with_sender(
    tx: &Sender<DbMessage>,
    in_flight: &Arc<Mutex<HashSet<String>>>,
    document_id: &str,
    canon_path: &Path,
) -> Result<usize, String> {
    let file = File::open(canon_path)
        .map_err(|e| format!("open epub for indexing {}: {e}", canon_path.display()))?;
    let display = canon_path.to_string_lossy().to_string();
    index_epub_document_from_file(tx, in_flight, document_id, file, &display)
}

#[tauri::command]
pub async fn metadata_epub_index_document(
    state: State<'_, MetadataState>,
    grants: State<'_, Grants>,
    document_id: String,
    path: String,
) -> Result<(), String> {
    validate_doc_id(&document_id)?;
    let (file, canon) =
        crate::epub::validate_and_open_epub(&grants, &path).map_err(|(_, msg)| msg)?;
    let display = canon.to_string_lossy().to_string();
    let tx = state.sender()?;
    let in_flight = Arc::clone(&state.epub_indexing);
    // Run asynchronously off the command reply so opening an EPUB is never blocked.
    tauri::async_runtime::spawn(async move {
        let _ = tauri::async_runtime::spawn_blocking(move || {
            if let Err(e) =
                index_epub_document_from_file(&tx, &in_flight, &document_id, file, &display)
            {
                eprintln!("[metadata] epub index failed: {e}");
            }
        })
        .await;
    });
    Ok(())
}

#[tauri::command]
pub async fn metadata_search_epub(
    state: State<'_, MetadataState>,
    grants: State<'_, Grants>,
    query: String,
    options: PdfSearchOptions,
) -> Result<EpubSearchResponse, String> {
    let (generation, latest_generation) = state.next_epub_search_generation();
    if options.regex {
        return Ok(EpubSearchResponse {
            results: Vec::new(),
            truncated: false,
            regex_skipped: true,
            notice: Some("regex search does not include EPUB".to_string()),
        });
    }
    let tx = state.sender()?;
    let tx_list = tx.clone();
    let epub_docs = tauri::async_runtime::spawn_blocking(move || {
        let (reply_tx, reply_rx) = mpsc::channel();
        tx_list
            .send(DbMessage::ListEpubDocuments { reply: reply_tx })
            .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    })
    .await
    .map_err(|e| format!("list_epub_documents task: {e}"))??;

    if latest_generation.load(Ordering::Acquire) != generation {
        return Ok(EpubSearchResponse::empty());
    }

    let allowed_document_ids = filter_authorized_existing_pdfs(&grants, epub_docs);

    if latest_generation.load(Ordering::Acquire) != generation {
        return Ok(EpubSearchResponse::empty());
    }

    tauri::async_runtime::spawn_blocking(move || {
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::SearchEpub {
            query,
            options,
            allowed_document_ids,
            generation,
            latest_generation,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    })
    .await
    .map_err(|e| format!("search_epub task: {e}"))?
}

#[tauri::command]
pub async fn metadata_export_annotations(
    state: State<'_, MetadataState>,
    document_id: Option<String>,
) -> Result<AnnotationExportFile, String> {
    if let Some(id) = &document_id {
        validate_doc_id(id)?;
    }
    let tx = state.sender()?;
    tauri::async_runtime::spawn_blocking(move || {
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::ExportAnnotations {
            document_id,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    })
    .await
    .map_err(|e| format!("export_annotations task: {e}"))?
}

#[tauri::command]
pub async fn metadata_import_annotations(
    state: State<'_, MetadataState>,
    json: String,
) -> Result<AnnotationImportResult, String> {
    let file: AnnotationExportFile =
        serde_json::from_str(&json).map_err(|e| format!("parse annotation export JSON: {e}"))?;
    validate_annotation_export_file(&file)?;
    let tx = state.sender()?;
    tauri::async_runtime::spawn_blocking(move || {
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::ImportAnnotations {
            file,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    })
    .await
    .map_err(|e| format!("import_annotations task: {e}"))?
}

#[tauri::command]
pub async fn metadata_cleanup_candidates(
    state: State<'_, MetadataState>,
) -> Result<Vec<String>, String> {
    let tx = state.sender()?;
    tauri::async_runtime::spawn_blocking(move || {
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::CleanupCandidates { reply: reply_tx })
            .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    })
    .await
    .map_err(|e| format!("cleanup_candidates task: {e}"))?
}

#[tauri::command]
pub async fn metadata_cleanup_documents(
    state: State<'_, MetadataState>,
    document_ids: Vec<String>,
) -> Result<usize, String> {
    for id in &document_ids {
        validate_doc_id(id)?;
    }
    let tx = state.sender()?;
    tauri::async_runtime::spawn_blocking(move || {
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::CleanupRun {
            document_ids,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    })
    .await
    .map_err(|e| format!("cleanup_documents task: {e}"))?
}

#[tauri::command]
pub async fn md_index_sync_workspace(
    app: tauri::AppHandle,
    grants: State<'_, Grants>,
    state: State<'_, MetadataState>,
    workspace_root: String,
) -> Result<MdIndexSyncStats, String> {
    let ws_path = check_grant(&grants, &workspace_root)?;
    let tx = state.sender()?;
    let stats = tauri::async_runtime::spawn_blocking(move || {
        let ws_canon = crate::workspace::normalize_components(&canonicalize_lossy(&ws_path));
        let ws_key = normalize_path_key(&ws_canon);
        let existing = read_existing_md_meta_via_sender(&tx, &ws_key)?;
        let (ws_key, upserts, removals, reresolve, stats) =
            plan_workspace_sync(&ws_canon, &existing);
        if !upserts.is_empty() || !removals.is_empty() {
            apply_md_sync_via_sender(&tx, ws_key, upserts, removals, reresolve)?;
        }
        Ok::<MdIndexSyncStats, String>(stats)
    })
    .await
    .map_err(|e| format!("md_index_sync_workspace task: {e}"))??;

    if stats.indexed_files > 0 || stats.removed_files > 0 {
        let _ = app.emit(
            EVENT_MD_INDEX_UPDATED,
            serde_json::json!({ "workspaceRoot": stats.workspace_root }),
        );
    }
    Ok(stats)
}

#[tauri::command]
pub async fn md_index_refresh_file(
    app: tauri::AppHandle,
    grants: State<'_, Grants>,
    state: State<'_, MetadataState>,
    workspace_root: String,
    path: String,
) -> Result<bool, String> {
    let ws_path = check_grant(&grants, &workspace_root)?;
    let file_path = check_grant(&grants, &path)?;
    let tx = state.sender()?;
    let ws_key = normalize_path_key(&crate::workspace::normalize_components(
        &canonicalize_lossy(&ws_path),
    ));
    let changed = tauri::async_runtime::spawn_blocking(move || {
        refresh_markdown_file_with_sender(&tx, &ws_path, &file_path)
    })
    .await
    .map_err(|e| format!("md_index_refresh_file task: {e}"))??;

    if changed {
        let _ = app.emit(
            EVENT_MD_INDEX_UPDATED,
            serde_json::json!({ "workspaceRoot": ws_key }),
        );
    }
    Ok(changed)
}

#[tauri::command]
pub async fn md_index_files(
    grants: State<'_, Grants>,
    state: State<'_, MetadataState>,
    workspace_root: String,
) -> Result<Vec<MdIndexedFileInfo>, String> {
    let ws_path = check_grant(&grants, &workspace_root)?;
    let tx = state.sender()?;
    tauri::async_runtime::spawn_blocking(move || {
        let ws_key = normalize_path_key(&crate::workspace::normalize_components(
            &canonicalize_lossy(&ws_path),
        ));
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::MdIndexFiles {
            workspace_root: ws_key,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    })
    .await
    .map_err(|e| format!("md_index_files task: {e}"))?
}

#[tauri::command]
pub async fn md_index_backlinks(
    grants: State<'_, Grants>,
    state: State<'_, MetadataState>,
    workspace_root: String,
    target_path: String,
) -> Result<Vec<MdBacklinkItem>, String> {
    let ws_path = check_grant(&grants, &workspace_root)?;
    let target = check_grant(&grants, &target_path)?;
    let tx = state.sender()?;
    tauri::async_runtime::spawn_blocking(move || {
        let ws_key = normalize_path_key(&crate::workspace::normalize_components(
            &canonicalize_lossy(&ws_path),
        ));
        let target_key = normalize_path_key(&crate::workspace::normalize_components(
            &canonicalize_lossy(&target),
        ));
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::MdIndexBacklinks {
            workspace_root: ws_key,
            target_path: target_key,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    })
    .await
    .map_err(|e| format!("md_index_backlinks task: {e}"))?
}

#[tauri::command]
pub async fn md_index_tasks(
    grants: State<'_, Grants>,
    state: State<'_, MetadataState>,
    workspace_root: String,
    filter: Option<MdTasksFilter>,
) -> Result<MdTasksQueryResult, String> {
    let ws_path = check_grant(&grants, &workspace_root)?;
    let tx = state.sender()?;
    let filter = filter.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let ws_key = normalize_path_key(&crate::workspace::normalize_components(
            &canonicalize_lossy(&ws_path),
        ));
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::MdIndexTasks {
            workspace_root: ws_key,
            filter,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    })
    .await
    .map_err(|e| format!("md_index_tasks task: {e}"))?
}

#[tauri::command]
pub async fn toggle_markdown_task(
    app: tauri::AppHandle,
    grants: State<'_, Grants>,
    state: State<'_, MetadataState>,
    path: String,
    line: usize,
    expected_checked: bool,
    expected_line_hash: String,
) -> Result<ToggleMarkdownTaskResult, String> {
    let target = check_grant(&grants, &path)?;
    let tx_opt = state.sender().ok();
    let (result, updated_ws_root) = tauri::async_runtime::spawn_blocking(move || {
        let canon = crate::workspace::normalize_components(&canonicalize_lossy(&target));
        let (res, meta_opt) =
            toggle_markdown_task_on_disk(&canon, line, expected_checked, &expected_line_hash)?;
        let mut workspace_root_opt: Option<String> = None;
        if res.updated {
            if let (Some(tx), Some((mtime, size))) = (tx_opt, meta_opt) {
                let path_key = normalize_path_key(&canon);
                let (reply_tx, reply_rx) = mpsc::channel();
                if tx
                    .send(DbMessage::MdIndexUpdateToggledTask {
                        path_key,
                        line,
                        checked: res.checked,
                        new_line_hash: res.new_line_hash.clone(),
                        new_mtime: mtime,
                        new_size: size,
                        reply: reply_tx,
                    })
                    .is_ok()
                {
                    if let Ok(Ok(ws_opt)) = reply_rx.recv() {
                        workspace_root_opt = ws_opt;
                    }
                }
            }
        }
        Ok::<(ToggleMarkdownTaskResult, Option<String>), String>((res, workspace_root_opt))
    })
    .await
    .map_err(|e| format!("toggle_markdown_task task: {e}"))??;

    if result.updated {
        let _ = app.emit(
            EVENT_MD_INDEX_UPDATED,
            serde_json::json!({ "workspaceRoot": updated_ws_root.unwrap_or_default() }),
        );
    }
    Ok(result)
}
