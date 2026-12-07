//! Metadata SQLite schema and versioned migration runner (ADR 0005 §2.2, §2.4).
//!
//! Before applying pending migrations to an existing database, the database is
//! checkpointed and copied to `metadata.sqlite.bak-v<old>`. If any migration
//! step fails, the backup is restored and the caller marks metadata as
//! unavailable so the app still starts normally.

use rusqlite::{Connection, Transaction, TransactionBehavior};
use std::fs::OpenOptions;
use std::io;
use std::path::{Path, PathBuf};

pub struct Migration {
    pub version: u32,
    pub name: &'static str,
    pub up: fn(&Transaction<'_>) -> Result<(), String>,
}

pub const MIGRATIONS: &[Migration] = &[Migration {
    version: 1,
    name: "initial_v1",
    up: migrate_v1,
}];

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

fn configure_connection(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
        PRAGMA busy_timeout = 5000;
        PRAGMA synchronous = NORMAL;
        ",
    )
    .map_err(|e| format!("configure pragmas: {e}"))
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

/// Opens `db_path` with 0600 permissions and WAL mode, and runs any pending
/// migrations in version order. On migration failure, restores the
/// pre-migration backup (`metadata.sqlite.bak-v<old>`) before returning `Err`.
pub fn open_and_migrate(db_path: &Path, migrations: &[Migration]) -> Result<Connection, String> {
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("create metadata dir {}: {e}", parent.display()))?;
    }
    let existed_before = db_path.exists();
    if !existed_before {
        ensure_private_file(db_path)?;
    } else {
        set_file_mode_0600(db_path);
    }

    let conn = open_configured(db_path)?;
    let current = read_schema_version(&conn)?;
    let target = migrations.last().map(|m| m.version).unwrap_or(0);

    if current > target {
        return Err(format!(
            "database schema version {current} is newer than supported version {target}"
        ));
    }
    if current == target {
        return Ok(conn);
    }

    // Flush WAL and close the connection before copying so the backup is a
    // single self-contained SQLite file.
    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    drop(conn);

    let backup = backup_path(db_path, current);
    copy_private(db_path, &backup)?;

    let mut conn = match open_configured(db_path) {
        Ok(c) => c,
        Err(e) => {
            let _ = restore_from_backup(db_path, &backup);
            return Err(e);
        }
    };

    for m in migrations.iter().filter(|m| m.version > current) {
        let step_result = (|| -> Result<(), String> {
            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|e| format!("begin migration v{} ({}): {e}", m.version, m.name))?;
            (m.up)(&tx)?;
            tx.execute("DELETE FROM schema_version", [])
                .map_err(|e| format!("clear schema_version: {e}"))?;
            tx.execute(
                "INSERT INTO schema_version (version) VALUES (?1)",
                [i64::from(m.version)],
            )
            .map_err(|e| format!("write schema_version {}: {e}", m.version))?;
            tx.commit()
                .map_err(|e| format!("commit migration v{} ({}): {e}", m.version, m.name))?;
            Ok(())
        })();

        if let Err(err) = step_result {
            drop(conn);
            if let Err(restore_err) = restore_from_backup(db_path, &backup) {
                return Err(format!(
                    "migration v{} ({}) failed: {err}; restore backup failed: {restore_err}",
                    m.version, m.name
                ));
            }
            return Err(format!(
                "migration v{} ({}) failed (restored backup {}): {err}",
                m.version,
                m.name,
                backup.display()
            ));
        }
    }

    // Fresh empty database created during this launch: drop the empty v0
    // backup once initial setup succeeds; keep real pre-upgrade backups.
    if current == 0 && !existed_before {
        let _ = std::fs::remove_file(&backup);
    }

    set_file_mode_0600(db_path);
    set_file_mode_0600(&sidecar_path(db_path, "-wal"));
    set_file_mode_0600(&sidecar_path(db_path, "-shm"));
    Ok(conn)
}

fn restore_from_backup(db_path: &Path, backup: &Path) -> Result<(), String> {
    remove_wal_sidecars(db_path);
    copy_private(backup, db_path)
}
