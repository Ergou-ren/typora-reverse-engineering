//! Metadata SQLite schema and versioned migration runner (ADR 0005 §2.2, §2.4).
//!
//! Concurrent launches and upgrades are serialized with an `IMMEDIATE` SQLite
//! write transaction. `schema_version` is re-read after acquiring that write
//! lock so a losing process skips migrating if the winner already finished.
//! Before applying pending migrations, a self-contained SQLite backup is
//! written to `metadata.sqlite.bak-v<old>` (0600). All pending migration steps
//! run inside that single write transaction; if any step fails, the
//! transaction rolls back (restoring from backup if the database was damaged)
//! and the caller marks metadata unavailable so the app still starts normally.

use rusqlite::backup::Backup;
use rusqlite::{Connection, Error, ErrorCode, OpenFlags, Transaction, TransactionBehavior};
use std::fs::OpenOptions;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

static BACKUP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Copy)]
pub struct Migration {
    pub version: u32,
    pub name: &'static str,
    pub up: fn(&Transaction<'_>) -> Result<(), String>,
}

pub const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "initial_v1",
        up: migrate_v1,
    },
    Migration {
        version: 2,
        name: "annotations_unlocated_v2",
        up: migrate_v2,
    },
    Migration {
        version: 3,
        name: "pending_annotation_imports_v3",
        up: migrate_v3,
    },
    Migration {
        version: 4,
        name: "epub_text_fts_v4",
        up: migrate_v4,
    },
    Migration {
        version: 5,
        name: "markdown_links_and_tasks_v5",
        up: migrate_v5,
    },
];

