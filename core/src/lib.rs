use regex::Regex;
use std::fmt;
use std::sync::OnceLock;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BlockKind {
    Paragraph,
    AtxHeading { level: usize },
    UnorderedListItem,
    OrderedListItem,
    Quote,
    FencedCode { marker: char },
    MathBlock,
    YamlFrontMatter,
    Table,
    IndentedCode,
}

/// Structural container kinds tracked separately from leaf/line-like blocks.
/// Containers describe ownership/extent; blocks describe the leaf payload lines.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ContainerKind {
    UnorderedList,
    OrderedList,
    Quote,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ContainerBlock {
    pub kind: ContainerKind,
    /// Zero-based nesting depth within this container family.
    pub depth: usize,
    /// Inclusive canonical UTF-8 byte offset.
    pub start: usize,
    /// Exclusive canonical UTF-8 byte offset.
    pub end: usize,
    pub line_start: usize,
    pub line_end: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Block {
    pub kind: BlockKind,
    /// Zero-based structural depth for list/quote leaves; zero for other blocks.
    pub depth: usize,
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
    containers: Vec<ContainerBlock>,
    scan_lines: Vec<ScanLine>,
    revision: u64,
    projection_epoch: u64,
    projection_model: i32,
}

impl Document {
    pub fn source(&self) -> &str {
        &self.source
    }

    pub fn blocks(&self) -> &[Block] {
        &self.blocks
    }

    pub fn containers(&self) -> &[ContainerBlock] {
        &self.containers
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

#[derive(Clone, Debug, PartialEq, Eq)]
struct ScanLine {
    /// Sorted, non-overlapping absolute canonical byte ranges owned as visible block markers.
    marker_ranges: Vec<(usize, usize)>,
    block_index: Option<usize>,
    inline_code: bool,
    paragraph_continuation: bool,
    container_chain: Vec<(ContainerKind, usize)>,
    container_continuation: bool,
}

impl ScanLine {
    fn empty() -> Self {
        Self {
            marker_ranges: Vec::new(),
            block_index: None,
            inline_code: false,
            paragraph_continuation: false,
            container_chain: Vec::new(),
            container_continuation: false,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct FenceOpen {
    marker: char,
    marker_len: usize,
    prefix_len: usize,
}

fn fence_open(text: &str) -> Option<FenceOpen> {
    let bytes = text.as_bytes();
    let leading_spaces = bytes.iter().take_while(|byte| **byte == b' ').count();
    if leading_spaces > 3 || leading_spaces >= bytes.len() {
        return None;
    }
    let marker = match bytes[leading_spaces] {
        b'`' => '`',
        b'~' => '~',
        _ => return None,
    };
    let mut marker_len = 0;
    while bytes.get(leading_spaces + marker_len) == Some(&(marker as u8)) {
        marker_len += 1;
    }
    if marker_len < 3 {
        return None;
    }
    let info = &text[leading_spaces + marker_len..];
    if marker == '`' && info.contains('`') {
        return None;
    }
    Some(FenceOpen {
        marker,
        marker_len,
        prefix_len: leading_spaces + marker_len,
    })
}

fn fence_close(text: &str, marker: char, required_len: usize) -> bool {
    let bytes = text.as_bytes();
    let leading_spaces = bytes.iter().take_while(|byte| **byte == b' ').count();
    if leading_spaces > 3 {
        return false;
    }
    let mut marker_len = 0;
    while bytes.get(leading_spaces + marker_len) == Some(&(marker as u8)) {
        marker_len += 1;
    }
    marker_len >= required_len
        && bytes[leading_spaces + marker_len..]
            .iter()
            .all(|byte| *byte == b' ' || *byte == b'\t')
}

fn math_delimiter(text: &str) -> bool {
    let bytes = text.as_bytes();
    let leading_spaces = bytes.iter().take_while(|byte| **byte == b' ').count();
    leading_spaces <= 3
        && bytes[leading_spaces..].starts_with(b"$$")
        && bytes[leading_spaces + 2..]
            .iter()
            .all(|byte| *byte == b' ' || *byte == b'\t')
}

fn yaml_delimiter(text: &str) -> bool {
    text.trim_end_matches([' ', '\t']) == "---"
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct AtxParts {
    level: usize,
    open_len: usize,
    closing_start: Option<usize>,
}

fn atx_heading_parts(text: &str) -> Option<AtxParts> {
    let bytes = text.as_bytes();
    let leading_spaces = bytes.iter().take_while(|byte| **byte == b' ').count();
    if leading_spaces > 3 {
        return None;
    }
    let mut level = 0;
    while bytes.get(leading_spaces + level) == Some(&b'#') {
        level += 1;
    }
    if !(1..=6).contains(&level) {
        return None;
    }
    let after_hashes = leading_spaces + level;
    let has_separator = bytes
        .get(after_hashes)
        .map(|byte| *byte == b' ' || *byte == b'\t')
        .unwrap_or(false);
    if after_hashes < bytes.len() && !has_separator {
        return None;
    }
    let open_len = after_hashes + usize::from(has_separator);

    let mut trailing_ws = 0;
    while trailing_ws < bytes.len() && matches!(bytes[bytes.len() - 1 - trailing_ws], b' ' | b'\t')
    {
        trailing_ws += 1;
    }
    let body_end = bytes.len() - trailing_ws;
    let mut closing_hashes = 0;
    while closing_hashes < body_end && bytes[body_end - 1 - closing_hashes] == b'#' {
        closing_hashes += 1;
    }
    let mut open_len = open_len;
    let closing_start = if closing_hashes > 0 {
        let hash_start = body_end - closing_hashes;
        if hash_start > open_len && matches!(bytes[hash_start - 1], b' ' | b'\t') {
            Some(hash_start - 1)
        } else if hash_start == open_len && open_len > 0 && has_separator {
            open_len -= 1;
            Some(open_len)
        } else {
            None
        }
    } else {
        None
    };

    Some(AtxParts {
        level,
        open_len,
        closing_start,
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ListMarker {
    kind: ContainerKind,
    spaces: usize,
    prefix_len: usize,
    start_number: Option<u64>,
}

impl ListMarker {
    fn frame(self) -> ListFrame {
        ListFrame {
            kind: self.kind,
            indent: self.spaces,
            continuation_indent: self.prefix_len,
        }
    }
}

fn list_marker(text: &str) -> Option<ListMarker> {
    let bytes = text.as_bytes();
    let spaces = bytes.iter().take_while(|byte| **byte == b' ').count();
    if spaces >= bytes.len() {
        return None;
    }
    if matches!(bytes[spaces], b'-' | b'+' | b'*')
        && matches!(bytes.get(spaces + 1), Some(b' ' | b'\t'))
    {
        return Some(ListMarker {
            kind: ContainerKind::UnorderedList,
            spaces,
            prefix_len: spaces + 2,
            start_number: None,
        });
    }

    let mut pos = spaces;
    let digits_start = pos;
    while pos < bytes.len() && bytes[pos].is_ascii_digit() && pos - digits_start < 10 {
        pos += 1;
    }
    let digits_len = pos - digits_start;
    if digits_len == 0 || digits_len > 9 || bytes[digits_start] == b'0' {
        return None;
    }
    if bytes.get(pos) != Some(&b'.') || !matches!(bytes.get(pos + 1), Some(b' ' | b'\t')) {
        return None;
    }
    let start_number = text[digits_start..pos].parse::<u64>().ok();
    Some(ListMarker {
        kind: ContainerKind::OrderedList,
        spaces,
        prefix_len: pos + 2,
        start_number,
    })
}

type QuotePrefix = (usize, Vec<(usize, usize)>, usize);

fn quote_prefix(text: &str) -> Option<QuotePrefix> {
    let bytes = text.as_bytes();
    let mut pos = bytes.iter().take_while(|byte| **byte == b' ').count();
    if pos > 3 {
        return None;
    }
    let mut ranges = Vec::new();
    while bytes.get(pos) == Some(&b'>') {
        let start = pos;
        pos += 1;
        if matches!(bytes.get(pos), Some(b' ' | b'\t')) {
            pos += 1;
        }
        ranges.push((start, pos));
    }
    if ranges.is_empty() {
        None
    } else if let Some(first) = ranges.first_mut() {
        first.0 = 0;
        Some((ranges.len() - 1, ranges, pos))
    } else {
        None
    }
}

fn container_chain(kind: ContainerKind, depth: usize) -> Vec<(ContainerKind, usize)> {
    (0..=depth).map(|level| (kind, level)).collect()
}

fn update_containers(
    active: &mut Vec<ContainerBlock>,
    finished: &mut Vec<ContainerBlock>,
    desired: &[(ContainerKind, usize)],
    line: Line,
    line_index: usize,
) {
    let mut common = 0;
    while common < active.len()
        && common < desired.len()
        && active[common].kind == desired[common].0
        && active[common].depth == desired[common].1
    {
        common += 1;
    }
    while active.len() > common {
        finished.push(active.pop().expect("active container"));
    }
    for (kind, depth) in desired.iter().skip(common) {
        active.push(ContainerBlock {
            kind: *kind,
            depth: *depth,
            start: line.start,
            end: line.end,
            line_start: line_index,
            line_end: line_index,
        });
    }
    for container in active.iter_mut() {
        container.end = line.end;
        container.line_end = line_index;
    }
}

fn finish_containers(active: &mut Vec<ContainerBlock>, finished: &mut Vec<ContainerBlock>) {
    while let Some(container) = active.pop() {
        finished.push(container);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ListFrame {
    kind: ContainerKind,
    indent: usize,
    continuation_indent: usize,
}

#[derive(Clone, Debug, Default)]
struct ContainerScanState {
    list_frames: Vec<ListFrame>,
    list_open: bool,
    list_continuation_blocked: bool,
    quote_depth: Option<usize>,
}

impl ContainerScanState {
    fn clear_list(&mut self) {
        self.list_frames.clear();
        self.list_open = false;
        self.list_continuation_blocked = false;
    }

    fn clear_all(&mut self) {
        self.clear_list();
        self.quote_depth = None;
    }

    fn list_chain(&self, depth: usize) -> Vec<(ContainerKind, usize)> {
        list_frames_chain(&self.list_frames, depth)
    }
}

fn list_frames_chain(frames: &[ListFrame], depth: usize) -> Vec<(ContainerKind, usize)> {
    frames
        .iter()
        .take(depth + 1)
        .enumerate()
        .map(|(index, frame)| (frame.kind, index))
        .collect()
}

fn resolve_list_depth(spaces: usize, frames: &[ListFrame]) -> Option<usize> {
    if frames.is_empty() {
        return (spaces <= 3).then_some(0);
    }
    if let Some(existing) = frames.iter().position(|frame| frame.indent == spaces) {
        return Some(existing);
    }
    let last = *frames.last().expect("nonempty list frames");
    if spaces > last.indent {
        // Narrow subset: indentation in the marker-width content column may
        // deepen exactly one chain level. Four additional spaces are treated
        // as continuation/code-shaped text rather than a fabricated item.
        return (spaces >= last.continuation_indent && spaces < last.continuation_indent + 4)
            .then_some(frames.len());
    }
    (spaces <= 3).then_some(0)
}

fn assign_list_depth(marker: ListMarker, frames: &mut Vec<ListFrame>) -> Option<usize> {
    let depth = resolve_list_depth(marker.spaces, frames)?;
    frames.truncate(depth);
    frames.push(marker.frame());
    Some(depth)
}

fn list_chain_after_blank(
    source: &str,
    source_lines: &[Line],
    blank_index: usize,
    state: &ContainerScanState,
) -> Option<Vec<(ContainerKind, usize)>> {
    if !state.list_open || state.list_continuation_blocked {
        return None;
    }
    let mut next = blank_index + 1;
    while next < source_lines.len() && is_blank(source_lines[next].text(source)) {
        next += 1;
    }
    let line = source_lines.get(next)?;
    let text = line.text(source);
    if let Some(marker) = list_marker(text) {
        if let Some(depth) = resolve_list_depth(marker.spaces, &state.list_frames) {
            let mut frames = state.list_frames.clone();
            frames.truncate(depth);
            frames.push(marker.frame());
            return Some(list_frames_chain(&frames, depth));
        }
    }
    let spaces = text.bytes().take_while(|byte| *byte == b' ').count();
    let continuation_indent = state.list_frames.last()?.continuation_indent;
    (spaces >= continuation_indent).then(|| state.list_chain(state.list_frames.len() - 1))
}

struct MixedPrefix {
    chain: Vec<(ContainerKind, usize)>,
    marker_ranges: Vec<(usize, usize)>,
    terminal: ContainerKind,
    outer_list_frame: Option<ListFrame>,
}

fn mixed_container_prefix(text: &str) -> Option<MixedPrefix> {
    let bytes = text.as_bytes();
    if bytes.len() >= 4 && bytes[0] == b'>' {
        let quote_end = if bytes.get(1) == Some(&b' ') { 2 } else { 1 };
        let rest = &text[quote_end..];
        if let Some(marker) = list_marker(rest) {
            if marker.spaces == 0 {
                return Some(MixedPrefix {
                    chain: vec![(ContainerKind::Quote, 0), (marker.kind, 0)],
                    marker_ranges: vec![(0, quote_end), (quote_end, quote_end + marker.prefix_len)],
                    terminal: marker.kind,
                    outer_list_frame: None,
                });
            }
        }
    }
    if let Some(marker) = list_marker(text) {
        if marker.spaces == 0 && bytes.get(marker.prefix_len) == Some(&b'>') {
            let quote_start = marker.prefix_len;
            let mut quote_end = quote_start + 1;
            if bytes.get(quote_end) == Some(&b' ') {
                quote_end += 1;
            }
            return Some(MixedPrefix {
                chain: vec![(marker.kind, 0), (ContainerKind::Quote, 0)],
                marker_ranges: vec![(0, marker.prefix_len), (quote_start, quote_end)],
                terminal: ContainerKind::Quote,
                outer_list_frame: Some(marker.frame()),
            });
        }
    }
    None
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct TableRowScan {
    leading_spaces: usize,
    interior_start: usize,
    interior_end: usize,
    cell_count: usize,
    pipes: Vec<usize>,
}

fn table_row_scan(text: &str) -> Option<TableRowScan> {
    let bytes = text.as_bytes();
    let leading_spaces = bytes.iter().take_while(|byte| **byte == b' ').count();
    if leading_spaces > 3 || leading_spaces == bytes.len() {
        return None;
    }
    // GFM row splitting is lexical in this narrow slice: inline constructs do
    // not mask pipe bytes, but a pipe preceded by an odd run of backslashes is
    // escaped and therefore is not a cell separator. The backslash bytes remain
    // canonical source bytes.
    let pipes: Vec<usize> = bytes
        .iter()
        .enumerate()
        .filter_map(|(index, byte)| {
            if *byte != b'|' {
                return None;
            }
            let backslashes = bytes[..index]
                .iter()
                .rev()
                .take_while(|byte| **byte == b'\\')
                .count();
            (backslashes % 2 == 0).then_some(index)
        })
        .collect();
    if pipes.is_empty() {
        return None;
    }

    let leading_outer = pipes.first() == Some(&leading_spaces);
    let trailing_outer = pipes.last().is_some_and(|pipe| {
        bytes[pipe + 1..]
            .iter()
            .all(|byte| matches!(byte, b' ' | b'\t'))
    });
    let interior_start = if leading_outer {
        pipes[0] + 1
    } else {
        leading_spaces
    };
    let interior_end = if trailing_outer {
        *pipes.last().expect("nonempty table pipes")
    } else {
        bytes.len()
    };
    if interior_start > interior_end {
        return None;
    }
    let interior_pipes = pipes
        .iter()
        .filter(|pipe| **pipe >= interior_start && **pipe < interior_end)
        .count();
    Some(TableRowScan {
        leading_spaces,
        interior_start,
        interior_end,
        cell_count: interior_pipes + 1,
        pipes,
    })
}

fn table_cell_ranges<'a>(text: &'a str, row: &TableRowScan) -> Vec<&'a str> {
    let mut ranges = Vec::new();
    let mut start = row.interior_start;
    for pipe in row
        .pipes
        .iter()
        .copied()
        .filter(|pipe| *pipe >= row.interior_start && *pipe < row.interior_end)
    {
        ranges.push(&text[start..pipe]);
        start = pipe + 1;
    }
    ranges.push(&text[start..row.interior_end]);
    ranges
}

fn table_delimiter_cell(cell: &str) -> bool {
    let trimmed = cell.trim_matches([' ', '\t']);
    let bytes = trimmed.as_bytes();
    let mut start = 0;
    let mut end = bytes.len();
    if bytes.get(start) == Some(&b':') {
        start += 1;
    }
    if end > start && bytes[end - 1] == b':' {
        end -= 1;
    }
    end >= start + 3 && bytes[start..end].iter().all(|byte| *byte == b'-')
}

fn valid_table_delimiter_row(text: &str, row: &TableRowScan) -> bool {
    let cells = table_cell_ranges(text, row);
    cells.len() == row.cell_count && cells.iter().all(|cell| table_delimiter_cell(cell))
}

fn table_body_interrupted(text: &str) -> bool {
    atx_heading_parts(text).is_some()
        || list_marker(text).is_some()
        || fence_open(text).is_some()
        || math_delimiter(text)
        || quote_prefix(text).is_some()
}

fn table_start(source_lines: &[Line], source: &str, index: usize) -> Option<usize> {
    let header = source_lines.get(index)?;
    let delimiter = source_lines.get(index + 1)?;
    let header_scan = table_row_scan(header.text(source))?;
    let delimiter_scan = table_row_scan(delimiter.text(source))?;
    (header_scan.cell_count == delimiter_scan.cell_count
        && valid_table_delimiter_row(delimiter.text(source), &delimiter_scan))
    .then_some(header_scan.cell_count)
}

struct ScanOutput {
    blocks: Vec<Block>,
    containers: Vec<ContainerBlock>,
    scan_lines: Vec<ScanLine>,
}

fn scan_document(source: &str) -> ScanOutput {
    let source_lines = lines(source);
    let mut scan_lines = vec![ScanLine::empty(); source_lines.len()];
    let mut blocks = Vec::new();
    let mut containers = Vec::new();
    let mut active_containers = Vec::new();
    let mut index = 0;
    let mut container_state = ContainerScanState::default();
    let mut paragraph_open = false;

    while index < source_lines.len() {
        let line = source_lines[index];
        let text = line.text(source);
        let continued_root_paragraph = paragraph_open;
        if index == 0 && yaml_delimiter(text) {
            let start_line = index;
            let mut end_line = index;
            let mut closed = false;
            index += 1;
            while index < source_lines.len() {
                end_line = index;
                if yaml_delimiter(source_lines[index].text(source)) {
                    closed = true;
                    index += 1;
                    break;
                }
                index += 1;
            }
            let block_index = blocks.len();
            for line_index in start_line..=end_line {
                scan_lines[line_index].block_index = Some(block_index);
                scan_lines[line_index].inline_code = true;
                update_containers(
                    &mut active_containers,
                    &mut containers,
                    &[],
                    source_lines[line_index],
                    line_index,
                );
            }
            scan_lines[start_line]
                .marker_ranges
                .push((line.start, line.content_end));
            if closed {
                let closing = source_lines[end_line];
                scan_lines[end_line]
                    .marker_ranges
                    .push((closing.start, closing.content_end));
            }
            blocks.push(Block {
                kind: BlockKind::YamlFrontMatter,
                depth: 0,
                start: line.start,
                end: source_lines[end_line].end,
                line_start: start_line,
                line_end: end_line,
            });
            paragraph_open = false;
            container_state.clear_all();
            continue;
        }
        if is_blank(text) {
            paragraph_open = false;
            container_state.quote_depth = None;
            let continuation_chain =
                list_chain_after_blank(source, &source_lines, index, &container_state);
            if let Some(chain) = continuation_chain {
                update_containers(&mut active_containers, &mut containers, &chain, line, index);
            } else {
                container_state.clear_list();
                update_containers(&mut active_containers, &mut containers, &[], line, index);
            }
            index += 1;
            continue;
        }

        if let Some(open) = fence_open(text) {
            let start_line = index;
            let mut end_line = index;
            let mut closed = false;
            index += 1;
            while index < source_lines.len() {
                end_line = index;
                if fence_close(
                    source_lines[index].text(source),
                    open.marker,
                    open.marker_len,
                ) {
                    closed = true;
                    index += 1;
                    break;
                }
                index += 1;
            }
            let block_index = blocks.len();
            for line_index in start_line..=end_line {
                scan_lines[line_index].block_index = Some(block_index);
                scan_lines[line_index].inline_code = true;
                update_containers(
                    &mut active_containers,
                    &mut containers,
                    &[],
                    source_lines[line_index],
                    line_index,
                );
            }
            scan_lines[start_line]
                .marker_ranges
                .push((line.start, line.start + open.prefix_len));
            if closed {
                let closing = source_lines[end_line];
                scan_lines[end_line]
                    .marker_ranges
                    .push((closing.start, closing.content_end));
            }
            blocks.push(Block {
                kind: BlockKind::FencedCode {
                    marker: open.marker,
                },
                depth: 0,
                start: line.start,
                end: source_lines[end_line].end,
                line_start: start_line,
                line_end: end_line,
            });
            paragraph_open = false;
            container_state.clear_all();
            continue;
        }

        let starts_indented_code = is_indented_code_text(text)
            && !container_state.list_open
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
            let block_index = blocks.len();
            for line_index in start_line..=end_line {
                scan_lines[line_index].block_index = Some(block_index);
                scan_lines[line_index].inline_code = true;
                let scanned = source_lines[line_index];
                let scanned_text = scanned.text(source);
                let indent = if scanned_text.starts_with("    ") {
                    4
                } else if scanned_text.starts_with('\t') {
                    1
                } else {
                    0
                };
                if indent > 0 {
                    scan_lines[line_index]
                        .marker_ranges
                        .push((scanned.start, scanned.start + indent));
                }
                update_containers(
                    &mut active_containers,
                    &mut containers,
                    &[],
                    scanned,
                    line_index,
                );
            }
            blocks.push(Block {
                kind: BlockKind::IndentedCode,
                depth: 0,
                start: line.start,
                end: source_lines[end_line].end,
                line_start: start_line,
                line_end: end_line,
            });
            paragraph_open = false;
            container_state.clear_all();
            continue;
        }

        if math_delimiter(text) {
            let start_line = index;
            let mut end_line = index;
            let mut closed = false;
            index += 1;
            while index < source_lines.len() {
                end_line = index;
                if math_delimiter(source_lines[index].text(source)) {
                    closed = true;
                    index += 1;
                    break;
                }
                index += 1;
            }
            let block_index = blocks.len();
            for line_index in start_line..=end_line {
                scan_lines[line_index].block_index = Some(block_index);
                scan_lines[line_index].inline_code = true;
                update_containers(
                    &mut active_containers,
                    &mut containers,
                    &[],
                    source_lines[line_index],
                    line_index,
                );
            }
            scan_lines[start_line]
                .marker_ranges
                .push((line.start, line.content_end));
            if closed {
                let closing = source_lines[end_line];
                scan_lines[end_line]
                    .marker_ranges
                    .push((closing.start, closing.content_end));
            }
            blocks.push(Block {
                kind: BlockKind::MathBlock,
                depth: 0,
                start: line.start,
                end: source_lines[end_line].end,
                line_start: start_line,
                line_end: end_line,
            });
            paragraph_open = false;
            container_state.clear_all();
            continue;
        }

        if table_start(&source_lines, source, index).is_some() {
            let start_line = index;
            let mut end_line = index + 1;
            index += 2;
            while index < source_lines.len() {
                let row_text = source_lines[index].text(source);
                if row_text.trim().is_empty() || table_body_interrupted(row_text) {
                    break;
                }
                if row_text.len() - row_text.trim_start_matches(' ').len() > 3 {
                    break;
                }
                end_line = index;
                index += 1;
            }
            let block_index = blocks.len();
            for line_index in start_line..=end_line {
                scan_lines[line_index].block_index = Some(block_index);
                scan_lines[line_index].inline_code = true;
                let scanned = source_lines[line_index];
                if let Some(row_scan) = table_row_scan(scanned.text(source)) {
                    scan_lines[line_index].marker_ranges.extend(
                        row_scan
                            .pipes
                            .iter()
                            .map(|pipe| (scanned.start + pipe, scanned.start + pipe + 1)),
                    );
                }
                update_containers(
                    &mut active_containers,
                    &mut containers,
                    &[],
                    scanned,
                    line_index,
                );
            }
            blocks.push(Block {
                kind: BlockKind::Table,
                depth: 0,
                start: line.start,
                end: source_lines[end_line].end,
                line_start: start_line,
                line_end: end_line,
            });
            paragraph_open = false;
            container_state.clear_all();
            continue;
        }

        let mut kind = BlockKind::Paragraph;
        let mut depth = 0;
        let mut desired_containers = Vec::new();
        let mut marker_ranges = Vec::new();

        if let Some(parts) = atx_heading_parts(text) {
            container_state.clear_all();
            kind = BlockKind::AtxHeading { level: parts.level };
            marker_ranges.push((line.start, line.start + parts.open_len));
            if let Some(closing_start) = parts.closing_start {
                marker_ranges.push((line.start + closing_start, line.content_end));
            }
        } else if let Some(mixed) = mixed_container_prefix(text) {
            kind = match mixed.terminal {
                ContainerKind::UnorderedList => BlockKind::UnorderedListItem,
                ContainerKind::OrderedList => BlockKind::OrderedListItem,
                ContainerKind::Quote => BlockKind::Quote,
            };
            depth = 0;
            desired_containers = mixed.chain;
            for (start, end) in mixed.marker_ranges {
                marker_ranges.push((line.start + start, line.start + end));
            }
            if matches!(
                desired_containers.first(),
                Some((ContainerKind::UnorderedList, 0))
            ) {
                container_state.list_frames = mixed.outer_list_frame.into_iter().collect();
                container_state.list_open = true;
                container_state.list_continuation_blocked =
                    matches!(mixed.terminal, ContainerKind::Quote);
                container_state.quote_depth = None;
            } else {
                container_state.clear_all();
            }
        } else if let Some((quote_depth, ranges, _content_start)) = quote_prefix(text) {
            kind = BlockKind::Quote;
            depth = quote_depth;
            desired_containers = container_chain(ContainerKind::Quote, quote_depth);
            for (start, end) in ranges {
                marker_ranges.push((line.start + start, line.start + end));
            }
            container_state.quote_depth = Some(quote_depth);
            container_state.clear_list();
        } else if let Some(marker) = list_marker(text) {
            let blocked_ordered_interruption = marker.kind == ContainerKind::OrderedList
                && paragraph_open
                && marker.start_number != Some(1);
            if !blocked_ordered_interruption {
                if let Some(list_depth) =
                    assign_list_depth(marker, &mut container_state.list_frames)
                {
                    kind = match marker.kind {
                        ContainerKind::UnorderedList => BlockKind::UnorderedListItem,
                        ContainerKind::OrderedList => BlockKind::OrderedListItem,
                        ContainerKind::Quote => unreachable!("list markers are never quotes"),
                    };
                    depth = list_depth;
                    desired_containers =
                        list_frames_chain(&container_state.list_frames, list_depth);
                    marker_ranges.push((line.start, line.start + marker.prefix_len));
                    container_state.list_open = true;
                    container_state.list_continuation_blocked = false;
                    container_state.quote_depth = None;
                }
            }
        }

        if matches!(kind, BlockKind::Paragraph) {
            if let Some(quote_depth) = container_state.quote_depth {
                kind = BlockKind::Paragraph;
                depth = quote_depth;
                desired_containers = container_chain(ContainerKind::Quote, quote_depth);
            } else if container_state.list_open && !container_state.list_continuation_blocked {
                let spaces = text.bytes().take_while(|byte| *byte == b' ').count();
                let list_depth = container_state.list_frames.len().saturating_sub(1);
                let required = container_state
                    .list_frames
                    .get(list_depth)
                    .map(|frame| frame.continuation_indent)
                    .unwrap_or(usize::MAX);
                if spaces >= required {
                    kind = BlockKind::Paragraph;
                    depth = list_depth;
                    desired_containers =
                        list_frames_chain(&container_state.list_frames, list_depth);
                    marker_ranges.push((line.start, line.start + required));
                }
            }
        }

        if matches!(kind, BlockKind::Paragraph) && desired_containers.is_empty() {
            container_state.clear_all();
        }
        paragraph_open = matches!(kind, BlockKind::Paragraph) && desired_containers.is_empty();
        update_containers(
            &mut active_containers,
            &mut containers,
            &desired_containers,
            line,
            index,
        );
        let block_index = blocks.len();
        scan_lines[index].block_index = Some(block_index);
        scan_lines[index].marker_ranges = marker_ranges;
        scan_lines[index].container_chain = desired_containers.clone();
        scan_lines[index].paragraph_continuation = continued_root_paragraph
            && matches!(kind, BlockKind::Paragraph)
            && desired_containers.is_empty();
        blocks.push(Block {
            kind,
            depth,
            start: line.start,
            end: line.end,
            line_start: index,
            line_end: index,
        });
        index += 1;
    }
    finish_containers(&mut active_containers, &mut containers);

    ScanOutput {
        blocks,
        containers,
        scan_lines,
    }
}

fn scan_line_content_nonblank(source: &str, line: Line, scan: &ScanLine) -> bool {
    let mut cursor = line.start;
    let mut marker_ranges = scan.marker_ranges.clone();
    marker_ranges.sort_by_key(|range| range.0);
    for (marker_start, marker_end) in marker_ranges {
        if source[cursor..marker_start.min(line.content_end)]
            .bytes()
            .any(|byte| byte != b' ' && byte != b'\t')
        {
            return true;
        }
        cursor = cursor.max(marker_end.min(line.content_end));
    }
    source[cursor..line.content_end]
        .bytes()
        .any(|byte| byte != b' ' && byte != b'\t')
}

pub fn parse_document(source: &str) -> Document {
    let scanned = scan_document(source);
    let source_lines = lines(source);
    let mut scan_lines = scanned.scan_lines;
    for index in 1..scan_lines.len() {
        let Some(block_index) = scan_lines[index].block_index else {
            continue;
        };
        let Some(previous_block_index) = scan_lines[index - 1].block_index else {
            continue;
        };
        let kind = &scanned.blocks[block_index].kind;
        let previous_kind = &scanned.blocks[previous_block_index].kind;
        scan_lines[index].container_continuation = !scan_lines[index].container_chain.is_empty()
            && scan_lines[index].container_chain == scan_lines[index - 1].container_chain
            && scan_line_content_nonblank(source, source_lines[index], &scan_lines[index])
            && scan_line_content_nonblank(source, source_lines[index - 1], &scan_lines[index - 1])
            && matches!(kind, BlockKind::Paragraph | BlockKind::Quote)
            && matches!(
                previous_kind,
                BlockKind::Paragraph
                    | BlockKind::Quote
                    | BlockKind::UnorderedListItem
                    | BlockKind::OrderedListItem
            );
    }
    Document {
        source: source.to_string(),
        blocks: scanned.blocks,
        containers: scanned.containers,
        scan_lines,
        revision: 0,
        projection_epoch: 0,
        projection_model: CORE_PROJECTION_MODEL_LEGACY,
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
    let next_revision = document.revision.wrapping_add(1);
    let projection_epoch = document.projection_epoch;
    let mut reparsed = parse_document(&source_after);
    reparsed.revision = next_revision;
    reparsed.projection_epoch = projection_epoch;
    reparsed.projection_model = document.projection_model;
    *document = reparsed;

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
    EmphasisOpen,
    EmphasisContent,
    EmphasisClose,
    LinkOpen,
    LinkLabel,
    LinkCloseBracket,
    LinkOpenParen,
    LinkDestination,
    LinkCloseParen,
    InlineCodeOpen,
    InlineCodeContent,
    InlineCodeClose,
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

/// Caret-specific inline construct ownership metadata. Unlike flat projection
/// roles, overlapping constructs may overlap in canonical content ranges; this
/// sidecar is the production-capable representation for nested memberships.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InlineConstructMetadata {
    pub family: ResolvedInlineFamily,
    pub open_start: usize,
    pub open_end: usize,
    pub content_start: usize,
    pub content_end: usize,
    pub close_start: usize,
    pub close_end: usize,
    pub open_visual_start: usize,
    pub open_visual_end: usize,
    pub content_visual_start: usize,
    pub content_visual_end: usize,
    pub close_visual_start: usize,
    pub close_visual_end: usize,
    pub expanded: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Projection {
    pub spans: Vec<ProjectionSpan>,
    pub visual_text: String,
    pub inline_constructs: Vec<InlineConstructMetadata>,
}

/// Experimental explicit inline lexer used by the tokenizer architecture gate.
/// It is not yet wired into projection; it exists so delimiter/link resolution can
/// migrate from independent ad hoc scanners to a source-covering token stream.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InlineLexemeKind {
    Text,
    DelimiterRun {
        marker: u8,
        len: usize,
        can_open: bool,
        can_close: bool,
    },
    CodeSpan {
        delimiter_len: usize,
    },
    BracketOpen,
    BracketClose,
    ParenOpen,
    ParenClose,
    Bang,
    Backslash,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct InlineLexeme {
    pub start: usize,
    pub end: usize,
    pub kind: InlineLexemeKind,
}

fn inline_unicode_punctuation(char: char) -> bool {
    static PUNCTUATION: OnceLock<Regex> = OnceLock::new();
    let mut buffer = [0_u8; 4];
    PUNCTUATION
        .get_or_init(|| {
            Regex::new(r"^[\p{P}\p{S}]$").expect("valid Unicode punctuation/symbol regex")
        })
        .is_match(char.encode_utf8(&mut buffer))
}

fn inline_delimiter_flanking(text: &str, start: usize, len: usize, marker: u8) -> (bool, bool) {
    // Delimiter boundaries are ASCII scalar boundaries. Read complete UTF-8
    // scalars on both sides rather than classifying individual bytes.
    let before = text[..start].chars().next_back();
    let after = text[start + len..].chars().next();
    let before_whitespace = before.map(char::is_whitespace).unwrap_or(true);
    let after_whitespace = after.map(char::is_whitespace).unwrap_or(true);
    let before_punctuation = before.map(inline_unicode_punctuation).unwrap_or(false);
    let after_punctuation = after.map(inline_unicode_punctuation).unwrap_or(false);
    let left_flanking =
        !after_whitespace && (!after_punctuation || before_whitespace || before_punctuation);
    let right_flanking =
        !before_whitespace && (!before_punctuation || after_whitespace || after_punctuation);
    if marker == b'_' {
        (
            left_flanking && (!right_flanking || before_punctuation),
            right_flanking && (!left_flanking || after_punctuation),
        )
    } else {
        (left_flanking, right_flanking)
    }
}

fn matching_inline_code_close(
    text: &str,
    content_start: usize,
    delimiter_len: usize,
) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut search = content_start;
    while search < bytes.len() {
        if bytes[search] != b'`' {
            search += 1;
            continue;
        }
        let mut close_len = 0;
        while bytes.get(search + close_len) == Some(&b'`') {
            close_len += 1;
        }
        if close_len == delimiter_len {
            return (search > content_start).then_some(search);
        }
        search += close_len;
    }
    None
}

/// Lex the inline subset into source-covering tokens. Inline code is atomic at
/// lexing time so bracket/emphasis bytes inside it cannot participate in later
/// link or delimiter resolution. Delimiters are intentionally unresolved runs:
/// pairing/nesting belongs to the next explicit resolver phase, not to this lexer.
pub fn tokenize_inline_lexemes(text: &str) -> Vec<InlineLexeme> {
    let bytes = text.as_bytes();
    let mut tokens = Vec::new();
    let mut index = 0;
    let push_text = |tokens: &mut Vec<InlineLexeme>, start: usize, end: usize| {
        if start >= end {
            return;
        }
        if let Some(last) = tokens.last_mut() {
            if last.kind == InlineLexemeKind::Text && last.end == start {
                last.end = end;
                return;
            }
        }
        tokens.push(InlineLexeme {
            start,
            end,
            kind: InlineLexemeKind::Text,
        });
    };
    while index < bytes.len() {
        match bytes[index] {
            b'`' => {
                let mut delimiter_len = 0;
                while bytes.get(index + delimiter_len) == Some(&b'`') {
                    delimiter_len += 1;
                }
                if let Some(close) =
                    matching_inline_code_close(text, index + delimiter_len, delimiter_len)
                {
                    tokens.push(InlineLexeme {
                        start: index,
                        end: close + delimiter_len,
                        kind: InlineLexemeKind::CodeSpan { delimiter_len },
                    });
                    index = close + delimiter_len;
                } else {
                    push_text(&mut tokens, index, index + delimiter_len);
                    index += delimiter_len;
                }
            }
            marker @ (b'*' | b'_') => {
                let mut len = 0;
                while bytes.get(index + len) == Some(&marker) {
                    len += 1;
                }
                let (can_open, can_close) = inline_delimiter_flanking(text, index, len, marker);
                tokens.push(InlineLexeme {
                    start: index,
                    end: index + len,
                    kind: InlineLexemeKind::DelimiterRun {
                        marker,
                        len,
                        can_open,
                        can_close,
                    },
                });
                index += len;
            }
            b'[' | b']' | b'(' | b')' | b'!' | b'\\' => {
                let kind = match bytes[index] {
                    b'[' => InlineLexemeKind::BracketOpen,
                    b']' => InlineLexemeKind::BracketClose,
                    b'(' => InlineLexemeKind::ParenOpen,
                    b')' => InlineLexemeKind::ParenClose,
                    b'!' => InlineLexemeKind::Bang,
                    _ => InlineLexemeKind::Backslash,
                };
                tokens.push(InlineLexeme {
                    start: index,
                    end: index + 1,
                    kind,
                });
                index += 1;
            }
            _ => {
                let start = index;
                index += 1;
                while index < bytes.len()
                    && !matches!(
                        bytes[index],
                        b'`' | b'*' | b'_' | b'[' | b']' | b'(' | b')' | b'!' | b'\\'
                    )
                {
                    index += 1;
                }
                push_text(&mut tokens, start, index);
            }
        }
    }
    tokens
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum ResolvedInlineFamily {
    Strong,
    Emphasis,
    InlineCode,
}

/// One resolved inline delimiter/code pair. Unlike the legacy flat `InlineSpan`,
/// pairs may overlap to represent nesting; partial delimiter consumption is
/// represented by exact open/close byte ranges. This is shadow migration output,
/// not yet projection input.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ResolvedInlinePair {
    pub family: ResolvedInlineFamily,
    pub open_start: usize,
    pub open_end: usize,
    pub content_start: usize,
    pub content_end: usize,
    pub close_start: usize,
    pub close_end: usize,
}

#[derive(Clone, Copy, Debug)]
struct MutableDelimiterRun {
    marker: u8,
    len: usize,
    start: usize,
    can_open: bool,
    can_close: bool,
    open_remaining: usize,
    close_remaining: usize,
    close_consumed: usize,
}

fn delimiter_run_pair_valid(opener: &MutableDelimiterRun, closer: &MutableDelimiterRun) -> bool {
    // CommonMark's rule of three for emphasis delimiter matching. Exact
    // Unicode punctuation classification remains a documented lexer gap.
    (!closer.can_open && !opener.can_close)
        || closer.len.is_multiple_of(3)
        || !(opener.len + closer.len).is_multiple_of(3)
}

/// Resolve the explicit lexeme stream into overlapping strong/emphasis/code
/// pairs. Inline code is already atomic from the lexer and therefore cannot
/// participate in delimiter matching. Delimiter pairing is deterministic:
/// scan closers left-to-right, pair with the nearest active compatible opener,
/// consume two bytes for strong when possible and one for emphasis otherwise.
fn resolve_inline_pairs_from_lexemes(lexemes: &[InlineLexeme]) -> Vec<ResolvedInlinePair> {
    let mut pairs = Vec::new();
    let mut runs = Vec::new();
    for lexeme in lexemes.iter().copied() {
        match lexeme.kind {
            InlineLexemeKind::CodeSpan { delimiter_len } => pairs.push(ResolvedInlinePair {
                family: ResolvedInlineFamily::InlineCode,
                open_start: lexeme.start,
                open_end: lexeme.start + delimiter_len,
                content_start: lexeme.start + delimiter_len,
                content_end: lexeme.end - delimiter_len,
                close_start: lexeme.end - delimiter_len,
                close_end: lexeme.end,
            }),
            InlineLexemeKind::DelimiterRun {
                marker,
                len,
                can_open,
                can_close,
            } => runs.push(MutableDelimiterRun {
                marker,
                len,
                start: lexeme.start,
                can_open,
                can_close,
                open_remaining: len,
                close_remaining: len,
                close_consumed: 0,
            }),
            _ => {}
        }
    }

    for closer_index in 0..runs.len() {
        while runs[closer_index].can_close && runs[closer_index].close_remaining > 0 {
            let mut opener_index = None;
            for candidate in (0..closer_index).rev() {
                if runs[candidate].can_open
                    && runs[candidate].open_remaining > 0
                    && runs[candidate].marker == runs[closer_index].marker
                    && delimiter_run_pair_valid(&runs[candidate], &runs[closer_index])
                {
                    opener_index = Some(candidate);
                    break;
                }
            }
            let Some(opener_index) = opener_index else {
                break;
            };
            let consume = if runs[opener_index].open_remaining >= 2
                && runs[closer_index].close_remaining >= 2
            {
                2
            } else {
                1
            };
            let open_start = runs[opener_index].start + runs[opener_index].open_remaining - consume;
            let open_end = open_start + consume;
            let close_start = runs[closer_index].start + runs[closer_index].close_consumed;
            let close_end = close_start + consume;
            pairs.push(ResolvedInlinePair {
                family: if consume == 2 {
                    ResolvedInlineFamily::Strong
                } else {
                    ResolvedInlineFamily::Emphasis
                },
                open_start,
                open_end,
                content_start: open_end,
                content_end: close_start,
                close_start,
                close_end,
            });
            runs[opener_index].open_remaining -= consume;
            runs[closer_index].close_remaining -= consume;
            runs[closer_index].close_consumed += consume;
        }
    }
    pairs.sort_by_key(|pair| (pair.open_start, usize::MAX - pair.close_end));
    pairs
}

pub fn resolve_inline_pairs(text: &str) -> Vec<ResolvedInlinePair> {
    resolve_inline_pairs_from_lexemes(&tokenize_inline_lexemes(text))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ShadowInlineSegmentKind {
    Text,
    Content {
        memberships: Vec<ResolvedInlineFamily>,
    },
    Open {
        family: ResolvedInlineFamily,
        pair_index: usize,
    },
    Close {
        family: ResolvedInlineFamily,
        pair_index: usize,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShadowInlineSegment {
    pub canonical_start: usize,
    pub canonical_end: usize,
    pub visual_start: usize,
    pub visual_end: usize,
    pub visibility: ProjectionVisibility,
    pub kind: ShadowInlineSegmentKind,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShadowInlineConstruct {
    pub pair_index: usize,
    pub family: ResolvedInlineFamily,
    pub open_start: usize,
    pub open_end: usize,
    pub content_start: usize,
    pub content_end: usize,
    pub close_start: usize,
    pub close_end: usize,
    pub open_visual_start: usize,
    pub open_visual_end: usize,
    pub content_visual_start: usize,
    pub content_visual_end: usize,
    pub close_visual_start: usize,
    pub close_visual_end: usize,
    pub expanded: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShadowInlineProjection {
    pub segments: Vec<ShadowInlineSegment>,
    pub visual_text: String,
    pub constructs: Vec<ShadowInlineConstruct>,
}

fn shadow_pair_active(pair: ResolvedInlinePair, caret: Option<usize>) -> bool {
    caret
        .map(|offset| offset >= pair.open_start && offset <= pair.close_end)
        .unwrap_or(false)
}

fn shadow_visual_position(segments: &[ShadowInlineSegment], canonical: usize) -> usize {
    for segment in segments {
        if canonical == segment.canonical_start {
            return segment.visual_start;
        }
        if segment.visibility != ProjectionVisibility::HiddenWhenIdle
            && canonical > segment.canonical_start
            && canonical < segment.canonical_end
        {
            return segment.visual_start + (canonical - segment.canonical_start);
        }
        if canonical == segment.canonical_end {
            return segment.visual_end;
        }
    }
    segments
        .last()
        .map(|segment| segment.visual_end)
        .unwrap_or(0)
}

/// Project one inline fragment with explicit nested ownership semantics. This
/// shadow model is source-covering, but content segments may carry multiple
/// memberships. Delimiter bytes belong to exactly one resolved pair. Ancestor
/// constructs expand when the caret enters a nested descendant; descendants do
/// not expand merely because an ancestor is active.
pub fn project_inline_shadow(text: &str, caret: Option<usize>) -> ShadowInlineProjection {
    let pairs = resolve_inline_pairs(text);
    let mut boundaries = vec![0, text.len()];
    for pair in &pairs {
        boundaries.extend([
            pair.open_start,
            pair.open_end,
            pair.content_start,
            pair.content_end,
            pair.close_start,
            pair.close_end,
        ]);
    }
    boundaries.sort_unstable();
    boundaries.dedup();

    let mut segments = Vec::new();
    let mut visual_text = String::new();
    for window in boundaries.windows(2) {
        let (start, end) = (window[0], window[1]);
        if start == end {
            continue;
        }
        let mut delimiter_kind = None;
        for (pair_index, pair) in pairs.iter().copied().enumerate() {
            if start >= pair.open_start && end <= pair.open_end {
                delimiter_kind = Some(ShadowInlineSegmentKind::Open {
                    family: pair.family,
                    pair_index,
                });
                break;
            }
            if start >= pair.close_start && end <= pair.close_end {
                delimiter_kind = Some(ShadowInlineSegmentKind::Close {
                    family: pair.family,
                    pair_index,
                });
                break;
            }
        }
        let (kind, visibility) = if let Some(kind) = delimiter_kind {
            let pair_index = match kind {
                ShadowInlineSegmentKind::Open { pair_index, .. }
                | ShadowInlineSegmentKind::Close { pair_index, .. } => pair_index,
                _ => unreachable!(),
            };
            let visibility = if shadow_pair_active(pairs[pair_index], caret) {
                ProjectionVisibility::ExpandedAtCaret
            } else {
                ProjectionVisibility::HiddenWhenIdle
            };
            (kind, visibility)
        } else {
            let memberships: Vec<_> = pairs
                .iter()
                .filter(|pair| start >= pair.content_start && end <= pair.content_end)
                .map(|pair| pair.family)
                .collect();
            (
                if memberships.is_empty() {
                    ShadowInlineSegmentKind::Text
                } else {
                    ShadowInlineSegmentKind::Content { memberships }
                },
                ProjectionVisibility::Visible,
            )
        };
        let visual_start = visual_text.len();
        if visibility != ProjectionVisibility::HiddenWhenIdle {
            visual_text.push_str(&text[start..end]);
        }
        segments.push(ShadowInlineSegment {
            canonical_start: start,
            canonical_end: end,
            visual_start,
            visual_end: visual_text.len(),
            visibility,
            kind,
        });
    }

    let constructs = pairs
        .iter()
        .copied()
        .enumerate()
        .map(|(pair_index, pair)| ShadowInlineConstruct {
            pair_index,
            family: pair.family,
            open_start: pair.open_start,
            open_end: pair.open_end,
            content_start: pair.content_start,
            content_end: pair.content_end,
            close_start: pair.close_start,
            close_end: pair.close_end,
            open_visual_start: shadow_visual_position(&segments, pair.open_start),
            open_visual_end: shadow_visual_position(&segments, pair.open_end),
            content_visual_start: shadow_visual_position(&segments, pair.content_start),
            content_visual_end: shadow_visual_position(&segments, pair.content_end),
            close_visual_start: shadow_visual_position(&segments, pair.close_start),
            close_visual_end: shadow_visual_position(&segments, pair.close_end),
            expanded: shadow_pair_active(pair, caret),
        })
        .collect();

    ShadowInlineProjection {
        segments,
        visual_text,
        constructs,
    }
}

fn priority_role_for_memberships(memberships: &[ResolvedInlineFamily]) -> ProjectionRole {
    match memberships
        .last()
        .copied()
        .unwrap_or(ResolvedInlineFamily::Strong)
    {
        ResolvedInlineFamily::Strong => ProjectionRole::StrongContent,
        ResolvedInlineFamily::Emphasis => ProjectionRole::EmphasisContent,
        ResolvedInlineFamily::InlineCode => ProjectionRole::InlineCodeContent,
    }
}

fn metadata_from_shadow_construct(construct: &ShadowInlineConstruct) -> InlineConstructMetadata {
    InlineConstructMetadata {
        family: construct.family,
        open_start: construct.open_start,
        open_end: construct.open_end,
        content_start: construct.content_start,
        content_end: construct.content_end,
        close_start: construct.close_start,
        close_end: construct.close_end,
        open_visual_start: construct.open_visual_start,
        open_visual_end: construct.open_visual_end,
        content_visual_start: construct.content_visual_start,
        content_visual_end: construct.content_visual_end,
        close_visual_start: construct.close_visual_start,
        close_visual_end: construct.close_visual_end,
        expanded: construct.expanded,
    }
}

/// Convert the nested shadow fragment projection into the production-capable
/// representation chosen by the ABI gate: existing priority-role spans plus an
/// inline-construct ownership sidecar. This is a representation proof, not a
/// document projection switch.
pub fn project_inline_shadow_as_projection(text: &str, caret: Option<usize>) -> Projection {
    let shadow = project_inline_shadow(text, caret);
    let spans = shadow
        .segments
        .iter()
        .map(|segment| {
            let role = match &segment.kind {
                ShadowInlineSegmentKind::Text => ProjectionRole::Text,
                ShadowInlineSegmentKind::Content { memberships } => {
                    priority_role_for_memberships(memberships)
                }
                ShadowInlineSegmentKind::Open { family, .. } => match family {
                    ResolvedInlineFamily::Strong => ProjectionRole::StrongOpen,
                    ResolvedInlineFamily::Emphasis => ProjectionRole::EmphasisOpen,
                    ResolvedInlineFamily::InlineCode => ProjectionRole::InlineCodeOpen,
                },
                ShadowInlineSegmentKind::Close { family, .. } => match family {
                    ResolvedInlineFamily::Strong => ProjectionRole::StrongClose,
                    ResolvedInlineFamily::Emphasis => ProjectionRole::EmphasisClose,
                    ResolvedInlineFamily::InlineCode => ProjectionRole::InlineCodeClose,
                },
            };
            ProjectionSpan {
                canonical_start: segment.canonical_start,
                canonical_end: segment.canonical_end,
                visual_start: segment.visual_start,
                visual_end: segment.visual_end,
                role,
                visibility: segment.visibility,
                block_index: 0,
            }
        })
        .collect();
    Projection {
        spans,
        visual_text: shadow.visual_text,
        inline_constructs: shadow
            .constructs
            .iter()
            .map(metadata_from_shadow_construct)
            .collect(),
    }
}

fn link_pair_crossing_valid(pair: &ResolvedInlinePair, link: &LinkSpan) -> bool {
    let pair_start = pair.open_start;
    let pair_end = pair.close_end;
    let disjoint = pair_end <= link.open_start || pair_start >= link.close_end;
    let encloses_link = pair_start <= link.open_start && pair_end >= link.close_end;
    let inside_label = pair_start >= link.label_start && pair_end <= link.label_end;
    disjoint || encloses_link || inside_label
}

fn direct_link_spans_from_lexemes(text: &str, lexemes: &[InlineLexeme]) -> Vec<LinkSpan> {
    let bytes = text.as_bytes();
    let mut spans = Vec::new();
    for (index, token) in lexemes.iter().enumerate() {
        if token.kind != InlineLexemeKind::BracketOpen {
            continue;
        }
        let label_start = token.end;
        let mut close_index = None;
        let mut scan = index + 1;
        let mut nested_open = false;
        while scan < lexemes.len() {
            match lexemes[scan].kind {
                InlineLexemeKind::BracketOpen => {
                    nested_open = true;
                    break;
                }
                InlineLexemeKind::BracketClose => {
                    close_index = Some(scan);
                    break;
                }
                _ => scan += 1,
            }
        }
        if nested_open {
            continue;
        }
        let Some(close_index) = close_index else {
            continue;
        };
        let close_bracket = lexemes[close_index].start;
        if close_bracket == label_start {
            continue;
        }
        let Some(paren_token) = lexemes.get(close_index + 1) else {
            continue;
        };
        if paren_token.kind != InlineLexemeKind::ParenOpen || paren_token.start != close_bracket + 1
        {
            continue;
        }
        let open_paren = paren_token.start;
        let destination_start = open_paren + 1;
        let mut destination_end = destination_start;
        let close_paren;
        if bytes.get(destination_start) == Some(&b'<') {
            destination_end += 1;
            while destination_end < bytes.len() && bytes[destination_end] != b'>' {
                if bytes[destination_end].is_ascii_whitespace()
                    || bytes[destination_end].is_ascii_control()
                {
                    break;
                }
                destination_end += 1;
            }
            if destination_end >= bytes.len()
                || bytes[destination_end] != b'>'
                || destination_end == destination_start + 1
                || bytes.get(destination_end + 1) != Some(&b')')
            {
                continue;
            }
            close_paren = destination_end + 1;
            destination_end += 1;
        } else {
            while destination_end < bytes.len() && bytes[destination_end] != b')' {
                if !valid_destination_byte(bytes[destination_end]) {
                    break;
                }
                destination_end += 1;
            }
            if destination_end >= bytes.len()
                || bytes[destination_end] != b')'
                || destination_end == destination_start
            {
                continue;
            }
            close_paren = destination_end;
        }
        spans.push(LinkSpan {
            open_start: token.start,
            label_start,
            label_end: close_bracket,
            close_bracket,
            open_paren,
            destination_start,
            destination_end,
            close_end: close_paren + 1,
        });
    }
    spans
}

fn ranges_overlap(start: usize, end: usize, other_start: usize, other_end: usize) -> bool {
    start < other_end && end > other_start
}

fn delimiter_intersects_link_structure(
    delimiter_start: usize,
    delimiter_end: usize,
    link: &LinkSpan,
) -> bool {
    ranges_overlap(
        delimiter_start,
        delimiter_end,
        link.open_start,
        link.label_start,
    ) || ranges_overlap(
        delimiter_start,
        delimiter_end,
        link.close_bracket,
        link.close_end,
    )
}

fn pair_uses_link_structure_bytes(pair: &ResolvedInlinePair, link: &LinkSpan) -> bool {
    delimiter_intersects_link_structure(pair.open_start, pair.open_end, link)
        || delimiter_intersects_link_structure(pair.close_start, pair.close_end, link)
}

fn unified_inline_pairs(text: &str) -> (Vec<ResolvedInlinePair>, Vec<LinkSpan>) {
    let lexemes = tokenize_inline_lexemes(text);
    let resolved = resolve_inline_pairs_from_lexemes(&lexemes);
    let links = direct_link_spans_from_lexemes(text, &lexemes);
    let pairs = resolved
        .into_iter()
        .filter(|pair| {
            pair.family == ResolvedInlineFamily::InlineCode
                || links.iter().all(|link| {
                    !pair_uses_link_structure_bytes(pair, link)
                        && link_pair_crossing_valid(pair, link)
                })
        })
        .collect();
    (pairs, links)
}

fn link_role_at(link: &LinkSpan, start: usize, end: usize) -> Option<ProjectionRole> {
    if start >= link.open_start && end <= link.label_start {
        return Some(ProjectionRole::LinkOpen);
    }
    if start >= link.close_bracket && end <= link.close_bracket + 1 {
        return Some(ProjectionRole::LinkCloseBracket);
    }
    if start >= link.open_paren && end <= link.open_paren + 1 {
        return Some(ProjectionRole::LinkOpenParen);
    }
    if start >= link.destination_start && end <= link.destination_end {
        return Some(ProjectionRole::LinkDestination);
    }
    if start >= link.close_end - 1 && end <= link.close_end {
        return Some(ProjectionRole::LinkCloseParen);
    }
    None
}

fn pair_delimiter_at(
    pairs: &[ResolvedInlinePair],
    start: usize,
    end: usize,
) -> Option<(usize, ResolvedInlineFamily, bool)> {
    for (index, pair) in pairs.iter().enumerate() {
        if start >= pair.open_start && end <= pair.open_end {
            return Some((index, pair.family, true));
        }
        if start >= pair.close_start && end <= pair.close_end {
            return Some((index, pair.family, false));
        }
    }
    None
}

/// Project one complete inline range using a unified direct-link/delimiter
/// token-stream shadow model. Link detection and emphasis pairing share the
/// same source-order token stream; inline code is opaque, links may be nested
/// inside emphasis or contain emphasis in labels, but partially overlapping
/// link/emphasis structures are rejected as non-tree crossings.
pub fn project_inline_unified_shadow_as_projection(text: &str, caret: Option<usize>) -> Projection {
    let (pairs, links) = unified_inline_pairs(text);
    let mut boundaries = vec![0, text.len()];
    for pair in &pairs {
        boundaries.extend([
            pair.open_start,
            pair.open_end,
            pair.content_start,
            pair.content_end,
            pair.close_start,
            pair.close_end,
        ]);
    }
    for link in &links {
        boundaries.extend([
            link.open_start,
            link.label_start,
            link.label_end,
            link.close_bracket + 1,
            link.open_paren + 1,
            link.destination_start,
            link.destination_end,
            link.close_end - 1,
            link.close_end,
        ]);
    }
    boundaries.sort_unstable();
    boundaries.dedup();

    let mut spans = Vec::new();
    let mut visual_text = String::new();
    for window in boundaries.windows(2) {
        let (start, end) = (window[0], window[1]);
        if start == end {
            continue;
        }
        let mut visibility = ProjectionVisibility::Visible;

        let role =
            if let Some((pair_index, family, is_open)) = pair_delimiter_at(&pairs, start, end) {
                let role = match (family, is_open) {
                    (ResolvedInlineFamily::Strong, true) => ProjectionRole::StrongOpen,
                    (ResolvedInlineFamily::Strong, false) => ProjectionRole::StrongClose,
                    (ResolvedInlineFamily::Emphasis, true) => ProjectionRole::EmphasisOpen,
                    (ResolvedInlineFamily::Emphasis, false) => ProjectionRole::EmphasisClose,
                    (ResolvedInlineFamily::InlineCode, true) => ProjectionRole::InlineCodeOpen,
                    (ResolvedInlineFamily::InlineCode, false) => ProjectionRole::InlineCodeClose,
                };
                visibility = if shadow_pair_active(pairs[pair_index], caret) {
                    ProjectionVisibility::ExpandedAtCaret
                } else {
                    ProjectionVisibility::HiddenWhenIdle
                };
                role
            } else if let Some((link, link_role)) = links
                .iter()
                .find_map(|link| link_role_at(link, start, end).map(|role| (link, role)))
            {
                let inside_link = caret
                    .map(|offset| offset >= link.open_start && offset <= link.close_end)
                    .unwrap_or(false);
                visibility = if inside_link {
                    ProjectionVisibility::ExpandedAtCaret
                } else {
                    ProjectionVisibility::HiddenWhenIdle
                };
                link_role
            } else {
                let memberships: Vec<_> = pairs
                    .iter()
                    .filter(|pair| start >= pair.content_start && end <= pair.content_end)
                    .map(|pair| pair.family)
                    .collect();
                if memberships.is_empty() {
                    if links.iter().any(|link| {
                        start >= link.label_start
                            && end <= link.label_end
                            && link.label_start < link.label_end
                    }) {
                        ProjectionRole::LinkLabel
                    } else {
                        ProjectionRole::Text
                    }
                } else {
                    priority_role_for_memberships(&memberships)
                }
            };

        let visual_start = visual_text.len();
        if visibility != ProjectionVisibility::HiddenWhenIdle {
            visual_text.push_str(&text[start..end]);
        }
        spans.push(ProjectionSpan {
            canonical_start: start,
            canonical_end: end,
            visual_start,
            visual_end: visual_text.len(),
            role,
            visibility,
            block_index: 0,
        });
    }

    let mut inline_constructs = Vec::new();
    for pair in &pairs {
        inline_constructs.push(InlineConstructMetadata {
            family: pair.family,
            open_start: pair.open_start,
            open_end: pair.open_end,
            content_start: pair.content_start,
            content_end: pair.content_end,
            close_start: pair.close_start,
            close_end: pair.close_end,
            open_visual_start: 0,
            open_visual_end: 0,
            content_visual_start: 0,
            content_visual_end: 0,
            close_visual_start: 0,
            close_visual_end: 0,
            expanded: shadow_pair_active(*pair, caret),
        });
    }
    let mut projection = Projection {
        spans,
        visual_text,
        inline_constructs,
    };
    let position_spans = projection.spans.clone();
    let visual_len = projection.visual_text.len();
    for construct in &mut projection.inline_constructs {
        construct.open_visual_start =
            projection_visual_position(&position_spans, visual_len, construct.open_start);
        construct.open_visual_end =
            projection_visual_position(&position_spans, visual_len, construct.open_end);
        construct.content_visual_start =
            projection_visual_position(&position_spans, visual_len, construct.content_start);
        construct.content_visual_end =
            projection_visual_position(&position_spans, visual_len, construct.content_end);
        construct.close_visual_start =
            projection_visual_position(&position_spans, visual_len, construct.close_start);
        construct.close_visual_end =
            projection_visual_position(&position_spans, visual_len, construct.close_end);
    }
    projection
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShadowSelectionOwnershipError {
    CrossesHiddenOwnership,
    InvalidVisualRange,
    CrossesContainerStructure,
}

/// Map a visual selection in the shadow projection to canonical ownership.
/// A selection covering a construct's complete visible content owns that
/// construct's delimiters atomically. Partially crossing into or out of a
/// construct without covering it is rejected; partial selections wholly inside
/// remain clamped to content. Nested constructs are evaluated independently,
/// so selecting outer content also owns fully covered nested descendants.
pub fn shadow_inline_selection_ownership(
    projection: &ShadowInlineProjection,
    visual_start: usize,
    visual_end: usize,
) -> Result<(usize, usize, Vec<usize>), ShadowSelectionOwnershipError> {
    if visual_start >= visual_end || visual_end > projection.visual_text.len() {
        return Err(ShadowSelectionOwnershipError::InvalidVisualRange);
    }
    let mut owned = Vec::new();
    for construct in &projection.constructs {
        let start = construct.content_visual_start;
        let end = construct.content_visual_end;
        let overlaps = visual_start < end && visual_end > start;
        if !overlaps {
            continue;
        }
        let covers_all = visual_start <= start && visual_end >= end;
        if covers_all {
            owned.push(construct.pair_index);
            continue;
        }
        let crosses_in = visual_start < start && visual_end > start;
        let crosses_out = visual_start < end && visual_end > end;
        if crosses_in || crosses_out {
            return Err(ShadowSelectionOwnershipError::CrossesHiddenOwnership);
        }
    }

    let mut start_candidates = Vec::new();
    let mut end_candidates = Vec::new();
    for segment in &projection.segments {
        if segment.visibility == ProjectionVisibility::HiddenWhenIdle
            || segment.visual_start == segment.visual_end
        {
            continue;
        }
        if visual_start >= segment.visual_start && visual_start <= segment.visual_end {
            start_candidates.push(segment.canonical_start + (visual_start - segment.visual_start));
        }
        if visual_end >= segment.visual_start && visual_end <= segment.visual_end {
            end_candidates.push(segment.canonical_start + (visual_end - segment.visual_start));
        }
    }
    // At a hidden delimiter boundary several visible segments can share one
    // visual offset. Selection starts affine forward into the following
    // visible content, while selection ends affine backward into the preceding
    // visible content. Hidden delimiters are added only through explicit
    // construct ownership below.
    let mut start = start_candidates
        .into_iter()
        .max()
        .ok_or(ShadowSelectionOwnershipError::InvalidVisualRange)?;
    let mut end = end_candidates
        .into_iter()
        .min()
        .ok_or(ShadowSelectionOwnershipError::InvalidVisualRange)?;
    for pair_index in &owned {
        let construct = &projection.constructs[*pair_index];
        start = start.min(construct.open_start);
        end = end.max(construct.close_end);
    }
    Ok((start, end, owned))
}

fn shadow_membership_names(kind: &ShadowInlineSegmentKind) -> String {
    match kind {
        ShadowInlineSegmentKind::Text => "text".to_string(),
        ShadowInlineSegmentKind::Content { memberships } => format!(
            "content:{}",
            memberships
                .iter()
                .map(|family| format!("{family:?}"))
                .collect::<Vec<_>>()
                .join("+")
        ),
        ShadowInlineSegmentKind::Open { family, pair_index } => {
            format!("open:{family:?}#{pair_index}")
        }
        ShadowInlineSegmentKind::Close { family, pair_index } => {
            format!("close:{family:?}#{pair_index}")
        }
    }
}

/// Compare the production legacy projection with the shadow nested projection
/// for a single plain inline fragment. The comparison is intentionally at the
/// effective output layer: visual text plus canonical hidden delimiter ranges.
pub fn shadow_effective_projection_differences(text: &str, caret: Option<usize>) -> Vec<String> {
    let document = parse_document(text);
    let legacy = if let Some(caret) = caret {
        project_document_at_caret(&document, caret)
    } else {
        project_document(&document)
    };
    let shadow = project_inline_shadow(text, caret);
    let mut differences = Vec::new();
    if legacy.visual_text != shadow.visual_text {
        differences.push(format!(
            "visual legacy={:?} shadow={:?}",
            legacy.visual_text, shadow.visual_text
        ));
    }
    let legacy_ranges: Vec<_> = legacy
        .spans
        .iter()
        .filter(|span| span.visibility == ProjectionVisibility::HiddenWhenIdle)
        .map(|span| (span.canonical_start, span.canonical_end))
        .collect();
    let shadow_hidden: Vec<_> = shadow
        .segments
        .iter()
        .filter(|segment| segment.visibility == ProjectionVisibility::HiddenWhenIdle)
        .map(|segment| {
            (
                segment.canonical_start,
                segment.canonical_end,
                shadow_membership_names(&segment.kind),
            )
        })
        .collect();
    let shadow_ranges: Vec<_> = shadow_hidden
        .iter()
        .map(|(start, end, _)| (*start, *end))
        .collect();
    if legacy_ranges != shadow_ranges {
        differences.push(format!(
            "hidden-ranges legacy={legacy_ranges:?} shadow={shadow_hidden:?}"
        ));
    }
    differences
}

fn legacy_inline_tuple(
    span: InlineSpan,
) -> (
    ResolvedInlineFamily,
    usize,
    usize,
    usize,
    usize,
    usize,
    usize,
) {
    let family = match span.family {
        InlineFamily::Strong => ResolvedInlineFamily::Strong,
        InlineFamily::Emphasis => ResolvedInlineFamily::Emphasis,
        InlineFamily::InlineCode => ResolvedInlineFamily::InlineCode,
    };
    (
        family,
        span.open_start,
        span.open_start + span.open_len,
        span.content_start,
        span.content_end,
        span.close_end - span.open_len,
        span.close_end,
    )
}

fn resolved_inline_tuple(
    pair: ResolvedInlinePair,
) -> (
    ResolvedInlineFamily,
    usize,
    usize,
    usize,
    usize,
    usize,
    usize,
) {
    (
        pair.family,
        pair.open_start,
        pair.open_end,
        pair.content_start,
        pair.content_end,
        pair.close_start,
        pair.close_end,
    )
}

/// Compare legacy independent scanner output with the explicit lexer/resolver
/// for one inline text fragment. Empty output means exact tuple parity.
pub fn shadow_inline_resolution_differences(text: &str) -> Vec<String> {
    let mut legacy: Vec<_> = inline_spans(text, 0)
        .into_iter()
        .map(legacy_inline_tuple)
        .collect();
    let mut resolved: Vec<_> = resolve_inline_pairs(text)
        .into_iter()
        .map(resolved_inline_tuple)
        .collect();
    legacy.sort();
    resolved.sort();
    if legacy == resolved {
        return Vec::new();
    }
    vec![format!("legacy={legacy:?} resolved={resolved:?}")]
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum InlineFamily {
    Strong,
    Emphasis,
    InlineCode,
}

#[derive(Clone, Copy, Debug)]
struct InlineSpan {
    family: InlineFamily,
    open_start: usize,
    content_start: usize,
    content_end: usize,
    close_end: usize,
    open_len: usize,
}

fn strong_spans(text: &str, base: usize) -> Vec<InlineSpan> {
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
                spans.push(InlineSpan {
                    family: InlineFamily::Strong,
                    open_start: base + index,
                    content_start: base + content_start,
                    content_end: base + close_start,
                    close_end: base + close_start + 2,
                    open_len: 2,
                });
            }
            index = close_start + 2;
        } else {
            break;
        }
    }
    spans
}

fn ascii_alphanumeric(byte: u8) -> bool {
    byte.is_ascii_alphanumeric()
}

fn emphasis_spans(text: &str, base: usize) -> Vec<InlineSpan> {
    let bytes = text.as_bytes();
    let mut spans = Vec::new();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] != b'_' {
            index += 1;
            continue;
        }
        let valid_open = (index == 0 || !ascii_alphanumeric(bytes[index - 1]))
            && bytes.get(index + 1) != Some(&b'_')
            && (index == 0 || bytes[index - 1] != b'_');
        if !valid_open {
            index += 1;
            continue;
        }
        let content_start = index + 1;
        let mut close = content_start;
        let mut found = None;
        while close < bytes.len() {
            if bytes[close] == b'_' {
                let valid_close = (close + 1 == bytes.len()
                    || !ascii_alphanumeric(bytes[close + 1]))
                    && bytes.get(close + 1) != Some(&b'_')
                    && (close == 0 || bytes[close - 1] != b'_');
                if valid_close {
                    found = Some(close);
                    break;
                }
            }
            close += 1;
        }
        if let Some(close_start) = found {
            if close_start > content_start {
                spans.push(InlineSpan {
                    family: InlineFamily::Emphasis,
                    open_start: base + index,
                    content_start: base + content_start,
                    content_end: base + close_start,
                    close_end: base + close_start + 1,
                    open_len: 1,
                });
            }
            index = close_start + 1;
        } else {
            break;
        }
    }
    spans
}

fn inline_code_spans(text: &str, base: usize) -> Vec<InlineSpan> {
    let bytes = text.as_bytes();
    let mut spans = Vec::new();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] != b'`' {
            index += 1;
            continue;
        }
        let mut delimiter_len = 0;
        while bytes.get(index + delimiter_len) == Some(&b'`') {
            delimiter_len += 1;
        }
        let content_start = index + delimiter_len;
        let mut search = content_start;
        let mut found_close = None;
        while search < bytes.len() {
            if bytes[search] == b'`' {
                let mut close_len = 0;
                while bytes.get(search + close_len) == Some(&b'`') {
                    close_len += 1;
                }
                if close_len == delimiter_len {
                    found_close = Some(search);
                    break;
                }
                search += close_len;
            } else {
                search += 1;
            }
        }
        if let Some(close_start) = found_close {
            if close_start > content_start {
                spans.push(InlineSpan {
                    family: InlineFamily::InlineCode,
                    open_start: base + index,
                    content_start: base + content_start,
                    content_end: base + close_start,
                    close_end: base + close_start + delimiter_len,
                    open_len: delimiter_len,
                });
                index = close_start + delimiter_len;
                continue;
            }
        }
        index += delimiter_len;
    }
    spans
}

#[derive(Clone, Copy, Debug)]
struct LinkSpan {
    open_start: usize,
    label_start: usize,
    label_end: usize,
    close_bracket: usize,
    open_paren: usize,
    destination_start: usize,
    destination_end: usize,
    close_end: usize,
}

fn valid_destination_byte(byte: u8) -> bool {
    !byte.is_ascii_whitespace() && !byte.is_ascii_control() && byte != b'(' && byte != b')'
}

fn link_spans(text: &str, base: usize) -> Vec<LinkSpan> {
    let bytes = text.as_bytes();
    let mut spans = Vec::new();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] != b'[' {
            index += 1;
            continue;
        }
        let label_start = index + 1;
        let mut close_bracket = label_start;
        let mut nested_or_empty = false;
        while close_bracket < bytes.len() && bytes[close_bracket] != b']' {
            if bytes[close_bracket] == b'[' {
                nested_or_empty = true;
                break;
            }
            close_bracket += 1;
        }
        if nested_or_empty || close_bracket >= bytes.len() || close_bracket == label_start {
            index += 1;
            continue;
        }
        let open_paren = close_bracket + 1;
        if bytes.get(open_paren) != Some(&b'(') {
            index += 1;
            continue;
        }
        let destination_start = open_paren + 1;
        let mut destination_end = destination_start;
        let close_paren;
        if bytes.get(destination_start) == Some(&b'<') {
            destination_end += 1;
            while destination_end < bytes.len() && bytes[destination_end] != b'>' {
                if bytes[destination_end].is_ascii_whitespace()
                    || bytes[destination_end].is_ascii_control()
                {
                    break;
                }
                destination_end += 1;
            }
            if destination_end >= bytes.len()
                || bytes[destination_end] != b'>'
                || destination_end == destination_start + 1
                || bytes.get(destination_end + 1) != Some(&b')')
            {
                index += 1;
                continue;
            }
            close_paren = destination_end + 1;
            destination_end += 1;
        } else {
            while destination_end < bytes.len() && bytes[destination_end] != b')' {
                if !valid_destination_byte(bytes[destination_end]) {
                    break;
                }
                destination_end += 1;
            }
            if destination_end >= bytes.len()
                || bytes[destination_end] != b')'
                || destination_end == destination_start
            {
                index += 1;
                continue;
            }
            close_paren = destination_end;
        }
        spans.push(LinkSpan {
            open_start: base + index,
            label_start: base + label_start,
            label_end: base + close_bracket,
            close_bracket: base + close_bracket,
            open_paren: base + open_paren,
            destination_start: base + destination_start,
            destination_end: base + destination_end,
            close_end: base + close_paren + 1,
        });
        index = close_paren + 1;
    }
    spans
}

fn inline_spans(text: &str, base: usize) -> Vec<InlineSpan> {
    let code = inline_code_spans(text, base);
    let mut spans = strong_spans(text, base);
    spans.extend(emphasis_spans(text, base));
    spans.retain(|span| {
        !code.iter().any(|code_span| {
            span.open_start < code_span.close_end && span.close_end > code_span.open_start
        })
    });
    spans.extend(code);
    spans.sort_by_key(|span| span.open_start);
    let mut result: Vec<InlineSpan> = Vec::new();
    for span in spans {
        if result
            .last()
            .map(|previous| span.open_start < previous.close_end)
            .unwrap_or(false)
        {
            continue;
        }
        result.push(span);
    }
    result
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

fn inline_roles(span: InlineSpan) -> (ProjectionRole, ProjectionRole, ProjectionRole) {
    match span.family {
        InlineFamily::Strong => (
            ProjectionRole::StrongOpen,
            ProjectionRole::StrongContent,
            ProjectionRole::StrongClose,
        ),
        InlineFamily::Emphasis => (
            ProjectionRole::EmphasisOpen,
            ProjectionRole::EmphasisContent,
            ProjectionRole::EmphasisClose,
        ),
        InlineFamily::InlineCode => (
            ProjectionRole::InlineCodeOpen,
            ProjectionRole::InlineCodeContent,
            ProjectionRole::InlineCodeClose,
        ),
    }
}

fn push_delimited_inline_spans(
    spans: &mut Vec<RawProjectionSpan>,
    source: &str,
    start: usize,
    end: usize,
    block_index: usize,
    caret: Option<usize>,
    text_role: ProjectionRole,
) {
    let mut cursor = start;
    for inline in inline_spans(&source[start..end], start) {
        let inside = caret
            .map(|offset| offset >= inline.open_start && offset <= inline.close_end)
            .unwrap_or(false);
        let visibility = if inside {
            ProjectionVisibility::ExpandedAtCaret
        } else {
            ProjectionVisibility::HiddenWhenIdle
        };
        let (open_role, content_role, close_role) = inline_roles(inline);
        push_raw_span(
            spans,
            cursor,
            inline.open_start,
            text_role,
            ProjectionVisibility::Visible,
            block_index,
        );
        push_raw_span(
            spans,
            inline.open_start,
            inline.open_start + inline.open_len,
            open_role,
            visibility,
            block_index,
        );
        push_raw_span(
            spans,
            inline.content_start,
            inline.content_end,
            content_role,
            ProjectionVisibility::Visible,
            block_index,
        );
        push_raw_span(
            spans,
            inline.content_end,
            inline.close_end,
            close_role,
            visibility,
            block_index,
        );
        cursor = inline.close_end;
    }
    push_raw_span(
        spans,
        cursor,
        end,
        text_role,
        ProjectionVisibility::Visible,
        block_index,
    );
}

fn push_text_with_inline_spans(
    spans: &mut Vec<RawProjectionSpan>,
    source: &str,
    start: usize,
    end: usize,
    block_index: usize,
    caret: Option<usize>,
) {
    let mut cursor = start;
    let code_ranges: Vec<(usize, usize)> = inline_code_spans(&source[start..end], start)
        .iter()
        .map(|span| (span.open_start, span.close_end))
        .collect();
    let links: Vec<_> = link_spans(&source[start..end], start)
        .into_iter()
        .filter(|link| {
            !code_ranges.iter().any(|(code_start, code_end)| {
                let overlaps_link = link.open_start < *code_end && link.close_end > *code_start;
                let inside_label = *code_start >= link.label_start && *code_end <= link.label_end;
                overlaps_link && !inside_label
            })
        })
        .collect();
    for link in links {
        push_delimited_inline_spans(
            spans,
            source,
            cursor,
            link.open_start,
            block_index,
            caret,
            ProjectionRole::Text,
        );
        let inside_link = caret
            .map(|offset| offset >= link.open_start && offset <= link.close_end)
            .unwrap_or(false);
        let syntax_visibility = if inside_link {
            ProjectionVisibility::ExpandedAtCaret
        } else {
            ProjectionVisibility::HiddenWhenIdle
        };
        push_raw_span(
            spans,
            link.open_start,
            link.label_start,
            ProjectionRole::LinkOpen,
            syntax_visibility,
            block_index,
        );
        push_delimited_inline_spans(
            spans,
            source,
            link.label_start,
            link.label_end,
            block_index,
            caret,
            ProjectionRole::LinkLabel,
        );
        push_raw_span(
            spans,
            link.close_bracket,
            link.close_bracket + 1,
            ProjectionRole::LinkCloseBracket,
            syntax_visibility,
            block_index,
        );
        push_raw_span(
            spans,
            link.open_paren,
            link.open_paren + 1,
            ProjectionRole::LinkOpenParen,
            syntax_visibility,
            block_index,
        );
        push_raw_span(
            spans,
            link.destination_start,
            link.destination_end,
            ProjectionRole::LinkDestination,
            syntax_visibility,
            block_index,
        );
        push_raw_span(
            spans,
            link.close_end - 1,
            link.close_end,
            ProjectionRole::LinkCloseParen,
            syntax_visibility,
            block_index,
        );
        cursor = link.close_end;
    }
    push_delimited_inline_spans(
        spans,
        source,
        cursor,
        end,
        block_index,
        caret,
        ProjectionRole::Text,
    );
}

fn push_explicit_delimited_inline_spans(
    spans: &mut Vec<RawProjectionSpan>,
    constructs: &mut Vec<InlineConstructMetadata>,
    source: &str,
    start: usize,
    end: usize,
    block_index: usize,
    caret: Option<usize>,
) {
    if start >= end {
        return;
    }
    let local_caret =
        caret.and_then(|offset| (offset >= start && offset <= end).then(|| offset - start));
    let fragment = project_inline_unified_shadow_as_projection(&source[start..end], local_caret);
    for construct in &fragment.inline_constructs {
        constructs.push(InlineConstructMetadata {
            family: construct.family,
            open_start: start + construct.open_start,
            open_end: start + construct.open_end,
            content_start: start + construct.content_start,
            content_end: start + construct.content_end,
            close_start: start + construct.close_start,
            close_end: start + construct.close_end,
            open_visual_start: 0,
            open_visual_end: 0,
            content_visual_start: 0,
            content_visual_end: 0,
            close_visual_start: 0,
            close_visual_end: 0,
            expanded: construct.expanded,
        });
    }
    for span in fragment.spans {
        let global_start = start + span.canonical_start;
        let global_end = start + span.canonical_end;
        let mut cursor = global_start;
        for index in global_start..global_end {
            if source.as_bytes()[index] != b'\n' {
                continue;
            }
            let newline_start = if index > global_start && source.as_bytes()[index - 1] == b'\r' {
                index - 1
            } else {
                index
            };
            let newline_end = index + 1;
            if newline_start < cursor {
                continue;
            }
            push_raw_span(
                spans,
                cursor,
                newline_start,
                span.role,
                span.visibility,
                block_index,
            );
            push_raw_span(
                spans,
                newline_start,
                newline_end,
                ProjectionRole::LineEnding,
                ProjectionVisibility::Visible,
                block_index,
            );
            cursor = newline_end;
        }
        push_raw_span(
            spans,
            cursor,
            global_end,
            span.role,
            span.visibility,
            block_index,
        );
    }
}

/// Hybrid document-aware explicit-shadow inline segmentation. Direct-link
/// structure and strong/emphasis/code resolution share the unified token-stream
/// shadow model. Offsets remain global canonical byte offsets.
fn push_text_with_explicit_shadow_spans(
    spans: &mut Vec<RawProjectionSpan>,
    constructs: &mut Vec<InlineConstructMetadata>,
    source: &str,
    start: usize,
    end: usize,
    block_index: usize,
    caret: Option<usize>,
) {
    push_explicit_delimited_inline_spans(spans, constructs, source, start, end, block_index, caret);
}

#[derive(Clone, Debug)]
struct LogicalInlinePiece {
    logical_start: usize,
    logical_end: usize,
    canonical_start: usize,
    canonical_end: usize,
    block_index: usize,
    line_ending: bool,
}

fn logical_range_envelope(
    pieces: &[LogicalInlinePiece],
    start: usize,
    end: usize,
) -> (usize, usize) {
    let overlapping: Vec<_> = pieces
        .iter()
        .filter(|piece| start < piece.logical_end && end > piece.logical_start)
        .collect();
    let Some(first) = overlapping.first() else {
        return (0, 0);
    };
    let last = overlapping.last().unwrap();
    (
        first.canonical_start + (start - first.logical_start),
        last.canonical_start + (end - last.logical_start),
    )
}

/// Project a container paragraph as a logical inline string while keeping a
/// piecewise map back to global canonical bytes. Container markers are emitted
/// separately as visible block markers and never enter the logical inline text.
fn push_container_explicit_shadow_spans(
    spans: &mut Vec<RawProjectionSpan>,
    constructs: &mut Vec<InlineConstructMetadata>,
    document: &Document,
    start_line: usize,
    end_line: usize,
    caret: Option<usize>,
) {
    let source_lines = lines(document.source());
    let mut pieces = Vec::new();
    let mut logical_text = String::new();
    let mut markers = Vec::new();
    for line_index in start_line..=end_line {
        let line = source_lines[line_index];
        let scan = &document.scan_lines[line_index];
        let block_index = scan.block_index.unwrap_or(usize::MAX);
        let mut cursor = line.start;
        let mut marker_ranges = scan.marker_ranges.clone();
        marker_ranges.sort_by_key(|range| range.0);
        for (marker_start, marker_end) in marker_ranges {
            let marker_start = marker_start.max(cursor).min(line.content_end);
            let marker_end = marker_end.max(marker_start).min(line.content_end);
            if cursor < marker_start {
                let logical_start = logical_text.len();
                logical_text.push_str(&document.source()[cursor..marker_start]);
                pieces.push(LogicalInlinePiece {
                    logical_start,
                    logical_end: logical_text.len(),
                    canonical_start: cursor,
                    canonical_end: marker_start,
                    block_index,
                    line_ending: false,
                });
            }
            if marker_start < marker_end {
                markers.push((marker_start, marker_end, block_index));
            }
            cursor = marker_end;
        }
        if cursor < line.content_end {
            let logical_start = logical_text.len();
            logical_text.push_str(&document.source()[cursor..line.content_end]);
            pieces.push(LogicalInlinePiece {
                logical_start,
                logical_end: logical_text.len(),
                canonical_start: cursor,
                canonical_end: line.content_end,
                block_index,
                line_ending: false,
            });
        }
        if line_index < end_line && line.content_end < line.end {
            let logical_start = logical_text.len();
            logical_text.push_str(&document.source()[line.content_end..line.end]);
            pieces.push(LogicalInlinePiece {
                logical_start,
                logical_end: logical_text.len(),
                canonical_start: line.content_end,
                canonical_end: line.end,
                block_index,
                line_ending: true,
            });
        }
    }

    let logical_start_canonical = pieces
        .first()
        .map(|piece| piece.canonical_start)
        .unwrap_or(0);
    let local_caret = caret.and_then(|offset| {
        let mut logical = None;
        let mut prior = 0;
        for piece in &pieces {
            if offset >= piece.canonical_start && offset <= piece.canonical_end {
                logical = Some(piece.logical_start + (offset - piece.canonical_start));
                break;
            }
            if offset < piece.canonical_start {
                logical = Some(piece.logical_start);
                break;
            }
            prior = piece.logical_end;
        }
        logical.or(Some(prior))
    });
    let fragment = project_inline_unified_shadow_as_projection(&logical_text, local_caret);
    let first_span_index = spans.len();
    for span in fragment.spans {
        for piece in &pieces {
            let overlap_start = span.canonical_start.max(piece.logical_start);
            let overlap_end = span.canonical_end.min(piece.logical_end);
            if overlap_start >= overlap_end {
                continue;
            }
            let canonical_start = piece.canonical_start + (overlap_start - piece.logical_start);
            let canonical_end = piece.canonical_start + (overlap_end - piece.logical_start);
            let (role, visibility) = if piece.line_ending {
                (ProjectionRole::LineEnding, ProjectionVisibility::Visible)
            } else {
                (span.role, span.visibility)
            };
            push_raw_span(
                spans,
                canonical_start,
                canonical_end,
                role,
                visibility,
                piece.block_index,
            );
        }
    }
    for (marker_start, marker_end, block_index) in markers {
        push_raw_span(
            spans,
            marker_start,
            marker_end,
            ProjectionRole::BlockMarker,
            ProjectionVisibility::Visible,
            block_index,
        );
    }
    spans[first_span_index..].sort_by_key(|span| span.canonical_start);

    for construct in &fragment.inline_constructs {
        let (open_start, open_end) =
            logical_range_envelope(&pieces, construct.open_start, construct.open_end);
        let (content_start, content_end) =
            logical_range_envelope(&pieces, construct.content_start, construct.content_end);
        let (close_start, close_end) =
            logical_range_envelope(&pieces, construct.close_start, construct.close_end);
        constructs.push(InlineConstructMetadata {
            family: construct.family,
            open_start,
            open_end,
            content_start,
            content_end,
            close_start,
            close_end,
            open_visual_start: 0,
            open_visual_end: 0,
            content_visual_start: 0,
            content_visual_end: 0,
            close_visual_start: 0,
            close_visual_end: 0,
            expanded: construct.expanded,
        });
    }
    let _ = logical_start_canonical;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DocumentInlineMode {
    Legacy,
    ExplicitShadow,
}

struct RawProjectionOutput {
    spans: Vec<RawProjectionSpan>,
    inline_constructs: Vec<InlineConstructMetadata>,
}

fn raw_source_covering_spans_mode(
    document: &Document,
    caret: Option<usize>,
    mode: DocumentInlineMode,
) -> RawProjectionOutput {
    let source_lines = lines(&document.source);
    let mut spans = Vec::new();
    let mut inline_constructs = Vec::new();

    for (line_index, line) in source_lines.iter().copied().enumerate() {
        let scan = document
            .scan_lines
            .get(line_index)
            .cloned()
            .unwrap_or_else(ScanLine::empty);
        let block_index = scan.block_index.unwrap_or(usize::MAX);
        let text = line.text(&document.source);
        let content_start = line.start;
        let content_end = line.content_end;
        let blank = is_blank(text);
        let root_paragraph = scan
            .block_index
            .and_then(|index| document.blocks.get(index))
            .map(|block| matches!(block.kind, BlockKind::Paragraph) && block.depth == 0)
            .unwrap_or(false);

        if mode == DocumentInlineMode::ExplicitShadow
            && !scan.container_chain.is_empty()
            && !scan.inline_code
        {
            if scan.container_continuation {
                continue;
            }
            let mut group_end_line = line_index;
            while document
                .scan_lines
                .get(group_end_line + 1)
                .map(|next| next.container_continuation)
                .unwrap_or(false)
            {
                group_end_line += 1;
            }
            if group_end_line > line_index {
                push_container_explicit_shadow_spans(
                    &mut spans,
                    &mut inline_constructs,
                    document,
                    line_index,
                    group_end_line,
                    caret,
                );
                let final_line = source_lines[group_end_line];
                push_raw_span(
                    &mut spans,
                    final_line.content_end,
                    final_line.end,
                    ProjectionRole::LineEnding,
                    ProjectionVisibility::Visible,
                    document.scan_lines[group_end_line]
                        .block_index
                        .unwrap_or(usize::MAX),
                );
                continue;
            }
        }

        if mode == DocumentInlineMode::ExplicitShadow && root_paragraph && !scan.inline_code {
            if scan.paragraph_continuation {
                let next_continues = document
                    .scan_lines
                    .get(line_index + 1)
                    .map(|next_scan| next_scan.paragraph_continuation)
                    .unwrap_or(false);
                if !next_continues {
                    push_raw_span(
                        &mut spans,
                        line.content_end,
                        line.end,
                        ProjectionRole::LineEnding,
                        ProjectionVisibility::Visible,
                        block_index,
                    );
                }
                continue;
            }

            let mut group_end_line = line_index;
            while document
                .scan_lines
                .get(group_end_line + 1)
                .map(|next| next.paragraph_continuation)
                .unwrap_or(false)
            {
                group_end_line += 1;
            }
            let group_end = source_lines[group_end_line].content_end;
            push_text_with_explicit_shadow_spans(
                &mut spans,
                &mut inline_constructs,
                &document.source,
                line.start,
                group_end,
                block_index,
                caret,
            );
            if group_end_line == line_index {
                push_raw_span(
                    &mut spans,
                    line.content_end,
                    line.end,
                    ProjectionRole::LineEnding,
                    ProjectionVisibility::Visible,
                    block_index,
                );
            }
            continue;
        }

        if blank && scan.block_index.is_none() {
            push_raw_span(
                &mut spans,
                content_start,
                content_end,
                ProjectionRole::Blank,
                ProjectionVisibility::Visible,
                block_index,
            );
        } else {
            let mut cursor = content_start;
            let mut markers = scan.marker_ranges;
            markers.sort_by_key(|range| range.0);
            for (marker_start, marker_end) in markers {
                let marker_start = marker_start.max(cursor).min(content_end);
                let marker_end = marker_end.max(marker_start).min(content_end);
                if scan.inline_code {
                    push_raw_span(
                        &mut spans,
                        cursor,
                        marker_start,
                        ProjectionRole::Text,
                        ProjectionVisibility::Visible,
                        block_index,
                    );
                } else {
                    match mode {
                        DocumentInlineMode::Legacy => push_text_with_inline_spans(
                            &mut spans,
                            &document.source,
                            cursor,
                            marker_start,
                            block_index,
                            caret,
                        ),
                        DocumentInlineMode::ExplicitShadow => push_text_with_explicit_shadow_spans(
                            &mut spans,
                            &mut inline_constructs,
                            &document.source,
                            cursor,
                            marker_start,
                            block_index,
                            caret,
                        ),
                    }
                }
                push_raw_span(
                    &mut spans,
                    marker_start,
                    marker_end,
                    ProjectionRole::BlockMarker,
                    ProjectionVisibility::Visible,
                    block_index,
                );
                cursor = marker_end;
            }
            if scan.inline_code {
                push_raw_span(
                    &mut spans,
                    cursor,
                    content_end,
                    ProjectionRole::Text,
                    ProjectionVisibility::Visible,
                    block_index,
                );
            } else {
                match mode {
                    DocumentInlineMode::Legacy => push_text_with_inline_spans(
                        &mut spans,
                        &document.source,
                        cursor,
                        content_end,
                        block_index,
                        caret,
                    ),
                    DocumentInlineMode::ExplicitShadow => push_text_with_explicit_shadow_spans(
                        &mut spans,
                        &mut inline_constructs,
                        &document.source,
                        cursor,
                        content_end,
                        block_index,
                        caret,
                    ),
                }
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

    RawProjectionOutput {
        spans,
        inline_constructs,
    }
}

fn raw_source_covering_spans(document: &Document, caret: Option<usize>) -> Vec<RawProjectionSpan> {
    raw_source_covering_spans_mode(document, caret, DocumentInlineMode::Legacy).spans
}

fn raw_explicit_shadow_output(document: &Document, caret: Option<usize>) -> RawProjectionOutput {
    raw_source_covering_spans_mode(document, caret, DocumentInlineMode::ExplicitShadow)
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
    Projection {
        spans,
        visual_text,
        inline_constructs: Vec::new(),
    }
}

fn projection_visual_position(
    spans: &[ProjectionSpan],
    fallback: usize,
    canonical: usize,
) -> usize {
    for span in spans {
        if canonical == span.canonical_start {
            return span.visual_start;
        }
        if span.visibility != ProjectionVisibility::HiddenWhenIdle
            && canonical > span.canonical_start
            && canonical < span.canonical_end
        {
            return span.visual_start + (canonical - span.canonical_start);
        }
        if canonical == span.canonical_end {
            return span.visual_end;
        }
    }
    fallback
}

fn materialize_explicit_shadow_projection(
    document: &Document,
    output: RawProjectionOutput,
) -> Projection {
    let mut projection = materialize_projection(document, output.spans);
    projection.inline_constructs = output.inline_constructs;
    let position_spans = projection.spans.clone();
    let visual_len = projection.visual_text.len();
    for construct in &mut projection.inline_constructs {
        construct.open_visual_start =
            projection_visual_position(&position_spans, visual_len, construct.open_start);
        construct.open_visual_end =
            projection_visual_position(&position_spans, visual_len, construct.open_end);
        construct.content_visual_start =
            projection_visual_position(&position_spans, visual_len, construct.content_start);
        construct.content_visual_end =
            projection_visual_position(&position_spans, visual_len, construct.content_end);
        construct.close_visual_start =
            projection_visual_position(&position_spans, visual_len, construct.close_start);
        construct.close_visual_end =
            projection_visual_position(&position_spans, visual_len, construct.close_end);
    }
    projection
}

/// Document-aware explicit-shadow projection. It uses the real block scanner's
/// line/marker segmentation, but replaces only strong/emphasis/code segmentation
/// with the explicit resolver while preserving the existing direct-link scanner.
/// This is a comparator artifact, not production activation.
pub fn project_document_explicit_shadow(document: &Document, caret: Option<usize>) -> Projection {
    materialize_explicit_shadow_projection(document, raw_explicit_shadow_output(document, caret))
}

/// Map a visual selection in a document-aware explicit-shadow projection to
/// canonical hidden ownership using inline construct sidecar metadata. This is
/// the document-level analogue of the fragment shadow ownership gate.
fn document_shadow_selection_ownership_impl(
    projection: &Projection,
    visual_start: usize,
    visual_end: usize,
    reject_container_markers: bool,
) -> Result<(usize, usize, Vec<usize>), ShadowSelectionOwnershipError> {
    if visual_start >= visual_end || visual_end > projection.visual_text.len() {
        return Err(ShadowSelectionOwnershipError::InvalidVisualRange);
    }
    let mut owned = Vec::new();
    for (index, construct) in projection.inline_constructs.iter().enumerate() {
        let start = construct.content_visual_start;
        let end = construct.content_visual_end;
        let overlaps = visual_start < end && visual_end > start;
        if !overlaps {
            continue;
        }
        if visual_start <= start && visual_end >= end {
            owned.push(index);
            continue;
        }
        let crosses_in = visual_start < start && visual_end > start;
        let crosses_out = visual_start < end && visual_end > end;
        if crosses_in || crosses_out {
            return Err(ShadowSelectionOwnershipError::CrossesHiddenOwnership);
        }
    }

    let mut start_candidates = Vec::new();
    let mut end_candidates = Vec::new();
    for span in &projection.spans {
        if span.visibility == ProjectionVisibility::HiddenWhenIdle
            || span.visual_start == span.visual_end
        {
            continue;
        }
        if visual_start >= span.visual_start && visual_start <= span.visual_end {
            start_candidates.push(span.canonical_start + (visual_start - span.visual_start));
        }
        if visual_end >= span.visual_start && visual_end <= span.visual_end {
            end_candidates.push(span.canonical_start + (visual_end - span.visual_start));
        }
    }
    let mut start = start_candidates
        .into_iter()
        .max()
        .ok_or(ShadowSelectionOwnershipError::InvalidVisualRange)?;
    let mut end = end_candidates
        .into_iter()
        .min()
        .ok_or(ShadowSelectionOwnershipError::InvalidVisualRange)?;
    for index in &owned {
        let construct = &projection.inline_constructs[*index];
        start = start.min(construct.open_start);
        end = end.max(construct.close_end);
    }
    if reject_container_markers
        && projection.spans.iter().any(|span| {
            span.role == ProjectionRole::BlockMarker
                && start < span.canonical_end
                && end > span.canonical_start
        })
    {
        return Err(ShadowSelectionOwnershipError::CrossesHiddenOwnership);
    }
    Ok((start, end, owned))
}

/// Map a visual selection in a document-aware explicit-shadow projection to
/// canonical hidden ownership using inline construct sidecar metadata. This
/// compatibility wrapper is fail-closed when a construct envelope crosses
/// visible container markers; use the segmented shadow API for those cases.
pub fn document_shadow_selection_ownership(
    projection: &Projection,
    visual_start: usize,
    visual_end: usize,
) -> Result<(usize, usize, Vec<usize>), ShadowSelectionOwnershipError> {
    document_shadow_selection_ownership_impl(projection, visual_start, visual_end, true)
}

fn merge_canonical_ranges(mut ranges: Vec<(usize, usize)>) -> Vec<(usize, usize)> {
    ranges.sort_unstable();
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for (start, end) in ranges {
        if start >= end {
            continue;
        }
        if let Some(last) = merged.last_mut() {
            if start <= last.1 {
                last.1 = last.1.max(end);
                continue;
            }
        }
        merged.push((start, end));
    }
    merged
}

/// Ordered multi-edit inverse metadata for disjoint segmented deletion.
/// Edits are applied in descending canonical order; undo applies their
/// inverses in reverse edit order.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SegmentedDeleteTransaction {
    pub edits: Vec<EditTransaction>,
}

pub fn apply_segmented_delete(
    document: &mut Document,
    ranges: &[(usize, usize)],
) -> Result<SegmentedDeleteTransaction, EditError> {
    let mut ordered = ranges.to_vec();
    ordered.sort_unstable();
    if let Some(pair) = ordered.windows(2).find(|pair| pair[0].1 > pair[1].0) {
        return Err(EditError::InvalidRange {
            start: pair[0].0,
            end: pair[1].1,
            len: document.source().len(),
        });
    }
    let mut edits = Vec::new();
    for (start, end) in ordered.iter().rev() {
        edits.push(apply_edit(document, &Edit::delete(*start, *end))?);
    }
    Ok(SegmentedDeleteTransaction { edits })
}

pub fn undo_segmented_delete(
    document: &mut Document,
    transaction: &SegmentedDeleteTransaction,
) -> Result<(), EditError> {
    for edit in transaction.edits.iter().rev() {
        apply_edit(document, &edit.inverse)?;
    }
    Ok(())
}

/// Ordered transaction for replacing a disjoint segmented selection with one
/// replacement string. Forward order is descending canonical deletion followed
/// by insertion at the lowest deleted canonical offset. Undo order is the exact
/// reverse: remove the insertion first, then restore deletions from low to high.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SegmentedReplacementTransaction {
    pub forward_edits: Vec<Edit>,
    pub inverse_edits: Vec<Edit>,
}

pub fn apply_segmented_replacement(
    document: &mut Document,
    ranges: &[(usize, usize)],
    replacement: &str,
) -> Result<SegmentedReplacementTransaction, EditError> {
    let mut ordered = ranges.to_vec();
    ordered.sort_unstable();
    if ordered.is_empty() {
        return Err(EditError::InvalidRange {
            start: 0,
            end: 0,
            len: document.source().len(),
        });
    }
    if let Some(pair) = ordered.windows(2).find(|pair| pair[0].1 > pair[1].0) {
        return Err(EditError::InvalidRange {
            start: pair[0].0,
            end: pair[1].1,
            len: document.source().len(),
        });
    }
    let insertion_offset = ordered[0].0;
    let mut forward_edits = Vec::new();
    let mut deletion_inverses = Vec::new();
    for (start, end) in ordered.iter().rev() {
        let edit = Edit::delete(*start, *end);
        let transaction = apply_edit(document, &edit)?;
        deletion_inverses.push(transaction.inverse);
        forward_edits.push(edit);
    }
    let insertion = Edit::insert(insertion_offset, replacement);
    let insertion_transaction = apply_edit(document, &insertion)?;
    forward_edits.push(insertion);

    let mut inverse_edits = vec![insertion_transaction.inverse];
    inverse_edits.extend(deletion_inverses.iter().rev().cloned());
    Ok(SegmentedReplacementTransaction {
        forward_edits,
        inverse_edits,
    })
}

pub fn undo_segmented_replacement(
    document: &mut Document,
    transaction: &SegmentedReplacementTransaction,
) -> Result<(), EditError> {
    for edit in &transaction.inverse_edits {
        apply_edit(document, edit)?;
    }
    Ok(())
}

pub fn redo_segmented_replacement(
    document: &mut Document,
    transaction: &SegmentedReplacementTransaction,
) -> Result<(), EditError> {
    for edit in &transaction.forward_edits {
        apply_edit(document, edit)?;
    }
    Ok(())
}

/// Shadow-only prototype routes for container-crossing full logical-content deletion.
/// These routes are migration harness semantics, not production editing behavior.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ContainerStructuralDeleteRoute {
    DocumentedDeviation,
    PreserveNewline,
    RewriteContinuationMarker,
    BlockAwareStructuralEdit,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ContainerStructuralDeleteError {
    EmptyOwnership,
    NoOwningContainer,
    NonSpanningConstruct,
    MixedNestedContainers,
}

/// Calculate deletion ranges for the narrow container structural deletion prototype.
/// The block-aware route deliberately fails closed unless the construct spans the
/// deepest containing structural container payload exactly.
pub fn container_structural_delete_ranges(
    document: &Document,
    base_ranges: &[(usize, usize)],
    marker_holes: &[(usize, usize)],
    line_endings: &[(usize, usize)],
    route: ContainerStructuralDeleteRoute,
) -> Result<Vec<(usize, usize)>, ContainerStructuralDeleteError> {
    let first = base_ranges
        .iter()
        .map(|range| range.0)
        .min()
        .ok_or(ContainerStructuralDeleteError::EmptyOwnership)?;
    let last = base_ranges
        .iter()
        .map(|range| range.1)
        .max()
        .ok_or(ContainerStructuralDeleteError::EmptyOwnership)?;
    match route {
        ContainerStructuralDeleteRoute::DocumentedDeviation => Ok(base_ranges.to_vec()),
        ContainerStructuralDeleteRoute::PreserveNewline => {
            let mut ranges = base_ranges.to_vec();
            for (cut_start, cut_end) in line_endings.iter().copied() {
                ranges = subtract_one_canonical_range(&ranges, cut_start, cut_end);
            }
            Ok(merge_canonical_ranges(ranges))
        }
        ContainerStructuralDeleteRoute::RewriteContinuationMarker => {
            Ok(merge_canonical_ranges([base_ranges, marker_holes].concat()))
        }
        ContainerStructuralDeleteRoute::BlockAwareStructuralEdit => {
            let spanning: Vec<_> = document
                .containers()
                .iter()
                .filter(|container| container.start <= first && last <= container.end)
                .collect();
            let first_container = spanning
                .first()
                .ok_or(ContainerStructuralDeleteError::NoOwningContainer)?;
            if spanning
                .iter()
                .any(|container| container.kind != first_container.kind)
            {
                return Err(ContainerStructuralDeleteError::MixedNestedContainers);
            }
            let container = spanning
                .iter()
                .max_by_key(|container| container.depth)
                .ok_or(ContainerStructuralDeleteError::NoOwningContainer)?;
            if last != container.end {
                return Err(ContainerStructuralDeleteError::NonSpanningConstruct);
            }
            Ok(vec![(first, container.end)])
        }
    }
}

/// Canonical ownership segments for one inline construct in document-aware
/// explicit shadow mode. Envelope fields in `InlineConstructMetadata` remain
/// useful for caret/hit-testing, but these disjoint ranges are the editing
/// ownership candidate because container markers may create holes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SegmentedInlineOwnership {
    pub construct_index: usize,
    pub family: ResolvedInlineFamily,
    pub canonical_ranges: Vec<(usize, usize)>,
    pub content_ranges: Vec<(usize, usize)>,
    pub container_marker_holes: Vec<(usize, usize)>,
    pub line_ending_ranges: Vec<(usize, usize)>,
}

/// Production-candidate shadow model for a visual selection. `canonical_ranges`
/// is the disjoint byte ownership after structural marker holes are removed;
/// `constructs` preserves construct identity and membership instead of reducing
/// the result to bytes alone.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SegmentedSelectionOwnership {
    pub canonical_ranges: Vec<(usize, usize)>,
    pub constructs: Vec<SegmentedInlineOwnership>,
}

fn subtract_one_canonical_range(
    ranges: &[(usize, usize)],
    cut_start: usize,
    cut_end: usize,
) -> Vec<(usize, usize)> {
    let mut result = Vec::new();
    for (start, end) in ranges.iter().copied() {
        if cut_end <= start || cut_start >= end {
            result.push((start, end));
            continue;
        }
        if cut_start > start {
            result.push((start, cut_start));
        }
        if cut_end < end {
            result.push((cut_end, end));
        }
    }
    result
}

fn overlapping_canonical_ranges(
    spans: &[ProjectionSpan],
    role: ProjectionRole,
    start: usize,
    end: usize,
) -> Vec<(usize, usize)> {
    spans
        .iter()
        .filter(|span| {
            span.role == role && start < span.canonical_end && end > span.canonical_start
        })
        .map(|span| (span.canonical_start.max(start), span.canonical_end.min(end)))
        .collect()
}

fn segmented_inline_ownership(
    projection: &Projection,
    construct_index: usize,
) -> SegmentedInlineOwnership {
    let construct = &projection.inline_constructs[construct_index];
    let mut content_ranges = vec![(construct.content_start, construct.content_end)];
    let marker_holes = overlapping_canonical_ranges(
        &projection.spans,
        ProjectionRole::BlockMarker,
        construct.content_start,
        construct.content_end,
    );
    for (hole_start, hole_end) in &marker_holes {
        content_ranges = subtract_one_canonical_range(&content_ranges, *hole_start, *hole_end);
    }
    let line_ending_ranges = overlapping_canonical_ranges(
        &projection.spans,
        ProjectionRole::LineEnding,
        construct.content_start,
        construct.content_end,
    );
    let canonical_ranges = merge_canonical_ranges(
        [
            vec![(construct.open_start, construct.open_end)],
            content_ranges.clone(),
            vec![(construct.close_start, construct.close_end)],
        ]
        .concat(),
    );
    SegmentedInlineOwnership {
        construct_index,
        family: construct.family,
        canonical_ranges,
        content_ranges,
        container_marker_holes: marker_holes,
        line_ending_ranges,
    }
}

type SegmentedOwnership = (Vec<(usize, usize)>, Vec<usize>);
pub fn document_shadow_segmented_construct_ownership(
    projection: &Projection,
) -> Vec<SegmentedInlineOwnership> {
    (0..projection.inline_constructs.len())
        .map(|index| segmented_inline_ownership(projection, index))
        .collect()
}

/// Segmented shadow ownership evidence for container-crossing constructs. The
/// production-shaped sidecar can only store canonical envelopes; this harness
/// API subtracts visible container markers and returns disjoint canonical edit
/// ranges. It is not yet a production FFI contract.
pub fn document_shadow_segmented_selection_ownership_model(
    projection: &Projection,
    visual_start: usize,
    visual_end: usize,
) -> Result<SegmentedSelectionOwnership, ShadowSelectionOwnershipError> {
    let (start, end, owned) =
        document_shadow_selection_ownership_impl(projection, visual_start, visual_end, false)?;
    let exact_full_construct = owned.iter().any(|index| {
        let construct = &projection.inline_constructs[*index];
        visual_start == construct.content_visual_start && visual_end == construct.content_visual_end
    });
    if !exact_full_construct
        && projection.spans.iter().any(|span| {
            matches!(
                span.role,
                ProjectionRole::LineEnding | ProjectionRole::BlockMarker
            ) && start < span.canonical_end
                && end > span.canonical_start
        })
    {
        return Err(ShadowSelectionOwnershipError::CrossesContainerStructure);
    }
    let mut ranges = vec![(start, end)];
    for span in &projection.spans {
        if span.role == ProjectionRole::BlockMarker {
            ranges =
                subtract_one_canonical_range(&ranges, span.canonical_start, span.canonical_end);
        }
    }
    let constructs: Vec<_> = owned
        .iter()
        .map(|index| segmented_inline_ownership(projection, *index))
        .collect();
    for construct in &constructs {
        ranges.extend(construct.canonical_ranges.iter().copied());
    }
    Ok(SegmentedSelectionOwnership {
        canonical_ranges: merge_canonical_ranges(ranges),
        constructs,
    })
}

pub fn document_shadow_segmented_selection_ownership(
    projection: &Projection,
    visual_start: usize,
    visual_end: usize,
) -> Result<SegmentedOwnership, ShadowSelectionOwnershipError> {
    let model =
        document_shadow_segmented_selection_ownership_model(projection, visual_start, visual_end)?;
    Ok((
        model.canonical_ranges,
        model
            .constructs
            .iter()
            .map(|construct| construct.construct_index)
            .collect(),
    ))
}

/// Compare final legacy document projection with document-aware explicit shadow
/// at visual text and hidden canonical range granularity.
pub fn document_explicit_shadow_differences(
    document: &Document,
    caret: Option<usize>,
) -> Vec<String> {
    let legacy = project_document_with_caret(document, caret);
    let shadow = project_document_explicit_shadow(document, caret);
    let mut differences = Vec::new();
    if legacy.visual_text != shadow.visual_text {
        differences.push(format!(
            "visual legacy={:?} shadow={:?}",
            legacy.visual_text, shadow.visual_text
        ));
    }
    let hidden = |projection: &Projection| {
        projection
            .spans
            .iter()
            .filter(|span| span.visibility == ProjectionVisibility::HiddenWhenIdle)
            .map(|span| (span.canonical_start, span.canonical_end))
            .collect::<Vec<_>>()
    };
    let legacy_hidden = hidden(&legacy);
    let shadow_hidden = hidden(&shadow);
    if legacy_hidden != shadow_hidden {
        differences.push(format!(
            "hidden legacy={legacy_hidden:?} shadow={shadow_hidden:?}"
        ));
    }
    differences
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

    let mut link_index = 0;
    while link_index < projection.spans.len() {
        if projection.spans[link_index].role != ProjectionRole::LinkOpen {
            link_index += 1;
            continue;
        }
        let open_index = link_index;
        let mut close_bracket_index = None;
        let mut close_paren_index = None;
        let mut scan = open_index + 1;
        while scan < projection.spans.len() {
            if projection.spans[scan].role == ProjectionRole::LinkCloseBracket {
                close_bracket_index = Some(scan);
            }
            if projection.spans[scan].role == ProjectionRole::LinkCloseParen {
                close_paren_index = Some(scan);
                break;
            }
            if projection.spans[scan].role == ProjectionRole::LinkOpen {
                break;
            }
            scan += 1;
        }
        let (Some(close_bracket_index), Some(close_paren_index)) =
            (close_bracket_index, close_paren_index)
        else {
            link_index += 1;
            continue;
        };
        let open = &projection.spans[open_index];
        let close = &projection.spans[close_paren_index];
        let hidden_link = open.visibility == ProjectionVisibility::HiddenWhenIdle
            && close.visibility == ProjectionVisibility::HiddenWhenIdle;
        if hidden_link {
            let label_spans = &projection.spans[open_index + 1..close_bracket_index];
            let visible_label: Vec<_> = label_spans
                .iter()
                .filter(|span| span.visual_end > span.visual_start)
                .collect();
            if let (Some(first), Some(last)) = (visible_label.first(), visible_label.last()) {
                let label_visual_start = first.visual_start;
                let label_visual_end = last.visual_end;
                let covers_visible_label =
                    visual_start <= label_visual_start && visual_end >= label_visual_end;
                let intersects_visible_label =
                    visual_start < label_visual_end && visual_end > label_visual_start;
                if covers_visible_label {
                    canonical_start = canonical_start.min(open.canonical_start);
                    canonical_end = canonical_end.max(close.canonical_end);
                } else if intersects_visible_label {
                    let fully_inside_label =
                        visual_start >= label_visual_start && visual_end <= label_visual_end;
                    if !fully_inside_label {
                        return Err(ProjectionMapError::HiddenSyntaxOwnership);
                    }
                    if visual_start == label_visual_start {
                        canonical_start = canonical_start.max(open.canonical_end);
                    }
                    if visual_end == label_visual_end {
                        canonical_end = canonical_end
                            .min(projection.spans[close_bracket_index].canonical_start);
                    }
                }
            }
        }
        link_index = close_paren_index + 1;
    }

    let mut index = 0;
    while index + 2 < projection.spans.len() {
        let open = &projection.spans[index];
        let content = &projection.spans[index + 1];
        let close = &projection.spans[index + 2];
        let hidden_inline_delimiters = (open.role == ProjectionRole::StrongOpen
            && content.role == ProjectionRole::StrongContent
            && close.role == ProjectionRole::StrongClose)
            || (open.role == ProjectionRole::EmphasisOpen
                && content.role == ProjectionRole::EmphasisContent
                && close.role == ProjectionRole::EmphasisClose)
            || (open.role == ProjectionRole::InlineCodeOpen
                && content.role == ProjectionRole::InlineCodeContent
                && close.role == ProjectionRole::InlineCodeClose);
        let hidden_strong = hidden_inline_delimiters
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
// - ABI version 2 is additive: inline construct sidecar APIs may be ignored by older clients.
// - ABI version 3 is additive: segmented shadow range count/write APIs use flattened fixed-size
//   CoreSegmentedRange records. They are host-endian, native word-width, naturally aligned in-process
//   ABI records, not a cross-platform binary serialization format.
// - Projection role codes are stable ABI values: 0 text, 1 strong-open, 2 strong-content, 3 strong-close,
//   4 block-marker, 5 blank, 6 line-ending, 7 emphasis-open, 8 emphasis-content, 9 emphasis-close,
//   10 link-open, 11 link-label, 12 link-close-bracket, 13 link-open-paren,
//   14 link-destination, 15 link-close-paren, 16 inline-code-open,
//   17 inline-code-content, 18 inline-code-close.
//   Visibility codes: 0 visible, 1 hidden-when-idle, 2 expanded-at-caret.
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

pub const CORE_SEGMENTED_RANGE_OWNERSHIP: i32 = 1;
pub const CORE_SEGMENTED_RANGE_CONTENT: i32 = 2;
pub const CORE_SEGMENTED_RANGE_CONTAINER_MARKER_HOLE: i32 = 3;
pub const CORE_SEGMENTED_RANGE_LINE_ENDING: i32 = 4;
pub const CORE_SEGMENTED_RANGE_SELECTION_UNION: i32 = 5;
pub const CORE_SEGMENTED_RANGE_SELECTION_MEMBERSHIP: i32 = 6;
pub const CORE_SEGMENTED_RANGE_STRUCTURAL_DELETE: i32 = 7;

/// Detailed additive shadow error taxonomy. Legacy APIs keep returning
/// -2/-4/-5/-6; v2 shadow-only APIs may return these more specific negative codes.
pub const CORE_SHADOW_ERROR_INVALID_VISUAL_RANGE: i32 = -102;
pub const CORE_SHADOW_ERROR_CAPACITY: i32 = -104;
pub const CORE_SHADOW_ERROR_CROSSES_HIDDEN_OWNERSHIP: i32 = -105;
pub const CORE_SHADOW_ERROR_NON_EXACT_STRUCTURAL_INTERSECTION: i32 = -106;
pub const CORE_SHADOW_ERROR_NON_SPANNING_STRUCTURAL_PLANNER: i32 = -107;
pub const CORE_SHADOW_ERROR_NO_CONSTRUCT_OR_UNSUPPORTED: i32 = -108;
pub const CORE_SHADOW_ERROR_MIXED_NESTED_CONTAINERS: i32 = -109;
/// Reserved for a future atomic snapshot/version ABI. Parallel-array shadow
/// snapshots are currently non-atomic and never emit this status.
pub const CORE_SHADOW_ERROR_STALE_SNAPSHOT_VERSION: i32 = -110;
pub const CORE_SHADOW_ERROR_CONSUMED_INTENT_LEASE: i32 = -111;
pub const CORE_SHADOW_ERROR_INVALID_INTENT_LEASE: i32 = -112;
pub const CORE_PROJECTION_MODEL_LEGACY: i32 = 1;
pub const CORE_PROJECTION_MODEL_EXPLICIT_SHADOW: i32 = 2;
pub const CORE_PROJECTION_COMMIT_REJECT_UNSUPPORTED_MODEL: i32 = -113;
pub const CORE_PROJECTION_COMMIT_REJECT_SAME_MODEL: i32 = -114;
pub const CORE_PROJECTION_COMMIT_REJECT_UNIMPLEMENTED: i32 = -115;
pub const CORE_SHADOW_ERROR_NO_EXACT_CANONICAL_VISUAL_MAPPING: i32 = -116;
pub const CORE_SHADOW_ERROR_AMBIGUOUS_VISUAL_CANONICAL_MAPPING: i32 = -117;

pub const CORE_SHADOW_PROVENANCE_UNKNOWN: i32 = 0;
pub const CORE_SHADOW_PROVENANCE_MOUSE: i32 = 1;
pub const CORE_SHADOW_PROVENANCE_KEYBOARD: i32 = 2;
pub const CORE_SHADOW_PROVENANCE_ACCESSIBILITY: i32 = 3;
pub const CORE_SHADOW_PROVENANCE_PROGRAMMATIC: i32 = 4;
pub const CORE_SHADOW_INTENT_DEFAULT: i32 = 0;
pub const CORE_SHADOW_INTENT_LITERAL_VISIBLE: i32 = 1;
pub const CORE_SHADOW_INTENT_EXPLICIT_STRUCTURAL: i32 = 2;
pub const CORE_SHADOW_INTENT_ENTRY_KEYBOARD_ONE_SHOT: i32 = 1;
pub const CORE_SHADOW_INTENT_ENTRY_ACCESSIBILITY_ACTION: i32 = 2;
pub const CORE_SHADOW_INTENT_ENTRY_CONTEXT_MENU: i32 = 3;
pub const CORE_SHADOW_INTENT_ENTRY_COMMAND_PALETTE: i32 = 4;
pub const CORE_SHADOW_INTENT_ENTRY_PROGRAMMATIC_API: i32 = 5;

/// Flattened ABI v3 segmented-ownership range record. `construct_index`
/// identifies membership in the same order as the inline-construct sidecar;
/// `kind` classifies ownership/content/hole/line-ending semantics.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CoreSegmentedRange {
    pub construct_index: usize,
    pub kind: i32,
    pub canonical_start: usize,
    pub canonical_end: usize,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CoreInlineConstruct {
    pub family: i32,
    pub open_start: usize,
    pub open_end: usize,
    pub content_start: usize,
    pub content_end: usize,
    pub close_start: usize,
    pub close_end: usize,
    pub open_visual_start: usize,
    pub open_visual_end: usize,
    pub content_visual_start: usize,
    pub content_visual_end: usize,
    pub close_visual_start: usize,
    pub close_visual_end: usize,
    pub expanded: i32,
}

fn core_segmented_ranges(document: &Document, caret: Option<usize>) -> Vec<CoreSegmentedRange> {
    let projection = project_document_explicit_shadow(document, caret);
    let mut records = Vec::new();
    for construct in document_shadow_segmented_construct_ownership(&projection) {
        for (kind, ranges) in [
            (CORE_SEGMENTED_RANGE_OWNERSHIP, &construct.canonical_ranges),
            (CORE_SEGMENTED_RANGE_CONTENT, &construct.content_ranges),
            (
                CORE_SEGMENTED_RANGE_CONTAINER_MARKER_HOLE,
                &construct.container_marker_holes,
            ),
            (
                CORE_SEGMENTED_RANGE_LINE_ENDING,
                &construct.line_ending_ranges,
            ),
        ] {
            records.extend(ranges.iter().map(|(start, end)| CoreSegmentedRange {
                construct_index: construct.construct_index,
                kind,
                canonical_start: *start,
                canonical_end: *end,
            }));
        }
    }
    records
}

fn core_segmented_selection_ranges(
    document: &Document,
    caret: Option<usize>,
    visual_start: usize,
    visual_end: usize,
) -> Result<Vec<CoreSegmentedRange>, ShadowSelectionOwnershipError> {
    let projection = project_document_explicit_shadow(document, caret);
    let model =
        document_shadow_segmented_selection_ownership_model(&projection, visual_start, visual_end)?;
    let mut records: Vec<_> = model
        .canonical_ranges
        .iter()
        .map(|(start, end)| CoreSegmentedRange {
            construct_index: usize::MAX,
            kind: CORE_SEGMENTED_RANGE_SELECTION_UNION,
            canonical_start: *start,
            canonical_end: *end,
        })
        .collect();
    records.extend(model.constructs.iter().map(|construct| {
        let envelope = &projection.inline_constructs[construct.construct_index];
        CoreSegmentedRange {
            construct_index: construct.construct_index,
            kind: CORE_SEGMENTED_RANGE_SELECTION_MEMBERSHIP,
            canonical_start: envelope.open_start,
            canonical_end: envelope.close_end,
        }
    }));
    Ok(records)
}

fn core_segmented_structural_delete_ranges(
    document: &Document,
    caret: Option<usize>,
    visual_start: usize,
    visual_end: usize,
) -> Result<Vec<CoreSegmentedRange>, i32> {
    let projection = project_document_explicit_shadow(document, caret);
    let model =
        document_shadow_segmented_selection_ownership_model(&projection, visual_start, visual_end)
            .map_err(segmented_selection_detailed_error)?;
    if model.constructs.len() != 1 {
        return Err(CORE_SHADOW_ERROR_NO_CONSTRUCT_OR_UNSUPPORTED);
    }
    let construct = &model.constructs[0];
    let ranges = container_structural_delete_ranges(
        document,
        &model.canonical_ranges,
        &construct.container_marker_holes,
        &construct.line_ending_ranges,
        ContainerStructuralDeleteRoute::BlockAwareStructuralEdit,
    )
    .map_err(|error| match error {
        ContainerStructuralDeleteError::MixedNestedContainers => {
            CORE_SHADOW_ERROR_MIXED_NESTED_CONTAINERS
        }
        ContainerStructuralDeleteError::EmptyOwnership
        | ContainerStructuralDeleteError::NoOwningContainer
        | ContainerStructuralDeleteError::NonSpanningConstruct => {
            CORE_SHADOW_ERROR_NON_SPANNING_STRUCTURAL_PLANNER
        }
    })?;
    Ok(ranges
        .iter()
        .map(|(start, end)| CoreSegmentedRange {
            construct_index: usize::MAX,
            kind: CORE_SEGMENTED_RANGE_STRUCTURAL_DELETE,
            canonical_start: *start,
            canonical_end: *end,
        })
        .collect())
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
        ProjectionRole::EmphasisOpen => 7,
        ProjectionRole::EmphasisContent => 8,
        ProjectionRole::EmphasisClose => 9,
        ProjectionRole::LinkOpen => 10,
        ProjectionRole::LinkLabel => 11,
        ProjectionRole::LinkCloseBracket => 12,
        ProjectionRole::LinkOpenParen => 13,
        ProjectionRole::LinkDestination => 14,
        ProjectionRole::LinkCloseParen => 15,
        ProjectionRole::InlineCodeOpen => 16,
        ProjectionRole::InlineCodeContent => 17,
        ProjectionRole::InlineCodeClose => 18,
    }
}

fn projection_visibility_code(visibility: ProjectionVisibility) -> i32 {
    match visibility {
        ProjectionVisibility::Visible => 0,
        ProjectionVisibility::HiddenWhenIdle => 1,
        ProjectionVisibility::ExpandedAtCaret => 2,
    }
}

fn inline_family_code(family: ResolvedInlineFamily) -> i32 {
    match family {
        ResolvedInlineFamily::Strong => 0,
        ResolvedInlineFamily::Emphasis => 1,
        ResolvedInlineFamily::InlineCode => 2,
    }
}

#[doc(hidden)]
pub fn core_inline_construct(construct: &InlineConstructMetadata) -> CoreInlineConstruct {
    CoreInlineConstruct {
        family: inline_family_code(construct.family),
        open_start: construct.open_start,
        open_end: construct.open_end,
        content_start: construct.content_start,
        content_end: construct.content_end,
        close_start: construct.close_start,
        close_end: construct.close_end,
        open_visual_start: construct.open_visual_start,
        open_visual_end: construct.open_visual_end,
        content_visual_start: construct.content_visual_start,
        content_visual_end: construct.content_visual_end,
        close_visual_start: construct.close_visual_start,
        close_visual_end: construct.close_visual_end,
        expanded: i32::from(construct.expanded),
    }
}

fn inline_constructs(document: &Document, caret: Option<usize>) -> Vec<CoreInlineConstruct> {
    project_document_with_caret(document, caret)
        .inline_constructs
        .iter()
        .map(core_inline_construct)
        .collect()
}

fn shadow_inline_constructs(document: &Document, caret: Option<usize>) -> Vec<CoreInlineConstruct> {
    project_document_explicit_shadow(document, caret)
        .inline_constructs
        .iter()
        .map(core_inline_construct)
        .collect()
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

fn caret_to_ffi(caret: Option<usize>) -> isize {
    caret.map_or(-1, |offset| offset as isize)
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

/// Returns the additive FFI ABI version. Version 2 adds inline construct
/// sidecar count/write APIs. Version 3 adds segmented shadow range count/write
/// APIs without changing CoreSyntaxSpan or CoreInlineConstruct layout.
#[no_mangle]
pub extern "C" fn typora_core_abi_version() -> i32 {
    3
}

/// Returns the number of caret-specific inline construct ownership records.
/// Legacy projection currently emits zero records; the API is additive so
/// older platform adapters can safely ignore it.
///
/// # Safety
/// `document` must be a valid document pointer.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_inline_construct_count(
    document: *const Document,
    caret_offset: isize,
) -> usize {
    if document.is_null() {
        return 0;
    }
    inline_constructs(&*document, caret_from_ffi(caret_offset)).len()
}

/// Writes inline construct ownership sidecar records in ascending resolver order.
///
/// # Safety
/// `out` must be writable for `capacity` CoreInlineConstruct values when capacity is nonzero.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_inline_construct_write(
    document: *const Document,
    caret_offset: isize,
    out: *mut CoreInlineConstruct,
    capacity: usize,
) -> i32 {
    if document.is_null() || (out.is_null() && capacity != 0) {
        return 0;
    }
    let constructs = inline_constructs(&*document, caret_from_ffi(caret_offset));
    if constructs.len() > capacity {
        return -4;
    }
    if !constructs.is_empty() {
        std::ptr::copy_nonoverlapping(constructs.as_ptr(), out, constructs.len());
    }
    constructs.len() as i32
}

/// Returns flattened ABI v3 segmented range records for the explicit-shadow
/// representation. This is a migration harness surface: production projection
/// remains unchanged, while this function exposes nonzero shadow records so
/// platform adapters can validate decoding before activation.
///
/// # Safety
/// `document` must be a valid document pointer.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_segmented_shadow_range_count(
    document: *const Document,
    caret_offset: isize,
) -> usize {
    if document.is_null() {
        return 0;
    }
    core_segmented_ranges(&*document, caret_from_ffi(caret_offset)).len()
}

/// Writes flattened ABI v3 segmented range records in construct order. Returns
/// -4 when capacity is insufficient. No variable-length arrays are embedded in
/// the fixed CoreInlineConstruct layout.
///
/// # Safety
/// `out` must be writable for `capacity` CoreSegmentedRange values when capacity is nonzero.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_segmented_shadow_range_write(
    document: *const Document,
    caret_offset: isize,
    out: *mut CoreSegmentedRange,
    capacity: usize,
) -> i32 {
    if document.is_null() || (out.is_null() && capacity != 0) {
        return 0;
    }
    let ranges = core_segmented_ranges(&*document, caret_from_ffi(caret_offset));
    if ranges.len() > capacity {
        return -4;
    }
    if !ranges.is_empty() {
        std::ptr::copy_nonoverlapping(ranges.as_ptr(), out, ranges.len());
    }
    ranges.len() as i32
}

/// Returns nonzero explicit-shadow inline construct envelope records for the
/// same caret-state migration snapshot. Production inline construct APIs remain
/// legacy/zero until activation.
///
/// # Safety
/// `document` must be a valid document pointer.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_inline_construct_shadow_count(
    document: *const Document,
    caret_offset: isize,
) -> usize {
    if document.is_null() {
        return 0;
    }
    shadow_inline_constructs(&*document, caret_from_ffi(caret_offset)).len()
}

/// Writes explicit-shadow inline construct envelope records.
///
/// # Safety
/// `out` must be writable for `capacity` CoreInlineConstruct values when capacity is nonzero.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_inline_construct_shadow_write(
    document: *const Document,
    caret_offset: isize,
    out: *mut CoreInlineConstruct,
    capacity: usize,
) -> i32 {
    if document.is_null() || (out.is_null() && capacity != 0) {
        return 0;
    }
    let constructs = shadow_inline_constructs(&*document, caret_from_ffi(caret_offset));
    if constructs.len() > capacity {
        return -4;
    }
    if !constructs.is_empty() {
        std::ptr::copy_nonoverlapping(constructs.as_ptr(), out, constructs.len());
    }
    constructs.len() as i32
}

/// Returns explicit-shadow priority-role projection span count for unified
/// shadow snapshot decoding. Production projection APIs remain unchanged.
///
/// # Safety
/// `document` must be a valid document pointer.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_shadow_projection_span_count(
    document: *const Document,
    caret_offset: isize,
) -> usize {
    if document.is_null() {
        return 0;
    }
    project_document_explicit_shadow(&*document, caret_from_ffi(caret_offset))
        .spans
        .len()
}

/// Writes explicit-shadow priority-role projection spans.
///
/// # Safety
/// `out` must be writable for `capacity` CoreSyntaxSpan values when capacity is nonzero.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_shadow_projection_write(
    document: *const Document,
    caret_offset: isize,
    out: *mut CoreSyntaxSpan,
    capacity: usize,
) -> i32 {
    if document.is_null() || (out.is_null() && capacity != 0) {
        return 0;
    }
    let spans: Vec<_> = project_document_explicit_shadow(&*document, caret_from_ffi(caret_offset))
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
        .collect();
    if spans.len() > capacity {
        return -4;
    }
    if !spans.is_empty() {
        std::ptr::copy_nonoverlapping(spans.as_ptr(), out, spans.len());
    }
    spans.len() as i32
}

fn segmented_selection_ffi_error(error: ShadowSelectionOwnershipError) -> i32 {
    match error {
        ShadowSelectionOwnershipError::InvalidVisualRange => -2,
        ShadowSelectionOwnershipError::CrossesHiddenOwnership => -5,
        ShadowSelectionOwnershipError::CrossesContainerStructure => -6,
    }
}

fn segmented_selection_detailed_error(error: ShadowSelectionOwnershipError) -> i32 {
    match error {
        ShadowSelectionOwnershipError::InvalidVisualRange => CORE_SHADOW_ERROR_INVALID_VISUAL_RANGE,
        ShadowSelectionOwnershipError::CrossesHiddenOwnership => {
            CORE_SHADOW_ERROR_CROSSES_HIDDEN_OWNERSHIP
        }
        ShadowSelectionOwnershipError::CrossesContainerStructure => {
            CORE_SHADOW_ERROR_NON_EXACT_STRUCTURAL_INTERSECTION
        }
    }
}

fn legacy_structural_status_from_detailed(detail: i32) -> i32 {
    match detail {
        CORE_SHADOW_ERROR_INVALID_VISUAL_RANGE => -2,
        CORE_SHADOW_ERROR_CROSSES_HIDDEN_OWNERSHIP => -5,
        _ => -6,
    }
}

/// Returns the flattened record count for an explicit-shadow visual-selection
/// ownership union, or a negative error. Nonnegative records are union ranges
/// followed by construct membership records.
///
/// # Safety
/// `document` must be a valid document pointer.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_segmented_shadow_selection_count(
    document: *const Document,
    caret_offset: isize,
    visual_start: usize,
    visual_end: usize,
) -> i32 {
    if document.is_null() {
        return 0;
    }
    match core_segmented_selection_ranges(
        &*document,
        caret_from_ffi(caret_offset),
        visual_start,
        visual_end,
    ) {
        Ok(records) => records.len() as i32,
        Err(error) => segmented_selection_ffi_error(error),
    }
}

/// Writes flattened selection-union and membership records. Capacity failure
/// returns -4 before writing any output record.
///
/// # Safety
/// `out` must be writable for `capacity` CoreSegmentedRange values when capacity is nonzero.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_segmented_shadow_selection_write(
    document: *const Document,
    caret_offset: isize,
    visual_start: usize,
    visual_end: usize,
    out: *mut CoreSegmentedRange,
    capacity: usize,
) -> i32 {
    if document.is_null() || (out.is_null() && capacity != 0) {
        return 0;
    }
    let records = match core_segmented_selection_ranges(
        &*document,
        caret_from_ffi(caret_offset),
        visual_start,
        visual_end,
    ) {
        Ok(records) => records,
        Err(error) => return segmented_selection_ffi_error(error),
    };
    if records.len() > capacity {
        return -4;
    }
    if !records.is_empty() {
        std::ptr::copy_nonoverlapping(records.as_ptr(), out, records.len());
    }
    records.len() as i32
}

/// Returns the flattened record count for a block-aware structural deletion
/// candidate, or a negative error. `-6` means the narrow structural planner is
/// fail-closed for this selection/container shape.
///
/// # Safety
/// `document` must be a valid document pointer.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_segmented_shadow_structural_delete_count(
    document: *const Document,
    caret_offset: isize,
    visual_start: usize,
    visual_end: usize,
) -> i32 {
    if document.is_null() {
        return 0;
    }
    match core_segmented_structural_delete_ranges(
        &*document,
        caret_from_ffi(caret_offset),
        visual_start,
        visual_end,
    ) {
        Ok(records) => records.len() as i32,
        Err(error) => legacy_structural_status_from_detailed(error),
    }
}

/// Writes flattened block-aware structural deletion ranges. Capacity failure
/// returns -4 before writing any output record.
///
/// # Safety
/// `out` must be writable for `capacity` CoreSegmentedRange values when capacity is nonzero.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_segmented_shadow_structural_delete_write(
    document: *const Document,
    caret_offset: isize,
    visual_start: usize,
    visual_end: usize,
    out: *mut CoreSegmentedRange,
    capacity: usize,
) -> i32 {
    if document.is_null() || (out.is_null() && capacity != 0) {
        return 0;
    }
    let records = match core_segmented_structural_delete_ranges(
        &*document,
        caret_from_ffi(caret_offset),
        visual_start,
        visual_end,
    ) {
        Ok(records) => records,
        Err(error) => return legacy_structural_status_from_detailed(error),
    };
    if records.len() > capacity {
        return -4;
    }
    if !records.is_empty() {
        std::ptr::copy_nonoverlapping(records.as_ptr(), out, records.len());
    }
    records.len() as i32
}

fn core_literal_selection_ranges(
    document: &Document,
    caret: Option<usize>,
    visual_start: usize,
    visual_end: usize,
) -> Result<Vec<CoreSegmentedRange>, ShadowSelectionOwnershipError> {
    let projection = project_document_explicit_shadow(document, caret);
    if visual_start >= visual_end || visual_end > projection.visual_text.len() {
        return Err(ShadowSelectionOwnershipError::InvalidVisualRange);
    }
    let start = canonical_offset_for_visual_offset(&projection, visual_start)
        .map_err(|_| ShadowSelectionOwnershipError::InvalidVisualRange)?;
    let end = canonical_offset_for_visual_offset(&projection, visual_end)
        .map_err(|_| ShadowSelectionOwnershipError::InvalidVisualRange)?;
    if start >= end {
        return Err(ShadowSelectionOwnershipError::InvalidVisualRange);
    }
    Ok(vec![CoreSegmentedRange {
        construct_index: usize::MAX,
        kind: CORE_SEGMENTED_RANGE_SELECTION_UNION,
        canonical_start: start,
        canonical_end: end,
    }])
}

fn valid_shadow_provenance(provenance: i32) -> bool {
    (CORE_SHADOW_PROVENANCE_UNKNOWN..=CORE_SHADOW_PROVENANCE_PROGRAMMATIC).contains(&provenance)
}

fn core_intent_selection_ranges(
    document: &Document,
    caret: Option<usize>,
    visual_start: usize,
    visual_end: usize,
    provenance: i32,
    intent: i32,
) -> Result<Vec<CoreSegmentedRange>, i32> {
    if !valid_shadow_provenance(provenance) {
        return Err(CORE_SHADOW_ERROR_NO_CONSTRUCT_OR_UNSUPPORTED);
    }
    match intent {
        CORE_SHADOW_INTENT_LITERAL_VISIBLE => {
            core_literal_selection_ranges(document, caret, visual_start, visual_end)
                .map_err(segmented_selection_detailed_error)
        }
        CORE_SHADOW_INTENT_EXPLICIT_STRUCTURAL => {
            core_segmented_selection_ranges(document, caret, visual_start, visual_end)
                .map_err(segmented_selection_detailed_error)
        }
        _ => Err(CORE_SHADOW_ERROR_NO_CONSTRUCT_OR_UNSUPPORTED),
    }
}

/// Shadow-only intent-aware selection status. Literal intent never expands to
/// hidden delimiter ownership; explicit structural intent uses exact ownership;
/// default/unknown intent is conservative fail-closed. Provenance is metadata
/// and does not itself grant structural intent.
/// # Safety
/// `document` must be valid.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_segmented_shadow_selection_status_intent(
    document: *const Document,
    caret_offset: isize,
    visual_start: usize,
    visual_end: usize,
    provenance: i32,
    intent: i32,
) -> i32 {
    if document.is_null() {
        return 0;
    }
    match core_intent_selection_ranges(
        &*document,
        caret_from_ffi(caret_offset),
        visual_start,
        visual_end,
        provenance,
        intent,
    ) {
        Ok(records) => records.len() as i32,
        Err(error) => error,
    }
}

