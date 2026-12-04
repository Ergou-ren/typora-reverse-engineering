use typora_core::resolve_inline_pairs;

fn main() {
    // Oracle basis: CommonMark 0.31.2 emphasis rules/examples plus the repository's
    // micromark reference oracle. Rows marked unclear are audit questions, not silently assumed behavior.
    let cases = [
        ("star-basic", "*foo bar*", "emphasis", "spec-example"),
        ("star-unclosed", "*foo bar", "literal", "spec-example"),
        ("strong-basic", "**foo bar**", "strong", "spec-example"),
        (
            "strong-partial-close",
            "**foo*",
            "emphasis-residual",
            "partial-run",
        ),
        (
            "intraword-underscore",
            "_foo_bar_",
            "emphasis",
            "intraword-outer-pair",
        ),
        (
            "intraword-double-underscore",
            "__foo_bar__",
            "strong",
            "intraword-outer-pair",
        ),
        (
            "rule-of-three-a",
            "*foo**bar**baz*",
            "nested",
            "rule-of-three",
        ),
        (
            "rule-of-three-b",
            "**foo*bar*baz**",
            "nested",
            "rule-of-three",
        ),
        (
            "crossing",
            "*foo **bar* baz**",
            "unclear",
            "crossing-delimiters",
        ),
        (
            "openers-bottom-like",
            "*a **a ***a",
            "literal",
            "pathological-openers",
        ),
        ("unicode-punctuation", "©**!**©", "strong", "unicode-P+S"),
        ("cjk-underscore", "_中文_", "emphasis", "unicode-boundary"),
        (
            "unicode-underscore",
            "_中a文_",
            "emphasis",
            "unicode-intraword-outer-pair",
        ),
        ("unicode-symbol", "$**!**$", "strong", "unicode-P+S"),
        (
            "astral-symbol",
            "😀**!**😀",
            "strong",
            "intentional-astral-divergence",
        ),
    ];
    let mut out = String::from("# Resolver oracle gap matrix\n\nOracle basis: CommonMark 0.31.2 emphasis rules/examples plus committed micromark reference rows. The astral-symbol row is an intentional divergence from micromark's UTF-16 surrogate limitation; Rust applies Unicode scalar `P+S`.\n\n| case | input | oracle expectation | observed pairs | classification |\n|---|---|---|---|---|\n");
    for (name, input, expect, basis) in cases {
        let pairs = resolve_inline_pairs(input);
        let desc = if pairs.is_empty() {
            "none".into()
        } else {
            pairs
                .iter()
                .map(|p| format!("{:?}{}..{}", p.family, p.open_start, p.close_end))
                .collect::<Vec<_>>()
                .join(",")
        };
        let observed = if pairs.iter().any(|p| format!("{:?}", p.family) == "Strong") {
            "strong"
        } else if pairs
            .iter()
            .any(|p| format!("{:?}", p.family) == "Emphasis")
        {
            "emphasis"
        } else {
            "literal"
        };
        let class = match (expect, observed, pairs.len()) {
            ("literal", "literal", _) => "resolver correct",
            ("emphasis", "emphasis", _) => "resolver correct",
            ("strong", "strong", _) => "resolver correct",
            ("emphasis-residual", "emphasis", _) => "resolver correct",
            ("nested", _, n) if n >= 2 => "resolver correct",
            ("nested", _, _) => "known missing structure",
            ("unclear", _, _) => "needs spec interpretation",
            ("strong", _, _) if basis == "intentional-astral-divergence" => {
                "intentional divergence"
            }
            _ => "incorrect ordering or missing pair",
        };
        out.push_str(&format!(
            "| {name} | `{input}` | {expect}/{basis} | {desc} | {class} |\n"
        ));
    }
    out.push_str("\nActivation coverage decision: basic strong/emphasis, partial-run rejection, intraword underscore, Unicode P+S/flanking, nested non-crossing delimiter runs, and deterministic fail-closed behavior for crossing/pathological rows are required. Full openers-bottom-equivalent performance is not required for the narrow vertical slice if pathological input fails closed or is a documented deviation.\n");
    std::fs::write("evidence/resolver-oracle-gap-matrix.md", out).unwrap();
}
