//! SQLite handlers for annotation CRUD, export/import, and pending-annotation migration.

use super::types::{
    AnnotationExportFile, AnnotationImportResult, AnnotationRecord, ExportedAnnotation,
    ExportedAnnotationDocument, ValidatedAnnotation, ANNOTATION_EXPORT_FORMAT,
};
use super::validation::now_ms;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde_json::Value;
use std::collections::HashSet;
use std::path::Path;

pub(super) fn handle_annotations_list(
    conn: &Connection,
    document_id: &str,
) -> Result<Vec<AnnotationRecord>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, document_id, kind, color, page_index, anchor_json, note, unlocated, created_at, updated_at
             FROM annotations
             WHERE document_id = ?1
             ORDER BY page_index ASC, created_at ASC, id ASC",
        )
        .map_err(|e| format!("prepare annotations_list: {e}"))?;
    let rows = stmt
        .query_map([document_id], |row| {
            let anchor_raw: String = row.get(5)?;
            let unlocated_int: i64 = row.get(7)?;
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
                anchor_raw,
                row.get::<_, String>(6)?,
                unlocated_int != 0,
                row.get::<_, i64>(8)?,
                row.get::<_, i64>(9)?,
            ))
        })
        .map_err(|e| format!("query annotations_list: {e}"))?;

    let mut out = Vec::new();
    for item in rows {
        let (
            id,
            document_id,
            kind,
            color,
            page_index,
            anchor_raw,
            note,
            unlocated,
            created_at,
            updated_at,
        ) = item.map_err(|e| format!("read annotation row: {e}"))?;
        let anchor_json: Value =
            serde_json::from_str(&anchor_raw).map_err(|e| format!("parse anchor_json: {e}"))?;
        out.push(AnnotationRecord {
            id,
            document_id,
            kind,
            color,
            page_index,
            anchor_json,
            note,
            unlocated,
            created_at,
            updated_at,
        });
    }
    Ok(out)
}

pub(super) fn handle_annotation_upsert(
    conn: &mut Connection,
    ann: ValidatedAnnotation,
) -> Result<AnnotationRecord, String> {
    let now = now_ms();
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("begin annotation_upsert: {e}"))?;

    let doc_kind: Option<String> = tx
        .query_row(
            "SELECT kind FROM documents WHERE id = ?1",
            [&ann.document_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("query annotation document kind: {e}"))?;
    if let Some(doc_kind) = doc_kind {
        match (ann.anchor_version, doc_kind.as_str()) {
            (1, "pdf") | (2, "epub") => {}
            (1, other) => {
                return Err(format!(
                    "v1 PDF anchor cannot be attached to '{other}' document"
                ));
            }
            (2, other) => {
                return Err(format!(
                    "v2 EPUB anchor cannot be attached to '{other}' document"
                ));
            }
            _ => {}
        }
    }

    let existing: Option<(String, i64, i64)> = tx
        .query_row(
            "SELECT document_id, created_at, unlocated FROM annotations WHERE id = ?1",
            [&ann.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|e| format!("query existing annotation: {e}"))?;

    let (created_at, effective_unlocated) = if let Some((
        existing_doc_id,
        existing_created_at,
        existing_unlocated_int,
    )) = existing
    {
        if existing_doc_id != ann.document_id {
            return Err("annotation id belongs to a different document".to_string());
        }
        let effective_unlocated = ann.unlocated.unwrap_or(existing_unlocated_int != 0);
        let unlocated_int: i64 = if effective_unlocated { 1 } else { 0 };
        tx.execute(
                "UPDATE annotations
                 SET kind = ?1, color = ?2, page_index = ?3, anchor_json = ?4, note = ?5, unlocated = ?6, updated_at = ?7
                 WHERE id = ?8",
                (
                    &ann.kind,
                    &ann.color,
                    ann.page_index,
                    &ann.anchor_json_str,
                    &ann.note,
                    unlocated_int,
                    now,
                    &ann.id,
                ),
            )
            .map_err(|e| format!("update annotation: {e}"))?;
        (existing_created_at, effective_unlocated)
    } else {
        let effective_unlocated = ann.unlocated.unwrap_or(false);
        let unlocated_int: i64 = if effective_unlocated { 1 } else { 0 };
        tx.execute(
                "INSERT INTO annotations (id, document_id, kind, color, page_index, anchor_json, note, unlocated, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                (
                    &ann.id,
                    &ann.document_id,
                    &ann.kind,
                    &ann.color,
                    ann.page_index,
                    &ann.anchor_json_str,
                    &ann.note,
                    unlocated_int,
                    now,
                    now,
                ),
            )
            .map_err(|e| format!("insert annotation: {e}"))?;
        (now, effective_unlocated)
    };

    tx.commit()
        .map_err(|e| format!("commit annotation_upsert: {e}"))?;

    Ok(AnnotationRecord {
        id: ann.id,
        document_id: ann.document_id,
        kind: ann.kind,
        color: ann.color,
        page_index: ann.page_index,
        anchor_json: ann.anchor_json_val,
        note: ann.note,
        unlocated: effective_unlocated,
        created_at,
        updated_at: now,
    })
}