/// Shadow-only intent-aware selection writer. Capacity failure returns -104 before writing.
/// # Safety
/// `out` must be writable for capacity records.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_segmented_shadow_selection_write_intent(
    document: *const Document,
    caret_offset: isize,
    visual_start: usize,
    visual_end: usize,
    provenance: i32,
    intent: i32,
    out: *mut CoreSegmentedRange,
    capacity: usize,
) -> i32 {
    if document.is_null() || (out.is_null() && capacity != 0) {
        return 0;
    }
    let records = match core_intent_selection_ranges(
        &*document,
        caret_from_ffi(caret_offset),
        visual_start,
        visual_end,
        provenance,
        intent,
    ) {
        Ok(records) => records,
        Err(error) => return error,
    };
    if records.len() > capacity {
        return CORE_SHADOW_ERROR_CAPACITY;
    }
    if !records.is_empty() {
        std::ptr::copy_nonoverlapping(records.as_ptr(), out, records.len());
    }
    records.len() as i32
}

/// Shadow-only intent-aware structural planner status. Only explicit structural
/// intent may use exact structural ownership; literal/default are fail-closed.
/// # Safety
/// `document` must be valid.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_segmented_shadow_structural_status_intent(
    document: *const Document,
    caret_offset: isize,
    visual_start: usize,
    visual_end: usize,
    provenance: i32,
    intent: i32,
) -> i32 {
    if document.is_null() {
        return 0;
    }
    if !valid_shadow_provenance(provenance) || intent != CORE_SHADOW_INTENT_EXPLICIT_STRUCTURAL {
        return CORE_SHADOW_ERROR_NO_CONSTRUCT_OR_UNSUPPORTED;
    }
    match core_segmented_structural_delete_ranges(
        &*document,
        caret_from_ffi(caret_offset),
        visual_start,
        visual_end,
    ) {
        Ok(records) => records.len() as i32,
        Err(error) => error,
    }
}

