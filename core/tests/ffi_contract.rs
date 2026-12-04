use typora_core::{
    typora_core_abi_version, typora_core_byte_buffer_free, typora_core_document_apply_edit,
    typora_core_document_canonical_offset_for_visual,
    typora_core_document_canonical_range_for_visual, typora_core_document_delete,
    typora_core_document_free, typora_core_document_inline_construct_count,
    typora_core_document_inline_construct_write, typora_core_document_insert,
    typora_core_document_new, typora_core_document_parse, typora_core_document_projected_text,
    typora_core_document_projection_span_count, typora_core_document_projection_write,
    typora_core_document_serialize, typora_core_document_visual_offset_for_canonical,
    CoreByteBuffer, CoreInlineConstruct, CoreSegmentedRange, CoreSyntaxSpan,
    CORE_SEGMENTED_RANGE_CONTAINER_MARKER_HOLE, CORE_SEGMENTED_RANGE_OWNERSHIP,
    CORE_SEGMENTED_RANGE_SELECTION_MEMBERSHIP, CORE_SEGMENTED_RANGE_SELECTION_UNION,
    CORE_SEGMENTED_RANGE_STRUCTURAL_DELETE, CORE_SHADOW_ERROR_CAPACITY,
    CORE_SHADOW_ERROR_CROSSES_HIDDEN_OWNERSHIP, CORE_SHADOW_ERROR_INVALID_VISUAL_RANGE,
    CORE_SHADOW_ERROR_NON_EXACT_STRUCTURAL_INTERSECTION,
    CORE_SHADOW_ERROR_NON_SPANNING_STRUCTURAL_PLANNER,
    CORE_SHADOW_ERROR_NO_CONSTRUCT_OR_UNSUPPORTED,
};
use typora_core::{
    typora_core_document_inline_construct_shadow_count,
    typora_core_document_inline_construct_shadow_write,
    typora_core_document_segmented_shadow_range_count,
    typora_core_document_segmented_shadow_range_write,
    typora_core_document_segmented_shadow_selection_count,
    typora_core_document_segmented_shadow_selection_status_v2,
    typora_core_document_segmented_shadow_selection_write,
    typora_core_document_segmented_shadow_selection_write_v2,
    typora_core_document_segmented_shadow_structural_delete_count,
    typora_core_document_segmented_shadow_structural_delete_status_v2,
    typora_core_document_segmented_shadow_structural_delete_write,
    typora_core_document_segmented_shadow_structural_delete_write_v2,
    typora_core_document_shadow_projected_text, typora_core_document_shadow_projection_span_count,
    typora_core_document_shadow_projection_write,
};
use typora_core::{
    typora_core_document_shadow_projection_epoch,
    typora_core_document_shadow_projection_epoch_advance,
};
use typora_core::{
    typora_core_shadow_intent_lease_acquire, typora_core_shadow_intent_lease_release,
    typora_core_shadow_intent_lease_selection_status_consume,
    typora_core_shadow_intent_lease_structural_status_consume,
    typora_core_shadow_intent_lease_structural_write_consume,
    typora_core_shadow_intent_lease_validate, CORE_SHADOW_ERROR_CONSUMED_INTENT_LEASE,
    CORE_SHADOW_ERROR_INVALID_INTENT_LEASE, CORE_SHADOW_INTENT_ENTRY_ACCESSIBILITY_ACTION,
    CORE_SHADOW_INTENT_ENTRY_KEYBOARD_ONE_SHOT, CORE_SHADOW_INTENT_ENTRY_PROGRAMMATIC_API,
};
use typora_core::{
    typora_core_shadow_snapshot_acquire, typora_core_shadow_snapshot_inline_construct_count,
    typora_core_shadow_snapshot_projection_span_count, typora_core_shadow_snapshot_release,
    typora_core_shadow_snapshot_segmented_range_count,
    typora_core_shadow_snapshot_selection_status_v2,
    typora_core_shadow_snapshot_selection_write_v2, CORE_SHADOW_ERROR_STALE_SNAPSHOT_VERSION,
};

use typora_core::{
    typora_core_document_segmented_shadow_selection_status_intent,
    typora_core_document_segmented_shadow_selection_write_intent,
    typora_core_document_segmented_shadow_structural_status_intent, CORE_SHADOW_INTENT_DEFAULT,
    CORE_SHADOW_INTENT_EXPLICIT_STRUCTURAL, CORE_SHADOW_INTENT_LITERAL_VISIBLE,
    CORE_SHADOW_PROVENANCE_ACCESSIBILITY, CORE_SHADOW_PROVENANCE_MOUSE,
    CORE_SHADOW_PROVENANCE_PROGRAMMATIC, CORE_SHADOW_PROVENANCE_UNKNOWN,
};

unsafe fn serialized(document: *const typora_core::Document) -> String {
    let mut buffer = CoreByteBuffer {
        ptr: std::ptr::null_mut(),
        len: 0,
        capacity: 0,
    };
    assert_eq!(typora_core_document_serialize(document, &mut buffer), 1);
    let bytes = std::slice::from_raw_parts(buffer.ptr, buffer.len).to_vec();
    let string = String::from_utf8(bytes).unwrap();
    typora_core_byte_buffer_free(buffer);
    string
}

#[test]
fn ffi_document_roundtrip_and_invalid_utf8_contract() {
    unsafe {
        let source = "# Title\n\nhello **bold**\n中文 😄\n";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        assert!(!document.is_null());
        assert_eq!(serialized(document), source);
        typora_core_document_free(document);

        let invalid = [0xff_u8, 0xfe];
        assert!(typora_core_document_new(invalid.as_ptr(), invalid.len()).is_null());
    }
}

#[test]
fn ffi_edit_returns_inverse_and_preserves_non_ascii_utf8_contract() {
    unsafe {
        let source = "你好 **bold**";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        assert!(!document.is_null());

        let insertion = "😄";
        let mut inverse_start = usize::MAX;
        let mut inverse_end = usize::MAX;
        let mut inverse_buffer = CoreByteBuffer {
            ptr: std::ptr::null_mut(),
            len: 0,
            capacity: 0,
        };
        let status = typora_core_document_apply_edit(
            document,
            3,
            3,
            insertion.as_ptr(),
            insertion.len(),
            &mut inverse_start,
            &mut inverse_end,
            &mut inverse_buffer,
        );
        assert_eq!(status, 1);
        assert_eq!(serialized(document), "你😄好 **bold**");
        assert_eq!((inverse_start, inverse_end), (3, 3 + insertion.len()));
        assert_eq!(inverse_buffer.len, 0);
        typora_core_byte_buffer_free(inverse_buffer);

        let mut undo_start = usize::MAX;
        let mut undo_end = usize::MAX;
        let mut undo_buffer = CoreByteBuffer {
            ptr: std::ptr::null_mut(),
            len: 0,
            capacity: 0,
        };
        let undo_status = typora_core_document_apply_edit(
            document,
            inverse_start,
            inverse_end,
            std::ptr::null(),
            0,
            &mut undo_start,
            &mut undo_end,
            &mut undo_buffer,
        );
        assert_eq!(undo_status, 1);
        assert_eq!(serialized(document), source);
        let inverse_bytes = std::slice::from_raw_parts(undo_buffer.ptr, undo_buffer.len).to_vec();
        assert_eq!(String::from_utf8(inverse_bytes).unwrap(), insertion);
        typora_core_byte_buffer_free(undo_buffer);
        typora_core_document_free(document);
    }
}

