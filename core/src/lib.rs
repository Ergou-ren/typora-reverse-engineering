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
    /// Inclusive canonical UTF-8 byte offset.
    pub start: usize,
    /// Exclusive canonical UTF-8 byte offset.
    pub end: usize,
    /// Inclusive zero-based line index.
    pub line_start: usize,
    /// Inclusive zero-based line index.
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
    let bytes = source.as_bytes();
    for (index, byte) in bytes.iter().copied().enumerate() {
        if byte == b'\n' {
            let content_end = if index > start && bytes[index - 1] == b'\r' {
                index - 1
            } else {
                index
            };
            result.push(Line {
                start,
                content_end,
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
pub enum ProjectionRole {
    Text,
    StrongOpen,
    StrongContent,
    StrongClose,
    BlockMarker,
    Blank,
    LineEnding,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProjectionVisibility {
    Visible,
    HiddenWhenIdle,
    ExpandedAtCaret,
}

/// One source-covering projection span. Canonical and visual ends are exclusive byte offsets.
/// Hidden spans have an empty visual range (`visual_start == visual_end`). `block_index` is
/// `usize::MAX` for bytes that are not owned by a scanned block, such as inter-block blank lines.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProjectionSpan {
    pub canonical_start: usize,
    pub canonical_end: usize,
    pub visual_start: usize,
    pub visual_end: usize,
    pub role: ProjectionRole,
    pub visibility: ProjectionVisibility,
    pub block_index: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Projection {
    pub spans: Vec<ProjectionSpan>,
    pub visual_text: String,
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

#[derive(Clone, Debug)]
struct LineProjectionContext {
    block_index: Option<usize>,
    kind: Option<BlockKind>,
    is_first_line: bool,
    is_last_line: bool,
}

fn line_projection_contexts(document: &Document, line_count: usize) -> Vec<LineProjectionContext> {
    let mut contexts = vec![
        LineProjectionContext {
            block_index: None,
            kind: None,
            is_first_line: false,
            is_last_line: false,
        };
        line_count
    ];
    for (block_index, block) in document.blocks.iter().enumerate() {
        for line_index in block.line_start..=block.line_end {
            if let Some(context) = contexts.get_mut(line_index) {
                context.block_index = Some(block_index);
                context.kind = Some(block.kind.clone());
                context.is_first_line = line_index == block.line_start;
                context.is_last_line = line_index == block.line_end;
            }
        }
    }
    contexts
}

fn marker_prefix_len(source: &str, line: Line, context: &LineProjectionContext) -> usize {
    let text = line.text(source);
    match context.kind {
        Some(BlockKind::AtxHeading { level }) => {
            let mut end = level.min(text.len());
            if text
                .as_bytes()
                .get(end)
                .map(|byte| *byte == b' ' || *byte == b'\t')
                .unwrap_or(false)
            {
                end += 1;
            }
            end
        }
        Some(BlockKind::UnorderedListItem) => {
            let bytes = text.as_bytes();
            let mut end = bytes.iter().take_while(|byte| **byte == b' ').count();
            if end < bytes.len() {
                end += 1;
                if bytes
                    .get(end)
                    .map(|byte| *byte == b' ' || *byte == b'\t')
                    .unwrap_or(false)
                {
                    end += 1;
                }
            }
            end.min(text.len())
        }
        Some(BlockKind::Quote) => {
            let bytes = text.as_bytes();
            let mut end = bytes.iter().take_while(|byte| **byte == b' ').count();
            if bytes.get(end) == Some(&b'>') {
                end += 1;
                if bytes
                    .get(end)
                    .map(|byte| *byte == b' ' || *byte == b'\t')
                    .unwrap_or(false)
                {
                    end += 1;
                }
            }
            end.min(text.len())
        }
        Some(BlockKind::FencedCode { marker }) => {
            if context.is_first_line
                || (context.is_last_line
                    && !context.is_first_line
                    && fence_marker(text) == Some(marker))
            {
                text.len()
            } else {
                0
            }
        }
        Some(BlockKind::IndentedCode) => {
            if text.starts_with("    ") {
                4
            } else if text.starts_with('\t') {
                1
            } else {
                0
            }
        }
        _ => 0,
    }
}

#[derive(Clone, Copy, Debug)]
struct RawProjectionSpan {
    canonical_start: usize,
    canonical_end: usize,
    role: ProjectionRole,
    visibility: ProjectionVisibility,
    block_index: usize,
}

fn push_raw_span(
    spans: &mut Vec<RawProjectionSpan>,
    start: usize,
    end: usize,
    role: ProjectionRole,
    visibility: ProjectionVisibility,
    block_index: usize,
) {
    if start < end {
        spans.push(RawProjectionSpan {
            canonical_start: start,
            canonical_end: end,
            role,
            visibility,
            block_index,
        });
    }
}

fn push_text_with_strong_spans(
    spans: &mut Vec<RawProjectionSpan>,
    source: &str,
    start: usize,
    end: usize,
    block_index: usize,
    caret: Option<usize>,
) {
    let mut cursor = start;
    for strong in strong_spans(&source[start..end], start) {
        let inside = caret
            .map(|offset| offset >= strong.open_start && offset <= strong.close_end)
            .unwrap_or(false);
        let visibility = if inside {
            ProjectionVisibility::ExpandedAtCaret
        } else {
            ProjectionVisibility::HiddenWhenIdle
        };
        push_raw_span(
            spans,
            cursor,
            strong.open_start,
            ProjectionRole::Text,
            ProjectionVisibility::Visible,
            block_index,
        );
        push_raw_span(
            spans,
            strong.open_start,
            strong.open_start + 2,
            ProjectionRole::StrongOpen,
            visibility,
            block_index,
        );
        push_raw_span(
            spans,
            strong.content_start,
            strong.content_end,
            ProjectionRole::StrongContent,
            ProjectionVisibility::Visible,
            block_index,
        );
        push_raw_span(
            spans,
            strong.content_end,
            strong.close_end,
            ProjectionRole::StrongClose,
            visibility,
            block_index,
        );
        cursor = strong.close_end;
    }
    push_raw_span(
        spans,
        cursor,
        end,
        ProjectionRole::Text,
        ProjectionVisibility::Visible,
        block_index,
    );
}

fn raw_source_covering_spans(document: &Document, caret: Option<usize>) -> Vec<RawProjectionSpan> {
    let source_lines = lines(&document.source);
    let contexts = line_projection_contexts(document, source_lines.len());
    let mut spans = Vec::new();

    for (line_index, line) in source_lines.iter().copied().enumerate() {
        let context = &contexts[line_index];
        let block_index = context.block_index.unwrap_or(usize::MAX);
        let text = line.text(&document.source);
        let content_start = line.start;
        let content_end = line.content_end;
        let blank = is_blank(text);
        let inline_code = matches!(
            context.kind,
            Some(BlockKind::FencedCode { .. }) | Some(BlockKind::IndentedCode)
        );

        if blank && context.block_index.is_none() {
            push_raw_span(
                &mut spans,
                content_start,
                content_end,
                ProjectionRole::Blank,
                ProjectionVisibility::Visible,
                block_index,
            );
        } else {
            let prefix_len =
                marker_prefix_len(&document.source, line, context).min(content_end - content_start);
            let prefix_end = content_start + prefix_len;
            push_raw_span(
                &mut spans,
                content_start,
                prefix_end,
                ProjectionRole::BlockMarker,
                ProjectionVisibility::Visible,
                block_index,
            );
            if inline_code {
                push_raw_span(
                    &mut spans,
                    prefix_end,
                    content_end,
                    ProjectionRole::Text,
                    ProjectionVisibility::Visible,
                    block_index,
                );
            } else {
                push_text_with_strong_spans(
                    &mut spans,
                    &document.source,
                    prefix_end,
                    content_end,
                    block_index,
                    caret,
                );
            }
        }

        push_raw_span(
            &mut spans,
            line.content_end,
            line.end,
            ProjectionRole::LineEnding,
            ProjectionVisibility::Visible,
            block_index,
        );
    }

    spans
}

fn materialize_projection(document: &Document, raw_spans: Vec<RawProjectionSpan>) -> Projection {
    let mut spans = Vec::with_capacity(raw_spans.len());
    let mut visual_text = String::new();
    for raw in raw_spans {
        let visual_start = visual_text.len();
        if raw.visibility != ProjectionVisibility::HiddenWhenIdle {
            visual_text.push_str(&document.source[raw.canonical_start..raw.canonical_end]);
        }
        let visual_end = visual_text.len();
        spans.push(ProjectionSpan {
            canonical_start: raw.canonical_start,
            canonical_end: raw.canonical_end,
            visual_start,
            visual_end,
            role: raw.role,
            visibility: raw.visibility,
            block_index: raw.block_index,
        });
    }
    Projection { spans, visual_text }
}

pub fn project_document(document: &Document) -> Projection {
    project_document_with_caret(document, None)
}

pub fn project_document_at_caret(document: &Document, caret: usize) -> Projection {
    project_document_with_caret(document, Some(caret))
}

fn project_document_with_caret(document: &Document, caret: Option<usize>) -> Projection {
    materialize_projection(document, raw_source_covering_spans(document, caret))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProjectionMapError {
    OutOfRange,
    NotUtf8Boundary,
    HiddenSyntaxOwnership,
}

pub fn visual_offset_for_canonical_offset(
    projection: &Projection,
    canonical_offset: usize,
) -> Result<usize, ProjectionMapError> {
    let canonical_len = projection
        .spans
        .last()
        .map(|span| span.canonical_end)
        .unwrap_or(0);
    if canonical_offset > canonical_len {
        return Err(ProjectionMapError::OutOfRange);
    }
    if canonical_offset == canonical_len {
        return Ok(projection.visual_text.len());
    }
    for span in &projection.spans {
        if canonical_offset >= span.canonical_start && canonical_offset < span.canonical_end {
            if span.visibility == ProjectionVisibility::HiddenWhenIdle {
                return Ok(span.visual_start);
            }
            return Ok(span.visual_start + canonical_offset - span.canonical_start);
        }
    }
    Err(ProjectionMapError::OutOfRange)
}

pub fn canonical_offset_for_visual_offset(
    projection: &Projection,
    visual_offset: usize,
) -> Result<usize, ProjectionMapError> {
    if visual_offset > projection.visual_text.len() {
        return Err(ProjectionMapError::OutOfRange);
    }
    if !projection.visual_text.is_char_boundary(visual_offset) {
        return Err(ProjectionMapError::NotUtf8Boundary);
    }
    if projection.visual_text.is_empty() {
        return Ok(0);
    }

    // At a visual boundary adjacent to hidden syntax, prefer the following visible span.
    // This makes the start of visually strong text map after the hidden opening delimiter,
    // while a following visible suffix maps after the hidden closing delimiter.
    for span in &projection.spans {
        if span.visual_start == visual_offset
            && span.visual_end > span.visual_start
            && span.visibility != ProjectionVisibility::HiddenWhenIdle
        {
            return Ok(span.canonical_start);
        }
    }
    for span in &projection.spans {
        if visual_offset > span.visual_start
            && visual_offset <= span.visual_end
            && span.visibility != ProjectionVisibility::HiddenWhenIdle
        {
            return Ok(span.canonical_start + visual_offset - span.visual_start);
        }
    }
    Ok(0)
}

/// Maps a visual UTF-8 byte range to a canonical edit range. When an idle-hidden strong
/// construct's entire visible content is covered by the visual selection, the canonical range is
/// expanded to own both hidden delimiters so deletion cannot leave dangling `**` bytes behind.
pub fn canonical_range_for_visual_range(
    projection: &Projection,
    visual_start: usize,
    visual_end: usize,
) -> Result<(usize, usize), ProjectionMapError> {
    if visual_start > visual_end {
        return Err(ProjectionMapError::OutOfRange);
    }
    let mut canonical_start = canonical_offset_for_visual_offset(projection, visual_start)?;
    let mut canonical_end = canonical_offset_for_visual_offset(projection, visual_end)?;

    let mut index = 0;
    while index + 2 < projection.spans.len() {
        let open = &projection.spans[index];
        let content = &projection.spans[index + 1];
        let close = &projection.spans[index + 2];
        let hidden_strong = open.role == ProjectionRole::StrongOpen
            && content.role == ProjectionRole::StrongContent
            && close.role == ProjectionRole::StrongClose
            && open.visibility == ProjectionVisibility::HiddenWhenIdle
            && close.visibility == ProjectionVisibility::HiddenWhenIdle;
        if hidden_strong {
            let covers_visible_content =
                visual_start <= content.visual_start && visual_end >= content.visual_end;
            let intersects_visible_content =
                visual_start < content.visual_end && visual_end > content.visual_start;
            if covers_visible_content {
                canonical_start = canonical_start.min(open.canonical_start);
                canonical_end = canonical_end.max(close.canonical_end);
            } else if intersects_visible_content {
                let fully_inside_content =
                    visual_start >= content.visual_start && visual_end <= content.visual_end;
                if !fully_inside_content {
                    return Err(ProjectionMapError::HiddenSyntaxOwnership);
                }
                if visual_end == content.visual_end {
                    canonical_end = content.canonical_end;
                }
                if visual_start == content.visual_start {
                    canonical_start = content.canonical_start;
                }
            }
        }
        index += 1;
    }
    Ok((canonical_start, canonical_end))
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
// - Document handles are not thread-safe or reentrant; the caller must serialize access to each handle.
// - Projection role codes are stable ABI values: 0 text, 1 strong-open, 2 strong-content, 3 strong-close,
//   4 block-marker, 5 blank, 6 line-ending. Visibility codes: 0 visible, 1 hidden-when-idle, 2 expanded-at-caret.
// - Serialization/edit functions return 1 on success or a nonpositive error. Projection write returns a
//   nonnegative written count on success or a negative error. Error codes: 0 invalid arguments/null pointers;
//   -1 invalid UTF-8 input; -2 invalid edit range; -3 non-boundary UTF-8 edit offset; -4 output capacity too small;
//   -5 visual range would cross hidden syntax without safe structural ownership.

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
    pub canonical_start: usize,
    pub canonical_end: usize,
    pub visual_start: usize,
    pub visual_end: usize,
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

fn projection_role_code(role: ProjectionRole) -> i32 {
    match role {
        ProjectionRole::Text => 0,
        ProjectionRole::StrongOpen => 1,
        ProjectionRole::StrongContent => 2,
        ProjectionRole::StrongClose => 3,
        ProjectionRole::BlockMarker => 4,
        ProjectionRole::Blank => 5,
        ProjectionRole::LineEnding => 6,
    }
}

fn projection_visibility_code(visibility: ProjectionVisibility) -> i32 {
    match visibility {
        ProjectionVisibility::Visible => 0,
        ProjectionVisibility::HiddenWhenIdle => 1,
        ProjectionVisibility::ExpandedAtCaret => 2,
    }
}

fn projection_spans(document: &Document, caret: Option<usize>) -> Vec<CoreSyntaxSpan> {
    project_document_with_caret(document, caret)
        .spans
        .into_iter()
        .map(|span| CoreSyntaxSpan {
            canonical_start: span.canonical_start,
            canonical_end: span.canonical_end,
            visual_start: span.visual_start,
            visual_end: span.visual_end,
            role: projection_role_code(span.role),
            visibility: projection_visibility_code(span.visibility),
            block_index: span.block_index,
        })
        .collect()
}

fn caret_from_ffi(caret_offset: isize) -> Option<usize> {
    if caret_offset < 0 {
        None
    } else {
        Some(caret_offset as usize)
    }
}

/// Returns the projected visual text for a caret state. The visual text is derived from
/// canonical source and omits currently hidden syntax spans.
///
/// # Safety
/// `document` must be a valid document pointer and `out` a valid writable out parameter.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_projected_text(
    document: *const Document,
    caret_offset: isize,
    out: *mut CoreByteBuffer,
) -> i32 {
    if document.is_null() || out.is_null() {
        return 0;
    }
    *out = CoreByteBuffer::empty();
    let projection = project_document_with_caret(&*document, caret_from_ffi(caret_offset));
    *out = core_bytes_from_slice(projection.visual_text.as_bytes());
    1
}

fn projection_map_error_code(error: ProjectionMapError) -> i32 {
    match error {
        ProjectionMapError::OutOfRange => -2,
        ProjectionMapError::NotUtf8Boundary => -3,
        ProjectionMapError::HiddenSyntaxOwnership => -5,
    }
}

/// Maps a visual UTF-8 byte range to a canonical UTF-8 edit range, including structural
/// ownership expansion for fully covered idle-hidden strong content.
///
/// # Safety
/// `document` and output pointers must be valid.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_canonical_range_for_visual(
    document: *const Document,
    caret_offset: isize,
    visual_start: usize,
    visual_end: usize,
    out_start: *mut usize,
    out_end: *mut usize,
) -> i32 {
    if document.is_null() || out_start.is_null() || out_end.is_null() {
        return 0;
    }
    let projection = project_document_with_caret(&*document, caret_from_ffi(caret_offset));
    match canonical_range_for_visual_range(&projection, visual_start, visual_end) {
        Ok((start, end)) => {
            *out_start = start;
            *out_end = end;
            1
        }
        Err(error) => projection_map_error_code(error),
    }
}

/// Maps a canonical UTF-8 byte offset to a projected visual UTF-8 byte offset.
///
/// # Safety
/// `document` and `out` must be valid pointers.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_visual_offset_for_canonical(
    document: *const Document,
    caret_offset: isize,
    canonical_offset: usize,
    out: *mut usize,
) -> i32 {
    if document.is_null() || out.is_null() {
        return 0;
    }
    let projection = project_document_with_caret(&*document, caret_from_ffi(caret_offset));
    match visual_offset_for_canonical_offset(&projection, canonical_offset) {
        Ok(offset) => {
            *out = offset;
            1
        }
        Err(error) => projection_map_error_code(error),
    }
}

/// Maps a projected visual UTF-8 byte offset back to a canonical UTF-8 byte offset.
///
/// # Safety
/// `document` and `out` must be valid pointers.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_canonical_offset_for_visual(
    document: *const Document,
    caret_offset: isize,
    visual_offset: usize,
    out: *mut usize,
) -> i32 {
    if document.is_null() || out.is_null() {
        return 0;
    }
    let projection = project_document_with_caret(&*document, caret_from_ffi(caret_offset));
    match canonical_offset_for_visual_offset(&projection, visual_offset) {
        Ok(offset) => {
            *out = offset;
            1
        }
        Err(error) => projection_map_error_code(error),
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