pub(super) fn export_file_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(path)
        .to_string()
}

pub(super) fn query_exported_annotations(
    conn: &Connection,
    document_id: &str,
) -> Result<Vec<ExportedAnnotation>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, kind, color, page_index, anchor_json, note, unlocated, created_at, updated_at
             FROM annotations
             WHERE document_id = ?1
             ORDER BY page_index ASC, created_at ASC, id ASC",
        )
        .map_err(|e| format!("prepare export annotations: {e}"))?;
    let rows = stmt
        .query_map([document_id], |row| {
            let anchor_raw: String = row.get(4)?;
            let unlocated_int: i64 = row.get(6)?;
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
                anchor_raw,
                row.get::<_, String>(5)?,
                unlocated_int != 0,
                row.get::<_, i64>(7)?,
                row.get::<_, i64>(8)?,
            ))
        })
        .map_err(|e| format!("query export annotations: {e}"))?;

    let mut annotations = Vec::new();
    for row in rows {
        let (id, kind, color, page_index, anchor_raw, note, unlocated, created_at, updated_at) =
            row.map_err(|e| format!("read export annotation: {e}"))?;
        let anchor_json: Value = serde_json::from_str(&anchor_raw)
            .map_err(|e| format!("parse export anchor_json: {e}"))?;
        annotations.push(ExportedAnnotation {
            id,
            kind,
            color,
            page_index,
            anchor_json,
            note,
            unlocated,
            created_at,
            updated_at,
        });
    }
    Ok(annotations)
}

pub(super) fn exported_document(
    conn: &Connection,
    document_id: &str,
    content_hash: String,
    path: &str,
) -> Result<ExportedAnnotationDocument, String> {
    Ok(ExportedAnnotationDocument {
        content_hash,
        file_name: export_file_name(path),
        annotations: query_exported_annotations(conn, document_id)?,
    })
}

pub(super) fn merge_exported_annotations(
    target: &mut Vec<ExportedAnnotation>,
    annotations: Vec<ExportedAnnotation>,
) {
    let existing_ids: HashSet<String> = target.iter().map(|a| a.id.clone()).collect();
    target.extend(
        annotations
            .into_iter()
            .filter(|a| !existing_ids.contains(&a.id)),
    );
}

pub(super) fn dedupe_exported_annotation_ids(documents: &mut [ExportedAnnotationDocument]) {
    let mut best: std::collections::HashMap<String, (usize, usize)> =
        std::collections::HashMap::new();
    for (document_index, doc) in documents.iter().enumerate() {
        for (annotation_index, ann) in doc.annotations.iter().enumerate() {
            let replace = match best.get(&ann.id).copied() {
                None => true,
                Some((best_document, best_annotation)) => {
                    let current = &documents[best_document].annotations[best_annotation];
                    (ann.updated_at, ann.created_at) > (current.updated_at, current.created_at)
                }
            };
            if replace {
                best.insert(ann.id.clone(), (document_index, annotation_index));
            }
        }
    }

    let mut keep: Vec<Vec<bool>> = documents
        .iter()
        .map(|doc| vec![false; doc.annotations.len()])
        .collect();
    for (document_index, annotation_index) in best.into_values() {
        keep[document_index][annotation_index] = true;
    }
    for (document_index, doc) in documents.iter_mut().enumerate() {
        let mut annotation_index = 0;
        let keep_for_document = &keep[document_index];
        doc.annotations.retain(|_| {
            let keep_annotation = keep_for_document[annotation_index];
            annotation_index += 1;
            keep_annotation
        });
    }
}

