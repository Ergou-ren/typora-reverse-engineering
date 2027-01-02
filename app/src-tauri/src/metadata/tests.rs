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

fn migrated_memory_conn() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
    {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        for migration in MIGRATIONS {
            (migration.up)(&tx).unwrap();
        }
        tx.commit().unwrap();
    }
    conn
}

fn insert_test_document(
    conn: &Connection,
    id: &str,
    content_hash: Option<&str>,
    path: &str,
    last_opened_at: i64,
) {
    conn.execute(
        "INSERT INTO documents (id, content_hash, path, kind, size, mtime, last_opened_at)
         VALUES (?1, ?2, ?3, 'pdf', 100, 10, ?4)",
        (id, content_hash, path, last_opened_at),
    )
    .unwrap();
}

fn insert_test_annotation(conn: &Connection, id: &str, document_id: &str) {
    conn.execute(
        "INSERT INTO annotations
         (id, document_id, kind, color, page_index, anchor_json, note, unlocated, created_at, updated_at)
         VALUES (?1, ?2, 'highlight', 'yellow', 0, '{}', '', 0, 1, 1)",
        (id, document_id),
    )
    .unwrap();
}

fn count_rows(conn: &Connection, sql: &str, params: &[&dyn rusqlite::ToSql]) -> i64 {
    conn.query_row(sql, params, |row| row.get(0)).unwrap()
}

fn resolve_other_file(path: &str) -> std::io::Result<PathBuf> {
    Ok(PathBuf::from(path))
}

