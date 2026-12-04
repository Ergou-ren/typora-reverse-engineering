use typora_core::{
    typora_core_byte_buffer_free, typora_core_document_apply_edit, typora_core_document_delete,
    typora_core_document_free, typora_core_document_insert, typora_core_document_new,
    typora_core_document_parse, typora_core_document_projection_span_count,
    typora_core_document_projection_write, typora_core_document_serialize, CoreByteBuffer,
    CoreSyntaxSpan,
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
        assert_eq!(typora_core_document_projection_span_count(document, -1), 3);

        let mut spans = [CoreSyntaxSpan {
            start: 0,
            end: 0,
            role: 0,
            visibility: 0,
            block_index: 0,
        }; 3];
        assert_eq!(
            typora_core_document_projection_write(document, -1, spans.as_mut_ptr(), spans.len()),
            3
        );
        assert_eq!((spans[0].role, spans[0].visibility), (1, 1));
        assert_eq!((spans[1].role, spans[1].visibility), (2, 0));
        assert_eq!((spans[2].role, spans[2].visibility), (3, 1));

        let caret = source.find("bold").unwrap() + 1;
        assert_eq!(
            typora_core_document_projection_write(
                document,
                caret as isize,
                spans.as_mut_ptr(),
                spans.len()
            ),
            3
        );
        assert_eq!(spans[0].visibility, 2);
        assert_eq!(spans[2].visibility, 2);

        assert_eq!(
            typora_core_document_projection_write(document, -1, spans.as_mut_ptr(), 2),
            -4
        );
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
