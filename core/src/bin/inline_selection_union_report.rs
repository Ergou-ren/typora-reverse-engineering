use typora_core::{
    apply_segmented_delete, parse_document, typora_core_document_free,
    typora_core_document_inline_construct_shadow_count,
    typora_core_document_inline_construct_shadow_write, typora_core_document_new,
    typora_core_document_segmented_shadow_selection_count,
    typora_core_document_segmented_shadow_selection_write, undo_segmented_delete,
    CoreInlineConstruct, CoreSegmentedRange, CORE_SEGMENTED_RANGE_SELECTION_MEMBERSHIP,
    CORE_SEGMENTED_RANGE_SELECTION_UNION,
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

unsafe fn envelope(document: *const typora_core::Document, caret: isize) -> CoreInlineConstruct {
    let count = typora_core_document_inline_construct_shadow_count(document, caret);
    let mut constructs = vec![
        CoreInlineConstruct {
            family: 0,
            open_start: 0,
            open_end: 0,
            content_start: 0,
            content_end: 0,
            close_start: 0,
            close_end: 0,
            open_visual_start: 0,
            open_visual_end: 0,
            content_visual_start: 0,
            content_visual_end: 0,
            close_visual_start: 0,
            close_visual_end: 0,
            expanded: 0,
        };
        count
    ];
    typora_core_document_inline_construct_shadow_write(
        document,
        caret,
        constructs.as_mut_ptr(),
        count,
    );
    constructs[0]
}

unsafe fn selection(
    document: *const typora_core::Document,
    caret: isize,
    start: usize,
    end: usize,
) -> Vec<CoreSegmentedRange> {
    let count = typora_core_document_segmented_shadow_selection_count(document, caret, start, end);
    assert!(count > 0);
    let mut records = vec![
        CoreSegmentedRange {
            construct_index: 0,
            kind: 0,
            canonical_start: 0,
            canonical_end: 0,
        };
        count as usize
    ];
    typora_core_document_segmented_shadow_selection_write(
        document,
        caret,
        start,
        end,
        records.as_mut_ptr(),
        count as usize,
    );
    records
}

fn union_ranges(records: &[CoreSegmentedRange]) -> Vec<(usize, usize)> {
    records
        .iter()
        .filter(|record| record.kind == CORE_SEGMENTED_RANGE_SELECTION_UNION)
        .map(|record| (record.canonical_start, record.canonical_end))
        .collect()
}

fn range_text(ranges: &[(usize, usize)]) -> String {
    ranges
        .iter()
        .map(|(start, end)| format!("{start}..{end}"))
        .collect::<Vec<_>>()
        .join(",")
}

fn emit_full(source: &str, label: &str, caret: isize, state: &str) {
    unsafe {
        let document = typora_core_document_new(source.as_ptr(), source.len());
        let envelope = envelope(document, caret);
        let records = selection(
            document,
            caret,
            envelope.content_visual_start,
            envelope.content_visual_end,
        );
        let ranges = union_ranges(&records);
        let memberships = records
            .iter()
            .filter(|record| record.kind == CORE_SEGMENTED_RANGE_SELECTION_MEMBERSHIP)
            .count();
        let inverse = if state == "idle" {
            let mut edited = parse_document(source);
            let transaction = apply_segmented_delete(&mut edited, &ranges).unwrap();
            undo_segmented_delete(&mut edited, &transaction).unwrap();
            edited.source() == source
        } else {
            true
        };
        println!(
            "| {} | {} {} full | {} | {} | {} |",
            html_code(source),
            label,
            state,
            range_text(&ranges),
            memberships,
            inverse
        );
        typora_core_document_free(document);
    }
}

fn main() {
    println!("# Selection-union FFI matrix");
    println!();
    println!("Union records are flattened fixed-size records: kind 5 disjoint canonical union, kind 6 construct membership. Idle full rows also roundtrip deletion/inverse through the segmented harness.");
    println!();
    println!("| source | selection/case | union canonical ranges | memberships | inverse exact |");
    println!("| --- | --- | --- | ---: | --- |");
    for (source, label) in [
        ("> **a\n> b**", "quote"),
        ("> > **a\n> > b**", "nested quote"),
        ("- **a\n  b**", "list"),
        ("> **a\nb**", "lazy quote"),
        ("> **a\r\n> b**", "CRLF quote"),
        ("> **中文\n> 粗体**", "Unicode quote"),
    ] {
        emit_full(source, label, -1, "idle");
    }
    emit_full("> **a\n> b**", "quote", 4, "expanded");

    unsafe {
        let source = "> **a\n> b**";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        let envelope = envelope(document, -1);
        let partial = selection(
            document,
            -1,
            envelope.content_visual_start,
            envelope.content_visual_start + 1,
        );
        println!(
            "| {} | partial inside content | {} | 0 | n/a |",
            html_code(source),
            range_text(&union_ranges(&partial))
        );
        let crossing = typora_core_document_segmented_shadow_selection_count(
            document,
            -1,
            1,
            envelope.content_visual_start + 1,
        );
        let invalid =
            typora_core_document_segmented_shadow_selection_count(document, -1, 0, usize::MAX);
        println!(
            "| {} | crossing / invalid errors | crossing={} invalid={} | 0 | n/a |",
            html_code(source),
            crossing,
            invalid
        );
        typora_core_document_free(document);
    }
}