/// Opaque one-shot explicit structural intent lease. It records document identity,
/// revision, caret state, exact visual range, input provenance, and an explicit
/// entry action. Ordinary selection provenance cannot create a lease; the host
/// must pass one of the explicit entry constants. The lease is shadow-only,
/// non-persisted, not thread-safe, and must be released exactly once before the
/// document is freed. It stores document identity for validation only and does
/// not own or borrow document data.
pub struct CoreShadowIntentLease {
    document_identity: usize,
    revision: u64,
    projection_epoch: u64,
    caret: Option<usize>,
    visual_start: usize,
    visual_end: usize,
    provenance: i32,
    entry: i32,
    consumed: bool,
}

fn valid_shadow_intent_entry(entry: i32) -> bool {
    (CORE_SHADOW_INTENT_ENTRY_KEYBOARD_ONE_SHOT..=CORE_SHADOW_INTENT_ENTRY_PROGRAMMATIC_API)
        .contains(&entry)
}

/// Acquires a one-shot explicit structural intent lease. Returns null for a
/// collapsed range, invalid provenance, unknown entry, or null document.
/// # Safety
/// `document` must be valid. The returned lease must be released exactly once.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_intent_lease_acquire(
    document: *const Document,
    caret_offset: isize,
    visual_start: usize,
    visual_end: usize,
    provenance: i32,
    entry: i32,
) -> *mut CoreShadowIntentLease {
    if document.is_null()
        || visual_start >= visual_end
        || !valid_shadow_provenance(provenance)
        || !valid_shadow_intent_entry(entry)
    {
        return std::ptr::null_mut();
    }
    Box::into_raw(Box::new(CoreShadowIntentLease {
        document_identity: document as usize,
        revision: (*document).revision,
        projection_epoch: (*document).projection_epoch,
        caret: caret_from_ffi(caret_offset),
        visual_start,
        visual_end,
        provenance,
        entry,
        consumed: false,
    }))
}