#[test]
fn ffi_projection_reports_idle_hidden_and_caret_expanded_strong_spans() {
    unsafe {
        let source = "hello **bold**";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        assert!(!document.is_null());
        let span_count = typora_core_document_projection_span_count(document, -1);
        assert!(span_count >= 3);

        let mut spans = [CoreSyntaxSpan {
            canonical_start: 0,
            canonical_end: 0,
            visual_start: 0,
            visual_end: 0,
            role: 0,
            visibility: 0,
            block_index: 0,
        }; 32];
        assert_eq!(
            typora_core_document_projection_write(document, -1, spans.as_mut_ptr(), spans.len()),
            span_count as i32
        );
        let strong: Vec<_> = spans[..span_count]
            .iter()
            .filter(|span| (1..=3).contains(&span.role))
            .collect();
        assert_eq!(strong.len(), 3);
        assert_eq!((strong[0].role, strong[0].visibility), (1, 1));
        assert_eq!((strong[1].role, strong[1].visibility), (2, 0));
        assert_eq!((strong[2].role, strong[2].visibility), (3, 1));
        assert!(strong[0].visual_start == strong[0].visual_end);
        assert!(strong[1].visual_end > strong[1].visual_start);

        let caret = source.find("bold").unwrap() + 1;
        assert_eq!(
            typora_core_document_projection_write(
                document,
                caret as isize,
                spans.as_mut_ptr(),
                spans.len()
            ),
            span_count as i32
        );
        let expanded: Vec<_> = spans[..span_count]
            .iter()
            .filter(|span| (1..=3).contains(&span.role))
            .collect();
        assert_eq!(expanded[0].visibility, 2);
        assert_eq!(expanded[2].visibility, 2);

        assert_eq!(
            typora_core_document_projection_write(document, -1, spans.as_mut_ptr(), 2),
            -4
        );
        typora_core_document_free(document);
    }
}

#[test]
fn ffi_inline_construct_sidecar_is_additive_and_legacy_empty() {
    unsafe {
        assert_eq!(typora_core_abi_version(), 3);
        let source = "***both***";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        assert!(!document.is_null());
        assert_eq!(typora_core_document_inline_construct_count(document, -1), 0);
        let mut constructs = [CoreInlineConstruct {
            family: -1,
            open_start: 0,
            open_end: 0,
            content_start: 0,
            content_end: 0,
            close_start: 0,
            close_end: 0,
            open_visual_start: 0,
            open_visual_end: 0,
            content_visual_start: 0,
            content_visual_end: 0,
            close_visual_start: 0,
            close_visual_end: 0,
            expanded: 0,
        }; 2];
        assert_eq!(
            typora_core_document_inline_construct_write(
                document,
                -1,
                constructs.as_mut_ptr(),
                constructs.len()
            ),
            0
        );
        assert_eq!(
            constructs[0].family, -1,
            "empty sidecar write must not mutate output"
        );
        typora_core_document_free(document);
    }
}

#[test]
fn ffi_segmented_shadow_ranges_roundtrip_matrix() {
    unsafe {
        for (source, expected_ownership) in [
            ("> **a\n> b**", vec![(2, 6), (8, 11)]),
            ("> > **a\n> > b**", vec![(4, 8), (12, 15)]),
            ("- **a\n  b**", vec![(2, 6), (8, 11)]),
            ("> **a\nb**", vec![(2, 9)]),
            ("> **a\r\n> b**", vec![(2, 7), (9, 12)]),
        ] {
            let document = typora_core_document_new(source.as_ptr(), source.len());
            assert!(!document.is_null());
            assert_eq!(typora_core_document_inline_construct_count(document, -1), 0);
            let count = typora_core_document_segmented_shadow_range_count(document, -1);
            assert!(count > 0, "missing segmented records for {source:?}");
            let mut ranges = vec![
                CoreSegmentedRange {
                    construct_index: usize::MAX,
                    kind: 0,
                    canonical_start: 0,
                    canonical_end: 0,
                };
                count
            ];
            assert_eq!(
                typora_core_document_segmented_shadow_range_write(
                    document,
                    -1,
                    ranges.as_mut_ptr(),
                    count - 1,
                ),
                -4
            );
            assert_eq!(
                typora_core_document_segmented_shadow_range_write(
                    document,
                    -1,
                    ranges.as_mut_ptr(),
                    count,
                ),
                count as i32
            );
            let ownership: Vec<_> = ranges
                .iter()
                .filter(|range| range.kind == CORE_SEGMENTED_RANGE_OWNERSHIP)
                .map(|range| (range.canonical_start, range.canonical_end))
                .collect();
            assert_eq!(
                ownership, expected_ownership,
                "ownership mismatch for {source:?}"
            );
            let holes: Vec<_> = ranges
                .iter()
                .filter(|range| range.kind == CORE_SEGMENTED_RANGE_CONTAINER_MARKER_HOLE)
                .collect();
            for ownership_range in ranges
                .iter()
                .filter(|range| range.kind == CORE_SEGMENTED_RANGE_OWNERSHIP)
            {
                assert!(holes.iter().all(|hole| {
                    ownership_range.canonical_end <= hole.canonical_start
                        || ownership_range.canonical_start >= hole.canonical_end
                }));
            }
            typora_core_document_free(document);
        }
    }
}