pub(super) fn handle_export_annotations(
    conn: &Connection,
    document_id: Option<&str>,
) -> Result<AnnotationExportFile, String> {
    let documents = if let Some(document_id) = document_id {
        let row: Option<(Option<String>, String)> = conn
            .query_row(
                "SELECT content_hash, path FROM documents WHERE id = ?1 AND kind = 'pdf'",
                [document_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|e| format!("query export document: {e}"))?;
        let Some((content_hash, path)) = row else {
            return Err("PDF document not found in metadata".to_string());
        };
        let Some(content_hash) = content_hash else {
            return Err(
                "PDF content hash is not ready yet; retry after the background hash finishes"
                    .to_string(),
            );
        };
        vec![exported_document(conn, document_id, content_hash, &path)?]
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT id, content_hash, path FROM documents
                 WHERE kind = 'pdf' AND content_hash IS NOT NULL
                   AND EXISTS (SELECT 1 FROM annotations WHERE annotations.document_id = documents.id)
                 ORDER BY last_opened_at DESC, path ASC, id ASC",
            )
            .map_err(|e| format!("prepare export documents: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| format!("query export documents: {e}"))?;
        let mut documents: Vec<ExportedAnnotationDocument> = Vec::new();
        let mut by_hash: std::collections::HashMap<String, usize> =
            std::collections::HashMap::new();
        for row in rows {
            let (id, content_hash, path) = row.map_err(|e| format!("read export document: {e}"))?;
            let exported = exported_document(conn, &id, content_hash, &path)?;
            if let Some(index) = by_hash.get(exported.content_hash.as_str()).copied() {
                merge_exported_annotations(&mut documents[index].annotations, exported.annotations);
            } else {
                by_hash.insert(exported.content_hash.clone(), documents.len());
                documents.push(exported);
            }
        }

        let mut pending_stmt = conn
            .prepare(
                "SELECT content_hash, file_name, annotations_json
                 FROM pending_annotation_documents
                 ORDER BY content_hash ASC",
            )
            .map_err(|e| format!("prepare pending annotation export: {e}"))?;
        let pending_rows = pending_stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| format!("query pending annotation export: {e}"))?;
        for row in pending_rows {
            let (content_hash, file_name, raw) =
                row.map_err(|e| format!("read pending annotation export: {e}"))?;
            let pending_annotations: Vec<ExportedAnnotation> = serde_json::from_str(&raw)
                .map_err(|e| format!("parse pending annotation export: {e}"))?;
            if pending_annotations.is_empty() {
                continue;
            }
            if let Some(index) = by_hash.get(content_hash.as_str()).copied() {
                merge_exported_annotations(&mut documents[index].annotations, pending_annotations);
            } else {
                by_hash.insert(content_hash.clone(), documents.len());
                documents.push(ExportedAnnotationDocument {
                    content_hash,
                    file_name,
                    annotations: pending_annotations,
                });
            }
        }

        dedupe_exported_annotation_ids(&mut documents);
        for doc in &mut documents {
            doc.annotations.sort_by(|a, b| {
                a.page_index
                    .cmp(&b.page_index)
                    .then(a.created_at.cmp(&b.created_at))
                    .then(a.id.cmp(&b.id))
            });
        }
        documents.retain(|doc| !doc.annotations.is_empty());
        documents.sort_by(|a, b| a.content_hash.cmp(&b.content_hash));
        documents
    };

    Ok(AnnotationExportFile {
        format: ANNOTATION_EXPORT_FORMAT.to_string(),
        version: 1,
        documents,
    })
}

pub(super) fn insert_exported_annotation(
    tx: &rusqlite::Transaction<'_>,
    document_id: &str,
    ann: &ExportedAnnotation,
) -> Result<bool, String> {
    let anchor_json_str = serde_json::to_string(&ann.anchor_json)
        .map_err(|e| format!("encode imported anchor_json: {e}"))?;
    let changes = tx
        .execute(
            "INSERT OR IGNORE INTO annotations
             (id, document_id, kind, color, page_index, anchor_json, note, unlocated, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            (
                &ann.id,
                document_id,
                &ann.kind,
                &ann.color,
                ann.page_index,
                anchor_json_str,
                &ann.note,
                if ann.unlocated { 1 } else { 0 },
                ann.created_at,
                ann.updated_at,
            ),
        )
        .map_err(|e| format!("insert imported annotation {}: {e}", ann.id))?;
    Ok(changes > 0)
}

pub(super) fn store_pending_annotations(
    tx: &rusqlite::Transaction<'_>,
    doc: &ExportedAnnotationDocument,
    now: i64,
) -> Result<usize, String> {
    let existing_raw: Option<String> = tx
        .query_row(
            "SELECT annotations_json FROM pending_annotation_documents WHERE content_hash = ?1",
            [&doc.content_hash],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("read pending annotation import: {e}"))?;
    let mut merged: Vec<ExportedAnnotation> = match existing_raw {
        Some(raw) => serde_json::from_str(&raw)
            .map_err(|e| format!("parse pending annotation import: {e}"))?,
        None => Vec::new(),
    };
    let mut seen: HashSet<String> = merged.iter().map(|a| a.id.clone()).collect();
    for ann in &doc.annotations {
        if seen.insert(ann.id.clone()) {
            merged.push(ann.clone());
        }
    }
    let total = merged.len();
    let raw = serde_json::to_string(&merged)
        .map_err(|e| format!("encode pending annotation import: {e}"))?;
    tx.execute(
        "INSERT INTO pending_annotation_documents (content_hash, file_name, annotations_json, imported_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(content_hash) DO UPDATE SET
             file_name = excluded.file_name,
             annotations_json = excluded.annotations_json,
             imported_at = excluded.imported_at",
        (&doc.content_hash, &doc.file_name, raw, now),
    )
    .map_err(|e| format!("store pending annotation import: {e}"))?;
    Ok(total)
}

pub(super) fn apply_pending_annotations_for_document(
    tx: &rusqlite::Transaction<'_>,
    document_id: &str,
    content_hash: &str,
) -> Result<usize, String> {
    let raw: Option<String> = tx
        .query_row(
            "SELECT annotations_json FROM pending_annotation_documents WHERE content_hash = ?1",
            [content_hash],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("read pending annotations for document: {e}"))?;
    let Some(raw) = raw else {
        return Ok(0);
    };
    let annotations: Vec<ExportedAnnotation> = serde_json::from_str(&raw)
        .map_err(|e| format!("parse pending annotations for document: {e}"))?;
    let mut inserted = 0;
    for ann in &annotations {
        if insert_exported_annotation(tx, document_id, ann)? {
            inserted += 1;
        }
    }
    tx.execute(
        "DELETE FROM pending_annotation_documents WHERE content_hash = ?1",
        [content_hash],
    )
    .map_err(|e| format!("delete applied pending annotation import: {e}"))?;
    Ok(inserted)
}

pub(super) fn handle_import_annotations(
    conn: &mut Connection,
    file: &AnnotationExportFile,
) -> Result<AnnotationImportResult, String> {
    let now = now_ms();
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("begin import annotations: {e}"))?;
    let mut imported = 0_i64;
    let mut pending = 0_i64;
    let mut matched_document_ids = Vec::new();
    let mut matched_seen = HashSet::new();

    for doc in &file.documents {
        if doc.annotations.is_empty() {
            continue;
        }
        let target: Option<String> = tx
            .query_row(
                "SELECT id FROM documents
                 WHERE content_hash = ?1 AND kind = 'pdf'
                 ORDER BY last_opened_at DESC, id ASC
                 LIMIT 1",
                [&doc.content_hash],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("query import target by content hash: {e}"))?;
        if let Some(document_id) = target {
            let mut inserted_for_doc = false;
            for ann in &doc.annotations {
                if insert_exported_annotation(&tx, &document_id, ann)? {
                    imported += 1;
                    inserted_for_doc = true;
                }
            }
            if inserted_for_doc && matched_seen.insert(document_id.clone()) {
                matched_document_ids.push(document_id);
            }
        } else {
            pending += store_pending_annotations(&tx, doc, now)? as i64;
        }
    }

    tx.commit()
        .map_err(|e| format!("commit import annotations: {e}"))?;
    Ok(AnnotationImportResult {
        imported,
        pending,
        matched_document_ids,
    })
}

pub(super) fn handle_annotation_delete(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute("DELETE FROM annotations WHERE id = ?1", [id])
        .map_err(|e| format!("delete annotation: {e}"))?;
    Ok(())
}
