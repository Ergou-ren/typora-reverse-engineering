use typora_core::{
    apply_edit, container_structural_delete_ranges, parse_document, project_document,
    project_document_explicit_shadow, ContainerStructuralDeleteRoute, Document, Edit,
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

fn ranges_text(ranges: &[(usize, usize)]) -> String {
    if ranges.is_empty() {
        return "none".to_string();
    }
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

fn parse_state(source: &str) -> String {
    let document = parse_document(source);
    let blocks = document
        .blocks()
        .iter()
        .map(|block| {
            format!(
                "{:?}/d{}L{}-{}",
                block.kind, block.depth, block.line_start, block.line_end
            )
        })
        .collect::<Vec<_>>()
        .join(",");
    let containers = document
        .containers()
        .iter()
        .map(|container| format!("{:?}/d{}", container.kind, container.depth))
        .collect::<Vec<_>>()
        .join(",");
    format!("blocks[{blocks}] containers[{containers}]")
}

fn visible_text(source: &str) -> String {
    project_document(&parse_document(source)).visual_text
}

fn route_variant(route: &str) -> ContainerStructuralDeleteRoute {
    match route {
        "documented deviation" => ContainerStructuralDeleteRoute::DocumentedDeviation,
        "preserve newline" => ContainerStructuralDeleteRoute::PreserveNewline,
        "delete/rewrite continuation marker" => {
            ContainerStructuralDeleteRoute::RewriteContinuationMarker
        }
        "block-aware structural edit" => ContainerStructuralDeleteRoute::BlockAwareStructuralEdit,
        _ => unreachable!(),
    }
}

fn route_ranges(
    route: &str,
    document: &Document,
    base: &[(usize, usize)],
    holes: &[(usize, usize)],
    line_endings: &[(usize, usize)],
) -> Vec<(usize, usize)> {
    container_structural_delete_ranges(document, base, holes, line_endings, route_variant(route))
        .unwrap()
}

fn selection_note(route: &str) -> &'static str {
    match route {
        "documented deviation" => "fallback ambiguous; marker depth may change",
        "preserve newline" => "stable caret after first-line prefix; empty continuation remains",
        "delete/rewrite continuation marker" => "stable caret after surviving first-line prefix",
        "block-aware structural edit" => "stable caret at empty structural leaf boundary",
        _ => unreachable!(),
    }
}

fn marker_note(route: &str) -> &'static str {
    match route {
        "documented deviation" => "markers preserved but newline removed; quote depth can change",
        "preserve newline" => "all markers remain tied to separate source lines",
        "delete/rewrite continuation marker" => {
            "continuation marker bytes are owned/rewritten by edit"
        }
        "block-aware structural edit" => "container leaf is rewritten as one empty structural item",
        _ => unreachable!(),
    }
}

fn main() {
    println!("# Container structural deletion route matrix");
    println!();
    println!("This shadow-only prototype compares structural correctness rather than treating byte-exact inverse as sufficient. `documented deviation` is the phase68 byte-ownership behavior retained only as a comparison baseline, not as a settled product rule.");
    println!();
    println!("| case | route | deletion ranges | canonical residual | visible residual | subsequent parse state | marker semantics | selection restoration | byte inverse |");
    println!("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");

    for (source, label) in [
        ("> **a\n> b**", "quote"),
        ("> > **a\n> > b**", "nested quote"),
        ("- **a\n  b**", "list continuation"),
        ("> **a\nb**", "lazy quote"),
        ("> **a\r\n> b**", "CRLF quote"),
        ("> **中文\n> 粗体**", "Unicode quote"),
    ] {
        let document = parse_document(source);
        let projection = project_document_explicit_shadow(&document, None);
        let construct = projection.inline_constructs.first().unwrap();
        let model = typora_core::document_shadow_segmented_selection_ownership_model(
            &projection,
            construct.content_visual_start,
            construct.content_visual_end,
        )
        .unwrap();
        let segmented = model.constructs.first().unwrap();
        for route in [
            "documented deviation",
            "preserve newline",
            "delete/rewrite continuation marker",
            "block-aware structural edit",
        ] {
            let route_ranges = route_ranges(
                route,
                &document,
                &model.canonical_ranges,
                &segmented.container_marker_holes,
                &segmented.line_ending_ranges,
            );
            let (residual, restored) = delete_restore(source, &route_ranges);
            println!(
                "| {} | {} | {} | {} | {} | {} | {} | {} | {} |",
                label,
                route,
                ranges_text(&route_ranges),
                html_code(&residual),
                html_code(&visible_text(&residual)),
                parse_state(&residual),
                marker_note(route),
                selection_note(route),
                restored
            );
        }
    }

    println!();
    println!("## Prototype decision");
    println!();
    println!("Select **block-aware structural edit** as the provisional shadow prototype route. The prototype uses the deepest scanner container spanning the construct and requires the construct to span that container leaf payload; it is deliberately fail-closed outside this narrow matrix. In these rows it has the same canonical residual as continuation-marker rewrite, but the operation is semantically scoped to the owning container structure rather than accidentally merging byte ranges. `preserve newline` is the conservative fallback if block-aware rewriting cannot yet represent list/quote structure safely. `documented deviation` is rejected for quote continuations because byte-preserving markers can change quote depth after newline removal.");
}
