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
    let line_endings: Vec<String> = projection
        .spans
        .iter()
        .filter(|span| span.role == typora_core::ProjectionRole::LineEnding)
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
        line_endings.join(","),
        constructs.join("<br>")
    );
}

fn main() {
    println!("# Softbreak-aware inline segmentation matrix");
    println!();
    println!("| source | reference oracle shape | shadow visual | hidden canonical ranges | LineEnding roles | inline sidecar constructs |");
    println!("| --- | --- | --- | --- | --- | --- |");
    for (source, oracle) in [
        ("**a\nb**", "strong(text softbreak text)"),
        ("[a\nb](dest)", "link(label softbreak)"),
        ("`a\nb`", "inlineCode softbreak"),
        (
            "中文**粗\n体**中文",
            "CJK text + strong softbreak + CJK text",
        ),
        ("**a  \nb**", "strong(text hardbreak text)"),
        ("**a\r\nb**", "strong CRLF softbreak"),
        ("**a\nb\nc**", "strong across two softbreaks"),
        ("**a\n\nb**", "blank-line boundary: two literal paragraphs"),
        (
            "> **a\n> b**",
            "container-aware quote continuation strong (phase67 supersedes line-local fallback)",
        ),
    ] {
        emit(source, oracle);
    }
}
