use typora_core::{
    apply_segmented_delete, parse_document, typora_core_document_free,
    typora_core_document_inline_construct_shadow_count, typora_core_document_new,
    typora_core_document_segmented_shadow_range_count,
    typora_core_document_segmented_shadow_range_write,
    typora_core_document_shadow_projection_span_count, undo_segmented_delete, CoreSegmentedRange,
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

fn emit(source: &str, label: &str) {
    unsafe {
        let document = typora_core_document_new(source.as_ptr(), source.len());
        let spans = typora_core_document_shadow_projection_span_count(document, -1);
        let constructs = typora_core_document_inline_construct_shadow_count(document, -1);
        let range_count = typora_core_document_segmented_shadow_range_count(document, -1);
        let mut records = vec![
            CoreSegmentedRange {
                construct_index: usize::MAX,
                kind: 0,
                canonical_start: 0,
                canonical_end: 0,
            };
            range_count
        ];
        let written = typora_core_document_segmented_shadow_range_write(
            document,
            -1,
            records.as_mut_ptr(),
            range_count,
        );
        let consistent = written == range_count as i32
            && records
                .iter()
                .all(|record| record.construct_index < constructs);
        typora_core_document_free(document);

        let parsed = parse_document(source);
        let projection = typora_core::project_document_explicit_shadow(&parsed, None);
        let construct = &projection.inline_constructs[0];
        let selection = typora_core::document_shadow_segmented_selection_ownership_model(
            &projection,
            construct.content_visual_start,
            construct.content_visual_end,
        )
        .unwrap();
        let mut edited = parse_document(source);
        let transaction = apply_segmented_delete(&mut edited, &selection.canonical_ranges).unwrap();
        undo_segmented_delete(&mut edited, &transaction).unwrap();
        let inverse = edited.source() == source;
        println!(
            "| {} | {} | {} | {} | {} | {} | {} | {} |",
            html_code(source),
            label,
            spans,
            constructs,
            range_count,
            consistent,
            selection.canonical_ranges.len(),
            inverse
        );
    }
}

fn main() {
    println!("# Unified shadow FFI snapshot matrix");
    println!();
    println!("Each row decodes explicit-shadow priority-span count, nonzero construct-envelope count, and ABI v3 segmented ranges for the same caret state. Selection union uses full visible logical content; deletion is applied in descending canonical order and inverse transactions in reverse edit order.");
    println!();
    println!("| source | case | shadow spans | envelopes | segmented records | index consistent | union range count | inverse exact |");
    println!("| --- | --- | ---: | ---: | ---: | --- | ---: | --- |");
    for (source, label) in [
        ("> **a\n> b**", "quote"),
        ("> > **a\n> > b**", "nested quote"),
        ("- **a\n  b**", "list"),
        ("> **a\nb**", "lazy quote"),
        ("> **a\r\n> b**", "CRLF quote"),
        ("> **中文\n> 粗体**", "Unicode quote"),
    ] {
        emit(source, label);
    }
}
