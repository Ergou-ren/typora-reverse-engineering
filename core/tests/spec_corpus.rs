use std::fs;
use std::path::Path;
use typora_core::{
    apply_edit, container_structural_delete_ranges, parse_document, project_document,
    project_document_at_caret, project_document_explicit_shadow, serialize_document, BlockKind,
    ContainerStructuralDeleteError, ContainerStructuralDeleteRoute, Edit, ProjectionRole,
    ProjectionVisibility, ShadowSelectionOwnershipError,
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
        "nested-list-quote.md",
        "fenced-code-edges.md",
        "atx-edges.md",
        "inline-emphasis.md",
        "link-inline.md",
        "inline-code.md",
        "math-block.md",
        "container-list-continuation.md",
        "container-quote-continuation.md",
        "container-mixed.md",
        "container-ordered-list.md",
        "container-ordered-unordered-mixed.md",
        "yaml-front-matter.md",
        "table-gfm.md",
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
    assert_eq!(executed, 13);
}

#[test]
fn utf8_boundary_is_enforced() {
    let mut document = parse_document("你好");
    let error = apply_edit(&mut document, &Edit::insert(1, "x")).unwrap_err();
    assert!(error.to_string().contains("UTF-8 boundary"));
    assert_eq!(document.source(), "你好");
}

#[test]
fn nested_list_and_quote_have_structural_depth_and_container_extents() {
    let document = assert_roundtrip("nested-list-quote.md");
    let leaf_depths: Vec<(BlockKind, usize)> = document
        .blocks()
        .iter()
        .map(|block| (block.kind.clone(), block.depth))
        .collect();
    assert_eq!(
        leaf_depths,
        vec![
            (BlockKind::UnorderedListItem, 0),
            (BlockKind::UnorderedListItem, 1),
            (BlockKind::UnorderedListItem, 2),
            (BlockKind::Quote, 0),
            (BlockKind::Quote, 1),
            (BlockKind::Paragraph, 1),
        ]
    );
    assert!(document.containers().iter().any(|container| {
        container.kind == typora_core::ContainerKind::UnorderedList
            && container.depth == 1
            && container.line_start == 1
            && container.line_end == 2
    }));
    assert!(document.containers().iter().any(|container| {
        container.kind == typora_core::ContainerKind::Quote
            && container.depth == 1
            && container.line_start == 5
            && container.line_end == 6
    }));
}

#[test]
fn nested_list_marker_after_blank_is_not_swallowed_by_indented_code() {
    let document = parse_document("- parent\n\n  - child\n");
    assert_eq!(document.blocks().len(), 2);
    assert_eq!(document.blocks()[1].kind, BlockKind::UnorderedListItem);
    assert_eq!(document.blocks()[1].depth, 1);
}

#[test]
fn nested_list_quote_markers_are_visible_and_inline_projection_still_applies() {
    let document = assert_roundtrip("nested-list-quote.md");
    let projection = project_document(&document);
    assert!(projection.visual_text.contains("  - child bold"));
    assert!(projection.visual_text.contains("    - grandchild em"));
    assert!(projection.visual_text.contains("> > nested quote"));
    assert!(projection.spans.iter().any(|span| {
        span.role == ProjectionRole::BlockMarker
            && &document.source()[span.canonical_start..span.canonical_end] == "  - "
    }));
    assert!(projection.spans.iter().any(|span| {
        span.role == ProjectionRole::EmphasisContent
            && &document.source()[span.canonical_start..span.canonical_end] == "em"
    }));
    assert!(projection.spans.iter().any(|span| {
        span.role == ProjectionRole::StrongContent
            && &document.source()[span.canonical_start..span.canonical_end] == "quote"
    }));
}

#[test]
fn fenced_code_closing_length_info_and_eof_are_explicit() {
    let document = assert_roundtrip("fenced-code-edges.md");
    assert_eq!(document.blocks().len(), 2);
    assert_eq!(
        document.blocks()[0].kind,
        BlockKind::FencedCode { marker: '`' }
    );
    assert_eq!(document.blocks()[0].line_end, 3);
    assert_eq!(
        document.blocks()[1].kind,
        BlockKind::FencedCode { marker: '~' }
    );
    assert_eq!(document.blocks()[1].line_end, 5);

    let projection = project_document(&document);
    let markers: Vec<&str> = projection
        .spans
        .iter()
        .filter(|span| span.role == ProjectionRole::BlockMarker)
        .map(|span| &document.source()[span.canonical_start..span.canonical_end])
        .collect();
    assert!(markers.contains(&"```"));
    assert!(markers.contains(&"````"));
    assert!(markers.contains(&"~~~"));
    assert!(projection.visual_text.contains("rust info"));
    assert!(projection.visual_text.contains("   \n"));
    assert!(!projection.spans.iter().any(|span| matches!(
        span.role,
        ProjectionRole::StrongOpen | ProjectionRole::StrongContent | ProjectionRole::StrongClose
    )));
}

#[test]
fn atx_edge_subset_covers_empty_spaced_closing_and_four_space_rejection() {
    let document = assert_roundtrip("atx-edges.md");
    let kinds: Vec<BlockKind> = document
        .blocks()
        .iter()
        .map(|block| block.kind.clone())
        .collect();
    assert_eq!(
        kinds,
        vec![
            BlockKind::AtxHeading { level: 1 },
            BlockKind::AtxHeading { level: 2 },
            BlockKind::AtxHeading { level: 3 },
            BlockKind::AtxHeading { level: 2 },
            BlockKind::Paragraph,
        ]
    );
    let projection = project_document(&document);
    let closing_line_marker = projection.spans.iter().any(|span| {
        span.role == ProjectionRole::BlockMarker
            && &document.source()[span.canonical_start..span.canonical_end] == " ##"
    });
    assert!(
        closing_line_marker,
        "closing sequence plus separating space is owned as marker"
    );
}

#[test]
fn emphasis_projection_is_idle_hidden_caret_expanded_and_snake_case_is_literal() {
    let document = assert_roundtrip("inline-emphasis.md");
    let idle = project_document(&document);
    assert!(idle.visual_text.contains("before em after"));
    assert!(idle.visual_text.contains("snake_case_name"));
    let emphasis: Vec<_> = idle
        .spans
        .iter()
        .filter(|span| {
            matches!(
                span.role,
                ProjectionRole::EmphasisOpen
                    | ProjectionRole::EmphasisContent
                    | ProjectionRole::EmphasisClose
            )
        })
        .collect();
    assert_eq!(
        emphasis.len(),
        9,
        "three emphasis constructs, none in snake_case"
    );
    assert!(emphasis.iter().any(|span| {
        span.role == ProjectionRole::EmphasisOpen
            && span.visibility == ProjectionVisibility::HiddenWhenIdle
    }));

    let em_canonical = document.source().find("_em_").unwrap() + 2;
    let expanded = project_document_at_caret(&document, em_canonical);
    assert!(expanded.visual_text.contains("before _em_ after"));
}

#[test]
fn emphasis_hidden_ownership_matches_strong_deletion_rules() {
    let document = parse_document("hello _em_ after");
    let idle = project_document(&document);
    assert_eq!(idle.visual_text, "hello em after");
    let full = typora_core::canonical_range_for_visual_range(&idle, 6, 8).unwrap();
    assert_eq!(full, (6, 10));
    let partial = typora_core::canonical_range_for_visual_range(&idle, 7, 8).unwrap();
    assert_eq!(partial, (8, 9));
    assert_eq!(
        typora_core::canonical_range_for_visual_range(&idle, 5, 7),
        Err(typora_core::ProjectionMapError::HiddenSyntaxOwnership)
    );
}

#[test]
fn shorter_or_dirty_closing_fence_does_not_close_open_fence() {
    let source = "```\nalpha\n``\n``` trailing\nbeta";
    let document = parse_document(source);
    assert_eq!(document.blocks().len(), 1);
    assert_eq!(document.blocks()[0].line_end, 4);
    let projection = project_document(&document);
    assert!(projection.visual_text.contains("``\n``` trailing"));
}

#[test]
fn realistic_block_boundary_and_marker_edits_rescan_without_losing_inverse() {
    let mut document = parse_document("- one\n- two\n");
    let newline = document.source().find('\n').unwrap();
    let transaction =
        apply_edit(&mut document, &Edit::replace(newline - 1, newline + 2, "X")).unwrap();
    assert_eq!(document.source(), "- onX two\n");
    apply_edit(&mut document, &transaction.inverse).unwrap();
    assert_eq!(document.source(), "- one\n- two\n");

    let mut marker_document = parse_document("- parent\n  - nested\n");
    let nested_indent = marker_document.source().find("  - nested").unwrap();
    let transaction = apply_edit(
        &mut marker_document,
        &Edit::delete(nested_indent, nested_indent + 2),
    )
    .unwrap();
    assert_eq!(marker_document.source(), "- parent\n- nested\n");
    assert_eq!(marker_document.blocks()[1].depth, 0);
    apply_edit(&mut marker_document, &transaction.inverse).unwrap();
    assert_eq!(marker_document.source(), "- parent\n  - nested\n");
    assert_eq!(marker_document.blocks()[1].depth, 1);
}

#[test]
fn inline_links_project_idle_hidden_syntax_and_caret_expanded_destination() {
    let document = assert_roundtrip("link-inline.md");
    let idle = project_document(&document);
    assert!(idle.visual_text.contains("before label after"));
    assert!(idle.visual_text.contains("- item bold"));
    assert!(idle.visual_text.contains("> quote em"));
    assert!(idle.visual_text.contains("[bad](has space)"));
    assert!(!idle.visual_text.contains("https://example.com"));

    let first_link_open = document.source().find('[').unwrap();
    let label_caret = first_link_open + 2;
    let expanded = project_document_at_caret(&document, label_caret);
    assert!(expanded
        .visual_text
        .contains("before [label](https://example.com) after"));
    assert!(expanded.spans.iter().any(|span| {
        span.role == ProjectionRole::LinkOpen
            && span.visibility == ProjectionVisibility::ExpandedAtCaret
    }));
    assert!(expanded.spans.iter().any(|span| {
        span.role == ProjectionRole::LinkDestination
            && span.visibility == ProjectionVisibility::ExpandedAtCaret
            && &document.source()[span.canonical_start..span.canonical_end] == "https://example.com"
    }));
}

#[test]
fn inline_link_labels_support_strong_and_emphasis_subset() {
    let document = assert_roundtrip("link-inline.md");
    let projection = project_document(&document);
    assert!(projection.spans.iter().any(|span| {
        span.role == ProjectionRole::StrongContent
            && &document.source()[span.canonical_start..span.canonical_end] == "bold"
    }));
    assert!(projection.spans.iter().any(|span| {
        span.role == ProjectionRole::EmphasisContent
            && &document.source()[span.canonical_start..span.canonical_end] == "em"
    }));
    assert!(projection.spans.iter().any(|span| {
        span.role == ProjectionRole::LinkDestination
            && &document.source()[span.canonical_start..span.canonical_end] == "<angle-dest>"
    }));
}

#[test]
fn link_syntax_is_literal_inside_fenced_and_indented_code() {
    let source = "```\n[label](dest)\n```\n\n    [indented](dest)\n";
    let document = parse_document(source);
    let projection = project_document(&document);
    assert!(!projection
        .spans
        .iter()
        .any(|span| span.role == ProjectionRole::LinkOpen));
    assert!(projection.visual_text.contains("[label](dest)"));
    assert!(projection.visual_text.contains("[indented](dest)"));
}

#[test]
fn strong_delimiters_spanning_across_link_boundaries_remain_literal_in_subset() {
    let document = parse_document("**[label](dest)**");
    let projection = project_document(&document);
    assert!(projection.visual_text.contains("**label**"));
    assert!(projection
        .spans
        .iter()
        .any(|span| span.role == ProjectionRole::LinkOpen));
    assert!(!projection
        .spans
        .iter()
        .any(|span| span.role == ProjectionRole::StrongOpen));
}