fn resolve_missing_file(_path: &str) -> std::io::Result<PathBuf> {
    Err(std::io::Error::new(
        std::io::ErrorKind::NotFound,
        "missing test file",
    ))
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

    // Inspect SQLite directly: WAL mode, schema_version = 4, all tables + FTS5.
    {
        let conn = Connection::open(dir.join(DB_FILE_NAME)).unwrap();
        let mode: String = conn
            .query_row("PRAGMA journal_mode;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(mode.to_ascii_lowercase(), "wal");

        let ver: i64 = conn
            .query_row("SELECT version FROM schema_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(ver, 5);

        for table in [
            "documents",
            "annotations",
            "reading_state",
            "bookmarks",
            "pdf_text",
            "pdf_text_fts",
            "epub_text",
            "epub_text_fts",
            "md_index_files",
            "md_links",
            "md_tasks",
            "schema_version",
            "pending_annotation_documents",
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

    // Second launch with poisoned migrations proves none is re-run.
    fn panic_if_rerun(_tx: &Transaction<'_>) -> Result<(), String> {
        Err("migration must not re-run on existing v3 db".to_string())
    }
    let relaunch_migrations = [
        Migration {
            version: 1,
            name: "poison_v1",
            up: panic_if_rerun,
        },
        Migration {
            version: 2,
            name: "poison_v2",
            up: panic_if_rerun,
        },
        Migration {
            version: 3,
            name: "poison_v3",
            up: panic_if_rerun,
        },
        Migration {
            version: 4,
            name: "poison_v4",
            up: panic_if_rerun,
        },
        Migration {
            version: 5,
            name: "poison_v5",
            up: panic_if_rerun,
        },
    ];
    let st2 = MetadataState::open_with_migrations(dir.clone(), &relaunch_migrations);
    assert!(st2.is_available(), "relaunch must not re-run migrations");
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

    fn ok_v5(tx: &Transaction<'_>) -> Result<(), String> {
        tx.execute_batch("CREATE TABLE temp_v5 (x INTEGER);")
            .map_err(|e| e.to_string())
    }
    fn failing_v6(tx: &Transaction<'_>) -> Result<(), String> {
        // Mutate schema before failing to prove backup restoration undoes
        // both earlier committed steps (v5) and partial work.
        tx.execute_batch("ALTER TABLE documents ADD COLUMN broken TEXT;")
            .map_err(|e| e.to_string())?;
        Err("injected migration failure".to_string())
    }

    let bad_migrations = [
        MIGRATIONS[0],
        MIGRATIONS[1],
        MIGRATIONS[2],
        MIGRATIONS[3],
        MIGRATIONS[4],
        Migration {
            version: 6,
            name: "ok_v6",
            up: ok_v5,
        },
        Migration {
            version: 7,
            name: "failing_v7",
            up: failing_v6,
        },
    ];

    // Opening with failing migrations must not panic; state becomes unavailable.
    let failed_state = MetadataState::open_with_migrations(dir.clone(), &bad_migrations);
    assert!(!failed_state.is_available());

    let backup = schema::backup_path(&dir.join(DB_FILE_NAME), 5);
    assert!(backup.exists(), "metadata.sqlite.bak-v5 must exist");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&backup).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "backup must be 0600");
    }
    // Backup itself must be a complete, readable pre-upgrade snapshot (including WAL data).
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

    // Verify v5's `temp_v5` table was completely rolled back by backup restore.
    drop(recovered);
    let conn = Connection::open(dir.join(DB_FILE_NAME)).unwrap();
    let has_v5_table: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'temp_v5')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(!has_v5_table, "backup restore must undo v5 table");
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
fn unchanged_size_and_mtime_skip_hash_reconciliation() {
    let dbdir = testdir("hash-fast-path-db");
    let ws = testdir("hash-fast-path-ws");
    let grants = Grants::new();
    grants.grant(&ws);

    let file = ws.join("large.pdf");
    std::fs::write(&file, b"%PDF-1.7 unchanged fast path").unwrap();

    let st = MetadataState::open(dbdir.clone());
    let (r1, canon1, f1) =
        resolve_document_checked(&st, &grants, file.to_str().unwrap(), "pdf").unwrap();
    assert!(!r1.content_hash_fresh, "first open has no stored hash");
    let ev1 = st
        .reconcile_hash_if_needed_sync(&r1, &canon1, "pdf".into(), f1)
        .unwrap()
        .expect("first open must compute and save the hash");
    assert!(!ev1.possibly_outdated);

    // Same size and mtime: production reconciliation returns no event and
    // therefore does not hash or emit a metadata update.
    let (r2, canon2, f2) =
        resolve_document_checked(&st, &grants, file.to_str().unwrap(), "pdf").unwrap();
    assert_eq!(r2.id, r1.id);
    assert!(
        r2.content_hash_fresh,
        "same size and mtime with a stored hash must use the fast path"
    );
    assert!(f2.is_some(), "test must still pass an open file handle");
    let skipped = st
        .reconcile_hash_if_needed_sync(&r2, &canon2, "pdf".into(), f2)
        .unwrap();
    assert!(
        skipped.is_none(),
        "unchanged file metadata must skip hash reconciliation and emit no event"
    );

    // Only mtime changed: compute the hash again. Because bytes are the
    // same, the document is not outdated, but its stored mtime is refreshed.
    let changed_mtime =
        std::fs::metadata(&file).unwrap().modified().unwrap() + std::time::Duration::from_secs(5);
    std::fs::File::options()
        .write(true)
        .open(&file)
        .unwrap()
        .set_modified(changed_mtime)
        .unwrap();
    let (r3, canon3, f3) =
        resolve_document_checked(&st, &grants, file.to_str().unwrap(), "pdf").unwrap();
    assert!(
        !r3.content_hash_fresh,
        "mtime-only change must bypass the fast path"
    );
    let ev3 = st
        .reconcile_hash_if_needed_sync(&r3, &canon3, "pdf".into(), f3)
        .unwrap()
        .expect("mtime-only change must recompute the hash");
    assert!(
        !ev3.possibly_outdated,
        "same bytes after an mtime-only change are not outdated"
    );

    // Content and size changed: compute the hash again and report the file
    // as possibly outdated.
    std::fs::write(&file, b"%PDF-1.7 changed fast path with more bytes").unwrap();
    let (r4, canon4, f4) =
        resolve_document_checked(&st, &grants, file.to_str().unwrap(), "pdf").unwrap();
    assert!(
        !r4.content_hash_fresh,
        "size/content change must bypass the fast path"
    );
    let ev4 = st
        .reconcile_hash_if_needed_sync(&r4, &canon4, "pdf".into(), f4)
        .unwrap()
        .expect("changed content must recompute the hash");
    assert_eq!(ev4.id, r1.id);
    assert!(ev4.possibly_outdated);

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
    let err = resolve_document_checked(&st, &grants, file.to_str().unwrap(), "pdf").unwrap_err();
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
fn concurrent_upgrade_serializes_and_runs_v3_once() {
    use std::sync::atomic::AtomicUsize;
    use std::sync::{Arc, Barrier};

    static V3_RUNS: AtomicUsize = AtomicUsize::new(0);
    V3_RUNS.store(0, Ordering::SeqCst);

    fn slow_v3(tx: &Transaction<'_>) -> Result<(), String> {
        V3_RUNS.fetch_add(1, Ordering::SeqCst);
        std::thread::sleep(std::time::Duration::from_millis(30));
        tx.execute_batch("CREATE TABLE v3_marker (id INTEGER PRIMARY KEY);")
            .map_err(|e| e.to_string())
    }

    let dir = testdir("concurrent-v3");
    let doc_id: String;
    {
        let st = MetadataState::open_with_migrations(dir.clone(), &MIGRATIONS[..2]);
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
                MIGRATIONS[0],
                MIGRATIONS[1],
                Migration {
                    version: 3,
                    name: "slow_v3",
                    up: slow_v3,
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
        V3_RUNS.load(Ordering::SeqCst),
        1,
        "v3 migration must run exactly once across concurrent upgrades"
    );
    let backup = schema::backup_path(&dir.join(DB_FILE_NAME), 2);
    assert!(backup.exists(), "pre-upgrade bak-v2 must exist");
    let bak_conn = Connection::open(&backup).unwrap();
    let bak_ver: i64 = bak_conn
        .query_row("SELECT version FROM schema_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(bak_ver, 2);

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

    fn gated_fail_v3(_tx: &Transaction<'_>) -> Result<(), String> {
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
        let st = MetadataState::open_with_migrations(dir.clone(), &MIGRATIONS[..2]);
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
        MIGRATIONS[0],
        MIGRATIONS[1],
        Migration {
            version: 3,
            name: "gated_fail_v3",
            up: gated_fail_v3,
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

fn sample_anchor(page: i64) -> Value {
    json!({
        "v": 1,
        "page": page,
        "rects": [[72.0, 620.0, 240.5, 634.25]],
        "quote": {
            "exact": "clean-room workbench",
            "prefix": "This is a ",
            "suffix": " for technical writers."
        }
    })
}

#[test]
fn annotations_crud_ordering_and_persistence_across_reopen() {
    let dbdir = testdir("annot-crud");
    let doc_id: String;
    let a1_id: String;
    let a2_id: String;
    {
        let st = MetadataState::open(dbdir.clone());
        let doc = st
            .resolve_by_path_sync("/ws/paper.pdf".into(), "pdf".into(), 1024, 100)
            .unwrap();
        doc_id = doc.id;

        assert!(st.annotations_list_sync(doc_id.clone()).unwrap().is_empty());

        // Insert on page 5 first, then page 2 — list must return page 2 before page 5.
        let a1 = st
            .annotation_upsert_sync(AnnotationUpsertInput {
                id: None,
                document_id: doc_id.clone(),
                kind: "highlight".into(),
                color: "yellow".into(),
                page_index: 4,
                anchor_json: sample_anchor(5),
                note: String::new(),
                unlocated: None,
            })
            .unwrap();
        a1_id = a1.id.clone();
        assert_eq!(a1.kind, "highlight");
        assert_eq!(a1.color, "yellow");
        assert_eq!(a1.page_index, 4);
        assert!(!a1.unlocated);
        assert!(a1.created_at > 0);
        assert_eq!(a1.created_at, a1.updated_at);

        let a2 = st
            .annotation_upsert_sync(AnnotationUpsertInput {
                id: Some("ann-custom-2".into()),
                document_id: doc_id.clone(),
                kind: "note".into(),
                color: "blue".into(),
                page_index: 1,
                anchor_json: sample_anchor(2),
                note: "Check proof".into(),
                unlocated: Some(false),
            })
            .unwrap();
        a2_id = a2.id.clone();
        assert_eq!(a2_id, "ann-custom-2");

        let listed = st.annotations_list_sync(doc_id.clone()).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].id, a2_id);
        assert_eq!(listed[1].id, a1_id);

        // Update a1: change color, add note, upgrade kind, update rects, mark unlocated -> preserves created_at.
        let mut updated_anchor = sample_anchor(5);
        updated_anchor["rects"] = json!([[80.0, 610.0, 250.0, 624.0]]);
        let a1_updated = st
            .annotation_upsert_sync(AnnotationUpsertInput {
                id: Some(a1_id.clone()),
                document_id: doc_id.clone(),
                kind: "note".into(),
                color: "pink".into(),
                page_index: 4,
                anchor_json: updated_anchor.clone(),
                note: "Key finding".into(),
                unlocated: Some(true),
            })
            .unwrap();
        assert_eq!(a1_updated.created_at, a1.created_at);
        assert!(a1_updated.updated_at >= a1.updated_at);
        assert_eq!(a1_updated.color, "pink");
        assert_eq!(a1_updated.kind, "note");
        assert_eq!(a1_updated.note, "Key finding");
        assert!(a1_updated.unlocated);
        assert_eq!(a1_updated.anchor_json, updated_anchor);

        // Delete a2; deleting again is idempotent.
        st.annotation_delete_sync(a2_id.clone()).unwrap();
        st.annotation_delete_sync(a2_id.clone()).unwrap();

        let after_del = st.annotations_list_sync(doc_id.clone()).unwrap();
        assert_eq!(after_del.len(), 1);
        assert_eq!(after_del[0].id, a1_id);
        assert!(after_del[0].unlocated);
    }

    // Reopen database: remaining updated annotation (including unlocated=true) must persist.
    {
        let st2 = MetadataState::open(dbdir.clone());
        let persisted = st2.annotations_list_sync(doc_id.clone()).unwrap();
        assert_eq!(persisted.len(), 1);
        assert_eq!(persisted[0].id, a1_id);
        assert_eq!(persisted[0].color, "pink");
        assert_eq!(persisted[0].note, "Key finding");
        assert!(persisted[0].unlocated);

        // Deserializing input without `unlocated` leaves it as None and preserves
        // existing `unlocated = true` on update (so a stale copy's normal edit does
        // not clobber another copy's relocation state).
        let input_without_unlocated: AnnotationUpsertInput = serde_json::from_value(json!({
            "id": a1_id,
            "documentId": doc_id,
            "kind": "note",
            "color": "green",
            "pageIndex": 4,
            "anchorJson": sample_anchor(5),
            "note": "Edited without unlocated field"
        }))
        .unwrap();
        assert!(input_without_unlocated.unlocated.is_none());
        let preserved = st2.annotation_upsert_sync(input_without_unlocated).unwrap();
        assert!(preserved.unlocated);
        assert_eq!(preserved.color, "green");
        assert_eq!(preserved.note, "Edited without unlocated field");
        let after_preserve = st2.annotations_list_sync(doc_id.clone()).unwrap();
        assert!(after_preserve[0].unlocated);

        // Explicit `unlocated = false` clears the flag (e.g., after relocation succeeds).
        let cleared = st2
            .annotation_upsert_sync(AnnotationUpsertInput {
                id: Some(a1_id.clone()),
                document_id: doc_id.clone(),
                kind: "note".into(),
                color: "green".into(),
                page_index: 4,
                anchor_json: sample_anchor(5),
                note: "Relocated again".into(),
                unlocated: Some(false),
            })
            .unwrap();
        assert!(!cleared.unlocated);
        let after_clear = st2.annotations_list_sync(doc_id).unwrap();
        assert!(!after_clear[0].unlocated);
    }

    let _ = std::fs::remove_dir_all(&dbdir);
}

#[test]
fn annotations_validation_rejects_invalid_kind_color_anchor_and_cross_doc_id() {
    let dbdir = testdir("annot-val");
    let st = MetadataState::open(dbdir.clone());
    let doc1 = st
        .resolve_by_path_sync("/ws/doc1.pdf".into(), "pdf".into(), 10, 1)
        .unwrap();
    let doc2 = st
        .resolve_by_path_sync("/ws/doc2.pdf".into(), "pdf".into(), 10, 1)
        .unwrap();

    let make = |kind: &str, color: &str, page_index: i64, anchor: Value| AnnotationUpsertInput {
        id: None,
        document_id: doc1.id.clone(),
        kind: kind.into(),
        color: color.into(),
        page_index,
        anchor_json: anchor,
        note: String::new(),
        unlocated: None,
    };

    // Invalid kind
    assert!(st
        .annotation_upsert_sync(make("underline", "yellow", 0, sample_anchor(1)))
        .unwrap_err()
        .contains("kind"));
    assert!(st
        .annotation_upsert_sync(make("", "yellow", 0, sample_anchor(1)))
        .is_err());

    // Invalid color
    assert!(st
        .annotation_upsert_sync(make("highlight", "purple", 0, sample_anchor(1)))
        .unwrap_err()
        .contains("color"));
    assert!(st
        .annotation_upsert_sync(make("highlight", "#ff0000", 0, sample_anchor(1)))
        .is_err());

    // All 4 allowed colors succeed
    for c in ["yellow", "green", "blue", "pink"] {
        assert!(st
            .annotation_upsert_sync(make("highlight", c, 0, sample_anchor(1)))
            .is_ok());
    }

    // Invalid anchors
    let bad_anchors: Vec<(i64, Value)> = vec![
        (0, json!("not an object")),
        (
            0,
            json!({ "v": 2, "page": 1, "rects": [[0,0,10,10]], "quote": { "exact": "a", "prefix": "", "suffix": "" } }),
        ),
        (
            0,
            json!({ "v": 1, "page": 0, "rects": [[0,0,10,10]], "quote": { "exact": "a", "prefix": "", "suffix": "" } }),
        ),
        // pageIndex mismatch (page=3 expects page_index=2, not 1)
        (1, sample_anchor(3)),
        // empty rects
        (
            0,
            json!({ "v": 1, "page": 1, "rects": [], "quote": { "exact": "a", "prefix": "", "suffix": "" } }),
        ),
        // inverted rect (x2 <= x1)
        (
            0,
            json!({ "v": 1, "page": 1, "rects": [[10, 0, 10, 10]], "quote": { "exact": "a", "prefix": "", "suffix": "" } }),
        ),
        // inverted rect (y2 <= y1)
        (
            0,
            json!({ "v": 1, "page": 1, "rects": [[0, 20, 10, 10]], "quote": { "exact": "a", "prefix": "", "suffix": "" } }),
        ),
        // wrong rect tuple length
        (
            0,
            json!({ "v": 1, "page": 1, "rects": [[0, 0, 10]], "quote": { "exact": "a", "prefix": "", "suffix": "" } }),
        ),
        // empty exact quote
        (
            0,
            json!({ "v": 1, "page": 1, "rects": [[0,0,10,10]], "quote": { "exact": "   ", "prefix": "", "suffix": "" } }),
        ),
        // missing suffix
        (
            0,
            json!({ "v": 1, "page": 1, "rects": [[0,0,10,10]], "quote": { "exact": "hi", "prefix": "" } }),
        ),
        // unexpected top-level field
        (
            0,
            json!({ "v": 1, "page": 1, "rects": [[0,0,10,10]], "quote": { "exact": "hi", "prefix": "", "suffix": "" }, "extra": 1 }),
        ),
        // unexpected quote field
        (
            0,
            json!({ "v": 1, "page": 1, "rects": [[0,0,10,10]], "quote": { "exact": "hi", "prefix": "", "suffix": "", "foo": "bar" } }),
        ),
        // oversized prefix
        (
            0,
            json!({ "v": 1, "page": 1, "rects": [[0,0,10,10]], "quote": { "exact": "hi", "prefix": "x".repeat(MAX_QUOTE_CONTEXT_BYTES + 1), "suffix": "" } }),
        ),
    ];
    for (idx, (page_index, bad)) in bad_anchors.into_iter().enumerate() {
        assert!(
            st.annotation_upsert_sync(make("highlight", "yellow", page_index, bad))
                .is_err(),
            "bad anchor case {idx} must be rejected"
        );
    }

    // Invalid ids
    assert!(st.annotations_list_sync("../bad".into()).is_err());
    assert!(st.annotation_delete_sync("".into()).is_err());
    assert!(st.annotation_delete_sync("bad id!".into()).is_err());

    // Cross-document annotation id overwrite is rejected
    let saved = st
        .annotation_upsert_sync(AnnotationUpsertInput {
            id: Some("owned-by-doc1".into()),
            document_id: doc1.id.clone(),
            kind: "highlight".into(),
            color: "green".into(),
            page_index: 0,
            anchor_json: sample_anchor(1),
            note: String::new(),
            unlocated: None,
        })
        .unwrap();
    assert!(st
        .annotation_upsert_sync(AnnotationUpsertInput {
            id: Some(saved.id),
            document_id: doc2.id,
            kind: "highlight".into(),
            color: "yellow".into(),
            page_index: 0,
            anchor_json: sample_anchor(1),
            note: String::new(),
            unlocated: None,
        })
        .unwrap_err()
        .contains("different document"));

    drop(st);
    let _ = std::fs::remove_dir_all(&dbdir);
}

#[test]
fn move_and_rename_preserve_annotations_and_migrate_provisional_annotations() {
    let dbdir = testdir("annot-move-db");
    let ws = testdir("annot-move-ws");
    let grants = Grants::new();
    grants.grant(&ws);

    let orig = ws.join("orig.pdf");
    std::fs::write(&orig, b"%PDF-1.7 stable pdf bytes for annotations").unwrap();

    let st = MetadataState::open(dbdir.clone());
    let (r1, canon1, f1) =
        resolve_document_checked(&st, &grants, orig.to_str().unwrap(), "pdf").unwrap();
    let ev1 = st
        .reconcile_open_file_sync(r1.id.clone(), &canon1, "pdf".into(), f1.unwrap())
        .unwrap();
    assert_eq!(ev1.id, r1.id);

    let a_orig = st
        .annotation_upsert_sync(AnnotationUpsertInput {
            id: None,
            document_id: r1.id.clone(),
            kind: "note".into(),
            color: "yellow".into(),
            page_index: 2,
            anchor_json: sample_anchor(3),
            note: "Original note".into(),
            unlocated: None,
        })
        .unwrap();

    let moved = ws.join("renamed.pdf");
    std::fs::rename(&orig, &moved).unwrap();

    // Open at new path: provisional id created before hash finishes.
    let (r2, canon2, f2) =
        resolve_document_checked(&st, &grants, moved.to_str().unwrap(), "pdf").unwrap();
    assert_ne!(r2.id, r1.id);

    // User adds an annotation during the brief hashing window on provisional id.
    let a_prov = st
        .annotation_upsert_sync(AnnotationUpsertInput {
            id: None,
            document_id: r2.id.clone(),
            kind: "highlight".into(),
            color: "green".into(),
            page_index: 0,
            anchor_json: sample_anchor(1),
            note: String::new(),
            unlocated: None,
        })
        .unwrap();

    let ev2 = st
        .reconcile_open_file_sync(r2.id.clone(), &canon2, "pdf".into(), f2.unwrap())
        .unwrap();
    assert_eq!(ev2.id, r1.id);
    assert!(!ev2.possibly_outdated);

    // Both original and provisional annotations are now under the recovered doc id.
    let all = st.annotations_list_sync(ev2.id).unwrap();
    assert_eq!(all.len(), 2);
    assert_eq!(all[0].id, a_prov.id);
    assert_eq!(all[1].id, a_orig.id);

    drop(st);
    let _ = std::fs::remove_dir_all(&dbdir);
    let _ = std::fs::remove_dir_all(&ws);
}

fn exported_test_annotation(id: &str, page_index: i64, note: &str) -> ExportedAnnotation {
    ExportedAnnotation {
        id: id.to_string(),
        kind: "highlight".to_string(),
        color: "yellow".to_string(),
        page_index,
        anchor_json: sample_anchor(page_index + 1),
        note: note.to_string(),
        unlocated: false,
        created_at: 100,
        updated_at: 200,
    }
}

fn annotation_export_for_hash(
    hash: &str,
    annotations: Vec<ExportedAnnotation>,
) -> AnnotationExportFile {
    AnnotationExportFile {
        format: ANNOTATION_EXPORT_FORMAT.to_string(),
        version: 1,
        documents: vec![ExportedAnnotationDocument {
            content_hash: hash.to_string(),
            file_name: "paper.pdf".to_string(),
            annotations,
        }],
    }
}

#[test]
fn annotation_export_uses_versioned_format_and_document_metadata() {
    let conn = migrated_memory_conn();
    let hash = "a".repeat(64);
    insert_test_document(&conn, "aaaa", Some(&hash), "/tmp/paper.pdf", 100);
    conn.execute(
        "INSERT INTO annotations
         (id, document_id, kind, color, page_index, anchor_json, note, unlocated, created_at, updated_at)
         VALUES ('ann-export', 'aaaa', 'note', 'green', 2, ?1, 'export note', 1, 500, 600)",
        [serde_json::to_string(&sample_anchor(3)).unwrap()],
    )
    .unwrap();
    insert_test_document(&conn, "bbbb", Some(&"b".repeat(64)), "/tmp/empty.pdf", 200);

    let one = handle_export_annotations(&conn, Some("aaaa")).unwrap();
    assert_eq!(one.format, "workbench-annotations");
    assert_eq!(one.version, 1);
    assert_eq!(one.documents.len(), 1);
    assert_eq!(one.documents[0].content_hash, hash);
    assert_eq!(one.documents[0].file_name, "paper.pdf");
    assert_eq!(one.documents[0].annotations.len(), 1);
    assert_eq!(one.documents[0].annotations[0].id, "ann-export");
    assert_eq!(one.documents[0].annotations[0].note, "export note");
    assert!(one.documents[0].annotations[0].unlocated);

    let json = serde_json::to_value(&one).unwrap();
    assert_eq!(json["documents"][0]["contentHash"], json!(hash));
    assert!(json["documents"][0]["annotations"][0]
        .get("documentId")
        .is_none());

    conn.execute(
        "INSERT INTO annotations
         (id, document_id, kind, color, page_index, anchor_json, note, unlocated, created_at, updated_at)
         VALUES ('ann-copy', 'bbbb', 'highlight', 'yellow', 0, ?1, 'copy note', 0, 700, 700)",
        [serde_json::to_string(&sample_anchor(1)).unwrap()],
    )
    .unwrap();
    conn.execute(
        "UPDATE documents SET content_hash = ?1 WHERE id = 'bbbb'",
        [&hash],
    )
    .unwrap();
    let all = handle_export_annotations(&conn, None).unwrap();
    assert_eq!(
        all.documents.len(),
        1,
        "export-all groups same-content copies into one importable hash entry"
    );
    assert_eq!(all.documents[0].content_hash, hash);
    assert_eq!(all.documents[0].annotations.len(), 2);

    conn.execute(
        "INSERT INTO documents (id, content_hash, path, kind, size, mtime, last_opened_at)
         VALUES ('cccc', NULL, '/tmp/unhashed.pdf', 'pdf', 100, 10, 300)",
        [],
    )
    .unwrap();
    assert!(handle_export_annotations(&conn, Some("cccc")).is_err());
}

#[test]
fn annotation_import_validation_rejects_wrong_format_duplicate_hash_and_bad_anchor() {
    let hash = "e".repeat(64);
    let mut file =
        annotation_export_for_hash(&hash, vec![exported_test_annotation("ann-valid", 0, "ok")]);
    validate_annotation_export_file(&file).unwrap();

    file.format = "other-format".to_string();
    assert!(validate_annotation_export_file(&file).is_err());
    file.format = ANNOTATION_EXPORT_FORMAT.to_string();
    file.version = 2;
    assert!(validate_annotation_export_file(&file).is_err());
    file.version = 1;

    file.documents.push(file.documents[0].clone());
    assert!(validate_annotation_export_file(&file).is_err());
    file.documents.truncate(1);

    let mut duplicate_id_file = file.clone();
    duplicate_id_file.documents[0].content_hash = "1".repeat(64);
    duplicate_id_file.documents.push(
        annotation_export_for_hash(
            &"2".repeat(64),
            vec![exported_test_annotation("ann-valid", 0, "duplicate")],
        )
        .documents
        .remove(0),
    );
    assert!(validate_annotation_export_file(&duplicate_id_file).is_err());

    file.documents[0].annotations[0].page_index = 1;
    assert!(
        validate_annotation_export_file(&file).is_err(),
        "pageIndex must agree with the 1-based anchorJson.page"
    );
}

#[test]
fn annotation_import_matches_by_hash_and_reimport_deduplicates_ids() {
    let mut conn = migrated_memory_conn();
    let hash = "c".repeat(64);
    insert_test_document(&conn, "aaaa", Some(&hash), "/tmp/paper.pdf", 100);
    let file = annotation_export_for_hash(
        &hash,
        vec![
            exported_test_annotation("ann-one", 0, "first"),
            exported_test_annotation("ann-two", 1, "second"),
        ],
    );

    let first = handle_import_annotations(&mut conn, &file).unwrap();
    assert_eq!(first.imported, 2);
    assert_eq!(first.pending, 0);
    assert_eq!(first.matched_document_ids, vec!["aaaa"]);
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM annotations WHERE document_id = 'aaaa'",
            &[]
        ),
        2
    );

    let second = handle_import_annotations(&mut conn, &file).unwrap();
    assert_eq!(second.imported, 0);
    assert_eq!(second.pending, 0);
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM annotations WHERE document_id = 'aaaa'",
            &[]
        ),
        2,
        "reimporting the same file must not duplicate annotation ids"
    );
}

#[test]
fn unmatched_import_is_applied_when_same_hash_document_opens_later() {
    let mut conn = migrated_memory_conn();
    let hash = "d".repeat(64);
    let file = annotation_export_for_hash(
        &hash,
        vec![
            exported_test_annotation("ann-pending-one", 0, "pending one"),
            exported_test_annotation("ann-pending-two", 2, "pending two"),
        ],
    );

    let result = handle_import_annotations(&mut conn, &file).unwrap();
    assert_eq!(result.imported, 0);
    assert_eq!(result.pending, 2);
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM pending_annotation_documents WHERE content_hash = ?1",
            &[&hash.as_str()]
        ),
        1
    );

    insert_test_document(&conn, "provisional", None, "/tmp/new-copy.pdf", 100);
    let ev = handle_reconcile_hash(
        &mut conn,
        "provisional",
        "/tmp/new-copy.pdf",
        "pdf",
        &hash,
        100,
        20,
        &resolve_other_file,
    )
    .unwrap();
    assert_eq!(ev.id, "provisional");
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM annotations WHERE document_id = 'provisional'",
            &[]
        ),
        2
    );
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM pending_annotation_documents WHERE content_hash = ?1",
            &[&hash.as_str()]
        ),
        0,
        "pending import is consumed after automatic association"
    );
}

