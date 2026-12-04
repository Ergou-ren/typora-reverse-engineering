use typora_core::{apply_edit, parse_document, Edit};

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

fn ranges(ranges: &[(usize, usize)]) -> String {
    ranges
        .iter()
        .map(|(start, end)| format!("{start}..{end}"))
        .collect::<Vec<_>>()
        .join(",")
}

fn delete_restore(source: &str, ranges: &[(usize, usize)]) -> (String, bool) {
    let mut document = parse_document(source);
    let mut inverses = Vec::new();
    for (start, end) in ranges.iter().rev() {
        let transaction = apply_edit(&mut document, &Edit::delete(*start, *end)).unwrap();
        inverses.push(transaction.inverse);
    }
    let residual = document.source().to_string();
    for inverse in inverses.iter().rev() {
        apply_edit(&mut document, inverse).unwrap();
    }
    (residual, document.source() == source)
}

fn emit_full(source: &str, label: &str) {
    let document = parse_document(source);
    let projection = typora_core::project_document_explicit_shadow(&document, None);
    let construct = &projection.inline_constructs[0];
    let model = typora_core::document_shadow_segmented_selection_ownership_model(
        &projection,
        construct.content_visual_start,
        construct.content_visual_end,
    )
    .unwrap();
    let segmented = &model.constructs[0];
    let (residual, restored) = delete_restore(source, &model.canonical_ranges);
    println!(
        "| {} | {} full logical content | {} | {} | {} | {} | {} |",
        html_code(source),
        label,
        ranges(&model.canonical_ranges),
        ranges(&segmented.container_marker_holes),
        ranges(&segmented.line_ending_ranges),
        html_code(&residual),
        restored
    );
}

fn main() {
    println!("# Segmented inline ownership matrix");
    println!();
    println!("Product decision for this shadow model: exact full visible logical-content selection owns hidden delimiters and interior softbreak bytes, but container markers are structural holes and are preserved. Non-exact literal/crossing selections keep the existing fail-closed ownership rules until a mode-aware editing ABI exists.");
    println!();
    println!("| source | selection | canonical ownership ranges | marker holes | line-ending ranges | delete residual | inverse restored |");
    println!("| --- | --- | --- | --- | --- | --- | --- |");
    for (source, label) in [
        ("> **a\n> b**", "quote"),
        ("> > **a\n> > b**", "nested quote"),
        ("- **a\n  b**", "list"),
        ("> **a\nb**", "lazy quote"),
        ("> **a\r\n> b**", "CRLF quote"),
    ] {
        emit_full(source, label);
    }

    let source = "> **a\n> b**";
    let document = parse_document(source);
    let projection = typora_core::project_document_explicit_shadow(&document, None);
    let construct = &projection.inline_constructs[0];
    let partial = typora_core::document_shadow_segmented_selection_ownership_model(
        &projection,
        construct.content_visual_start,
        construct.content_visual_start + 1,
    );
    println!(
        "| {} | quote partial inside first line | `{:?}` | n/a | n/a | not applied | n/a |",
        html_code(source),
        partial.map(|model| model.canonical_ranges)
    );
    let crossing = typora_core::document_shadow_segmented_selection_ownership_model(
        &projection,
        1,
        construct.content_visual_start + 1,
    );
    println!(
        "| {} | quote crossing visible marker/content boundary | `{:?}` | n/a | n/a | not applied | n/a |",
        html_code(source),
        crossing.map(|model| model.canonical_ranges)
    );
}