#[test]
fn idle_link_hidden_ownership_expands_full_label_and_clamps_partial_label() {
    let document = parse_document("hello [label](dest) after");
    let idle = project_document(&document);
    assert_eq!(idle.visual_text, "hello label after");
    let full = typora_core::canonical_range_for_visual_range(&idle, 6, 11).unwrap();
    assert_eq!(
        full,
        (6, 19),
        "full visible label owns the complete link construct"
    );
    let trailing_partial = typora_core::canonical_range_for_visual_range(&idle, 7, 11).unwrap();
    assert_eq!(trailing_partial, (8, 12));
    let leading_partial = typora_core::canonical_range_for_visual_range(&idle, 6, 9).unwrap();
    assert_eq!(leading_partial, (7, 10));
    assert_eq!(
        typora_core::canonical_range_for_visual_range(&idle, 5, 7),
        Err(typora_core::ProjectionMapError::HiddenSyntaxOwnership)
    );
    assert_eq!(
        typora_core::canonical_range_for_visual_range(&idle, 7, 12),
        Err(typora_core::ProjectionMapError::HiddenSyntaxOwnership)
    );
}

#[test]
fn link_label_with_nested_strong_keeps_outer_and_inner_hidden_ownership() {
    let document = parse_document("[a **b**](dest) z");
    let idle = project_document(&document);
    assert_eq!(idle.visual_text, "a b z");
    let full = typora_core::canonical_range_for_visual_range(&idle, 0, 3).unwrap();
    assert_eq!(full, (0, 15), "full visible label owns the whole link");
    let trailing_partial = typora_core::canonical_range_for_visual_range(&idle, 1, 3).unwrap();
    assert_eq!(
        trailing_partial,
        (2, 8),
        "full visible strong content inside a partial label selection owns strong delimiters but not the link suffix"
    );
    assert_eq!(
        typora_core::canonical_range_for_visual_range(&idle, 2, 5),
        Err(typora_core::ProjectionMapError::HiddenSyntaxOwnership)
    );
}

#[test]
fn expanded_link_destination_is_directly_editable_and_inverse_restores() {
    let mut document = parse_document("hello [label](dest) after");
    let destination_start = document.source().find("dest").unwrap();
    let expanded = project_document_at_caret(&document, destination_start + 1);
    assert!(expanded.visual_text.contains("[label](dest)"));
    let visual_destination_start = expanded.visual_text.find("dest").unwrap();
    let range = typora_core::canonical_range_for_visual_range(
        &expanded,
        visual_destination_start,
        visual_destination_start + 4,
    )
    .unwrap();
    assert_eq!(range, (destination_start, destination_start + 4));
    let transaction = apply_edit(
        &mut document,
        &Edit::replace(range.0, range.1, "https://example.com"),
    )
    .unwrap();
    assert_eq!(
        document.source(),
        "hello [label](https://example.com) after"
    );
    apply_edit(&mut document, &transaction.inverse).unwrap();
    assert_eq!(document.source(), "hello [label](dest) after");
}

#[test]
fn realistic_link_boundary_edits_fail_closed_or_rescan_inverse() {
    let document = parse_document("a [label](dest) z");
    let idle = project_document(&document);
    assert_eq!(
        typora_core::canonical_range_for_visual_range(&idle, 1, 4),
        Err(typora_core::ProjectionMapError::HiddenSyntaxOwnership),
        "crossing into an idle-hidden link label is rejected"
    );

    let mut edited = parse_document("a [label](dest) z");
    let open = edited.source().find('[').unwrap();
    let transaction = apply_edit(&mut edited, &Edit::delete(open, open + 1)).unwrap();
    assert_eq!(edited.source(), "a label](dest) z");
    assert!(!project_document(&edited)
        .spans
        .iter()
        .any(|span| span.role == ProjectionRole::LinkOpen));
    apply_edit(&mut edited, &transaction.inverse).unwrap();
    assert_eq!(edited.source(), "a [label](dest) z");
}

#[test]
fn phase19_regressions_rootless_list_double_underscore_and_empty_atx_close() {
    let rootless = parse_document("    - item");
    assert_eq!(rootless.blocks()[0].kind, BlockKind::IndentedCode);

    let skipped = parse_document("- parent\n    - grandchild\n");
    assert_eq!(skipped.blocks()[1].kind, BlockKind::UnorderedListItem);
    assert_eq!(
        skipped.blocks()[1].depth,
        1,
        "indentation may deepen one chain level but not fabricate depth 2"
    );

    let double = parse_document("__bold__");
    let projection = project_document(&double);
    assert_eq!(projection.visual_text, "__bold__");
    assert!(!projection.spans.iter().any(|span| matches!(
        span.role,
        ProjectionRole::EmphasisOpen
            | ProjectionRole::EmphasisContent
            | ProjectionRole::EmphasisClose
    )));

    let heading = parse_document("# ###");
    assert_eq!(heading.blocks()[0].kind, BlockKind::AtxHeading { level: 1 });
    let heading_projection = project_document(&heading);
    assert!(heading_projection.spans.iter().any(|span| {
        span.role == ProjectionRole::BlockMarker
            && &heading.source()[span.canonical_start..span.canonical_end] == " ###"
    }));
}

#[test]
fn inline_code_projects_literal_content_and_hides_matching_backticks() {
    let document = assert_roundtrip("inline-code.md");
    let idle = project_document(&document);
    assert!(idle.visual_text.contains("before code **literal** after"));
    assert!(idle.visual_text.contains("- code `tick`  end"));
    assert!(idle.visual_text.contains("> [label](dest) literal"));
    assert!(idle.visual_text.contains("label code"));
    assert!(idle.visual_text.contains("`unmatched literal"));
    assert!(!idle.visual_text.contains("before `code"));
    assert!(idle.spans.iter().any(|span| {
        span.role == ProjectionRole::InlineCodeContent
            && &document.source()[span.canonical_start..span.canonical_end] == "code **literal**"
    }));
    assert!(idle.spans.iter().any(|span| {
        span.role == ProjectionRole::InlineCodeContent
            && &document.source()[span.canonical_start..span.canonical_end] == "code `tick` "
    }));
}

#[test]
fn inline_code_takes_precedence_over_link_and_inner_inline_constructs() {
    let document = parse_document("`[label](dest)` and `**bold**`");
    let projection = project_document(&document);
    assert_eq!(projection.visual_text, "[label](dest) and **bold**");
    assert!(!projection
        .spans
        .iter()
        .any(|span| span.role == ProjectionRole::LinkOpen));
    assert!(!projection
        .spans
        .iter()
        .any(|span| span.role == ProjectionRole::StrongOpen));
    assert_eq!(
        projection
            .spans
            .iter()
            .filter(|span| span.role == ProjectionRole::InlineCodeContent)
            .count(),
        2
    );

    let caret = document.source().find("label").unwrap();
    let expanded = project_document_at_caret(&document, caret);
    assert!(expanded.visual_text.contains("`[label](dest)`"));
    assert!(!expanded
        .spans
        .iter()
        .any(|span| span.role == ProjectionRole::LinkOpen));
}

#[test]
fn inline_code_hidden_ownership_matches_other_inline_delimiters() {
    let document = parse_document("a `code` z");
    let idle = project_document(&document);
    assert_eq!(idle.visual_text, "a code z");
    let full = typora_core::canonical_range_for_visual_range(&idle, 2, 6).unwrap();
    assert_eq!(full, (2, 8));
    let partial = typora_core::canonical_range_for_visual_range(&idle, 3, 6).unwrap();
    assert_eq!(partial, (4, 7));
    assert_eq!(
        typora_core::canonical_range_for_visual_range(&idle, 1, 3),
        Err(typora_core::ProjectionMapError::HiddenSyntaxOwnership)
    );
}

#[test]
fn inline_code_boundary_edit_rescans_and_inverse_restores() {
    let mut document = parse_document("a `code` z");
    let open = document.source().find('`').unwrap();
    let transaction = apply_edit(&mut document, &Edit::delete(open, open + 1)).unwrap();
    assert_eq!(document.source(), "a code` z");
    assert!(!project_document(&document)
        .spans
        .iter()
        .any(|span| span.role == ProjectionRole::InlineCodeOpen));
    apply_edit(&mut document, &transaction.inverse).unwrap();
    assert_eq!(document.source(), "a `code` z");
}

#[test]
fn nested_bracket_inner_link_behavior_is_reference_compatible_and_fixed() {
    for (source, expected_visual) in [("[[x](y)](z)", "[x](z)"), ("[a [x](y)](z)", "[a x](z)")] {
        let document = parse_document(source);
        let projection = project_document(&document);
        assert_eq!(projection.visual_text, expected_visual);
        assert_eq!(
            projection
                .spans
                .iter()
                .filter(|span| span.role == ProjectionRole::LinkOpen)
                .count(),
            1,
            "exactly the inner link is projected for {source}"
        );
        let label_visual_start = projection.visual_text.find('x').unwrap();
        let range = typora_core::canonical_range_for_visual_range(
            &projection,
            label_visual_start,
            label_visual_start + 1,
        )
        .unwrap();
        let inner_open = source.find("[x]").unwrap();
        assert_eq!(range, (inner_open, inner_open + "[x](y)".len()));
    }
}

#[test]
fn math_block_projection_is_literal_with_visible_delimiter_ownership() {
    let document = assert_roundtrip("math-block.md");
    assert_eq!(document.blocks().len(), 2);
    assert_eq!(document.blocks()[0].kind, BlockKind::MathBlock);
    assert_eq!(document.blocks()[0].line_end, 3);
    assert_eq!(document.blocks()[1].kind, BlockKind::MathBlock);
    assert_eq!(document.blocks()[1].line_end, 5);
    let projection = project_document(&document);
    assert!(projection
        .visual_text
        .contains("$$\nx **literal**\n   \n$$"));
    assert!(projection.visual_text.contains("x **literal**"));
    assert!(!projection.spans.iter().any(|span| matches!(
        span.role,
        ProjectionRole::StrongOpen | ProjectionRole::InlineCodeOpen | ProjectionRole::LinkOpen
    )));
    let delimiter_count = projection
        .spans
        .iter()
        .filter(|span| {
            span.role == ProjectionRole::BlockMarker
                && &document.source()[span.canonical_start..span.canonical_end] == "$$"
        })
        .count();
    assert_eq!(
        delimiter_count, 3,
        "two closing/opening delimiters plus unclosed opening"
    );
}

#[test]
fn empty_and_eof_math_blocks_are_explicit_and_boundary_edits_invert() {
    let empty = parse_document("$$\n$$\n");
    assert_eq!(empty.blocks()[0].kind, BlockKind::MathBlock);
    assert_eq!(empty.blocks()[0].line_end, 1);

    let mut document = parse_document("$$\nx\n$$\n");
    let transaction = apply_edit(&mut document, &Edit::delete(0, 2)).unwrap();
    assert_eq!(document.source(), "\nx\n$$\n");
    assert_ne!(document.blocks()[0].kind, BlockKind::MathBlock);
    apply_edit(&mut document, &transaction.inverse).unwrap();
    assert_eq!(document.source(), "$$\nx\n$$\n");
    assert_eq!(document.blocks()[0].kind, BlockKind::MathBlock);
}

#[test]
fn math_delimiters_inside_fenced_code_remain_literal() {
    let document = parse_document("```\n$$\nx\n$$\n```\n");
    assert_eq!(document.blocks().len(), 1);
    assert_eq!(
        document.blocks()[0].kind,
        BlockKind::FencedCode { marker: '`' }
    );
}

#[test]
fn link_label_inline_code_composition_and_ownership_are_deterministic() {
    for source in ["[label `code`](dest)", "[x `code` y](dest)"] {
        let document = parse_document(source);
        let idle = project_document(&document);
        assert!(
            idle.spans
                .iter()
                .any(|span| span.role == ProjectionRole::LinkOpen),
            "{source}"
        );
        assert!(
            idle.spans
                .iter()
                .any(|span| span.role == ProjectionRole::InlineCodeOpen),
            "{source}"
        );
        assert!(
            !idle.visual_text.contains('`'),
            "{source} idle visual hides code delimiters"
        );
        assert!(
            !idle.visual_text.contains("(dest)"),
            "{source} idle visual hides link suffix"
        );
    }

    let document = parse_document("[label `code`](dest)");
    let idle = project_document(&document);
    assert_eq!(idle.visual_text, "label code");
    let code_open = document.source().find('`').unwrap();
    let code_close = document.source().rfind('`').unwrap();
    let full_code = typora_core::canonical_range_for_visual_range(&idle, 6, 10).unwrap();
    assert_eq!(full_code, (code_open, code_close + 1));
    let partial_code = typora_core::canonical_range_for_visual_range(&idle, 7, 10).unwrap();
    assert_eq!(partial_code, (code_open + 2, code_close));
    let full_label = typora_core::canonical_range_for_visual_range(&idle, 0, 10).unwrap();
    assert_eq!(full_label, (0, document.source().len()));
    assert_eq!(
        typora_core::canonical_range_for_visual_range(&idle, 5, 7),
        Err(typora_core::ProjectionMapError::HiddenSyntaxOwnership)
    );
}