#[test]
fn export_all_includes_unmatched_pending_annotations_and_reimport_preserves_count() {
    let mut conn = migrated_memory_conn();
    let hash = "g".repeat(64);
    let file = annotation_export_for_hash(
        &hash,
        vec![
            exported_test_annotation("ann-pending-export-one", 0, "pending export one"),
            exported_test_annotation("ann-pending-export-two", 1, "pending export two"),
        ],
    );
    let imported = handle_import_annotations(&mut conn, &file).unwrap();
    assert_eq!(imported.imported, 0);
    assert_eq!(imported.pending, 2);

    let exported = handle_export_annotations(&conn, None).unwrap();
    assert_eq!(exported.documents.len(), 1);
    assert_eq!(exported.documents[0].content_hash, hash);
    assert_eq!(exported.documents[0].file_name, "paper.pdf");
    assert_eq!(exported.documents[0].annotations.len(), 2);

    let mut empty = migrated_memory_conn();
    let reimported = handle_import_annotations(&mut empty, &exported).unwrap();
    assert_eq!(reimported.imported, 0);
    assert_eq!(reimported.pending, 2);
    let pending_json: String = empty
        .query_row(
            "SELECT annotations_json FROM pending_annotation_documents WHERE content_hash = ?1",
            [&hash.as_str()],
            |row| row.get(0),
        )
        .unwrap();
    let pending_annotations: Vec<ExportedAnnotation> = serde_json::from_str(&pending_json).unwrap();
    assert_eq!(pending_annotations.len(), 2);
}

#[test]
fn export_all_merges_pending_annotations_with_matching_document() {
    let mut conn = migrated_memory_conn();
    let hash = "h".repeat(64);
    let file = annotation_export_for_hash(
        &hash,
        vec![
            exported_test_annotation("ann-overlap", 0, "pending copy"),
            exported_test_annotation("ann-pending-extra", 1, "pending extra"),
        ],
    );
    let imported = handle_import_annotations(&mut conn, &file).unwrap();
    assert_eq!(imported.pending, 2);

    insert_test_document(&conn, "local-doc", Some(&hash), "/tmp/local.pdf", 200);
    conn.execute(
        "INSERT INTO annotations
         (id, document_id, kind, color, page_index, anchor_json, note, unlocated, created_at, updated_at)
         VALUES ('ann-overlap', 'local-doc', 'note', 'green', 0, ?1, 'local copy', 0, 500, 600)",
        [serde_json::to_string(&sample_anchor(1)).unwrap()],
    )
    .unwrap();

    let exported = handle_export_annotations(&conn, None).unwrap();
    assert_eq!(exported.documents.len(), 1);
    assert_eq!(exported.documents[0].file_name, "local.pdf");
    assert_eq!(exported.documents[0].annotations.len(), 2);
    assert_eq!(
        exported.documents[0]
            .annotations
            .iter()
            .map(|a| a.id.as_str())
            .collect::<Vec<_>>(),
        vec!["ann-overlap", "ann-pending-extra"]
    );
    assert_eq!(exported.documents[0].annotations[0].note, "local copy");
}

#[test]
fn export_all_deduplicates_pending_annotation_ids_across_revisions() {
    let mut conn = migrated_memory_conn();
    let applied_hash = "1".repeat(64);
    let pending_hash = "2".repeat(64);
    insert_test_document(
        &conn,
        "applied-doc",
        Some(&applied_hash),
        "/tmp/applied.pdf",
        200,
    );
    conn.execute(
        "INSERT INTO annotations
         (id, document_id, kind, color, page_index, anchor_json, note, unlocated, created_at, updated_at)
         VALUES ('ann-shared', 'applied-doc', 'note', 'green', 0, ?1, 'applied copy', 0, 500, 600)",
        [serde_json::to_string(&sample_anchor(1)).unwrap()],
    )
    .unwrap();

    let pending_file = annotation_export_for_hash(
        &pending_hash,
        vec![
            exported_test_annotation("ann-shared", 0, "pending copy"),
            exported_test_annotation("ann-pending-only", 1, "pending only"),
        ],
    );
    let imported = handle_import_annotations(&mut conn, &pending_file).unwrap();
    assert_eq!(imported.pending, 2);

    let exported = handle_export_annotations(&conn, None).unwrap();
    validate_annotation_export_file(&exported).unwrap();
    assert_eq!(exported.documents.len(), 2);
    let applied = exported
        .documents
        .iter()
        .find(|doc| doc.content_hash == applied_hash)
        .unwrap();
    assert_eq!(applied.annotations.len(), 1);
    assert_eq!(applied.annotations[0].note, "applied copy");
    let pending = exported
        .documents
        .iter()
        .find(|doc| doc.content_hash == pending_hash)
        .unwrap();
    assert_eq!(
        pending
            .annotations
            .iter()
            .map(|a| a.id.as_str())
            .collect::<Vec<_>>(),
        vec!["ann-pending-only"],
        "the already-applied annotation id must not make the backup unimportable"
    );
}

#[test]
fn export_all_keeps_newest_pending_duplicate_in_its_own_revision() {
    let mut conn = migrated_memory_conn();
    let older_hash = "3".repeat(64);
    let newer_hash = "4".repeat(64);
    let mut older_shared = exported_test_annotation("ann-shared-revision", 0, "older copy");
    older_shared.created_at = 100;
    older_shared.updated_at = 100;
    let older_file = annotation_export_for_hash(
        &older_hash,
        vec![
            older_shared,
            exported_test_annotation("ann-older-unique", 1, "older unique"),
        ],
    );
    let older_import = handle_import_annotations(&mut conn, &older_file).unwrap();
    assert_eq!(older_import.pending, 2);

    let mut newer_shared = exported_test_annotation("ann-shared-revision", 0, "newer copy");
    newer_shared.created_at = 100;
    newer_shared.updated_at = 300;
    let newer_file = annotation_export_for_hash(&newer_hash, vec![newer_shared]);
    let newer_import = handle_import_annotations(&mut conn, &newer_file).unwrap();
    assert_eq!(newer_import.pending, 1);

    let exported = handle_export_annotations(&conn, None).unwrap();
    validate_annotation_export_file(&exported).unwrap();
    let older = exported
        .documents
        .iter()
        .find(|doc| doc.content_hash == older_hash)
        .unwrap();
    assert_eq!(
        older
            .annotations
            .iter()
            .map(|a| a.id.as_str())
            .collect::<Vec<_>>(),
        vec!["ann-older-unique"]
    );
    let newer = exported
        .documents
        .iter()
        .find(|doc| doc.content_hash == newer_hash)
        .unwrap();
    assert_eq!(newer.annotations.len(), 1);
    assert_eq!(newer.annotations[0].id, "ann-shared-revision");
    assert_eq!(newer.annotations[0].note, "newer copy");
    assert_eq!(newer.annotations[0].updated_at, 300);
}

