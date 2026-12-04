use std::fs;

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

fn report_line(source: &str) -> String {
    let differences = typora_core::shadow_inline_resolution_differences(source);
    if differences.is_empty() {
        format!("| {} | exact |  |", html_code(source))
    } else {
        format!(
            "| {} | differs | {} |",
            html_code(source),
            differences.join("<br>").replace('|', "&#124;")
        )
    }
}

fn main() {
    let mut paths: Vec<_> = fs::read_dir("spec")
        .expect("spec directory must exist")
        .filter_map(|entry| {
            let path = entry.ok()?.path();
            (path.extension().and_then(|extension| extension.to_str()) == Some("md"))
                .then_some(path)
        })
        .collect();
    paths.sort();
    let mut rows = Vec::new();
    for path in paths {
        let name = path.file_name().unwrap().to_string_lossy().to_string();
        if name == "README.md" {
            continue;
        }
        let contents = fs::read_to_string(&path).expect("fixture must exist");
        for line in contents.lines().filter(|line| !line.trim().is_empty()) {
            rows.push((name.clone(), line.to_string()));
        }
    }
    for source in [
        "**strong *em* strong**",
        "*em **strong** em*",
        "**unclosed and **both**",
        "***both***",
        "`[label](dest)` and `**literal**`",
        "[a **b** `c` _d_](dest)",
        "**[label](dest)**",
        "[a `b](dest)",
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
    ] {
        rows.push(("adversarial".to_string(), source.to_string()));
    }

    let mut exact = 0;
    let mut differs = 0;
    println!("# Inline shadow resolver parity report");
    println!();
    println!("Legacy independent scanner tuples are compared with explicit lexer/resolver pairs. `differs` is evidence, not authorization to switch projection.");
    println!();
    println!("| origin | source | parity | difference |");
    println!("| --- | --- | --- | --- |");
    for (origin, source) in rows {
        let line = report_line(&source);
        if line.contains("| exact |") {
            exact += 1;
        } else {
            differs += 1;
        }
        println!("| {origin} {line}");
    }
    println!();
    println!("summary: exact={exact}, differs={differs}");
}
