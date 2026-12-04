use std::fs;
use std::path::Path;
use typora_core::{
    apply_edit, parse_document, project_document, project_document_at_caret, serialize_document,
    BlockKind, Edit, ProjectionRole, ProjectionVisibility,
};

fn fixture(name: &str) -> String {
    fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../spec")
            .join(name),
    )
    .unwrap()
}

fn assert_roundtrip(name: &str) -> typora_core::Document {
    let source = fixture(name);
    let document = parse_document(&source);
    assert_eq!(
        serialize_document(&document),
        source,
        "{name} did not round-trip byte-for-byte"
    );
    document
}

#[test]
fn exact_roundtrip_and_whitespace_preservation() {
    let document = assert_roundtrip("roundtrip-whitespace.md");
    assert_eq!(document.blocks().len(), 2);
    assert!(document
        .blocks()
        .iter()
        .all(|block| block.kind == BlockKind::Paragraph));
}

#[test]
fn crlf_is_structural_line_ending_while_bytes_roundtrip() {
    let document = assert_roundtrip("crlf-roundtrip.md");
    assert_eq!(document.blocks().len(), 2);
    assert!(document
        .blocks()
        .iter()
        .all(|block| block.kind == BlockKind::Paragraph));
    let projection = project_document(&document);
    assert_eq!(projection.visual_text, "para\r\n\r\nnext\r\n");
    assert!(projection.spans.iter().any(|span| {
        span.role == ProjectionRole::LineEnding
            && &document.source()[span.canonical_start..span.canonical_end] == "\r\n"
    }));
}

#[test]
fn indented_code_blank_line_continuation_variants_form_single_blocks() {
    for name in [
        "indented-code-empty-blank.md",
        "indented-code-whitespace-blank.md",
        "indented-code-tab-blank.md",
    ] {
        let document = assert_roundtrip(name);
        assert_eq!(document.blocks().len(), 1, "{name}");
        assert_eq!(document.blocks()[0].kind, BlockKind::IndentedCode, "{name}");
    }
}

#[test]
fn math_shaped_lines_inside_code_stay_literal() {
    for (name, kind) in [
        ("math-shaped-indented-code.md", BlockKind::IndentedCode),
        (
            "math-shaped-fenced-code.md",
            BlockKind::FencedCode { marker: '`' },
        ),
    ] {
        let document = assert_roundtrip(name);
        assert_eq!(document.blocks().len(), 1, "{name}");
        assert_eq!(document.blocks()[0].kind, kind, "{name}");
        let projection = project_document(&document);
        assert!(
            projection.spans.iter().all(|span| !matches!(
                span.role,
                ProjectionRole::StrongOpen
                    | ProjectionRole::StrongContent
                    | ProjectionRole::StrongClose
            )),
            "{name} code content must stay literal"
        );
    }
}

#[test]
fn basic_block_scanner_covers_heading_list_and_quote() {
    let document = assert_roundtrip("basic-blocks.md");
    let kinds: Vec<BlockKind> = document
        .blocks()
        .iter()
        .map(|block| block.kind.clone())
        .collect();
    assert_eq!(
        kinds,
        vec![
            BlockKind::AtxHeading { level: 1 },
            BlockKind::UnorderedListItem,
            BlockKind::Quote,
        ]
    );
}

#[test]
fn strong_delimiter_projection_is_idle_hidden_and_caret_expanded() {
    let source = fixture("strong-delimiters.md");
    let document = assert_roundtrip("strong-delimiters.md");
    let idle = project_document(&document);
    let spans: Vec<_> = idle
        .spans
        .iter()
        .filter(|span| {
            matches!(
                span.role,
                ProjectionRole::StrongOpen
                    | ProjectionRole::StrongContent
                    | ProjectionRole::StrongClose
            )
        })
        .collect();
    assert_eq!(spans.len(), 3);
    assert_eq!(spans[0].role, ProjectionRole::StrongOpen);
    assert_eq!(spans[0].visibility, ProjectionVisibility::HiddenWhenIdle);
    assert_eq!(spans[2].role, ProjectionRole::StrongClose);
    assert_eq!(spans[2].visibility, ProjectionVisibility::HiddenWhenIdle);
    assert_eq!(idle.visual_text.trim_end(), "before bold after");

    let caret_inside = source.find("bold").unwrap() + 1;
    let expanded = project_document_at_caret(&document, caret_inside);
    let expanded_spans: Vec<_> = expanded
        .spans
        .iter()
        .filter(|span| {
            matches!(
                span.role,
                ProjectionRole::StrongOpen
                    | ProjectionRole::StrongContent
                    | ProjectionRole::StrongClose
            )
        })
        .collect();
    assert_eq!(
        expanded_spans[0].visibility,
        ProjectionVisibility::ExpandedAtCaret
    );
    assert_eq!(
        expanded_spans[2].visibility,
        ProjectionVisibility::ExpandedAtCaret
    );
    assert_eq!(expanded.visual_text.trim_end(), "before **bold** after");
    assert_eq!(
        &source[spans[0].canonical_start..spans[0].canonical_end],
        "**"
    );
    assert_eq!(
        &source[spans[1].canonical_start..spans[1].canonical_end],
        "bold"
    );
}