/// Releases a structural intent lease. Use after release is a client contract violation.
/// # Safety
/// `lease` must be a live pointer returned by acquire and not previously released.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_intent_lease_release(
    lease: *mut CoreShadowIntentLease,
) {
    if !lease.is_null() {
        drop(Box::from_raw(lease));
    }
}

unsafe fn validate_shadow_intent_lease(
    document: *const Document,
    lease: *mut CoreShadowIntentLease,
    visual_start: usize,
    visual_end: usize,
) -> Result<Option<usize>, i32> {
    if document.is_null() || lease.is_null() {
        return Err(CORE_SHADOW_ERROR_INVALID_INTENT_LEASE);
    }
    let lease_ref = &*lease;
    if lease_ref.consumed {
        return Err(CORE_SHADOW_ERROR_CONSUMED_INTENT_LEASE);
    }
    if lease_ref.document_identity != document as usize
        || lease_ref.revision != (*document).revision
        || lease_ref.projection_epoch != (*document).projection_epoch
        || lease_ref.visual_start != visual_start
        || lease_ref.visual_end != visual_end
        || !valid_shadow_provenance(lease_ref.provenance)
        || !valid_shadow_intent_entry(lease_ref.entry)
    {
        return Err(CORE_SHADOW_ERROR_INVALID_INTENT_LEASE);
    }
    Ok(lease_ref.caret)
}

