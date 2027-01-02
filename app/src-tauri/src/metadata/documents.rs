//! SQLite handlers for document identity resolution, hash reconciliation, reading state, and cleanup.

use super::annotations::apply_pending_annotations_for_document;
use super::types::{DocumentResolution, DocumentUpdatedEvent, METADATA_CLEANUP_AGE_MS};
use super::validation::{new_doc_id, now_ms};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde_json::Value;
use std::collections::HashSet;
use std::path::PathBuf;

pub(super) fn handle_resolve_by_path(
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

    let existing: Option<(String, Option<String>, i64, i64)> = tx
        .query_row(
            "SELECT id, content_hash, size, mtime FROM documents WHERE path = ?1 AND kind = ?2 ORDER BY last_opened_at DESC LIMIT 1",
            (path, kind),
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|e| format!("query document by path: {e}"))?;

    let (id, content_hash_fresh) =
        if let Some((id, stored_hash, stored_size, stored_mtime)) = existing {
            tx.execute(
                "UPDATE documents SET last_opened_at = ?1 WHERE id = ?2",
                (now, &id),
            )
            .map_err(|e| format!("update document last_opened_at: {e}"))?;
            // Resume/open fast path: once a hash exists, identical size and mtime
            // are treated as unchanged so restoring a large PDF does not re-read
            // the whole file. A same-size replacement that also preserves mtime
            // (for example cp -p) can evade this check; that rare tradeoff is
            // intentional, matching the cheap-change check used by tools like Git.
            let fresh = stored_hash.is_some() && stored_size == size && stored_mtime == mtime_ms;
            (id, fresh)
        } else {
            let id = new_doc_id();
            tx.execute(
                "INSERT INTO documents (id, content_hash, path, kind, size, mtime, last_opened_at)
             VALUES (?1, NULL, ?2, ?3, ?4, ?5, ?6)",
                (&id, path, kind, size, mtime_ms, now),
            )
            .map_err(|e| format!("insert document: {e}"))?;
            (id, false)
        };

    tx.commit()
        .map_err(|e| format!("commit resolve_by_path: {e}"))?;

    Ok(DocumentResolution {
        id,
        possibly_outdated: false,
        content_hash_fresh,
    })
}