#[test]
fn exported_annotations_restore_positions_after_metadata_reset_and_reopen() {
    let hash = "f".repeat(64);
    let source = migrated_memory_conn();
    insert_test_document(&source, "source-doc", Some(&hash), "/tmp/paper.pdf", 100);
    let anchor = sample_anchor(4);
    source
        .execute(
            "INSERT INTO annotations
             (id, document_id, kind, color, page_index, anchor_json, note, unlocated, created_at, updated_at)
             VALUES ('ann-roundtrip', 'source-doc', 'note', 'blue', 3, ?1, 'roundtrip note', 0, 500, 600)",
            [serde_json::to_string(&anchor).unwrap()],
        )
        .unwrap();
    let exported = handle_export_annotations(&source, Some("source-doc")).unwrap();
    let exported_json = serde_json::to_string(&exported).unwrap();

    // Simulate clearing the metadata database: a fresh schema knows nothing about the PDF.
    let mut restored = migrated_memory_conn();
    let parsed: AnnotationExportFile = serde_json::from_str(&exported_json).unwrap();
    validate_annotation_export_file(&parsed).unwrap();
    let import = handle_import_annotations(&mut restored, &parsed).unwrap();
    assert_eq!(import.imported, 0);
    assert_eq!(import.pending, 1);

    insert_test_document(&restored, "reopened-doc", None, "/tmp/moved-paper.pdf", 200);
    handle_reconcile_hash(
        &mut restored,
        "reopened-doc",
        "/tmp/moved-paper.pdf",
        "pdf",
        &hash,
        100,
        20,
        &resolve_other_file,
    )
    .unwrap();

    let (page_index, anchor_json, note): (i64, String, String) = restored
        .query_row(
            "SELECT page_index, anchor_json, note FROM annotations WHERE id = 'ann-roundtrip'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(page_index, 3);
    assert_eq!(serde_json::from_str::<Value>(&anchor_json).unwrap(), anchor);
    assert_eq!(note, "roundtrip note");
}

#[test]
fn metadata_cleanup_only_deletes_old_documents_whose_files_are_missing() {
    let dir = testdir("cleanup");
    let existing = dir.join("still-here.pdf");
    std::fs::write(&existing, b"pdf").unwrap();
    let existing_path = existing.to_string_lossy().to_string();
    let now = now_ms();
    let old = now - METADATA_CLEANUP_AGE_MS - 1000;
    let recent = now - 1000;

    let mut conn = migrated_memory_conn();
    insert_test_document(
        &conn,
        "old-missing",
        Some("aa"),
        "/definitely/missing.pdf",
        old,
    );
    insert_test_document(&conn, "old-existing", Some("bb"), &existing_path, old);
    insert_test_document(
        &conn,
        "recent-missing",
        Some("cc"),
        "/also/missing.pdf",
        recent,
    );
    conn.execute(
        "INSERT INTO annotations
         (id, document_id, kind, color, page_index, anchor_json, note, unlocated, created_at, updated_at)
         VALUES ('ann-cleanup', 'old-missing', 'highlight', 'yellow', 0, '{}', '', 0, 1, 1)",
        [],
    )
    .unwrap();

    let candidates = handle_cleanup_candidates(&conn).unwrap();
    assert_eq!(candidates, vec!["old-missing".to_string()]);
    insert_test_document(&conn, "late-missing", Some("dd"), "/late/missing.pdf", old);
    assert_eq!(handle_cleanup_run(&mut conn, &candidates).unwrap(), 1);
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM documents WHERE id = 'old-missing'",
            &[]
        ),
        0
    );
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM annotations WHERE id = 'ann-cleanup'",
            &[]
        ),
        0
    );
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM documents WHERE id IN ('old-existing', 'recent-missing', 'late-missing')",
            &[]
        ),
        3,
        "records that become eligible after the confirmed snapshot must survive"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn overwritten_path_keeps_identity_even_when_hash_matches_another_document() {
    let mut conn = migrated_memory_conn();
    insert_test_document(&conn, "aaaa", Some("old-hash"), "/target.pdf", 100);
    insert_test_document(&conn, "bbbb", Some("new-hash"), "/reference.pdf", 200);
    insert_test_annotation(&conn, "ann-target", "aaaa");
    insert_test_annotation(&conn, "ann-reference", "bbbb");
    conn.execute(
        "INSERT INTO pdf_text (document_id, page_index, text)
         VALUES ('aaaa', 0, 'alphaunique overwritten source text')",
        [],
    )
    .unwrap();
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM pdf_text_fts WHERE pdf_text_fts MATCH 'alphaunique'",
            &[]
        ),
        1
    );

    let ev = handle_reconcile_hash(
        &mut conn,
        "aaaa",
        "/target.pdf",
        "pdf",
        "new-hash",
        120,
        20,
        &|_| -> std::io::Result<PathBuf> {
            panic!("known-path records must not probe hash candidates")
        },
    )
    .unwrap();

    assert_eq!(ev.id, "aaaa");
    assert!(ev.possibly_outdated);
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM annotations WHERE document_id = 'aaaa'",
            &[]
        ),
        1
    );
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM pdf_text WHERE document_id = 'aaaa'",
            &[]
        ),
        0
    );
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM pdf_text_fts WHERE pdf_text_fts MATCH 'alphaunique'",
            &[]
        ),
        0
    );
    let reference_path: String = conn
        .query_row("SELECT path FROM documents WHERE id = 'bbbb'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(reference_path, "/reference.pdf");
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM annotations WHERE document_id = 'bbbb'",
            &[]
        ),
        1
    );
}

#[test]
fn first_seen_copy_becomes_independent_document_without_annotations() {
    let mut conn = migrated_memory_conn();
    insert_test_document(&conn, "bbbb", Some("same-hash"), "/reference.pdf", 100);
    insert_test_document(&conn, "cccc", None, "/copy.pdf", 200);
    insert_test_annotation(&conn, "ann-reference", "bbbb");
    conn.execute(
        "INSERT INTO reading_state (document_id, state_json, updated_at)
         VALUES ('bbbb', '{\"page\":4}', 1)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO pdf_text (document_id, page_index, text)
         VALUES ('bbbb', 0, 'already extracted source text')",
        [],
    )
    .unwrap();

    let ev = handle_reconcile_hash(
        &mut conn,
        "cccc",
        "/copy.pdf",
        "pdf",
        "same-hash",
        100,
        20,
        &resolve_other_file,
    )
    .unwrap();

    assert_eq!(ev.id, "cccc");
    assert_ne!(ev.id, "bbbb");
    assert!(!ev.possibly_outdated);
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM annotations WHERE document_id = 'cccc'",
            &[]
        ),
        0
    );
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM reading_state WHERE document_id = 'cccc'",
            &[]
        ),
        0
    );
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM pdf_text WHERE document_id = 'cccc'",
            &[]
        ),
        1,
        "identical copies reuse already extracted text without inheriting annotations"
    );

    let reopen = handle_reconcile_hash(
        &mut conn,
        "bbbb",
        "/reference.pdf",
        "pdf",
        "same-hash",
        100,
        21,
        &|_| -> std::io::Result<PathBuf> {
            panic!("unchanged known path must not probe candidates")
        },
    )
    .unwrap();
    assert_eq!(reopen.id, "bbbb");
    assert!(!reopen.possibly_outdated);
    let reference_path: String = conn
        .query_row("SELECT path FROM documents WHERE id = 'bbbb'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(reference_path, "/reference.pdf");
}

#[test]
fn moved_file_reuses_missing_path_candidate_and_migrates_placeholder_rows() {
    let mut conn = migrated_memory_conn();
    insert_test_document(&conn, "bbbb", Some("same-hash"), "/old-name.pdf", 100);
    insert_test_document(&conn, "cccc", None, "/new-name.pdf", 200);
    insert_test_annotation(&conn, "ann-reference", "bbbb");
    insert_test_annotation(&conn, "ann-provisional", "cccc");
    conn.execute(
        "INSERT INTO reading_state (document_id, state_json, updated_at)
         VALUES ('cccc', '{\"page\":8}', 1)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO pdf_text (document_id, page_index, text)
         VALUES ('cccc', 0, 'provisional extracted text')",
        [],
    )
    .unwrap();

    let ev = handle_reconcile_hash(
        &mut conn,
        "cccc",
        "/new-name.pdf",
        "pdf",
        "same-hash",
        100,
        20,
        &|path| {
            if path == "/old-name.pdf" {
                resolve_missing_file(path)
            } else {
                resolve_other_file(path)
            }
        },
    )
    .unwrap();

    assert_eq!(ev.id, "bbbb");
    assert_eq!(ev.previous_id, "cccc");
    assert!(!ev.possibly_outdated);
    let moved_path: String = conn
        .query_row("SELECT path FROM documents WHERE id = 'bbbb'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(moved_path, "/new-name.pdf");
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM documents WHERE id = 'cccc'",
            &[]
        ),
        0
    );
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM annotations WHERE document_id = 'bbbb'",
            &[]
        ),
        2
    );
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM reading_state WHERE document_id = 'bbbb'",
            &[]
        ),
        1
    );
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM pdf_text WHERE document_id = 'bbbb'",
            &[]
        ),
        1
    );
}

#[test]
fn hash_candidates_prefer_the_candidate_whose_recorded_file_is_missing() {
    let mut conn = migrated_memory_conn();
    insert_test_document(&conn, "aaaa", Some("same-hash"), "/still-exists.pdf", 300);
    insert_test_document(&conn, "bbbb", Some("same-hash"), "/missing-newer.pdf", 200);
    insert_test_document(&conn, "dddd", Some("same-hash"), "/missing-older.pdf", 100);
    insert_test_document(&conn, "cccc", None, "/new-path.pdf", 400);

    let ev = handle_reconcile_hash(
        &mut conn,
        "cccc",
        "/new-path.pdf",
        "pdf",
        "same-hash",
        100,
        20,
        &|path| {
            if path == "/still-exists.pdf" {
                resolve_other_file(path)
            } else {
                resolve_missing_file(path)
            }
        },
    )
    .unwrap();

    assert_eq!(ev.id, "bbbb");
    let moved_path: String = conn
        .query_row("SELECT path FROM documents WHERE id = 'bbbb'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(moved_path, "/new-path.pdf");
    let older_missing_path: String = conn
        .query_row("SELECT path FROM documents WHERE id = 'dddd'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(older_missing_path, "/missing-older.pdf");
    let untouched_path: String = conn
        .query_row("SELECT path FROM documents WHERE id = 'aaaa'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(untouched_path, "/still-exists.pdf");
}

#[test]
fn case_variant_same_entry_reuses_candidate_identity() {
    let mut conn = migrated_memory_conn();
    insert_test_document(&conn, "bbbb", Some("same-hash"), "/x/paper.pdf", 100);
    insert_test_document(&conn, "cccc", None, "/x/Paper.pdf", 200);
    insert_test_annotation(&conn, "ann-reference", "bbbb");
    insert_test_annotation(&conn, "ann-provisional", "cccc");

    let ev = handle_reconcile_hash(
        &mut conn,
        "cccc",
        "/x/Paper.pdf",
        "pdf",
        "same-hash",
        100,
        20,
        &|path| {
            assert_eq!(path, "/x/paper.pdf");
            Ok(PathBuf::from("/x/Paper.pdf"))
        },
    )
    .unwrap();

    assert_eq!(ev.id, "bbbb");
    assert_eq!(ev.previous_id, "cccc");
    let moved_path: String = conn
        .query_row("SELECT path FROM documents WHERE id = 'bbbb'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(moved_path, "/x/Paper.pdf");
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM annotations WHERE document_id = 'bbbb'",
            &[]
        ),
        2
    );
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM documents WHERE id = 'cccc'",
            &[]
        ),
        0
    );
}

#[test]
fn same_entry_candidate_wins_over_newer_missing_candidate() {
    let mut conn = migrated_memory_conn();
    insert_test_document(
        &conn,
        "aaaa",
        Some("same-hash"),
        "/x/missing-newer.pdf",
        300,
    );
    insert_test_document(&conn, "bbbb", Some("same-hash"), "/x/paper.pdf", 200);
    insert_test_document(&conn, "cccc", None, "/x/Paper.pdf", 400);

    let ev = handle_reconcile_hash(
        &mut conn,
        "cccc",
        "/x/Paper.pdf",
        "pdf",
        "same-hash",
        100,
        20,
        &|path| {
            if path == "/x/paper.pdf" {
                Ok(PathBuf::from("/x/Paper.pdf"))
            } else {
                resolve_missing_file(path)
            }
        },
    )
    .unwrap();

    assert_eq!(ev.id, "bbbb");
    let moved_path: String = conn
        .query_row("SELECT path FROM documents WHERE id = 'bbbb'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(moved_path, "/x/Paper.pdf");
    let untouched_path: String = conn
        .query_row("SELECT path FROM documents WHERE id = 'aaaa'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(untouched_path, "/x/missing-newer.pdf");
}

#[test]
fn permission_error_on_recorded_candidate_is_conservatively_a_copy() {
    let mut conn = migrated_memory_conn();
    insert_test_document(&conn, "bbbb", Some("same-hash"), "/x/reference.pdf", 100);
    insert_test_document(&conn, "cccc", None, "/x/copy.pdf", 200);
    insert_test_annotation(&conn, "ann-reference", "bbbb");

    let ev = handle_reconcile_hash(
        &mut conn,
        "cccc",
        "/x/copy.pdf",
        "pdf",
        "same-hash",
        100,
        20,
        &|_| {
            Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "test permission denied",
            ))
        },
    )
    .unwrap();

    assert_eq!(ev.id, "cccc");
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM annotations WHERE document_id = 'cccc'",
            &[]
        ),
        0
    );
    let reference_path: String = conn
        .query_row("SELECT path FROM documents WHERE id = 'bbbb'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(reference_path, "/x/reference.pdf");
}