/// Validates a live structural intent lease without consuming it. Returns 1,
/// `-111` for an already consumed lease, or `-112` for stale/mismatched input.
/// # Safety
/// Document/lease lifetime and single-threaded lease contract must be upheld.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_intent_lease_validate(
    document: *const Document,
    lease: *mut CoreShadowIntentLease,
    visual_start: usize,
    visual_end: usize,
) -> i32 {
    validate_shadow_intent_lease(document, lease, visual_start, visual_end)
        .map_or_else(|error| error, |_| 1)
}

unsafe fn consume_shadow_intent_lease(
    document: *const Document,
    lease: *mut CoreShadowIntentLease,
    visual_start: usize,
    visual_end: usize,
) -> Result<Option<usize>, i32> {
    let caret = validate_shadow_intent_lease(document, lease, visual_start, visual_end)?;
    (*lease).consumed = true;
    Ok(caret)
}

macro_rules! intent_lease_query {
    ($document:ident, $lease:ident, $visual_start:ident, $visual_end:ident, $planner:expr, $error_mapper:expr) => {{
        if $document.is_null() {
            return 0;
        }
        let caret = match consume_shadow_intent_lease($document, $lease, $visual_start, $visual_end)
        {
            Ok(caret) => caret,
            Err(error) => return error,
        };
        match $planner(&*$document, caret, $visual_start, $visual_end) {
            Ok(records) => records,
            Err(error) => return $error_mapper(error),
        }
    }};
}

