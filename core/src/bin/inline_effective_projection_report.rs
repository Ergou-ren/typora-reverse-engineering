fn html_code(source: &str) -> String {
    format!(
        "<code>{}</code>",
        source
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('|', "&#124;")
    )
}

fn visual_diff_line(source: &str, caret: Option<usize>) -> String {
    let differences = typora_core::shadow_effective_projection_differences(source, caret);
    if differences.is_empty() {
        "exact".to_string()
    } else {
        differences.join("<br>")
    }
}

fn ownership_summary(source: &str) -> String {
    let projection = typora_core::project_inline_shadow(source, None);
    let legacy_document = typora_core::parse_document(source);
    let legacy_projection = typora_core::project_document(&legacy_document);
    let mut rows = Vec::new();
    for construct in &projection.constructs {
        let result = typora_core::shadow_inline_selection_ownership(
            &projection,
            construct.content_visual_start,
            construct.content_visual_end,
        );
        let legacy = typora_core::canonical_range_for_visual_range(
            &legacy_projection,
            construct.content_visual_start,
            construct.content_visual_end,
        );
        rows.push(format!(
            "pair{} {:?} visual{}..{} => shadow={:?} legacy={:?}",
            construct.pair_index,
            construct.family,
            construct.content_visual_start,
            construct.content_visual_end,
            result,
            legacy
        ));
    }
    if rows.is_empty() {
        "no constructs".to_string()
    } else {
        rows.join("<br>")
    }
}

fn main() {
    let simple = [
        "plain text",
        "**bold**",
        "before **bold** after",
        "_em_",
        "`code **literal**`",
        "``code `tick` ``",
    ];
    let adversarial = [
        "**strong *em* strong**",
        "*em **strong** em*",
        "**unclosed and **both**",
        "***both***",
    ];
    let unicode = [
        "中文**粗体**中文",
        "中文_强调_中文",
        "中文*强调*中文",
        "“**粗体**” and “_强调_”",
        "😀**bold**😀 and 😀_em_😀",
        "e\u{301}**bold**x and e\u{301}_em_x",
        "**\u{00a0}bold**",
        "**\u{2003}bold**",
        "**\u{200b}bold**",
        "中文***粗体***中文",
        "©**!**©",
        "$**!**$",
        "😀**!**😀",
        "x**!**x",
    ];
    println!("# Inline effective projection comparator report");
    println!();
    println!("Compares final legacy projection visual text/hidden canonical ranges with the nested shadow projection. Ownership rows select each construct's full visible content in the idle shadow projection and compare the same visual coordinates through the legacy projection mapper.");
    println!();
    println!("| group | source | caret | effective diff | full-content ownership |");
    println!("| --- | --- | --- | --- | --- |");
    for source in simple {
        println!(
            "| simple | {} | none | {} | {} |",
            html_code(source),
            visual_diff_line(source, None),
            ownership_summary(source)
        );
    }
    for source in adversarial {
        println!(
            "| adversarial-idle | {} | none | {} | {} |",
            html_code(source),
            visual_diff_line(source, None),
            ownership_summary(source)
        );
        let inner_caret = source.find("em").unwrap_or(1) + 1;
        println!(
            "| adversarial-caret | {} | {} | {} |  |",
            html_code(source),
            inner_caret,
            visual_diff_line(source, Some(inner_caret))
        );
    }

    for source in unicode {
        println!(
            "| unicode-idle | {} | none | {} | {} |",
            html_code(source),
            visual_diff_line(source, None),
            ownership_summary(source)
        );
    }

    println!();
    println!("## Priority-role + ownership-sidecar representation matrix");
    println!();
    println!("| source | visual | content priority roles | inline construct sidecar |");
    println!("| --- | --- | --- | --- |");
    for source in [
        "**bold**",
        "**strong *em* strong**",
        "*em **strong** em*",
        "***both***",
    ] {
        let projection = typora_core::project_inline_shadow_as_projection(source, None);
        let roles: Vec<String> = projection
            .spans
            .iter()
            .filter(|span| {
                matches!(
                    span.role,
                    typora_core::ProjectionRole::StrongContent
                        | typora_core::ProjectionRole::EmphasisContent
                        | typora_core::ProjectionRole::InlineCodeContent
                )
            })
            .map(|span| {
                format!(
                    "{:?}@{}..{}",
                    span.role, span.canonical_start, span.canonical_end
                )
            })
            .collect();
        let constructs: Vec<String> = projection
            .inline_constructs
            .iter()
            .map(|construct| {
                format!(
                    "{:?}[open{}..{} content{}..{} close{}..{}]",
                    construct.family,
                    construct.open_start,
                    construct.open_end,
                    construct.content_start,
                    construct.content_end,
                    construct.close_start,
                    construct.close_end
                )
            })
            .collect();
        println!(
            "| {} | {} | {} | {} |",
            html_code(source),
            html_code(&projection.visual_text),
            roles.join("<br>"),
            constructs.join("<br>")
        );
    }
}