#[test]
fn adversarial_inline_composition_matrix_is_explicit() {
    let combined = parse_document("[a **b** `c` _d_](dest)");
    let projection = project_document(&combined);
    assert_eq!(projection.visual_text, "a b c d");
    for role in [
        ProjectionRole::StrongContent,
        ProjectionRole::EmphasisContent,
        ProjectionRole::InlineCodeContent,
        ProjectionRole::LinkOpen,
    ] {
        assert!(
            projection.spans.iter().any(|span| span.role == role),
            "missing {role:?}"
        );
    }

    let code_outer = parse_document("`[label](dest)`");
    assert!(!project_document(&code_outer)
        .spans
        .iter()
        .any(|span| span.role == ProjectionRole::LinkOpen));

    let strong_outer = parse_document("**[label](dest)**");
    let strong_projection = project_document(&strong_outer);
    assert!(strong_projection.visual_text.contains("**label**"));
    assert!(!strong_projection
        .spans
        .iter()
        .any(|span| span.role == ProjectionRole::StrongOpen));

    let unmatched = parse_document("[a `b](dest)");
    let unmatched_projection = project_document(&unmatched);
    assert_eq!(unmatched_projection.visual_text, "a `b");
    assert!(!unmatched_projection
        .spans
        .iter()
        .any(|span| span.role == ProjectionRole::InlineCodeOpen));
}

#[test]
fn inline_tokenizer_skeleton_is_source_covering_and_code_atomic() {
    for source in [
        "**bold** and _em_",
        "`[label](dest)` and `**literal**`",
        "[a **b** `c`](dest)",
        "[label][ref]\n\n[ref]: https://example.com",
        "snake_case_word and **unclosed",
    ] {
        let tokens = typora_core::tokenize_inline_lexemes(source);
        assert_eq!(tokens.first().map(|token| token.start), Some(0), "{source}");
        assert_eq!(
            tokens.last().map(|token| token.end),
            Some(source.len()),
            "{source}"
        );
        for pair in tokens.windows(2) {
            assert_eq!(pair[0].end, pair[1].start, "token gap/overlap in {source}");
        }
    }

    let code = typora_core::tokenize_inline_lexemes("`[label](dest)` and `**literal**`");
    assert_eq!(
        code.iter()
            .filter(|token| matches!(token.kind, typora_core::InlineLexemeKind::CodeSpan { .. }))
            .count(),
        2
    );
    assert!(
        !code.iter().any(|token| matches!(
            token.kind,
            typora_core::InlineLexemeKind::BracketOpen
                | typora_core::InlineLexemeKind::DelimiterRun { .. }
        )),
        "code contents must not emit link or delimiter tokens"
    );

    let delimiters = typora_core::tokenize_inline_lexemes("**bold**");
    assert!(matches!(
        delimiters[0].kind,
        typora_core::InlineLexemeKind::DelimiterRun {
            marker: b'*',
            len: 2,
            can_open: true,
            can_close: false
        }
    ));
    assert!(matches!(
        delimiters[2].kind,
        typora_core::InlineLexemeKind::DelimiterRun {
            marker: b'*',
            len: 2,
            can_open: false,
            can_close: true
        }
    ));
}

#[test]
fn inline_shadow_resolver_matches_legacy_on_existing_spec_fixture_lines() {
    let spec_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../spec");
    let mut paths: Vec<_> = fs::read_dir(spec_dir)
        .unwrap()
        .filter_map(|entry| {
            let path = entry.unwrap().path();
            (path.extension().and_then(|extension| extension.to_str()) == Some("md")
                && path.file_name().unwrap() != "README.md")
                .then_some(path)
        })
        .collect();
    paths.sort();
    for path in paths {
        let name = path.file_name().unwrap().to_string_lossy();
        for line in fs::read_to_string(&path)
            .unwrap()
            .lines()
            .filter(|line| !line.trim().is_empty())
        {
            assert_eq!(
                typora_core::shadow_inline_resolution_differences(line),
                Vec::<String>::new(),
                "shadow resolver parity failed for {name}: {line}"
            );
        }
    }
}

#[test]
fn inline_delimiter_resolver_handles_nesting_partial_runs_and_unmatched_deterministically() {
    let nested = typora_core::resolve_inline_pairs("**strong *em* strong**");
    assert!(nested
        .iter()
        .any(|pair| pair.family == typora_core::ResolvedInlineFamily::Strong));
    assert!(nested
        .iter()
        .any(|pair| pair.family == typora_core::ResolvedInlineFamily::Emphasis));

    let reversed = typora_core::resolve_inline_pairs("*em **strong** em*");
    assert_eq!(reversed.len(), 2);
    assert!(reversed
        .iter()
        .any(|pair| pair.family == typora_core::ResolvedInlineFamily::Emphasis));
    assert!(reversed
        .iter()
        .any(|pair| pair.family == typora_core::ResolvedInlineFamily::Strong));

    let unmatched = typora_core::resolve_inline_pairs("**unclosed and **both**");
    assert_eq!(unmatched.len(), 1);
    assert_eq!(
        unmatched[0].family,
        typora_core::ResolvedInlineFamily::Strong
    );
    assert_eq!((unmatched[0].open_start, unmatched[0].close_end), (15, 23));

    let triple = typora_core::resolve_inline_pairs("***both***");
    assert_eq!(triple.len(), 2);
    assert!(triple
        .iter()
        .any(|pair| pair.family == typora_core::ResolvedInlineFamily::Strong));
    assert!(triple
        .iter()
        .any(|pair| pair.family == typora_core::ResolvedInlineFamily::Emphasis));

    let code = typora_core::resolve_inline_pairs("`**not strong**`");
    assert_eq!(code.len(), 1);
    assert_eq!(
        code[0].family,
        typora_core::ResolvedInlineFamily::InlineCode
    );
}

#[test]
fn shadow_nested_projection_is_source_covering_and_delimiter_ownership_is_unique() {
    for source in [
        "**strong *em* strong**",
        "*em **strong** em*",
        "**unclosed and **both**",
        "***both***",
    ] {
        let projection = typora_core::project_inline_shadow(source, None);
        assert_eq!(projection.segments.first().unwrap().canonical_start, 0);
        assert_eq!(
            projection.segments.last().unwrap().canonical_end,
            source.len()
        );
        for pair in projection.segments.windows(2) {
            assert_eq!(
                pair[0].canonical_end, pair[1].canonical_start,
                "canonical gap in {source}"
            );
            assert_eq!(
                pair[0].visual_end, pair[1].visual_start,
                "visual gap in {source}"
            );
        }
        let mut delimiter_ranges: Vec<(usize, usize)> = projection
            .constructs
            .iter()
            .flat_map(|construct| {
                [
                    (construct.open_start, construct.open_end),
                    (construct.close_start, construct.close_end),
                ]
            })
            .collect();
        delimiter_ranges.sort_unstable();
        for pair in delimiter_ranges.windows(2) {
            assert!(
                pair[0].1 <= pair[1].0,
                "delimiter ownership overlap in {source}"
            );
        }
    }
}

#[test]
fn shadow_nested_caret_expands_ancestors_but_not_descendants() {
    let source = "**strong *em* strong**";
    let inner = typora_core::project_inline_shadow(source, Some(10));
    assert_eq!(
        inner.visual_text, source,
        "caret inside nested emphasis expands strong ancestors"
    );

    let outer_only = typora_core::project_inline_shadow(source, Some(3));
    assert_eq!(outer_only.visual_text, "**strong em strong**");
    assert!(outer_only.constructs[0].expanded);
    assert!(!outer_only.constructs[1].expanded);
}

#[test]
fn shadow_nested_hidden_ownership_full_partial_and_crossing_semantics() {
    let source = "**strong *em* strong**";
    let projection = typora_core::project_inline_shadow(source, None);
    assert_eq!(projection.visual_text, "strong em strong");

    let outer = typora_core::shadow_inline_selection_ownership(&projection, 0, 16).unwrap();
    assert_eq!(outer.0, 0);
    assert_eq!(outer.1, source.len());
    assert_eq!(outer.2, vec![0, 1]);

    let inner = typora_core::shadow_inline_selection_ownership(&projection, 7, 9).unwrap();
    assert_eq!(inner.0, 9);
    assert_eq!(inner.1, 13);
    assert_eq!(inner.2, vec![1]);

    let partial = typora_core::shadow_inline_selection_ownership(&projection, 7, 8).unwrap();
    assert_eq!(partial.0, 10);
    assert_eq!(partial.1, 11);
    assert!(partial.2.is_empty());

    let trailing_partial =
        typora_core::shadow_inline_selection_ownership(&projection, 8, 9).unwrap();
    assert_eq!(trailing_partial.0, 11);
    assert_eq!(trailing_partial.1, 12);
    assert!(trailing_partial.2.is_empty());

    assert_eq!(
        typora_core::shadow_inline_selection_ownership(&projection, 6, 8),
        Err(typora_core::ShadowSelectionOwnershipError::CrossesHiddenOwnership)
    );

    let triple = typora_core::project_inline_shadow("***both***", None);
    let full = typora_core::shadow_inline_selection_ownership(&triple, 0, 4).unwrap();
    assert_eq!(full.0, 0);
    assert_eq!(full.1, "***both***".len());
    assert_eq!(full.2, vec![0, 1]);
}

#[test]
fn shadow_effective_projection_comparator_simple_exact_nested_differs() {
    for source in [
        "plain text",
        "**bold**",
        "before **bold** after",
        "_em_",
        "`code **literal**`",
    ] {
        assert_eq!(
            typora_core::shadow_effective_projection_differences(source, None),
            Vec::<String>::new(),
            "simple effective projection parity failed for {source}"
        );
    }
    for source in [
        "**strong *em* strong**",
        "*em **strong** em*",
        "**unclosed and **both**",
        "***both***",
    ] {
        assert!(
            !typora_core::shadow_effective_projection_differences(source, None).is_empty(),
            "nested/adversarial case should remain an explicit effective difference: {source}"
        );
    }
}

#[test]
fn production_capable_projection_representation_uses_priority_role_plus_construct_sidecar() {
    let projection =
        typora_core::project_inline_shadow_as_projection("**strong *em* strong**", None);
    assert_eq!(projection.visual_text, "strong em strong");
    assert_eq!(projection.inline_constructs.len(), 2);
    assert!(projection
        .spans
        .iter()
        .any(|span| span.role == ProjectionRole::StrongContent));
    assert!(projection
        .spans
        .iter()
        .any(|span| span.role == ProjectionRole::EmphasisContent));

    let outer = &projection.inline_constructs[0];
    let inner = &projection.inline_constructs[1];
    assert!(outer.content_start < inner.content_start);
    assert!(inner.content_end < outer.content_end);
    assert_eq!((outer.open_start, outer.close_end), (0, 22));
    assert_eq!((inner.open_start, inner.close_end), (9, 13));

    let triple = typora_core::project_inline_shadow_as_projection("***both***", None);
    assert_eq!(triple.visual_text, "both");
    assert_eq!(triple.inline_constructs.len(), 2);
    let emphasis_content = triple
        .spans
        .iter()
        .filter(|span| span.role == ProjectionRole::EmphasisContent)
        .count();
    let strong_content = triple
        .spans
        .iter()
        .filter(|span| span.role == ProjectionRole::StrongContent)
        .count();
    assert_eq!(
        emphasis_content + strong_content,
        1,
        "priority role remains one role per source-covering span"
    );
}

