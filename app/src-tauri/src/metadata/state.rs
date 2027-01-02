//! `MetadataState` lifecycle, channel senders, and watcher/background helper methods.

#[cfg(test)]
use super::commands::{filter_authorized_existing_pdfs, index_epub_document_with_sender};
#[cfg(test)]
use super::epub_search::EpubSearchResponse;
use super::md_index::{
    build_indexed_file_write, is_indexable_workspace_rel_path, is_markdown_path,
    normalize_path_key, relative_posix_path, IndexedFileWrite, WorkspaceCatalog,
    MAX_INDEX_FILE_BYTES,
};
#[cfg(test)]
use super::pdf_search::{
    validate_pdf_pages, PdfSearchOptions, PdfSearchResponse, PdfTextPageInput,
};
use super::schema::{Migration, MIGRATIONS};
#[cfg(test)]
use super::types::{
    AnnotationRecord, AnnotationUpsertInput, MAX_PAGE_NUMBER, MAX_READING_STATE_BYTES,
};
use super::types::{
    Backend, DbMessage, DocumentResolution, DocumentUpdatedEvent, MdFileMetaMap, DB_FILE_NAME,
};
use super::validation::hash_open_file;
#[cfg(test)]
use super::validation::{validate_annotation_id, validate_annotation_input, validate_doc_id};
use super::worker::db_worker_entry;
use crate::canonicalize_lossy;
#[cfg(test)]
use crate::Grants;
#[cfg(test)]
use serde_json::Value;
use std::collections::HashSet;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::UNIX_EPOCH;

pub struct MetadataState {
    pub(super) backend: Mutex<Backend>,
    pub(super) worker: Mutex<Option<JoinHandle<()>>>,
    pub(super) search_generation: Arc<AtomicU64>,
    pub(super) epub_search_generation: Arc<AtomicU64>,
    pub(super) epub_indexing: Arc<Mutex<HashSet<String>>>,
}

impl MetadataState {
    /// Starts the dedicated `metadata-db` worker thread immediately and returns
    /// without blocking the caller; opening `<app_data_dir>/metadata.sqlite`
    /// and running any pending migrations happen inside the worker thread.
    /// Commands sent while migrations are in progress queue in the channel and
    /// run once ready (or receive `metadata unavailable: ...` if open/migration
    /// fails).
    pub fn open(app_data_dir: PathBuf) -> Self {
        Self::open_with_migrations(app_data_dir, MIGRATIONS)
    }

    pub(crate) fn open_with_migrations(app_data_dir: PathBuf, migrations: &[Migration]) -> Self {
        let db_path = app_data_dir.join(DB_FILE_NAME);
        let migrations = migrations.to_vec();
        let (tx, rx) = mpsc::channel::<DbMessage>();
        let search_generation = Arc::new(AtomicU64::new(0));
        let epub_search_generation = Arc::new(AtomicU64::new(0));
        let epub_indexing = Arc::new(Mutex::new(HashSet::new()));
        let handle = std::thread::Builder::new()
            .name("metadata-db".to_string())
            .spawn(move || db_worker_entry(db_path, migrations, rx));
        match handle {
            Ok(h) => MetadataState {
                backend: Mutex::new(Backend::Ready(tx)),
                worker: Mutex::new(Some(h)),
                search_generation,
                epub_search_generation,
                epub_indexing,
            },
            Err(err) => {
                let msg = format!("spawn metadata worker thread: {err}");
                eprintln!("[metadata] database unavailable: {msg}");
                MetadataState {
                    backend: Mutex::new(Backend::Unavailable(msg)),
                    worker: Mutex::new(None),
                    search_generation,
                    epub_search_generation,
                    epub_indexing,
                }
            }
        }
    }

    pub(super) fn next_search_generation(&self) -> (u64, Arc<AtomicU64>) {
        let gen = self.search_generation.fetch_add(1, Ordering::SeqCst) + 1;
        (gen, Arc::clone(&self.search_generation))
    }

    pub(super) fn next_epub_search_generation(&self) -> (u64, Arc<AtomicU64>) {
        let gen = self.epub_search_generation.fetch_add(1, Ordering::SeqCst) + 1;
        (gen, Arc::clone(&self.epub_search_generation))
    }

