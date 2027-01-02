//! Public DTOs, constants, and internal DB worker message protocol for metadata.

use super::epub_search::{EpubSearchResponse, EpubTextChapterInput};
use super::md_index::{
    IndexedFileWrite, MdBacklinkItem, MdIndexedFileInfo, MdTasksFilter, MdTasksQueryResult,
    WorkspaceCatalog,
};
use super::pdf_search::{PdfSearchOptions, PdfSearchResponse, PdfTextPageInput};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::atomic::AtomicU64;
use std::sync::mpsc::Sender;
use std::sync::Arc;

pub const DB_FILE_NAME: &str = "metadata.sqlite";
pub const EVENT_DOCUMENT_UPDATED: &str = "metadata-document-updated";
pub const EVENT_MD_INDEX_UPDATED: &str = "md-index-updated";
pub(super) const MAX_READING_STATE_BYTES: usize = 64 * 1024;
pub(super) const MAX_ANCHOR_JSON_BYTES: usize = 64 * 1024;
pub(super) const MAX_NOTE_BYTES: usize = 64 * 1024;
pub(super) const MAX_ANCHOR_RECTS: usize = 512;
pub(super) const MAX_QUOTE_EXACT_BYTES: usize = 16 * 1024;
pub(super) const MAX_QUOTE_CONTEXT_BYTES: usize = 512;
pub(super) const MAX_EPUB_CHAPTER_TITLE_BYTES: usize = 512;
pub(super) const MAX_EPUB_CFI_BYTES: usize = 2048;
pub(super) const MAX_PAGE_NUMBER: i64 = 1_000_000;
pub(super) const HASH_BUF_SIZE: usize = 64 * 1024;
pub(super) const METADATA_CLEANUP_AGE_MS: i64 = 90 * 24 * 60 * 60 * 1000;
pub(super) const ANNOTATION_EXPORT_FORMAT: &str = "workbench-annotations";

pub const ALLOWED_ANNOTATION_KINDS: &[&str] = &["highlight", "note"];
pub const ALLOWED_ANNOTATION_COLORS: &[&str] = &["yellow", "green", "blue", "pink"];

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationUpsertInput {
    #[serde(default)]
    pub id: Option<String>,
    pub document_id: String,
    pub kind: String,
    pub color: String,
    pub page_index: i64,
    pub anchor_json: Value,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub unlocated: Option<bool>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationRecord {
    pub id: String,
    pub document_id: String,
    pub kind: String,
    pub color: String,
    pub page_index: i64,
    pub anchor_json: Value,
    pub note: String,
    pub unlocated: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportedAnnotation {
    pub id: String,
    pub kind: String,
    pub color: String,
    pub page_index: i64,
    pub anchor_json: Value,
    pub note: String,
    pub unlocated: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportedAnnotationDocument {
    pub content_hash: String,
    pub file_name: String,
    pub annotations: Vec<ExportedAnnotation>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnnotationExportFile {
    pub format: String,
    pub version: i64,
    pub documents: Vec<ExportedAnnotationDocument>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationImportResult {
    pub imported: i64,
    pub pending: i64,
    pub matched_document_ids: Vec<String>,
}

pub(super) struct ValidatedAnnotation {
    pub(super) id: String,
    pub(super) document_id: String,
    pub(super) kind: String,
    pub(super) color: String,
    pub(super) page_index: i64,
    pub(super) anchor_version: i64,
    pub(super) anchor_json_str: String,
    pub(super) anchor_json_val: Value,
    pub(super) note: String,
    pub(super) unlocated: Option<bool>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct DocumentResolution {
    pub id: String,
    #[serde(rename = "possiblyOutdated")]
    pub possibly_outdated: bool,
    /// Internal fast-path state: the stored hash can be trusted because the
    /// file metadata used as a cheap change check has not changed.
    #[serde(skip)]
    pub(crate) content_hash_fresh: bool,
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

pub(super) type MdFileMetaMap = std::collections::HashMap<String, (i64, i64)>;

pub(super) enum DbMessage {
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
    AnnotationsList {
        document_id: String,
        reply: Sender<Result<Vec<AnnotationRecord>, String>>,
    },
    AnnotationUpsert {
        annotation: ValidatedAnnotation,
        reply: Sender<Result<AnnotationRecord, String>>,
    },
    AnnotationDelete {
        id: String,
        reply: Sender<Result<(), String>>,
    },
    PdfTextStatus {
        document_id: String,
        reply: Sender<Result<Vec<i64>, String>>,
    },
    PdfTextUpsertBatch {
        document_id: String,
        pages: Vec<PdfTextPageInput>,
        reply: Sender<Result<(), String>>,
    },
    ListPdfDocuments {
        reply: Sender<Result<Vec<(String, String)>, String>>,
    },
    SearchPdf {
        query: String,
        options: PdfSearchOptions,
        allowed_document_ids: Vec<String>,
        generation: u64,
        latest_generation: Arc<AtomicU64>,
        reply: Sender<Result<PdfSearchResponse, String>>,
    },
    EpubTextStatus {
        document_id: String,
        reply: Sender<Result<Vec<i64>, String>>,
    },
    EpubTextUpsertBatch {
        document_id: String,
        chapters: Vec<EpubTextChapterInput>,
        reply: Sender<Result<(), String>>,
    },
    ListEpubDocuments {
        reply: Sender<Result<Vec<(String, String)>, String>>,
    },
    SearchEpub {
        query: String,
        options: PdfSearchOptions,
        allowed_document_ids: Vec<String>,
        generation: u64,
        latest_generation: Arc<AtomicU64>,
        reply: Sender<Result<EpubSearchResponse, String>>,
    },
    ExportAnnotations {
        document_id: Option<String>,
        reply: Sender<Result<AnnotationExportFile, String>>,
    },
    ImportAnnotations {
        file: AnnotationExportFile,
        reply: Sender<Result<AnnotationImportResult, String>>,
    },
    CleanupCandidates {
        reply: Sender<Result<Vec<String>, String>>,
    },
    CleanupRun {
        document_ids: Vec<String>,
        reply: Sender<Result<usize, String>>,
    },
    MdIndexReadExistingMeta {
        workspace_root: String,
        reply: Sender<Result<MdFileMetaMap, String>>,
    },
    MdIndexApplySync {
        workspace_root: String,
        upserts: Vec<IndexedFileWrite>,
        removals: Vec<String>,
        reresolve_catalog: Option<WorkspaceCatalog>,
        reply: Sender<Result<(), String>>,
    },
    MdIndexFiles {
        workspace_root: String,
        reply: Sender<Result<Vec<MdIndexedFileInfo>, String>>,
    },
    MdIndexBacklinks {
        workspace_root: String,
        target_path: String,
        reply: Sender<Result<Vec<MdBacklinkItem>, String>>,
    },
    MdIndexTasks {
        workspace_root: String,
        filter: MdTasksFilter,
        reply: Sender<Result<MdTasksQueryResult, String>>,
    },
    MdIndexUpdateToggledTask {
        path_key: String,
        line: usize,
        checked: bool,
        new_line_hash: String,
        new_mtime: i64,
        new_size: i64,
        reply: Sender<Result<Option<String>, String>>,
    },
    #[cfg(test)]
    Ping {
        reply: Sender<Result<(), String>>,
    },
    Shutdown,
}

pub(super) enum Backend {
    Ready(Sender<DbMessage>),
    Unavailable(String),
}