#[test]
fn simple_shadow_projection_representation_matches_legacy_final_projection() {
    for source in ["**bold**", "_em_", "`code **literal**`"] {
        let legacy_document = parse_document(source);
        let legacy = project_document(&legacy_document);
        let shadow = typora_core::project_inline_shadow_as_projection(source, None);
        let legacy_tuples: Vec<_> = legacy
            .spans
            .iter()
            .map(|span| {
                (
                    span.canonical_start,
                    span.canonical_end,
                    span.visual_start,
                    span.visual_end,
                    span.role,
                    span.visibility,
                )
            })
            .collect();
        let shadow_tuples: Vec<_> = shadow
            .spans
            .iter()
            .map(|span| {
                (
                    span.canonical_start,
                    span.canonical_end,
                    span.visual_start,
                    span.visual_end,
                    span.role,
                    span.visibility,
                )
            })
            .collect();
        assert_eq!(legacy_tuples, shadow_tuples, "{source}");
    }
}

#[test]
fn unicode_delimiter_flanking_matches_reference_oracle_matrix() {
    use typora_core::ResolvedInlineFamily::*;
    let cases: &[(&str, &[typora_core::ResolvedInlineFamily])] = &[
        ("中文**粗体**中文", &[Strong]),
        ("中文_强调_中文", &[]),
        ("中文*强调*中文", &[Emphasis]),
        ("“**粗体**” and “_强调_”", &[Strong, Emphasis]),
        ("😀**bold**😀 and 😀_em_😀", &[Strong, Emphasis]),
        ("e\u{301}**bold**x and e\u{301}_em_x", &[Strong]),
        ("**\u{00a0}bold**", &[]),
        ("**\u{2003}bold**", &[]),
        ("**\u{200b}bold**", &[Strong]),
        ("中文***粗体***中文", &[Emphasis, Strong]),
        ("©**!**©", &[Strong]),
        ("$**!**$", &[Strong]),
        ("😀**!**😀", &[Strong]),
        ("x**!**x", &[]),
    ];
    for (source, expected) in cases {
        let actual: Vec<_> = typora_core::resolve_inline_pairs(source)
            .into_iter()
            .map(|pair| pair.family)
            .collect();
        assert_eq!(
            &actual, expected,
            "unicode flanking mismatch for {source:?}"
        );
    }

    for source in [
        "**bold**",
        "_em_",
        "snake_case_name",
        "before **bold** after",
    ] {
        assert_eq!(
            typora_core::shadow_inline_resolution_differences(source),
            Vec::<String>::new(),
            "ASCII regression in {source}"
        );
    }
}

#[test]
fn unified_direct_link_delimiter_token_stream_matches_cross_boundary_oracle() {
    use typora_core::ResolvedInlineFamily as Family;
    for (source, expected_visual, expected_families) in [
        ("**[label](dest)**", "label", vec![Family::Strong]),
        (
            "*[label **bold**](dest)*",
            "label bold",
            vec![Family::Emphasis, Family::Strong],
        ),
        ("[label **bold**](dest)", "label bold", vec![Family::Strong]),
        (
            "**before [label](dest) after**",
            "before label after",
            vec![Family::Strong],
        ),
        ("**before [label**](dest)", "**before label**", vec![]),
        ("[**label](dest) after**", "**label after**", vec![]),
        ("**[label](dest**", "[label](dest", vec![Family::Strong]),
        (
            "**[label](dest after**",
            "[label](dest after",
            vec![Family::Strong],
        ),
        (
            "`**[label](dest)**` and **[label](dest)**",
            "**[label](dest)** and label",
            vec![Family::InlineCode, Family::Strong],
        ),
        ("中文**[标签](dest)**中文", "中文**标签**中文", vec![]),
        ("[label](**x**)", "label", vec![]),
    ] {
        let projection = typora_core::project_inline_unified_shadow_as_projection(source, None);
        assert_eq!(
            projection.visual_text, expected_visual,
            "visual mismatch for {source}"
        );
        let families: Vec<_> = projection
            .inline_constructs
            .iter()
            .map(|construct| construct.family)
            .collect();
        assert_eq!(
            families, expected_families,
            "construct mismatch for {source}"
        );
    }

    let projection =
        typora_core::project_inline_unified_shadow_as_projection("**[label](dest)**", None);
    let strong = &projection.inline_constructs[0];
    assert_eq!((strong.open_start, strong.close_end), (0, 17));
    assert_eq!((strong.content_start, strong.content_end), (2, 15));
    assert_eq!(
        &projection.visual_text[strong.content_visual_start..strong.content_visual_end],
        "label"
    );
}

#[test]
fn document_level_softbreak_inline_constructs_and_inverse_matrix() {
    let source = "**a\nb**";
    let document = parse_document(source);
    let projection = typora_core::project_document_explicit_shadow(&document, None);
    assert_eq!(projection.visual_text, "a\nb");
    assert_eq!(projection.inline_constructs.len(), 1);
    let strong = &projection.inline_constructs[0];
    assert_eq!(strong.family, typora_core::ResolvedInlineFamily::Strong);
    assert_eq!((strong.open_start, strong.close_end), (0, 7));
    assert_eq!((strong.content_start, strong.content_end), (2, 5));
    assert!(projection.spans.iter().any(|span| {
        span.role == ProjectionRole::LineEnding
            && span.canonical_start == 3
            && span.canonical_end == 4
    }));
    assert!(projection
        .inline_constructs
        .iter()
        .all(|construct| construct.content_visual_end <= projection.visual_text.len()));
    assert!(projection
        .spans
        .windows(2)
        .all(|pair| pair[0].canonical_end == pair[1].canonical_start));
    assert_eq!(projection.spans.first().unwrap().canonical_start, 0);
    assert_eq!(projection.spans.last().unwrap().canonical_end, source.len());

    let trailing = parse_document("**a\nb**\n");
    let trailing_projection = typora_core::project_document_explicit_shadow(&trailing, None);
    assert!(trailing_projection
        .spans
        .windows(2)
        .all(|pair| pair[0].canonical_end == pair[1].canonical_start));
    assert_eq!(
        trailing_projection.spans.last().unwrap().canonical_end,
        trailing.source().len()
    );

    let three_line = parse_document("**a\nb\nc**");
    let three_projection = typora_core::project_document_explicit_shadow(&three_line, None);
    assert_eq!(three_projection.visual_text, "a\nb\nc");
    assert_eq!(three_projection.inline_constructs.len(), 1);
    assert_eq!(
        three_projection
            .spans
            .iter()
            .filter(|span| span.role == ProjectionRole::LineEnding)
            .count(),
        2
    );

    let owned = typora_core::document_shadow_selection_ownership(
        &projection,
        strong.content_visual_start,
        strong.content_visual_end,
    )
    .unwrap();
    assert_eq!((owned.0, owned.1), (strong.open_start, strong.close_end));
    let mut edited = parse_document(source);
    let transaction = apply_edit(&mut edited, &Edit::delete(owned.0, owned.1)).unwrap();
    assert_eq!(edited.source(), "");
    apply_edit(&mut edited, &transaction.inverse).unwrap();
    assert_eq!(edited.source(), source);
}

#[test]
fn document_level_softbreak_link_code_unicode_and_boundaries() {
    for (source, expected_visual, expected_families) in [
        ("[a\nb](dest)", "a\nb", vec![]),
        (
            "`a\nb`",
            "a\nb",
            vec![typora_core::ResolvedInlineFamily::InlineCode],
        ),
        (
            "中文**粗\n体**中文",
            "中文粗\n体中文",
            vec![typora_core::ResolvedInlineFamily::Strong],
        ),
        (
            "**a  \nb**",
            "a  \nb",
            vec![typora_core::ResolvedInlineFamily::Strong],
        ),
        ("**a\n\nb**", "**a\n\nb**", vec![]),
        (
            "> **a\n> b**",
            "> a\n> b",
            vec![typora_core::ResolvedInlineFamily::Strong],
        ),
    ] {
        let document = parse_document(source);
        let projection = typora_core::project_document_explicit_shadow(&document, None);
        assert_eq!(
            projection.visual_text, expected_visual,
            "visual mismatch for {source:?}"
        );
        let families: Vec<_> = projection
            .inline_constructs
            .iter()
            .map(|construct| construct.family)
            .collect();
        assert_eq!(
            families, expected_families,
            "construct mismatch for {source:?}"
        );
    }

    let crlf = parse_document("**a\r\nb**");
    let projection = typora_core::project_document_explicit_shadow(&crlf, None);
    assert_eq!(projection.visual_text, "a\r\nb");
    assert!(projection.spans.iter().any(|span| {
        span.role == ProjectionRole::LineEnding
            && span.canonical_start == 3
            && span.canonical_end == 5
    }));
}

#[test]
fn document_level_container_inline_ranges_matrix() {
    use typora_core::ResolvedInlineFamily as Family;
    for (source, expected_visual, expected_families) in [
        ("> **a\n> b**", "> a\n> b", vec![Family::Strong]),
        ("> > **a\n> > b**", "> > a\n> > b", vec![Family::Strong]),
        ("- **a\n  b**", "- a\n  b", vec![Family::Strong]),
        ("> **a\nb**", "> a\nb", vec![Family::Strong]),
        ("> **a\n>\n> b**", "> **a\n>\n> b**", vec![]),
        ("> **a\r\n> b**", "> a\r\n> b", vec![Family::Strong]),
    ] {
        let document = parse_document(source);
        let projection = typora_core::project_document_explicit_shadow(&document, None);
        assert_eq!(
            projection.visual_text, expected_visual,
            "visual mismatch for {source:?}"
        );
        let families: Vec<_> = projection
            .inline_constructs
            .iter()
            .map(|construct| construct.family)
            .collect();
        assert_eq!(
            families, expected_families,
            "construct mismatch for {source:?}"
        );
        assert!(projection
            .spans
            .windows(2)
            .all(|pair| pair[0].canonical_end == pair[1].canonical_start));
        assert!(projection
            .spans
            .iter()
            .filter(|span| span.role == ProjectionRole::BlockMarker)
            .all(|span| span.visibility == ProjectionVisibility::Visible));
    }
}

#[test]
fn document_level_container_ownership_fail_closed_and_lazy_inverse() {
    let quoted = parse_document("> **a\n> b**");
    let quoted_projection = typora_core::project_document_explicit_shadow(&quoted, None);
    let strong = &quoted_projection.inline_constructs[0];
    assert_eq!(
        typora_core::document_shadow_selection_ownership(
            &quoted_projection,
            strong.content_visual_start,
            strong.content_visual_end,
        ),
        Err(typora_core::ShadowSelectionOwnershipError::CrossesHiddenOwnership)
    );

    let segmented = typora_core::document_shadow_segmented_selection_ownership(
        &quoted_projection,
        strong.content_visual_start,
        strong.content_visual_end,
    )
    .unwrap();
    assert_eq!(segmented.0, vec![(2, 6), (8, 11)]);
    let mut segmented_edit = parse_document("> **a\n> b**");
    let mut inverses = Vec::new();
    for (start, end) in segmented.0.iter().rev() {
        let transaction = apply_edit(&mut segmented_edit, &Edit::delete(*start, *end)).unwrap();
        inverses.push(transaction.inverse);
    }
    assert_eq!(segmented_edit.source(), "> > ");
    for inverse in inverses.iter().rev() {
        apply_edit(&mut segmented_edit, inverse).unwrap();
    }
    assert_eq!(segmented_edit.source(), "> **a\n> b**");

    let lazy_source = "> **a\nb**";
    let lazy = parse_document(lazy_source);
    let lazy_projection = typora_core::project_document_explicit_shadow(&lazy, None);
    let lazy_strong = &lazy_projection.inline_constructs[0];
    let owned = typora_core::document_shadow_selection_ownership(
        &lazy_projection,
        lazy_strong.content_visual_start,
        lazy_strong.content_visual_end,
    )
    .unwrap();
    assert_eq!(
        (owned.0, owned.1),
        (lazy_strong.open_start, lazy_strong.close_end)
    );
    let mut edited = parse_document(lazy_source);
    let transaction = apply_edit(&mut edited, &Edit::delete(owned.0, owned.1)).unwrap();
    assert_eq!(edited.source(), "> ");
    apply_edit(&mut edited, &transaction.inverse).unwrap();
    assert_eq!(edited.source(), lazy_source);
}

