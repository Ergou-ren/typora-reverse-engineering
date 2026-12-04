use std::fs;
use std::path::Path;
use typora_core::{
    apply_edit, parse_document, project_document, project_document_at_caret, serialize_document,
    BlockKind, Edit, InlineRole, ProjectionVisibility,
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
            projection.blocks[0].inline_spans.is_empty(),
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
    let spans = &idle.blocks[0].inline_spans;
    assert_eq!(spans.len(), 3);
    assert_eq!(spans[0].role, InlineRole::StrongOpen);
    assert_eq!(spans[0].visibility, ProjectionVisibility::HiddenWhenIdle);
    assert_eq!(spans[2].role, InlineRole::StrongClose);
    assert_eq!(spans[2].visibility, ProjectionVisibility::HiddenWhenIdle);

    let caret_inside = source.find("bold").unwrap() + 1;
    let expanded = project_document_at_caret(&document, caret_inside);
    let expanded_spans = &expanded.blocks[0].inline_spans;
    assert_eq!(
        expanded_spans[0].visibility,
        ProjectionVisibility::ExpandedAtCaret
    );
    assert_eq!(
        expanded_spans[2].visibility,
        ProjectionVisibility::ExpandedAtCaret
    );
    assert_eq!(&source[spans[0].start..spans[0].end], "**");
    assert_eq!(&source[spans[1].start..spans[1].end], "bold");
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