pub(super) fn is_network_unc_path(path: &str) -> bool {
    if path.len() >= 8 {
        let prefix = &path.as_bytes()[..8];
        if prefix.eq_ignore_ascii_case(b"\\\\?\\UNC\\")
            || prefix.eq_ignore_ascii_case(b"\\\\.\\UNC\\")
        {
            return true;
        }
    }
    if path.starts_with("\\\\?\\") || path.starts_with("\\\\.\\") {
        false
    } else {
        path.starts_with("\\\\")
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum CandidateState {
    Missing,
    SameEntry,
    OtherFile,
}

pub(super) fn is_missing_recorded_path_error(err: &std::io::Error) -> bool {
    matches!(
        err.kind(),
        std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
    ) || (cfg!(windows) && err.raw_os_error() == Some(3))
}

/// Classifies a recorded same-hash candidate. `resolve_recorded` must return
/// the path in the same representation used for `documents.path`; production
/// passes `std::fs::canonicalize`; for an existing file, `canonicalize_strict`
/// returns `path.canonicalize()` in its first branch.
pub(super) fn classify_candidate_path(
    recorded_path: &str,
    current_path: &str,
    resolve_recorded: &dyn Fn(&str) -> std::io::Result<PathBuf>,
) -> CandidateState {
    if is_network_unc_path(recorded_path) {
        return CandidateState::OtherFile;
    }
    match resolve_recorded(recorded_path) {
        Err(err) if is_missing_recorded_path_error(&err) => CandidateState::Missing,
        Err(_) => CandidateState::OtherFile,
        Ok(resolved) => {
            if resolved.to_string_lossy().as_ref() == current_path {
                CandidateState::SameEntry
            } else {
                CandidateState::OtherFile
            }
        }
    }
}

pub(super) fn migrate_provisional_document_rows(
    tx: &rusqlite::Transaction<'_>,
    matched_id: &str,
    provisional_id: &str,
) -> Result<(), String> {
    tx.execute(
        "INSERT OR IGNORE INTO reading_state (document_id, state_json, updated_at)
         SELECT ?1, state_json, updated_at FROM reading_state WHERE document_id = ?2",
        (matched_id, provisional_id),
    )
    .map_err(|e| format!("migrate provisional reading_state: {e}"))?;
    tx.execute(
        "UPDATE annotations SET document_id = ?1 WHERE document_id = ?2",
        (matched_id, provisional_id),
    )
    .map_err(|e| format!("migrate provisional annotations: {e}"))?;
    tx.execute(
        "INSERT OR IGNORE INTO pdf_text (document_id, page_index, text)
         SELECT ?1, page_index, text FROM pdf_text WHERE document_id = ?2",
        (matched_id, provisional_id),
    )
    .map_err(|e| format!("migrate provisional pdf_text: {e}"))?;
    tx.execute(
        "INSERT OR IGNORE INTO epub_text (document_id, spine_index, chapter_title, text)
         SELECT ?1, spine_index, chapter_title, text FROM epub_text WHERE document_id = ?2",
        (matched_id, provisional_id),
    )
    .map_err(|e| format!("migrate provisional epub_text: {e}"))?;
    tx.execute("DELETE FROM documents WHERE id = ?1", [provisional_id])
        .map_err(|e| format!("delete provisional document: {e}"))?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub(super) fn handle_reconcile_hash(
    conn: &mut Connection,
    provisional_id: &str,
    path: &str,
    kind: &str,
    content_hash: &str,
    size: i64,
    mtime_ms: i64,
    resolve_recorded: &dyn Fn(&str) -> std::io::Result<PathBuf>,
) -> Result<DocumentUpdatedEvent, String> {
    let now = now_ms();
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("begin reconcile_hash: {e}"))?;

    let provisional_hash: Option<Option<String>> = tx
        .query_row(
            "SELECT content_hash FROM documents WHERE id = ?1",
            [provisional_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("query provisional document: {e}"))?;

    let event = if provisional_hash.is_none() {
        // A duplicate hash completion can arrive after the first completion
        // migrated and deleted the provisional row. Reattach it to the canonical
        // record now stored at this path instead of recreating an empty copy.
        let recovered_id: Option<String> = tx
            .query_row(
                "SELECT id FROM documents WHERE path = ?1 AND kind = ?2 ORDER BY last_opened_at DESC LIMIT 1",
                (path, kind),
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("query reconciled document by path: {e}"))?;
        let Some(recovered_id) = recovered_id else {
            return Err(format!(
                "provisional document {provisional_id} missing before hash reconciliation"
            ));
        };
        tx.execute(
            "UPDATE documents SET last_opened_at = ?1 WHERE id = ?2",
            (now, &recovered_id),
        )
        .map_err(|e| format!("update reconciled document last_opened_at: {e}"))?;

        DocumentUpdatedEvent {
            id: recovered_id,
            previous_id: provisional_id.to_string(),
            path: path.to_string(),
            possibly_outdated: false,
        }
    } else if let Some(Some(previous_hash)) = provisional_hash.as_ref() {
        // A path that already has a hash keeps its document identity even when
        // its bytes are overwritten with content identical to another PDF.
        let possibly_outdated = previous_hash != content_hash;
        tx.execute(
            "UPDATE documents SET content_hash = ?1, size = ?2, mtime = ?3, last_opened_at = ?4 WHERE id = ?5",
            (content_hash, size, mtime_ms, now, provisional_id),
        )
        .map_err(|e| format!("update document hash: {e}"))?;
        if possibly_outdated {
            // File bytes changed: clear stale indexed text so FTS5 triggers
            // purge obsolete tokens and the reader/background worker re-extracts.
            tx.execute(
                "DELETE FROM pdf_text WHERE document_id = ?1",
                [provisional_id],
            )
            .map_err(|e| format!("clear stale pdf_text: {e}"))?;
            tx.execute(
                "DELETE FROM epub_text WHERE document_id = ?1",
                [provisional_id],
            )
            .map_err(|e| format!("clear stale epub_text: {e}"))?;
        }
        apply_pending_annotations_for_document(&tx, provisional_id, content_hash)?;

        DocumentUpdatedEvent {
            id: provisional_id.to_string(),
            previous_id: provisional_id.to_string(),
            path: path.to_string(),
            possibly_outdated,
        }
    } else {
        let candidates: Vec<(String, String, CandidateState)> = {
            let mut stmt = tx
                .prepare(
                    "SELECT id, path FROM documents
                     WHERE content_hash = ?1 AND kind = ?2
                     ORDER BY last_opened_at DESC",
                )
                .map_err(|e| format!("prepare hash candidates query: {e}"))?;
            let rows = stmt
                .query_map((content_hash, kind), |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(|e| format!("query hash candidates: {e}"))?;
            let mut candidates = Vec::new();
            for row in rows {
                let (id, candidate_path) = row.map_err(|e| format!("read hash candidate: {e}"))?;
                let state = classify_candidate_path(&candidate_path, path, resolve_recorded);
                candidates.push((id, candidate_path, state));
            }
            candidates
        };

        let matched = candidates
            .iter()
            .find(|(_, _, state)| *state == CandidateState::SameEntry)
            .or_else(|| {
                candidates
                    .iter()
                    .find(|(_, _, state)| *state == CandidateState::Missing)
            });

        if let Some((matched_id, _, _)) = matched {
            // SameEntry is the same directory entry under a differently spelled
            // or symlinked recorded path; Missing means the recorded file no
            // longer exists. Both are move/rename forms: retain that identity
            // and migrate anything written to the provisional placeholder
            // during the hashing window.
            tx.execute(
                "UPDATE documents SET path = ?1, size = ?2, mtime = ?3, last_opened_at = ?4 WHERE id = ?5",
                (path, size, mtime_ms, now, matched_id),
            )
            .map_err(|e| format!("update moved document: {e}"))?;
            if provisional_hash.is_some() && matched_id != provisional_id {
                migrate_provisional_document_rows(&tx, matched_id, provisional_id)?;
            }
            apply_pending_annotations_for_document(&tx, matched_id, content_hash)?;

            DocumentUpdatedEvent {
                id: matched_id.clone(),
                previous_id: provisional_id.to_string(),
                path: path.to_string(),
                possibly_outdated: false,
            }
        } else {
            // Either there is no same-hash document, or every same-hash
            // document's recorded file still exists as another directory entry.
            // The latter is a copy and intentionally becomes an independent
            // document without inherited annotations or reading state.
            tx.execute(
                "UPDATE documents SET content_hash = ?1, size = ?2, mtime = ?3, last_opened_at = ?4 WHERE id = ?5",
                (content_hash, size, mtime_ms, now, provisional_id),
            )
            .map_err(|e| format!("update document hash: {e}"))?;

            if let Some((copy_source_id, _, _)) = candidates.first() {
                // Identical bytes produce identical extracted page text. Copying
                // already indexed rows is optional but avoids re-extracting large
                // duplicated PDFs; INSERT OR IGNORE preserves any rows written to
                // the placeholder while hashing was in flight.
                tx.execute(
                    "INSERT OR IGNORE INTO pdf_text (document_id, page_index, text)
                     SELECT ?1, page_index, text FROM pdf_text WHERE document_id = ?2",
                    (provisional_id, copy_source_id),
                )
                .map_err(|e| format!("copy same-hash pdf_text: {e}"))?;
                tx.execute(
                    "INSERT OR IGNORE INTO epub_text (document_id, spine_index, chapter_title, text)
                     SELECT ?1, spine_index, chapter_title, text FROM epub_text WHERE document_id = ?2",
                    (provisional_id, copy_source_id),
                )
                .map_err(|e| format!("copy same-hash epub_text: {e}"))?;
            }
            apply_pending_annotations_for_document(&tx, provisional_id, content_hash)?;

            DocumentUpdatedEvent {
                id: provisional_id.to_string(),
                previous_id: provisional_id.to_string(),
                path: path.to_string(),
                possibly_outdated: false,
            }
        }
    };

    tx.commit()
        .map_err(|e| format!("commit reconcile_hash: {e}"))?;

    Ok(event)
}

pub(super) fn handle_reading_state_get(
    conn: &Connection,
    document_id: &str,
) -> Result<Option<Value>, String> {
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

pub(super) fn handle_reading_state_set(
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

pub(super) fn cleanup_file_missing(path: &str) -> bool {
    if is_network_unc_path(path) {
        return false;
    }
    match std::fs::metadata(path) {
        Ok(meta) => !meta.is_file(),
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    }
}

pub(super) fn cleanup_candidate_ids(
    conn: &Connection,
    now: i64,
    file_missing: &dyn Fn(&str) -> bool,
) -> Result<Vec<String>, String> {
    let cutoff = now - METADATA_CLEANUP_AGE_MS;
    let mut stmt = conn
        .prepare("SELECT id, path, last_opened_at FROM documents WHERE last_opened_at < ?1")
        .map_err(|e| format!("prepare cleanup candidates: {e}"))?;
    let rows = stmt
        .query_map([cutoff], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
        .map_err(|e| format!("query cleanup candidates: {e}"))?;
    let mut ids = Vec::new();
    for row in rows {
        let (id, path, last_opened_at) = row.map_err(|e| format!("read cleanup row: {e}"))?;
        debug_assert!(last_opened_at < cutoff);
        if file_missing(&path) {
            ids.push(id);
        }
    }
    Ok(ids)
}

pub(super) fn handle_cleanup_candidates(conn: &Connection) -> Result<Vec<String>, String> {
    cleanup_candidate_ids(conn, now_ms(), &cleanup_file_missing)
}

pub(super) fn handle_cleanup_run(
    conn: &mut Connection,
    document_ids: &[String],
) -> Result<usize, String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("begin metadata cleanup: {e}"))?;
    let eligible: HashSet<String> = cleanup_candidate_ids(&tx, now_ms(), &cleanup_file_missing)?
        .into_iter()
        .collect();
    let mut deleted = 0;
    for id in document_ids {
        if eligible.contains(id) {
            deleted += tx
                .execute("DELETE FROM documents WHERE id = ?1", [id])
                .map_err(|e| format!("delete stale metadata document: {e}"))?;
        }
    }
    tx.commit()
        .map_err(|e| format!("commit metadata cleanup: {e}"))?;
    Ok(deleted)
}