#[test]
fn ffi_unified_shadow_snapshot_roundtrip_matrix() {
    unsafe {
        for source in [
            "> **a\n> b**",
            "> > **a\n> > b**",
            "- **a\n  b**",
            "> **a\nb**",
            "> **a\r\n> b**",
            "> **中文\n> 粗体**",
        ] {
            let document = typora_core_document_new(source.as_ptr(), source.len());
            assert!(!document.is_null());
            assert_eq!(typora_core_document_inline_construct_count(document, -1), 0);

            let construct_count = typora_core_document_inline_construct_shadow_count(document, -1);
            assert!(
                construct_count > 0,
                "missing shadow constructs for {source:?}"
            );
            let mut constructs = vec![
                CoreInlineConstruct {
                    family: 0,
                    open_start: 0,
                    open_end: 0,
                    content_start: 0,
                    content_end: 0,
                    close_start: 0,
                    close_end: 0,
                    open_visual_start: 0,
                    open_visual_end: 0,
                    content_visual_start: 0,
                    content_visual_end: 0,
                    close_visual_start: 0,
                    close_visual_end: 0,
                    expanded: 0,
                };
                construct_count
            ];
            assert_eq!(
                typora_core_document_inline_construct_shadow_write(
                    document,
                    -1,
                    constructs.as_mut_ptr(),
                    construct_count,
                ),
                construct_count as i32
            );

            let span_count = typora_core_document_shadow_projection_span_count(document, -1);
            let mut spans = vec![
                CoreSyntaxSpan {
                    canonical_start: 0,
                    canonical_end: 0,
                    visual_start: 0,
                    visual_end: 0,
                    role: 0,
                    visibility: 0,
                    block_index: 0,
                };
                span_count
            ];
            assert_eq!(
                typora_core_document_shadow_projection_write(
                    document,
                    -1,
                    spans.as_mut_ptr(),
                    span_count,
                ),
                span_count as i32
            );
            assert!(spans
                .windows(2)
                .all(|pair| { pair[0].canonical_end == pair[1].canonical_start }));

            let range_count = typora_core_document_segmented_shadow_range_count(document, -1);
            let mut ranges = vec![
                CoreSegmentedRange {
                    construct_index: usize::MAX,
                    kind: 0,
                    canonical_start: 0,
                    canonical_end: 0,
                };
                range_count
            ];
            assert_eq!(
                typora_core_document_segmented_shadow_range_write(
                    document,
                    -1,
                    ranges.as_mut_ptr(),
                    range_count,
                ),
                range_count as i32
            );
            assert!(ranges
                .iter()
                .all(|range| range.construct_index < construct_count));
            assert!(constructs.iter().all(|construct| {
                construct.open_start < construct.open_end
                    && construct.close_start < construct.close_end
                    && construct.content_visual_end >= construct.content_visual_start
            }));
            typora_core_document_free(document);
        }
    }
}

fn shadow_envelope(document: *const typora_core::Document, caret: isize) -> CoreInlineConstruct {
    unsafe {
        let count = typora_core_document_inline_construct_shadow_count(document, caret);
        assert_eq!(count, 1);
        let mut constructs = vec![
            CoreInlineConstruct {
                family: 0,
                open_start: 0,
                open_end: 0,
                content_start: 0,
                content_end: 0,
                close_start: 0,
                close_end: 0,
                open_visual_start: 0,
                open_visual_end: 0,
                content_visual_start: 0,
                content_visual_end: 0,
                close_visual_start: 0,
                close_visual_end: 0,
                expanded: 0,
            };
            count
        ];
        assert_eq!(
            typora_core_document_inline_construct_shadow_write(
                document,
                caret,
                constructs.as_mut_ptr(),
                count,
            ),
            count as i32
        );
        constructs[0]
    }
}

fn selection_records(
    document: *const typora_core::Document,
    caret: isize,
    visual_start: usize,
    visual_end: usize,
) -> Vec<CoreSegmentedRange> {
    unsafe {
        let count = typora_core_document_segmented_shadow_selection_count(
            document,
            caret,
            visual_start,
            visual_end,
        );
        assert!(count > 0, "selection count error {count}");
        let mut records = vec![
            CoreSegmentedRange {
                construct_index: 0,
                kind: 0,
                canonical_start: 777,
                canonical_end: 777,
            };
            count as usize
        ];
        assert_eq!(
            typora_core_document_segmented_shadow_selection_write(
                document,
                caret,
                visual_start,
                visual_end,
                records.as_mut_ptr(),
                records.len() - 1,
            ),
            -4
        );
        assert!(records.iter().all(|record| record.canonical_start == 777));
        assert_eq!(
            typora_core_document_segmented_shadow_selection_write(
                document,
                caret,
                visual_start,
                visual_end,
                records.as_mut_ptr(),
                records.len(),
            ),
            count
        );
        records
    }
}

#[test]
fn ffi_shadow_projected_text_is_harness_only() {
    unsafe {
        let source = "> **a\n> b**";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        let mut buffer = CoreByteBuffer {
            ptr: std::ptr::null_mut(),
            len: 0,
            capacity: 0,
        };
        assert_eq!(
            typora_core_document_shadow_projected_text(document, -1, &mut buffer),
            1
        );
        let bytes = std::slice::from_raw_parts(buffer.ptr, buffer.len);
        assert_eq!(std::str::from_utf8(bytes).unwrap(), "> a\n> b");
        typora_core_byte_buffer_free(buffer);
        assert_eq!(typora_core_document_inline_construct_count(document, -1), 0);
        typora_core_document_free(document);
    }
}

#[test]
fn ffi_selection_union_matrix_and_error_contract() {
    unsafe {
        for source in [
            "> **a\n> b**",
            "> > **a\n> > b**",
            "- **a\n  b**",
            "> **a\nb**",
            "> **a\r\n> b**",
            "> **中文\n> 粗体**",
        ] {
            let document = typora_core_document_new(source.as_ptr(), source.len());
            let envelope = shadow_envelope(document, -1);
            let records = selection_records(
                document,
                -1,
                envelope.content_visual_start,
                envelope.content_visual_end,
            );
            let union: Vec<_> = records
                .iter()
                .filter(|record| record.kind == CORE_SEGMENTED_RANGE_SELECTION_UNION)
                .collect();
            let memberships: Vec<_> = records
                .iter()
                .filter(|record| record.kind == CORE_SEGMENTED_RANGE_SELECTION_MEMBERSHIP)
                .collect();
            assert!(!union.is_empty(), "missing union for {source:?}");
            assert_eq!(memberships.len(), 1, "membership mismatch for {source:?}");
            assert!(union
                .windows(2)
                .all(|pair| { pair[0].canonical_end <= pair[1].canonical_start }));
            assert!(union
                .iter()
                .all(|record| record.construct_index == usize::MAX));
            assert_eq!(memberships[0].construct_index, 0);
            typora_core_document_free(document);
        }

        let source = "> **a\n> b**";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        let envelope = shadow_envelope(document, -1);
        let partial = selection_records(
            document,
            -1,
            envelope.content_visual_start,
            envelope.content_visual_start + 1,
        );
        assert_eq!(partial.len(), 1);
        assert_eq!(partial[0].kind, CORE_SEGMENTED_RANGE_SELECTION_UNION);
        assert_eq!(
            (partial[0].canonical_start, partial[0].canonical_end),
            (4, 5)
        );
        assert_eq!(
            typora_core_document_segmented_shadow_selection_count(
                document,
                -1,
                1,
                envelope.content_visual_start + 1,
            ),
            -5
        );
        assert_eq!(
            typora_core_document_segmented_shadow_selection_count(
                document,
                -1,
                envelope.content_visual_start,
                envelope.content_visual_start + 2,
            ),
            -6
        );
        assert_eq!(
            typora_core_document_segmented_shadow_selection_count(document, -1, 0, usize::MAX),
            -2
        );

        let expanded = shadow_envelope(document, 4);
        let expanded_records = selection_records(
            document,
            4,
            expanded.content_visual_start,
            expanded.content_visual_end,
        );
        assert!(expanded_records.iter().any(|record| {
            record.kind == CORE_SEGMENTED_RANGE_SELECTION_MEMBERSHIP && record.construct_index == 0
        }));
        typora_core_document_free(document);
    }
}

