use typora_core::{
    typora_core_document_inline_construct_count, typora_core_document_new,
    typora_core_document_segmented_shadow_range_count,
    typora_core_document_segmented_shadow_range_write, CoreSegmentedRange,
    CORE_SEGMENTED_RANGE_CONTAINER_MARKER_HOLE, CORE_SEGMENTED_RANGE_CONTENT,
    CORE_SEGMENTED_RANGE_LINE_ENDING, CORE_SEGMENTED_RANGE_OWNERSHIP,
};

fn html_code(source: &str) -> String {
    format!(
        "<code>{}</code>",
        source
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('|', "&#124;")
            .replace('\r', "\\r")
            .replace('\n', "\\n")
    )
}

fn ranges(records: &[CoreSegmentedRange], kind: i32) -> String {
    records
        .iter()
        .filter(|record| record.kind == kind)
        .map(|record| {
            format!(
                "{}:{}..{}",
                record.construct_index, record.canonical_start, record.canonical_end
            )
        })
        .collect::<Vec<_>>()
        .join(",")
}

fn emit(source: &str, label: &str) {
    unsafe {
        let document = typora_core_document_new(source.as_ptr(), source.len());
        let production_count = typora_core_document_inline_construct_count(document, -1);
        let count = typora_core_document_segmented_shadow_range_count(document, -1);
        let mut records = vec![
            CoreSegmentedRange {
                construct_index: usize::MAX,
                kind: 0,
                canonical_start: 0,
                canonical_end: 0,
            };
            count
        ];
        let undersized = typora_core_document_segmented_shadow_range_write(
            document,
            -1,
            records.as_mut_ptr(),
            count - 1,
        );
        let written = typora_core_document_segmented_shadow_range_write(
            document,
            -1,
            records.as_mut_ptr(),
            count,
        );
        let classified = format!(
            "holes={} lineEndings={} content={}",
            ranges(&records, CORE_SEGMENTED_RANGE_CONTAINER_MARKER_HOLE),
            ranges(&records, CORE_SEGMENTED_RANGE_LINE_ENDING),
            ranges(&records, CORE_SEGMENTED_RANGE_CONTENT)
        );
        println!(
            "| {} | {} | {} | {} | {} | {} | {} | {} |",
            html_code(source),
            label,
            production_count,
            count,
            undersized,
            written,
            ranges(&records, CORE_SEGMENTED_RANGE_OWNERSHIP),
            classified
        );
        typora_core::typora_core_document_free(document);
    }
}

fn main() {
    println!("# ABI v3 segmented ownership serialization matrix");
    println!();
    println!("Record format: `construct_index:start..end`. Kind 1 ownership, kind 2 content, kind 3 container-marker hole, kind 4 line ending. Production `CoreInlineConstruct` count remains zero because production projection is unchanged; these are explicit-shadow harness records.");
    println!();
    println!("| source | case | production sidecar count | shadow range count | undersized write | exact write | ownership ranges | classified ranges |");
    println!("| --- | --- | ---: | ---: | ---: | ---: | --- | --- |");
    for (source, label) in [
        ("> **a\n> b**", "quote"),
        ("> > **a\n> > b**", "nested quote"),
        ("- **a\n  b**", "list"),
        ("> **a\nb**", "lazy quote"),
        ("> **a\r\n> b**", "CRLF quote"),
    ] {
        emit(source, label);
    }
}
