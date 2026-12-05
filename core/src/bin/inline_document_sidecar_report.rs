fn html_code(source: &str) -> String {
    format!(
        "<code>{}</code>",
        source
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('|', "&#124;")
            .replace('\n', "\\n")
    )
}

fn core_tuple(construct: &typora_core::InlineConstructMetadata) -> String {
    let core = typora_core::core_inline_construct(construct);
    format!(
        "family={} open={}..{} content={}..{} close={}..{} visual-open={}..{} visual-content={}..{} visual-close={}..{} expanded={}",
        core.family,
        core.open_start,
        core.open_end,
        core.content_start,
        core.content_end,
        core.close_start,
        core.close_end,
        core.open_visual_start,
        core.open_visual_end,
        core.content_visual_start,
        core.content_visual_end,
        core.close_visual_start,
        core.close_visual_end,
        core.expanded
    )
}

fn emit(source: &str) {
    let document = typora_core::parse_document(source);
    let projection = typora_core::project_document_explicit_shadow(&document, None);
    println!(
        "| {} | {} | {} | {} |",
        html_code(source),
        html_code(&projection.visual_text),
        projection.inline_constructs.len(),
        projection
            .inline_constructs
            .iter()
            .map(core_tuple)
            .collect::<Vec<_>>()
            .join("<br>")
            .replace('|', "&#124;")
    );
}

fn ownership_row(
    label: &str,
    result: Result<(usize, usize, Vec<usize>), typora_core::ShadowSelectionOwnershipError>,
) -> String {
    match result {
        Ok((start, end, owned)) => format!("{label}: canonical={start}..{end} owned={owned:?}"),
        Err(error) => format!("{label}: Err({error:?})"),
    }
}

fn emit_ownership_matrix() {
    let source = "# h\n\n**strong *em* strong**\n";
    let document = typora_core::parse_document(source);
    let idle = typora_core::project_document_explicit_shadow(&document, None);
    let base = source.find("**strong").unwrap();
    let expanded = typora_core::project_document_explicit_shadow(&document, Some(base + 10));
    let idle_outer = idle.inline_constructs[0].clone();
    let idle_inner = idle.inline_constructs[1].clone();
    let expanded_inner = expanded.inline_constructs[1].clone();
    println!();
    println!("## Document ownership matrix");
    println!();
    for row in [
        ownership_row(
            "nested idle full-outer",
            typora_core::document_shadow_selection_ownership(
                &idle,
                idle_outer.content_visual_start,
                idle_outer.content_visual_end,
            ),
        ),
        ownership_row(
            "nested idle full-inner",
            typora_core::document_shadow_selection_ownership(
                &idle,
                idle_inner.content_visual_start,
                idle_inner.content_visual_end,
            ),
        ),
        ownership_row(
            "nested idle partial-inner",
            typora_core::document_shadow_selection_ownership(
                &idle,
                idle_inner.content_visual_start,
                idle_inner.content_visual_start + 1,
            ),
        ),
        ownership_row(
            "nested idle crossing",
            typora_core::document_shadow_selection_ownership(
                &idle,
                idle_inner.content_visual_start - 1,
                idle_inner.content_visual_start + 1,
            ),
        ),
        ownership_row(
            "nested expanded full-inner",
            typora_core::document_shadow_selection_ownership(
                &expanded,
                expanded_inner.content_visual_start,
                expanded_inner.content_visual_end,
            ),
        ),
        ownership_row(
            "nested expanded inner-open-delimiter",
            typora_core::document_shadow_selection_ownership(
                &expanded,
                expanded_inner.open_visual_start,
                expanded_inner.open_visual_end,
            ),
        ),
    ] {
        println!("- `{row}`");
    }

    let link_source = "x [a **b** `c`](dest) z";
    let link_document = typora_core::parse_document(link_source);
    let link_projection = typora_core::project_document_explicit_shadow(&link_document, None);
    let strong = link_projection
        .inline_constructs
        .iter()
        .find(|construct| construct.family == typora_core::ResolvedInlineFamily::Strong)
        .unwrap();
    println!(
        "- `{}`",
        ownership_row(
            "link-label full-strong",
            typora_core::document_shadow_selection_ownership(
                &link_projection,
                strong.content_visual_start,
                strong.content_visual_end
            )
        )
    );

    let cross_source = "x **[label](dest)** z";
    let cross_document = typora_core::parse_document(cross_source);
    let cross_projection = typora_core::project_document_explicit_shadow(&cross_document, None);
    let cross_strong = &cross_projection.inline_constructs[0];
    println!(
        "- `{}`",
        ownership_row(
            "cross-link full-strong",
            typora_core::document_shadow_selection_ownership(
                &cross_projection,
                cross_strong.content_visual_start,
                cross_strong.content_visual_end
            )
        )
    );

    let cross_expanded = typora_core::project_document_explicit_shadow(&cross_document, Some(7));
    let cross_expanded_strong = &cross_expanded.inline_constructs[0];
    println!(
        "- `{}`",
        ownership_row(
            "cross-link expanded full-strong",
            typora_core::document_shadow_selection_ownership(
                &cross_expanded,
                cross_expanded_strong.content_visual_start,
                cross_expanded_strong.content_visual_end
            )
        )
    );
}

fn main() {
    println!("# Document inline-construct sidecar representation report");
    println!();
    println!("This is explicit-shadow harness evidence, not production FFI activation. `CoreInlineConstruct` tuples use the same conversion as the additive ABI serializer.");
    unsafe {
        let source = "***both***";
        let document = typora_core::typora_core_document_new(source.as_ptr(), source.len());
        println!();
        println!(
            "production FFI inline construct count for `***both***`: {}",
            typora_core::typora_core_document_inline_construct_count(document, -1)
        );
        typora_core::typora_core_document_free(document);
    }
    println!();
    println!("| source | shadow visual | count | serialized CoreInlineConstruct records |");
    println!("| --- | --- | --- | --- |");
    for source in [
        "# h\n\n**strong *em* strong**\n",
        "x [a **b** `c` _d_](dest) z",
        "x **[label](dest)** z",
        "**a\nb**",
        "> **a\n> b**",
        "中文***粗体***中文",
        "***both***",
    ] {
        emit(source);
    }
    emit_ownership_matrix();
}
