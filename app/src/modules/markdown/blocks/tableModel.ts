// Pure GFM table model (ADR 0008 §2.4 phase 1): parses a table's source
// into rows of cells with document positions, and computes minimal edits —
// only the edited cell's source range ever changes; the rest of the table
// stays byte-identical (intentionally no reformatting, unlike Typora).
import type { Text, ChangeSpec } from '@codemirror/state'

export type Align = 'left' | 'center' | 'right' | 'none'

export interface TableCell {
  /** Display text: trimmed, `\|` unescaped to `|`. */
  text: string
  /** Document range of the trimmed cell content. Empty for empty cells. */
  contentFrom: number
  contentTo: number
  /** Document range of the raw (untrimmed) cell segment — used so empty
   * cells can be replaced whole, padding included. */
  rawFrom: number
  rawTo: number
  /** True when the row has fewer cells than the header — nothing in the
   * document backs this cell; editing appends at insertPos. */
  missing: boolean
}

export interface TableRow {
  cells: TableCell[]
  /** Line start/end in the document. */
  lineFrom: number
  lineTo: number
  /** Insertion point for missing cells (end of the line's content). */
  insertPos: number
  /** Whether the row source ends with a pipe. */
  trailingPipe: boolean
}

export interface TableModel {
  from: number
  to: number
  header: TableRow
  /** Delimiter row parsed like a data row — positions enable alignment
   * rewrites. */
  delimiter: TableRow
  align: Align[]
  rows: TableRow[]
  columnCount: number
}

function isEscaped(line: string, idx: number): boolean {
  let backslashes = 0
  for (let i = idx - 1; i >= 0 && line[i] === '\\'; i--) backslashes++
  return backslashes % 2 === 1
}

function unescapePipes(text: string): string {
  return text.replace(/\\\|/g, '|')
}

interface RawCell {
  rawFrom: number
  rawTo: number
}

/** Splits a row line into raw cell segments at unescaped pipes. */
function splitRow(line: string): { segs: RawCell[]; trailingPipe: boolean; leadingPipe: boolean } {
  const boundaries: number[] = [] // pipe indices
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '|' && !isEscaped(line, i)) boundaries.push(i)
  }
  const trimmed = line.trimEnd()
  const leadingPipe = boundaries.length > 0 && line.slice(0, boundaries[0]).trim() === ''
  const trailingPipe =
    boundaries.length > 0 && trimmed.length > 0 && trimmed[trimmed.length - 1] === '|'
  const segs: RawCell[] = []
  const start = leadingPipe ? boundaries[0] + 1 : 0
  const pipes = boundaries.filter((b) => b >= start)
  // Cells sit between consecutive pipes; without a trailing pipe the last
  // cell runs to the line end.
  let segStart = start
  const usablePipes = leadingPipe ? pipes : pipes
  for (const b of usablePipes) {
    if (b >= segStart) {
      segs.push({ rawFrom: segStart, rawTo: b })
      segStart = b + 1
    }
  }
  if (!trailingPipe && segStart <= line.length) {
    // Last cell runs to end of line — only when there is content or no pipes.
    if (segStart < line.length || pipes.length === 0) {
      segs.push({ rawFrom: segStart, rawTo: line.length })
    }
  }
  if (!leadingPipe && pipes.length > 0) {
    // No leading pipe: the first segment starts at 0 — already handled since
    // segStart began at 0.
  }
  return { segs, trailingPipe, leadingPipe }
}

function parseRow(line: string, lineFrom: number, lineTo: number): TableRow {
  const { segs, trailingPipe } = splitRow(line)
  const cells: TableCell[] = segs.map((seg) => {
    const raw = line.slice(seg.rawFrom, seg.rawTo)
    const leadWs = raw.length - raw.trimStart().length
    const trailWs = raw.length - raw.trimEnd().length
    const contentFrom = lineFrom + seg.rawFrom + leadWs
    const contentTo = lineFrom + seg.rawTo - trailWs
    return {
      text: unescapePipes(raw.trim()),
      contentFrom,
      contentTo: Math.max(contentTo, contentFrom),
      rawFrom: lineFrom + seg.rawFrom,
      rawTo: lineFrom + seg.rawTo,
      missing: false,
    }
  })
  return {
    cells,
    lineFrom,
    lineTo,
    insertPos: lineFrom + line.trimEnd().length,
    trailingPipe,
  }
}