    pub(super) fn sender(&self) -> Result<Sender<DbMessage>, String> {
        let guard = self.backend.lock().unwrap();
        match &*guard {
            Backend::Ready(tx) => Ok(tx.clone()),
            Backend::Unavailable(reason) => Err(format!("metadata unavailable: {reason}")),
        }
    }

    /// Background single-file refresh invoked by the workspace `notify` debounce
    /// pump (ADR 0017 §2.2, Issue #176). Returns `Ok(true)` when the derived index
    /// changed.
    pub(crate) fn refresh_markdown_file_for_watcher(
        &self,
        workspace_root: &Path,
        file_path: &Path,
    ) -> Result<bool, String> {
        let tx = self.sender()?;
        refresh_markdown_file_with_sender(&tx, workspace_root, file_path)
    }

    /// Waits for background open/migration on the worker thread to finish and
    /// reports whether the database is available.
    #[cfg(test)]
    pub(crate) fn is_available(&self) -> bool {
        let Ok(tx) = self.sender() else {
            return false;
        };
        let (reply_tx, reply_rx) = mpsc::channel();
        if tx.send(DbMessage::Ping { reply: reply_tx }).is_err() {
            return false;
        }
        matches!(reply_rx.recv(), Ok(Ok(())))
    }

    /// Synchronously resolves a granted path by `(path, kind)` on the DB thread
    /// without computing its content hash.
    #[cfg(test)]
    pub(crate) fn resolve_by_path_sync(
        &self,
        path: String,
        kind: String,
        size: i64,
        mtime_ms: i64,
    ) -> Result<DocumentResolution, String> {
        let tx = self.sender()?;
        send_resolve_by_path(&tx, path, kind, size, mtime_ms)
    }

    /// Synchronously reconciles a pre-opened file handle's hash against the DB.
    #[cfg(test)]
    pub(crate) fn reconcile_open_file_sync(
        &self,
        provisional_id: String,
        canon_path: &Path,
        kind: String,
        file: File,
    ) -> Result<DocumentUpdatedEvent, String> {
        let tx = self.sender()?;
        reconcile_open_file_with_sender(&tx, provisional_id, canon_path, kind, file)
    }

    /// Runs the same conditional hash reconciliation used by the production
    /// resolve command. `None` means the cheap metadata check proved the hash
    /// is current, so no hash was computed and no update event should be sent.
    #[cfg(test)]
    pub(crate) fn reconcile_hash_if_needed_sync(
        &self,
        resolution: &DocumentResolution,
        canon_path: &Path,
        kind: String,
        file: Option<File>,
    ) -> Result<Option<DocumentUpdatedEvent>, String> {
        let tx = self.sender()?;
        reconcile_hash_if_needed_with_sender(&tx, resolution, canon_path, kind, file)
    }