#[test]
fn ffi_edit_error_codes_are_stable() {
    unsafe {
        let source = "你好";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        assert!(!document.is_null());
        let mut inverse_start = 0;
        let mut inverse_end = 0;
        let mut inverse_buffer = CoreByteBuffer {
            ptr: std::ptr::null_mut(),
            len: 0,
            capacity: 0,
        };
        assert_eq!(
            typora_core_document_apply_edit(
                document,
                1,
                1,
                "x".as_ptr(),
                1,
                &mut inverse_start,
                &mut inverse_end,
                &mut inverse_buffer,
            ),
            -3
        );
        assert_eq!(
            typora_core_document_apply_edit(
                document,
                99,
                100,
                "x".as_ptr(),
                1,
                &mut inverse_start,
                &mut inverse_end,
                &mut inverse_buffer,
            ),
            -2
        );
        typora_core_document_free(document);
    }
}

#[test]
fn ffi_insert_delete_replace_and_parse_aliases_are_exercised() {
    unsafe {
        let source = "abc";
        let document = typora_core_document_parse(source.as_ptr(), source.len());
        assert!(!document.is_null());
        let mut inverse_start = 0;
        let mut inverse_end = 0;
        let mut inverse_buffer = CoreByteBuffer {
            ptr: std::ptr::null_mut(),
            len: 0,
            capacity: 0,
        };

        assert_eq!(
            typora_core_document_insert(
                document,
                1,
                "X".as_ptr(),
                1,
                &mut inverse_start,
                &mut inverse_end,
                &mut inverse_buffer,
            ),
            1
        );
        typora_core_byte_buffer_free(inverse_buffer);
        assert_eq!(serialized(document), "aXbc");

        inverse_buffer = CoreByteBuffer {
            ptr: std::ptr::null_mut(),
            len: 0,
            capacity: 0,
        };
        assert_eq!(
            typora_core_document_apply_edit(
                document,
                1,
                2,
                "Y".as_ptr(),
                1,
                &mut inverse_start,
                &mut inverse_end,
                &mut inverse_buffer,
            ),
            1
        );
        typora_core_byte_buffer_free(inverse_buffer);
        assert_eq!(serialized(document), "aYbc");

        inverse_buffer = CoreByteBuffer {
            ptr: std::ptr::null_mut(),
            len: 0,
            capacity: 0,
        };
        assert_eq!(
            typora_core_document_delete(
                document,
                1,
                2,
                &mut inverse_start,
                &mut inverse_end,
                &mut inverse_buffer,
            ),
            1
        );
        typora_core_byte_buffer_free(inverse_buffer);
        assert_eq!(serialized(document), "abc");
        typora_core_document_free(document);
    }
}

#[test]
fn ffi_projected_text_and_offset_mapping_cover_hidden_syntax() {
    unsafe {
        let source = "hello **bold** 中😄";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        assert!(!document.is_null());
        let mut visual_buffer = CoreByteBuffer {
            ptr: std::ptr::null_mut(),
            len: 0,
            capacity: 0,
        };
        assert_eq!(
            typora_core_document_projected_text(document, -1, &mut visual_buffer),
            1
        );
        let visual_bytes =
            std::slice::from_raw_parts(visual_buffer.ptr, visual_buffer.len).to_vec();
        let visual = String::from_utf8(visual_bytes).unwrap();
        typora_core_byte_buffer_free(visual_buffer);
        assert_eq!(visual, "hello bold 中😄");

        let mut canonical = usize::MAX;
        assert_eq!(
            typora_core_document_canonical_offset_for_visual(document, -1, 6, &mut canonical),
            1
        );
        assert_eq!(canonical, 8);
        let mut visual_offset = usize::MAX;
        assert_eq!(
            typora_core_document_visual_offset_for_canonical(document, -1, 8, &mut visual_offset),
            1
        );
        assert_eq!(visual_offset, 6);

        let visual_end = visual.len();
        assert_eq!(
            typora_core_document_canonical_offset_for_visual(
                document,
                -1,
                visual_end,
                &mut canonical
            ),
            1
        );
        let mut roundtrip_visual = usize::MAX;
        assert_eq!(
            typora_core_document_visual_offset_for_canonical(
                document,
                -1,
                canonical,
                &mut roundtrip_visual,
            ),
            1
        );
        assert_eq!(roundtrip_visual, visual_end);

        let mut range_start = usize::MAX;
        let mut range_end = usize::MAX;
        assert_eq!(
            typora_core_document_canonical_range_for_visual(
                document,
                -1,
                6,
                10,
                &mut range_start,
                &mut range_end,
            ),
            1
        );
        assert_eq!((range_start, range_end), (6, 14));
        assert_eq!(
            typora_core_document_canonical_range_for_visual(
                document,
                -1,
                7,
                11,
                &mut range_start,
                &mut range_end,
            ),
            -5
        );

        let inside_visual_unicode = visual.find('😄').unwrap() + 1;
        assert_eq!(
            typora_core_document_canonical_offset_for_visual(
                document,
                -1,
                inside_visual_unicode,
                &mut canonical,
            ),
            -3
        );
        typora_core_document_free(document);
    }
}

#[test]
fn ffi_projection_role_codes_include_stable_emphasis_values() {
    unsafe {
        let source = "a _em_";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        assert!(!document.is_null());
        let span_count = typora_core_document_projection_span_count(document, -1);
        let mut spans = [CoreSyntaxSpan {
            canonical_start: 0,
            canonical_end: 0,
            visual_start: 0,
            visual_end: 0,
            role: 0,
            visibility: 0,
            block_index: 0,
        }; 32];
        assert_eq!(
            typora_core_document_projection_write(document, -1, spans.as_mut_ptr(), spans.len()),
            span_count as i32
        );
        let roles: Vec<i32> = spans[..span_count]
            .iter()
            .filter(|span| (7..=9).contains(&span.role))
            .map(|span| span.role)
            .collect();
        assert_eq!(roles, vec![7, 8, 9]);
        typora_core_document_free(document);
    }
}

#[test]
fn ffi_projection_role_codes_include_stable_link_values() {
    unsafe {
        let source = "a [label](dest)";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        assert!(!document.is_null());
        let span_count = typora_core_document_projection_span_count(document, -1);
        let mut spans = [CoreSyntaxSpan {
            canonical_start: 0,
            canonical_end: 0,
            visual_start: 0,
            visual_end: 0,
            role: 0,
            visibility: 0,
            block_index: 0,
        }; 48];
        assert_eq!(
            typora_core_document_projection_write(document, -1, spans.as_mut_ptr(), spans.len()),
            span_count as i32
        );
        let roles: Vec<i32> = spans[..span_count]
            .iter()
            .filter(|span| (10..=15).contains(&span.role))
            .map(|span| span.role)
            .collect();
        assert_eq!(roles, vec![10, 11, 12, 13, 14, 15]);
        typora_core_document_free(document);
    }
}