function parseAlign(line: string): Align[] {
  const { segs } = splitRow(line)
  return segs.map((seg) => {
    const t = line.slice(seg.rawFrom, seg.rawTo).trim()
    const left = t.startsWith(':')
    const right = t.endsWith(':')
    if (left && right) return 'center'
    if (left) return 'left'
    if (right) return 'right'
    return 'none'
  })
}

/** Parses the table source in `[from, to)` of `doc` into a model. */
export function parseTable(doc: Text, from: number, to: number): TableModel | null {
  const firstLine = doc.lineAt(from)
  const lastLine = doc.lineAt(Math.max(to - 1, from))
  if (lastLine.number - firstLine.number < 1) return null // need header + delimiter
  const lines: { text: string; from: number; to: number }[] = []
  for (let n = firstLine.number; n <= lastLine.number; n++) {
    const l = doc.line(n)
    lines.push({ text: l.text, from: l.from, to: l.to })
  }
  if (lines.length < 2) return null
  const header = parseRow(lines[0].text, lines[0].from, lines[0].to)
  const align = parseAlign(lines[1].text)
  const columnCount = header.cells.length
  const rows: TableRow[] = []
  for (let i = 2; i < lines.length; i++) {
    const row = parseRow(lines[i].text, lines[i].from, lines[i].to)
    if (row.cells.length < columnCount) {
      for (let c = row.cells.length; c < columnCount; c++) {
        row.cells.push({
          text: '',
          contentFrom: row.insertPos,
          contentTo: row.insertPos,
          rawFrom: row.insertPos,
          rawTo: row.insertPos,
          missing: true,
        })
      }
    } else if (row.cells.length > columnCount) {
      row.cells.length = columnCount // extras ignored for display
    }
    rows.push(row)
  }
  return {
    from,
    to,
    header,
    delimiter: parseRow(lines[1].text, lines[1].from, lines[1].to),
    align,
    rows,
    columnCount,
  }
}

function sanitizeCellText(text: string): string {
  return text.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|')
}

/**
 * Minimal document change writing `newText` into cell (row, col). Row 0 is
 * the header; rows 1..n are body rows. Only the cell's own source range is
 * touched — never a reformat of the table.
 */
export function cellEdit(model: TableModel, row: number, col: number, newText: string): ChangeSpec {
  const text = sanitizeCellText(newText)
  const r = row === 0 ? model.header : model.rows[row - 1]
  if (!r || col >= model.columnCount) return []
  const cell = r.cells[col]
  if (!cell) return []
  if (cell.missing) {
    // Append at the row end. A trailing pipe serves as the new cell's
    // opening pipe; otherwise the insertion starts with one.
    let ins = ''
    const existing = r.cells.filter((c) => !c.missing).length
    for (let i = existing; i < col; i++) ins += '|  '
    ins += '| ' + text + ' |'
    if (r.trailingPipe) ins = ins.slice(1)
    return { from: r.insertPos, to: r.insertPos, insert: ins }
  }
  if (cell.contentFrom === cell.contentTo) {
    // Empty cell: replace the whole raw segment so `||`/`| |` become
    // exactly `| text |` — padding included, no stray whitespace.
    return { from: cell.rawFrom, to: cell.rawTo, insert: ` ${text} ` }
  }
  return { from: cell.contentFrom, to: cell.contentTo, insert: text }
}

/** Change inserting a new empty body row after `afterRow` (0 = header). */
export function addRowChange(model: TableModel, afterRow: number): ChangeSpec {
  const r = afterRow === 0 ? model.header : model.rows[afterRow - 1]
  const lineEnd = r ? r.lineTo : model.header.lineTo
  const rowText = '|' + '  |'.repeat(model.columnCount)
  return { from: lineEnd, to: lineEnd, insert: '\n' + rowText }
}

// ---------- phase 2 structural transforms ----------
// All transforms return a ChangeSpec. Except formatTable/insertTable they
// are minimal: untouched cells keep their exact bytes wherever the
// structure allows — insertion points and line boundaries only.

function rowOf(model: TableModel, row: number): TableRow | null {
  return row === 0 ? model.header : (model.rows[row - 1] ?? null)
}