    #[cfg(test)]
    pub(crate) fn reading_state_get_sync(
        &self,
        document_id: String,
    ) -> Result<Option<Value>, String> {
        validate_doc_id(&document_id)?;
        let tx = self.sender()?;
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::ReadingStateGet {
            document_id,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    }

    #[cfg(test)]
    pub(crate) fn reading_state_set_sync(
        &self,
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
        let tx = self.sender()?;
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
    }

    #[cfg(test)]
    pub(crate) fn annotations_list_sync(
        &self,
        document_id: String,
    ) -> Result<Vec<AnnotationRecord>, String> {
        validate_doc_id(&document_id)?;
        let tx = self.sender()?;
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::AnnotationsList {
            document_id,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    }

    #[cfg(test)]
    pub(crate) fn annotation_upsert_sync(
        &self,
        input: AnnotationUpsertInput,
    ) -> Result<AnnotationRecord, String> {
        let annotation = validate_annotation_input(input)?;
        let tx = self.sender()?;
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::AnnotationUpsert {
            annotation,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    }

    #[cfg(test)]
    pub(crate) fn annotation_delete_sync(&self, id: String) -> Result<(), String> {
        validate_annotation_id(&id)?;
        let tx = self.sender()?;
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::AnnotationDelete {
            id,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    }

    #[cfg(test)]
    pub(crate) fn pdf_text_status_sync(&self, document_id: String) -> Result<Vec<i64>, String> {
        validate_doc_id(&document_id)?;
        let tx = self.sender()?;
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::PdfTextStatus {
            document_id,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    }

    #[cfg(test)]
    pub(crate) fn pdf_text_upsert_batch_sync(
        &self,
        document_id: String,
        pages: Vec<PdfTextPageInput>,
    ) -> Result<(), String> {
        validate_doc_id(&document_id)?;
        validate_pdf_pages(&pages, MAX_PAGE_NUMBER)?;
        let tx = self.sender()?;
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
    }

    #[cfg(test)]
    pub(crate) fn search_pdf_sync(
        &self,
        grants: &Grants,
        query: String,
        options: PdfSearchOptions,
    ) -> Result<PdfSearchResponse, String> {
        let (generation, latest_generation) = self.next_search_generation();
        if options.regex {
            return Ok(PdfSearchResponse {
                results: Vec::new(),
                truncated: false,
                regex_skipped: true,
                notice: Some("regex search does not include PDF".to_string()),
            });
        }
        let tx = self.sender()?;
        let (list_tx, list_rx) = mpsc::channel();
        tx.send(DbMessage::ListPdfDocuments { reply: list_tx })
            .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        let pdf_docs = list_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())??;
        let allowed_document_ids = filter_authorized_existing_pdfs(grants, pdf_docs);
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
    }

    #[cfg(test)]
    pub(crate) fn epub_text_status_sync(&self, document_id: String) -> Result<Vec<i64>, String> {
        validate_doc_id(&document_id)?;
        let tx = self.sender()?;
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(DbMessage::EpubTextStatus {
            document_id,
            reply: reply_tx,
        })
        .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
    }

    #[cfg(test)]
    pub(crate) fn epub_index_document_sync(
        &self,
        document_id: String,
        canon_path: &Path,
    ) -> Result<usize, String> {
        validate_doc_id(&document_id)?;
        let tx = self.sender()?;
        index_epub_document_with_sender(&tx, &self.epub_indexing, &document_id, canon_path)
    }

    #[cfg(test)]
    pub(crate) fn search_epub_sync(
        &self,
        grants: &Grants,
        query: String,
        options: PdfSearchOptions,
    ) -> Result<EpubSearchResponse, String> {
        let (generation, latest_generation) = self.next_epub_search_generation();
        if options.regex {
            return Ok(EpubSearchResponse {
                results: Vec::new(),
                truncated: false,
                regex_skipped: true,
                notice: Some("regex search does not include EPUB".to_string()),
            });
        }
        let tx = self.sender()?;
        let (list_tx, list_rx) = mpsc::channel();
        tx.send(DbMessage::ListEpubDocuments { reply: list_tx })
            .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
        let epub_docs = list_rx
            .recv()
            .map_err(|_| "metadata unavailable: worker dropped reply".to_string())??;
        let allowed_document_ids = filter_authorized_existing_pdfs(grants, epub_docs);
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
    }
}

impl Drop for MetadataState {
    fn drop(&mut self) {
        if let Ok(guard) = self.backend.lock() {
            if let Backend::Ready(tx) = &*guard {
                let _ = tx.send(DbMessage::Shutdown);
            }
        }
        if let Ok(mut worker) = self.worker.lock() {
            if let Some(handle) = worker.take() {
                let _ = handle.join();
            }
        }
    }
}

pub(super) fn send_resolve_by_path(
    tx: &Sender<DbMessage>,
    path: String,
    kind: String,
    size: i64,
    mtime_ms: i64,
) -> Result<DocumentResolution, String> {
    let (reply_tx, reply_rx) = mpsc::channel();
    tx.send(DbMessage::ResolveByPath {
        path,
        kind,
        size,
        mtime_ms,
        reply: reply_tx,
    })
    .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
    reply_rx
        .recv()
        .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
}

pub(super) fn reconcile_hash_if_needed_with_sender(
    tx: &Sender<DbMessage>,
    resolution: &DocumentResolution,
    canon_path: &Path,
    kind: String,
    file: Option<File>,
) -> Result<Option<DocumentUpdatedEvent>, String> {
    let Some(file) = file else {
        return Ok(None);
    };
    if resolution.content_hash_fresh {
        return Ok(None);
    }
    #[cfg(debug_assertions)]
    eprintln!("[metadata] computing content hash for background reconciliation");
    reconcile_open_file_with_sender(tx, resolution.id.clone(), canon_path, kind, file).map(Some)
}

pub(super) fn reconcile_open_file_with_sender(
    tx: &Sender<DbMessage>,
    provisional_id: String,
    canon_path: &Path,
    kind: String,
    file: File,
) -> Result<DocumentUpdatedEvent, String> {
    let (content_hash, size, mtime_ms) = hash_open_file(file, canon_path)?;
    let path_str = canon_path.to_string_lossy().to_string();
    let (reply_tx, reply_rx) = mpsc::channel();
    tx.send(DbMessage::ReconcileHash {
        provisional_id,
        path: path_str,
        kind,
        content_hash,
        size,
        mtime_ms,
        reply: reply_tx,
    })
    .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
    reply_rx
        .recv()
        .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
}

pub(super) fn read_existing_md_meta_via_sender(
    tx: &Sender<DbMessage>,
    workspace_root: &str,
) -> Result<MdFileMetaMap, String> {
    let (reply_tx, reply_rx) = mpsc::channel();
    tx.send(DbMessage::MdIndexReadExistingMeta {
        workspace_root: workspace_root.to_string(),
        reply: reply_tx,
    })
    .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
    reply_rx
        .recv()
        .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
}

pub(super) fn apply_md_sync_via_sender(
    tx: &Sender<DbMessage>,
    workspace_root: String,
    upserts: Vec<IndexedFileWrite>,
    removals: Vec<String>,
    reresolve_catalog: Option<WorkspaceCatalog>,
) -> Result<(), String> {
    let (reply_tx, reply_rx) = mpsc::channel();
    tx.send(DbMessage::MdIndexApplySync {
        workspace_root,
        upserts,
        removals,
        reresolve_catalog,
        reply: reply_tx,
    })
    .map_err(|_| "metadata unavailable: worker thread stopped".to_string())?;
    reply_rx
        .recv()
        .map_err(|_| "metadata unavailable: worker dropped reply".to_string())?
}

pub(super) fn refresh_markdown_file_with_sender(
    tx: &Sender<DbMessage>,
    workspace_root: &Path,
    file_path: &Path,
) -> Result<bool, String> {
    let ws_canon = crate::workspace::normalize_components(&canonicalize_lossy(workspace_root));
    let file_canon = crate::workspace::normalize_components(&canonicalize_lossy(file_path));
    let ws_key = normalize_path_key(&ws_canon);
    let file_key = normalize_path_key(&file_canon);

    let Some(rel_posix) = relative_posix_path(&ws_key, &file_key) else {
        return Ok(false);
    };
    if !is_indexable_workspace_rel_path(&rel_posix) {
        return Ok(false);
    }

    let existing = read_existing_md_meta_via_sender(tx, &ws_key)?;
    let was_indexed = existing.contains_key(&file_key);

    let disk_meta = if is_markdown_path(&file_canon) {
        std::fs::metadata(&file_canon).ok().and_then(|m| {
            if m.is_file() && m.len() <= MAX_INDEX_FILE_BYTES {
                let mtime = m
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                Some((mtime, m.len() as i64))
            } else {
                None
            }
        })
    } else {
        None
    };

    let mut rel_paths: Vec<String> = existing
        .keys()
        .filter(|k| *k != &file_key)
        .filter_map(|k| relative_posix_path(&ws_key, k))
        .collect();

    if let Some((mtime, size)) = disk_meta {
        if let Some(rel) = relative_posix_path(&ws_key, &file_key) {
            rel_paths.push(rel);
        }
        let catalog = WorkspaceCatalog::from_rel_paths(&rel_paths);
        let item =
            build_indexed_file_write(&ws_key, &file_key, &file_canon, mtime, size, &catalog)?;
        let reresolve = if !was_indexed { Some(catalog) } else { None };
        apply_md_sync_via_sender(tx, ws_key, vec![item], Vec::new(), reresolve)?;
        Ok(true)
    } else if was_indexed {
        let catalog = WorkspaceCatalog::from_rel_paths(&rel_paths);
        apply_md_sync_via_sender(tx, ws_key, Vec::new(), vec![file_key], Some(catalog))?;
        Ok(true)
    } else {
        Ok(false)
    }
}