fn migrate_v1(tx: &Transaction<'_>) -> Result<(), String> {
    tx.execute_batch(
        "
        CREATE TABLE schema_version (
            version INTEGER NOT NULL
        );

        CREATE TABLE documents (
            id TEXT PRIMARY KEY,
            content_hash TEXT,
            path TEXT NOT NULL,
            kind TEXT NOT NULL,
            size INTEGER NOT NULL DEFAULT 0,
            mtime INTEGER NOT NULL DEFAULT 0,
            last_opened_at INTEGER NOT NULL
        );
        CREATE INDEX idx_documents_path ON documents(path);
        CREATE INDEX idx_documents_content_hash
            ON documents(content_hash)
            WHERE content_hash IS NOT NULL;

        CREATE TABLE annotations (
            id TEXT PRIMARY KEY,
            document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
            kind TEXT NOT NULL,
            color TEXT NOT NULL,
            page_index INTEGER NOT NULL,
            anchor_json TEXT NOT NULL,
            note TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX idx_annotations_document_page
            ON annotations(document_id, page_index);

        CREATE TABLE reading_state (
            document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
            state_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE bookmarks (
            id TEXT PRIMARY KEY,
            document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
            location_json TEXT NOT NULL,
            title TEXT NOT NULL,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX idx_bookmarks_document ON bookmarks(document_id);

        CREATE TABLE pdf_text (
            document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
            page_index INTEGER NOT NULL,
            text TEXT NOT NULL,
            PRIMARY KEY (document_id, page_index)
        );

        CREATE VIRTUAL TABLE pdf_text_fts USING fts5(
            text,
            content='pdf_text',
            content_rowid='rowid',
            tokenize='unicode61'
        );

        CREATE TRIGGER pdf_text_ai AFTER INSERT ON pdf_text BEGIN
            INSERT INTO pdf_text_fts(rowid, text) VALUES (new.rowid, new.text);
        END;

        CREATE TRIGGER pdf_text_ad AFTER DELETE ON pdf_text BEGIN
            INSERT INTO pdf_text_fts(pdf_text_fts, rowid, text)
            VALUES ('delete', old.rowid, old.text);
        END;

        CREATE TRIGGER pdf_text_au AFTER UPDATE ON pdf_text BEGIN
            INSERT INTO pdf_text_fts(pdf_text_fts, rowid, text)
            VALUES ('delete', old.rowid, old.text);
            INSERT INTO pdf_text_fts(rowid, text) VALUES (new.rowid, new.text);
        END;
        ",
    )
    .map_err(|e| format!("v1 schema: {e}"))
}

fn migrate_v2(tx: &Transaction<'_>) -> Result<(), String> {
    tx.execute_batch(
        "ALTER TABLE annotations ADD COLUMN unlocated INTEGER NOT NULL DEFAULT 0 CHECK (unlocated IN (0, 1));",
    )
    .map_err(|e| format!("v2 schema: {e}"))
}

fn migrate_v3(tx: &Transaction<'_>) -> Result<(), String> {
    tx.execute_batch(
        "
        CREATE TABLE pending_annotation_documents (
            content_hash TEXT PRIMARY KEY,
            file_name TEXT NOT NULL,
            annotations_json TEXT NOT NULL,
            imported_at INTEGER NOT NULL
        );
        ",
    )
    .map_err(|e| format!("v3 schema: {e}"))
}

fn migrate_v4(tx: &Transaction<'_>) -> Result<(), String> {
    tx.execute_batch(
        "
        CREATE TABLE epub_text (
            document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
            spine_index INTEGER NOT NULL,
            chapter_title TEXT NOT NULL DEFAULT '',
            text TEXT NOT NULL,
            PRIMARY KEY (document_id, spine_index)
        );

        CREATE VIRTUAL TABLE epub_text_fts USING fts5(
            text,
            content='epub_text',
            content_rowid='rowid',
            tokenize='unicode61'
        );

        CREATE TRIGGER epub_text_ai AFTER INSERT ON epub_text BEGIN
            INSERT INTO epub_text_fts(rowid, text) VALUES (new.rowid, new.text);
        END;

        CREATE TRIGGER epub_text_ad AFTER DELETE ON epub_text BEGIN
            INSERT INTO epub_text_fts(epub_text_fts, rowid, text)
            VALUES ('delete', old.rowid, old.text);
        END;

        CREATE TRIGGER epub_text_au AFTER UPDATE ON epub_text BEGIN
            INSERT INTO epub_text_fts(epub_text_fts, rowid, text)
            VALUES ('delete', old.rowid, old.text);
            INSERT INTO epub_text_fts(rowid, text) VALUES (new.rowid, new.text);
        END;
        ",
    )
    .map_err(|e| format!("v4 schema: {e}"))
}

fn migrate_v5(tx: &Transaction<'_>) -> Result<(), String> {
    tx.execute_batch(
        "
        CREATE TABLE md_index_files (
            path TEXT PRIMARY KEY,
            workspace_root TEXT NOT NULL,
            mtime INTEGER NOT NULL DEFAULT 0,
            size INTEGER NOT NULL DEFAULT 0,
            title TEXT NOT NULL DEFAULT '',
            headings_json TEXT NOT NULL DEFAULT '[]',
            indexed_at INTEGER NOT NULL
        );
        CREATE INDEX idx_md_index_files_workspace ON md_index_files(workspace_root);

        CREATE TABLE md_links (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_path TEXT NOT NULL REFERENCES md_index_files(path) ON DELETE CASCADE,
            line INTEGER NOT NULL,
            col INTEGER NOT NULL DEFAULT 0,
            target_raw TEXT NOT NULL,
            target_norm TEXT NOT NULL,
            heading TEXT NOT NULL DEFAULT '',
            alias TEXT NOT NULL DEFAULT '',
            kind TEXT NOT NULL CHECK (kind IN ('wikilink', 'markdown')),
            context TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX idx_md_links_source ON md_links(source_path);
        CREATE INDEX idx_md_links_target_norm ON md_links(target_norm);

        CREATE TABLE md_tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_path TEXT NOT NULL REFERENCES md_index_files(path) ON DELETE CASCADE,
            line INTEGER NOT NULL,
            checked INTEGER NOT NULL CHECK (checked IN (0, 1)),
            text TEXT NOT NULL,
            due_date TEXT,
            raw_line_hash TEXT NOT NULL
        );
        CREATE INDEX idx_md_tasks_source ON md_tasks(source_path);
        CREATE INDEX idx_md_tasks_due_date ON md_tasks(due_date) WHERE due_date IS NOT NULL;
        CREATE INDEX idx_md_tasks_checked_due ON md_tasks(checked, due_date);
        ",
    )
    .map_err(|e| format!("v5 schema: {e}"))
}

pub fn backup_path(db_path: &Path, old_version: u32) -> PathBuf {
    let mut name = db_path.as_os_str().to_os_string();
    name.push(format!(".bak-v{old_version}"));
    PathBuf::from(name)
}

fn sidecar_path(db_path: &Path, suffix: &str) -> PathBuf {
    let mut name = db_path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

#[cfg(unix)]
pub(crate) fn set_file_mode_0600(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if path.exists() {
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
}

#[cfg(not(unix))]
pub(crate) fn set_file_mode_0600(_path: &Path) {}

fn ensure_private_file(path: &Path) -> Result<(), String> {
    let mut opts = OpenOptions::new();
    opts.create(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)
        .map_err(|e| format!("create {}: {e}", path.display()))?;
    set_file_mode_0600(path);
    Ok(())
}

/// Copies `src` to `dst` with 0600 permissions from creation so backups and
/// restored databases are never briefly world-readable.
fn copy_private(src: &Path, dst: &Path) -> Result<(), String> {
    let mut reader =
        std::fs::File::open(src).map_err(|e| format!("open {}: {e}", src.display()))?;
    let mut opts = OpenOptions::new();
    opts.create(true).write(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut writer = opts
        .open(dst)
        .map_err(|e| format!("create {}: {e}", dst.display()))?;
    set_file_mode_0600(dst);
    io::copy(&mut reader, &mut writer)
        .map_err(|e| format!("copy {} -> {}: {e}", src.display(), dst.display()))?;
    writer
        .sync_all()
        .map_err(|e| format!("sync {}: {e}", dst.display()))?;
    Ok(())
}

/// Configures SQLite pragmas. The busy handler is installed through the
/// SQLite API before changing journal mode. Switching to WAL can still return
/// `SQLITE_BUSY` directly while it takes its short-lived exclusive lock, so
/// lock contention is retried within one shared five-second deadline.
fn configure_connection(conn: &Connection) -> Result<(), String> {
    conn.busy_timeout(Duration::from_millis(5000))
        .map_err(|e| format!("configure busy timeout: {e}"))?;

    let deadline = Instant::now() + Duration::from_secs(5);
    let mut last_lock_error = String::from("database is locked");
    loop {
        let now = Instant::now();
        if now >= deadline {
            return Err(format!("configure pragmas: {last_lock_error}"));
        }
        let remaining = deadline - now;
        conn.busy_timeout(remaining)
            .map_err(|e| format!("configure busy timeout: {e}"))?;

        match conn.execute_batch(
            "
            PRAGMA foreign_keys = ON;
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            ",
        ) {
            Ok(()) => {
                conn.busy_timeout(Duration::from_millis(5000))
                    .map_err(|e| format!("configure busy timeout: {e}"))?;
                return Ok(());
            }
            Err(err) if is_lock_contention(&err) => {
                last_lock_error = err.to_string();
                let remaining = deadline.saturating_duration_since(Instant::now());
                std::thread::sleep(Duration::from_millis(10).min(remaining));
            }
            Err(err) => return Err(format!("configure pragmas: {err}")),
        }
    }
}

fn is_lock_contention(err: &Error) -> bool {
    matches!(
        err.sqlite_error_code(),
        Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)
    )
}

fn read_schema_version(conn: &Connection) -> Result<u32, String> {
    let has_table: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_version')",
            [],
            |row| row.get(0),
        )
        .map_err(|e| format!("check schema_version table: {e}"))?;
    if !has_table {
        return Ok(0);
    }
    let raw: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_version",
            [],
            |row| row.get(0),
        )
        .map_err(|e| format!("read schema_version: {e}"))?;
    u32::try_from(raw).map_err(|_| format!("invalid negative schema_version: {raw}"))
}

fn open_configured(db_path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(db_path).map_err(|e| format!("open {}: {e}", db_path.display()))?;
    configure_connection(&conn)?;
    set_file_mode_0600(db_path);
    set_file_mode_0600(&sidecar_path(db_path, "-wal"));
    set_file_mode_0600(&sidecar_path(db_path, "-shm"));
    Ok(conn)
}

fn remove_wal_sidecars(db_path: &Path) {
    for suffix in ["-wal", "-shm"] {
        let p = sidecar_path(db_path, suffix);
        if p.exists() {
            let _ = std::fs::remove_file(&p);
        }
    }
}

/// Writes a self-contained SQLite backup of `db_path` (including committed WAL
/// frames) to `backup` while the caller holds an `IMMEDIATE` write lock on
/// `db_path`. Uses a 0600 temp file and atomic rename so `backup` is never
/// partially written or world-readable.
fn create_online_backup(db_path: &Path, backup: &Path) -> Result<(), String> {
    let seq = BACKUP_SEQ.fetch_add(1, Ordering::Relaxed);
    let mut tmp_name = backup.as_os_str().to_os_string();
    tmp_name.push(format!(".tmp-{}-{seq}", std::process::id()));
    let tmp = PathBuf::from(tmp_name);

    let res = (|| -> Result<(), String> {
        ensure_private_file(&tmp)?;
        let src = Connection::open_with_flags(
            db_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|e| format!("open backup source {}: {e}", db_path.display()))?;
        let mut dst = Connection::open(&tmp)
            .map_err(|e| format!("open backup target {}: {e}", tmp.display()))?;
        dst.execute_batch("PRAGMA journal_mode = DELETE;")
            .map_err(|e| format!("configure backup target: {e}"))?;
        {
            let b = Backup::new(&src, &mut dst)
                .map_err(|e| format!("init backup {}: {e}", backup.display()))?;
            b.run_to_completion(100, Duration::ZERO, None)
                .map_err(|e| format!("run backup {}: {e}", backup.display()))?;
        }
        drop(dst);
        drop(src);
        remove_wal_sidecars(&tmp);
        set_file_mode_0600(&tmp);
        std::fs::rename(&tmp, backup).map_err(|e| {
            format!(
                "rename backup {} -> {}: {e}",
                tmp.display(),
                backup.display()
            )
        })?;
        set_file_mode_0600(backup);
        Ok(())
    })();

    if res.is_err() {
        let _ = std::fs::remove_file(&tmp);
        remove_wal_sidecars(&tmp);
    }
    res
}

/// Restores `db_path` from `backup` if rollback alone did not leave a readable
/// database at `expected_version`. Never overwrites a database that another
/// process has validly migrated.
fn restore_if_needed(
    db_path: &Path,
    backup: &Path,
    mut conn: Connection,
    expected_version: u32,
) -> Result<(), String> {
    if let Ok(ver) = read_schema_version(&conn) {
        if ver == expected_version {
            // Single-transaction rollback already restored the exact
            // pre-migration state atomically without risking a race against
            // concurrent openers.
            return Ok(());
        }
        if ver > expected_version {
            // Another process validly migrated after our rollback; do not
            // clobber its committed schema.
            return Ok(());
        }
    }

    // Database appears damaged or inconsistent: restore from backup using
    // SQLite's backup API first, falling back to file copy if needed.
    if let Ok(src) = Connection::open_with_flags(
        backup,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) {
        if let Ok(b) = Backup::new(&src, &mut conn) {
            if b.run_to_completion(100, Duration::ZERO, None).is_ok() {
                set_file_mode_0600(db_path);
                return Ok(());
            }
        }
    }

    drop(conn);
    remove_wal_sidecars(db_path);
    copy_private(backup, db_path)
}

/// Opens `db_path` with 0600 permissions and WAL mode, and runs any pending
/// migrations serialized under an `IMMEDIATE` write transaction. Re-reads
/// `schema_version` after acquiring the write lock so concurrent launches do
/// not double-migrate or restore a stale backup over a winner's database.
pub fn open_and_migrate(db_path: &Path, migrations: &[Migration]) -> Result<Connection, String> {
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("create metadata dir {}: {e}", parent.display()))?;
    }
    let had_data_before = db_path.metadata().map(|m| m.len() > 0).unwrap_or(false);
    ensure_private_file(db_path)?;

    let mut conn = open_configured(db_path)?;
    let target = migrations.last().map(|m| m.version).unwrap_or(0);

    // Fast path: already at target version (no write lock needed).
    let initial = read_schema_version(&conn)?;
    if initial > target {
        return Err(format!(
            "database schema version {initial} is newer than supported version {target}"
        ));
    }
    if initial == target {
        return Ok(conn);
    }

    // Serialize concurrent migrators with an IMMEDIATE write lock, then
    // re-read `schema_version` under that lock.
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("begin migration transaction: {e}"))?;

    let current = read_schema_version(&tx)?;
    if current > target {
        return Err(format!(
            "database schema version {current} is newer than supported version {target}"
        ));
    }
    if current == target {
        // Another process finished migrating while we waited for the lock.
        drop(tx);
        return Ok(conn);
    }

    // Snapshot the committed pre-migration state while holding the write lock.
    let backup = backup_path(db_path, current);
    create_online_backup(db_path, &backup)?;

    let migrate_result = (|| -> Result<(), String> {
        for m in migrations.iter().filter(|m| m.version > current) {
            (m.up)(&tx).map_err(|e| format!("migration v{} ({}): {e}", m.version, m.name))?;
        }
        tx.execute("DELETE FROM schema_version", [])
            .map_err(|e| format!("clear schema_version: {e}"))?;
        tx.execute(
            "INSERT INTO schema_version (version) VALUES (?1)",
            [i64::from(target)],
        )
        .map_err(|e| format!("write schema_version {target}: {e}"))?;
        Ok(())
    })();

    let final_result = match migrate_result {
        Ok(()) => tx
            .commit()
            .map_err(|e| format!("commit migration to v{target}: {e}")),
        Err(err) => {
            let _ = tx.rollback();
            Err(err)
        }
    };

    if let Err(err) = final_result {
        if let Err(restore_err) = restore_if_needed(db_path, &backup, conn, current) {
            return Err(format!("{err}; restore backup failed: {restore_err}"));
        }
        return Err(format!(
            "{err} (rolled back; backup at {})",
            backup.display()
        ));
    }

    // Brand-new empty database created during this launch: remove the empty
    // v0 backup once initial setup succeeds; keep real pre-upgrade backups.
    if current == 0 && !had_data_before {
        let _ = std::fs::remove_file(&backup);
    }

    set_file_mode_0600(db_path);
    set_file_mode_0600(&sidecar_path(db_path, "-wal"));
    set_file_mode_0600(&sidecar_path(db_path, "-shm"));
    Ok(conn)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU64;

    fn schema_test_dir(tag: &str) -> PathBuf {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("wb-schema-test-{}-{}-{n}", tag, std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn migrates_v3_to_v4_preserving_existing_data_with_backup_and_triggers() {
        let dir = schema_test_dir("v3-to-v4");
        let db = dir.join("metadata.sqlite");

        // 1. Seed a v3 database with existing PDF document, reading state, annotation, and pdf_text.
        {
            let conn = open_and_migrate(&db, &MIGRATIONS[..3]).unwrap();
            assert_eq!(read_schema_version(&conn).unwrap(), 3);
            conn.execute(
                "INSERT INTO documents (id, content_hash, path, kind, size, mtime, last_opened_at)
                 VALUES ('doc-pdf-1', 'hash-pdf-1', '/ws/paper.pdf', 'pdf', 1200, 100, 1000)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO reading_state (document_id, state_json, updated_at)
                 VALUES ('doc-pdf-1', '{\"page\":4}', 1000)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO pdf_text (document_id, page_index, text)
                 VALUES ('doc-pdf-1', 0, 'existing pdf paragraph')",
                [],
            )
            .unwrap();
        }

        // 2. Reopen with v4 migrations: must create bak-v3, keep existing PDF rows,
        //    and create epub_text + epub_text_fts + sync triggers.
        {
            let conn = open_and_migrate(&db, &MIGRATIONS[..4]).unwrap();
            assert_eq!(read_schema_version(&conn).unwrap(), 4);
            assert!(
                backup_path(&db, 3).exists(),
                "pre-upgrade metadata.sqlite.bak-v3 must be written"
            );

            let pdf_text: String = conn
                .query_row(
                    "SELECT text FROM pdf_text WHERE document_id = 'doc-pdf-1' AND page_index = 0",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(pdf_text, "existing pdf paragraph");

            // Insert an EPUB document + chapter text and verify FTS5 + update + cascade delete triggers.
            conn.execute(
                "INSERT INTO documents (id, content_hash, path, kind, size, mtime, last_opened_at)
                 VALUES ('doc-epub-1', 'hash-epub-1', '/ws/book.epub', 'epub', 4096, 200, 2000)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO epub_text (document_id, spine_index, chapter_title, text)
                 VALUES ('doc-epub-1', 0, 'Chapter 1', 'distributed consensus algorithm')",
                [],
            )
            .unwrap();
            let hits: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM epub_text_fts WHERE epub_text_fts MATCH 'consensus'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(hits, 1);

            // Update trigger replaces old tokens cleanly.
            conn.execute(
                "UPDATE epub_text SET text = 'raft leader election' WHERE document_id = 'doc-epub-1' AND spine_index = 0",
                [],
            )
            .unwrap();
            let old_hits: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM epub_text_fts WHERE epub_text_fts MATCH 'consensus'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            let new_hits: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM epub_text_fts WHERE epub_text_fts MATCH 'election'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(old_hits, 0);
            assert_eq!(new_hits, 1);

            // Cascade delete on documents purges both epub_text and epub_text_fts.
            conn.execute("DELETE FROM documents WHERE id = 'doc-epub-1'", [])
                .unwrap();
            let after_del: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM epub_text_fts WHERE epub_text_fts MATCH 'election'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(after_del, 0);
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn failed_v4_migration_rolls_back_to_v3_and_preserves_backup() {
        let dir = schema_test_dir("v4-rollback");
        let db = dir.join("metadata.sqlite");

        {
            let conn = open_and_migrate(&db, &MIGRATIONS[..3]).unwrap();
            assert_eq!(read_schema_version(&conn).unwrap(), 3);
            conn.execute(
                "INSERT INTO documents (id, content_hash, path, kind, size, mtime, last_opened_at)
                 VALUES ('doc-keep', 'h-keep', '/ws/keep.pdf', 'pdf', 100, 1, 1)",
                [],
            )
            .unwrap();
        }

        fn failing_v4(tx: &Transaction<'_>) -> Result<(), String> {
            migrate_v4(tx)?;
            Err("simulated v4 failure".to_string())
        }

        let bad = [
            MIGRATIONS[0],
            MIGRATIONS[1],
            MIGRATIONS[2],
            Migration {
                version: 4,
                name: "failing_v4",
                up: failing_v4,
            },
        ];
        let err = open_and_migrate(&db, &bad).unwrap_err();
        assert!(err.contains("simulated v4 failure"));
        assert!(backup_path(&db, 3).exists());

        // Database must remain cleanly at v3 without partial epub_text tables.
        let conn = Connection::open(&db).unwrap();
        assert_eq!(read_schema_version(&conn).unwrap(), 3);
        let epub_table_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'epub_text')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!epub_table_exists);
        let kept: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM documents WHERE id = 'doc-keep'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(kept, 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrates_v4_to_v5_preserving_existing_data_with_backup_and_cascade() {
        let dir = schema_test_dir("v4-to-v5");
        let db = dir.join("metadata.sqlite");

        {
            let conn = open_and_migrate(&db, &MIGRATIONS[..4]).unwrap();
            assert_eq!(read_schema_version(&conn).unwrap(), 4);
            conn.execute(
                "INSERT INTO documents (id, content_hash, path, kind, size, mtime, last_opened_at)
                 VALUES ('doc-epub-keep', 'h-epub', '/ws/book.epub', 'epub', 2048, 100, 1000)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO epub_text (document_id, spine_index, chapter_title, text)
                 VALUES ('doc-epub-keep', 0, 'Intro', 'preserved epub text')",
                [],
            )
            .unwrap();
        }

        {
            let conn = open_and_migrate(&db, MIGRATIONS).unwrap();
            assert_eq!(read_schema_version(&conn).unwrap(), 5);
            assert!(
                backup_path(&db, 4).exists(),
                "pre-upgrade metadata.sqlite.bak-v4 must be written"
            );

            let preserved: String = conn
                .query_row(
                    "SELECT text FROM epub_text WHERE document_id = 'doc-epub-keep' AND spine_index = 0",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(preserved, "preserved epub text");

            // Insert indexed markdown file + link + task, then verify ON DELETE CASCADE.
            conn.execute(
                "INSERT INTO md_index_files (path, workspace_root, mtime, size, title, headings_json, indexed_at)
                 VALUES ('/ws/a.md', '/ws', 1000, 128, 'Doc A', '[\"Doc A\",\"Details\"]', 2000)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO md_links (source_path, line, col, target_raw, target_norm, heading, alias, kind, context)
                 VALUES ('/ws/a.md', 3, 2, 'b', 'b', 'intro', 'Doc B', 'wikilink', 'See [[b#intro|Doc B]]')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO md_tasks (source_path, line, checked, text, due_date, raw_line_hash)
                 VALUES ('/ws/a.md', 5, 0, 'Ship v0.8 📅 2026-12-22', '2026-12-22', 'deadbeef')",
                [],
            )
            .unwrap();

            conn.execute("DELETE FROM md_index_files WHERE path = '/ws/a.md'", [])
                .unwrap();
            let remaining_links: i64 = conn
                .query_row("SELECT COUNT(*) FROM md_links", [], |r| r.get(0))
                .unwrap();
            let remaining_tasks: i64 = conn
                .query_row("SELECT COUNT(*) FROM md_tasks", [], |r| r.get(0))
                .unwrap();
            assert_eq!(remaining_links, 0);
            assert_eq!(remaining_tasks, 0);
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn failed_v5_migration_rolls_back_to_v4_and_preserves_backup() {
        let dir = schema_test_dir("v5-rollback");
        let db = dir.join("metadata.sqlite");

        {
            let conn = open_and_migrate(&db, &MIGRATIONS[..4]).unwrap();
            assert_eq!(read_schema_version(&conn).unwrap(), 4);
            conn.execute(
                "INSERT INTO documents (id, content_hash, path, kind, size, mtime, last_opened_at)
                 VALUES ('doc-keep-v4', 'h-keep-v4', '/ws/keep.epub', 'epub', 100, 1, 1)",
                [],
            )
            .unwrap();
        }

        fn failing_v5(tx: &Transaction<'_>) -> Result<(), String> {
            migrate_v5(tx)?;
            Err("simulated v5 failure".to_string())
        }

        let bad = [
            MIGRATIONS[0],
            MIGRATIONS[1],
            MIGRATIONS[2],
            MIGRATIONS[3],
            Migration {
                version: 5,
                name: "failing_v5",
                up: failing_v5,
            },
        ];
        let err = open_and_migrate(&db, &bad).unwrap_err();
        assert!(err.contains("simulated v5 failure"));
        assert!(backup_path(&db, 4).exists());

        let conn = Connection::open(&db).unwrap();
        assert_eq!(read_schema_version(&conn).unwrap(), 4);
        let md_table_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'md_index_files')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!md_table_exists);
        let kept: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM documents WHERE id = 'doc-keep-v4'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(kept, 1);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
