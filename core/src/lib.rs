use std::fmt;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BlockKind {
    Paragraph,
    AtxHeading { level: usize },
    UnorderedListItem,
    Quote,
    FencedCode { marker: char },
    IndentedCode,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Block {
    pub kind: BlockKind,
    pub start: usize,
    pub end: usize,
    pub line_start: usize,
    pub line_end: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Document {
    source: String,
    blocks: Vec<Block>,
}

impl Document {
    pub fn source(&self) -> &str {
        &self.source
    }

    pub fn blocks(&self) -> &[Block] {
        &self.blocks
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Line {
    start: usize,
    content_end: usize,
    end: usize,
}

impl Line {
    fn text<'a>(&self, source: &'a str) -> &'a str {
        &source[self.start..self.content_end]
    }
}

fn lines(source: &str) -> Vec<Line> {
    let mut result = Vec::new();
    let mut start = 0;
    for (index, byte) in source.bytes().enumerate() {
        if byte == b'\n' {
            result.push(Line {
                start,
                content_end: index,
                end: index + 1,
            });
            start = index + 1;
        }
    }
    if start < source.len() || source.is_empty() {
        result.push(Line {
            start,
            content_end: source.len(),
            end: source.len(),
        });
    }
    result
}

fn is_blank(text: &str) -> bool {
    text.bytes().all(|byte| byte == b' ' || byte == b'\t')
}

fn is_indented_code_text(text: &str) -> bool {
    (text.starts_with("    ") || text.starts_with('\t')) && !text.trim().is_empty()
}

fn fence_marker(text: &str) -> Option<char> {
    let leading_spaces = text.bytes().take_while(|byte| *byte == b' ').count();
    if leading_spaces > 3 {
        return None;
    }
    let trimmed = text.trim_start();
    if trimmed.starts_with("```") {
        Some('`')
    } else if trimmed.starts_with("~~~") {
        Some('~')
    } else {
        None
    }
}

fn scan_blocks(source: &str) -> Vec<Block> {
    let source_lines = lines(source);
    let mut blocks = Vec::new();
    let mut index = 0;

    while index < source_lines.len() {
        let line = source_lines[index];
        let text = line.text(source);
        if is_blank(text) {
            index += 1;
            continue;
        }

        if let Some(marker) = fence_marker(text) {
            let start_line = index;
            let mut end_line = index;
            index += 1;
            while index < source_lines.len() {
                end_line = index;
                let closes = fence_marker(source_lines[index].text(source)) == Some(marker);
                index += 1;
                if closes {
                    break;
                }
            }
            blocks.push(Block {
                kind: BlockKind::FencedCode { marker },
                start: line.start,
                end: source_lines[end_line].end,
                line_start: start_line,
                line_end: end_line,
            });
            continue;
        }

        let starts_indented_code = is_indented_code_text(text)
            && (index == 0 || is_blank(source_lines[index - 1].text(source)));
        if starts_indented_code {
            let start_line = index;
            let mut end_line = index;
            index += 1;
            while index < source_lines.len() {
                let continuation_text = source_lines[index].text(source);
                if is_indented_code_text(continuation_text) {
                    end_line = index;
                    index += 1;
                } else if is_blank(continuation_text) {
                    let mut lookahead = index;
                    while lookahead < source_lines.len()
                        && is_blank(source_lines[lookahead].text(source))
                    {
                        lookahead += 1;
                    }
                    let has_indented_continuation = source_lines
                        .get(lookahead)
                        .map(|next| is_indented_code_text(next.text(source)))
                        .unwrap_or(false);
                    if has_indented_continuation {
                        end_line = index;
                        index += 1;
                    } else {
                        break;
                    }
                } else {
                    break;
                }
            }
            blocks.push(Block {
                kind: BlockKind::IndentedCode,
                start: line.start,
                end: source_lines[end_line].end,
                line_start: start_line,
                line_end: end_line,
            });
            continue;
        }

        let kind = if let Some(heading) = atx_heading_level(text) {
            BlockKind::AtxHeading { level: heading }
        } else if unordered_list_item(text) {
            BlockKind::UnorderedListItem
        } else if text.trim_start().starts_with('>') {
            BlockKind::Quote
        } else {
            BlockKind::Paragraph
        };
        blocks.push(Block {
            kind,
            start: line.start,
            end: line.end,
            line_start: index,
            line_end: index,
        });
        index += 1;
    }

    blocks
}

fn atx_heading_level(text: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut level = 0;
    while level < bytes.len() && bytes[level] == b'#' {
        level += 1;
    }
    if (1..=6).contains(&level)
        && bytes
            .get(level)
            .map(|byte| *byte == b' ' || *byte == b'\t')
            .unwrap_or(false)
    {
        Some(level)
    } else {
        None
    }
}

fn unordered_list_item(text: &str) -> bool {
    let trimmed = text.trim_start();
    let bytes = trimmed.as_bytes();
    bytes.len() >= 2
        && matches!(bytes[0], b'-' | b'+' | b'*')
        && (bytes[1] == b' ' || bytes[1] == b'\t')
}

pub fn parse_document(source: &str) -> Document {
    Document {
        source: source.to_string(),
        blocks: scan_blocks(source),
    }
}

pub fn serialize_document(document: &Document) -> String {
    document.source.clone()
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Edit {
    pub start: usize,
    pub end: usize,
    pub replacement: String,
}

impl Edit {
    pub fn insert(offset: usize, text: impl Into<String>) -> Self {
        Self {
            start: offset,
            end: offset,
            replacement: text.into(),
        }
    }

    pub fn delete(start: usize, end: usize) -> Self {
        Self {
            start,
            end,
            replacement: String::new(),
        }
    }

    pub fn replace(start: usize, end: usize, replacement: impl Into<String>) -> Self {
        Self {
            start,
            end,
            replacement: replacement.into(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EditError {
    InvalidRange {
        start: usize,
        end: usize,
        len: usize,
    },
    NotUtf8Boundary {
        offset: usize,
    },
}

impl fmt::Display for EditError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidRange { start, end, len } => {
                write!(
                    formatter,
                    "invalid edit range {start}..{end} for source length {len}"
                )
            }
            Self::NotUtf8Boundary { offset } => {
                write!(formatter, "offset {offset} is not a UTF-8 boundary")
            }
        }
    }
}

impl std::error::Error for EditError {}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EditTransaction {
    pub inverse: Edit,
    pub source_before: String,
    pub source_after: String,
}

pub fn apply_edit(document: &mut Document, edit: &Edit) -> Result<EditTransaction, EditError> {
    let source_before = document.source.clone();
    let len = source_before.len();
    if edit.start > edit.end || edit.end > len {
        return Err(EditError::InvalidRange {
            start: edit.start,
            end: edit.end,
            len,
        });
    }
    if !source_before.is_char_boundary(edit.start) {
        return Err(EditError::NotUtf8Boundary { offset: edit.start });
    }
    if !source_before.is_char_boundary(edit.end) {
        return Err(EditError::NotUtf8Boundary { offset: edit.end });
    }

    let removed = source_before[edit.start..edit.end].to_string();
    let mut source_after = source_before.clone();
    source_after.replace_range(edit.start..edit.end, &edit.replacement);
    *document = parse_document(&source_after);

    Ok(EditTransaction {
        inverse: Edit {
            start: edit.start,
            end: edit.start + edit.replacement.len(),
            replacement: removed,
        },
        source_before,
        source_after,
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InlineRole {
    Text,
    StrongOpen,
    StrongContent,
    StrongClose,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProjectionVisibility {
    Visible,
    HiddenWhenIdle,
    ExpandedAtCaret,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InlineSpan {
    pub start: usize,
    pub end: usize,
    pub role: InlineRole,
    pub visibility: ProjectionVisibility,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProjectedBlock {
    pub block_index: usize,
    pub kind: BlockKind,
    pub start: usize,
    pub end: usize,
    pub inline_spans: Vec<InlineSpan>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Projection {
    pub blocks: Vec<ProjectedBlock>,
}

#[derive(Clone, Copy, Debug)]
struct StrongSpan {
    open_start: usize,
    content_start: usize,
    content_end: usize,
    close_end: usize,
}

fn strong_spans(text: &str, base: usize) -> Vec<StrongSpan> {
    let bytes = text.as_bytes();
    let mut spans = Vec::new();
    let mut index = 0;
    while index + 1 < bytes.len() {
        if bytes[index] != b'*' || bytes[index + 1] != b'*' {
            index += 1;
            continue;
        }
        let content_start = index + 2;
        let mut close = content_start;
        let mut found = None;
        while close + 1 < bytes.len() {
            if bytes[close] == b'*' && bytes[close + 1] == b'*' {
                found = Some(close);
                break;
            }
            close += 1;
        }
        if let Some(close_start) = found {
            if close_start > content_start {
                spans.push(StrongSpan {
                    open_start: base + index,
                    content_start: base + content_start,
                    content_end: base + close_start,
                    close_end: base + close_start + 2,
                });
            }
            index = close_start + 2;
        } else {
            break;
        }
    }
    spans
}

fn project_inline_spans(
    document: &Document,
    block: &Block,
    caret: Option<usize>,
) -> Vec<InlineSpan> {
    if matches!(
        block.kind,
        BlockKind::FencedCode { .. } | BlockKind::IndentedCode
    ) {
        return Vec::new();
    }
    let text = &document.source[block.start..block.end];
    let mut spans = Vec::new();
    for strong in strong_spans(text, block.start) {
        let inside = caret
            .map(|offset| offset >= strong.open_start && offset <= strong.close_end)
            .unwrap_or(false);
        let visibility = if inside {
            ProjectionVisibility::ExpandedAtCaret
        } else {
            ProjectionVisibility::HiddenWhenIdle
        };
        spans.push(InlineSpan {
            start: strong.open_start,
            end: strong.open_start + 2,
            role: InlineRole::StrongOpen,
            visibility,
        });
        spans.push(InlineSpan {
            start: strong.content_start,
            end: strong.content_end,
            role: InlineRole::StrongContent,
            visibility: ProjectionVisibility::Visible,
        });
        spans.push(InlineSpan {
            start: strong.content_end,
            end: strong.close_end,
            role: InlineRole::StrongClose,
            visibility,
        });
    }
    spans
}

pub fn project_document(document: &Document) -> Projection {
    project_document_with_caret(document, None)
}

pub fn project_document_at_caret(document: &Document, caret: usize) -> Projection {
    project_document_with_caret(document, Some(caret))
}

fn project_document_with_caret(document: &Document, caret: Option<usize>) -> Projection {
    Projection {
        blocks: document
            .blocks
            .iter()
            .enumerate()
            .map(|(block_index, block)| ProjectedBlock {
                block_index,
                kind: block.kind.clone(),
                start: block.start,
                end: block.end,
                inline_spans: project_inline_spans(document, block, caret),
            })
            .collect(),
    }
}

pub fn apply_command(document: &mut Document, edit: &Edit) -> Result<EditTransaction, EditError> {
    apply_edit(document, edit)
}

// FFI contract:
// - All strings are UTF-8 byte slices passed as pointer + length; they are not required to be NUL-terminated.
// - Null document pointers are invalid. Null byte pointers are allowed only when the matching length is zero.
// - Opaque document pointers returned by typora_core_document_new are owned by the caller and must be freed
//   exactly once with typora_core_document_free.
// - CoreByteBuffer values returned through out parameters are owned by the caller and must be freed exactly once
//   with typora_core_byte_buffer_free, including buffers returned for successful edit inverses.
// - Functions do not retain pointers passed by the caller. Output arrays/buffers are written only when capacity
//   is sufficient; count-query/write pairs avoid allocation-size guessing.
// - Serialization/edit functions return 1 on success or a nonpositive error. Projection write returns a
//   nonnegative written count on success or a negative error. Error codes: 0 invalid arguments/null pointers;
//   -1 invalid UTF-8 input; -2 invalid edit range; -3 non-boundary UTF-8 edit offset; -4 output capacity too small.

#[repr(C)]
pub struct CoreByteBuffer {
    pub ptr: *mut u8,
    pub len: usize,
    pub capacity: usize,
}

impl CoreByteBuffer {
    fn empty() -> Self {
        Self {
            ptr: std::ptr::null_mut(),
            len: 0,
            capacity: 0,
        }
    }

    fn from_vec(mut bytes: Vec<u8>) -> Self {
        if bytes.is_empty() {
            return Self::empty();
        }
        let buffer = Self {
            ptr: bytes.as_mut_ptr(),
            len: bytes.len(),
            capacity: bytes.capacity(),
        };
        std::mem::forget(bytes);
        buffer
    }
}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CoreSyntaxSpan {
    pub start: usize,
    pub end: usize,
    pub role: i32,
    pub visibility: i32,
    pub block_index: usize,
}

fn core_bytes_from_slice(bytes: &[u8]) -> CoreByteBuffer {
    CoreByteBuffer::from_vec(bytes.to_vec())
}

/// # Safety
/// `ptr` must be valid for `len` bytes when `len > 0`. The caller owns the input buffer.
#[no_mangle]
pub unsafe extern "C" fn typora_core_byte_buffer_free(buffer: CoreByteBuffer) {
    if !buffer.ptr.is_null() && buffer.capacity != 0 {
        drop(Vec::from_raw_parts(buffer.ptr, buffer.len, buffer.capacity));
    }
}

/// # Safety
/// `source` must point to `source_len` readable bytes when nonzero. Returns null for invalid UTF-8 or allocation failure.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_new(
    source: *const u8,
    source_len: usize,
) -> *mut Document {
    if source.is_null() && source_len != 0 {
        return std::ptr::null_mut();
    }
    let bytes = if source_len == 0 {
        &[][..]
    } else {
        std::slice::from_raw_parts(source, source_len)
    };
    let Ok(source) = std::str::from_utf8(bytes) else {
        return std::ptr::null_mut();
    };
    Box::into_raw(Box::new(parse_document(source)))
}

/// Parses a document with the same ownership contract as typora_core_document_new.
///
/// # Safety
/// `source` must point to `source_len` readable bytes when nonzero.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_parse(
    source: *const u8,
    source_len: usize,
) -> *mut Document {
    typora_core_document_new(source, source_len)
}

/// # Safety
/// `document` must be a pointer returned by typora_core_document_new, or null. It is consumed exactly once.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_free(document: *mut Document) {
    if !document.is_null() {
        drop(Box::from_raw(document));
    }
}

/// # Safety
/// `document` must be a valid document pointer. `out` must be a valid writable out parameter.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_serialize(
    document: *const Document,
    out: *mut CoreByteBuffer,
) -> i32 {
    if document.is_null() || out.is_null() {
        return 0;
    }
    *out = core_bytes_from_slice((*document).source().as_bytes());
    1
}

fn copy_inverse_to_out(inverse: String, out: *mut CoreByteBuffer) -> i32 {
    if out.is_null() {
        return 0;
    }
    unsafe { *out = CoreByteBuffer::from_vec(inverse.into_bytes()) };
    1
}

/// Applies a UTF-8 byte-range replacement and returns inverse range metadata. On success,
/// `inverse_replacement` owns the bytes needed to undo the edit.
///
/// # Safety
/// All pointers must satisfy the FFI contract at the top of this section.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_apply_edit(
    document: *mut Document,
    start: usize,
    end: usize,
    replacement: *const u8,
    replacement_len: usize,
    inverse_start: *mut usize,
    inverse_end: *mut usize,
    inverse_replacement: *mut CoreByteBuffer,
) -> i32 {
    if document.is_null()
        || inverse_start.is_null()
        || inverse_end.is_null()
        || inverse_replacement.is_null()
    {
        return 0;
    }
    *inverse_start = 0;
    *inverse_end = 0;
    *inverse_replacement = CoreByteBuffer::empty();
    if replacement.is_null() && replacement_len != 0 {
        return 0;
    }
    let replacement_bytes = if replacement_len == 0 {
        &[][..]
    } else {
        std::slice::from_raw_parts(replacement, replacement_len)
    };
    let Ok(replacement_text) = std::str::from_utf8(replacement_bytes) else {
        return -1;
    };
    let edit = Edit::replace(start, end, replacement_text);
    match apply_edit(&mut *document, &edit) {
        Ok(transaction) => {
            *inverse_start = transaction.inverse.start;
            *inverse_end = transaction.inverse.end;
            copy_inverse_to_out(transaction.inverse.replacement, inverse_replacement)
        }
        Err(EditError::InvalidRange { .. }) => -2,
        Err(EditError::NotUtf8Boundary { .. }) => -3,
    }
}

/// # Safety
/// Convenience insert wrapper with the same contract as typora_core_document_apply_edit.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_insert(
    document: *mut Document,
    offset: usize,
    replacement: *const u8,
    replacement_len: usize,
    inverse_start: *mut usize,
    inverse_end: *mut usize,
    inverse_replacement: *mut CoreByteBuffer,
) -> i32 {
    typora_core_document_apply_edit(
        document,
        offset,
        offset,
        replacement,
        replacement_len,
        inverse_start,
        inverse_end,
        inverse_replacement,
    )
}

/// # Safety
/// Convenience delete wrapper with the same contract as typora_core_document_apply_edit.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_delete(
    document: *mut Document,
    start: usize,
    end: usize,
    inverse_start: *mut usize,
    inverse_end: *mut usize,
    inverse_replacement: *mut CoreByteBuffer,
) -> i32 {
    typora_core_document_apply_edit(
        document,
        start,
        end,
        std::ptr::null(),
        0,
        inverse_start,
        inverse_end,
        inverse_replacement,
    )
}

fn projection_spans(document: &Document, caret: Option<usize>) -> Vec<CoreSyntaxSpan> {
    let projection = project_document_with_caret(document, caret);
    let mut spans = Vec::new();
    for block in projection.blocks {
        for span in block.inline_spans {
            spans.push(CoreSyntaxSpan {
                start: span.start,
                end: span.end,
                role: match span.role {
                    InlineRole::Text => 0,
                    InlineRole::StrongOpen => 1,
                    InlineRole::StrongContent => 2,
                    InlineRole::StrongClose => 3,
                },
                visibility: match span.visibility {
                    ProjectionVisibility::Visible => 0,
                    ProjectionVisibility::HiddenWhenIdle => 1,
                    ProjectionVisibility::ExpandedAtCaret => 2,
                },
                block_index: block.block_index,
            });
        }
    }
    spans
}

fn caret_from_ffi(caret_offset: isize) -> Option<usize> {
    if caret_offset < 0 {
        None
    } else {
        Some(caret_offset as usize)
    }
}

/// # Safety
/// `document` must be a valid document pointer.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_projection_span_count(
    document: *const Document,
    caret_offset: isize,
) -> usize {
    if document.is_null() {
        return 0;
    }
    projection_spans(&*document, caret_from_ffi(caret_offset)).len()
}

/// Writes projection spans in ascending document order. `caret_offset < 0` means no active caret.
///
/// # Safety
/// `out` must be writable for `capacity` CoreSyntaxSpan values when capacity is nonzero.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_projection_write(
    document: *const Document,
    caret_offset: isize,
    out: *mut CoreSyntaxSpan,
    capacity: usize,
) -> i32 {
    if document.is_null() || (out.is_null() && capacity != 0) {
        return 0;
    }
    let spans = projection_spans(&*document, caret_from_ffi(caret_offset));
    if spans.len() > capacity {
        return -4;
    }
    if !spans.is_empty() {
        std::ptr::copy_nonoverlapping(spans.as_ptr(), out, spans.len());
    }
    spans.len() as i32
}
