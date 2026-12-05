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
  return { from, to, header, align, rows, columnCount }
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