#[test]
fn unchanged_hash_at_known_path_is_not_outdated_and_keeps_indexed_text() {
    let mut conn = migrated_memory_conn();
    insert_test_document(&conn, "aaaa", Some("same-hash"), "/target.pdf", 100);
    conn.execute(
        "INSERT INTO pdf_text (document_id, page_index, text)
         VALUES ('aaaa', 0, 'stable indexed text')",
        [],
    )
    .unwrap();

    let ev = handle_reconcile_hash(
        &mut conn,
        "aaaa",
        "/target.pdf",
        "pdf",
        "same-hash",
        110,
        20,
        &|_| -> std::io::Result<PathBuf> {
            panic!("unchanged known path must not probe candidates")
        },
    )
    .unwrap();

    assert_eq!(ev.id, "aaaa");
    assert!(!ev.possibly_outdated);
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM pdf_text WHERE document_id = 'aaaa'",
            &[]
        ),
        1
    );
}

#[cfg(unix)]
#[test]
fn hard_linked_copy_is_independent_on_real_filesystem() {
    let dir = testdir("hardlink-identity").canonicalize().unwrap();
    let a = dir.join("a.pdf");
    let b = dir.join("b.pdf");
    std::fs::write(&a, b"same pdf bytes").unwrap();
    std::fs::hard_link(&a, &b).unwrap();
    let a_path = a.to_string_lossy().to_string();
    let b_path = b.to_string_lossy().to_string();

    let mut conn = migrated_memory_conn();
    insert_test_document(&conn, "bbbb", Some("same-hash"), &a_path, 100);
    insert_test_document(&conn, "cccc", None, &b_path, 200);
    insert_test_annotation(&conn, "ann-reference", "bbbb");

    let ev = handle_reconcile_hash(
        &mut conn,
        "cccc",
        &b_path,
        "pdf",
        "same-hash",
        100,
        20,
        &|path| std::fs::canonicalize(path),
    )
    .unwrap();

    assert_eq!(ev.id, "cccc");
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM annotations WHERE document_id = 'cccc'",
            &[]
        ),
        0
    );
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM annotations WHERE document_id = 'bbbb'",
            &[]
        ),
        1
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn symlinked_old_path_pointing_to_current_file_reuses_identity() {
    use std::os::unix::fs::symlink;

    let dir = testdir("symlink-identity").canonicalize().unwrap();
    let old = dir.join("old.pdf");
    let new = dir.join("new.pdf");
    std::fs::write(&old, b"same pdf bytes").unwrap();
    std::fs::remove_file(&old).unwrap();
    std::fs::write(&new, b"same pdf bytes").unwrap();
    symlink(&new, &old).unwrap();
    let old_path = old.to_string_lossy().to_string();
    let new_path = new.to_string_lossy().to_string();

    let mut conn = migrated_memory_conn();
    insert_test_document(&conn, "bbbb", Some("same-hash"), &old_path, 100);
    insert_test_document(&conn, "cccc", None, &new_path, 200);
    insert_test_annotation(&conn, "ann-reference", "bbbb");

    let ev = handle_reconcile_hash(
        &mut conn,
        "cccc",
        &new_path,
        "pdf",
        "same-hash",
        100,
        20,
        &|path| std::fs::canonicalize(path),
    )
    .unwrap();

    assert_eq!(ev.id, "bbbb");
    let moved_path: String = conn
        .query_row("SELECT path FROM documents WHERE id = 'bbbb'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(moved_path, new_path);
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM annotations WHERE document_id = 'bbbb'",
            &[]
        ),
        1
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(target_os = "macos")]
#[test]
fn macos_case_only_rename_reuses_identity_on_real_filesystem() {
    let dir = testdir("case-rename-identity").canonicalize().unwrap();
    let lower = dir.join("paper.pdf");
    std::fs::write(&lower, b"same pdf bytes").unwrap();
    if dir.join("PAPER.PDF").canonicalize().is_err() {
        eprintln!("skipping macOS case-only rename test: temporary volume is case-sensitive");
        let _ = std::fs::remove_dir_all(&dir);
        return;
    }

    let recorded_path = lower.canonicalize().unwrap().to_string_lossy().to_string();
    let upper = dir.join("Paper.pdf");
    let temporary = dir.join("paper-renaming.pdf");
    std::fs::rename(&lower, &temporary).unwrap();
    std::fs::rename(&temporary, &upper).unwrap();
    let current_path = upper.canonicalize().unwrap().to_string_lossy().to_string();

    let mut conn = migrated_memory_conn();
    insert_test_document(&conn, "bbbb", Some("same-hash"), &recorded_path, 100);
    insert_test_document(&conn, "cccc", None, &current_path, 200);
    insert_test_annotation(&conn, "ann-reference", "bbbb");

    let ev = handle_reconcile_hash(
        &mut conn,
        "cccc",
        &current_path,
        "pdf",
        "same-hash",
        100,
        20,
        &|path| std::fs::canonicalize(path),
    )
    .unwrap();

    assert_eq!(ev.id, "bbbb");
    assert_eq!(ev.previous_id, "cccc");
    let moved_path: String = conn
        .query_row("SELECT path FROM documents WHERE id = 'bbbb'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(moved_path, current_path);
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM annotations WHERE document_id = 'bbbb'",
            &[]
        ),
        1
    );
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM documents WHERE id = 'cccc'",
            &[]
        ),
        0
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn unc_candidate_paths_are_not_probed_and_become_independent_copies() {
    let unc_paths = [
        "\\\\server\\share\\reference.pdf",
        "\\\\?\\UNC\\server\\share\\reference.pdf",
        "\\\\.\\UNC\\server\\share\\reference.pdf",
    ];
    for path in unc_paths
        .iter()
        .copied()
        .chain(["\\\\.\\unc\\server\\share\\reference.pdf"])
    {
        assert!(is_network_unc_path(path), "network UNC: {path}");
    }
    assert!(!is_network_unc_path("\\\\?\\C:\\docs\\reference.pdf"));

    for recorded_path in unc_paths {
        let mut conn = migrated_memory_conn();
        insert_test_document(&conn, "bbbb", Some("same-hash"), recorded_path, 100);
        insert_test_document(&conn, "cccc", None, "/copy.pdf", 200);
        insert_test_annotation(&conn, "ann-reference", "bbbb");

        let ev = handle_reconcile_hash(
            &mut conn,
            "cccc",
            "/copy.pdf",
            "pdf",
            "same-hash",
            100,
            20,
            &|_| -> std::io::Result<PathBuf> { panic!("UNC path must not be resolved") },
        )
        .unwrap();

        assert_eq!(ev.id, "cccc", "{recorded_path}");
        assert!(!ev.possibly_outdated);
        assert_eq!(
            count_rows(
                &conn,
                "SELECT COUNT(*) FROM annotations WHERE document_id = 'cccc'",
                &[]
            ),
            0
        );
    }
}

#[test]
fn windows_extended_length_local_candidate_paths_are_probed() {
    let mut conn = migrated_memory_conn();
    insert_test_document(
        &conn,
        "bbbb",
        Some("same-hash"),
        "\\\\?\\C:\\docs\\reference.pdf",
        100,
    );
    insert_test_document(&conn, "cccc", None, "\\\\?\\C:\\docs\\moved.pdf", 200);

    let ev = handle_reconcile_hash(
        &mut conn,
        "cccc",
        "\\\\?\\C:\\docs\\moved.pdf",
        "pdf",
        "same-hash",
        100,
        20,
        &|path| {
            assert_eq!(path, "\\\\?\\C:\\docs\\reference.pdf");
            resolve_missing_file(path)
        },
    )
    .unwrap();

    assert_eq!(ev.id, "bbbb");
    let moved_path: String = conn
        .query_row("SELECT path FROM documents WHERE id = 'bbbb'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(moved_path, "\\\\?\\C:\\docs\\moved.pdf");
}

#[test]
fn duplicate_hash_completion_after_move_does_not_recreate_placeholder() {
    let mut conn = migrated_memory_conn();
    insert_test_document(&conn, "bbbb", Some("same-hash"), "/old-name.pdf", 100);
    insert_test_document(&conn, "cccc", None, "/new-name.pdf", 200);
    insert_test_annotation(&conn, "ann-reference", "bbbb");

    let first = handle_reconcile_hash(
        &mut conn,
        "cccc",
        "/new-name.pdf",
        "pdf",
        "same-hash",
        100,
        20,
        &|path| {
            if path == "/old-name.pdf" {
                resolve_missing_file(path)
            } else {
                resolve_other_file(path)
            }
        },
    )
    .unwrap();
    assert_eq!(first.id, "bbbb");

    let second = handle_reconcile_hash(
        &mut conn,
        "cccc",
        "/new-name.pdf",
        "pdf",
        "same-hash",
        100,
        20,
        &|_| -> std::io::Result<PathBuf> {
            panic!("duplicate completion must reattach before probing candidates")
        },
    )
    .unwrap();

    assert_eq!(second.id, "bbbb");
    assert_eq!(second.previous_id, "cccc");
    assert_eq!(count_rows(&conn, "SELECT COUNT(*) FROM documents", &[]), 1);
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM documents WHERE id = 'cccc'",
            &[]
        ),
        0
    );
    assert_eq!(
        count_rows(
            &conn,
            "SELECT COUNT(*) FROM annotations WHERE document_id = 'bbbb'",
            &[]
        ),
        1
    );
}

#[test]
fn annotation_operations_never_modify_pdf_bytes() {
    let dbdir = testdir("annot-immut-db");
    let ws = testdir("annot-immut-ws");
    let grants = Grants::new();
    grants.grant(&ws);

    let fixture =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/pdf/basic-cjk-vector.pdf");
    let target = ws.join("basic-cjk-vector.pdf");
    std::fs::copy(&fixture, &target).unwrap();

    let bytes_before = std::fs::read(&target).unwrap();
    let sha_before = format!("{:x}", sha2::Sha256::digest(&bytes_before));

    let st = MetadataState::open(dbdir.clone());
    let (res, canon, file) =
        resolve_document_checked(&st, &grants, target.to_str().unwrap(), "pdf").unwrap();
    let ev = st
        .reconcile_open_file_sync(res.id, &canon, "pdf".into(), file.unwrap())
        .unwrap();
    let created = st
        .annotation_upsert_sync(AnnotationUpsertInput {
            id: None,
            document_id: ev.id.clone(),
            kind: "highlight".into(),
            color: "yellow".into(),
            page_index: 0,
            anchor_json: sample_anchor(1),
            note: String::new(),
            unlocated: None,
        })
        .unwrap();
    st.annotation_upsert_sync(AnnotationUpsertInput {
        id: Some(created.id.clone()),
        document_id: ev.id.clone(),
        kind: "note".into(),
        color: "blue".into(),
        page_index: 0,
        anchor_json: sample_anchor(1),
        note: "Must not touch PDF bytes".into(),
        unlocated: None,
    })
    .unwrap();
    st.annotation_delete_sync(created.id).unwrap();
    drop(st);

    let bytes_after = std::fs::read(&target).unwrap();
    let sha_after = format!("{:x}", sha2::Sha256::digest(&bytes_after));
    assert_eq!(sha_before, sha_after);
    assert_eq!(bytes_before, bytes_after);

    let _ = std::fs::remove_dir_all(&dbdir);
    let _ = std::fs::remove_dir_all(&ws);
}