#[test]
fn document_level_segmented_ownership_model_matrix() {
    for (source, expected_holes, expected_residual) in [
        ("> **a\n> b**", 1, "> > "),
        ("> > **a\n> > b**", 2, "> > > > "),
        ("- **a\n  b**", 1, "-   "),
        ("> **a\nb**", 0, "> "),
        ("> **a\r\n> b**", 1, "> > "),
    ] {
        let document = parse_document(source);
        let projection = typora_core::project_document_explicit_shadow(&document, None);
        let construct = &projection.inline_constructs[0];
        let model = typora_core::document_shadow_segmented_selection_ownership_model(
            &projection,
            construct.content_visual_start,
            construct.content_visual_end,
        )
        .unwrap();
        assert_eq!(model.constructs.len(), 1);
        let segmented = &model.constructs[0];
        assert_eq!(
            segmented.container_marker_holes.len(),
            expected_holes,
            "holes for {source:?}"
        );
        assert!(
            !segmented.line_ending_ranges.is_empty(),
            "line endings for {source:?}"
        );
        for (start, end) in &model.canonical_ranges {
            assert!(projection.spans.iter().all(|span| {
                span.role != ProjectionRole::BlockMarker
                    || *end <= span.canonical_start
                    || *start >= span.canonical_end
            }));
        }

        let mut edited = parse_document(source);
        let mut inverses = Vec::new();
        for (start, end) in model.canonical_ranges.iter().rev() {
            let transaction = apply_edit(&mut edited, &Edit::delete(*start, *end)).unwrap();
            inverses.push(transaction.inverse);
        }
        assert_eq!(edited.source(), expected_residual);
        for inverse in inverses.iter().rev() {
            apply_edit(&mut edited, inverse).unwrap();
        }
        assert_eq!(edited.source(), source);
    }

    let source = "> **a\n> b**";
    let document = parse_document(source);
    let projection = typora_core::project_document_explicit_shadow(&document, None);
    let construct = &projection.inline_constructs[0];
    let partial = typora_core::document_shadow_segmented_selection_ownership_model(
        &projection,
        construct.content_visual_start,
        construct.content_visual_start + 1,
    )
    .unwrap();
    assert_eq!(partial.canonical_ranges, vec![(4, 5)]);
    assert!(partial.constructs.is_empty());
    let crossing = typora_core::document_shadow_segmented_selection_ownership_model(
        &projection,
        1,
        construct.content_visual_start + 1,
    );
    assert_eq!(
        crossing,
        Err(typora_core::ShadowSelectionOwnershipError::CrossesHiddenOwnership)
    );
}

#[test]
fn segmented_delete_transaction_orders_inverse_metadata() {
    let source = "> **a\n> b**";
    let document = parse_document(source);
    let projection = typora_core::project_document_explicit_shadow(&document, None);
    let construct = &projection.inline_constructs[0];
    let model = typora_core::document_shadow_segmented_selection_ownership_model(
        &projection,
        construct.content_visual_start,
        construct.content_visual_end,
    )
    .unwrap();
    let mut edited = parse_document(source);
    let transaction =
        typora_core::apply_segmented_delete(&mut edited, &model.canonical_ranges).unwrap();
    assert_eq!(edited.source(), "> > ");
    assert_eq!(transaction.edits.len(), model.canonical_ranges.len());
    typora_core::undo_segmented_delete(&mut edited, &transaction).unwrap();
    assert_eq!(edited.source(), source);
    assert!(typora_core::apply_segmented_delete(&mut edited, &[(2, 8), (4, 5)]).is_err());
}

#[test]
fn document_level_unified_cross_link_sidecar_and_inverse_matrix() {
    let source = "x **[label](dest)** z";
    let document = parse_document(source);
    let projection = typora_core::project_document_explicit_shadow(&document, None);
    assert_eq!(projection.visual_text, "x label z");
    assert_eq!(projection.inline_constructs.len(), 1);
    let strong = &projection.inline_constructs[0];
    assert_eq!((strong.open_start, strong.close_end), (2, 19));
    assert_eq!(
        &projection.visual_text[strong.content_visual_start..strong.content_visual_end],
        "label"
    );
    let owned = typora_core::document_shadow_selection_ownership(
        &projection,
        strong.content_visual_start,
        strong.content_visual_end,
    )
    .unwrap();
    assert_eq!((owned.0, owned.1), (strong.open_start, strong.close_end));
    let expanded = typora_core::project_document_explicit_shadow(&document, Some(7));
    assert_eq!(expanded.visual_text, source);
    let expanded_strong = &expanded.inline_constructs[0];
    assert_eq!(
        (
            expanded_strong.content_visual_start,
            expanded_strong.content_visual_end
        ),
        (expanded_strong.content_start, expanded_strong.content_end)
    );
    assert_eq!(
        &expanded.visual_text
            [expanded_strong.content_visual_start..expanded_strong.content_visual_end],
        "[label](dest)"
    );

    let mut edited = parse_document(source);
    let transaction = apply_edit(&mut edited, &Edit::delete(owned.0, owned.1)).unwrap();
    assert_eq!(edited.source(), "x  z");
    apply_edit(&mut edited, &transaction.inverse).unwrap();
    assert_eq!(edited.source(), source);
}

#[test]
fn document_aware_explicit_shadow_matches_legacy_on_simple_inline_documents() {
    for source in [
        "hello **bold**",
        "# hello **bold**",
        "- item with **bold** and _em_",
        "> quote `code **literal**`",
        "before [label](https://example.com) after",
        "[a **b** `c` _d_](dest)",
        "`[label](dest)` and `**literal**`",
        "[[x](y)](z)",
    ] {
        let document = parse_document(source);
        assert_eq!(
            typora_core::document_explicit_shadow_differences(&document, None),
            Vec::<String>::new(),
            "document shadow parity failed for {source}"
        );
    }
}

#[test]
fn document_aware_explicit_shadow_keeps_global_offsets_and_marks_intentional_diffs() {
    let source = "# head

**strong *em* strong**
中文_强调_中文
";
    let document = parse_document(source);
    let legacy = project_document(&document);
    let shadow = typora_core::project_document_explicit_shadow(&document, None);
    assert!(shadow
        .spans
        .iter()
        .all(|span| span.canonical_end <= source.len()));
    assert!(shadow
        .spans
        .windows(2)
        .all(|pair| pair[0].canonical_end == pair[1].canonical_start));
    assert_ne!(legacy.visual_text, shadow.visual_text);
    assert!(!typora_core::document_explicit_shadow_differences(&document, None).is_empty());
}

#[test]
fn document_level_shadow_sidecar_uses_global_canonical_and_visual_offsets() {
    let source = "# h

**strong *em* strong**
";
    let base = source.find("**strong").unwrap();
    let document = parse_document(source);
    let projection = typora_core::project_document_explicit_shadow(&document, None);
    assert_eq!(projection.inline_constructs.len(), 2);
    let outer = &projection.inline_constructs[0];
    let inner = &projection.inline_constructs[1];
    assert_eq!((outer.open_start, outer.close_end), (base, base + 22));
    assert_eq!((inner.open_start, inner.close_end), (base + 9, base + 13));
    assert_eq!(
        &projection.visual_text[outer.content_visual_start..outer.content_visual_end],
        "strong em strong"
    );
    assert_eq!(
        &projection.visual_text[inner.content_visual_start..inner.content_visual_end],
        "em"
    );
    assert!(projection.inline_constructs.iter().all(|construct| {
        construct.open_visual_end <= projection.visual_text.len()
            && construct.close_visual_end <= projection.visual_text.len()
    }));
    assert!(!outer.expanded);
    assert!(!inner.expanded);

    let caret = base + 10;
    let expanded = typora_core::project_document_explicit_shadow(&document, Some(caret));
    assert!(expanded
        .inline_constructs
        .iter()
        .all(|construct| construct.expanded));
    let expanded_outer = &expanded.inline_constructs[0];
    assert_eq!(
        &expanded.visual_text
            [expanded_outer.content_visual_start..expanded_outer.content_visual_end],
        "strong *em* strong"
    );
}

#[test]
fn document_level_shadow_sidecar_covers_link_label_nested_constructs() {
    let source = "x [a **b** `c` _d_](dest) z";
    let document = parse_document(source);
    let projection = typora_core::project_document_explicit_shadow(&document, None);
    assert_eq!(projection.inline_constructs.len(), 3);
    for (family, needle) in [
        (typora_core::ResolvedInlineFamily::Strong, "**b**"),
        (typora_core::ResolvedInlineFamily::InlineCode, "`c`"),
        (typora_core::ResolvedInlineFamily::Emphasis, "_d_"),
    ] {
        let start = source.find(needle).unwrap();
        assert!(
            projection.inline_constructs.iter().any(|construct| {
                construct.family == family
                    && construct.open_start == start
                    && construct.close_end == start + needle.len()
            }),
            "missing {family:?} sidecar for {needle}"
        );
    }
}

#[test]
fn document_level_shadow_nested_ownership_and_inverse_matrix() {
    let source = "# h

**strong *em* strong**
";
    let document = parse_document(source);
    let projection = typora_core::project_document_explicit_shadow(&document, None);
    let outer = projection.inline_constructs[0].clone();
    let inner = projection.inline_constructs[1].clone();

    let full_outer = typora_core::document_shadow_selection_ownership(
        &projection,
        outer.content_visual_start,
        outer.content_visual_end,
    )
    .unwrap();
    assert_eq!(
        (full_outer.0, full_outer.1),
        (outer.open_start, outer.close_end)
    );
    assert_eq!(full_outer.2, vec![0, 1]);

    let full_inner = typora_core::document_shadow_selection_ownership(
        &projection,
        inner.content_visual_start,
        inner.content_visual_end,
    )
    .unwrap();
    assert_eq!(
        (full_inner.0, full_inner.1),
        (inner.open_start, inner.close_end)
    );
    assert_eq!(full_inner.2, vec![1]);

    let partial_inner = typora_core::document_shadow_selection_ownership(
        &projection,
        inner.content_visual_start,
        inner.content_visual_start + 1,
    )
    .unwrap();
    assert_eq!(partial_inner.0, inner.content_start);
    assert_eq!(partial_inner.1, inner.content_start + 1);
    assert!(partial_inner.2.is_empty());

    assert_eq!(
        typora_core::document_shadow_selection_ownership(
            &projection,
            inner.content_visual_start - 1,
            inner.content_visual_start + 1,
        ),
        Err(typora_core::ShadowSelectionOwnershipError::CrossesHiddenOwnership)
    );

    let mut edited = parse_document(source);
    let transaction = apply_edit(&mut edited, &Edit::delete(full_outer.0, full_outer.1)).unwrap();
    assert!(!edited.source().contains("**strong"));
    apply_edit(&mut edited, &transaction.inverse).unwrap();
    assert_eq!(edited.source(), source);
}

#[test]
fn document_level_shadow_expanded_state_ownership_matrix() {
    let source = "# h

**strong *em* strong**
";
    let base = source.find("**strong").unwrap();
    let inner_caret = base + 10;
    let document = parse_document(source);
    let idle = typora_core::project_document_explicit_shadow(&document, None);
    let expanded = typora_core::project_document_explicit_shadow(&document, Some(inner_caret));
    let idle_inner = idle.inline_constructs[1].clone();
    let expanded_inner = expanded.inline_constructs[1].clone();

    assert!(idle_inner.content_visual_start < expanded_inner.content_visual_start);
    let idle_owned = typora_core::document_shadow_selection_ownership(
        &idle,
        idle_inner.content_visual_start,
        idle_inner.content_visual_end,
    )
    .unwrap();
    let expanded_owned = typora_core::document_shadow_selection_ownership(
        &expanded,
        expanded_inner.content_visual_start,
        expanded_inner.content_visual_end,
    )
    .unwrap();
    assert_eq!(
        (idle_owned.0, idle_owned.1),
        (expanded_owned.0, expanded_owned.1)
    );
    assert_eq!(
        (expanded_owned.0, expanded_owned.1),
        (expanded_inner.open_start, expanded_inner.close_end)
    );

    let delimiter_owned = typora_core::document_shadow_selection_ownership(
        &expanded,
        expanded_inner.open_visual_start,
        expanded_inner.open_visual_end,
    )
    .unwrap();
    assert_eq!(
        (delimiter_owned.0, delimiter_owned.1),
        (expanded_inner.open_start, expanded_inner.open_end)
    );
    assert!(delimiter_owned.2.is_empty());

    let outside_caret = typora_core::project_document_explicit_shadow(&document, Some(0));
    assert!(outside_caret
        .inline_constructs
        .iter()
        .all(|construct| !construct.expanded));
    assert_eq!(
        outside_caret.inline_constructs[1].content_visual_start,
        idle_inner.content_visual_start
    );

    let mut edited = parse_document(source);
    let transaction = apply_edit(
        &mut edited,
        &Edit::delete(expanded_owned.0, expanded_owned.1),
    )
    .unwrap();
    assert!(!edited.source().contains("*em*"));
    apply_edit(&mut edited, &transaction.inverse).unwrap();
    assert_eq!(edited.source(), source);
}