#[test]
fn ffi_projection_role_codes_include_stable_inline_code_values() {
    unsafe {
        let source = "a `code`";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        assert!(!document.is_null());
        let span_count = typora_core_document_projection_span_count(document, -1);
        let mut spans = [CoreSyntaxSpan {
            canonical_start: 0,
            canonical_end: 0,
            visual_start: 0,
            visual_end: 0,
            role: 0,
            visibility: 0,
            block_index: 0,
        }; 32];
        assert_eq!(
            typora_core_document_projection_write(document, -1, spans.as_mut_ptr(), spans.len()),
            span_count as i32
        );
        let roles: Vec<i32> = spans[..span_count]
            .iter()
            .filter(|span| (16..=18).contains(&span.role))
            .map(|span| span.role)
            .collect();
        assert_eq!(roles, vec![16, 17, 18]);
        typora_core_document_free(document);
    }
}

#[test]
fn ffi_segmented_shadow_structural_delete_roundtrip_and_fail_closed() {
    unsafe {
        let source = "> **a\n> b**";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        assert!(!document.is_null());
        let construct_count = typora_core_document_inline_construct_shadow_count(document, -1);
        assert_eq!(construct_count, 1);
        let mut constructs = [CoreInlineConstruct {
            family: 0,
            open_start: 0,
            open_end: 0,
            content_start: 0,
            content_end: 0,
            close_start: 0,
            close_end: 0,
            open_visual_start: 0,
            open_visual_end: 0,
            content_visual_start: 0,
            content_visual_end: 0,
            close_visual_start: 0,
            close_visual_end: 0,
            expanded: 0,
        }; 1];
        assert_eq!(
            typora_core_document_inline_construct_shadow_write(
                document,
                -1,
                constructs.as_mut_ptr(),
                constructs.len()
            ),
            1
        );
        let visual_start = constructs[0].content_visual_start;
        let visual_end = constructs[0].content_visual_end;
        assert_eq!(
            typora_core_document_segmented_shadow_structural_delete_count(
                document,
                -1,
                visual_start,
                visual_end
            ),
            1
        );
        let mut ranges = [CoreSegmentedRange {
            construct_index: 0,
            kind: 0,
            canonical_start: 0,
            canonical_end: 0,
        }; 1];
        assert_eq!(
            typora_core_document_segmented_shadow_structural_delete_write(
                document,
                -1,
                visual_start,
                visual_end,
                ranges.as_mut_ptr(),
                ranges.len()
            ),
            1
        );
        assert_eq!(ranges[0].kind, CORE_SEGMENTED_RANGE_STRUCTURAL_DELETE);
        assert_eq!(ranges[0].construct_index, usize::MAX);
        assert_eq!(
            (ranges[0].canonical_start, ranges[0].canonical_end),
            (2, 11)
        );
        assert_eq!(
            typora_core_document_segmented_shadow_structural_delete_write(
                document,
                -1,
                visual_start,
                visual_end,
                ranges.as_mut_ptr(),
                0
            ),
            -4
        );
        assert_eq!(
            typora_core_document_segmented_shadow_structural_delete_count(
                document,
                -1,
                visual_start,
                visual_start + 1
            ),
            -6
        );
        typora_core_document_free(document);

        let trailing = typora_core_document_new("> **a** tail".as_ptr(), "> **a** tail".len());
        let trailing_count = typora_core_document_inline_construct_shadow_count(trailing, -1);
        assert_eq!(trailing_count, 1);
        assert_eq!(
            typora_core_document_inline_construct_shadow_write(
                trailing,
                -1,
                constructs.as_mut_ptr(),
                constructs.len()
            ),
            1
        );
        assert_eq!(
            typora_core_document_segmented_shadow_structural_delete_count(
                trailing,
                -1,
                constructs[0].content_visual_start,
                constructs[0].content_visual_end
            ),
            -6
        );
        typora_core_document_free(trailing);
    }
}

#[test]
fn ffi_shadow_error_taxonomy_v2_matrix() {
    unsafe {
        let source = "> **a\n> b**";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        let envelope = shadow_envelope(document, -1);
        let start = envelope.content_visual_start;
        assert_eq!(
            typora_core_document_segmented_shadow_selection_status_v2(document, -1, 0, usize::MAX),
            CORE_SHADOW_ERROR_INVALID_VISUAL_RANGE
        );
        assert_eq!(
            typora_core_document_segmented_shadow_selection_status_v2(document, -1, 1, start + 1),
            CORE_SHADOW_ERROR_CROSSES_HIDDEN_OWNERSHIP
        );
        assert_eq!(
            typora_core_document_segmented_shadow_selection_status_v2(
                document,
                -1,
                start,
                start + 2
            ),
            CORE_SHADOW_ERROR_NON_EXACT_STRUCTURAL_INTERSECTION
        );
        assert_eq!(
            typora_core_document_segmented_shadow_selection_count(document, -1, start, start + 2),
            -6,
            "legacy cross-line intersection remains overloaded"
        );

        let mut sentinel = CoreSegmentedRange {
            construct_index: 77,
            kind: 77,
            canonical_start: 77,
            canonical_end: 77,
        };
        let mut out = [sentinel];
        let capacity_status = typora_core_document_segmented_shadow_selection_write_v2(
            document,
            -1,
            start,
            envelope.content_visual_end,
            out.as_mut_ptr(),
            1,
        );
        assert_eq!(capacity_status, CORE_SHADOW_ERROR_CAPACITY);
        assert_eq!(out[0], sentinel);
        out[0].canonical_end = 78;
        sentinel.canonical_end = 78;
        let structural_capacity = typora_core_document_segmented_shadow_structural_delete_write_v2(
            document,
            -1,
            start,
            envelope.content_visual_end,
            out.as_mut_ptr(),
            0,
        );
        assert_eq!(structural_capacity, CORE_SHADOW_ERROR_CAPACITY);
        assert_eq!(out[0], sentinel);
        typora_core_document_free(document);

        let trailing = "> **a** tail";
        let trailing_doc = typora_core_document_new(trailing.as_ptr(), trailing.len());
        let trailing_envelope = shadow_envelope(trailing_doc, -1);
        assert_eq!(
            typora_core_document_segmented_shadow_structural_delete_status_v2(
                trailing_doc,
                -1,
                trailing_envelope.content_visual_start,
                trailing_envelope.content_visual_end,
            ),
            CORE_SHADOW_ERROR_NON_SPANNING_STRUCTURAL_PLANNER
        );
        assert_eq!(
            typora_core_document_segmented_shadow_structural_delete_count(
                trailing_doc,
                -1,
                trailing_envelope.content_visual_start,
                trailing_envelope.content_visual_end,
            ),
            -6,
            "legacy structural planner remains generic"
        );
        typora_core_document_free(trailing_doc);

        let unsupported = "plain";
        let document = typora_core_document_new(unsupported.as_ptr(), unsupported.len());
        assert_eq!(
            typora_core_document_segmented_shadow_structural_delete_status_v2(document, -1, 0, 1),
            CORE_SHADOW_ERROR_NO_CONSTRUCT_OR_UNSUPPORTED
        );
        typora_core_document_free(document);

        let quote = "> **a\n> b**";
        let document = typora_core_document_new(quote.as_ptr(), quote.len());
        let envelope = shadow_envelope(document, -1);
        let legacy = typora_core_document_segmented_shadow_structural_delete_count(
            document,
            -1,
            envelope.content_visual_start,
            envelope.content_visual_end,
        );
        let detailed = typora_core_document_segmented_shadow_structural_delete_status_v2(
            document,
            -1,
            envelope.content_visual_start,
            envelope.content_visual_end,
        );
        assert!(legacy > 0);
        assert_eq!(legacy, detailed);
        typora_core_document_free(document);
    }
}