#[test]
fn v1_to_v2_migration_preserves_existing_annotations_with_unlocated_false() {
    let dir = testdir("v1-to-v2");
    let doc_id = "0123456789abcdef0123456789abcdef".to_string();
    let ann_id = "ann-legacy-v1".to_string();

    // 1. Initialize a pure v1 database and insert a v1 annotation (no `unlocated` column).
    {
        let st_v1 = MetadataState::open_with_migrations(dir.clone(), &MIGRATIONS[..1]);
        assert!(st_v1.is_available());
        drop(st_v1);

        let conn = Connection::open(dir.join(DB_FILE_NAME)).unwrap();
        let ver: i64 = conn
            .query_row("SELECT version FROM schema_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(ver, 1);

        conn.execute("PRAGMA foreign_keys = ON;", []).unwrap();
        conn.execute(
            "INSERT INTO documents (id, content_hash, path, kind, size, mtime, last_opened_at)
             VALUES (?1, 'hash-v1', '/ws/v1.pdf', 'pdf', 100, 10, 1000)",
            [&doc_id],
        )
        .unwrap();
        let anchor_str = serde_json::to_string(&sample_anchor(3)).unwrap();
        conn.execute(
            "INSERT INTO annotations (id, document_id, kind, color, page_index, anchor_json, note, created_at, updated_at)
             VALUES (?1, ?2, 'note', 'green', 2, ?3, 'v1 note', 500, 600)",
            (&ann_id, &doc_id, &anchor_str),
        )
        .unwrap();
    }

    // 2. Reopen with full migrations: must back up v1, migrate through v2/v3, and preserve the row with unlocated = false.
    {
        let st_v2 = MetadataState::open(dir.clone());
        assert!(st_v2.is_available());

        let backup = schema::backup_path(&dir.join(DB_FILE_NAME), 1);
        assert!(
            backup.exists(),
            "metadata.sqlite.bak-v1 must exist after v1->v2 upgrade"
        );

        let listed = st_v2.annotations_list_sync(doc_id.clone()).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, ann_id);
        assert_eq!(listed[0].kind, "note");
        assert_eq!(listed[0].color, "green");
        assert_eq!(listed[0].note, "v1 note");
        assert!(
            !listed[0].unlocated,
            "migrated v1 annotation must default to unlocated = false"
        );
        assert_eq!(listed[0].created_at, 500);
        assert_eq!(listed[0].updated_at, 600);

        // Setting unlocated = true persists cleanly after migration.
        let updated = st_v2
            .annotation_upsert_sync(AnnotationUpsertInput {
                id: Some(ann_id.clone()),
                document_id: doc_id.clone(),
                kind: "note".into(),
                color: "green".into(),
                page_index: 2,
                anchor_json: sample_anchor(3),
                note: "v1 note".into(),
                unlocated: Some(true),
            })
            .unwrap();
        assert!(updated.unlocated);
    }

    {
        let conn = Connection::open(dir.join(DB_FILE_NAME)).unwrap();
        let ver: i64 = conn
            .query_row("SELECT version FROM schema_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(ver, 5);
        let unlocated_int: i64 = conn
            .query_row(
                "SELECT unlocated FROM annotations WHERE id = ?1",
                [&ann_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(unlocated_int, 1);
    }

    let _ = std::fs::remove_dir_all(&dir);
}

fn utf16_slice(s: &str, start: usize, end: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    String::from_utf16(&units[start..end]).unwrap()
}

#[test]
fn pdf_text_upsert_fts5_snippets_options_and_cjk_normalization() {
    let dir = testdir("pdf-fts-search");
    let pdf = dir.join("paper.pdf");
    std::fs::write(&pdf, b"%PDF-1.4 sample content").unwrap();
    let grants = Grants::new();
    grants.grant(&pdf);

    let st = MetadataState::open(dir.clone());
    assert!(st.is_available());
    let (res, canon, file) =
        resolve_document_checked(&st, &grants, pdf.to_str().unwrap(), "pdf").unwrap();
    st.reconcile_open_file_sync(res.id.clone(), &canon, "pdf".into(), file.unwrap())
        .unwrap();

    assert_eq!(
        st.pdf_text_status_sync(res.id.clone()).unwrap(),
        Vec::<i64>::new()
    );

    // Write pages with cross-line phrase, hyphenation, Kangxi radical, ligature, and CJK newlines.
    let prefix_pad = "x".repeat(160);
    let suffix_pad = "y".repeat(160);
    let page0 = format!(
        "{prefix_pad} Hello Transformer neural\nnetwork and algo-\nrithm cat cathedral end {suffix_pad}"
    );
    let page1 = "使\u{2F64} \u{FB01}le，深度\n神经\n网络架构说明".to_string();
    st.pdf_text_upsert_batch_sync(
        res.id.clone(),
        vec![
            PdfTextPageInput {
                page_index: 0,
                text: page0,
            },
            PdfTextPageInput {
                page_index: 1,
                text: page1,
            },
        ],
    )
    .unwrap();
    assert_eq!(st.pdf_text_status_sync(res.id.clone()).unwrap(), vec![0, 1]);

    // Cross-line phrase + snippet clipping + UTF-16 ranges.
    let hit = st
        .search_pdf_sync(
            &grants,
            "neural network".into(),
            PdfSearchOptions::default(),
        )
        .unwrap();
    assert!(!hit.regex_skipped);
    assert_eq!(hit.results.len(), 1);
    assert_eq!(hit.results[0].document_id, res.id);
    assert_eq!(hit.results[0].matches.len(), 1);
    let m = &hit.results[0].matches[0];
    assert_eq!(m.kind, "page");
    assert_eq!(m.page, 1);
    assert!(m.clipped_start);
    assert_eq!(
        utf16_slice(&m.snippet, m.ranges[0].0, m.ranges[0].1),
        "neural network"
    );

    // Line-ending hyphen removed before indexing -> "algorithm" found via FTS5.
    let hyp = st
        .search_pdf_sync(&grants, "algorithm".into(), PdfSearchOptions::default())
        .unwrap();
    assert_eq!(hyp.results.len(), 1);
    assert_eq!(hyp.results[0].matches[0].page, 1);

    // Case sensitivity post-filter (FTS5 is case-insensitive).
    let ci = st
        .search_pdf_sync(
            &grants,
            "transformer".into(),
            PdfSearchOptions {
                case_sensitive: false,
                regex: false,
                whole_word: false,
            },
        )
        .unwrap();
    assert_eq!(ci.results.len(), 1);
    let cs_miss = st
        .search_pdf_sync(
            &grants,
            "transformer".into(),
            PdfSearchOptions {
                case_sensitive: true,
                regex: false,
                whole_word: false,
            },
        )
        .unwrap();
    assert!(cs_miss.results.is_empty());
    let cs_hit = st
        .search_pdf_sync(
            &grants,
            "Transformer".into(),
            PdfSearchOptions {
                case_sensitive: true,
                regex: false,
                whole_word: false,
            },
        )
        .unwrap();
    assert_eq!(cs_hit.results.len(), 1);

    // Whole-word filter excludes "cathedral" while keeping standalone "cat".
    let ww = st
        .search_pdf_sync(
            &grants,
            "cat".into(),
            PdfSearchOptions {
                case_sensitive: false,
                regex: false,
                whole_word: true,
            },
        )
        .unwrap();
    assert_eq!(ww.results.len(), 1);
    assert_eq!(ww.results[0].total_in_file, 1);
    let sub = st
        .search_pdf_sync(
            &grants,
            "cat".into(),
            PdfSearchOptions {
                case_sensitive: false,
                regex: false,
                whole_word: false,
            },
        )
        .unwrap();
    assert_eq!(sub.results[0].total_in_file, 2);

    // CJK across lines + Kangxi radical + ligature + preserved fullwidth punctuation.
    let cjk = st
        .search_pdf_sync(&grants, "神经网络".into(), PdfSearchOptions::default())
        .unwrap();
    assert_eq!(cjk.results.len(), 1);
    let cm = &cjk.results[0].matches[0];
    assert_eq!(cm.page, 2);
    assert_eq!(
        utf16_slice(&cm.snippet, cm.ranges[0].0, cm.ranges[0].1),
        "神经网络"
    );
    assert!(
        cm.snippet.contains('，'),
        "fullwidth punctuation must be preserved"
    );

    let rad = st
        .search_pdf_sync(&grants, "使用 file，".into(), PdfSearchOptions::default())
        .unwrap();
    assert_eq!(rad.results.len(), 1);
    assert_eq!(rad.results[0].matches[0].page, 2);

    // Regex mode skips PDF search and returns explicit notice.
    let rx = st
        .search_pdf_sync(
            &grants,
            "algo.*".into(),
            PdfSearchOptions {
                case_sensitive: false,
                regex: true,
                whole_word: false,
            },
        )
        .unwrap();
    assert!(rx.results.is_empty());
    assert!(rx.regex_skipped);
    assert_eq!(
        rx.notice.as_deref(),
        Some("regex search does not include PDF")
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn pdf_search_finds_annotation_quotes_and_notes() {
    let dir = testdir("pdf-annot-search");
    let pdf = dir.join("annotated.pdf");
    std::fs::write(&pdf, b"%PDF-1.4 annotated").unwrap();
    let grants = Grants::new();
    grants.grant(&pdf);

    let st = MetadataState::open(dir.clone());
    assert!(st.is_available());
    let (res, canon, file) =
        resolve_document_checked(&st, &grants, pdf.to_str().unwrap(), "pdf").unwrap();
    st.reconcile_open_file_sync(res.id.clone(), &canon, "pdf".into(), file.unwrap())
        .unwrap();

    let anchor = json!({
        "v": 1,
        "page": 4,
        "rects": [[10.0, 20.0, 120.0, 34.0]],
        "quote": {
            "exact": "Key observation about attention\nheads",
            "prefix": "before",
            "suffix": "after"
        }
    });
    let created = st
        .annotation_upsert_sync(AnnotationUpsertInput {
            id: None,
            document_id: res.id.clone(),
            kind: "note".into(),
            color: "yellow".into(),
            page_index: 3,
            anchor_json: anchor,
            note: "Remember to cite this theorem in section 2".into(),
            unlocated: Some(false),
        })
        .unwrap();

    // Match in annotation note.
    let note_hit = st
        .search_pdf_sync(
            &grants,
            "cite this theorem".into(),
            PdfSearchOptions::default(),
        )
        .unwrap();
    assert_eq!(note_hit.results.len(), 1);
    let nm = &note_hit.results[0].matches[0];
    assert_eq!(nm.kind, "annotation");
    assert_eq!(nm.page, 4);
    assert_eq!(nm.annotation_id.as_deref(), Some(created.id.as_str()));
    assert_eq!(nm.annotation_field.as_deref(), Some("note"));
    assert_eq!(
        utf16_slice(&nm.snippet, nm.ranges[0].0, nm.ranges[0].1),
        "cite this theorem"
    );

    // Match in annotation quote across newline maps back to original quote characters.
    let quote_hit = st
        .search_pdf_sync(
            &grants,
            "attention heads".into(),
            PdfSearchOptions::default(),
        )
        .unwrap();
    assert_eq!(quote_hit.results.len(), 1);
    let qm = &quote_hit.results[0].matches[0];
    assert_eq!(qm.kind, "annotation");
    assert_eq!(qm.page, 4);
    assert_eq!(qm.annotation_id.as_deref(), Some(created.id.as_str()));
    assert_eq!(qm.annotation_field.as_deref(), Some("quote"));
    assert_eq!(
        utf16_slice(&qm.snippet, qm.ranges[0].0, qm.ranges[0].1),
        "attention\nheads"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn pdf_text_is_purged_on_content_hash_change_and_reindexed_cleanly() {
    let dir = testdir("pdf-reindex");
    let pdf = dir.join("mutable.pdf");
    std::fs::write(&pdf, b"%PDF-1.4 version one").unwrap();
    let grants = Grants::new();
    grants.grant(&pdf);

    let st = MetadataState::open(dir.clone());
    assert!(st.is_available());

    // Initial open & index version 1.
    let (res1, canon1, file1) =
        resolve_document_checked(&st, &grants, pdf.to_str().unwrap(), "pdf").unwrap();
    let ev1 = st
        .reconcile_open_file_sync(res1.id.clone(), &canon1, "pdf".into(), file1.unwrap())
        .unwrap();
    assert!(!ev1.possibly_outdated);
    st.pdf_text_upsert_batch_sync(
        ev1.id.clone(),
        vec![PdfTextPageInput {
            page_index: 0,
            text: "Obsolete alpha token from v1".into(),
        }],
    )
    .unwrap();
    assert_eq!(
        st.search_pdf_sync(&grants, "alpha".into(), PdfSearchOptions::default())
            .unwrap()
            .results
            .len(),
        1
    );

    // Replace PDF bytes on disk -> reconcile detects new content hash and clears stale pdf_text.
    std::fs::write(&pdf, b"%PDF-1.4 version two different bytes").unwrap();
    let (res2, canon2, file2) =
        resolve_document_checked(&st, &grants, pdf.to_str().unwrap(), "pdf").unwrap();
    assert_eq!(res2.id, ev1.id);
    let ev2 = st
        .reconcile_open_file_sync(res2.id.clone(), &canon2, "pdf".into(), file2.unwrap())
        .unwrap();
    assert!(ev2.possibly_outdated);
    assert!(
        st.pdf_text_status_sync(ev2.id.clone()).unwrap().is_empty(),
        "stale pdf_text rows must be purged when content hash changes"
    );
    assert!(
        st.search_pdf_sync(&grants, "alpha".into(), PdfSearchOptions::default())
            .unwrap()
            .results
            .is_empty(),
        "stale FTS5 tokens must be purged when content hash changes"
    );

    // Re-index version 2 pages -> new content searchable.
    st.pdf_text_upsert_batch_sync(
        ev2.id.clone(),
        vec![PdfTextPageInput {
            page_index: 0,
            text: "Fresh beta token from v2".into(),
        }],
    )
    .unwrap();
    let beta = st
        .search_pdf_sync(&grants, "beta".into(), PdfSearchOptions::default())
        .unwrap();
    assert_eq!(beta.results.len(), 1);
    assert_eq!(beta.results[0].matches[0].page, 1);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn pdf_search_filters_unauthorized_before_result_budget() {
    let dir = testdir("pdf-auth-budget");
    let unauth_pdf = dir.join("a_unauthorized.pdf");
    let auth_pdf = dir.join("z_authorized.pdf");
    std::fs::write(&unauth_pdf, b"%PDF-1.4 unauth").unwrap();
    std::fs::write(&auth_pdf, b"%PDF-1.4 auth").unwrap();

    // Grant both while indexing so both documents exist in metadata.sqlite.
    let index_grants = Grants::new();
    index_grants.grant(&unauth_pdf);
    index_grants.grant(&auth_pdf);

    let st = MetadataState::open(dir.clone());
    assert!(st.is_available());

    let (unauth_res, unauth_canon, unauth_file) =
        resolve_document_checked(&st, &index_grants, unauth_pdf.to_str().unwrap(), "pdf").unwrap();
    st.reconcile_open_file_sync(
        unauth_res.id.clone(),
        &unauth_canon,
        "pdf".into(),
        unauth_file.unwrap(),
    )
    .unwrap();

    let (auth_res, auth_canon, auth_file) =
        resolve_document_checked(&st, &index_grants, auth_pdf.to_str().unwrap(), "pdf").unwrap();
    st.reconcile_open_file_sync(
        auth_res.id.clone(),
        &auth_canon,
        "pdf".into(),
        auth_file.unwrap(),
    )
    .unwrap();

    // Put > 2000 hits in the alphabetically earlier unauthorized PDF (25 pages x 100 hits = 2500).
    let hundred_hits = "needle ".repeat(100);
    let unauth_pages: Vec<PdfTextPageInput> = (0..25)
        .map(|page_index| PdfTextPageInput {
            page_index,
            text: hundred_hits.clone(),
        })
        .collect();
    st.pdf_text_upsert_batch_sync(unauth_res.id.clone(), unauth_pages)
        .unwrap();
    st.pdf_text_upsert_batch_sync(
        auth_res.id.clone(),
        vec![PdfTextPageInput {
            page_index: 0,
            text: "Single authorized needle hit".into(),
        }],
    )
    .unwrap();

    // Now search with only z_authorized.pdf granted.
    let search_grants = Grants::new();
    search_grants.grant(&auth_pdf);

    let resp = st
        .search_pdf_sync(&search_grants, "needle".into(), PdfSearchOptions::default())
        .unwrap();
    assert!(!resp.truncated, "unauthorized hits must not exhaust budget");
    assert_eq!(resp.results.len(), 1);
    assert_eq!(resp.results[0].document_id, auth_res.id);
    assert_eq!(resp.results[0].total_in_file, 1);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn pdf_search_excludes_deleted_pdf_files() {
    let dir = testdir("pdf-deleted-exclusion");
    let ws = dir.join("workspace");
    std::fs::create_dir_all(&ws).unwrap();
    let deleted_pdf = ws.join("deleted.pdf");
    let kept_pdf = ws.join("kept.pdf");
    std::fs::write(&deleted_pdf, b"%PDF-1.4 will be deleted").unwrap();
    std::fs::write(&kept_pdf, b"%PDF-1.4 will stay").unwrap();

    // Grant the parent workspace directory so deleting deleted.pdf still leaves ws granted.
    let grants = Grants::new();
    grants.grant(&ws);

    let st = MetadataState::open(dir.clone());
    assert!(st.is_available());

    let (del_res, del_canon, del_file) =
        resolve_document_checked(&st, &grants, deleted_pdf.to_str().unwrap(), "pdf").unwrap();
    st.reconcile_open_file_sync(
        del_res.id.clone(),
        &del_canon,
        "pdf".into(),
        del_file.unwrap(),
    )
    .unwrap();

    let (kept_res, kept_canon, kept_file) =
        resolve_document_checked(&st, &grants, kept_pdf.to_str().unwrap(), "pdf").unwrap();
    st.reconcile_open_file_sync(
        kept_res.id.clone(),
        &kept_canon,
        "pdf".into(),
        kept_file.unwrap(),
    )
    .unwrap();

    st.pdf_text_upsert_batch_sync(
        del_res.id.clone(),
        vec![PdfTextPageInput {
            page_index: 0,
            text: "Shared phantom token in deleted file".into(),
        }],
    )
    .unwrap();
    st.pdf_text_upsert_batch_sync(
        kept_res.id.clone(),
        vec![PdfTextPageInput {
            page_index: 0,
            text: "Shared phantom token in kept file".into(),
        }],
    )
    .unwrap();
    st.annotation_upsert_sync(AnnotationUpsertInput {
        id: None,
        document_id: del_res.id.clone(),
        kind: "note".into(),
        color: "yellow".into(),
        page_index: 0,
        anchor_json: json!({
            "v": 1,
            "page": 1,
            "rects": [[10.0, 10.0, 50.0, 20.0]],
            "quote": { "exact": "phantom quote", "prefix": "", "suffix": "" }
        }),
        note: "phantom note".into(),
        unlocated: Some(false),
    })
    .unwrap();

    // Remove deleted.pdf from disk while workspace grant remains active.
    std::fs::remove_file(&deleted_pdf).unwrap();

    let resp = st
        .search_pdf_sync(&grants, "phantom".into(), PdfSearchOptions::default())
        .unwrap();
    assert_eq!(resp.results.len(), 1);
    assert_eq!(resp.results[0].document_id, kept_res.id);
    assert_eq!(resp.results[0].matches.len(), 1);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn pdf_search_stale_generation_cancels_and_returns_empty() {
    let dir = testdir("pdf-search-cancel");
    let pdf = dir.join("cancel.pdf");
    std::fs::write(&pdf, b"%PDF-1.4 cancel test").unwrap();
    let grants = Grants::new();
    grants.grant(&pdf);

    let st = MetadataState::open(dir.clone());
    assert!(st.is_available());
    let (res, canon, file) =
        resolve_document_checked(&st, &grants, pdf.to_str().unwrap(), "pdf").unwrap();
    st.reconcile_open_file_sync(res.id.clone(), &canon, "pdf".into(), file.unwrap())
        .unwrap();
    st.pdf_text_upsert_batch_sync(
        res.id.clone(),
        vec![PdfTextPageInput {
            page_index: 0,
            text: "cancellation token 神经网络测试".into(),
        }],
    )
    .unwrap();

    // Capture generation 1, then advance to generation 2 before dispatching search 1.
    let (stale_gen, latest_gen) = st.next_search_generation();
    let (_newer_gen, _) = st.next_search_generation();

    let tx = st.sender().unwrap();
    let (reply_tx, reply_rx) = mpsc::channel();
    tx.send(DbMessage::SearchPdf {
        query: "神经网络".into(),
        options: PdfSearchOptions::default(),
        allowed_document_ids: vec![res.id.clone()],
        generation: stale_gen,
        latest_generation: latest_gen,
        reply: reply_tx,
    })
    .unwrap();
    let cancelled = reply_rx.recv().unwrap().unwrap();
    assert!(cancelled.results.is_empty());
    assert!(!cancelled.truncated);
    assert!(!cancelled.regex_skipped);

    // Fresh search with current generation succeeds normally.
    let fresh = st
        .search_pdf_sync(&grants, "神经网络".into(), PdfSearchOptions::default())
        .unwrap();
    assert_eq!(fresh.results.len(), 1);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
#[ignore = "performance benchmark: run with cargo test --release -- --ignored --nocapture"]
fn bench_pdf_search_6400_pages() {
    use std::time::Instant;

    const NUM_DOCS: usize = 20;
    const PAGES_PER_DOC: usize = 320;
    const RUNS: usize = 20;

    let dir = testdir("pdf-search-bench-6400");
    let ws = dir.join("corpus");
    std::fs::create_dir_all(&ws).unwrap();
    let grants = Grants::new();
    grants.grant(&ws);

    let st = MetadataState::open(dir.clone());
    assert!(st.is_available());

    // ~3 KB mixed Chinese/English technical paragraph block per page.
    let base_block = concat!(
        "在现代技术写作工作台中，文档排版与全文索引需要同时兼顾中文与英文混排场景下的检索延迟和准确率。",
        "Distributed storage systems combine write-ahead logging, B-tree indexing, and incremental compaction ",
        "to deliver predictable tail latency under concurrent analytical and interactive workloads. ",
        "通过对页面文本进行选择性规范化与跨行拼接，阅读器可以在不修改原始文件字节的前提下实现精确的段落定位与高亮展示。",
        "Compiler pipelines perform lexical analysis, syntax tree construction, type inference, and code generation "
    );

    let setup_start = Instant::now();
    for d in 0..NUM_DOCS {
        let pdf = ws.join(format!("paper_{d:02}.pdf"));
        std::fs::write(&pdf, format!("%PDF-1.4 corpus doc {d}")).unwrap();
        let (res, canon, file) =
            resolve_document_checked(&st, &grants, pdf.to_str().unwrap(), "pdf").unwrap();
        st.reconcile_open_file_sync(res.id.clone(), &canon, "pdf".into(), file.unwrap())
            .unwrap();

        let mut pages = Vec::with_capacity(PAGES_PER_DOC);
        for p in 0..PAGES_PER_DOC {
            let mut text = String::with_capacity(3200);
            text.push_str(&format!("Document {d} Page {p}: "));
            while text.len() < 3000 {
                text.push_str(base_block);
            }
            // Inject scattered hits across corpus (40 pages each).
            if p % 160 == (d % 160) {
                text.push_str(" 本文提出一种高效的稀疏注意力机制以降低长序列显存占用。");
            }
            if (p + 80) % 160 == (d % 160) {
                text.push_str(
                    " Extreme ultraviolet photolithography enables sub-nanometer features.",
                );
            }
            pages.push(PdfTextPageInput {
                page_index: p as i64,
                text,
            });
        }
        for chunk in pages.chunks(pdf_search::MAX_PDF_BATCH_PAGES) {
            st.pdf_text_upsert_batch_sync(res.id.clone(), chunk.to_vec())
                .unwrap();
        }
    }
    let setup_ms = setup_start.elapsed().as_secs_f64() * 1000.0;
    println!(
        "[bench] indexed {} docs x {} pages = {} pages (~3 KB/page) in {:.1} ms",
        NUM_DOCS,
        PAGES_PER_DOC,
        NUM_DOCS * PAGES_PER_DOC,
        setup_ms
    );

    let measure = |label: &str, query: &str, expect_hits: bool| {
        let mut times_ms = Vec::with_capacity(RUNS);
        let mut doc_hits = 0usize;
        for _ in 0..RUNS {
            let t0 = Instant::now();
            let resp = st
                .search_pdf_sync(&grants, query.to_string(), PdfSearchOptions::default())
                .unwrap();
            let elapsed = t0.elapsed().as_secs_f64() * 1000.0;
            doc_hits = resp.results.len();
            if expect_hits {
                assert!(doc_hits > 0, "{label}: expected non-empty results");
            } else {
                assert_eq!(doc_hits, 0, "{label}: expected zero hits");
            }
            times_ms.push(elapsed);
        }
        times_ms.sort_by(|a, b| a.total_cmp(b));
        let p50 = times_ms[(RUNS * 50).div_ceil(100) - 1];
        let p95 = times_ms[(RUNS * 95).div_ceil(100) - 1];
        let min = times_ms[0];
        let max = times_ms[RUNS - 1];
        println!(
            "[bench] {label} (query={query:?}, docs_hit={doc_hits}, runs={RUNS}): p50={p50:.2} ms, p95={p95:.2} ms, min={min:.2} ms, max={max:.2} ms"
        );
    };

    measure("chinese_hit", "稀疏注意力机制", true);
    measure("english_hit", "photolithography", true);
    measure("chinese_zero_hit", "不存在的罕见词组", false);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn markdown_document_reading_state_roundtrip() {
    let dir = testdir("markdown-reading-state-roundtrip");
    let md = dir.join("tables.md");
    let original_bytes = b"| Name | Role | Note |\n| --- | --- | --- |\n| Alice | Dev | ok |\n";
    std::fs::write(&md, original_bytes).unwrap();
    let grants = Grants::new();
    grants.grant(&md);

    let st = MetadataState::open(dir.clone());
    assert!(st.is_available());

    // Resolving kind="markdown" identifies by granted path and skips content hashing.
    let (res, _canon, file) =
        resolve_document_checked(&st, &grants, md.to_str().unwrap(), "markdown").unwrap();
    assert!(!res.id.is_empty());
    assert!(!res.possibly_outdated);
    assert!(
        file.is_none(),
        "markdown documents must skip content-hash file opening"
    );

    let payload = json!({
        "version": 1,
        "tableLayouts": {
            "h:name|role|note#0": {
                "cols": { "0": 180, "2": 320 },
                "rows": { "1": 64 }
            }
        }
    });
    st.reading_state_set_sync(res.id.clone(), payload.clone())
        .unwrap();

    let loaded = st.reading_state_get_sync(res.id.clone()).unwrap();
    assert_eq!(loaded, Some(payload));

    // Original `.md` bytes remain untouched.
    assert_eq!(std::fs::read(&md).unwrap(), original_bytes);

    // Removing the missing & aged document cascades to `reading_state`.
    std::fs::remove_file(&md).unwrap();
    {
        let conn = Connection::open(dir.join(DB_FILE_NAME)).unwrap();
        let old = now_ms() - METADATA_CLEANUP_AGE_MS - 1000;
        conn.execute(
            "UPDATE documents SET last_opened_at = ?1 WHERE id = ?2",
            (old, &res.id),
        )
        .unwrap();
    }
    let tx = st.sender().unwrap();
    let (reply_tx, reply_rx) = mpsc::channel();
    tx.send(DbMessage::CleanupRun {
        document_ids: vec![res.id.clone()],
        reply: reply_tx,
    })
    .unwrap();
    assert_eq!(reply_rx.recv().unwrap().unwrap(), 1);
    assert_eq!(st.reading_state_get_sync(res.id).unwrap(), None);

    let _ = std::fs::remove_dir_all(&dir);
}

fn write_test_epub(path: &Path, chapter_body: &str) {
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;
    let file = File::create(path).unwrap();
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default();
    zip.start_file("mimetype", opts).unwrap();
    zip.write_all(b"application/epub+zip").unwrap();
    zip.start_file("META-INF/container.xml", opts).unwrap();
    zip.write_all(
        br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>"#,
    )
    .unwrap();
    zip.start_file("OEBPS/content.opf", opts).unwrap();
    zip.write_all(
        br#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>EPUB FTS Test</dc:title></metadata>
  <manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="c0" href="ch0.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c0"/></spine>
</package>"#,
    )
    .unwrap();
    zip.start_file("OEBPS/nav.xhtml", opts).unwrap();
    zip.write_all(
        r#"<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<body><nav epub:type="toc"><ol><li><a href="ch0.xhtml">第一章 检索架构</a></li></ol></nav></body>
</html>"#
            .as_bytes(),
    )
    .unwrap();
    zip.start_file("OEBPS/ch0.xhtml", opts).unwrap();
    zip.write_all(
        format!(
            r#"<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><body>{chapter_body}</body></html>"#
        )
        .as_bytes(),
    )
    .unwrap();
    zip.finish().unwrap();
}

#[test]
fn epub_index_hash_reconcile_copy_purge_and_cascade_cleanup() {
    let dir = testdir("epub-fts-lifecycle");
    let epub_path = dir.join("guide.epub");
    let copy_path = dir.join("guide-copy.epub");
    write_test_epub(
        &epub_path,
        "<p>Initial 分布式共识令牌 alphaToken in chapter zero.</p>",
    );
    std::fs::copy(&epub_path, &copy_path).unwrap();

    let grants = Grants::new();
    grants.grant(&dir);
    let st = MetadataState::open(dir.clone());
    assert!(st.is_available());

    // 1. Resolve + reconcile + index EPUB -> skips re-indexing on second call.
    let (res, canon, file) =
        resolve_document_checked(&st, &grants, epub_path.to_str().unwrap(), "epub").unwrap();
    let ev = st
        .reconcile_open_file_sync(res.id.clone(), &canon, "epub".into(), file.unwrap())
        .unwrap();
    assert_eq!(
        st.epub_index_document_sync(ev.id.clone(), &canon).unwrap(),
        1
    );
    assert_eq!(st.epub_text_status_sync(ev.id.clone()).unwrap(), vec![0]);
    assert_eq!(
        st.epub_index_document_sync(ev.id.clone(), &canon).unwrap(),
        0,
        "already-indexed EPUB must skip redundant extraction"
    );

    let hit = st
        .search_epub_sync(&grants, "alphaToken".into(), PdfSearchOptions::default())
        .unwrap();
    assert_eq!(hit.results.len(), 1);
    assert_eq!(hit.results[0].matches[0].chapter_title, "第一章 检索架构");

    // 2. Same-hash duplicate inherits epub_text automatically during hash reconciliation.
    let (res_copy, canon_copy, file_copy) =
        resolve_document_checked(&st, &grants, copy_path.to_str().unwrap(), "epub").unwrap();
    let ev_copy = st
        .reconcile_open_file_sync(
            res_copy.id.clone(),
            &canon_copy,
            "epub".into(),
            file_copy.unwrap(),
        )
        .unwrap();
    assert_ne!(ev_copy.id, ev.id);
    assert_eq!(
        st.epub_text_status_sync(ev_copy.id.clone()).unwrap(),
        vec![0],
        "same-hash EPUB copy must reuse indexed epub_text without re-extraction"
    );

    // 3. Overwrite guide.epub with new bytes -> hash change purges stale epub_text and re-indexes new text.
    write_test_epub(
        &epub_path,
        "<p>Updated 新版令牌 betaToken after overwrite.</p>",
    );
    let (res2, canon2, file2) =
        resolve_document_checked(&st, &grants, epub_path.to_str().unwrap(), "epub").unwrap();
    let ev2 = st
        .reconcile_open_file_sync(res2.id.clone(), &canon2, "epub".into(), file2.unwrap())
        .unwrap();
    assert!(ev2.possibly_outdated);
    assert!(
        st.epub_text_status_sync(ev2.id.clone()).unwrap().is_empty(),
        "stale epub_text must be purged when EPUB content hash changes"
    );
    assert_eq!(
        st.epub_index_document_sync(ev2.id.clone(), &canon2)
            .unwrap(),
        1
    );

    let beta = st
        .search_epub_sync(&grants, "betaToken".into(), PdfSearchOptions::default())
        .unwrap();
    assert_eq!(beta.results.len(), 1);
    assert_eq!(beta.results[0].document_id, ev2.id);

    // 4. Cleanup cascades delete to epub_text + epub_text_fts once the file is gone and stale (>90d).
    let _ = std::fs::remove_file(&epub_path);
    {
        let conn = Connection::open(dir.join(DB_FILE_NAME)).unwrap();
        let old = now_ms() - METADATA_CLEANUP_AGE_MS - 1000;
        conn.execute(
            "UPDATE documents SET last_opened_at = ?1 WHERE id = ?2",
            (old, &ev2.id),
        )
        .unwrap();
    }
    let tx = st.sender().unwrap();
    let (reply_tx, reply_rx) = mpsc::channel();
    tx.send(DbMessage::CleanupRun {
        document_ids: vec![ev2.id.clone()],
        reply: reply_tx,
    })
    .unwrap();
    assert_eq!(reply_rx.recv().unwrap().unwrap(), 1);
    let after_cleanup = st
        .search_epub_sync(&grants, "betaToken".into(), PdfSearchOptions::default())
        .unwrap();
    assert!(after_cleanup.results.is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

fn sample_epub_anchor(spine_index: i64) -> Value {
    serde_json::json!({
        "v": 2,
        "kind": "epub",
        "spineIndex": spine_index,
        "chapterTitle": "第 3 章 架构设计",
        "cfi": format!("epubcfi(/6/{}!/4/12,/1:14,/1:52)", (spine_index + 1) * 2),
        "quote": {
            "exact": "选中的原文",
            "prefix": "前 32 个字符上下文",
            "suffix": "后 32 个字符上下文"
        }
    })
}

#[test]
fn epub_v2_annotations_crud_unlocated_and_validation() {
    let dir = testdir("epub-v2-annotations");
    let st = MetadataState::open(dir.clone());
    assert!(st.is_available());

    let epub_doc = st
        .resolve_by_path_sync("/ws/book.epub".into(), "epub".into(), 100, 1)
        .unwrap();
    let pdf_doc = st
        .resolve_by_path_sync("/ws/paper.pdf".into(), "pdf".into(), 100, 1)
        .unwrap();

    // 1. Valid EPUB v2 upsert/list/update/unlocated/delete roundtrip.
    let created = st
        .annotation_upsert_sync(AnnotationUpsertInput {
            id: None,
            document_id: epub_doc.id.clone(),
            kind: "highlight".into(),
            color: "yellow".into(),
            page_index: 3,
            anchor_json: sample_epub_anchor(3),
            note: String::new(),
            unlocated: None,
        })
        .unwrap();
    assert_eq!(created.page_index, 3);
    assert!(!created.unlocated);
    assert_eq!(created.anchor_json["v"], 2);
    assert_eq!(created.anchor_json["kind"], "epub");
    assert_eq!(created.anchor_json["spineIndex"], 3);

    // Update color, note, and unlocated = true -> false.
    let unlocated = st
        .annotation_upsert_sync(AnnotationUpsertInput {
            id: Some(created.id.clone()),
            document_id: epub_doc.id.clone(),
            kind: "note".into(),
            color: "blue".into(),
            page_index: 3,
            anchor_json: sample_epub_anchor(3),
            note: "需要复习此段".into(),
            unlocated: Some(true),
        })
        .unwrap();
    assert!(unlocated.unlocated);
    assert_eq!(unlocated.color, "blue");
    assert_eq!(unlocated.note, "需要复习此段");

    let relocated = st
        .annotation_upsert_sync(AnnotationUpsertInput {
            id: Some(created.id.clone()),
            document_id: epub_doc.id.clone(),
            kind: "note".into(),
            color: "green".into(),
            page_index: 4,
            anchor_json: sample_epub_anchor(4),
            note: "已重定位至下一章".into(),
            unlocated: Some(false),
        })
        .unwrap();
    assert!(!relocated.unlocated);
    assert_eq!(relocated.page_index, 4);

    let listed = st.annotations_list_sync(epub_doc.id.clone()).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, created.id);
    assert_eq!(listed[0].page_index, 4);
    assert!(!listed[0].unlocated);

    // 2. Reject malformed EPUB v2 anchors and mismatched document kinds.
    let mut bad_missing_cfi = sample_epub_anchor(0);
    bad_missing_cfi.as_object_mut().unwrap().remove("cfi");
    assert!(validate_anchor(&bad_missing_cfi, 0).is_err());

    let mut bad_cfi_wrapper = sample_epub_anchor(0);
    bad_cfi_wrapper["cfi"] = serde_json::json!("/6/2!/4/2/1:0");
    assert!(validate_anchor(&bad_cfi_wrapper, 0).is_err());

    let mut bad_empty_cfi = sample_epub_anchor(0);
    bad_empty_cfi["cfi"] = serde_json::json!("epubcfi(   )");
    assert!(validate_anchor(&bad_empty_cfi, 0).is_err());

    // spineIndex != page_index
    assert!(validate_anchor(&sample_epub_anchor(2), 1).is_err());

    let mut bad_kind = sample_epub_anchor(0);
    bad_kind["kind"] = serde_json::json!("pdf");
    assert!(validate_anchor(&bad_kind, 0).is_err());

    let mut bad_empty_exact = sample_epub_anchor(0);
    bad_empty_exact["quote"]["exact"] = serde_json::json!("   ");
    assert!(validate_anchor(&bad_empty_exact, 0).is_err());

    let mut bad_unknown_field = sample_epub_anchor(0);
    bad_unknown_field["extra"] = serde_json::json!(true);
    assert!(validate_anchor(&bad_unknown_field, 0).is_err());

    let mut bad_long_title = sample_epub_anchor(0);
    bad_long_title["chapterTitle"] =
        serde_json::json!("a".repeat(MAX_EPUB_CHAPTER_TITLE_BYTES + 1));
    assert!(validate_anchor(&bad_long_title, 0).is_err());

    let mut bad_long_cfi = sample_epub_anchor(0);
    bad_long_cfi["cfi"] = serde_json::json!(format!("epubcfi({})", "a".repeat(MAX_EPUB_CFI_BYTES)));
    assert!(validate_anchor(&bad_long_cfi, 0).is_err());

    // Cross-kind rejection: EPUB v2 on PDF doc & PDF v1 on EPUB doc.
    assert!(st
        .annotation_upsert_sync(AnnotationUpsertInput {
            id: None,
            document_id: pdf_doc.id.clone(),
            kind: "highlight".into(),
            color: "yellow".into(),
            page_index: 0,
            anchor_json: sample_epub_anchor(0),
            note: String::new(),
            unlocated: None,
        })
        .is_err());
    assert!(st
        .annotation_upsert_sync(AnnotationUpsertInput {
            id: None,
            document_id: epub_doc.id.clone(),
            kind: "highlight".into(),
            color: "yellow".into(),
            page_index: 0,
            anchor_json: sample_anchor(1),
            note: String::new(),
            unlocated: None,
        })
        .is_err());

    // 3. PDF export v1 contract remains strictly PDF-only (EPUB annotations never leak into export).
    let pdf_ann = st
        .annotation_upsert_sync(AnnotationUpsertInput {
            id: None,
            document_id: pdf_doc.id.clone(),
            kind: "highlight".into(),
            color: "pink".into(),
            page_index: 0,
            anchor_json: sample_anchor(1),
            note: "pdf note".into(),
            unlocated: None,
        })
        .unwrap();
    assert_eq!(pdf_ann.anchor_json["v"], 1);
    {
        let conn = Connection::open(dir.join(DB_FILE_NAME)).unwrap();
        let epub_hash = "a".repeat(64);
        let pdf_hash = "b".repeat(64);
        conn.execute(
            "UPDATE documents SET content_hash = ?1 WHERE id = ?2",
            (&epub_hash, &epub_doc.id),
        )
        .unwrap();
        conn.execute(
            "UPDATE documents SET content_hash = ?1 WHERE id = ?2",
            (&pdf_hash, &pdf_doc.id),
        )
        .unwrap();
        let exported = handle_export_annotations(&conn, None).unwrap();
        assert_eq!(exported.documents.len(), 1);
        assert_eq!(exported.documents[0].file_name, "paper.pdf");
        assert_eq!(exported.documents[0].annotations.len(), 1);
        // Exporting an EPUB document id via PDF export rejects cleanly.
        assert!(handle_export_annotations(&conn, Some(&epub_doc.id)).is_err());
    }

    // Delete EPUB annotation cleanly.
    st.annotation_delete_sync(created.id).unwrap();
    assert!(st.annotations_list_sync(epub_doc.id).unwrap().is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}