#[test]
fn document_level_shadow_link_label_ownership_and_inverse_matrix() {
    let source = "x [a **b** `c`](dest) z";
    let document = parse_document(source);
    let projection = typora_core::project_document_explicit_shadow(&document, None);
    let strong = projection
        .inline_constructs
        .iter()
        .find(|construct| construct.family == typora_core::ResolvedInlineFamily::Strong)
        .unwrap();
    let owned = typora_core::document_shadow_selection_ownership(
        &projection,
        strong.content_visual_start,
        strong.content_visual_end,
    )
    .unwrap();
    assert_eq!((owned.0, owned.1), (strong.open_start, strong.close_end));
    assert_eq!(&source[owned.0..owned.1], "**b**");

    let mut edited = parse_document(source);
    let transaction = apply_edit(&mut edited, &Edit::delete(owned.0, owned.1)).unwrap();
    assert!(edited.source().contains("[a  `c`](dest)"));
    apply_edit(&mut edited, &transaction.inverse).unwrap();
    assert_eq!(edited.source(), source);
}

#[test]
fn list_container_state_handles_nested_sibling_continuation_blank_and_termination() {
    let document = assert_roundtrip("container-list-continuation.md");
    let list_depths: Vec<usize> = document
        .blocks()
        .iter()
        .filter(|block| block.kind == BlockKind::UnorderedListItem)
        .map(|block| block.depth)
        .collect();
    assert_eq!(list_depths, vec![0, 1, 0, 0]);
    assert_eq!(document.blocks().last().unwrap().kind, BlockKind::Paragraph);
    assert!(
        document.containers().iter().any(|container| {
            container.kind == typora_core::ContainerKind::UnorderedList
                && container.depth == 0
                && container.line_start == 0
                && container.line_end == 5
        }),
        "loose blank continuation remains inside depth-zero list container"
    );
    assert!(
        document.containers().iter().any(|container| {
            container.kind == typora_core::ContainerKind::UnorderedList
                && container.depth == 1
                && container.line_start == 1
                && container.line_end == 1
        }),
        "de-nesting closes nested container before the sibling"
    );
}

#[test]
fn list_indentation_context_distinguishes_rootless_code_nested_item_and_continuation() {
    let rootless = parse_document("    - item");
    assert_eq!(rootless.blocks()[0].kind, BlockKind::IndentedCode);

    let nested = parse_document("- parent\n    - child\n");
    assert_eq!(nested.blocks()[1].kind, BlockKind::UnorderedListItem);
    assert_eq!(nested.blocks()[1].depth, 1);

    let continuation = parse_document("- parent\n\n    continuation\n");
    assert_eq!(continuation.blocks().len(), 2);
    assert_eq!(continuation.blocks()[0].kind, BlockKind::UnorderedListItem);
    assert_eq!(continuation.blocks()[1].kind, BlockKind::Paragraph);
    assert_eq!(continuation.blocks()[1].depth, 0);
}

#[test]
fn quote_container_state_handles_lazy_nesting_blank_and_interruptions() {
    let document = assert_roundtrip("container-quote-continuation.md");
    let kinds: Vec<(BlockKind, usize)> = document
        .blocks()
        .iter()
        .map(|block| (block.kind.clone(), block.depth))
        .collect();
    assert_eq!(
        kinds,
        vec![
            (BlockKind::Quote, 0),
            (BlockKind::Quote, 1),
            (BlockKind::Paragraph, 1),
            (BlockKind::AtxHeading { level: 1 }, 0),
            (BlockKind::Quote, 0),
            (BlockKind::Paragraph, 0),
            (BlockKind::Paragraph, 0),
        ]
    );
    assert!(document.containers().iter().any(|container| {
        container.kind == typora_core::ContainerKind::Quote
            && container.depth == 1
            && container.line_start == 1
            && container.line_end == 2
    }));
    assert!(document.containers().iter().any(|container| {
        container.kind == typora_core::ContainerKind::Quote
            && container.depth == 0
            && container.line_start == 4
            && container.line_end == 5
    }));
}

#[test]
fn mixed_container_minimal_slice_has_explicit_chain_and_marker_ownership() {
    let document = assert_roundtrip("container-mixed.md");
    assert_eq!(document.blocks()[0].kind, BlockKind::UnorderedListItem);
    assert_eq!(document.blocks()[2].kind, BlockKind::Quote);
    assert_eq!(document.blocks()[3].kind, BlockKind::UnorderedListItem);
    assert!(document.containers().iter().any(|container| {
        container.kind == typora_core::ContainerKind::Quote
            && container.depth == 0
            && container.line_start == 0
    }));
    assert!(document.containers().iter().any(|container| {
        container.kind == typora_core::ContainerKind::UnorderedList
            && container.depth == 0
            && container.line_start == 0
    }));
    let projection = project_document(&document);
    assert!(projection.visual_text.contains("> - item"));
    assert!(projection.visual_text.contains("- > quote"));
}

#[test]
fn quote_interruption_matrix_covers_list_fence_and_math() {
    for (source, expected) in [
        ("> quote\n- item\n", BlockKind::UnorderedListItem),
        (
            "> quote\n```\nx\n```\n",
            BlockKind::FencedCode { marker: '`' },
        ),
        ("> quote\n$$\nx\n$$\n", BlockKind::MathBlock),
    ] {
        let document = parse_document(source);
        assert_eq!(document.blocks().last().unwrap().kind, expected);
        assert_eq!(document.blocks()[0].kind, BlockKind::Quote);
    }
}

#[test]
fn quote_marker_partial_deletion_rescans_and_inverse_restores() {
    let mut document = parse_document("> quote\n");
    let transaction = apply_edit(&mut document, &Edit::delete(0, 1)).unwrap();
    assert_eq!(document.source(), " quote\n");
    assert_eq!(document.blocks()[0].kind, BlockKind::Paragraph);
    assert!(document.containers().is_empty());
    apply_edit(&mut document, &transaction.inverse).unwrap();
    assert_eq!(document.source(), "> quote\n");
    assert_eq!(document.blocks()[0].kind, BlockKind::Quote);
}

#[test]
fn ordered_list_container_state_handles_nested_sibling_blank_and_termination() {
    let document = assert_roundtrip("container-ordered-list.md");
    let ordered_depths: Vec<usize> = document
        .blocks()
        .iter()
        .filter(|block| block.kind == BlockKind::OrderedListItem)
        .map(|block| block.depth)
        .collect();
    assert_eq!(ordered_depths, vec![0, 1, 0, 0]);
    assert!(document
        .blocks()
        .iter()
        .any(|block| block.kind == BlockKind::Paragraph && block.depth == 0));
    assert_eq!(document.blocks().last().unwrap().kind, BlockKind::Paragraph);
    assert!(document.containers().iter().any(|container| {
        container.kind == typora_core::ContainerKind::OrderedList
            && container.depth == 0
            && container.line_start == 0
            && container.line_end == 5
    }));
    assert!(document.containers().iter().any(|container| {
        container.kind == typora_core::ContainerKind::OrderedList
            && container.depth == 1
            && container.line_start == 1
            && container.line_end == 1
    }));
}

#[test]
fn ordered_marker_grammar_is_positive_decimal_dot_and_rootless_indent_stays_code() {
    for source in ["01. bad\n", "1) bad\n", "0. bad\n", "-1. bad\n"] {
        let document = parse_document(source);
        assert_eq!(
            document.blocks()[0].kind,
            BlockKind::Paragraph,
            "{source:?}"
        );
    }
    let rootless = parse_document("    1. item\n");
    assert_eq!(rootless.blocks()[0].kind, BlockKind::IndentedCode);
}

#[test]
fn ordered_and_unordered_lists_mix_by_explicit_nesting_not_fake_chains() {
    let document = assert_roundtrip("container-ordered-unordered-mixed.md");
    let kinds: Vec<BlockKind> = document
        .blocks()
        .iter()
        .map(|block| block.kind.clone())
        .collect();
    assert_eq!(
        kinds,
        vec![
            BlockKind::UnorderedListItem,
            BlockKind::OrderedListItem,
            BlockKind::UnorderedListItem,
            BlockKind::OrderedListItem,
            BlockKind::UnorderedListItem,
            BlockKind::OrderedListItem,
            BlockKind::UnorderedListItem,
            BlockKind::OrderedListItem,
        ]
    );
    assert_eq!(document.blocks()[1].depth, 1);
    assert_eq!(document.blocks()[4].depth, 1);
    assert!(document.containers().iter().any(|container| {
        container.kind == typora_core::ContainerKind::OrderedList && container.depth == 1
    }));
    assert!(document.containers().iter().any(|container| {
        container.kind == typora_core::ContainerKind::UnorderedList && container.depth == 1
    }));
}

#[test]
fn ordered_continuation_indent_uses_marker_width() {
    let narrow = parse_document("1. a\n   continuation\n");
    assert_eq!(narrow.blocks()[1].kind, BlockKind::Paragraph);
    assert_eq!(narrow.blocks()[1].depth, 0);

    let wide = parse_document("12. a\n    continuation\n");
    assert_eq!(wide.blocks()[1].kind, BlockKind::Paragraph);
    assert_eq!(wide.blocks()[1].depth, 0);

    let under_indented = parse_document("12. a\n   not continuation\n");
    assert_eq!(under_indented.blocks()[1].kind, BlockKind::Paragraph);
    assert!(under_indented.containers().iter().all(|container| {
        container.kind == typora_core::ContainerKind::OrderedList && container.line_end == 0
    }));
}

#[test]
fn ordered_marker_is_visible_block_marker_and_partial_deletion_inverse_is_exact() {
    let mut document = parse_document("1. item\n");
    let projection = project_document(&document);
    let marker = projection
        .spans
        .iter()
        .find(|span| span.role == ProjectionRole::BlockMarker)
        .unwrap();
    assert_eq!(
        &document.source()[marker.canonical_start..marker.canonical_end],
        "1. "
    );
    assert_eq!(marker.visibility, ProjectionVisibility::Visible);
    assert!(projection.visual_text.starts_with("1. item"));

    let transaction = apply_edit(&mut document, &Edit::delete(1, 2)).unwrap();
    assert_eq!(document.source(), "1 item\n");
    assert_eq!(document.blocks()[0].kind, BlockKind::Paragraph);
    apply_edit(&mut document, &transaction.inverse).unwrap();
    assert_eq!(document.source(), "1. item\n");
    assert_eq!(document.blocks()[0].kind, BlockKind::OrderedListItem);
}

#[test]
fn ordered_scanner_preserves_numbers_without_auto_renumbering() {
    let mut document = parse_document("1. one\n2. two\n");
    apply_edit(&mut document, &Edit::delete(0, "1. one\n".len())).unwrap();
    assert_eq!(document.source(), "2. two\n");
    assert_eq!(document.blocks()[0].kind, BlockKind::OrderedListItem);
}

#[test]
fn ordered_list_participates_in_minimal_quote_mixed_prefixes() {
    let list_in_quote = parse_document("> 1. item\n");
    assert_eq!(list_in_quote.blocks()[0].kind, BlockKind::OrderedListItem);
    assert!(list_in_quote.containers().iter().any(|container| {
        container.kind == typora_core::ContainerKind::Quote && container.depth == 0
    }));
    assert!(list_in_quote.containers().iter().any(|container| {
        container.kind == typora_core::ContainerKind::OrderedList && container.depth == 0
    }));

    let quote_in_list = parse_document("1. > quote\n");
    assert_eq!(quote_in_list.blocks()[0].kind, BlockKind::Quote);
    assert!(quote_in_list.containers().iter().any(|container| {
        container.kind == typora_core::ContainerKind::OrderedList && container.depth == 0
    }));
    assert!(quote_in_list.containers().iter().any(|container| {
        container.kind == typora_core::ContainerKind::Quote && container.depth == 0
    }));
}

