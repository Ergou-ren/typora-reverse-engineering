use super::*;
use rust_xlsxwriter::{Formula, Workbook};
use std::fs;
use std::io::Write;
use std::time::Instant;

fn temp_dir(tag: &str) -> PathBuf {
    let seq = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "pica-table-test-{tag}-{}-{seq}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn csv_and_tsv_bom_quotes_newlines_and_pagination() {
    let dir = temp_dir("csv-bom");
    let csv_path = dir.join("sample.csv");
    let mut bytes = vec![0xEF, 0xBB, 0xBF];
    bytes.extend_from_slice(
        b"Name,Note,Score\r\n\"Alice, A.\",\"Line 1\nLine 2\",98.5\r\nBob,\"Said \"\"Hi\"\"\",42\r\nCharlie\r\n",
    );
    fs::write(&csv_path, &bytes).unwrap();

    let mgr = TableManagerInner::new();
    let info = mgr.open_path(csv_path.clone()).unwrap();
    assert_eq!(info.format, TableFormat::Csv);
    assert_eq!(info.delimiter.as_deref(), Some(","));
    assert!(info.has_bom);
    assert!(!info.read_only);
    assert!(!info.has_formulas);
    assert_eq!(info.sheets.len(), 1);
    assert_eq!(info.sheets[0].row_count, 4);
    assert_eq!(info.sheets[0].col_count, 3);

    let w1 = mgr.read_window(&info.session_id, 0, 0, 2, 0, 10).unwrap();
    assert_eq!(w1.total_rows, 4);
    assert_eq!(w1.rows[0], vec!["Name", "Note", "Score"]);
    assert_eq!(w1.rows[1], vec!["Alice, A.", "Line 1\nLine 2", "98.5"]);
    assert_eq!(w1.source_row_indices, vec![0, 1]);

    let w2 = mgr.read_window(&info.session_id, 0, 2, 5, 1, 2).unwrap();
    assert_eq!(w2.rows[0], vec!["Said \"Hi\"", "42"]);
    assert_eq!(w2.rows[1], Vec::<String>::new());
    assert_eq!(w2.source_row_indices, vec![2, 3]);

    // TSV detection
    let tsv_path = dir.join("data.tsv");
    fs::write(&tsv_path, "k\tv\nalpha\t10\nbeta\t20\n").unwrap();
    let tsv_info = mgr.open_path(tsv_path).unwrap();
    assert_eq!(tsv_info.format, TableFormat::Tsv);
    assert_eq!(tsv_info.delimiter.as_deref(), Some("\t"));
    let tw = mgr
        .read_window(&tsv_info.session_id, 0, 0, 10, 0, 10)
        .unwrap();
    assert_eq!(
        tw.rows,
        vec![vec!["k", "v"], vec!["alpha", "10"], vec!["beta", "20"]]
    );

    assert!(mgr.close(&info.session_id));
    assert!(!mgr.close(&info.session_id));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn streaming_100k_row_csv_paginates_fast_and_accurately() {
    let dir = temp_dir("csv-100k");
    let path = dir.join("big.csv");
    {
        let f = fs::File::create(&path).unwrap();
        let mut w = std::io::BufWriter::with_capacity(256 * 1024, f);
        writeln!(w, "id,label,metric").unwrap();
        for i in 1..=100_000usize {
            writeln!(w, "{i},row-{i},{}", (i * 17) % 1000).unwrap();
        }
        w.flush().unwrap();
    }

    let mgr = TableManagerInner::new();
    let t_open = Instant::now();
    let info = mgr.open_path(path).unwrap();
    let open_ms = t_open.elapsed().as_millis();

    assert_eq!(info.sheets[0].row_count, 100_001);
    assert_eq!(info.sheets[0].col_count, 3);
    assert!(!info.read_only);

    let t_win = Instant::now();
    let tail = mgr
        .read_window(&info.session_id, 0, 99_950, 50, 0, 3)
        .unwrap();
    let win_ms = t_win.elapsed().as_millis();

    assert_eq!(tail.rows.len(), 50);
    assert_eq!(tail.rows[0], vec!["99950", "row-99950", "150"]);
    assert_eq!(tail.rows[49], vec!["99999", "row-99999", "983"]);
    assert_eq!(tail.source_row_indices[0], 99_950);
    assert!(
        open_ms < 5_000,
        "100k CSV index took unexpectedly long in debug: {open_ms}ms"
    );
    assert!(
        win_ms < 500,
        "100k CSV tail window seek took unexpectedly long: {win_ms}ms"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn oversized_csv_cell_is_rejected_cleanly() {
    let dir = temp_dir("csv-limit");
    let path = dir.join("huge-cell.csv");
    let huge = "a".repeat(csv_engine::MAX_CELL_BYTES + 16);
    fs::write(&path, format!("h1\n{huge}\n")).unwrap();

    let mgr = TableManagerInner::new();
    let err = mgr.open_path(path).unwrap_err();
    assert!(err.starts_with("CSV_LIMIT_EXCEEDED:"), "got: {err}");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn sort_and_filter_with_natural_numbers_empty_last_and_pagination() {
    let dir = temp_dir("query");
    let path = dir.join("scores.csv");
    fs::write(
        &path,
        "Name,Score,Group\nBob,20,alpha\nAlice,5,beta\nEmptyScore,,alpha\nDan,100,alpha\nCara,10,Beta\n",
    )
    .unwrap();

    let mgr = TableManagerInner::new();
    let info = mgr.open_path(path).unwrap();

    // Numeric ascending with header preserved: 5, 10, 20, 100, "" (empty always last!)
    let asc = mgr
        .query(
            &info.session_id,
            TableQuerySpec {
                sheet_index: 0,
                sort: Some(TableSortSpec {
                    col: 1,
                    direction: TableSortDirection::Asc,
                }),
                filters: vec![],
                preserve_header_row: true,
                row_offset: 0,
                row_limit: 10,
                col_offset: 0,
                col_limit: 10,
            },
        )
        .unwrap();
    assert_eq!(asc.matched_rows, 6);
    let asc_scores: Vec<&str> = asc.window.rows.iter().map(|r| r[1].as_str()).collect();
    assert_eq!(asc_scores, vec!["Score", "5", "10", "20", "100", ""]);

    // Numeric descending: 100, 20, 10, 5, "" (empty STILL at bottom!)
    let desc = mgr
        .query(
            &info.session_id,
            TableQuerySpec {
                sheet_index: 0,
                sort: Some(TableSortSpec {
                    col: 1,
                    direction: TableSortDirection::Desc,
                }),
                filters: vec![],
                preserve_header_row: true,
                row_offset: 0,
                row_limit: 10,
                col_offset: 0,
                col_limit: 10,
            },
        )
        .unwrap();
    let desc_scores: Vec<&str> = desc.window.rows.iter().map(|r| r[1].as_str()).collect();
    assert_eq!(desc_scores, vec!["Score", "100", "20", "10", "5", ""]);

    // Filter equals "alpha" + sort asc + paginated window (offset 1, limit 2)
    let filtered = mgr
        .query(
            &info.session_id,
            TableQuerySpec {
                sheet_index: 0,
                sort: Some(TableSortSpec {
                    col: 1,
                    direction: TableSortDirection::Asc,
                }),
                filters: vec![TableFilterSpec {
                    col: 2,
                    op: TableFilterOp::Equals,
                    value: "alpha".to_string(),
                }],
                preserve_header_row: true,
                row_offset: 1,
                row_limit: 2,
                col_offset: 0,
                col_limit: 10,
            },
        )
        .unwrap();
    assert_eq!(filtered.matched_rows, 4); // header + Bob(20), Dan(100), EmptyScore("")
    assert_eq!(filtered.window.rows.len(), 2);
    assert_eq!(filtered.window.rows[0][0], "Bob");
    assert_eq!(filtered.window.rows[1][0], "Dan");

    // Subsequent read_window honors the active query pagination
    let page2 = mgr.read_window(&info.session_id, 0, 3, 2, 0, 10).unwrap();
    assert_eq!(page2.rows.len(), 1);
    assert_eq!(page2.rows[0][0], "EmptyScore");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn mutations_and_atomic_save_roundtrip_csv_and_pure_xlsx() {
    let dir = temp_dir("mutate-save");
    let grants = Grants::new();
    grants.grant(&dir);

    // 1. CSV mutate & atomic save preserving BOM
    let csv_path = dir.join("edit.csv");
    let mut init = vec![0xEF, 0xBB, 0xBF];
    init.extend_from_slice(b"A,B\n1,2\n3,4\n");
    fs::write(&csv_path, &init).unwrap();

    let mgr = TableManagerInner::new();
    let info = mgr.open_path(csv_path.clone()).unwrap();

    let m1 = mgr
        .mutate(
            &info.session_id,
            TableMutation::SetCell {
                sheet_index: 0,
                row: 1,
                col: 1,
                value: "200".to_string(),
            },
        )
        .unwrap();
    assert!(m1.dirty);

    mgr.mutate(
        &info.session_id,
        TableMutation::InsertRow {
            sheet_index: 0,
            at: 3,
        },
    )
    .unwrap();
    mgr.mutate(
        &info.session_id,
        TableMutation::SetCell {
            sheet_index: 0,
            row: 3,
            col: 0,
            value: "5".to_string(),
        },
    )
    .unwrap();
    mgr.mutate(
        &info.session_id,
        TableMutation::InsertCol {
            sheet_index: 0,
            at: 2,
        },
    )
    .unwrap();
    mgr.mutate(
        &info.session_id,
        TableMutation::SetCell {
            sheet_index: 0,
            row: 0,
            col: 2,
            value: "C".to_string(),
        },
    )
    .unwrap();
    mgr.mutate(
        &info.session_id,
        TableMutation::DeleteRow {
            sheet_index: 0,
            at: 2,
        },
    )
    .unwrap();

    let saved = mgr.save_in_place(&info.session_id, &grants).unwrap();
    assert!(!saved.dirty);

    // Reopen & verify roundtrip
    let reopened = mgr.open_path(csv_path.clone()).unwrap();
    assert!(reopened.has_bom);
    let w = mgr
        .read_window(&reopened.session_id, 0, 0, 10, 0, 10)
        .unwrap();
    assert_eq!(
        w.rows,
        vec![vec!["A", "B", "C"], vec!["1", "200", ""], vec!["5", "", ""],]
    );

    // 2. Pure-data multi-sheet XLSX mutate & atomic save
    let xlsx_path = dir.join("pure.xlsx");
    {
        let mut wb = Workbook::new();
        let ws1 = wb.add_worksheet();
        ws1.set_name("Metrics").unwrap();
        ws1.write_string(0, 0, "Metric").unwrap();
        ws1.write_string(0, 1, "Value").unwrap();
        ws1.write_string(1, 0, "Latency").unwrap();
        ws1.write_number(1, 1, 12.5).unwrap();

        let ws2 = wb.add_worksheet();
        ws2.set_name("Notes").unwrap();
        ws2.write_string(0, 0, "Owner").unwrap();
        ws2.write_string(1, 0, "Pica").unwrap();
        wb.save(&xlsx_path).unwrap();
    }

    let xinfo = mgr.open_path(xlsx_path.clone()).unwrap();
    assert_eq!(xinfo.format, TableFormat::Xlsx);
    assert!(!xinfo.has_formulas);
    assert_eq!(xinfo.formula_count, 0);
    assert_eq!(xinfo.sheets.len(), 2);
    assert_eq!(xinfo.sheets[0].name, "Metrics");
    assert_eq!(xinfo.sheets[1].name, "Notes");

    mgr.mutate(
        &xinfo.session_id,
        TableMutation::SetCell {
            sheet_index: 0,
            row: 1,
            col: 1,
            value: "9.25".to_string(),
        },
    )
    .unwrap();
    mgr.mutate(
        &xinfo.session_id,
        TableMutation::DeleteCol {
            sheet_index: 1,
            at: 0,
        },
    )
    .unwrap();
    mgr.mutate(
        &xinfo.session_id,
        TableMutation::InsertCol {
            sheet_index: 1,
            at: 0,
        },
    )
    .unwrap();
    mgr.mutate(
        &xinfo.session_id,
        TableMutation::SetCell {
            sheet_index: 1,
            row: 0,
            col: 0,
            value: "Updated".to_string(),
        },
    )
    .unwrap();

    let xsaved = mgr.save_in_place(&xinfo.session_id, &grants).unwrap();
    assert!(!xsaved.dirty);

    let xre = mgr.open_path(xlsx_path).unwrap();
    assert!(!xre.has_formulas);
    let xw0 = mgr.read_window(&xre.session_id, 0, 0, 10, 0, 10).unwrap();
    assert_eq!(
        xw0.rows,
        vec![vec!["Metric", "Value"], vec!["Latency", "9.25"]]
    );
    let xw1 = mgr.read_window(&xre.session_id, 1, 0, 10, 0, 10).unwrap();
    assert_eq!(xw1.rows[0], vec!["Updated"]);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn formula_xlsx_blocks_in_place_overwrite_and_supports_safe_save_as() {
    let dir = temp_dir("formula-guard");
    let grants = Grants::new();
    grants.grant(&dir);

    let formula_xlsx = dir.join("budget.xlsx");
    {
        let mut wb = Workbook::new();
        let ws = wb.add_worksheet();
        ws.set_name("Budget").unwrap();
        ws.write_string(0, 0, "Item").unwrap();
        ws.write_string(0, 1, "Cost").unwrap();
        ws.write_string(1, 0, "A").unwrap();
        ws.write_number(1, 1, 10).unwrap();
        ws.write_string(2, 0, "B").unwrap();
        ws.write_number(2, 1, 20).unwrap();
        ws.write_string(3, 0, "Total").unwrap();
        ws.write_formula(3, 1, Formula::new("=SUM(B2:B3)").set_result("30"))
            .unwrap();

        let ws2 = wb.add_worksheet();
        ws2.set_name("Meta").unwrap();
        ws2.write_string(0, 0, "Year").unwrap();
        ws2.write_number(0, 1, 2026).unwrap();
        wb.save(&formula_xlsx).unwrap();
    }
    let original_bytes = fs::read(&formula_xlsx).unwrap();

    let mgr = TableManagerInner::new();
    let info = mgr.open_path(formula_xlsx.clone()).unwrap();
    assert!(info.has_formulas);
    assert_eq!(info.formula_count, 1);
    assert!(info.sheets[0].has_formulas);
    assert_eq!(info.sheets[0].formula_count, 1);
    assert!(!info.sheets[1].has_formulas);

    // Cached evaluated value "30" is readable!
    let w = mgr.read_window(&info.session_id, 0, 0, 10, 0, 10).unwrap();
    assert_eq!(w.rows[3], vec!["Total", "30"]);

    // Edit a cell, then attempt in-place save -> MUST be blocked, original bytes 100% untouched!
    mgr.mutate(
        &info.session_id,
        TableMutation::SetCell {
            sheet_index: 0,
            row: 1,
            col: 1,
            value: "15".to_string(),
        },
    )
    .unwrap();

    let err_save = mgr.save_in_place(&info.session_id, &grants).unwrap_err();
    assert!(
        err_save.starts_with("FORMULA_OVERWRITE_BLOCKED:"),
        "expected FORMULA_OVERWRITE_BLOCKED, got: {err_save}"
    );
    assert_eq!(fs::read(&formula_xlsx).unwrap(), original_bytes);

    // Attempt save_as back onto the same source path without allow_strip_formulas -> MUST be blocked!
    let err_same = mgr
        .save_as(
            &info.session_id,
            &formula_xlsx.to_string_lossy(),
            TableSaveAsOptions::default(),
            &grants,
        )
        .unwrap_err();
    assert!(
        err_same.starts_with("FORMULA_OVERWRITE_BLOCKED:"),
        "expected FORMULA_OVERWRITE_BLOCKED on same path, got: {err_same}"
    );
    assert_eq!(fs::read(&formula_xlsx).unwrap(), original_bytes);

    // Save-As to a new granted `.xlsx` copy -> succeeds as pure evaluated values!
    let copy_xlsx = dir.join("budget-values.xlsx");
    let saved_xlsx = mgr
        .save_as(
            &info.session_id,
            &copy_xlsx.to_string_lossy(),
            TableSaveAsOptions {
                format: Some(TableFormat::Xlsx),
                sheet_index: None,
                scope: TableSaveScope::AllSheets,
                allow_strip_formulas: false,
            },
            &grants,
        )
        .unwrap();
    assert_eq!(saved_xlsx.format, TableFormat::Xlsx);
    assert!(saved_xlsx.bytes_written > 0);
    // Original formula file STILL byte-for-byte untouched!
    assert_eq!(fs::read(&formula_xlsx).unwrap(), original_bytes);

    let copy_info = mgr.open_path(copy_xlsx).unwrap();
    assert!(!copy_info.has_formulas);
    assert_eq!(copy_info.sheets.len(), 2);
    let cw = mgr
        .read_window(&copy_info.session_id, 0, 0, 10, 0, 10)
        .unwrap();
    assert_eq!(cw.rows[1], vec!["A", "15"]);
    assert_eq!(cw.rows[3], vec!["Total", "30"]);

    // Save-As active sheet to `.csv` -> succeeds!
    let copy_csv = dir.join("budget-export.csv");
    let saved_csv = mgr
        .save_as(
            &info.session_id,
            &copy_csv.to_string_lossy(),
            TableSaveAsOptions {
                format: Some(TableFormat::Csv),
                sheet_index: Some(0),
                scope: TableSaveScope::ActiveSheet,
                allow_strip_formulas: false,
            },
            &grants,
        )
        .unwrap();
    assert_eq!(saved_csv.format, TableFormat::Csv);
    let csv_text = fs::read_to_string(&copy_csv).unwrap();
    assert!(csv_text.contains("Total,30"));
    assert!(csv_text.contains("A,15"));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn unauthorized_paths_are_rejected_for_save_and_save_as() {
    let granted_dir = temp_dir("auth-ok");
    let secret_dir = temp_dir("auth-denied");
    let grants = Grants::new();
    grants.grant(&granted_dir);

    let csv_path = granted_dir.join("ok.csv");
    fs::write(&csv_path, "a,b\n1,2\n").unwrap();

    // Opening an ungranted file fails check_grant
    let denied_src = secret_dir.join("secret.csv");
    fs::write(&denied_src, "x,y\n9,8\n").unwrap();
    assert!(check_grant(&grants, &denied_src.to_string_lossy()).is_err());

    let mgr = TableManagerInner::new();
    let info = mgr.open_path(csv_path.clone()).unwrap();

    // Save-As to ungranted directory MUST fail and create zero files!
    let denied_dst = secret_dir.join("exfil.csv");
    let err = mgr
        .save_as(
            &info.session_id,
            &denied_dst.to_string_lossy(),
            TableSaveAsOptions::default(),
            &grants,
        )
        .unwrap_err();
    assert!(err.to_lowercase().contains("not granted"), "got: {err}");
    assert!(!denied_dst.exists());

    // Save in-place when Grants is empty MUST fail!
    let empty_grants = Grants::new();
    assert!(mgr.save_in_place(&info.session_id, &empty_grants).is_err());

    let _ = fs::remove_dir_all(&granted_dir);
    let _ = fs::remove_dir_all(&secret_dir);
}

#[test]
fn utf8_bom_csv_over_150_rows_paginates_and_queries_without_offset_drift() {
    let dir = temp_dir("csv-bom-blocks");
    let path = dir.join("bom-200.csv");
    {
        let mut f = fs::File::create(&path).unwrap();
        f.write_all(&[0xEF, 0xBB, 0xBF]).unwrap();
        writeln!(f, "id,tag,val").unwrap();
        for i in 1..=200usize {
            let group = if i % 2 == 0 { "even" } else { "odd" };
            writeln!(f, "{i},{group},item-{i:03}").unwrap();
        }
        f.flush().unwrap();
    }

    let mgr = TableManagerInner::new();
    let info = mgr.open_path(path).unwrap();
    assert!(info.has_bom);
    assert_eq!(info.sheets[0].row_count, 201);

    // Block 0 (row 0): MUST NOT re-read UTF-8 BOM `\u{FEFF}` into header cell
    let w0 = mgr.read_window(&info.session_id, 0, 0, 3, 0, 3).unwrap();
    assert_eq!(w0.rows[0], vec!["id", "tag", "val"]);
    assert_eq!(w0.rows[1], vec!["1", "odd", "item-001"]);
    assert_eq!(w0.rows[2], vec!["2", "even", "item-002"]);

    // Block 1 boundary (row 64 -> id=64)
    let w64 = mgr.read_window(&info.session_id, 0, 64, 3, 0, 3).unwrap();
    assert_eq!(w64.rows[0], vec!["64", "even", "item-064"]);
    assert_eq!(w64.rows[1], vec!["65", "odd", "item-065"]);
    assert_eq!(w64.rows[2], vec!["66", "even", "item-066"]);

    // Block 2 boundary (row 128 -> id=128)
    let w128 = mgr.read_window(&info.session_id, 0, 128, 3, 0, 3).unwrap();
    assert_eq!(w128.rows[0], vec!["128", "even", "item-128"]);
    assert_eq!(w128.rows[1], vec!["129", "odd", "item-129"]);
    assert_eq!(w128.rows[2], vec!["130", "even", "item-130"]);

    // Block 3 boundary (row 192 -> id=192)
    let w192 = mgr.read_window(&info.session_id, 0, 192, 5, 0, 3).unwrap();
    assert_eq!(w192.rows[0], vec!["192", "even", "item-192"]);
    assert_eq!(w192.rows[4], vec!["196", "even", "item-196"]);

    // Query (filter "even" + sort id DESC, header preserved) exercises `read_indexed_rows`
    // seeking across blocks 3, 2, 1, and 0 on a BOM-prefixed CSV!
    let q = mgr
        .query(
            &info.session_id,
            TableQuerySpec {
                sheet_index: 0,
                sort: Some(TableSortSpec {
                    col: 0,
                    direction: TableSortDirection::Desc,
                }),
                filters: vec![TableFilterSpec {
                    col: 1,
                    op: TableFilterOp::Equals,
                    value: "even".to_string(),
                }],
                preserve_header_row: true,
                row_offset: 0,
                row_limit: 5,
                col_offset: 0,
                col_limit: 3,
            },
        )
        .unwrap();
    assert_eq!(q.matched_rows, 101); // header + 100 even rows
    assert_eq!(q.window.rows[0], vec!["id", "tag", "val"]);
    assert_eq!(q.window.rows[1], vec!["200", "even", "item-200"]);
    assert_eq!(q.window.rows[2], vec!["198", "even", "item-198"]);
    assert_eq!(q.window.rows[3], vec!["196", "even", "item-196"]);
    assert_eq!(q.window.rows[4], vec!["194", "even", "item-194"]);

    // Paginate into the middle & tail of the sorted BOM query (spanning blocks 2 -> 0)
    let q_mid = mgr.read_window(&info.session_id, 0, 50, 3, 0, 3).unwrap();
    assert_eq!(q_mid.rows[0], vec!["102", "even", "item-102"]);
    assert_eq!(q_mid.rows[1], vec!["100", "even", "item-100"]);
    assert_eq!(q_mid.rows[2], vec!["98", "even", "item-098"]);

    let q_tail = mgr.read_window(&info.session_id, 0, 99, 5, 0, 3).unwrap();
    assert_eq!(
        q_tail.rows,
        vec![vec!["4", "even", "item-004"], vec!["2", "even", "item-002"]]
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn xlsx_save_keeps_times_independent_of_the_workbook_epoch() {
    use calamine::{open_workbook_auto, Data, Reader};
    use rust_xlsxwriter::{ExcelDateTime, Format};
    use std::io::{Cursor, Read, Write};
    use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

    let dir = temp_dir("xlsx-time-epochs");
    let grants = Grants::new();
    grants.grant(&dir);
    let date = ExcelDateTime::from_ymd(2026, 12, 25).unwrap();
    let datetime = date.clone().and_hms_milli(11, 12, 13, 123).unwrap();
    let time = 0.5584837962962963;
    let duration = 26.0 / 24.0;

    for epoch in [1904, 1900] {
        let path = dir.join(format!("dates-{epoch}.xlsx"));
        let offset = if epoch == 1904 { 1462.0 } else { 0.0 };
        let mut wb = Workbook::new();
        let main = wb.add_worksheet().set_name("Main").unwrap();
        main.write_number(1, 1, 8.0).unwrap();
        let dates = wb.add_worksheet().set_name("Dates").unwrap();
        for (col, value, format) in [
            (0, date.to_excel() - offset, "yyyy-mm-dd"),
            (1, time, "h:mm:ss"),
            (2, duration, "[h]:mm:ss"),
            (3, datetime.to_excel() - offset, "yyyy-mm-dd hh:mm:ss.000"),
            (4, 0.0, "h:mm:ss"),
            (5, 0.12345678901234, "hh:mm:ss.000"),
            // The same serials as B2 and E2, but these represent calendar dates.
            (6, 1462.0 - offset, "yyyy-mm-dd"),
            (7, 1462.0 - offset + time, "yyyy-mm-dd hh:mm:ss"),
            (8, time, r#"[Red]hh:mm:ss "day""#),
            (
                9,
                1462.0 - offset + 0.46681855324074073,
                "yyyy-mm-dd hh:mm:ss.000",
            ),
        ] {
            dates
                .write_number_with_format(1, col, value, &Format::new().set_num_format(format))
                .unwrap();
        }
        // rust_xlsxwriter emits a 1900 workbook. Set the epoch only on the input fixture.
        if epoch == 1904 {
            let mut src = ZipArchive::new(Cursor::new(wb.save_to_buffer().unwrap())).unwrap();
            let mut dest = ZipWriter::new(fs::File::create(&path).unwrap());
            for i in 0..src.len() {
                let mut file = src.by_index(i).unwrap();
                if file.name().unwrap() == "xl/workbook.xml" {
                    let mut xml = String::new();
                    file.read_to_string(&mut xml).unwrap();
                    dest.start_file("xl/workbook.xml", SimpleFileOptions::default())
                        .unwrap();
                    dest.write_all(
                        xml.replace("<workbookPr", r#"<workbookPr date1904="1""#)
                            .as_bytes(),
                    )
                    .unwrap();
                } else {
                    dest.raw_copy_file(file).unwrap();
                }
            }
            dest.finish().unwrap();
        } else {
            wb.save(&path).unwrap();
        }

        let mgr = TableManagerInner::new();
        let info = mgr.open_path(path.clone()).unwrap();
        let before = mgr.read_window(&info.session_id, 1, 1, 1, 0, 10).unwrap();
        mgr.mutate(
            &info.session_id,
            TableMutation::SetCell {
                sheet_index: 0,
                row: 1,
                col: 1,
                value: "9".into(),
            },
        )
        .unwrap();
        mgr.save_in_place(&info.session_id, &grants).unwrap();

        let mut reopened = open_workbook_auto(&path).unwrap();
        assert_eq!(
            reopened.worksheet_range("Main").unwrap().get_value((1, 1)),
            Some(&Data::Float(9.0))
        );
        let dates = reopened.worksheet_range("Dates").unwrap();
        let at = |col| match dates.get_value((1, col)) {
            Some(Data::DateTime(dt)) => *dt,
            other => {
                panic!("expected a typed date/time in column {col} ({epoch}), got {other:?}")
            }
        };
        assert!(!at(1).is_duration());
        assert_eq!(at(1).as_f64(), time, "epoch {epoch}");
        assert_eq!(at(1).to_ymd_hms_milli(), (1899, 12, 31, 13, 24, 13, 0));
        assert_eq!(at(0).to_ymd_hms_milli(), (2026, 12, 25, 0, 0, 0, 0));
        assert!(at(2).is_duration());
        assert_eq!(at(2).as_f64(), duration);
        assert_eq!(at(3).to_ymd_hms_milli(), (2026, 12, 25, 11, 12, 13, 123));
        assert_eq!(at(4).as_f64(), 0.0);
        assert_eq!(at(5).as_f64(), 0.12345678901234);
        assert_eq!(before.rows[0][1], "13:24:13");
        assert_eq!(before.rows[0][4], "00:00:00");
        assert_eq!(at(6).to_ymd_hms_milli(), (1904, 1, 1, 0, 0, 0, 0));
        assert_eq!(at(7).to_ymd_hms_milli(), (1904, 1, 1, 13, 24, 13, 0));
        assert_eq!(at(8).as_f64(), time);
        assert_eq!(at(9).to_ymd_hms_milli(), (1904, 1, 1, 11, 12, 13, 123));
        assert_eq!(before.rows[0][6], "1904-01-01");
        assert_eq!(before.rows[0][7], "1904-01-01 13:24:13");
        assert_eq!(before.rows[0][8], "13:24:13");
        assert_eq!(before.rows[0][9], "1904-01-01 11:12:13.123");
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn xlsx_save_preserves_untouched_cell_types_and_exact_values_across_sheets() {
    use calamine::{open_workbook_auto, Data, Reader};
    use rust_xlsxwriter::{ExcelDateTime, Format};
    use std::io::Read;

    let dir = temp_dir("xlsx-preserve-types");
    let grants = Grants::new();
    grants.grant(&dir);

    let xlsx_path = dir.join("dual-sheet-types.xlsx");
    {
        let mut wb = Workbook::new();

        // Sheet 1: Main (will edit ONLY Main!B2 from 8 -> 9)
        let ws_main = wb.add_worksheet();
        ws_main.set_name("Main").unwrap();
        ws_main.write_string(0, 0, "Item").unwrap();
        ws_main.write_string(0, 1, "Quantity").unwrap();
        ws_main.write_string(1, 0, "Test").unwrap();
        ws_main.write_number(1, 1, 8.0).unwrap();
        ws_main.write_string(2, 0, "Active").unwrap();
        ws_main.write_boolean(2, 1, true).unwrap();
        ws_main.write_string(3, 0, "VersionText").unwrap();
        ws_main.write_string(3, 1, "1.20").unwrap();

        // Sheet 2: Other (untouched sheet with text cells + homomorphic native types)
        let ws_other = wb.add_worksheet();
        ws_other.set_name("Other").unwrap();
        let headers = [
            "LongId",
            "Version",
            "SciCode",
            "Padded",
            "BoolText",
            "BoolFalseText",
            "NativeNum",
            "NativeFloat",
            "NativeBoolTrue",
            "NativeBoolFalse",
            "Date",
            "DateTime",
            "Time",
            "Duration",
        ];
        for (c, h) in headers.iter().enumerate() {
            ws_other.write_string(0, c as u16, *h).unwrap();
        }

        // Row 1 (Excel row 2): exact Issue #236 cases + homomorphic native types
        ws_other.write_string(1, 0, "123456789012345678").unwrap();
        ws_other.write_string(1, 1, "1.20").unwrap();
        ws_other.write_string(1, 2, "12E3").unwrap();
        ws_other.write_string(1, 3, "00007").unwrap();
        ws_other.write_string(1, 4, "TRUE").unwrap();
        ws_other.write_string(1, 5, "FALSE").unwrap();
        ws_other.write_number(1, 6, 12000.0).unwrap();
        ws_other.write_number(1, 7, 1.2).unwrap();
        ws_other.write_boolean(1, 8, true).unwrap();
        ws_other.write_boolean(1, 9, false).unwrap();

        let date_fmt = Format::new().set_num_format("yyyy-mm-dd");
        let dt_fmt = Format::new().set_num_format("yyyy-mm-dd hh:mm:ss");
        let time_fmt = Format::new().set_num_format("hh:mm:ss");
        let dur_fmt = Format::new().set_num_format("[h]:mm:ss");

        ws_other
            .write_datetime_with_format(
                1,
                10,
                ExcelDateTime::from_ymd(2026, 12, 25).unwrap(),
                &date_fmt,
            )
            .unwrap();
        ws_other
            .write_datetime_with_format(
                1,
                11,
                ExcelDateTime::from_ymd(2026, 12, 25)
                    .unwrap()
                    .and_hms(14, 30, 45)
                    .unwrap(),
                &dt_fmt,
            )
            .unwrap();
        ws_other
            .write_datetime_with_format(
                1,
                12,
                ExcelDateTime::from_hms(12, 30, 45).unwrap(),
                &time_fmt,
            )
            .unwrap();
        ws_other
            .write_number_with_format(1, 13, 1.1357638888888888, &dur_fmt)
            .unwrap();

        // Row 2 (Excel row 3): short numeric text vs native numbers + formula-like literal text
        ws_other.write_string(2, 0, "42").unwrap();
        ws_other.write_string(2, 1, "9.25").unwrap();
        ws_other.write_string(2, 2, "=SUM(A1:A2)").unwrap();
        ws_other.write_number(2, 3, 42.0).unwrap();
        ws_other.write_number(2, 4, 9.25).unwrap();

        wb.save(&xlsx_path).unwrap();
    }

    let mgr = TableManagerInner::new();
    let info = mgr.open_path(xlsx_path.clone()).unwrap();
    assert!(!info.has_formulas);
    assert_eq!(info.sheets.len(), 2);

    // Edit ONLY Main!B2 (8 -> 9) and save in place.
    mgr.mutate(
        &info.session_id,
        TableMutation::SetCell {
            sheet_index: 0,
            row: 1,
            col: 1,
            value: "9".to_string(),
        },
    )
    .unwrap();
    let saved = mgr.save_in_place(&info.session_id, &grants).unwrap();
    assert!(!saved.dirty);

    // Read back with calamine directly and assert EXACT native `Data` variants & values.
    let mut reopened = open_workbook_auto(&xlsx_path).unwrap();
    let main_range = reopened.worksheet_range("Main").unwrap();
    assert_eq!(main_range.get((1, 0)), Some(&Data::String("Test".into())));
    assert_eq!(main_range.get((1, 1)), Some(&Data::Float(9.0)));
    assert_eq!(main_range.get((2, 1)), Some(&Data::Bool(true)));
    assert_eq!(main_range.get((3, 1)), Some(&Data::String("1.20".into())));

    let other_range = reopened.worksheet_range("Other").unwrap();
    assert_eq!(
        other_range.get((1, 0)),
        Some(&Data::String("123456789012345678".into()))
    );
    assert_eq!(other_range.get((1, 1)), Some(&Data::String("1.20".into())));
    assert_eq!(other_range.get((1, 2)), Some(&Data::String("12E3".into())));
    assert_eq!(other_range.get((1, 3)), Some(&Data::String("00007".into())));
    assert_eq!(other_range.get((1, 4)), Some(&Data::String("TRUE".into())));
    assert_eq!(other_range.get((1, 5)), Some(&Data::String("FALSE".into())));
    assert_eq!(other_range.get((1, 6)), Some(&Data::Float(12000.0)));
    assert_eq!(other_range.get((1, 7)), Some(&Data::Float(1.2)));
    assert_eq!(other_range.get((1, 8)), Some(&Data::Bool(true)));
    assert_eq!(other_range.get((1, 9)), Some(&Data::Bool(false)));

    match other_range.get((1, 10)) {
        Some(Data::DateTime(dt)) => {
            assert!(!dt.is_duration());
            assert_eq!(dt.to_ymd_hms_milli(), (2026, 12, 25, 0, 0, 0, 0));
        }
        other => panic!("expected DateTime for Other!K2, got {other:?}"),
    }
    match other_range.get((1, 11)) {
        Some(Data::DateTime(dt)) => {
            assert!(!dt.is_duration());
            assert_eq!(dt.to_ymd_hms_milli(), (2026, 12, 25, 14, 30, 45, 0));
        }
        other => panic!("expected DateTime for Other!L2, got {other:?}"),
    }
    match other_range.get((1, 12)) {
        Some(Data::DateTime(dt)) => {
            assert!(!dt.is_duration());
            assert_eq!(dt.to_ymd_hms_milli(), (1899, 12, 31, 12, 30, 45, 0));
        }
        other => panic!("expected Time(DateTime) for Other!M2, got {other:?}"),
    }
    match other_range.get((1, 13)) {
        Some(Data::DateTime(dt)) => {
            assert!(dt.is_duration());
            assert!((dt.as_f64() - 1.1357638888888888).abs() < 1e-12);
        }
        other => panic!("expected Duration(DateTime) for Other!N2, got {other:?}"),
    }

    assert_eq!(other_range.get((2, 0)), Some(&Data::String("42".into())));
    assert_eq!(other_range.get((2, 1)), Some(&Data::String("9.25".into())));
    assert_eq!(
        other_range.get((2, 2)),
        Some(&Data::String("=SUM(A1:A2)".into()))
    );
    assert_eq!(other_range.get((2, 3)), Some(&Data::Float(42.0)));
    assert_eq!(other_range.get((2, 4)), Some(&Data::Float(9.25)));

    // Formula-like text MUST remain plain text (zero formulas introduced).
    let formula_count = reopened
        .worksheet_formula("Other")
        .unwrap()
        .used_cells()
        .filter(|(_, _, f)| !f.trim().is_empty())
        .count();
    assert_eq!(formula_count, 0);

    // Verify raw OOXML XML cell types directly inside the saved `.xlsx` zip archive.
    let file = fs::File::open(&xlsx_path).unwrap();
    let mut archive = zip::ZipArchive::new(file).unwrap();
    let mut sheet2_xml = String::new();
    archive
        .by_name("xl/worksheets/sheet2.xml")
        .unwrap()
        .read_to_string(&mut sheet2_xml)
        .unwrap();
    assert!(sheet2_xml.contains(r#"<c r="A2" t="s">"#), "{sheet2_xml}");
    assert!(sheet2_xml.contains(r#"<c r="B2" t="s">"#), "{sheet2_xml}");
    assert!(sheet2_xml.contains(r#"<c r="C2" t="s">"#), "{sheet2_xml}");
    assert!(sheet2_xml.contains(r#"<c r="D2" t="s">"#), "{sheet2_xml}");
    assert!(sheet2_xml.contains(r#"<c r="E2" t="s">"#), "{sheet2_xml}");
    assert!(sheet2_xml.contains(r#"<c r="I2" t="b">"#), "{sheet2_xml}");
    assert!(sheet2_xml.contains(r#"<c r="J2" t="b">"#), "{sheet2_xml}");
    assert!(
        sheet2_xml.contains(r#"<c r="G2"><v>12000</v></c>"#),
        "{sheet2_xml}"
    );

    let mut shared_strings_xml = String::new();
    archive
        .by_name("xl/sharedStrings.xml")
        .unwrap()
        .read_to_string(&mut shared_strings_xml)
        .unwrap();
    assert!(shared_strings_xml.contains("<t>123456789012345678</t>"));
    assert!(shared_strings_xml.contains("<t>1.20</t>"));
    assert!(shared_strings_xml.contains("<t>12E3</t>"));
    assert!(shared_strings_xml.contains("<t>00007</t>"));
    assert!(shared_strings_xml.contains("<t>TRUE</t>"));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn xlsx_structural_mutations_noop_edits_long_ids_and_formula_save_as_preserve_types() {
    use calamine::{open_workbook_auto, CellErrorType, Data, Reader};

    let dir = temp_dir("xlsx-mutations-types");
    let grants = Grants::new();
    grants.grant(&dir);

    // 1. Structural mutations + no-op SetCell + edited long IDs/versions/numbers
    let path = dir.join("mutations.xlsx");
    {
        let mut wb = Workbook::new();
        let ws = wb.add_worksheet();
        ws.set_name("Data").unwrap();
        ws.write_string(0, 0, "ColA").unwrap();
        ws.write_string(0, 1, "ColB").unwrap();
        ws.write_string(0, 2, "ColC").unwrap();
        ws.write_string(1, 0, "123456789012345678").unwrap();
        ws.write_string(1, 1, "TRUE").unwrap();
        ws.write_boolean(1, 2, true).unwrap();
        ws.write_string(2, 0, "drop-row").unwrap();
        ws.write_number(2, 1, 77.0).unwrap();
        wb.save(&path).unwrap();
    }

    let mgr = TableManagerInner::new();
    let info = mgr.open_path(path.clone()).unwrap();

    // No-op SetCell on String("TRUE") MUST NOT flip it to Bool(true)!
    mgr.mutate(
        &info.session_id,
        TableMutation::SetCell {
            sheet_index: 0,
            row: 1,
            col: 1,
            value: "TRUE".to_string(),
        },
    )
    .unwrap();

    // Insert row at 1 (pushes typed row to row 2), insert col at 0 (pushes cols right by 1),
    // delete the old drop-row (now at row 3), delete inserted empty col? Keep col 0 for new edits!
    mgr.mutate(
        &info.session_id,
        TableMutation::InsertRow {
            sheet_index: 0,
            at: 1,
        },
    )
    .unwrap();
    mgr.mutate(
        &info.session_id,
        TableMutation::InsertCol {
            sheet_index: 0,
            at: 0,
        },
    )
    .unwrap();
    mgr.mutate(
        &info.session_id,
        TableMutation::DeleteRow {
            sheet_index: 0,
            at: 3,
        },
    )
    .unwrap();

    // Write edited values into the newly inserted row 1:
    // >15-digit IDs, trailing-zero decimal, sci-code, leading zero, clean negative float, empty
    mgr.mutate(
        &info.session_id,
        TableMutation::SetCell {
            sheet_index: 0,
            row: 1,
            col: 0,
            value: "987654321098765432".to_string(),
        },
    )
    .unwrap();
    mgr.mutate(
        &info.session_id,
        TableMutation::SetCell {
            sheet_index: 0,
            row: 1,
            col: 1,
            value: "1000000000000001".to_string(),
        },
    )
    .unwrap();
    mgr.mutate(
        &info.session_id,
        TableMutation::SetCell {
            sheet_index: 0,
            row: 1,
            col: 2,
            value: "2.50".to_string(),
        },
    )
    .unwrap();
    mgr.mutate(
        &info.session_id,
        TableMutation::SetCell {
            sheet_index: 0,
            row: 1,
            col: 3,
            value: "-42.75".to_string(),
        },
    )
    .unwrap();
    // Also edit shifted col 0 on row 2 to "14E3" (must stay String, not 14000)
    mgr.mutate(
        &info.session_id,
        TableMutation::SetCell {
            sheet_index: 0,
            row: 2,
            col: 0,
            value: "14E3".to_string(),
        },
    )
    .unwrap();
    // Delete col 0 on a separate check? First save & verify shifted native cells!
    mgr.save_in_place(&info.session_id, &grants).unwrap();

    let mut wb_re = open_workbook_auto(&path).unwrap();
    let r = wb_re.worksheet_range("Data").unwrap();
    assert_eq!(
        r.get((1, 0)),
        Some(&Data::String("987654321098765432".into()))
    );
    assert_eq!(
        r.get((1, 1)),
        Some(&Data::String("1000000000000001".into()))
    );
    assert_eq!(r.get((1, 2)), Some(&Data::String("2.50".into())));
    assert_eq!(r.get((1, 3)), Some(&Data::Float(-42.75)));
    assert_eq!(r.get((2, 0)), Some(&Data::String("14E3".into())));
    // Shifted original cells at row 2, cols 1..=3 preserved exact native types!
    assert_eq!(
        r.get((2, 1)),
        Some(&Data::String("123456789012345678".into()))
    );
    assert_eq!(r.get((2, 2)), Some(&Data::String("TRUE".into())));
    assert_eq!(r.get((2, 3)), Some(&Data::Bool(true)));

    // DeleteCol(0) shifts them back left to cols 0..=2 with native types intact!
    mgr.mutate(
        &info.session_id,
        TableMutation::DeleteCol {
            sheet_index: 0,
            at: 0,
        },
    )
    .unwrap();
    // Clear a cell (row 1, col 2 which held -42.75) -> becomes Data::Empty
    mgr.mutate(
        &info.session_id,
        TableMutation::SetCell {
            sheet_index: 0,
            row: 1,
            col: 2,
            value: String::new(),
        },
    )
    .unwrap();
    // Also test 15-digit boundary (clean numeric) vs 16-digit (must remain text)
    mgr.mutate(
        &info.session_id,
        TableMutation::SetCell {
            sheet_index: 0,
            row: 1,
            col: 1,
            value: "123456789012345".to_string(),
        },
    )
    .unwrap();

    // Active sort/filter query on SheetBacking::Excel works and does not corrupt types on save!
    let queried = mgr
        .query(
            &info.session_id,
            TableQuerySpec {
                sheet_index: 0,
                sort: Some(TableSortSpec {
                    col: 0,
                    direction: TableSortDirection::Asc,
                }),
                filters: vec![TableFilterSpec {
                    col: 1,
                    op: TableFilterOp::Contains,
                    value: "true".to_string(),
                }],
                preserve_header_row: true,
                row_offset: 0,
                row_limit: 10,
                col_offset: 0,
                col_limit: 10,
            },
        )
        .unwrap();
    assert_eq!(queried.matched_rows, 2); // header + row 2 ("TRUE")
    assert_eq!(queried.window.rows[1][0], "123456789012345678");

    mgr.save_in_place(&info.session_id, &grants).unwrap();

    let mut wb_re2 = open_workbook_auto(&path).unwrap();
    let r2 = wb_re2.worksheet_range("Data").unwrap();
    assert_eq!(
        r2.get((1, 0)),
        Some(&Data::String("1000000000000001".into()))
    );
    assert_eq!(r2.get((1, 1)), Some(&Data::Float(123_456_789_012_345.0)));
    assert_eq!(r2.get((1, 2)), Some(&Data::Empty));
    assert_eq!(
        r2.get((2, 0)),
        Some(&Data::String("123456789012345678".into()))
    );
    assert_eq!(r2.get((2, 1)), Some(&Data::String("TRUE".into())));
    assert_eq!(r2.get((2, 2)), Some(&Data::Bool(true)));

    // 2. CSV (StreamingCsv + InMemoryCsv) -> save_as `.xlsx` avoids lossy coercion
    let csv_src = dir.join("ids.csv");
    fs::write(
        &csv_src,
        "Id,Ver,Sci,Pad,Qty,Flag\n123456789012345678,1.20,12E3,00007,42,TRUE\n",
    )
    .unwrap();
    let csv_info = mgr.open_path(csv_src).unwrap();
    let csv_to_xlsx = dir.join("ids-from-streaming.xlsx");
    mgr.save_as(
        &csv_info.session_id,
        &csv_to_xlsx.to_string_lossy(),
        TableSaveAsOptions {
            format: Some(TableFormat::Xlsx),
            sheet_index: None,
            scope: TableSaveScope::AllSheets,
            allow_strip_formulas: false,
        },
        &grants,
    )
    .unwrap();
    let mut csv_wb = open_workbook_auto(&csv_to_xlsx).unwrap();
    let cr = csv_wb.worksheet_range("ids").unwrap();
    assert_eq!(
        cr.get((1, 0)),
        Some(&Data::String("123456789012345678".into()))
    );
    assert_eq!(cr.get((1, 1)), Some(&Data::String("1.20".into())));
    assert_eq!(cr.get((1, 2)), Some(&Data::String("12E3".into())));
    assert_eq!(cr.get((1, 3)), Some(&Data::String("00007".into())));
    assert_eq!(cr.get((1, 4)), Some(&Data::Float(42.0)));
    assert_eq!(cr.get((1, 5)), Some(&Data::Bool(true)));

    // 3. Formula workbook: save_in_place still blocked; save_as preserves native types
    let formula_path = dir.join("formula-types.xlsx");
    {
        let mut wb = Workbook::new();
        let ws1 = wb.add_worksheet();
        ws1.set_name("Calc").unwrap();
        ws1.write_number(0, 0, 10.0).unwrap();
        ws1.write_number(0, 1, 20.0).unwrap();
        ws1.write_formula(0, 2, Formula::new("=SUM(A1:B1)").set_result("30"))
            .unwrap();

        let ws2 = wb.add_worksheet();
        ws2.set_name("Meta").unwrap();
        ws2.write_string(0, 0, "123456789012345678").unwrap();
        ws2.write_string(0, 1, "1.20").unwrap();
        ws2.write_string(0, 2, "TRUE").unwrap();
        ws2.write_boolean(0, 3, false).unwrap();
        ws2.write_number(0, 4, 2026.0).unwrap();
        wb.save(&formula_path).unwrap();
    }
    let orig_bytes = fs::read(&formula_path).unwrap();

    let finfo = mgr.open_path(formula_path.clone()).unwrap();
    assert!(finfo.has_formulas);
    let err = mgr.save_in_place(&finfo.session_id, &grants).unwrap_err();
    assert!(err.starts_with("FORMULA_OVERWRITE_BLOCKED:"), "got: {err}");
    assert_eq!(fs::read(&formula_path).unwrap(), orig_bytes);

    let copy_path = dir.join("formula-types-copy.xlsx");
    mgr.save_as(
        &finfo.session_id,
        &copy_path.to_string_lossy(),
        TableSaveAsOptions {
            format: Some(TableFormat::Xlsx),
            sheet_index: None,
            scope: TableSaveScope::AllSheets,
            allow_strip_formulas: false,
        },
        &grants,
    )
    .unwrap();
    assert_eq!(fs::read(&formula_path).unwrap(), orig_bytes);

    let mut copy_wb = open_workbook_auto(&copy_path).unwrap();
    let calc = copy_wb.worksheet_range("Calc").unwrap();
    assert_eq!(calc.get((0, 2)), Some(&Data::Float(30.0)));
    let meta = copy_wb.worksheet_range("Meta").unwrap();
    assert_eq!(
        meta.get((0, 0)),
        Some(&Data::String("123456789012345678".into()))
    );
    assert_eq!(meta.get((0, 1)), Some(&Data::String("1.20".into())));
    assert_eq!(meta.get((0, 2)), Some(&Data::String("TRUE".into())));
    assert_eq!(meta.get((0, 3)), Some(&Data::Bool(false)));
    assert_eq!(meta.get((0, 4)), Some(&Data::Float(2026.0)));

    // 4. Direct serializer coverage for Int (exact & >2^53), DateTimeIso, DurationIso, Error
    let direct_rows = vec![vec![
        ExcelCell::Int(42),
        ExcelCell::Int(i64::MAX),
        ExcelCell::DateTimeIso("2026-12-25T10:00:00Z".into()),
        ExcelCell::DurationIso("PT1H30M".into()),
        ExcelCell::Error(CellErrorType::Div0),
    ]];
    let direct_bytes =
        serialize_xlsx_bytes(&[("Direct".to_string(), direct_rows.as_slice())]).unwrap();
    let direct_path = dir.join("direct-variants.xlsx");
    fs::write(&direct_path, &direct_bytes).unwrap();

    let mut direct_wb = open_workbook_auto(&direct_path).unwrap();
    let dr = direct_wb.worksheet_range("Direct").unwrap();
    assert_eq!(dr.get((0, 0)), Some(&Data::Float(42.0)));
    assert_eq!(dr.get((0, 1)), Some(&Data::String(i64::MAX.to_string())));
    assert_eq!(
        dr.get((0, 2)),
        Some(&Data::String("2026-12-25T10:00:00Z".into()))
    );
    assert_eq!(dr.get((0, 3)), Some(&Data::String("PT1H30M".into())));
    assert_eq!(dr.get((0, 4)), Some(&Data::String("#DIV/0!".into())));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn xlsx_save_preserves_origin_offsets_across_all_offset_variants() {
    use calamine::{open_workbook_auto, Data, Reader};
    use std::io::Read;

    let dir = temp_dir("xlsx-origin-offsets");
    let grants = Grants::new();
    grants.grant(&dir);

    let xlsx_path = dir.join("offset-workbook.xlsx");
    {
        let mut wb = Workbook::new();

        // Sheet 0: Main (normal A1:B2)
        let ws_main = wb.add_worksheet();
        ws_main.set_name("Main").unwrap();
        ws_main.write_string(0, 0, "Item").unwrap();
        ws_main.write_string(0, 1, "Quantity").unwrap();
        ws_main.write_string(1, 0, "Test").unwrap();
        ws_main.write_number(1, 1, 8.0).unwrap();

        // Sheet 1: Other (leading empty rows AND cols -> C4:D5, Issue #237 repro)
        let ws_other = wb.add_worksheet();
        ws_other.set_name("Other").unwrap();
        ws_other.write_string(3, 2, "Station").unwrap();
        ws_other.write_string(3, 3, "Units").unwrap();
        ws_other.write_string(4, 2, "Bench A").unwrap();
        ws_other.write_number(4, 3, 31.0).unwrap();

        // Sheet 2: RowsOnly (leading empty rows ONLY -> A4:B5)
        let ws_rows = wb.add_worksheet();
        ws_rows.set_name("RowsOnly").unwrap();
        ws_rows.write_string(3, 0, "Key").unwrap();
        ws_rows.write_string(3, 1, "Val").unwrap();
        ws_rows.write_string(4, 0, "ID").unwrap();
        ws_rows.write_string(4, 1, "123456789012345678").unwrap();

        // Sheet 3: ColsOnly (leading empty cols ONLY -> D1:E2)
        let ws_cols = wb.add_worksheet();
        ws_cols.set_name("ColsOnly").unwrap();
        ws_cols.write_string(0, 3, "Flag").unwrap();
        ws_cols.write_string(0, 4, "Version").unwrap();
        ws_cols.write_boolean(1, 3, true).unwrap();
        ws_cols.write_string(1, 4, "1.20").unwrap();

        // Sheet 4: Blank (completely empty sheet)
        let ws_blank = wb.add_worksheet();
        ws_blank.set_name("Blank").unwrap();

        wb.save(&xlsx_path).unwrap();
    }

    let mgr = TableManagerInner::new();
    let info = mgr.open_path(xlsx_path.clone()).unwrap();
    assert!(!info.has_formulas);
    assert_eq!(info.sheets.len(), 5);
    assert_eq!((info.sheets[0].row_count, info.sheets[0].col_count), (2, 2));
    assert_eq!((info.sheets[1].row_count, info.sheets[1].col_count), (5, 4));
    assert_eq!((info.sheets[2].row_count, info.sheets[2].col_count), (5, 2));
    assert_eq!((info.sheets[3].row_count, info.sheets[3].col_count), (2, 5));
    assert_eq!((info.sheets[4].row_count, info.sheets[4].col_count), (0, 0));

    // Verify 0-based display coordinates match Excel coordinates (C4 == (3, 2))
    let w_other = mgr.read_window(&info.session_id, 1, 0, 10, 0, 10).unwrap();
    assert_eq!(w_other.rows[0], vec!["", "", "", ""]);
    assert_eq!(w_other.rows[1], vec!["", "", "", ""]);
    assert_eq!(w_other.rows[2], vec!["", "", "", ""]);
    assert_eq!(w_other.rows[3], vec!["", "", "Station", "Units"]);
    assert_eq!(w_other.rows[4], vec!["", "", "Bench A", "31"]);

    let w_rows = mgr.read_window(&info.session_id, 2, 0, 10, 0, 10).unwrap();
    assert_eq!(w_rows.rows[0], vec!["", ""]);
    assert_eq!(w_rows.rows[3], vec!["Key", "Val"]);
    assert_eq!(w_rows.rows[4], vec!["ID", "123456789012345678"]);

    let w_cols = mgr.read_window(&info.session_id, 3, 0, 10, 0, 10).unwrap();
    assert_eq!(w_cols.rows[0], vec!["", "", "", "Flag", "Version"]);
    assert_eq!(w_cols.rows[1], vec!["", "", "", "TRUE", "1.20"]);

    let w_blank = mgr.read_window(&info.session_id, 4, 0, 10, 0, 10).unwrap();
    assert!(w_blank.rows.is_empty());

    // Edit ONLY Main!B2 (8 -> 9) and save in place.
    mgr.mutate(
        &info.session_id,
        TableMutation::SetCell {
            sheet_index: 0,
            row: 1,
            col: 1,
            value: "9".to_string(),
        },
    )
    .unwrap();
    let saved = mgr.save_in_place(&info.session_id, &grants).unwrap();
    assert!(!saved.dirty);

    // Re-read with calamine and assert absolute `start()`, `end()`, `get_value()`, and types.
    let mut wb_re = open_workbook_auto(&xlsx_path).unwrap();

    let r_main = wb_re.worksheet_range("Main").unwrap();
    assert_eq!(r_main.start(), Some((0, 0)));
    assert_eq!(r_main.end(), Some((1, 1)));
    assert_eq!(r_main.get_value((1, 1)), Some(&Data::Float(9.0)));

    let r_other = wb_re.worksheet_range("Other").unwrap();
    assert_eq!(r_other.start(), Some((3, 2)));
    assert_eq!(r_other.end(), Some((4, 3)));
    assert_eq!(r_other.get_value((0, 0)), None);
    assert_eq!(r_other.get_value((2, 1)), None);
    assert_eq!(
        r_other.get_value((3, 2)),
        Some(&Data::String("Station".into()))
    );
    assert_eq!(
        r_other.get_value((3, 3)),
        Some(&Data::String("Units".into()))
    );
    assert_eq!(
        r_other.get_value((4, 2)),
        Some(&Data::String("Bench A".into()))
    );
    assert_eq!(r_other.get_value((4, 3)), Some(&Data::Float(31.0)));

    let r_rows = wb_re.worksheet_range("RowsOnly").unwrap();
    assert_eq!(r_rows.start(), Some((3, 0)));
    assert_eq!(r_rows.end(), Some((4, 1)));
    assert_eq!(r_rows.get_value((0, 0)), None);
    assert_eq!(r_rows.get_value((3, 0)), Some(&Data::String("Key".into())));
    assert_eq!(
        r_rows.get_value((4, 1)),
        Some(&Data::String("123456789012345678".into()))
    );

    let r_cols = wb_re.worksheet_range("ColsOnly").unwrap();
    assert_eq!(r_cols.start(), Some((0, 3)));
    assert_eq!(r_cols.end(), Some((1, 4)));
    assert_eq!(r_cols.get_value((0, 0)), None);
    assert_eq!(r_cols.get_value((0, 3)), Some(&Data::String("Flag".into())));
    assert_eq!(r_cols.get_value((1, 3)), Some(&Data::Bool(true)));
    assert_eq!(r_cols.get_value((1, 4)), Some(&Data::String("1.20".into())));

    let r_blank = wb_re.worksheet_range("Blank").unwrap();
    assert!(r_blank.is_empty());
    assert_eq!(r_blank.start(), None);

    // Verify raw OOXML XML coordinates directly inside the saved `.xlsx` zip archive.
    let file = fs::File::open(&xlsx_path).unwrap();
    let mut archive = zip::ZipArchive::new(file).unwrap();

    let mut sheet2_xml = String::new();
    archive
        .by_name("xl/worksheets/sheet2.xml")
        .unwrap()
        .read_to_string(&mut sheet2_xml)
        .unwrap();
    assert!(
        sheet2_xml.contains(r#"<dimension ref="C4:D5"/>"#),
        "{sheet2_xml}"
    );
    assert!(sheet2_xml.contains(r#"<c r="C4" t="s">"#), "{sheet2_xml}");
    assert!(sheet2_xml.contains(r#"<c r="D4" t="s">"#), "{sheet2_xml}");
    assert!(sheet2_xml.contains(r#"<c r="C5" t="s">"#), "{sheet2_xml}");
    assert!(
        sheet2_xml.contains(r#"<c r="D5"><v>31</v></c>"#),
        "{sheet2_xml}"
    );
    assert!(!sheet2_xml.contains(r#"r="A1""#), "{sheet2_xml}");
    assert!(!sheet2_xml.contains(r#"r="B2""#), "{sheet2_xml}");

    let mut sheet3_xml = String::new();
    archive
        .by_name("xl/worksheets/sheet3.xml")
        .unwrap()
        .read_to_string(&mut sheet3_xml)
        .unwrap();
    assert!(
        sheet3_xml.contains(r#"<dimension ref="A4:B5"/>"#),
        "{sheet3_xml}"
    );
    assert!(sheet3_xml.contains(r#"<c r="B5" t="s">"#), "{sheet3_xml}");

    let mut sheet4_xml = String::new();
    archive
        .by_name("xl/worksheets/sheet4.xml")
        .unwrap()
        .read_to_string(&mut sheet4_xml)
        .unwrap();
    assert!(
        sheet4_xml.contains(r#"<dimension ref="D1:E2"/>"#),
        "{sheet4_xml}"
    );
    assert!(sheet4_xml.contains(r#"<c r="D2" t="b">"#), "{sheet4_xml}");
    assert!(sheet4_xml.contains(r#"<c r="E2" t="s">"#), "{sheet4_xml}");

    // Editing the first non-empty cell directly at its absolute coordinate (Other!C4 == (3, 2))
    // saves back to C4 while keeping A1:B3 empty and D4:D5 intact!
    mgr.mutate(
        &info.session_id,
        TableMutation::SetCell {
            sheet_index: 1,
            row: 3,
            col: 2,
            value: "Station B".to_string(),
        },
    )
    .unwrap();
    mgr.save_in_place(&info.session_id, &grants).unwrap();

    let mut wb_re2 = open_workbook_auto(&xlsx_path).unwrap();
    let r_other2 = wb_re2.worksheet_range("Other").unwrap();
    assert_eq!(r_other2.start(), Some((3, 2)));
    assert_eq!(r_other2.end(), Some((4, 3)));
    assert_eq!(
        r_other2.get_value((3, 2)),
        Some(&Data::String("Station B".into()))
    );
    assert_eq!(r_other2.get_value((4, 3)), Some(&Data::Float(31.0)));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn xlsx_offset_oom_guard_and_offset_formula_protection() {
    use calamine::{open_workbook_auto, Data, Reader};

    let dir = temp_dir("xlsx-offset-guards");
    let grants = Grants::new();
    grants.grant(&dir);

    // 1. Padded cell count (start_row + height) * (start_col + width) > MAX_XLSX_TOTAL_CELLS
    // MUST trigger XLSX_LIMIT_EXCEEDED before allocation.
    let far_path = dir.join("far-offset.xlsx");
    {
        let mut wb = Workbook::new();
        let ws = wb.add_worksheet();
        ws.set_name("Far").unwrap();
        // (5000 + 1) * (1500 + 1) = 7,506,501 > 5,000,000
        ws.write_string(5_000, 1_500, "far").unwrap();
        wb.save(&far_path).unwrap();
    }
    let mgr = TableManagerInner::new();
    let err = mgr.open_path(far_path).unwrap_err();
    assert!(
        err.starts_with("XLSX_LIMIT_EXCEEDED:"),
        "expected XLSX_LIMIT_EXCEEDED for padded offset > 5M cells, got: {err}"
    );

    // 2. Offset formula sheet: has_formulas detected, save_in_place blocked,
    // and save_as preserves both offset coordinates (C4:C6) and native types.
    let formula_path = dir.join("offset-formula.xlsx");
    {
        let mut wb = Workbook::new();
        let ws = wb.add_worksheet();
        ws.set_name("Calc").unwrap();
        ws.write_number(3, 2, 10.0).unwrap(); // C4
        ws.write_number(4, 2, 20.0).unwrap(); // C5
        ws.write_formula(5, 2, Formula::new("=SUM(C4:C5)").set_result("30"))
            .unwrap(); // C6
        wb.save(&formula_path).unwrap();
    }
    let orig_bytes = fs::read(&formula_path).unwrap();

    let finfo = mgr.open_path(formula_path.clone()).unwrap();
    assert!(finfo.has_formulas);
    assert_eq!(finfo.formula_count, 1);
    assert_eq!(
        (finfo.sheets[0].row_count, finfo.sheets[0].col_count),
        (6, 3)
    );

    let block_err = mgr.save_in_place(&finfo.session_id, &grants).unwrap_err();
    assert!(
        block_err.starts_with("FORMULA_OVERWRITE_BLOCKED:"),
        "got: {block_err}"
    );
    assert_eq!(fs::read(&formula_path).unwrap(), orig_bytes);

    let copy_path = dir.join("offset-formula-values.xlsx");
    mgr.save_as(
        &finfo.session_id,
        &copy_path.to_string_lossy(),
        TableSaveAsOptions {
            format: Some(TableFormat::Xlsx),
            sheet_index: None,
            scope: TableSaveScope::AllSheets,
            allow_strip_formulas: false,
        },
        &grants,
    )
    .unwrap();
    assert_eq!(fs::read(&formula_path).unwrap(), orig_bytes);

    let mut copy_wb = open_workbook_auto(&copy_path).unwrap();
    let rc = copy_wb.worksheet_range("Calc").unwrap();
    assert_eq!(rc.start(), Some((3, 2)));
    assert_eq!(rc.end(), Some((5, 2)));
    assert_eq!(rc.get_value((0, 0)), None);
    assert_eq!(rc.get_value((3, 2)), Some(&Data::Float(10.0)));
    assert_eq!(rc.get_value((4, 2)), Some(&Data::Float(20.0)));
    assert_eq!(rc.get_value((5, 2)), Some(&Data::Float(30.0)));

    let _ = fs::remove_dir_all(&dir);
}
