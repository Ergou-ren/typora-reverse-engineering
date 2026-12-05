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

fn emit(source: &str, oracle: &str) {
    let projection = typora_core::project_inline_unified_shadow_as_projection(source, None);
    let hidden: Vec<String> = projection
        .spans
        .iter()
        .filter(|span| span.visibility == typora_core::ProjectionVisibility::HiddenWhenIdle)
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
        "| {} | {} | {} | {} | {} |",
        html_code(source),
        oracle,
        html_code(&projection.visual_text),
        hidden.join(","),
        constructs.join("<br>")
    );
}

fn main() {
    println!("# Unified direct-link/delimiter token-stream matrix");
    println!();
    println!("| source | reference oracle shape | unified shadow visual | hidden canonical ranges | inline sidecar constructs |");
    println!("| --- | --- | --- | --- | --- |");
    for (source, oracle) in [
        ("**[label](dest)**", "strong(link(label))"),
        ("*[label **bold**](dest)*", "emphasis(link(text+strong))"),
        ("[label **bold**](dest)", "link(text+strong)"),
        ("**before [label](dest) after**", "strong(text+link+text)"),
        (
            "**before [label**](dest)",
            "literal opener + link(label containing literal closer)",
        ),
        (
            "[**label](dest) after**",
            "link(label containing literal opener) + literal closer",
        ),
        (
            "**[label](dest**",
            "strong containing literal bracket/paren bytes because link unmatched",
        ),
        (
            "**[label](dest after**",
            "strong containing literal bracket/paren bytes because link unmatched",
        ),
        (
            "`**[label](dest)**` and **[label](dest)**",
            "inline code opaque; second strong(link)",
        ),
        (
            "中文**[标签](dest)**中文",
            "literal because closing run is not right-flanking before CJK",
        ),
        (
            "[label](**x**)",
            "link destination is opaque; no emphasis sidecar",
        ),
    ] {
        emit(source, oracle);
    }
}
