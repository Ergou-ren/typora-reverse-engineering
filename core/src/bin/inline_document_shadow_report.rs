use std::fs;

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

fn diff_summary(source: &str) -> String {
    let document = typora_core::parse_document(source);
    let differences = typora_core::document_explicit_shadow_differences(&document, None);
    if differences.is_empty() {
        "exact".to_string()
    } else {
        differences.join("<br>").replace('|', "&#124;")
    }
}

fn main() {
    println!("# Document-aware inline shadow comparator report");
    println!();
    println!("Compares final legacy document projection with explicit-shadow document projection at visual text and hidden canonical ranges. The shadow uses real block scanner segmentation plus explicit strong/emphasis/code resolution; direct-link structure and delimiter resolution use the unified token-stream shadow model.");
    println!();
    println!("| group | source | diff |");
    println!("| --- | --- | --- |");
    let mut exact = 0;
    let mut differs = 0;
    let mut emit = |group: &str, source: &str| {
        let diff = diff_summary(source);
        if diff == "exact" {
            exact += 1
        } else {
            differs += 1
        }
        println!("| {group} | {} | {diff} |", html_code(source));
    };
    let mut paths: Vec<_> = fs::read_dir("spec")
        .unwrap()
        .filter_map(|entry| {
            let path = entry.ok()?.path();
            (path.extension().and_then(|extension| extension.to_str()) == Some("md")
                && path.file_name().unwrap() != "README.md")
                .then_some(path)
        })
        .collect();
    paths.sort();
    for path in paths {
        let source = fs::read_to_string(&path).unwrap();
        emit(
            path.file_name().unwrap().to_string_lossy().as_ref(),
            &source,
        );
    }
    for source in [
        "hello **bold**",
        "# hello **bold**",
        "- item with **bold** and _em_",
        "> quote `code **literal**`",
        "before [label](https://example.com) after",
        "[a **b** `c` _d_](dest)",
        "`[label](dest)` and `**literal**`",
        "**[label](dest)**",
        "*[label **bold**](dest)*",
        "[label **bold**](dest)",
        "**before [label](dest) after**",
        "**before [label**](dest)",
        "[**label](dest) after**",
        "**[label](dest**",
        "**[label](dest after**",
        "`**[label](dest)**` and **[label](dest)**",
        "中文**[标签](dest)**中文",
        "[label](**x**)",
        "**a\nb**",
        "[a\nb](dest)",
        "`a\nb`",
        "中文**粗\n体**中文",
        "**a  \nb**",
        "**a\nb\nc**",
        "**a\n\nb**",
        "> **a\n> b**",
        "> > **a\n> > b**",
        "- **a\n  b**",
        "> **a\nb**",
        "> **a\n>\n> b**",
        "> **a\r\n> b**",
        "[[x](y)](z)",
        "[a [x](y)](z)",
        "[label `code`](dest)",
        "[a `b](dest)",
    ] {
        emit("link-label/simple", source);
    }
    for source in [
        "**strong *em* strong**",
        "*em **strong** em*",
        "**unclosed and **both**",
        "***both***",
        "中文**粗体**中文",
        "中文_强调_中文",
        "中文*强调*中文",
        "😀**bold**😀 and 😀_em_😀",
        "**\u{00a0}bold**",
        "中文***粗体***中文",
        "©**!**©",
        "$**!**$",
        "😀**!**😀",
        "x**!**x",
    ] {
        emit("intentional/unicode", source);
    }
    println!();
    println!("summary: exact={exact}, differs={differs}");
}