function emptyRowText(cols: number): string {
  return '|' + '  |'.repeat(cols)
}

/** Insert an empty body row above/below `row` (0 = header). Inserting above the
 * GFM header (`row === 0, where === 'above'`) is forbidden and returns `[]`. */
export function insertRowChange(
  model: TableModel,
  row: number,
  where: 'above' | 'below',
): ChangeSpec {
  const r = rowOf(model, row)
  if (!r) return []
  if (where === 'above' && row === 0) return []
  const text = emptyRowText(model.columnCount)
  if (where === 'below') {
    // Below the header means below the delimiter row — the first body
    // row position.
    const anchor = row === 0 ? model.delimiter.lineTo : r.lineTo
    return { from: anchor, to: anchor, insert: '\n' + text }
  }
  return { from: r.lineFrom, to: r.lineFrom, insert: text + '\n' }
}

/** Delete a row (1-based body row or 0 = header — header deletion is a
 * no-op). */
export function deleteRowChange(model: TableModel, row: number): ChangeSpec {
  if (row === 0) return []
  const r = rowOf(model, row)
  if (!r) return []
  // Remove the line plus one newline: prefer the following line break,
  // fall back to the preceding one for the last line of the table.
  if (r.lineTo < model.to) {
    return { from: r.lineFrom, to: Math.min(r.lineTo + 1, model.to) }
  }
  // Last line: take the preceding newline with it.
  const prevEnd = row > 1 ? rowOf(model, row - 1)!.lineTo : model.header.lineTo
  if (prevEnd < r.lineFrom) return { from: prevEnd, to: r.lineTo }
  return { from: r.lineFrom, to: r.lineTo }
}

interface PipeInfo {
  /** Pipe positions in the line (unescaped), ascending. */
  pipes: number[]
  leadingPipe: boolean
  trailingPipe: boolean
}

function pipeInfo(line: string): PipeInfo {
  const pipes: number[] = []
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '|' && !isEscaped(line, i)) pipes.push(i)
  }
  const trimmed = line.trimEnd()
  return {
    pipes,
    leadingPipe: pipes.length > 0 && line.slice(0, pipes[0]).trim() === '',
    trailingPipe: pipes.length > 0 && trimmed.length > 0 && trimmed[trimmed.length - 1] === '|',
  }
}

interface ColEdit {
  /** The raw segment [from, to) within the line for each column index, or
   * null when the row is missing that cell. */
  segs: ({ from: number; to: number } | null)[]
  pipes: number[]
  leadingPipe: boolean
  trailingPipe: boolean
}

/** Per-line column geometry, padded to columnCount with nulls for missing
 * cells. Positions are line-relative. */
function columnGeometry(line: string, columnCount: number): ColEdit {
  const { segs, trailingPipe, leadingPipe } = splitRow(line)
  const info = pipeInfo(line)
  const padded: ({ from: number; to: number } | null)[] = []
  for (let i = 0; i < columnCount; i++) {
    const s = segs[i]
    padded.push(s ? { from: s.rawFrom, to: s.rawTo } : null)
  }
  return { segs: padded, pipes: info.pipes, leadingPipe, trailingPipe }
}

/**
 * Insert a column left/right of `col`. Existing cells are never touched:
 * the new empty cell is inserted at the pipe boundary nearest to where the
 * column starts, appending to rows that are missing it. The delimiter row
 * gains a plain ` --- ` cell.
 */