#[test]
fn yaml_front_matter_is_document_start_raw_block_and_preserves_bytes() {
    let document = assert_roundtrip("yaml-front-matter.md");
    assert_eq!(document.blocks()[0].kind, BlockKind::YamlFrontMatter);
    assert_eq!(document.blocks()[0].line_start, 0);
    assert_eq!(document.blocks()[0].line_end, 4);
    assert_eq!(
        document.blocks()[1].kind,
        BlockKind::AtxHeading { level: 1 }
    );

    let projection = project_document(&document);
    assert_eq!(projection.visual_text, document.source());
    assert!(projection.spans.iter().any(|span| {
        span.role == ProjectionRole::BlockMarker
            && &document.source()[span.canonical_start..span.canonical_end] == "---  "
    }));
    assert!(projection.spans.iter().any(|span| {
        span.role == ProjectionRole::BlockMarker
            && &document.source()[span.canonical_start..span.canonical_end] == "---\t"
    }));
    assert!(
        projection.spans.iter().all(|span| !matches!(
            span.role,
            ProjectionRole::StrongOpen
                | ProjectionRole::StrongContent
                | ProjectionRole::StrongClose
        )),
        "front matter content must remain literal"
    );
}

#[test]
fn yaml_front_matter_requires_document_byte_zero() {
    for source in [
        "# Heading\n---\ntitle: no\n---\n",
        "  ---\ntitle: no\n---\n",
        "- item\n  ---\n",
    ] {
        let document = parse_document(source);
        assert!(document
            .blocks()
            .iter()
            .all(|block| block.kind != BlockKind::YamlFrontMatter));
    }
}

#[test]
fn yaml_front_matter_empty_unclosed_and_closing_variant_matrix() {
    let empty = parse_document("---\n---\n# after\n");
    assert_eq!(empty.blocks()[0].kind, BlockKind::YamlFrontMatter);
    assert_eq!(empty.blocks()[0].line_end, 1);
    assert_eq!(empty.blocks()[1].kind, BlockKind::AtxHeading { level: 1 });

    let unclosed = parse_document("---\ntitle: x\n# not a heading\n");
    assert_eq!(unclosed.blocks().len(), 1);
    assert_eq!(unclosed.blocks()[0].kind, BlockKind::YamlFrontMatter);
    assert_eq!(unclosed.blocks()[0].line_end, 2);

    let dots_do_not_close = parse_document("---\na\n...\n---\n# after\n");
    assert_eq!(
        dots_do_not_close.blocks()[0].kind,
        BlockKind::YamlFrontMatter
    );
    assert_eq!(dots_do_not_close.blocks()[0].line_end, 3);
    assert_eq!(
        dots_do_not_close.blocks()[1].kind,
        BlockKind::AtxHeading { level: 1 }
    );
}

#[test]
fn yaml_front_matter_delimiter_edits_rescan_and_inverse_restores() {
    let mut document = parse_document("---\ntitle: x\n---\n# after\n");
    let opening_len = "---\n".len();
    let transaction = apply_edit(&mut document, &Edit::delete(0, opening_len)).unwrap();
    assert!(document
        .blocks()
        .iter()
        .all(|block| block.kind != BlockKind::YamlFrontMatter));
    apply_edit(&mut document, &transaction.inverse).unwrap();
    assert_eq!(document.source(), "---\ntitle: x\n---\n# after\n");
    assert_eq!(document.blocks()[0].kind, BlockKind::YamlFrontMatter);

    let closing_start = document.source().find("---\n# after").unwrap();
    let transaction = apply_edit(
        &mut document,
        &Edit::delete(closing_start, closing_start + 4),
    )
    .unwrap();
    assert_eq!(document.blocks().len(), 1);
    assert_eq!(document.blocks()[0].kind, BlockKind::YamlFrontMatter);
    apply_edit(&mut document, &transaction.inverse).unwrap();
    assert_eq!(document.source(), "---\ntitle: x\n---\n# after\n");
}

#[test]
fn yaml_shaped_lines_inside_code_stay_literal() {
    for source in ["```\n---\ntitle: x\n---\n```\n", "    ---\n    title: x\n"] {
        let document = parse_document(source);
        assert!(document
            .blocks()
            .iter()
            .all(|block| block.kind != BlockKind::YamlFrontMatter));
    }
}

#[test]
fn gfm_table_outer_pipes_scan_as_multiline_raw_owned_block() {
    let document = assert_roundtrip("table-gfm.md");
    assert_eq!(document.blocks()[0].kind, BlockKind::Table);
    assert_eq!(document.blocks()[0].line_start, 0);
    assert_eq!(document.blocks()[0].line_end, 3);
    assert_eq!(document.blocks()[1].kind, BlockKind::Paragraph);

    let projection = project_document(&document);
    assert_eq!(projection.visual_text, document.source());
    let pipe_markers: Vec<_> = projection
        .spans
        .iter()
        .filter(|span| {
            span.role == ProjectionRole::BlockMarker
                && &document.source()[span.canonical_start..span.canonical_end] == "|"
        })
        .collect();
    assert_eq!(pipe_markers.len(), 12);
    assert!(
        projection.spans.iter().all(|span| !matches!(
            span.role,
            ProjectionRole::StrongOpen
                | ProjectionRole::StrongContent
                | ProjectionRole::StrongClose
                | ProjectionRole::InlineCodeOpen
                | ProjectionRole::InlineCodeContent
                | ProjectionRole::InlineCodeClose
        )),
        "scanner-only table cells intentionally remain literal"
    );
}

#[test]
fn gfm_table_bare_rows_no_body_and_alignment_variants() {
    let bare = parse_document("a | b\n--- | ---\nc | d\n");
    assert_eq!(bare.blocks()[0].kind, BlockKind::Table);
    assert_eq!(bare.blocks()[0].line_end, 2);

    let trailing_whitespace = parse_document("| a | b |  \n| --- | --- |\t\n| c | d |\n");
    assert_eq!(trailing_whitespace.blocks()[0].kind, BlockKind::Table);
    assert_eq!(trailing_whitespace.blocks()[0].line_end, 2);

    let no_body = parse_document("a | b\n--- | ---\n");
    assert_eq!(no_body.blocks().len(), 1);
    assert_eq!(no_body.blocks()[0].kind, BlockKind::Table);

    for delimiter in ["--- | ---", ":--- | ---:", ":---: | :---:"] {
        let source = format!("a | b\n{delimiter}\n");
        let document = parse_document(&source);
        assert_eq!(document.blocks()[0].kind, BlockKind::Table, "{delimiter}");
    }
    let invalid = parse_document("a | b\n-- | ---\n");
    assert!(invalid
        .blocks()
        .iter()
        .all(|block| block.kind != BlockKind::Table));
}

#[test]
fn gfm_table_irregular_and_rootless_rows_are_conservative() {
    let irregular = parse_document("a | b\n--- | ---\nc | d | e\n");
    assert_eq!(irregular.blocks()[0].kind, BlockKind::Table);
    assert_eq!(irregular.blocks()[0].line_end, 2);

    let interrupted = parse_document("a | b\n--- | ---\nx | y | z\n# heading\n- item | pipe\n");
    assert_eq!(interrupted.blocks()[0].kind, BlockKind::Table);
    assert_eq!(interrupted.blocks()[0].line_end, 2);
    assert!(interrupted
        .blocks()
        .iter()
        .any(|block| matches!(block.kind, BlockKind::AtxHeading { .. })));
    assert!(interrupted
        .blocks()
        .iter()
        .any(|block| block.kind == BlockKind::UnorderedListItem));

    let rootless = parse_document("    a | b\n    --- | ---\n");
    assert_eq!(rootless.blocks()[0].kind, BlockKind::IndentedCode);
}

#[test]
fn gfm_table_inline_pipe_matrix_is_lexical_and_fail_safe() {
    for source in [
        "`a|b` | c\n--- | ---\nx | y\n",
        "**a|b** | c\n--- | ---\nx | y\n",
    ] {
        let document = parse_document(source);
        assert!(
            document
                .blocks()
                .iter()
                .all(|block| block.kind != BlockKind::Table),
            "{source:?}"
        );
    }

    let escaped = parse_document("a \\| b | c\n--- | ---\n");
    assert_eq!(escaped.blocks()[0].kind, BlockKind::Table);
    assert_eq!(escaped.source(), "a \\| b | c\n--- | ---\n");
    let escaped_backslash = parse_document("a \\\\| b | c\n--- | ---\n");
    assert!(escaped_backslash
        .blocks()
        .iter()
        .all(|block| block.kind != BlockKind::Table));
    let multiple = parse_document("a \\| b \\| c | d\n--- | ---\nx | y\n");
    assert_eq!(multiple.blocks()[0].kind, BlockKind::Table);
    assert_eq!(multiple.blocks()[0].line_end, 2);

    let mut editable = parse_document("a \\| b | c\n--- | ---\n");
    let backslash = editable.source().find("\\").unwrap();
    let transaction = apply_edit(&mut editable, &Edit::delete(backslash, backslash + 1)).unwrap();
    assert!(editable
        .blocks()
        .iter()
        .all(|block| block.kind != BlockKind::Table));
    apply_edit(&mut editable, &transaction.inverse).unwrap();
    assert_eq!(editable.source(), "a \\| b | c\n--- | ---\n");
    assert_eq!(editable.blocks()[0].kind, BlockKind::Table);

    let unmatched = parse_document("unmatched **a|b\n--- | ---\n");
    assert_eq!(unmatched.blocks()[0].kind, BlockKind::Table);
    let projection = project_document(&unmatched);
    assert_eq!(projection.visual_text, unmatched.source());
}

#[test]
fn gfm_table_delimiter_edits_rescan_and_inverse_restores() {
    let original = "| a | b |\n| --- | --- |\n| c | d |\n";
    let mut document = parse_document(original);

    let header_separator_pipe = document.source().find("a |").unwrap() + 2;
    let transaction = apply_edit(
        &mut document,
        &Edit::delete(header_separator_pipe, header_separator_pipe + 1),
    )
    .unwrap();
    assert!(document
        .blocks()
        .iter()
        .all(|block| block.kind != BlockKind::Table));
    apply_edit(&mut document, &transaction.inverse).unwrap();
    assert_eq!(document.source(), original);
    assert_eq!(document.blocks()[0].kind, BlockKind::Table);

    let hyphen = document.source().find("---").unwrap();
    let transaction = apply_edit(&mut document, &Edit::delete(hyphen, hyphen + 1)).unwrap();
    assert!(document
        .blocks()
        .iter()
        .all(|block| block.kind != BlockKind::Table));
    apply_edit(&mut document, &transaction.inverse).unwrap();
    assert_eq!(document.source(), original);

    let body_start = document.source().find("| c | d |\n").unwrap();
    let transaction = apply_edit(
        &mut document,
        &Edit::delete(body_start, body_start + "| c | d |\n".len()),
    )
    .unwrap();
    assert_eq!(document.blocks()[0].kind, BlockKind::Table);
    assert_eq!(document.blocks()[0].line_end, 1);
    apply_edit(&mut document, &transaction.inverse).unwrap();
    assert_eq!(document.source(), original);
}

#[test]
fn gfm_table_cell_and_boundary_edits_rescan_without_byte_loss() {
    let original = "| a | b |
| --- | --- |
| c | d |

after
";
    let mut document = parse_document(original);
    let a = document.source().find("a").unwrap();
    let transaction = apply_edit(&mut document, &Edit::replace(a, a + 1, "alpha")).unwrap();
    assert_eq!(document.blocks()[0].kind, BlockKind::Table);
    assert_eq!(document.blocks()[0].line_end, 2);
    assert_eq!(project_document(&document).visual_text, document.source());
    apply_edit(&mut document, &transaction.inverse).unwrap();
    assert_eq!(document.source(), original);

    let trailing_pipe = document.source().find("c |").unwrap() + 2;
    let transaction = apply_edit(
        &mut document,
        &Edit::delete(trailing_pipe, trailing_pipe + 1),
    )
    .unwrap();
    assert_eq!(document.blocks()[0].kind, BlockKind::Table);
    assert_eq!(
        document.blocks()[0].line_end,
        2,
        "irregular edited row remains absorbed as a GFM table row"
    );
    assert!(document.source().ends_with(
        "
after
"
    ));
    apply_edit(&mut document, &transaction.inverse).unwrap();
    assert_eq!(document.source(), original);
    assert_eq!(project_document(&document).visual_text, original);
}