/// Consumes a valid structural intent lease and returns the explicit structural
/// planner status. The lease is consumed even when the planner rejects the shape.
/// # Safety
/// Document/lease lifetime and single-threaded lease contract must be upheld.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_intent_lease_structural_status_consume(
    document: *const Document,
    lease: *mut CoreShadowIntentLease,
    visual_start: usize,
    visual_end: usize,
) -> i32 {
    let records = intent_lease_query!(
        document,
        lease,
        visual_start,
        visual_end,
        core_segmented_structural_delete_ranges,
        |error| error
    );
    records.len() as i32
}

/// Consumes a valid lease and writes explicit structural planner ranges. Capacity
/// failure returns `-104` before writing; the lease is still consumed.
/// # Safety
/// `out` must be writable for capacity records; lease contract must be upheld.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_intent_lease_structural_write_consume(
    document: *const Document,
    lease: *mut CoreShadowIntentLease,
    visual_start: usize,
    visual_end: usize,
    out: *mut CoreSegmentedRange,
    capacity: usize,
) -> i32 {
    if out.is_null() && capacity != 0 {
        return 0;
    }
    let records = intent_lease_query!(
        document,
        lease,
        visual_start,
        visual_end,
        core_segmented_structural_delete_ranges,
        |error| error
    );
    if records.len() > capacity {
        return CORE_SHADOW_ERROR_CAPACITY;
    }
    if !records.is_empty() {
        std::ptr::copy_nonoverlapping(records.as_ptr(), out, records.len());
    }
    records.len() as i32
}