#[test]
fn ffi_shadow_snapshot_lease_stale_and_capacity_matrix() {
    unsafe {
        let source = "> **a\n> b**";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        assert!(!document.is_null());
        let snapshot = typora_core_shadow_snapshot_acquire(document, -1);
        assert!(!snapshot.is_null());
        let envelope = shadow_envelope(document, -1);
        let selection_status = typora_core_shadow_snapshot_selection_status_v2(
            snapshot,
            envelope.content_visual_start,
            envelope.content_visual_end,
        );
        assert!(selection_status > 0);
        assert_eq!(
            selection_status as usize as i32,
            typora_core_document_segmented_shadow_selection_status_v2(
                document,
                -1,
                envelope.content_visual_start,
                envelope.content_visual_end,
            ),
            "snapshot selection consistency differs from same-caret direct query"
        );
        assert!(typora_core_shadow_snapshot_projection_span_count(snapshot) > 0);
        assert!(typora_core_shadow_snapshot_inline_construct_count(snapshot) > 0);
        assert!(typora_core_shadow_snapshot_segmented_range_count(snapshot) > 0);

        let mut sentinel = CoreSegmentedRange {
            construct_index: 99,
            kind: 99,
            canonical_start: 99,
            canonical_end: 99,
        };
        let mut out = [sentinel];
        assert_eq!(
            typora_core_shadow_snapshot_selection_write_v2(
                snapshot,
                envelope.content_visual_start,
                envelope.content_visual_end,
                out.as_mut_ptr(),
                0,
            ),
            CORE_SHADOW_ERROR_CAPACITY
        );
        assert_eq!(out[0], sentinel);
        sentinel.canonical_end = 100;
        out[0].canonical_end = 100;

        let insertion = "x";
        let mut inverse_start = 0;
        let mut inverse_end = 0;
        let mut inverse = CoreByteBuffer {
            ptr: std::ptr::null_mut(),
            len: 0,
            capacity: 0,
        };
        assert_eq!(
            typora_core_document_insert(
                document,
                source.len(),
                insertion.as_ptr(),
                insertion.len(),
                &mut inverse_start,
                &mut inverse_end,
                &mut inverse,
            ),
            1
        );
        typora_core_byte_buffer_free(inverse);

        for status in [
            typora_core_shadow_snapshot_projection_span_count(snapshot),
            typora_core_shadow_snapshot_inline_construct_count(snapshot),
            typora_core_shadow_snapshot_segmented_range_count(snapshot),
            typora_core_shadow_snapshot_selection_status_v2(
                snapshot,
                envelope.content_visual_start,
                envelope.content_visual_end,
            ),
            typora_core_shadow_snapshot_selection_write_v2(
                snapshot,
                envelope.content_visual_start,
                envelope.content_visual_end,
                out.as_mut_ptr(),
                1,
            ),
        ] {
            assert_eq!(status, CORE_SHADOW_ERROR_STALE_SNAPSHOT_VERSION);
        }
        assert_eq!(out[0], sentinel, "stale snapshot wrote output");
        typora_core_shadow_snapshot_release(snapshot);
        typora_core_document_free(document);
    }
}

#[test]
fn ffi_shadow_provenance_intent_branch_matrix() {
    unsafe {
        let source = "**a**";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        let mut out = [CoreSegmentedRange {
            construct_index: 0,
            kind: 0,
            canonical_start: 0,
            canonical_end: 0,
        }; 4];
        for provenance in [
            CORE_SHADOW_PROVENANCE_MOUSE,
            CORE_SHADOW_PROVENANCE_ACCESSIBILITY,
            CORE_SHADOW_PROVENANCE_PROGRAMMATIC,
        ] {
            assert_eq!(
                typora_core_document_segmented_shadow_selection_write_intent(
                    document,
                    -1,
                    0,
                    1,
                    provenance,
                    CORE_SHADOW_INTENT_LITERAL_VISIBLE,
                    out.as_mut_ptr(),
                    out.len(),
                ),
                1
            );
            assert_eq!(
                (out[0].canonical_start, out[0].canonical_end),
                (2, 3),
                "literal visible selection must not own hidden delimiters"
            );
            let explicit = typora_core_document_segmented_shadow_selection_status_intent(
                document,
                -1,
                0,
                1,
                provenance,
                CORE_SHADOW_INTENT_EXPLICIT_STRUCTURAL,
            );
            assert!(
                explicit > 1,
                "explicit structural intent includes ownership+membership"
            );
            assert_eq!(
                typora_core_document_segmented_shadow_selection_status_intent(
                    document,
                    -1,
                    0,
                    1,
                    provenance,
                    CORE_SHADOW_INTENT_DEFAULT,
                ),
                CORE_SHADOW_ERROR_NO_CONSTRUCT_OR_UNSUPPORTED
            );
        }
        assert_eq!(
            typora_core_document_segmented_shadow_selection_status_intent(
                document,
                -1,
                0,
                1,
                CORE_SHADOW_PROVENANCE_UNKNOWN,
                CORE_SHADOW_INTENT_LITERAL_VISIBLE,
            ),
            1,
            "unknown provenance may carry explicit literal intent but never grants structural intent"
        );
        typora_core_document_free(document);

        let quote = "> **a\n> b**";
        let document = typora_core_document_new(quote.as_ptr(), quote.len());
        let envelope = shadow_envelope(document, -1);
        assert!(
            typora_core_document_segmented_shadow_structural_status_intent(
                document,
                -1,
                envelope.content_visual_start,
                envelope.content_visual_end,
                CORE_SHADOW_PROVENANCE_PROGRAMMATIC,
                CORE_SHADOW_INTENT_EXPLICIT_STRUCTURAL,
            ) > 0
        );
        for intent in [
            CORE_SHADOW_INTENT_DEFAULT,
            CORE_SHADOW_INTENT_LITERAL_VISIBLE,
        ] {
            assert_eq!(
                typora_core_document_segmented_shadow_structural_status_intent(
                    document,
                    -1,
                    envelope.content_visual_start,
                    envelope.content_visual_end,
                    CORE_SHADOW_PROVENANCE_PROGRAMMATIC,
                    intent,
                ),
                CORE_SHADOW_ERROR_NO_CONSTRUCT_OR_UNSUPPORTED
            );
        }
        typora_core_document_free(document);
    }
}