#[test]
fn ordered_list_paragraph_interruption_requires_start_one() {
    let two = parse_document("paragraph\n2. item\n");
    assert!(two
        .blocks()
        .iter()
        .all(|block| block.kind == BlockKind::Paragraph));
    assert!(two.containers().is_empty());

    let one = parse_document("paragraph\n1. item\n");
    assert_eq!(one.blocks()[0].kind, BlockKind::Paragraph);
    assert_eq!(one.blocks()[1].kind, BlockKind::OrderedListItem);

    let after_blank = parse_document("paragraph\n\n2. item\n");
    assert_eq!(after_blank.blocks()[0].kind, BlockKind::Paragraph);
    assert_eq!(after_blank.blocks()[1].kind, BlockKind::OrderedListItem);

    let document_start = parse_document("2. item\n");
    assert_eq!(document_start.blocks()[0].kind, BlockKind::OrderedListItem);
}

#[test]
fn ordered_interruption_marker_edit_rescans_and_inverse_restores() {
    let mut document = parse_document("paragraph\n2. item\n");
    assert_eq!(document.blocks()[1].kind, BlockKind::Paragraph);
    let offset = "paragraph\n".len();
    let transaction = apply_edit(&mut document, &Edit::replace(offset, offset + 1, "1")).unwrap();
    assert_eq!(document.source(), "paragraph\n1. item\n");
    assert_eq!(document.blocks()[1].kind, BlockKind::OrderedListItem);
    apply_edit(&mut document, &transaction.inverse).unwrap();
    assert_eq!(document.source(), "paragraph\n2. item\n");
    assert_eq!(document.blocks()[1].kind, BlockKind::Paragraph);
}

fn full_segmented_model(
    source: &str,
) -> (
    typora_core::Document,
    typora_core::SegmentedSelectionOwnership,
) {
    let document = parse_document(source);
    let projection = project_document_explicit_shadow(&document, None);
    let construct = projection.inline_constructs.first().unwrap();
    let model = typora_core::document_shadow_segmented_selection_ownership_model(
        &projection,
        construct.content_visual_start,
        construct.content_visual_end,
    )
    .unwrap();
    (document, model)
}

#[test]
fn container_structural_deletion_route_matrix_compares_parse_semantics() {
    for (source, expected) in [
        ("> **a\n> b**", "> "),
        ("> > **a\n> > b**", "> > "),
        ("- **a\n  b**", "- "),
        ("> **a\nb**", "> "),
        ("> **a\r\n> b**", "> "),
        ("> **中文\n> 粗体**", "> "),
    ] {
        let (document, model) = full_segmented_model(source);
        let segmented = model.constructs.first().unwrap();
        let ranges = container_structural_delete_ranges(
            &document,
            &model.canonical_ranges,
            &segmented.container_marker_holes,
            &segmented.line_ending_ranges,
            ContainerStructuralDeleteRoute::BlockAwareStructuralEdit,
        )
        .unwrap();
        let mut edited = parse_document(source);
        let transaction = typora_core::apply_segmented_delete(&mut edited, &ranges).unwrap();
        assert_eq!(
            edited.source(),
            expected,
            "block-aware residual for {source:?}"
        );
        typora_core::undo_segmented_delete(&mut edited, &transaction).unwrap();
        assert_eq!(edited.source(), source);
    }

    let (document, model) = full_segmented_model("> **a\n> b**");
    let segmented = model.constructs.first().unwrap();
    let deviation_ranges = container_structural_delete_ranges(
        &document,
        &model.canonical_ranges,
        &segmented.container_marker_holes,
        &segmented.line_ending_ranges,
        ContainerStructuralDeleteRoute::DocumentedDeviation,
    )
    .unwrap();
    let mut deviation = parse_document("> **a\n> b**");
    typora_core::apply_segmented_delete(&mut deviation, &deviation_ranges).unwrap();
    assert_eq!(deviation.source(), "> > ");
    assert_eq!(deviation.blocks()[0].depth, 1);

    let preserve_ranges = container_structural_delete_ranges(
        &document,
        &model.canonical_ranges,
        &segmented.container_marker_holes,
        &segmented.line_ending_ranges,
        ContainerStructuralDeleteRoute::PreserveNewline,
    )
    .unwrap();
    let mut preserved = parse_document("> **a\n> b**");
    typora_core::apply_segmented_delete(&mut preserved, &preserve_ranges).unwrap();
    assert_eq!(preserved.source(), "> \n> ");
    assert_eq!(preserved.blocks().len(), 2);
    assert!(preserved.blocks().iter().all(|block| block.depth == 0));
}

#[test]
fn block_aware_structural_delete_fails_closed_for_non_spanning_construct() {
    let (document, model) = full_segmented_model("> **a** tail");
    let segmented = model.constructs.first().unwrap();
    let result = container_structural_delete_ranges(
        &document,
        &model.canonical_ranges,
        &segmented.container_marker_holes,
        &segmented.line_ending_ranges,
        ContainerStructuralDeleteRoute::BlockAwareStructuralEdit,
    );
    assert_eq!(
        result,
        Err(ContainerStructuralDeleteError::NonSpanningConstruct)
    );
}

#[test]
fn cross_line_partial_selection_fail_closed_matrix() {
    for source in [
        "> **a\n> b**",
        "- **a\n  b**",
        "> **a\nb**",
        "> **a\r\n> b**",
        "**a\nb**",
        "> **中文\n> 粗体**",
    ] {
        let document = parse_document(source);
        let projection = project_document_explicit_shadow(&document, None);
        let construct = projection.inline_constructs.first().unwrap();
        let start = construct.content_visual_start;
        let first_char_len = projection.visual_text[start..]
            .chars()
            .next()
            .unwrap()
            .len_utf8();
        let same_line = typora_core::document_shadow_segmented_selection_ownership_model(
            &projection,
            start,
            start + first_char_len,
        );
        assert!(
            same_line.is_ok(),
            "same-line partial must remain ordinary for {source:?}"
        );

        let newline_end = projection.visual_text[..construct.content_visual_end]
            .find('\n')
            .map(|index| index + 1)
            .unwrap();
        let cross_line = typora_core::document_shadow_segmented_selection_ownership_model(
            &projection,
            start,
            newline_end,
        );
        assert_eq!(
            cross_line,
            Err(ShadowSelectionOwnershipError::CrossesContainerStructure),
            "cross-line partial must fail closed for {source:?}"
        );

        let exact = typora_core::document_shadow_segmented_selection_ownership_model(
            &projection,
            start,
            construct.content_visual_end,
        );
        assert!(
            exact.is_ok(),
            "exact full construct remains available for {source:?}"
        );
    }
}

#[test]
fn trailing_sibling_exact_boundary_oracle_matrix() {
    for (source, exact_residual, beyond_residual) in [
        ("> **a** tail", ">  tail", "> tail"),
        ("- **a** tail", "-  tail", "- tail"),
        ("**a** tail", " tail", "tail"),
        ("> **中** 粗体", ">  粗体", "> 粗体"),
        ("> **a** tail\r\n", ">  tail\r\n", "> tail\r\n"),
    ] {
        let document = parse_document(source);
        let projection = project_document_explicit_shadow(&document, None);
        let construct = projection.inline_constructs.first().unwrap();
        let exact = typora_core::document_shadow_segmented_selection_ownership_model(
            &projection,
            construct.content_visual_start,
            construct.content_visual_end,
        )
        .unwrap();
        assert_eq!(
            exact.canonical_ranges,
            vec![(construct.open_start, construct.close_end)],
            "exact trailing-sibling deletion must not capture sibling bytes for {source:?}"
        );
        let mut exact_document = parse_document(source);
        let exact_transaction =
            typora_core::apply_segmented_delete(&mut exact_document, &exact.canonical_ranges)
                .unwrap();
        assert_eq!(exact_document.source(), exact_residual);
        typora_core::undo_segmented_delete(&mut exact_document, &exact_transaction).unwrap();
        assert_eq!(exact_document.source(), source);

        let beyond = typora_core::document_shadow_segmented_selection_ownership_model(
            &projection,
            construct.content_visual_start,
            construct.content_visual_end + 1,
        )
        .unwrap();
        assert_eq!(
            beyond.canonical_ranges,
            vec![(construct.open_start, construct.close_end + 1)],
            "one selected visible sibling byte may be included, but no additional sibling byte for {source:?}"
        );
        let mut beyond_document = parse_document(source);
        typora_core::apply_segmented_delete(&mut beyond_document, &beyond.canonical_ranges)
            .unwrap();
        assert_eq!(beyond_document.source(), beyond_residual);
    }
}

#[test]
fn segmented_replacement_transaction_ordering_matrix() {
    for (source, ranges, replacement, expected) in [
        ("> **a\n> b**", vec![(2, 11)], "x", "> x"),
        ("> > **a\n> > b**", vec![(4, 15)], "x", "> > x"),
        ("- **a\n  b**", vec![(2, 11)], "x", "- x"),
        ("> **a** tail", vec![(2, 7)], "X", "> X tail"),
        ("**a** tail", vec![(0, 5)], "X", "X tail"),
        ("> **中** 粗体", vec![(2, 9)], "x", "> x 粗体"),
        ("> **a** tail\r\n", vec![(2, 7)], "X", "> X tail\r\n"),
    ] {
        let mut document = parse_document(source);
        let transaction =
            typora_core::apply_segmented_replacement(&mut document, &ranges, replacement).unwrap();
        assert_eq!(
            document.source(),
            expected,
            "replacement residual for {source:?}"
        );
        assert_eq!(
            transaction.inverse_edits[0].replacement, "",
            "first undo edit removes replacement insertion"
        );
        typora_core::undo_segmented_replacement(&mut document, &transaction).unwrap();
        assert_eq!(document.source(), source, "undo byte-exact for {source:?}");
        typora_core::redo_segmented_replacement(&mut document, &transaction).unwrap();
        assert_eq!(
            document.source(),
            expected,
            "redo byte-exact for {source:?}"
        );
    }

    let quote_replaced = parse_document("> x");
    assert_eq!(quote_replaced.blocks()[0].kind, BlockKind::Quote);
    assert_eq!(quote_replaced.blocks()[0].depth, 0);
    let list_replaced = parse_document("- x");
    assert_eq!(list_replaced.blocks()[0].kind, BlockKind::UnorderedListItem);

    let mut partial = parse_document("> **a\n> b**");
    let transaction =
        typora_core::apply_segmented_replacement(&mut partial, &[(4, 5)], "x").unwrap();
    assert_eq!(partial.source(), "> **x\n> b**");
    typora_core::undo_segmented_replacement(&mut partial, &transaction).unwrap();
    assert_eq!(partial.source(), "> **a\n> b**");
}

#[test]
fn resolver_partial_run_and_intraword_outer_pair_regression() {
    let partial = typora_core::resolve_inline_pairs("**foo*");
    assert_eq!(partial.len(), 1);
    assert_eq!(
        partial[0].family,
        typora_core::ResolvedInlineFamily::Emphasis
    );
    assert_eq!((partial[0].open_start, partial[0].open_end), (1, 2));
    assert_eq!((partial[0].close_start, partial[0].close_end), (5, 6));

    for (source, family) in [
        ("_foo_bar_", typora_core::ResolvedInlineFamily::Emphasis),
        ("__foo_bar__", typora_core::ResolvedInlineFamily::Strong),
        ("_中文_", typora_core::ResolvedInlineFamily::Emphasis),
        ("_中a文_", typora_core::ResolvedInlineFamily::Emphasis),
    ] {
        let pairs = typora_core::resolve_inline_pairs(source);
        assert_eq!(pairs.len(), 1, "pair count for {source:?}");
        assert_eq!(pairs[0].family, family, "family for {source:?}");
    }
}