export function insertColumnChange(
  model: TableModel,
  col: number,
  where: 'left' | 'right',
  doc: Text,
): ChangeSpec {
  const targetCol = where === 'left' ? col : col + 1
  if (targetCol < 0 || targetCol > model.columnCount) return []
  const changes: { from: number; to: number; insert: string }[] = []
  const lineSpecs: {
    line: number
    rowLine: { from: number; to: number; text: string }
    isDelimiter: boolean
  }[] = []
  // Collect every line of the table with its source.
  let lineNum = doc.lineAt(model.from).number
  const endLine = doc.lineAt(Math.max(model.to - 1, model.from)).number
  for (let n = lineNum; n <= endLine; n++) {
    const l = doc.line(n)
    lineSpecs.push({
      line: n,
      rowLine: { from: l.from, to: l.to, text: l.text },
      isDelimiter: n === lineNum + 1,
    })
  }
  void lineNum
  for (const spec of lineSpecs) {
    const line = spec.rowLine.text
    const geo = columnGeometry(line, model.columnCount)
    const cellText = spec.isDelimiter ? ' --- ' : '  '
    // Determine insertion point inside the line.
    if (targetCol >= model.columnCount || geo.segs[model.columnCount - 1] === null) {
      // New last column, or this row is missing cells — append at the row end.
      const insertPos = spec.rowLine.from + line.trimEnd().length
      if (geo.trailingPipe) {
        changes.push({ from: insertPos, to: insertPos, insert: cellText.trimEnd() + ' |' })
      } else {
        changes.push({
          from: insertPos,
          to: insertPos,
          insert: ' |' + cellText.trimEnd() + ' |'.replace(/^./, ''),
        })
      }
      continue
    }
    // Insertion before cell targetCol: at the pipe that opens it.
    const seg = geo.segs[targetCol]
    if (!seg) {
      const insertPos = spec.rowLine.from + line.trimEnd().length
      changes.push({ from: insertPos, to: insertPos, insert: '| ' + ' ' + '|' })
      continue
    }
    // Insert right after the pipe that opens the cell: the insertion is
    // the new cell's padding plus its closing pipe, and the existing
    // cell keeps every byte it had.
    const pipeBefore = geo.pipes.filter((p) => p < seg.from).pop()
    const at = spec.rowLine.from + (pipeBefore !== undefined ? pipeBefore + 1 : seg.from)
    const pad = spec.isDelimiter ? ' --- |' : '  |'
    changes.push({ from: at, to: at, insert: pad })
  }
  return changes
}

/** Delete column `col`; no-op when it is the last remaining column. */
export function deleteColumnChange(model: TableModel, col: number, doc: Text): ChangeSpec {
  if (model.columnCount <= 1) return []
  if (col < 0 || col >= model.columnCount) return []
  const changes: { from: number; to: number }[] = []
  const startLine = doc.lineAt(model.from).number
  const endLine = doc.lineAt(Math.max(model.to - 1, model.from)).number
  for (let n = startLine; n <= endLine; n++) {
    const l = doc.line(n)
    const line = l.text
    const geo = columnGeometry(line, model.columnCount)
    const seg = geo.segs[col]
    if (!seg) continue // row already lacks this cell
    // Delete the segment plus one adjacent pipe: prefer the pipe before it
    // when the cell is not the first; otherwise the pipe after.
    const beforePipes = geo.pipes.filter((p) => p < seg.from)
    const afterPipes = geo.pipes.filter((p) => p >= seg.to)
    if (beforePipes.length > 0 && (col > 0 || !geo.leadingPipe || afterPipes.length === 0)) {
      const pipe = beforePipes[beforePipes.length - 1]
      changes.push({ from: l.from + pipe, to: l.from + seg.to })
    } else if (afterPipes.length > 0) {
      const pipe = afterPipes[0]
      changes.push({ from: l.from + seg.from, to: l.from + pipe + 1 })
    } else {
      changes.push({ from: l.from + seg.from, to: l.from + seg.to })
    }
  }
  return changes
}

/** Move a body row up/down one position. Row indices: 0 = header (cannot
 * move), body rows are 1..n. */
export function moveRowChange(
  model: TableModel,
  row: number,
  dir: 'up' | 'down',
  doc: Text,
): ChangeSpec {
  if (row < 1) return []
  const a = rowOf(model, row)
  if (!a) return []
  const swapIdx = dir === 'up' ? row - 1 : row + 1
  if (swapIdx < 1 || swapIdx > model.rows.length) return []
  const b = rowOf(model, swapIdx)
  if (!b) return []
  const lineA = doc.sliceString(a.lineFrom, a.lineTo)
  const lineB = doc.sliceString(b.lineFrom, b.lineTo)
  if (dir === 'up') {
    // b is above a: rewrite [b.lineFrom, a.lineTo] as a-line + \n + b-line.
    return { from: b.lineFrom, to: a.lineTo, insert: lineA + '\n' + lineB }
  }
  return { from: a.lineFrom, to: b.lineTo, insert: lineB + '\n' + lineA }
}

/** Move a column left/right. Pipe positions stay untouched — only the raw
 * cell segment contents permute, so structural bytes are preserved exactly. */