/// Consumes a valid lease and returns the explicit structural selection-union status.
/// # Safety
/// Document/lease lifetime and single-threaded lease contract must be upheld.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_intent_lease_selection_status_consume(
    document: *const Document,
    lease: *mut CoreShadowIntentLease,
    visual_start: usize,
    visual_end: usize,
) -> i32 {
    let records = intent_lease_query!(
        document,
        lease,
        visual_start,
        visual_end,
        core_segmented_selection_ranges,
        segmented_selection_detailed_error
    );
    records.len() as i32
}

/// Consumes a valid lease and writes explicit structural selection-union ranges.
/// Capacity failure returns `-104` before writing; the lease is still consumed.
/// # Safety
/// `out` must be writable for capacity records; lease contract must be upheld.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_intent_lease_selection_write_consume(
    document: *const Document,
    lease: *mut CoreShadowIntentLease,
    visual_start: usize,
    visual_end: usize,
    out: *mut CoreSegmentedRange,
    capacity: usize,
) -> i32 {
    if out.is_null() && capacity != 0 {
        return 0;
    }
    let records = intent_lease_query!(
        document,
        lease,
        visual_start,
        visual_end,
        core_segmented_selection_ranges,
        segmented_selection_detailed_error
    );
    if records.len() > capacity {
        return CORE_SHADOW_ERROR_CAPACITY;
    }
    if !records.is_empty() {
        std::ptr::copy_nonoverlapping(records.as_ptr(), out, records.len());
    }
    records.len() as i32
}