#[test]
fn ffi_shadow_structural_intent_lease_enforcement_matrix() {
    unsafe {
        let source = "> **a\n> b**";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        assert!(!document.is_null());
        let envelope = shadow_envelope(document, -1);
        let start = envelope.content_visual_start;
        let end = envelope.content_visual_end;

        assert!(typora_core_shadow_intent_lease_acquire(
            document,
            -1,
            start,
            start,
            CORE_SHADOW_PROVENANCE_PROGRAMMATIC,
            CORE_SHADOW_INTENT_ENTRY_PROGRAMMATIC_API,
        )
        .is_null());
        assert!(typora_core_shadow_intent_lease_acquire(
            document,
            -1,
            start,
            end,
            CORE_SHADOW_PROVENANCE_PROGRAMMATIC,
            0
        )
        .is_null());

        let lease = typora_core_shadow_intent_lease_acquire(
            document,
            -1,
            start,
            end,
            CORE_SHADOW_PROVENANCE_PROGRAMMATIC,
            CORE_SHADOW_INTENT_ENTRY_PROGRAMMATIC_API,
        );
        assert!(!lease.is_null());
        assert_eq!(
            typora_core_shadow_intent_lease_validate(document, lease, start, end),
            1
        );
        assert_eq!(
            typora_core_shadow_intent_lease_validate(document, lease, start + 1, end),
            CORE_SHADOW_ERROR_INVALID_INTENT_LEASE
        );
        assert!(
            typora_core_shadow_intent_lease_selection_status_consume(document, lease, start, end)
                > 0
        );
        assert_eq!(
            typora_core_shadow_intent_lease_validate(document, lease, start, end),
            CORE_SHADOW_ERROR_CONSUMED_INTENT_LEASE
        );
        assert_eq!(
            typora_core_shadow_intent_lease_structural_status_consume(document, lease, start, end),
            CORE_SHADOW_ERROR_CONSUMED_INTENT_LEASE
        );
        typora_core_shadow_intent_lease_release(lease);

        for entry in [
            CORE_SHADOW_INTENT_ENTRY_KEYBOARD_ONE_SHOT,
            CORE_SHADOW_INTENT_ENTRY_ACCESSIBILITY_ACTION,
        ] {
            let lease = typora_core_shadow_intent_lease_acquire(
                document,
                -1,
                start,
                end,
                CORE_SHADOW_PROVENANCE_PROGRAMMATIC,
                entry,
            );
            assert!(!lease.is_null());
            assert!(
                typora_core_shadow_intent_lease_structural_status_consume(
                    document, lease, start, end
                ) > 0
            );
            assert_eq!(
                typora_core_shadow_intent_lease_structural_status_consume(
                    document, lease, start, end
                ),
                CORE_SHADOW_ERROR_CONSUMED_INTENT_LEASE
            );
            typora_core_shadow_intent_lease_release(lease);
        }

        let capacity_lease = typora_core_shadow_intent_lease_acquire(
            document,
            -1,
            start,
            end,
            CORE_SHADOW_PROVENANCE_PROGRAMMATIC,
            CORE_SHADOW_INTENT_ENTRY_PROGRAMMATIC_API,
        );
        let mut sentinel = CoreSegmentedRange {
            construct_index: 77,
            kind: 77,
            canonical_start: 77,
            canonical_end: 77,
        };
        assert_eq!(
            typora_core_shadow_intent_lease_structural_write_consume(
                document,
                capacity_lease,
                start,
                end,
                &mut sentinel,
                0,
            ),
            CORE_SHADOW_ERROR_CAPACITY
        );
        assert_eq!(sentinel.construct_index, 77);
        typora_core_shadow_intent_lease_release(capacity_lease);

        let stale_lease = typora_core_shadow_intent_lease_acquire(
            document,
            -1,
            start,
            end,
            CORE_SHADOW_PROVENANCE_PROGRAMMATIC,
            CORE_SHADOW_INTENT_ENTRY_PROGRAMMATIC_API,
        );
        let replacement = "x";
        let mut inverse_start = 0usize;
        let mut inverse_end = 0usize;
        let mut inverse = CoreByteBuffer {
            ptr: std::ptr::null_mut(),
            len: 0,
            capacity: 0,
        };
        assert_eq!(
            typora_core_document_apply_edit(
                document,
                2,
                3,
                replacement.as_ptr(),
                replacement.len(),
                &mut inverse_start,
                &mut inverse_end,
                &mut inverse,
            ),
            1
        );
        typora_core_byte_buffer_free(inverse);
        assert_eq!(
            typora_core_shadow_intent_lease_validate(document, stale_lease, start, end),
            CORE_SHADOW_ERROR_INVALID_INTENT_LEASE
        );
        typora_core_shadow_intent_lease_release(stale_lease);
        typora_core_document_free(document);
    }
}

#[test]
fn ffi_projection_epoch_snapshot_and_intent_lease_matrix() {
    unsafe {
        let source = "> **a\n> b**";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        assert!(!document.is_null());
        assert_eq!(typora_core_document_shadow_projection_epoch(document), 0);
        let snapshot = typora_core_shadow_snapshot_acquire(document, -1);
        assert!(!snapshot.is_null());
        assert!(typora_core_shadow_snapshot_projection_span_count(snapshot) > 0);
        let envelope = shadow_envelope(document, -1);
        let lease = typora_core_shadow_intent_lease_acquire(
            document,
            -1,
            envelope.content_visual_start,
            envelope.content_visual_end,
            CORE_SHADOW_PROVENANCE_PROGRAMMATIC,
            CORE_SHADOW_INTENT_ENTRY_PROGRAMMATIC_API,
        );
        assert!(!lease.is_null());
        assert_eq!(
            typora_core_shadow_intent_lease_validate(
                document,
                lease,
                envelope.content_visual_start,
                envelope.content_visual_end,
            ),
            1
        );

        assert_eq!(
            typora_core_document_shadow_projection_epoch_advance(document),
            1
        );
        assert_eq!(typora_core_document_shadow_projection_epoch(document), 1);
        assert_eq!(
            typora_core_shadow_snapshot_projection_span_count(snapshot),
            CORE_SHADOW_ERROR_STALE_SNAPSHOT_VERSION
        );
        assert_eq!(
            typora_core_shadow_intent_lease_validate(
                document,
                lease,
                envelope.content_visual_start,
                envelope.content_visual_end,
            ),
            CORE_SHADOW_ERROR_INVALID_INTENT_LEASE
        );
        typora_core_shadow_snapshot_release(snapshot);
        typora_core_shadow_intent_lease_release(lease);

        let fresh_snapshot = typora_core_shadow_snapshot_acquire(document, -1);
        assert!(typora_core_shadow_snapshot_projection_span_count(fresh_snapshot) > 0);
        let fresh_lease = typora_core_shadow_intent_lease_acquire(
            document,
            -1,
            envelope.content_visual_start,
            envelope.content_visual_end,
            CORE_SHADOW_PROVENANCE_PROGRAMMATIC,
            CORE_SHADOW_INTENT_ENTRY_PROGRAMMATIC_API,
        );
        assert_eq!(
            typora_core_shadow_intent_lease_validate(
                document,
                fresh_lease,
                envelope.content_visual_start,
                envelope.content_visual_end,
            ),
            1
        );

        let replacement = "x";
        let mut inverse_start = 0usize;
        let mut inverse_end = 0usize;
        let mut inverse = CoreByteBuffer {
            ptr: std::ptr::null_mut(),
            len: 0,
            capacity: 0,
        };
        assert_eq!(
            typora_core_document_apply_edit(
                document,
                2,
                3,
                replacement.as_ptr(),
                replacement.len(),
                &mut inverse_start,
                &mut inverse_end,
                &mut inverse,
            ),
            1
        );
        assert_eq!(typora_core_document_shadow_projection_epoch(document), 1);
        assert_eq!(
            typora_core_shadow_snapshot_projection_span_count(fresh_snapshot),
            CORE_SHADOW_ERROR_STALE_SNAPSHOT_VERSION
        );
        assert_eq!(
            typora_core_shadow_intent_lease_validate(
                document,
                fresh_lease,
                envelope.content_visual_start,
                envelope.content_visual_end,
            ),
            CORE_SHADOW_ERROR_INVALID_INTENT_LEASE
        );
        typora_core_byte_buffer_free(inverse);
        typora_core_shadow_snapshot_release(fresh_snapshot);
        typora_core_shadow_intent_lease_release(fresh_lease);
        typora_core_document_free(document);
    }
}

