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
