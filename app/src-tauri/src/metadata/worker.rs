//! Dedicated single-writer SQLite worker loop dispatching metadata DB messages.

use super::annotations::{
    handle_annotation_delete, handle_annotation_upsert, handle_annotations_list,
    handle_export_annotations, handle_import_annotations,
};
use super::documents::{
    handle_cleanup_candidates, handle_cleanup_run, handle_reading_state_get,
    handle_reading_state_set, handle_reconcile_hash, handle_resolve_by_path,
};
use super::epub_search::{
    handle_epub_text_status, handle_epub_text_upsert_batch, handle_list_epub_documents,
    handle_search_epub,
};
use super::md_index::{
    handle_md_index_apply_sync, handle_md_index_backlinks, handle_md_index_files,
    handle_md_index_read_existing_meta, handle_md_index_tasks, handle_md_index_update_toggled_task,
};
use super::pdf_search::{
    handle_list_pdf_documents, handle_pdf_text_status, handle_pdf_text_upsert_batch,
    handle_search_pdf,
};
use super::schema::{open_and_migrate, Migration};
use super::types::DbMessage;
use rusqlite::Connection;
use std::path::PathBuf;
use std::sync::mpsc;

pub(super) fn db_worker_entry(
    db_path: PathBuf,
    migrations: Vec<Migration>,
    rx: mpsc::Receiver<DbMessage>,
) {
    match open_and_migrate(&db_path, &migrations) {
        Ok(conn) => db_worker_loop(conn, rx),
        Err(err) => {
            eprintln!("[metadata] database unavailable: {err}");
            let msg = format!("metadata unavailable: {err}");
            db_unavailable_loop(&msg, rx);
        }
    }
}

pub(super) fn db_unavailable_loop(err: &str, rx: mpsc::Receiver<DbMessage>) {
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
            DbMessage::AnnotationsList { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::AnnotationUpsert { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::AnnotationDelete { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::PdfTextStatus { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::PdfTextUpsertBatch { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::ListPdfDocuments { reply } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::SearchPdf { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::EpubTextStatus { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::EpubTextUpsertBatch { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::ListEpubDocuments { reply } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::SearchEpub { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::ExportAnnotations { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::ImportAnnotations { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::CleanupCandidates { reply } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::CleanupRun { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::MdIndexReadExistingMeta { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::MdIndexApplySync { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::MdIndexFiles { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::MdIndexBacklinks { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::MdIndexTasks { reply, .. } => {
                let _ = reply.send(Err(err.to_string()));
            }
            DbMessage::MdIndexUpdateToggledTask { reply, .. } => {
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

pub(super) fn db_worker_loop(mut conn: Connection, rx: mpsc::Receiver<DbMessage>) {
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
                    &|recorded| std::fs::canonicalize(recorded),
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
            DbMessage::AnnotationsList { document_id, reply } => {
                let res = handle_annotations_list(&conn, &document_id);
                let _ = reply.send(res);
            }
            DbMessage::AnnotationUpsert { annotation, reply } => {
                let res = handle_annotation_upsert(&mut conn, annotation);
                let _ = reply.send(res);
            }
            DbMessage::AnnotationDelete { id, reply } => {
                let res = handle_annotation_delete(&conn, &id);
                let _ = reply.send(res);
            }
            DbMessage::PdfTextStatus { document_id, reply } => {
                let res = handle_pdf_text_status(&conn, &document_id);
                let _ = reply.send(res);
            }
            DbMessage::PdfTextUpsertBatch {
                document_id,
                pages,
                reply,
            } => {
                let res = handle_pdf_text_upsert_batch(&mut conn, &document_id, &pages);
                let _ = reply.send(res);
            }
            DbMessage::ListPdfDocuments { reply } => {
                let res = handle_list_pdf_documents(&conn);
                let _ = reply.send(res);
            }
            DbMessage::SearchPdf {
                query,
                options,
                allowed_document_ids,
                generation,
                latest_generation,
                reply,
            } => {
                let res = handle_search_pdf(
                    &conn,
                    &query,
                    &options,
                    &allowed_document_ids,
                    generation,
                    &latest_generation,
                );
                let _ = reply.send(res);
            }
            DbMessage::EpubTextStatus { document_id, reply } => {
                let res = handle_epub_text_status(&conn, &document_id);
                let _ = reply.send(res);
            }
            DbMessage::EpubTextUpsertBatch {
                document_id,
                chapters,
                reply,
            } => {
                let res = handle_epub_text_upsert_batch(&mut conn, &document_id, &chapters);
                let _ = reply.send(res);
            }
            DbMessage::ListEpubDocuments { reply } => {
                let res = handle_list_epub_documents(&conn);
                let _ = reply.send(res);
            }
            DbMessage::SearchEpub {
                query,
                options,
                allowed_document_ids,
                generation,
                latest_generation,
                reply,
            } => {
                let res = handle_search_epub(
                    &conn,
                    &query,
                    &options,
                    &allowed_document_ids,
                    generation,
                    &latest_generation,
                );
                let _ = reply.send(res);
            }
            DbMessage::ExportAnnotations { document_id, reply } => {
                let res = handle_export_annotations(&conn, document_id.as_deref());
                let _ = reply.send(res);
            }
            DbMessage::ImportAnnotations { file, reply } => {
                let res = handle_import_annotations(&mut conn, &file);
                let _ = reply.send(res);
            }
            DbMessage::CleanupCandidates { reply } => {
                let res = handle_cleanup_candidates(&conn);
                let _ = reply.send(res);
            }
            DbMessage::CleanupRun {
                document_ids,
                reply,
            } => {
                let res = handle_cleanup_run(&mut conn, &document_ids);
                let _ = reply.send(res);
            }
            DbMessage::MdIndexReadExistingMeta {
                workspace_root,
                reply,
            } => {
                let res = handle_md_index_read_existing_meta(&conn, &workspace_root);
                let _ = reply.send(res);
            }
            DbMessage::MdIndexApplySync {
                workspace_root,
                upserts,
                removals,
                reresolve_catalog,
                reply,
            } => {
                let res = handle_md_index_apply_sync(
                    &mut conn,
                    &workspace_root,
                    &upserts,
                    &removals,
                    reresolve_catalog.as_ref(),
                );
                let _ = reply.send(res);
            }
            DbMessage::MdIndexFiles {
                workspace_root,
                reply,
            } => {
                let res = handle_md_index_files(&conn, &workspace_root);
                let _ = reply.send(res);
            }
            DbMessage::MdIndexBacklinks {
                workspace_root,
                target_path,
                reply,
            } => {
                let res = handle_md_index_backlinks(&conn, &workspace_root, &target_path);
                let _ = reply.send(res);
            }
            DbMessage::MdIndexTasks {
                workspace_root,
                filter,
                reply,
            } => {
                let res = handle_md_index_tasks(&conn, &workspace_root, &filter);
                let _ = reply.send(res);
            }
            DbMessage::MdIndexUpdateToggledTask {
                path_key,
                line,
                checked,
                new_line_hash,
                new_mtime,
                new_size,
                reply,
            } => {
                let res = handle_md_index_update_toggled_task(
                    &mut conn,
                    &path_key,
                    line,
                    checked,
                    &new_line_hash,
                    new_mtime,
                    new_size,
                );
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
