use typora_core::{
    apply_edit, container_structural_delete_ranges, parse_document,
    project_document_explicit_shadow, ContainerStructuralDeleteRoute, Edit,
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
        "none".to_string()
    } else {
        ranges
            .iter()
            .map(|(start, end)| format!("{start}..{end}"))
            .collect::<Vec<_>>()
            .join(",")
    }
}

fn delete_once(source: &str, ranges: &[(usize, usize)]) -> String {
    let mut document = parse_document(source);
    for (start, end) in ranges.iter().rev() {
        if let Err(error) = apply_edit(&mut document, &Edit::delete(*start, *end)) {
            panic!("delete {start}..{end} in {source:?}: {error:?}");
        }
    }
    document.source().to_string()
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
        .map(|container| {
            format!(
                "{:?}/d{}@{}..{}",
                container.kind, container.depth, container.start, container.end
            )
        })
        .collect::<Vec<_>>()
        .join(",");
    format!("blocks[{blocks}] containers[{containers}]")
}

fn emit_selection_row(case: &str, source: &str, selection: &str, visual_end_offset: usize) {
    let document = parse_document(source);
    let projection = project_document_explicit_shadow(&document, None);
    let Some(construct) = projection.inline_constructs.first() else {
        println!(
            "| {} | {} | {} | no construct | not applied | n/a | scanner fail-closed before planner |",
            case,
            selection,
            html_code(source)
        );
        return;
    };
    let visual_start = construct.content_visual_start;
    let visual_end = visual_start + visual_end_offset;
    let model = typora_core::document_shadow_segmented_selection_ownership_model(
        &projection,
        visual_start,
        visual_end,
    );
    match model {
        Ok(model) => {
            let residual = delete_once(source, &model.canonical_ranges);
            let planner = model.constructs.first().map(|segmented| {
                container_structural_delete_ranges(
                    &document,
                    &model.canonical_ranges,
                    &segmented.container_marker_holes,
                    &segmented.line_ending_ranges,
                    ContainerStructuralDeleteRoute::BlockAwareStructuralEdit,
                )
            });
            println!(
                "| {} | {} | {} | {} | {} | {} | planner=`{:?}` |",
                case,
                selection,
                html_code(source),
                ranges_text(&model.canonical_ranges),
                html_code(&residual),
                parse_state(&residual),
                planner
            );
        }
        Err(error) => println!(
            "| {} | {} | {} | error `{:?}` | not applied | n/a | selection fail-closed |",
            case,
            selection,
            html_code(source),
            error
        ),
    }
}

fn main() {
    println!("# Structural deletion generalization decision matrix");
    println!();
    println!("Observed rows use the current shadow selection/planner implementation. Byte residuals are diagnostic only; byte-exact inverse is already known and is not treated as structural correctness.");
    println!();
    println!("| case | selection | source | observed ownership | diagnostic byte residual | residual parse state | current planner/selection state |");
    println!("| --- | --- | --- | --- | --- | --- | --- |");
    for (case, source, exact_len, beyond_len) in [
        ("trailing sibling quote", "> **a** tail", 1, 2),
        ("trailing sibling list", "- **a** tail", 1, 2),
        ("trailing sibling root", "**a** tail", 1, 2),
        ("trailing sibling Unicode", "> **中** 粗体", 3, 4),
        ("trailing sibling CRLF", "> **a** tail\r\n", 1, 2),
    ] {
        emit_selection_row(case, source, "exact full single-line construct", exact_len);
        emit_selection_row(
            case,
            source,
            "one visual byte beyond exact content",
            beyond_len,
        );
    }
    emit_selection_row(
        "partial content",
        "> **a\n> b**",
        "same-line first character",
        1,
    );
    emit_selection_row(
        "partial content",
        "> **a\n> b**",
        "cross-line first character plus softbreak",
        2,
    );
    for (case, source) in [
        ("mixed nested quote/list", "> - **a\n>   b**"),
        ("mixed nested list/quote", "- > **a\n  > b**"),
        ("multi-paragraph quote payload", "> **a\n>\n> b**"),
    ] {
        emit_selection_row(case, source, "full logical construct candidate", 1);
    }

    println!();
    println!("## Decision");
    println!();
    println!("1. Exact full **single-line** construct deletion with trailing sibling text is treated as ordinary inline deletion, not container structural rewrite. The oracle rows prove exact deletion does not capture sibling bytes; one visual byte beyond exact content includes only that selected visible byte and no additional sibling byte.");
    println!("2. Keep same-line partial deletion ordinary, but fail closed for partial selections that intersect interior line-ending bytes or container structural holes. The guard row now shows `CrossesContainerStructure`; the earlier diagnostic residual `> **> b**` demonstrated that byte inverse alone could preserve a structurally wrong merge.");
    println!("3. Keep mixed nested quote/list and multi-paragraph container payload fail-closed. They require block/tree-level edit planning and stronger scanner frame identity, not byte-range expansion.");
}