export function moveColumnChange(
  model: TableModel,
  col: number,
  dir: 'left' | 'right',
  doc: Text,
): ChangeSpec {
  const other = dir === 'left' ? col - 1 : col + 1
  if (col < 0 || col >= model.columnCount || other < 0 || other >= model.columnCount) return []
  const changes: { from: number; to: number; insert: string }[] = []
  const startLine = doc.lineAt(model.from).number
  const endLine = doc.lineAt(Math.max(model.to - 1, model.from)).number
  for (let n = startLine; n <= endLine; n++) {
    const l = doc.line(n)
    const geo = columnGeometry(l.text, model.columnCount)
    const segA = geo.segs[col]
    const segB = geo.segs[other]
    if (!segA || !segB) continue // irregular row: leave untouched
    const textA = l.text.slice(segA.from, segA.to)
    const textB = l.text.slice(segB.from, segB.to)
    // Two replaces per line (applied back-to-front by CM).
    changes.push({ from: l.from + segA.from, to: l.from + segA.to, insert: textB })
    changes.push({ from: l.from + segB.from, to: l.from + segB.to, insert: textA })
  }
  return changes
}

const ALIGN_MARK: Record<Align, string> = {
  left: ':--',
  center: ':-:',
  right: '--:',
  none: '---',
}

/** Set the alignment of column `col` — rewrites only that delimiter-row
 * cell's trimmed content. */
export function setAlignChange(model: TableModel, col: number, align: Align): ChangeSpec {
  if (col < 0 || col >= model.columnCount) return []
  const cell = model.delimiter.cells[col]
  if (!cell) return []
  const mark = ALIGN_MARK[align]
  if (cell.contentFrom === cell.contentTo) {
    return { from: cell.rawFrom, to: cell.rawTo, insert: ` ${mark} ` }
  }
  return { from: cell.contentFrom, to: cell.contentTo, insert: mark }
}

// ---------- format table ----------

function charDisplayWidth(cp: number): number {
  if (cp === 0xfe0f) return 0 // variation selector
  if (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe20 && cp <= 0xfe2f)
  ) {
    return 0
  }
  if (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  ) {
    return 2
  }
  return 1
}

/** Display width: CJK/fullwidth count 2, combining marks 0. */
export function displayWidth(s: string): number {
  let w = 0
  for (const ch of s) w += charDisplayWidth(ch.codePointAt(0)!)
  return w
}

/** Display width capped at `limit` half-width units — O(limit) on huge cells. */
export function boundedDisplayWidth(s: string, limit: number): number {
  if (limit <= 0) return 0
  let w = 0
  for (const ch of s) {
    w += charDisplayWidth(ch.codePointAt(0)!)
    if (w >= limit) return limit
  }
  return w
}

function padDisplay(s: string, width: number): string {
  const pad = width - displayWidth(s)
  return pad > 0 ? s + ' '.repeat(pad) : s
}

/**
 * Re-pad the whole table so pipes line up. Explicit user action — a full
 * rewrite of the table range is fine. Escaped pipes in cell text are
 * preserved: the display text of each cell is re-escaped on write.
 */
export function formatTableChange(model: TableModel, doc: Text): ChangeSpec {
  const cols = model.columnCount
  // Gather trimmed raw text per cell (missing cells count as empty).
  const cellText = (row: TableRow, c: number): string => {
    const cell = row.cells[c]
    if (!cell || cell.missing) return ''
    return doc.sliceString(cell.contentFrom, cell.contentTo)
  }
  const widths: number[] = []
  for (let c = 0; c < cols; c++) {
    let w = 3 // minimum: delimiter needs 3 dashes
    w = Math.max(w, displayWidth(cellText(model.header, c)))
    for (const row of model.rows) w = Math.max(w, displayWidth(cellText(row, c)))
    widths.push(w)
  }
  const fmtRow = (row: TableRow): string => {
    const cells: string[] = []
    for (let c = 0; c < cols; c++) {
      cells.push(' ' + padDisplay(cellText(row, c), widths[c]) + ' ')
    }
    return '|' + cells.join('|') + '|'
  }
  const fmtDelim = (): string => {
    const cells: string[] = []
    for (let c = 0; c < cols; c++) {
      const w = widths[c]
      const a = model.align[c] ?? 'none'
      let inner: string
      if (a === 'center') inner = ':' + '-'.repeat(Math.max(w - 2, 1)) + ':'
      else if (a === 'left') inner = ':' + '-'.repeat(Math.max(w - 1, 2))
      else if (a === 'right') inner = '-'.repeat(Math.max(w - 1, 2)) + ':'
      else inner = '-'.repeat(w)
      cells.push(' ' + padDisplay(inner, w) + ' ')
    }
    return '|' + cells.join('|') + '|'
  }
  const lines: string[] = [fmtRow(model.header), fmtDelim()]
  for (const row of model.rows) lines.push(fmtRow(row))
  return { from: model.from, to: model.to, insert: lines.join('\n') }
}

