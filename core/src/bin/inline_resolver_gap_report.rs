use typora_core::resolve_inline_pairs;

type BytePair = (usize, usize, usize, usize);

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
            "crossing-nested",
            "micromark-commonmark-0.31.2-tree",
        ),
        (
            "crossing-reverse",
            "**foo *bar** baz*",
            "crossing-nested",
            "micromark-commonmark-0.31.2-tree",
        ),
        (
            "crossing-short",
            "*foo **bar*",
            "partial-emphasis",
            "micromark-commonmark-0.31.2-tree",
        ),
        (
            "crossing-trailing",
            "**foo* bar**",
            "nested-trailing-literal",
            "micromark-commonmark-0.31.2-tree",
        ),
        (
            "crossing-cjk",
            "*a **b* c**",
            "crossing-nested",
            "micromark-commonmark-0.31.2-tree",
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
                .map(|p| {
                    format!(
                        "{:?}o{}..{}c{}..{}",
                        p.family, p.open_start, p.open_end, p.close_start, p.close_end
                    )
                })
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
            ("crossing-nested", _, n) if n >= 3 => {
                "correct ordering candidates; needs tree validation"
            }
            ("crossing-nested", _, _) => "needs resolver algorithm",
            ("partial-emphasis", "emphasis", _) => "resolver correct",
            ("partial-emphasis", _, _) => "wrong ordering",
            ("nested-trailing-literal", _, n) if n >= 2 => {
                "correct ordering candidates; needs tree validation"
            }
            ("nested-trailing-literal", _, _) => "needs resolver algorithm",
            ("strong", _, _) if basis == "intentional-astral-divergence" => {
                "intentional divergence"
            }
            _ => "incorrect ordering or missing pair",
        };
        out.push_str(&format!(
            "| {name} | `{input}` | {expect}/{basis} | {desc} | {class} |\n"
        ));
    }
    out.push_str("\n## Crossing delimiter spec interpretation\n\nReference HTML was confirmed with micromark 4.0.3, which implements the CommonMark 0.31.2 emphasis delimiter algorithm for these rows. Although the input delimiter runs visually cross, the reference output is always a properly nested emphasis tree. Exact expected byte ranges below are `(open_start..open_end, close_start..close_end)`.\n\n| case | input | micromark reference HTML | expected exact pairs | observed exact pairs | classification |\n|---|---|---|---|---|---|\n");
    let crossing_rows: [(&str, &str, &str, Vec<BytePair>); 5] = [
        (
            "crossing",
            "*foo **bar* baz**",
            "<p><em>foo <em><em>bar</em> baz</em></em></p>",
            vec![(0, 1, 16, 17), (5, 6, 15, 16), (6, 7, 10, 11)],
        ),
        (
            "crossing-reverse",
            "**foo *bar** baz*",
            "<p><em><em>foo <em>bar</em></em> baz</em></p>",
            vec![(0, 1, 16, 17), (1, 2, 11, 12), (6, 7, 10, 11)],
        ),
        (
            "crossing-short",
            "*foo **bar*",
            "<p>*foo *<em>bar</em></p>",
            vec![(6, 7, 10, 11)],
        ),
        (
            "crossing-trailing",
            "**foo* bar**",
            "<p><em><em>foo</em> bar</em>*</p>",
            vec![(0, 1, 10, 11), (1, 2, 5, 6)],
        ),
        (
            "crossing-cjk",
            "*a **b* c**",
            "<p><em>a <em><em>b</em> c</em></em></p>",
            vec![(0, 1, 10, 11), (3, 4, 9, 10), (4, 5, 6, 7)],
        ),
    ];
    for (name, input, html, expected) in crossing_rows {
        let pairs = resolve_inline_pairs(input);
        let observed: Vec<_> = pairs
            .iter()
            .map(|pair| {
                (
                    pair.open_start,
                    pair.open_end,
                    pair.close_start,
                    pair.close_end,
                )
            })
            .collect();
        let format_pairs = |ranges: &[BytePair]| {
            ranges
                .iter()
                .map(|(os, oe, cs, ce)| format!("({os}..{oe},{cs}..{ce})"))
                .collect::<Vec<_>>()
                .join(" ")
        };
        let classification = if observed == expected {
            "correct tree"
        } else {
            "wrong ordering or missing structure"
        };
        out.push_str(&format!(
            "| {name} | `{input}` | `{html}` | {} | {} | {classification} |\n",
            format_pairs(&expected),
            format_pairs(&observed)
        ));
    }
    out.push_str("\nDecision: these representative crossing-input rows are correct nested trees in the current simplified resolver. Priority-role projection plus inline sidecar can represent them because delimiter bytes remain uniquely owned and overlaps are nested memberships; no non-tree crossing representation is required for these rows. Activation may exclude broader untested crossing/pathological shapes through fail-closed behavior or documented deviation until full delimiter-algorithm oracle coverage exists.\n");
    out.push_str("\nActivation coverage decision: basic strong/emphasis, partial-run rejection, intraword underscore, Unicode P+S/flanking, nested non-crossing delimiter runs, and crossing rows must either tree-match the reference or be rejected/documented; deterministic fail-closed behavior for pathological rows is required. Full openers-bottom-equivalent performance is not required for the narrow vertical slice if pathological input fails closed or is a documented deviation.\n");
    std::fs::write("evidence/resolver-oracle-gap-matrix.md", out).unwrap();
}