#[test]
fn ffi_projection_controller_skeleton_contract_matrix() {
    unsafe {
        let source = "> **a\n> b**";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        assert!(!document.is_null());
        assert_eq!(
            typora_core::typora_core_document_projection_model(document),
            typora_core::CORE_PROJECTION_MODEL_LEGACY
        );
        assert_eq!(typora_core_document_shadow_projection_epoch(document), 0);
        assert_eq!(
            typora_core::typora_core_document_projection_commit_validate(document, 999),
            typora_core::CORE_PROJECTION_COMMIT_REJECT_UNSUPPORTED_MODEL
        );
        assert_eq!(
            typora_core::typora_core_document_projection_commit_validate(
                document,
                typora_core::CORE_PROJECTION_MODEL_LEGACY
            ),
            typora_core::CORE_PROJECTION_COMMIT_REJECT_SAME_MODEL
        );
        assert_eq!(
            typora_core::typora_core_document_projection_commit_validate(
                document,
                typora_core::CORE_PROJECTION_MODEL_EXPLICIT_SHADOW
            ),
            1
        );
        assert_eq!(
            typora_core::typora_core_document_projection_commit(
                document,
                typora_core::CORE_PROJECTION_MODEL_EXPLICIT_SHADOW
            ),
            typora_core::CORE_PROJECTION_COMMIT_REJECT_UNIMPLEMENTED
        );
        assert_eq!(
            typora_core::typora_core_document_projection_model(document),
            typora_core::CORE_PROJECTION_MODEL_LEGACY
        );
        assert_eq!(typora_core_document_shadow_projection_epoch(document), 0);

        let snapshot = typora_core_shadow_snapshot_acquire(document, -1);
        assert!(typora_core_shadow_snapshot_projection_span_count(snapshot) > 0);
        assert_eq!(
            typora_core::typora_core_document_projection_commit(
                document,
                typora_core::CORE_PROJECTION_MODEL_EXPLICIT_SHADOW
            ),
            typora_core::CORE_PROJECTION_COMMIT_REJECT_UNIMPLEMENTED
        );
        assert!(typora_core_shadow_snapshot_projection_span_count(snapshot) > 0);
        assert_eq!(
            typora_core_document_shadow_projection_epoch_advance(document),
            1
        );
        assert_eq!(
            typora_core_shadow_snapshot_projection_span_count(snapshot),
            CORE_SHADOW_ERROR_STALE_SNAPSHOT_VERSION
        );
        typora_core_shadow_snapshot_release(snapshot);
        typora_core_document_free(document);
    }
}

#[test]
fn ffi_shadow_mapping_remap_contract_matrix() {
    unsafe {
        let source = "> **a\n> b**";
        let document = typora_core_document_new(source.as_ptr(), source.len());
        assert!(!document.is_null());
        let mut visual = usize::MAX;
        assert_eq!(
            typora_core::typora_core_shadow_map_canonical_to_visual(document, -1, 4, &mut visual),
            1
        );
        assert_eq!(visual, 2);
        assert_eq!(
            typora_core::typora_core_shadow_map_canonical_to_visual(document, -1, 3, &mut visual),
            typora_core::CORE_SHADOW_ERROR_NO_EXACT_CANONICAL_VISUAL_MAPPING
        );
        let mut canonical = usize::MAX;
        assert_eq!(
            typora_core::typora_core_shadow_map_visual_to_canonical(
                document,
                -1,
                2,
                &mut canonical
            ),
            typora_core::CORE_SHADOW_ERROR_AMBIGUOUS_VISUAL_CANONICAL_MAPPING
        );

        let mut anchor = usize::MAX;
        let mut active = usize::MAX;
        assert_eq!(
            typora_core::typora_core_shadow_remap_canonical_selection(
                document,
                -1,
                4,
                5,
                &mut anchor,
                &mut active,
            ),
            1
        );
        assert_eq!((anchor, active), (2, 3));
        assert_eq!(
            typora_core::typora_core_shadow_remap_canonical_selection(
                document,
                -1,
                3,
                5,
                &mut anchor,
                &mut active,
            ),
            typora_core::CORE_SHADOW_ERROR_NO_EXACT_CANONICAL_VISUAL_MAPPING
        );

        assert_eq!(
            typora_core::typora_core_shadow_map_canonical_to_visual(document, 4, 4, &mut visual),
            1
        );
        assert_eq!(visual, 4);
        assert_eq!(
            typora_core::typora_core_shadow_map_visual_to_canonical(document, 4, 4, &mut canonical),
            1
        );
        assert_eq!(canonical, 4);

        let snapshot = typora_core_shadow_snapshot_acquire(document, -1);
        let epoch0 = typora_core_document_shadow_projection_epoch(document);
        assert!(typora_core_shadow_snapshot_projection_span_count(snapshot) > 0);
        assert_eq!(
            typora_core_document_shadow_projection_epoch_advance(document),
            epoch0 + 1
        );
        assert_eq!(
            typora_core_shadow_snapshot_projection_span_count(snapshot),
            CORE_SHADOW_ERROR_STALE_SNAPSHOT_VERSION
        );
        typora_core_shadow_snapshot_release(snapshot);
        typora_core_document_free(document);

        for source in ["> **a\r\n> b**", "> **中\n> 文**", "> **e\u{301}\n> x**"] {
            let document = typora_core_document_new(source.as_ptr(), source.len());
            let mut out = 0usize;
            assert_eq!(
                typora_core::typora_core_shadow_map_canonical_to_visual(document, 4, 4, &mut out),
                1
            );
            assert_eq!(
                typora_core::typora_core_shadow_map_canonical_to_visual(document, -1, 3, &mut out),
                typora_core::CORE_SHADOW_ERROR_NO_EXACT_CANONICAL_VISUAL_MAPPING
            );
            typora_core_document_free(document);
        }
    }
}