/** A fresh 3-column table (header + 2 body rows) inserted at `pos`,
 * surrounded by blank lines as needed. Pure string computation — the
 * caller supplies surrounding context. */
export function insertTableText(): string {
  return '|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |'
}

export interface DeleteTablePlan {
  changes: ChangeSpec
  anchor: number
}

/**
 * Deletes the whole table range `[model.from, model.to]` and converges extra
 * adjacent blank lines so surrounding paragraphs stay cleanly separated.
 * Returns the single atomic `ChangeSpec` (single-step undo restores byte-for-byte)
 * and the target caret `anchor` in the post-edit document.
 */
export function deleteTableChange(model: TableModel, doc: Text): DeleteTablePlan {
  const startLine = doc.lineAt(Math.min(Math.max(model.from, 0), doc.length)).number
  const endLine = doc.lineAt(Math.min(Math.max(model.to - 1, model.from), doc.length)).number
  const first = doc.line(startLine)
  const last = doc.line(endLine)

  const hasPrev = startLine > 1
  const hasNext = endLine < doc.lines
  const prevLine = hasPrev ? doc.line(startLine - 1) : null
  const nextLine = hasNext ? doc.line(endLine + 1) : null
  const prevBlank = prevLine !== null && prevLine.text.trim() === ''
  const nextBlank = nextLine !== null && nextLine.text.trim() === ''

  // Entire document is this table (plus optional single trailing newline).
  if (!hasPrev && (!hasNext || (endLine + 1 === doc.lines && nextBlank))) {
    return { changes: { from: 0, to: doc.length }, anchor: 0 }
  }

  // Table starts at line 1 and content follows.
  if (!hasPrev) {
    if (nextBlank && endLine + 1 < doc.lines) {
      // Remove table + its newline + one separating blank line.
      return { changes: { from: 0, to: doc.line(endLine + 1).to + 1 }, anchor: 0 }
    }
    return { changes: { from: 0, to: Math.min(last.to + 1, doc.length) }, anchor: 0 }
  }

  // Table is at the end of the document (no trailing line after endLine).
  if (!hasNext) {
    if (prevBlank && startLine - 1 === 1) {
      return { changes: { from: 0, to: doc.length }, anchor: 0 }
    }
    if (prevBlank && startLine > 2) {
      const beforeBlank = doc.line(startLine - 2)
      return {
        changes: { from: beforeBlank.to, to: doc.length },
        anchor: beforeBlank.to,
      }
    }
    return {
      changes: { from: prevLine!.to, to: doc.length },
      anchor: prevLine!.to,
    }
  }

  // Table followed only by a trailing empty line at EOF (`...\n| table |\n`).
  if (endLine + 1 === doc.lines && nextBlank) {
    if (prevBlank && startLine - 1 === 1) {
      return { changes: { from: 0, to: doc.length }, anchor: 0 }
    }
    if (prevBlank) {
      // Remove the blank line above + table + table's newline, leaving the
      // preceding paragraph with its single trailing newline.
      return {
        changes: { from: prevLine!.from, to: last.to + 1 },
        anchor: prevLine!.from,
      }
    }
    return {
      changes: { from: first.from, to: last.to + 1 },
      anchor: first.from,
    }
  }

  // Table in the middle of the document with content both above and below.
  if (prevBlank && nextBlank) {
    // Collapse the two surrounding blank lines into a single blank separator,
    // landing the caret on that blank line.
    return {
      changes: { from: prevLine!.from, to: last.to + 1 },
      anchor: prevLine!.from,
    }
  }

  return {
    changes: { from: first.from, to: last.to + 1 },
    anchor: first.from,
  }
}
