//! Local SQLite metadata database (ADR 0005): schema migrations with backup &
//! restore, document identity (path + background SHA-256 reconciliation), and
//! per-document reading state.
//!
//! Only Rust touches `metadata.sqlite` via a single dedicated writer thread in
//! WAL mode. If opening or migrating the database fails, `MetadataState` enters
//! an unavailable state so the application still starts normally and every
//! command returns an explicit error.

pub mod schema;

use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use serde_json::Value;
use sha2::Digest;
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use std::sync::Mutex;
use std::thread::JoinHandle;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{Emitter, State};

use crate::{canonicalize_lossy, canonicalize_strict, check_grant, Grants};
use schema::{open_and_migrate, Migration, MIGRATIONS};

pub const DB_FILE_NAME: &str = "metadata.sqlite";
pub const EVENT_DOCUMENT_UPDATED: &str = "metadata-document-updated";
const MAX_READING_STATE_BYTES: usize = 64 * 1024;
const HASH_BUF_SIZE: usize = 64 * 1024;

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct DocumentResolution {
    pub id: String,
    #[serde(rename = "possiblyOutdated")]
    pub possibly_outdated: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct DocumentUpdatedEvent {
    pub id: String,
    #[serde(rename = "previousId")]
    pub previous_id: String,
    pub path: String,
    #[serde(rename = "possiblyOutdated")]
    pub possibly_outdated: bool,
}

enum DbMessage {
    ResolveByPath {
        path: String,
        kind: String,
        size: i64,
        mtime_ms: i64,
        reply: Sender<Result<DocumentResolution, String>>,
    },
    ReconcileHash {
        provisional_id: String,
        path: String,
        kind: String,
        content_hash: String,
        size: i64,
        mtime_ms: i64,
        reply: Sender<Result<DocumentUpdatedEvent, String>>,
    },
    ReadingStateGet {
        document_id: String,
        reply: Sender<Result<Option<Value>, String>>,
    },
    ReadingStateSet {
        document_id: String,
        state_json: String,
        reply: Sender<Result<(), String>>,
    },
    #[cfg(test)]
    Ping {
        reply: Sender<Result<(), String>>,
    },
    Shutdown,
}

enum Backend {
    Ready(Sender<DbMessage>),
    Unavailable(String),
}

pub struct MetadataState {
    backend: Mutex<Backend>,
    worker: Mutex<Option<JoinHandle<()>>>,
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
        let handle = std::thread::Builder::new()
            .name("metadata-db".to_string())
            .spawn(move || db_worker_entry(db_path, migrations, rx));
        match handle {
            Ok(h) => MetadataState {
                backend: Mutex::new(Backend::Ready(tx)),
                worker: Mutex::new(Some(h)),
            },
            Err(err) => {
                let msg = format!("spawn metadata worker thread: {err}");
                eprintln!("[metadata] database unavailable: {msg}");
                MetadataState {
                    backend: Mutex::new(Backend::Unavailable(msg)),
                    worker: Mutex::new(None),
                }
            }
        }
    }

    fn sender(&self) -> Result<Sender<DbMessage>, String> {
        let guard = self.backend.lock().unwrap();
        match &*guard {
            Backend::Ready(tx) => Ok(tx.clone()),
            Backend::Unavailable(reason) => Err(format!("metadata unavailable: {reason}")),
        }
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

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn new_doc_id() -> String {
    let mut buf = [0u8; 16];
    getrandom::fill(&mut buf).expect("getrandom failed");
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

fn validate_doc_id(id: &str) -> Result<(), String> {
    if !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err("invalid document id".to_string())
    }
}

fn validate_kind(kind: &str) -> Result<(), String> {
    if !kind.is_empty()
        && kind.len() <= 32
        && kind
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        Ok(())
    } else {
        Err("invalid document kind".to_string())
    }
}

fn meta_size_mtime(meta: &std::fs::Metadata) -> (i64, i64) {
    let size = i64::try_from(meta.len()).unwrap_or(i64::MAX);
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    (size, mtime_ms)
}

/// Opens the already-authorized path once (when hashing is needed) so the
/// background hash task operates on the opened handle rather than reopening
/// by path later (eliminating the symlink TOCTOU window).
fn open_granted_for_metadata(canon: &Path, open_for_hash: bool) -> (i64, i64, Option<File>) {
    if open_for_hash {
        match File::open(canon) {
            Ok(file) => {
                let (size, mtime_ms) = file
                    .metadata()
                    .map(|m| meta_size_mtime(&m))
                    .unwrap_or((0, 0));
                (size, mtime_ms, Some(file))
            }
            Err(_) => (0, 0, None),
        }
    } else {
        match std::fs::metadata(canon) {
            Ok(meta) => {
                let (size, mtime_ms) = meta_size_mtime(&meta);
                (size, mtime_ms, None)
            }
            Err(_) => (0, 0, None),
        }
    }
}

/// Computes SHA-256 from an already-open file handle using streaming buffered
/// I/O so large PDFs never load entirely into RAM and the path is never
/// reopened.
fn hash_open_file(file: File, label: &Path) -> Result<(String, i64, i64), String> {
    let meta = file
        .metadata()
        .map_err(|e| format!("stat {}: {e}", label.display()))?;
    let (_, mtime_ms) = meta_size_mtime(&meta);

    let mut reader = BufReader::with_capacity(HASH_BUF_SIZE, file);
    let mut hasher = sha2::Sha256::new();
    let mut buf = vec![0u8; HASH_BUF_SIZE];
    let mut total: u64 = 0;
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("read {}: {e}", label.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total = total.saturating_add(n as u64);
    }
    let size = i64::try_from(total).unwrap_or(i64::MAX);
    Ok((format!("{:x}", hasher.finalize()), size, mtime_ms))
}

fn send_resolve_by_path(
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

fn reconcile_open_file_with_sender(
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

fn db_worker_entry(db_path: PathBuf, migrations: Vec<Migration>, rx: mpsc::Receiver<DbMessage>) {
    match open_and_migrate(&db_path, &migrations) {
        Ok(conn) => db_worker_loop(conn, rx),
        Err(err) => {
            eprintln!("[metadata] database unavailable: {err}");
            let msg = format!("metadata unavailable: {err}");
            db_unavailable_loop(&msg, rx);
        }
    }
}

fn db_unavailable_loop(err: &str, rx: mpsc::Receiver<DbMessage>) {
    while let Ok(msg) = rx.recv() {
        match msg {
            DbMessage::ResolveByPath { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::ReconcileHash { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::ReadingStateGet { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::ReadingStateSet { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            #[cfg(test)]
            DbMessage::Ping { reply } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::Shutdown => break,
        }
    }
}

fn db_worker_loop(mut conn: Connection, rx: mpsc::Receiver<DbMessage>) {
    while let Ok(msg) = rx.recv() {
        match msg {
            DbMessage::ResolveByPath {
                path,
                kind,
                size,
                mtime_ms,
                reply,
            } => {
                let res = handle_resolve_by_path(&mut conn, &path, &kind, size, mtime_ms);
                let _ = reply.send(res);
            }
            DbMessage::ReconcileHash {
                provisional_id,
                path,
                kind,
                content_hash,
                size,
                mtime_ms,
                reply,
            } => {
                let res = handle_reconcile_hash(
                    &mut conn,
                    &provisional_id,
                    &path,
                    &kind,
                    &content_hash,
                    size,
                    mtime_ms,
                );
                let _ = reply.send(res);
            }
            DbMessage::ReadingStateGet { document_id, reply } => {
                let res = handle_reading_state_get(&conn, &document_id);
                let _ = reply.send(res);
            }
            DbMessage::ReadingStateSet {
                document_id,
                state_json,
                reply,
            } => {
                let res = handle_reading_state_set(&conn, &document_id, &state_json);
                let _ = reply.send(res);
            }
            #[cfg(test)]
            DbMessage::Ping { reply } => {
                let _ = reply.send(Ok(()));
            }
            DbMessage::Shutdown => break,
        }
    }
    let _ = conn.execute_batch("PRAGMA wal_checkpoint(PASSIVE);");
}

fn handle_resolve_by_path(
    conn: &mut Connection,
    path: &str,
    kind: &str,
    size: i64,
    mtime_ms: i64,
) -> Result<DocumentResolution, String> {
    let now = now_ms();
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("begin resolve_by_path: {e}"))?;

    let existing: Option<String> = tx
        .query_row(
            "SELECT id FROM documents WHERE path = ?1 AND kind = ?2 ORDER BY last_opened_at DESC LIMIT 1",
            (path, kind),
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("query document by path: {e}"))?;

    let id = if let Some(id) = existing {
        tx.execute(
            "UPDATE documents SET last_opened_at = ?1 WHERE id = ?2",
            (now, &id),
        )
        .map_err(|e| format!("update document last_opened_at: {e}"))?;
        id
    } else {
        let id = new_doc_id();
        tx.execute(
            "INSERT INTO documents (id, content_hash, path, kind, size, mtime, last_opened_at)
             VALUES (?1, NULL, ?2, ?3, ?4, ?5, ?6)",
            (&id, path, kind, size, mtime_ms, now),
        )
        .map_err(|e| format!("insert document: {e}"))?;
        id
    };

    tx.commit()
        .map_err(|e| format!("commit resolve_by_path: {e}"))?;

    Ok(DocumentResolution {
        id,
        possibly_outdated: false,
    })
}

fn handle_reconcile_hash(
    conn: &mut Connection,
    provisional_id: &str,
    path: &str,
    kind: &str,
    content_hash: &str,
    size: i64,
    mtime_ms: i64,
) -> Result<DocumentUpdatedEvent, String> {
    let now = now_ms();
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("begin reconcile_hash: {e}"))?;

    let hash_match: Option<(String, String)> = tx
        .query_row(
            "SELECT id, path FROM documents WHERE content_hash = ?1 AND kind = ?2 ORDER BY last_opened_at DESC LIMIT 1",
            (content_hash, kind),
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|e| format!("query document by hash: {e}"))?;

    let event = if let Some((matched_id, existing_path)) = hash_match {
        // Update stored path only if it matches or the previous path no longer
        // exists on disk (file was moved/renamed). When the original path still
        // exists, treat this as a duplicate copy: reuse the record without
        // flipping `path` back and forth between copies.
        let update_path = existing_path == path || !Path::new(&existing_path).exists();
        if update_path {
            tx.execute(
                "UPDATE documents SET path = ?1, size = ?2, mtime = ?3, last_opened_at = ?4 WHERE id = ?5",
                (path, size, mtime_ms, now, &matched_id),
            )
            .map_err(|e| format!("update hash-matched document: {e}"))?;
        } else {
            tx.execute(
                "UPDATE documents SET last_opened_at = ?1 WHERE id = ?2",
                (now, &matched_id),
            )
            .map_err(|e| format!("touch hash-matched document: {e}"))?;
        }

        if matched_id != provisional_id {
            // If `provisional_id` was an unhashed placeholder row created on
            // first open of the moved/renamed path, preserve any reading state
            // written during the hashing window (if the matched doc had none)
            // and remove the placeholder so we don't leak orphan rows.
            let prov_hash: Option<Option<String>> = tx
                .query_row(
                    "SELECT content_hash FROM documents WHERE id = ?1",
                    [provisional_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| format!("query provisional document: {e}"))?;
            if matches!(prov_hash, Some(None)) {
                tx.execute(
                    "INSERT OR IGNORE INTO reading_state (document_id, state_json, updated_at)
                     SELECT ?1, state_json, updated_at FROM reading_state WHERE document_id = ?2",
                    (&matched_id, provisional_id),
                )
                .map_err(|e| format!("migrate provisional reading_state: {e}"))?;
                tx.execute("DELETE FROM documents WHERE id = ?1", [provisional_id])
                    .map_err(|e| format!("delete provisional document: {e}"))?;
            }
        }

        DocumentUpdatedEvent {
            id: matched_id,
            previous_id: provisional_id.to_string(),
            path: path.to_string(),
            possibly_outdated: false,
        }
    } else {
        // No record matches this hash. Check whether the path-matched record
        // previously held a different content hash.
        let existing_hash: Option<Option<String>> = tx
            .query_row(
                "SELECT content_hash FROM documents WHERE id = ?1",
                [provisional_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("query existing hash: {e}"))?;

        let possibly_outdated =
            matches!(existing_hash, Some(Some(ref prev)) if prev != content_hash);

        if existing_hash.is_some() {
            tx.execute(
                "UPDATE documents SET content_hash = ?1, size = ?2, mtime = ?3, last_opened_at = ?4 WHERE id = ?5",
                (content_hash, size, mtime_ms, now, provisional_id),
            )
            .map_err(|e| format!("update document hash: {e}"))?;
        } else {
            tx.execute(
                "INSERT INTO documents (id, content_hash, path, kind, size, mtime, last_opened_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                (
                    provisional_id,
                    content_hash,
                    path,
                    kind,
                    size,
                    mtime_ms,
                    now,
                ),
            )
            .map_err(|e| format!("insert hashed document: {e}"))?;
        }

        DocumentUpdatedEvent {
            id: provisional_id.to_string(),
            previous_id: provisional_id.to_string(),
            path: path.to_string(),
            possibly_outdated,
        }
    };

    tx.commit()
        .map_err(|e| format!("commit reconcile_hash: {e}"))?;

    Ok(event)
}

fn handle_reading_state_get(conn: &Connection, document_id: &str) -> Result<Option<Value>, String> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT state_json FROM reading_state WHERE document_id = ?1",
            [document_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("read reading_state: {e}"))?;
    match raw {
        Some(s) => {
            let val: Value =
                serde_json::from_str(&s).map_err(|e| format!("parse reading_state json: {e}"))?;
            Ok(Some(val))
        }
        None => Ok(None),
    }
}

fn handle_reading_state_set(
    conn: &Connection,
    document_id: &str,
    state_json: &str,
) -> Result<(), String> {
    let now = now_ms();
    conn.execute(
        "INSERT INTO reading_state (document_id, state_json, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(document_id) DO UPDATE SET
             state_json = excluded.state_json,
             updated_at = excluded.updated_at",
        (document_id, state_json, now),
    )
    .map_err(|e| format!("write reading_state: {e}"))?;
    Ok(())
}

/// Checks path grant, opens the file handle once (for non-markdown kinds),
/// and resolves the path immediately without hashing.
#[cfg(test)]
fn resolve_document_checked(
    state: &MetadataState,
    grants: &Grants,
    path: &str,
    kind: &str,
) -> Result<(DocumentResolution, PathBuf, Option<File>), String> {
    let checked = check_grant(grants, path)?;
    validate_kind(kind)?;
    let canon = canonicalize_strict(&checked).unwrap_or_else(|| canonicalize_lossy(&checked));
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

    let canon = canonicalize_strict(&checked).unwrap_or_else(|| canonicalize_lossy(&checked));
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
        let provisional_id = resolution.id.clone();
        tauri::async_runtime::spawn(async move {
            let result = tauri::async_runtime::spawn_blocking(move || {
                reconcile_open_file_with_sender(&tx, provisional_id, &canon, kind, file)
            })
            .await;
            match result {
                Ok(Ok(event)) => {
                    let _ = app.emit(EVENT_DOCUMENT_UPDATED, &event);
                }
                Ok(Err(e)) => {
                    eprintln!("[metadata] background hash reconcile skipped: {e}");
                }
                Err(e) => {
                    eprintln!("[metadata] background hash task failed: {e}");
                }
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

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Transaction;
    use serde_json::json;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(0);

    fn testdir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "wb-metadata-test-{tag}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn first_launch_creates_v1_schema_wal_and_fts5_and_relaunch_skips_migration() {
        let dir = testdir("init");
        {
            let st = MetadataState::open(dir.clone());
            assert!(st.is_available());
            let db_path = dir.join(DB_FILE_NAME);
            assert!(db_path.exists(), "metadata.sqlite must be created");
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = std::fs::metadata(&db_path).unwrap().permissions().mode() & 0o777;
                assert_eq!(mode, 0o600, "metadata.sqlite must be 0600");
            }
            // Fresh install must not leave an empty bak-v0 file behind.
            assert!(!schema::backup_path(&db_path, 0).exists());
        }

        // Inspect SQLite directly: WAL mode, schema_version = 1, all v1 tables + FTS5.
        {
            let conn = Connection::open(dir.join(DB_FILE_NAME)).unwrap();
            let mode: String = conn
                .query_row("PRAGMA journal_mode;", [], |r| r.get(0))
                .unwrap();
            assert_eq!(mode.to_ascii_lowercase(), "wal");

            let ver: i64 = conn
                .query_row("SELECT version FROM schema_version", [], |r| r.get(0))
                .unwrap();
            assert_eq!(ver, 1);

            for table in [
                "documents",
                "annotations",
                "reading_state",
                "bookmarks",
                "pdf_text",
                "pdf_text_fts",
                "schema_version",
            ] {
                let exists: bool = conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
                        [table],
                        |r| r.get(0),
                    )
                    .unwrap();
                assert!(exists, "expected table {table}");
            }

            // Verify FTS5 virtual table + triggers work end-to-end.
            conn.execute("PRAGMA foreign_keys = ON;", []).unwrap();
            conn.execute(
                "INSERT INTO documents (id, content_hash, path, kind, size, mtime, last_opened_at)
                 VALUES ('aa11', 'h1', '/tmp/a.pdf', 'pdf', 10, 1, 1)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO pdf_text (document_id, page_index, text)
                 VALUES ('aa11', 0, 'quantum entanglement workbench')",
                [],
            )
            .unwrap();
            let hits: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM pdf_text_fts WHERE pdf_text_fts MATCH 'entanglement'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(hits, 1, "FTS5 trigger must index inserted pdf_text");

            // Cascading delete on documents must also remove the FTS5 entry.
            conn.execute("DELETE FROM documents WHERE id = 'aa11'", [])
                .unwrap();
            let hits_after: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM pdf_text_fts WHERE pdf_text_fts MATCH 'entanglement'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(hits_after, 0, "FTS5 delete trigger must keep index clean");
        }

        // Second launch with a poisoned v1 migration proves v1 is NOT re-run.
        fn panic_if_rerun(_tx: &Transaction<'_>) -> Result<(), String> {
            Err("v1 migration must not re-run on existing v1 db".to_string())
        }
        let relaunch_migrations = [Migration {
            version: 1,
            name: "poison_v1",
            up: panic_if_rerun,
        }];
        let st2 = MetadataState::open_with_migrations(dir.clone(), &relaunch_migrations);
        assert!(st2.is_available(), "relaunch must not re-run v1 migration");
        drop(st2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn failed_migration_restores_backup_and_marks_unavailable_without_crashing() {
        let dir = testdir("migfail");
        let doc_id: String;
        {
            let st = MetadataState::open(dir.clone());
            assert!(st.is_available());
            let res = st
                .resolve_by_path_sync("/ws/book.pdf".into(), "pdf".into(), 100, 10)
                .unwrap();
            doc_id = res.id;
            st.reading_state_set_sync(doc_id.clone(), json!({ "page": 7, "zoom": 1.25 }))
                .unwrap();
        }

        fn ok_v2(tx: &Transaction<'_>) -> Result<(), String> {
            tx.execute_batch("CREATE TABLE temp_v2 (x INTEGER);")
                .map_err(|e| e.to_string())
        }
        fn failing_v3(tx: &Transaction<'_>) -> Result<(), String> {
            // Mutate schema before failing to prove backup restoration undoes
            // both earlier committed steps (v2) and partial work.
            tx.execute_batch("ALTER TABLE documents ADD COLUMN broken TEXT;")
                .map_err(|e| e.to_string())?;
            Err("injected migration failure".to_string())
        }

        let bad_migrations = [
            Migration {
                version: 1,
                name: "initial_v1",
                up: MIGRATIONS[0].up,
            },
            Migration {
                version: 2,
                name: "ok_v2",
                up: ok_v2,
            },
            Migration {
                version: 3,
                name: "failing_v3",
                up: failing_v3,
            },
        ];

        // Opening with failing migrations must not panic; state becomes unavailable.
        let failed_state = MetadataState::open_with_migrations(dir.clone(), &bad_migrations);
        assert!(!failed_state.is_available());

        let backup = schema::backup_path(&dir.join(DB_FILE_NAME), 1);
        assert!(backup.exists(), "metadata.sqlite.bak-v1 must exist");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&backup).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "backup must be 0600");
        }
        // Backup itself must be a complete, readable v1 snapshot (including WAL data).
        {
            let bak_conn = Connection::open(&backup).unwrap();
            let bak_state: String = bak_conn
                .query_row(
                    "SELECT state_json FROM reading_state WHERE document_id = ?1",
                    [&doc_id],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&bak_state).unwrap(),
                json!({ "page": 7, "zoom": 1.25 })
            );
        }

        let err = failed_state
            .reading_state_get_sync(doc_id.clone())
            .unwrap_err();
        assert!(
            err.contains("unavailable"),
            "command must return unavailable error, got: {err}"
        );
        let err_set = failed_state
            .reading_state_set_sync(doc_id.clone(), json!({ "page": 8 }))
            .unwrap_err();
        assert!(err_set.contains("unavailable"));
        drop(failed_state);

        // Re-opening with normal v1 migrations must see the restored v1 DB intact.
        let recovered = MetadataState::open(dir.clone());
        assert!(recovered.is_available());
        let saved = recovered
            .reading_state_get_sync(doc_id)
            .unwrap()
            .expect("reading_state must survive failed upgrade via backup restore");
        assert_eq!(saved, json!({ "page": 7, "zoom": 1.25 }));

        // Verify v2's `temp_v2` table was completely rolled back by backup restore.
        drop(recovered);
        let conn = Connection::open(dir.join(DB_FILE_NAME)).unwrap();
        let has_v2_table: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'temp_v2')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!has_v2_table, "backup restore must undo v2 table");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn move_and_rename_recover_document_by_hash() {
        let dbdir = testdir("move-db");
        let ws = testdir("move-ws");
        let grants = Grants::new();
        grants.grant(&ws);

        let orig = ws.join("paper.pdf");
        std::fs::write(&orig, b"%PDF-1.7 identical content bytes").unwrap();

        let st = MetadataState::open(dbdir.clone());
        // 1. First open at original path.
        let (r1, canon1, f1) =
            resolve_document_checked(&st, &grants, orig.to_str().unwrap(), "pdf").unwrap();
        assert!(!r1.possibly_outdated);
        let ev1 = st
            .reconcile_open_file_sync(r1.id.clone(), &canon1, "pdf".into(), f1.unwrap())
            .unwrap();
        assert_eq!(ev1.id, r1.id);
        assert!(!ev1.possibly_outdated);

        st.reading_state_set_sync(r1.id.clone(), json!({ "page": 14, "scrollY": 320 }))
            .unwrap();

        // 2. Move & rename the file into a subdirectory.
        let sub = ws.join("archive");
        std::fs::create_dir_all(&sub).unwrap();
        let moved = sub.join("renamed-paper.pdf");
        std::fs::rename(&orig, &moved).unwrap();

        // 3. Open at new path: Phase 1 returns provisional id immediately,
        //    Phase 2 matches original hash, updates path, deletes provisional.
        let (r2, canon2, f2) =
            resolve_document_checked(&st, &grants, moved.to_str().unwrap(), "pdf").unwrap();
        assert_ne!(r2.id, r1.id, "unseen path gets a provisional id first");
        assert!(!r2.possibly_outdated);

        let ev2 = st
            .reconcile_open_file_sync(r2.id.clone(), &canon2, "pdf".into(), f2.unwrap())
            .unwrap();
        assert_eq!(
            ev2.id, r1.id,
            "hash reconciliation must recover original id"
        );
        assert_eq!(ev2.previous_id, r2.id);
        assert!(!ev2.possibly_outdated);

        // Reading state is still attached to the original record.
        let saved = st.reading_state_get_sync(ev2.id.clone()).unwrap();
        assert_eq!(saved, Some(json!({ "page": 14, "scrollY": 320 })));

        // 4. Subsequent open at the new path finds the original id directly in Phase 1.
        let (r3, _, _) =
            resolve_document_checked(&st, &grants, moved.to_str().unwrap(), "pdf").unwrap();
        assert_eq!(r3.id, r1.id);

        drop(st);
        let _ = std::fs::remove_dir_all(&dbdir);
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn content_change_at_same_path_flags_possibly_outdated_and_saves_new_hash() {
        let dbdir = testdir("changed-db");
        let ws = testdir("changed-ws");
        let grants = Grants::new();
        grants.grant(&ws);

        let file = ws.join("spec.pdf");
        std::fs::write(&file, b"%PDF-1.7 version one").unwrap();

        let st = MetadataState::open(dbdir.clone());
        let (r1, canon1, f1) =
            resolve_document_checked(&st, &grants, file.to_str().unwrap(), "pdf").unwrap();
        let ev1 = st
            .reconcile_open_file_sync(r1.id.clone(), &canon1, "pdf".into(), f1.unwrap())
            .unwrap();
        assert!(!ev1.possibly_outdated);

        // Overwrite the same path with different content.
        std::fs::write(&file, b"%PDF-1.7 version two revised").unwrap();
        let (r2, canon2, f2) =
            resolve_document_checked(&st, &grants, file.to_str().unwrap(), "pdf").unwrap();
        assert_eq!(r2.id, r1.id);
        let ev2 = st
            .reconcile_open_file_sync(r2.id.clone(), &canon2, "pdf".into(), f2.unwrap())
            .unwrap();
        assert_eq!(ev2.id, r1.id);
        assert!(
            ev2.possibly_outdated,
            "different hash at same path must set possiblyOutdated = true"
        );

        // Opening again without further modification must NOT flag outdated
        // because the new hash was saved.
        let (r3, canon3, f3) =
            resolve_document_checked(&st, &grants, file.to_str().unwrap(), "pdf").unwrap();
        let ev3 = st
            .reconcile_open_file_sync(r3.id, &canon3, "pdf".into(), f3.unwrap())
            .unwrap();
        assert_eq!(ev3.id, r1.id);
        assert!(
            !ev3.possibly_outdated,
            "new hash must be persisted so next open is clean"
        );

        drop(st);
        let _ = std::fs::remove_dir_all(&dbdir);
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn ungranted_path_is_rejected() {
        let dbdir = testdir("ungranted-db");
        let ws = testdir("ungranted-ws");
        let file = ws.join("secret.pdf");
        std::fs::write(&file, b"%PDF-1.7 secret").unwrap();

        let grants = Grants::new();
        let st = MetadataState::open(dbdir.clone());
        let err =
            resolve_document_checked(&st, &grants, file.to_str().unwrap(), "pdf").unwrap_err();
        assert!(
            err.contains("access denied"),
            "ungranted path must fail with access denied, got: {err}"
        );

        drop(st);
        let _ = std::fs::remove_dir_all(&dbdir);
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn reading_state_roundtrip_and_overwrite() {
        let dbdir = testdir("rs-db");
        let st = MetadataState::open(dbdir.clone());
        let doc = st
            .resolve_by_path_sync("/ws/notes.pdf".into(), "pdf".into(), 42, 1000)
            .unwrap();

        assert_eq!(st.reading_state_get_sync(doc.id.clone()).unwrap(), None);

        let first = json!({ "page": 3, "zoom": 1.0, "scrollY": 120.5 });
        st.reading_state_set_sync(doc.id.clone(), first.clone())
            .unwrap();
        assert_eq!(
            st.reading_state_get_sync(doc.id.clone()).unwrap(),
            Some(first)
        );

        let second = json!({ "page": 9, "zoom": 1.5, "scrollY": 0 });
        st.reading_state_set_sync(doc.id.clone(), second.clone())
            .unwrap();
        assert_eq!(
            st.reading_state_get_sync(doc.id.clone()).unwrap(),
            Some(second)
        );

        // Invalid document id is rejected; unknown valid hex id violates FK on set;
        // oversized state payload is rejected.
        assert!(st.reading_state_get_sync("../bad".into()).is_err());
        assert!(st
            .reading_state_set_sync("0123456789abcdef".into(), json!({ "page": 1 }))
            .is_err());
        let huge = json!({ "blob": "x".repeat(MAX_READING_STATE_BYTES + 16) });
        assert!(st.reading_state_set_sync(doc.id, huge).is_err());

        drop(st);
        let _ = std::fs::remove_dir_all(&dbdir);
    }

    #[test]
    fn newer_schema_version_enters_unavailable_without_modifying_db() {
        let dir = testdir("newer");
        {
            let st = MetadataState::open(dir.clone());
            assert!(st.is_available());
        }
        {
            let conn = Connection::open(dir.join(DB_FILE_NAME)).unwrap();
            conn.execute("UPDATE schema_version SET version = 99", [])
                .unwrap();
        }
        let st = MetadataState::open(dir.clone());
        assert!(!st.is_available());
        let err = st
            .resolve_by_path_sync("/ws/a.pdf".into(), "pdf".into(), 1, 1)
            .unwrap_err();
        assert!(err.contains("unavailable") && err.contains("99"));
        drop(st);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn background_hash_uses_opened_handle_not_reopened_path() {
        let dbdir = testdir("toctou-db");
        let ws = testdir("toctou-ws");
        let outside = testdir("toctou-outside");
        let grants = Grants::new();
        grants.grant(&ws);

        let granted_bytes = b"%PDF-1.7 granted original bytes";
        let secret_bytes = b"%PDF-1.7 ungranted outside secret";
        let doc = ws.join("doc.pdf");
        let secret = outside.join("secret.pdf");
        std::fs::write(&doc, granted_bytes).unwrap();
        std::fs::write(&secret, secret_bytes).unwrap();

        let expected_hash = format!("{:x}", sha2::Sha256::digest(granted_bytes));

        let st = MetadataState::open(dbdir.clone());
        // Phase 1 opens the file handle once right after the grant check.
        let (r1, canon1, open_file) =
            resolve_document_checked(&st, &grants, doc.to_str().unwrap(), "pdf").unwrap();
        let open_file = open_file.expect("granted pdf must be opened once");

        // Swap the path on disk BEFORE background hashing runs (symlink to an
        // ungranted file on Unix; replacement file elsewhere).
        std::fs::remove_file(&doc).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&secret, &doc).unwrap();
        #[cfg(not(unix))]
        std::fs::write(&doc, secret_bytes).unwrap();

        // Phase 2 hashes the already-open handle, never reopening `doc`.
        let ev = st
            .reconcile_open_file_sync(r1.id.clone(), &canon1, "pdf".into(), open_file)
            .unwrap();
        assert_eq!(ev.id, r1.id);
        assert!(!ev.possibly_outdated);

        drop(st);
        let conn = Connection::open(dbdir.join(DB_FILE_NAME)).unwrap();
        let stored_hash: String = conn
            .query_row(
                "SELECT content_hash FROM documents WHERE id = ?1",
                [&r1.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            stored_hash, expected_hash,
            "background reconciliation must hash the originally opened handle, not the swapped path"
        );

        let _ = std::fs::remove_dir_all(&dbdir);
        let _ = std::fs::remove_dir_all(&ws);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn concurrent_first_launches_serialize_and_run_v1_once() {
        use std::sync::atomic::AtomicUsize;
        use std::sync::{Arc, Barrier};

        static V1_RUNS: AtomicUsize = AtomicUsize::new(0);
        V1_RUNS.store(0, Ordering::SeqCst);

        fn slow_v1(tx: &Transaction<'_>) -> Result<(), String> {
            V1_RUNS.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(std::time::Duration::from_millis(30));
            (MIGRATIONS[0].up)(tx)
        }

        let dir = testdir("concurrent-v1");
        let n = 8;
        let barrier = Arc::new(Barrier::new(n));
        let mut handles = Vec::with_capacity(n);

        for i in 0..n {
            let dir_c = dir.clone();
            let b = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                let migs = [Migration {
                    version: 1,
                    name: "slow_v1",
                    up: slow_v1,
                }];
                b.wait();
                let st = MetadataState::open_with_migrations(dir_c, &migs);
                assert!(st.is_available(), "launcher {i} must become available");
                let doc = st
                    .resolve_by_path_sync(format!("/ws/doc-{i}.pdf"), "pdf".into(), 10, 1)
                    .unwrap();
                st.reading_state_set_sync(doc.id.clone(), json!({ "page": i }))
                    .unwrap();
                let got = st.reading_state_get_sync(doc.id).unwrap();
                assert_eq!(got, Some(json!({ "page": i })));
            }));
        }

        for h in handles {
            h.join().unwrap();
        }

        assert_eq!(
            V1_RUNS.load(Ordering::SeqCst),
            1,
            "v1 migration must run exactly once across concurrent first launches"
        );
        let conn = Connection::open(dir.join(DB_FILE_NAME)).unwrap();
        let ver: i64 = conn
            .query_row("SELECT version FROM schema_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(ver, 1);
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM documents", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, n as i64);

        drop(conn);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn concurrent_upgrade_serializes_and_runs_v2_once() {
        use std::sync::atomic::AtomicUsize;
        use std::sync::{Arc, Barrier};

        static V2_RUNS: AtomicUsize = AtomicUsize::new(0);
        V2_RUNS.store(0, Ordering::SeqCst);

        fn slow_v2(tx: &Transaction<'_>) -> Result<(), String> {
            V2_RUNS.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(std::time::Duration::from_millis(30));
            tx.execute_batch("CREATE TABLE v2_marker (id INTEGER PRIMARY KEY);")
                .map_err(|e| e.to_string())
        }

        let dir = testdir("concurrent-v2");
        let doc_id: String;
        {
            let st = MetadataState::open(dir.clone());
            assert!(st.is_available());
            let doc = st
                .resolve_by_path_sync("/ws/existing.pdf".into(), "pdf".into(), 50, 2)
                .unwrap();
            doc_id = doc.id;
            st.reading_state_set_sync(doc_id.clone(), json!({ "page": 42 }))
                .unwrap();
        }

        let n = 4;
        let barrier = Arc::new(Barrier::new(n));
        let mut handles = Vec::with_capacity(n);

        for i in 0..n {
            let dir_c = dir.clone();
            let doc_c = doc_id.clone();
            let b = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                let migs = [
                    Migration {
                        version: 1,
                        name: "initial_v1",
                        up: MIGRATIONS[0].up,
                    },
                    Migration {
                        version: 2,
                        name: "slow_v2",
                        up: slow_v2,
                    },
                ];
                b.wait();
                let st = MetadataState::open_with_migrations(dir_c, &migs);
                assert!(st.is_available(), "upgrader {i} must succeed");
                let got = st.reading_state_get_sync(doc_c).unwrap();
                assert_eq!(got, Some(json!({ "page": 42 })));
            }));
        }

        for h in handles {
            h.join().unwrap();
        }

        assert_eq!(
            V2_RUNS.load(Ordering::SeqCst),
            1,
            "v2 migration must run exactly once across concurrent upgrades"
        );
        let backup = schema::backup_path(&dir.join(DB_FILE_NAME), 1);
        assert!(backup.exists(), "pre-upgrade bak-v1 must exist");
        let bak_conn = Connection::open(&backup).unwrap();
        let bak_ver: i64 = bak_conn
            .query_row("SELECT version FROM schema_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(bak_ver, 1);

        drop(bak_conn);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn open_returns_immediately_and_queues_commands_until_migration_completes() {
        use std::sync::{Arc, Barrier, OnceLock};

        type GatePair = (Arc<Barrier>, Arc<Barrier>);
        static OK_GATE: OnceLock<Mutex<Option<GatePair>>> = OnceLock::new();

        fn gated_ok_v1(tx: &Transaction<'_>) -> Result<(), String> {
            let (entered, release) = OK_GATE
                .get()
                .and_then(|m| m.lock().unwrap().take())
                .expect("OK_GATE must be set before opening");
            (MIGRATIONS[0].up)(tx)?;
            // Signal test thread that migration is in flight, then pause until
            // commands have been queued into the worker channel.
            entered.wait();
            release.wait();
            Ok(())
        }

        let entered = Arc::new(Barrier::new(2));
        let release = Arc::new(Barrier::new(2));
        *OK_GATE.get_or_init(|| Mutex::new(None)).lock().unwrap() =
            Some((Arc::clone(&entered), Arc::clone(&release)));

        let dir = testdir("async-open-ok");
        let migs = [Migration {
            version: 1,
            name: "gated_ok_v1",
            up: gated_ok_v1,
        }];

        // If `open_with_migrations` ran migrations synchronously on the caller
        // thread, it would deadlock on `entered.wait()` and never return.
        let st = MetadataState::open_with_migrations(dir.clone(), &migs);

        // Wait until the worker thread is deterministically inside the migration.
        entered.wait();

        // Queue commands into the channel while migration is still blocked.
        let tx = st.sender().unwrap();
        let (resolve_tx, resolve_rx) = mpsc::channel();
        tx.send(DbMessage::ResolveByPath {
            path: "/ws/queued.pdf".into(),
            kind: "pdf".into(),
            size: 123,
            mtime_ms: 456,
            reply: resolve_tx,
        })
        .unwrap();
        assert!(
            resolve_rx.try_recv().is_err(),
            "command must stay queued until migration finishes"
        );

        // Allow migration to commit and enter the command loop.
        release.wait();

        let res = resolve_rx
            .recv()
            .expect("worker must reply after migration")
            .expect("queued resolve must succeed");
        assert!(!res.possibly_outdated);
        st.reading_state_set_sync(res.id.clone(), json!({ "page": 5 }))
            .unwrap();
        assert_eq!(
            st.reading_state_get_sync(res.id).unwrap(),
            Some(json!({ "page": 5 }))
        );

        drop(st);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn queued_commands_receive_unavailable_when_migration_fails() {
        use std::sync::{Arc, Barrier, OnceLock};

        type GatePair = (Arc<Barrier>, Arc<Barrier>);
        static FAIL_GATE: OnceLock<Mutex<Option<GatePair>>> = OnceLock::new();

        fn gated_fail_v2(_tx: &Transaction<'_>) -> Result<(), String> {
            let (entered, release) = FAIL_GATE
                .get()
                .and_then(|m| m.lock().unwrap().take())
                .expect("FAIL_GATE must be set before opening");
            entered.wait();
            release.wait();
            Err("injected slow migration failure".to_string())
        }

        let dir = testdir("async-open-fail");
        let existing_id: String;
        {
            let st = MetadataState::open(dir.clone());
            assert!(st.is_available());
            let doc = st
                .resolve_by_path_sync("/ws/base.pdf".into(), "pdf".into(), 10, 1)
                .unwrap();
            existing_id = doc.id;
            st.reading_state_set_sync(existing_id.clone(), json!({ "page": 3 }))
                .unwrap();
        }

        let entered = Arc::new(Barrier::new(2));
        let release = Arc::new(Barrier::new(2));
        *FAIL_GATE.get_or_init(|| Mutex::new(None)).lock().unwrap() =
            Some((Arc::clone(&entered), Arc::clone(&release)));

        let migs = [
            Migration {
                version: 1,
                name: "initial_v1",
                up: MIGRATIONS[0].up,
            },
            Migration {
                version: 2,
                name: "gated_fail_v2",
                up: gated_fail_v2,
            },
        ];

        // Returns immediately while v2 is running on the worker thread.
        let st = MetadataState::open_with_migrations(dir.clone(), &migs);
        entered.wait();

        // Queue commands before the migration fails.
        let tx = st.sender().unwrap();
        let (resolve_tx, resolve_rx) = mpsc::channel();
        tx.send(DbMessage::ResolveByPath {
            path: "/ws/queued.pdf".into(),
            kind: "pdf".into(),
            size: 10,
            mtime_ms: 1,
            reply: resolve_tx,
        })
        .unwrap();
        let (get_tx, get_rx) = mpsc::channel();
        tx.send(DbMessage::ReadingStateGet {
            document_id: existing_id.clone(),
            reply: get_tx,
        })
        .unwrap();
        assert!(resolve_rx.try_recv().is_err());
        assert!(get_rx.try_recv().is_err());

        // Release migration so it returns Err and switches worker to unavailable loop.
        release.wait();

        let err1 = resolve_rx.recv().unwrap().unwrap_err();
        assert!(
            err1.contains("metadata unavailable"),
            "queued resolve must get unavailable error, got: {err1}"
        );
        let err2 = get_rx.recv().unwrap().unwrap_err();
        assert!(
            err2.contains("metadata unavailable"),
            "queued reading_state_get must get unavailable error, got: {err2}"
        );

        // Subsequent commands sent after migration failure also fail cleanly.
        let err3 = st.reading_state_get_sync(existing_id.clone()).unwrap_err();
        assert!(err3.contains("metadata unavailable"));
        assert!(!st.is_available());
        drop(st);

        // Pre-upgrade v1 database remains intact when reopened normally.
        let recovered = MetadataState::open(dir.clone());
        assert!(recovered.is_available());
        assert_eq!(
            recovered.reading_state_get_sync(existing_id).unwrap(),
            Some(json!({ "page": 3 }))
        );

        drop(recovered);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn duplicate_copies_reuse_record_without_flipping_path_while_move_updates_path() {
        let dbdir = testdir("dup-db");
        let ws = testdir("dup-ws");
        let grants = Grants::new();
        grants.grant(&ws);

        let bytes = b"%PDF-1.7 identical duplicate content";
        let copy_a = ws.join("copy-a.pdf");
        let copy_b = ws.join("copy-b.pdf");
        std::fs::write(&copy_a, bytes).unwrap();
        std::fs::write(&copy_b, bytes).unwrap();

        let st = MetadataState::open(dbdir.clone());
        // 1. Open copy-a first -> establishes stored path as copy-a.
        let (ra1, canon_a, fa1) =
            resolve_document_checked(&st, &grants, copy_a.to_str().unwrap(), "pdf").unwrap();
        let eva1 = st
            .reconcile_open_file_sync(ra1.id.clone(), &canon_a, "pdf".into(), fa1.unwrap())
            .unwrap();
        assert_eq!(eva1.id, ra1.id);
        let canon_a_str = canon_a.to_string_lossy().to_string();

        // 2. Open copy-b while copy-a still exists -> reuses copy-a's record
        //    without flipping stored path to copy-b.
        let (rb1, canon_b, fb1) =
            resolve_document_checked(&st, &grants, copy_b.to_str().unwrap(), "pdf").unwrap();
        let evb1 = st
            .reconcile_open_file_sync(rb1.id.clone(), &canon_b, "pdf".into(), fb1.unwrap())
            .unwrap();
        assert_eq!(evb1.id, ra1.id, "duplicate copy must reuse existing record");
        assert!(!evb1.possibly_outdated);

        // 3. Alternate opening copy-a and copy-b again -> stored path stays copy-a.
        let (ra2, canon_a2, fa2) =
            resolve_document_checked(&st, &grants, copy_a.to_str().unwrap(), "pdf").unwrap();
        assert_eq!(ra2.id, ra1.id);
        let _ = st
            .reconcile_open_file_sync(ra2.id, &canon_a2, "pdf".into(), fa2.unwrap())
            .unwrap();

        let (rb2, canon_b2, fb2) =
            resolve_document_checked(&st, &grants, copy_b.to_str().unwrap(), "pdf").unwrap();
        let evb2 = st
            .reconcile_open_file_sync(rb2.id, &canon_b2, "pdf".into(), fb2.unwrap())
            .unwrap();
        assert_eq!(evb2.id, ra1.id);

        let stored_path = |doc_id: &str| -> String {
            let conn = Connection::open(dbdir.join(DB_FILE_NAME)).unwrap();
            conn.query_row("SELECT path FROM documents WHERE id = ?1", [doc_id], |r| {
                r.get(0)
            })
            .unwrap()
        };
        assert_eq!(
            stored_path(&ra1.id),
            canon_a_str,
            "stored path must remain copy-a while copy-a still exists"
        );

        // 4. Remove copy-a (simulating move/rename) and open copy-b -> stored
        //    path now updates to copy-b.
        std::fs::remove_file(&copy_a).unwrap();
        let (rb3, canon_b3, fb3) =
            resolve_document_checked(&st, &grants, copy_b.to_str().unwrap(), "pdf").unwrap();
        let evb3 = st
            .reconcile_open_file_sync(rb3.id, &canon_b3, "pdf".into(), fb3.unwrap())
            .unwrap();
        assert_eq!(evb3.id, ra1.id);
        assert_eq!(
            stored_path(&ra1.id),
            canon_b3.to_string_lossy().to_string(),
            "stored path must update once original path no longer exists"
        );

        drop(st);
        let _ = std::fs::remove_dir_all(&dbdir);
        let _ = std::fs::remove_dir_all(&ws);
    }
}
