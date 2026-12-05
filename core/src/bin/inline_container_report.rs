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

fn emit(source: &str, oracle: &str) {
    let document = typora_core::parse_document(source);
    let projection = typora_core::project_document_explicit_shadow(&document, None);
    let hidden: Vec<String> = projection
        .spans
        .iter()
        .filter(|span| span.visibility == typora_core::ProjectionVisibility::HiddenWhenIdle)
        .map(|span| format!("{}..{}", span.canonical_start, span.canonical_end))
        .collect();
    let markers: Vec<String> = projection
        .spans
        .iter()
        .filter(|span| span.role == typora_core::ProjectionRole::BlockMarker)
        .map(|span| format!("{}..{}", span.canonical_start, span.canonical_end))
        .collect();
    let constructs: Vec<String> = projection
        .inline_constructs
        .iter()
        .map(|construct| {
            format!(
                "{:?}[{}..{} content {}..{}]",
                construct.family,
                construct.open_start,
                construct.close_end,
                construct.content_start,
                construct.content_end
            )
        })
        .collect();
    println!(
        "| {} | {} | {} | {} | {} | {} |",
        html_code(source),
        oracle,
        html_code(&projection.visual_text),
        hidden.join(","),
        markers.join(","),
        constructs.join("<br>")
    );
}

fn emit_ownership() {
    let quoted = typora_core::parse_document("> **a\n> b**");
    let projection = typora_core::project_document_explicit_shadow(&quoted, None);
    let strong = &projection.inline_constructs[0];
    let result = typora_core::document_shadow_selection_ownership(
        &projection,
        strong.content_visual_start,
        strong.content_visual_end,
    );
    println!();
    println!("## Ownership gate");
    println!();
    println!(
        "- quoted full-content cross-marker compatibility ownership: `{result:?}` (fail-closed)"
    );
    let segmented = typora_core::document_shadow_segmented_selection_ownership(
        &projection,
        strong.content_visual_start,
        strong.content_visual_end,
    );
    println!("- segmented shadow ownership for same selection: `{segmented:?}` (subtracts container markers; interior softbreak bytes remain part of the selected logical inline content)");
    let lazy = typora_core::parse_document("> **a\nb**");
    let lazy_projection = typora_core::project_document_explicit_shadow(&lazy, None);
    let lazy_strong = &lazy_projection.inline_constructs[0];
    let lazy_result = typora_core::document_shadow_selection_ownership(
        &lazy_projection,
        lazy_strong.content_visual_start,
        lazy_strong.content_visual_end,
    );
    println!("- lazy-quote full-content selection without continuation marker: `{lazy_result:?}`; inverse byte restoration covered by machine test");
}

fn main() {
    println!("# Container-aware paragraph inline range matrix");
    println!();
    println!("| source | reference oracle shape | shadow visual | hidden canonical ranges | BlockMarker ranges | inline sidecar constructs |");
    println!("| --- | --- | --- | --- | --- | --- |");
    for (source, oracle) in [
        ("> **a\n> b**", "blockquote strong across softbreak"),
        (
            "> > **a\n> > b**",
            "nested blockquote strong across softbreak",
        ),
        (
            "- **a\n  b**",
            "list item strong across continuation softbreak",
        ),
        ("> **a\nb**", "lazy blockquote continuation strong"),
        ("> **a\n>\n> b**", "blank quoted line terminates paragraph"),
        ("> **a\r\n> b**", "CRLF container softbreak"),
    ] {
        emit(source, oracle);
    }
    emit_ownership();
}