#[test]
fn projection_spans_cover_canonical_source_exactly() {
    for name in [
        "basic-blocks.md",
        "strong-delimiters.md",
        "roundtrip-whitespace.md",
        "indented-code-whitespace-blank.md",
        "math-shaped-fenced-code.md",
        "crlf-roundtrip.md",
    ] {
        let document = assert_roundtrip(name);
        let projection = project_document(&document);
        assert!(!projection.spans.is_empty(), "{name}");
        assert_eq!(
            projection.spans.first().unwrap().canonical_start,
            0,
            "{name}"
        );
        assert_eq!(
            projection.spans.last().unwrap().canonical_end,
            document.source().len(),
            "{name}"
        );
        for pair in projection.spans.windows(2) {
            assert_eq!(pair[0].canonical_end, pair[1].canonical_start, "{name}");
            assert!(pair[0].canonical_start < pair[0].canonical_end, "{name}");
            assert!(pair[0].visual_start <= pair[0].visual_end, "{name}");
        }
        let rebuilt: String = projection
            .spans
            .iter()
            .filter(|span| span.visibility != ProjectionVisibility::HiddenWhenIdle)
            .map(|span| &document.source()[span.canonical_start..span.canonical_end])
            .collect();
        assert_eq!(rebuilt, projection.visual_text, "{name}");
    }
}

#[test]
fn projection_offsets_map_hidden_strong_boundaries_deterministically() {
    let document = parse_document("hello **bold**");
    let idle = project_document(&document);
    assert_eq!(idle.visual_text, "hello bold");
    assert_eq!(
        typora_core::canonical_offset_for_visual_offset(&idle, 6).unwrap(),
        8,
        "visual start of bold content maps after hidden opening delimiter"
    );
    assert_eq!(
        typora_core::canonical_offset_for_visual_offset(&idle, 10).unwrap(),
        12,
        "visual end of bold content maps before hidden closing delimiter"
    );
    assert_eq!(
        typora_core::visual_offset_for_canonical_offset(&idle, 8).unwrap(),
        6
    );
    assert_eq!(
        typora_core::visual_offset_for_canonical_offset(&idle, 12).unwrap(),
        10
    );

    let expanded = project_document_at_caret(&document, 9);
    assert_eq!(expanded.visual_text, "hello **bold**");
    assert_eq!(
        typora_core::canonical_offset_for_visual_offset(&expanded, 8).unwrap(),
        8,
        "expanded projection is byte-preserving at the same logical position"
    );
}

#[test]
fn visual_range_mapping_expands_full_idle_hidden_strong_ownership() {
    let document = parse_document("hello **bold** after");
    let idle = project_document(&document);
    assert_eq!(idle.visual_text, "hello bold after");
    let range = typora_core::canonical_range_for_visual_range(&idle, 6, 10).unwrap();
    assert_eq!(range, (6, 14));

    let trailing_partial = typora_core::canonical_range_for_visual_range(&idle, 7, 10).unwrap();
    assert_eq!(
        trailing_partial,
        (9, 12),
        "trailing partial selection stops before hidden close delimiter"
    );
    let leading_partial = typora_core::canonical_range_for_visual_range(&idle, 6, 9).unwrap();
    assert_eq!(
        leading_partial,
        (8, 11),
        "leading partial selection starts after hidden open delimiter"
    );
    assert_eq!(
        typora_core::canonical_range_for_visual_range(&idle, 5, 7),
        Err(typora_core::ProjectionMapError::HiddenSyntaxOwnership),
        "selection crossing into strong content is rejected"
    );
    assert_eq!(
        typora_core::canonical_range_for_visual_range(&idle, 7, 11),
        Err(typora_core::ProjectionMapError::HiddenSyntaxOwnership),
        "selection crossing out of strong content is rejected"
    );
    let wide = typora_core::canonical_range_for_visual_range(&idle, 5, 11).unwrap();
    assert!(
        wide.0 <= 6 && wide.1 >= 14,
        "wide selection covering all visible strong content owns both delimiters"
    );
}

#[test]
fn hidden_strong_point_affinity_matrix_is_explicit() {
    let document = parse_document("hello **bold** after");
    let idle = project_document(&document);
    for (visual, canonical) in [(0, 0), (6, 8), (7, 9), (10, 14)] {
        assert_eq!(
            typora_core::canonical_offset_for_visual_offset(&idle, visual).unwrap(),
            canonical,
            "visual {visual} affinity"
        );
    }
    for (canonical, visual) in [(6, 6), (7, 6), (8, 6), (12, 10), (13, 10), (14, 10)] {
        assert_eq!(
            typora_core::visual_offset_for_canonical_offset(&idle, canonical).unwrap(),
            visual,
            "canonical {canonical} affinity"
        );
    }
}

#[test]
fn insert_delete_replace_spec_cases_and_inverse_undo() {
    let spec = fixture("edit-cases.txt");
    let mut executed = 0;
    for line in spec
        .lines()
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
    {
        let fields: Vec<&str> = line.split('|').collect();
        assert_eq!(fields.len(), 6, "invalid edit spec line: {line}");
        let source = fields[1];
        let start: usize = fields[2].parse().unwrap();
        let end: usize = fields[3].parse().unwrap();
        let replacement = fields[4];
        let expected = fields[5];
        let mut document = parse_document(source);
        let transaction =
            apply_edit(&mut document, &Edit::replace(start, end, replacement)).unwrap();
        assert_eq!(document.source(), expected, "edit case failed: {line}");
        assert_eq!(serialize_document(&document), expected);

        apply_edit(&mut document, &transaction.inverse).unwrap();
        assert_eq!(document.source(), source, "inverse undo failed: {line}");
        executed += 1;
    }
    assert_eq!(executed, 4);
}

#[test]
fn utf8_boundary_is_enforced() {
    let mut document = parse_document("你好");
    let error = apply_edit(&mut document, &Edit::insert(1, "x")).unwrap_err();
    assert!(error.to_string().contains("UTF-8 boundary"));
    assert_eq!(document.source(), "你好");
}