/// Opaque explicit-shadow snapshot lease. The snapshot borrows the document and
/// records the document revision/caret state at acquire time. It is shadow-only,
/// host-process-only, non-persisted, not thread-safe, and must be released before
/// the document is freed. Any document mutation makes the lease stale; using a
/// released snapshot pointer is a client contract violation.
pub struct CoreShadowSnapshot {
    document: *const Document,
    revision: u64,
    projection_epoch: u64,
    caret: Option<usize>,
}

unsafe fn shadow_snapshot_document<'a>(
    snapshot: *const CoreShadowSnapshot,
) -> Result<&'a Document, i32> {
    if snapshot.is_null() {
        return Err(0);
    }
    let snapshot_ref = &*snapshot;
    if snapshot_ref.document.is_null() {
        return Err(CORE_SHADOW_ERROR_STALE_SNAPSHOT_VERSION);
    }
    let document = &*snapshot_ref.document;
    if document.revision != snapshot_ref.revision
        || document.projection_epoch != snapshot_ref.projection_epoch
    {
        return Err(CORE_SHADOW_ERROR_STALE_SNAPSHOT_VERSION);
    }
    Ok(document)
}

unsafe fn shadow_snapshot_caret(snapshot: *const CoreShadowSnapshot) -> isize {
    if snapshot.is_null() {
        return -1;
    }
    caret_to_ffi((*snapshot).caret)
}

fn exact_canonical_to_visual_shadow(
    document: &Document,
    caret: Option<usize>,
    canonical: usize,
) -> Result<usize, i32> {
    if canonical > document.source.len() {
        return Err(CORE_SHADOW_ERROR_NO_EXACT_CANONICAL_VISUAL_MAPPING);
    }
    if canonical == 0 {
        return Ok(0);
    }
    let projection = project_document_explicit_shadow(document, caret);
    if canonical == document.source.len() {
        return Ok(projection.visual_text.len());
    }
    let mut candidates = Vec::new();
    for span in &projection.spans {
        if span.visual_end <= span.visual_start {
            continue;
        }
        if canonical > span.canonical_start && canonical < span.canonical_end {
            candidates.push(span.visual_start + (canonical - span.canonical_start));
        } else if canonical == span.canonical_start {
            candidates.push(span.visual_start);
        } else if canonical == span.canonical_end {
            candidates.push(span.visual_end);
        }
    }
    candidates.sort_unstable();
    candidates.dedup();
    if candidates.len() == 1 {
        Ok(candidates[0])
    } else {
        Err(CORE_SHADOW_ERROR_NO_EXACT_CANONICAL_VISUAL_MAPPING)
    }
}

fn exact_visual_to_canonical_shadow(
    document: &Document,
    caret: Option<usize>,
    visual: usize,
) -> Result<usize, i32> {
    let projection = project_document_explicit_shadow(document, caret);
    if visual > projection.visual_text.len() {
        return Err(CORE_SHADOW_ERROR_AMBIGUOUS_VISUAL_CANONICAL_MAPPING);
    }
    let mut candidates = Vec::new();
    for span in &projection.spans {
        if span.visual_end <= span.visual_start {
            continue;
        }
        if visual > span.visual_start && visual < span.visual_end {
            candidates.push(span.canonical_start + (visual - span.visual_start));
        } else if visual == span.visual_start {
            candidates.push(span.canonical_start);
        } else if visual == span.visual_end {
            candidates.push(span.canonical_end);
        }
    }
    candidates.sort_unstable();
    candidates.dedup();
    if candidates.len() == 1 {
        Ok(candidates[0])
    } else {
        Err(CORE_SHADOW_ERROR_AMBIGUOUS_VISUAL_CANONICAL_MAPPING)
    }
}

/// Shadow-only exact canonical insertion-position to visual insertion-position mapping.
/// Hidden delimiter interior boundaries have no exact visible insertion position and
/// return `-116`; zero-length hidden spans are never silently clamped. Document endpoints
/// map to projection endpoints.
/// # Safety
/// `document` and `out_visual` must be valid.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_map_canonical_to_visual(
    document: *const Document,
    caret_offset: isize,
    canonical: usize,
    out_visual: *mut usize,
) -> i32 {
    if document.is_null() || out_visual.is_null() {
        return CORE_SHADOW_ERROR_NO_EXACT_CANONICAL_VISUAL_MAPPING;
    }
    match exact_canonical_to_visual_shadow(&*document, caret_from_ffi(caret_offset), canonical) {
        Ok(visual) => {
            *out_visual = visual;
            1
        }
        Err(status) => status,
    }
}

/// Shadow-only exact visual insertion-position to canonical insertion-position mapping.
/// Ambiguous reverse positions, including visual positions where hidden-delimiter
/// boundaries collapse, return `-117` rather than choosing ownership silently.
/// # Safety
/// `document` and `out_canonical` must be valid.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_map_visual_to_canonical(
    document: *const Document,
    caret_offset: isize,
    visual: usize,
    out_canonical: *mut usize,
) -> i32 {
    if document.is_null() || out_canonical.is_null() {
        return CORE_SHADOW_ERROR_AMBIGUOUS_VISUAL_CANONICAL_MAPPING;
    }
    match exact_visual_to_canonical_shadow(&*document, caret_from_ffi(caret_offset), visual) {
        Ok(canonical) => {
            *out_canonical = canonical;
            1
        }
        Err(status) => status,
    }
}

/// Shadow-only canonical selection remap. Both endpoints must map exactly; either
/// endpoint failure rejects the whole selection remap.
/// # Safety
/// `document`, `out_visual_anchor`, and `out_visual_active` must be valid.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_remap_canonical_selection(
    document: *const Document,
    caret_offset: isize,
    canonical_anchor: usize,
    canonical_active: usize,
    out_visual_anchor: *mut usize,
    out_visual_active: *mut usize,
) -> i32 {
    if document.is_null() || out_visual_anchor.is_null() || out_visual_active.is_null() {
        return CORE_SHADOW_ERROR_NO_EXACT_CANONICAL_VISUAL_MAPPING;
    }
    let caret = caret_from_ffi(caret_offset);
    let anchor = match exact_canonical_to_visual_shadow(&*document, caret, canonical_anchor) {
        Ok(value) => value,
        Err(status) => return status,
    };
    let active = match exact_canonical_to_visual_shadow(&*document, caret, canonical_active) {
        Ok(value) => value,
        Err(status) => return status,
    };
    *out_visual_anchor = anchor;
    *out_visual_active = active;
    1
}

/// Returns the canonical document revision used for snapshot/lease coherence.
/// # Safety
/// `document` must be valid.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_revision(document: *const Document) -> u64 {
    if document.is_null() {
        return 0;
    }
    (*document).revision
}

/// Returns the runtime projection model identifier. The only production model is legacy;
/// explicit-shadow remains a migration/test target and is not active.
/// # Safety
/// `document` must be valid.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_projection_model(document: *const Document) -> i32 {
    if document.is_null() {
        return 0;
    }
    (*document).projection_model
}

/// Validates a runtime projection commit request without changing state. A syntactically
/// valid explicit-shadow target returns `1`; unsupported targets return `-113`, and a
/// same-model no-op request returns `-114`. Validation success does not imply execution
/// support.
/// # Safety
/// `document` must be valid.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_projection_commit_validate(
    document: *const Document,
    target_model: i32,
) -> i32 {
    if document.is_null() {
        return CORE_PROJECTION_COMMIT_REJECT_UNSUPPORTED_MODEL;
    }
    if target_model != CORE_PROJECTION_MODEL_LEGACY
        && target_model != CORE_PROJECTION_MODEL_EXPLICIT_SHADOW
    {
        return CORE_PROJECTION_COMMIT_REJECT_UNSUPPORTED_MODEL;
    }
    if target_model == (*document).projection_model {
        return CORE_PROJECTION_COMMIT_REJECT_SAME_MODEL;
    }
    1
}

/// Runtime projection commit skeleton. The controller currently has no atomic
/// storage/attribution/accessibility transaction implementation, so even a validated
/// cross-model request fails closed with `-115` and leaves model/epoch unchanged.
/// # Safety
/// `document` must be valid.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_projection_commit(
    document: *mut Document,
    target_model: i32,
) -> i32 {
    let validation = typora_core_document_projection_commit_validate(document, target_model);
    if validation != 1 {
        return validation;
    }
    CORE_PROJECTION_COMMIT_REJECT_UNIMPLEMENTED
}

/// Returns the shadow-only projection model epoch. This is a coherence token for
/// projection model/caret/revision state; production projection behavior does not use it.
/// # Safety
/// `document` must be valid.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_shadow_projection_epoch(
    document: *const Document,
) -> u64 {
    if document.is_null() {
        return 0;
    }
    (*document).projection_epoch
}

/// Advances the shadow-only projection model epoch and returns the new value. This
/// harness/API models a model-only projection switch without a document edit. Existing
/// snapshot and intent leases become stale because they record the prior epoch.
/// Production projection/editing behavior is unchanged.
/// # Safety
/// `document` must be valid and serialized on one thread with lease users.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_shadow_projection_epoch_advance(
    document: *mut Document,
) -> u64 {
    if document.is_null() {
        return 0;
    }
    (*document).projection_epoch = (*document).projection_epoch.wrapping_add(1);
    (*document).projection_epoch
}

/// Acquires a shadow-only snapshot lease for one document revision and caret state.
/// Returns null for invalid input. The caller must release it exactly once with
/// typora_core_shadow_snapshot_release and must not use it after release or after
/// the document is freed.
///
/// # Safety
/// `document` must remain valid and serialized on one thread until release.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_snapshot_acquire(
    document: *const Document,
    caret_offset: isize,
) -> *mut CoreShadowSnapshot {
    if document.is_null() {
        return std::ptr::null_mut();
    }
    Box::into_raw(Box::new(CoreShadowSnapshot {
        document,
        revision: (*document).revision,
        projection_epoch: (*document).projection_epoch,
        caret: caret_from_ffi(caret_offset),
    }))
}

/// Releases a shadow snapshot lease. Using the pointer after this call is forbidden.
///
/// # Safety
/// `snapshot` must be a live pointer returned by acquire and not previously released.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_snapshot_release(snapshot: *mut CoreShadowSnapshot) {
    if !snapshot.is_null() {
        drop(Box::from_raw(snapshot));
    }
}

macro_rules! snapshot_query {
    ($name:ident, $legacy:ident, $snapshot:ident, $($arg:expr),*) => {{
        let caret = shadow_snapshot_caret($snapshot);
        match shadow_snapshot_document($snapshot) {
            Ok(document) => {
                let result = $legacy(document as *const Document, caret, $($arg),*);
                result as i32
            }
            Err(error) => error,
        }
    }};
}

/// Returns projection span count for a live snapshot or `-110` when stale.
/// # Safety
/// Snapshot/document lifetime and single-threaded lease contract must be upheld.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_snapshot_projection_span_count(
    snapshot: *const CoreShadowSnapshot,
) -> i32 {
    snapshot_query!(
        typora_core_shadow_snapshot_projection_span_count,
        typora_core_document_shadow_projection_span_count,
        snapshot,
    )
}

/// Writes projection spans for a live snapshot. Capacity failure returns -4 and stale returns -110.
/// # Safety
/// `out` must be writable for capacity records; lease contract must be upheld.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_snapshot_projection_write(
    snapshot: *const CoreShadowSnapshot,
    out: *mut CoreSyntaxSpan,
    capacity: usize,
) -> i32 {
    snapshot_query!(
        typora_core_shadow_snapshot_projection_write,
        typora_core_document_shadow_projection_write,
        snapshot,
        out,
        capacity
    )
}

/// Returns inline construct count for a live snapshot or `-110` when stale.
/// # Safety
/// Lease contract must be upheld.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_snapshot_inline_construct_count(
    snapshot: *const CoreShadowSnapshot,
) -> i32 {
    snapshot_query!(
        typora_core_shadow_snapshot_inline_construct_count,
        typora_core_document_inline_construct_shadow_count,
        snapshot,
    )
}

/// Writes inline construct envelopes for a live snapshot.
/// # Safety
/// `out` must be writable for capacity records; lease contract must be upheld.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_snapshot_inline_construct_write(
    snapshot: *const CoreShadowSnapshot,
    out: *mut CoreInlineConstruct,
    capacity: usize,
) -> i32 {
    snapshot_query!(
        typora_core_shadow_snapshot_inline_construct_write,
        typora_core_document_inline_construct_shadow_write,
        snapshot,
        out,
        capacity
    )
}

/// Returns segmented range count for a live snapshot or `-110` when stale.
/// # Safety
/// Lease contract must be upheld.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_snapshot_segmented_range_count(
    snapshot: *const CoreShadowSnapshot,
) -> i32 {
    snapshot_query!(
        typora_core_shadow_snapshot_segmented_range_count,
        typora_core_document_segmented_shadow_range_count,
        snapshot,
    )
}

/// Writes segmented ownership ranges for a live snapshot.
/// # Safety
/// `out` must be writable for capacity records; lease contract must be upheld.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_snapshot_segmented_range_write(
    snapshot: *const CoreShadowSnapshot,
    out: *mut CoreSegmentedRange,
    capacity: usize,
) -> i32 {
    snapshot_query!(
        typora_core_shadow_snapshot_segmented_range_write,
        typora_core_document_segmented_shadow_range_write,
        snapshot,
        out,
        capacity
    )
}

/// Returns detailed selection-union status for a live snapshot or `-110` when stale.
/// # Safety
/// Lease contract must be upheld.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_snapshot_selection_status_v2(
    snapshot: *const CoreShadowSnapshot,
    visual_start: usize,
    visual_end: usize,
) -> i32 {
    snapshot_query!(
        typora_core_shadow_snapshot_selection_status_v2,
        typora_core_document_segmented_shadow_selection_status_v2,
        snapshot,
        visual_start,
        visual_end
    )
}

/// Writes selection-union records for a live snapshot. Capacity failure returns -104
/// before writing; stale returns -110.
/// # Safety
/// `out` must be writable for capacity records; lease contract must be upheld.
#[no_mangle]
pub unsafe extern "C" fn typora_core_shadow_snapshot_selection_write_v2(
    snapshot: *const CoreShadowSnapshot,
    visual_start: usize,
    visual_end: usize,
    out: *mut CoreSegmentedRange,
    capacity: usize,
) -> i32 {
    snapshot_query!(
        typora_core_shadow_snapshot_selection_write_v2,
        typora_core_document_segmented_shadow_selection_write_v2,
        snapshot,
        visual_start,
        visual_end,
        out,
        capacity
    )
}

/// Detailed additive shadow-only selection status. Successful return is the
/// record count; negative returns use CORE_SHADOW_ERROR_* rather than the
/// legacy overloaded -2/-5/-6 values. This does not change the legacy API.
///
/// # Safety
/// `document` must be a valid document pointer.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_segmented_shadow_selection_status_v2(
    document: *const Document,
    caret_offset: isize,
    visual_start: usize,
    visual_end: usize,
) -> i32 {
    if document.is_null() {
        return 0;
    }
    match core_segmented_selection_ranges(
        &*document,
        caret_from_ffi(caret_offset),
        visual_start,
        visual_end,
    ) {
        Ok(records) => records.len() as i32,
        Err(error) => segmented_selection_detailed_error(error),
    }
}

/// Detailed additive shadow-only selection writer. Capacity failure returns
/// CORE_SHADOW_ERROR_CAPACITY before writing any output record.
///
/// # Safety
/// `out` must be writable for `capacity` CoreSegmentedRange values when capacity is nonzero.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_segmented_shadow_selection_write_v2(
    document: *const Document,
    caret_offset: isize,
    visual_start: usize,
    visual_end: usize,
    out: *mut CoreSegmentedRange,
    capacity: usize,
) -> i32 {
    if document.is_null() || (out.is_null() && capacity != 0) {
        return 0;
    }
    let records = match core_segmented_selection_ranges(
        &*document,
        caret_from_ffi(caret_offset),
        visual_start,
        visual_end,
    ) {
        Ok(records) => records,
        Err(error) => return segmented_selection_detailed_error(error),
    };
    if records.len() > capacity {
        return CORE_SHADOW_ERROR_CAPACITY;
    }
    if !records.is_empty() {
        std::ptr::copy_nonoverlapping(records.as_ptr(), out, records.len());
    }
    records.len() as i32
}

/// Detailed additive shadow-only structural deletion status. Negative returns
/// distinguish non-exact structural intersection, non-spanning planner input,
/// unsupported/no construct, mixed nested containers, and hidden ownership.
///
/// # Safety
/// `document` must be a valid document pointer.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_segmented_shadow_structural_delete_status_v2(
    document: *const Document,
    caret_offset: isize,
    visual_start: usize,
    visual_end: usize,
) -> i32 {
    if document.is_null() {
        return 0;
    }
    match core_segmented_structural_delete_ranges(
        &*document,
        caret_from_ffi(caret_offset),
        visual_start,
        visual_end,
    ) {
        Ok(records) => records.len() as i32,
        Err(error) => error,
    }
}

/// Detailed additive shadow-only structural deletion writer. Capacity failure
/// returns CORE_SHADOW_ERROR_CAPACITY before writing any output record.
///
/// # Safety
/// `out` must be writable for `capacity` CoreSegmentedRange values when capacity is nonzero.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_segmented_shadow_structural_delete_write_v2(
    document: *const Document,
    caret_offset: isize,
    visual_start: usize,
    visual_end: usize,
    out: *mut CoreSegmentedRange,
    capacity: usize,
) -> i32 {
    if document.is_null() || (out.is_null() && capacity != 0) {
        return 0;
    }
    let records = match core_segmented_structural_delete_ranges(
        &*document,
        caret_from_ffi(caret_offset),
        visual_start,
        visual_end,
    ) {
        Ok(records) => records,
        Err(error) => return error,
    };
    if records.len() > capacity {
        return CORE_SHADOW_ERROR_CAPACITY;
    }
    if !records.is_empty() {
        std::ptr::copy_nonoverlapping(records.as_ptr(), out, records.len());
    }
    records.len() as i32
}

/// Returns explicit-shadow projected visual text for adapter conversion
/// harnesses. Production projected-text APIs remain unchanged.
///
/// # Safety
/// `document` must be valid and `out` must be writable.
#[no_mangle]
pub unsafe extern "C" fn typora_core_document_shadow_projected_text(
    document: *const Document,
    caret_offset: isize,
    out: *mut CoreByteBuffer,
) -> i32 {
    if document.is_null() || out.is_null() {
        return 0;
    }
    let projection = project_document_explicit_shadow(&*document, caret_from_ffi(caret_offset));
    *out = CoreByteBuffer::from_vec(projection.visual_text.into_bytes());
    1
}
