// Hybrid-mode single paragraph-gap classification, Typora-aligned arrow
// skipping, and single-Backspace/Delete paragraph merge (Issue #190, Option B).
//
// Design invariants:
// - Single CM6 text model (ADR 0001 §4): underlying Markdown source keeps
//   standard `\n\n` paragraph breaks untouched; source mode and export are
//   unaffected.
// - O(visible lines) / O(log N) per keystroke: never walks the whole document,
//   never calls `doc.toString()`, and uses `syntaxTree(state).resolveInner`.
// - Box-internal visual spacing only (`.wb-para-gap` in styles.css): ZERO
//   vertical margin on `.cm-line` so CM6 HeightMap & split scrollSync stay exact.
// - IME-safe (`view.composing`), read-only safe, and single-empty-caret scoped
//   so Shift+Arrow selection extension and multi-cursor keep standard behavior.
import {
  EditorSelection,
  Prec,
  type EditorState,
  type Extension,
  type Line,
} from '@codemirror/state'
import { keymap, type EditorView } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { completionStatus } from '@codemirror/autocomplete'
import type { SyntaxNode } from '@lezer/common'
import type { SelRange } from './eligibility'
import { blockReplacedRanges, replacedBlockList } from './blocks/field'
import { enterReplacedBlock } from './blocks/arrowKeys'

/** Syntax containers whose internal blank lines are part of block content and
 * must NEVER be compressed or skipped as paragraph gaps. */
const EXCLUDED_GAP_ANCESTORS = new Set([
  'FencedCode',
  'CodeBlock',
  'IndentedCode',
  'BlockMath',
  'FrontMatter',
  'HTMLBlock',
  'CommentBlock',
  'Table',
  'ProcessingInstructionBlock',
])

/** Structural blocks whose lines must NOT have adjacent non-empty paragraph
 * text merged onto them via single-Backspace/Delete (would break closing
 * fences, `$$`, `---`, tables, etc.). */
const NON_MERGEABLE_BLOCKS = new Set([
  'FencedCode',
  'CodeBlock',
  'IndentedCode',
  'BlockMath',
  'FrontMatter',
  'HTMLBlock',
  'CommentBlock',
  'Table',
  'HorizontalRule',
  'SetextHeading1',
  'SetextHeading2',
  'ProcessingInstructionBlock',
])

export interface ParagraphGapLine {
  from: number
  class: 'wb-para-gap'
}

function isInsideExcludedContainer(state: EditorState, pos: number): boolean {
  const tree = syntaxTree(state)
  for (const side of [1, -1] as const) {
    let cur: SyntaxNode | null = tree.resolveInner(pos, side)
    // Walk all the way to null: nested parsers (e.g. HTML inside HTMLBlock)
    // mount their own inner `Document` node beneath the outer block node.
    while (cur) {
      if (EXCLUDED_GAP_ANCESTORS.has(cur.name) && cur.from < pos && pos < cur.to) {
        return true
      }
      cur = cur.parent
    }
  }
  return false
}

function isPosInSkipRanges(pos: number, skipRanges?: readonly SelRange[]): boolean {
  if (!skipRanges || skipRanges.length === 0) return false
  return skipRanges.some((s) => s.from <= pos && pos <= s.to)
}

function isNonMergeableLine(state: EditorState, line: Line): boolean {
  const tree = syntaxTree(state)
  const probes = line.from < line.to ? [line.from, line.to - 1] : [line.from]
  for (const pos of probes) {
    for (const side of [1, -1] as const) {
      let cur: SyntaxNode | null = tree.resolveInner(pos, side)
      while (cur) {
        if (NON_MERGEABLE_BLOCKS.has(cur.name) && cur.from <= line.to && cur.to >= line.from) {
          // Ensure the node actually overlaps this line (not merely touching
          // at a trailing-newline boundary).
          if (cur.from < line.to && cur.to > line.from) return true
          if (line.from === line.to && cur.from <= line.from && cur.to >= line.to) return true
        }
        cur = cur.parent
      }
    }
  }
  return false
}

function isLineInReplacedBlock(state: EditorState, line: Line): boolean {
  const replaced = replacedBlockList(state, { from: line.from, to: line.to })
  return replaced.some((b) => b.lineFrom <= line.from && line.to <= b.lineTo)
}

/**
 * Returns true iff 1-based `lineNumber` is a single paragraph/block-separator
 * blank line in `state`:
 * - Strictly empty (`line.length === 0`), never the first or last line;
 * - Preceded by a non-blank line (excluding 2+ consecutive blank lines);
 * - Followed by a non-blank line, OR followed by the single empty EOF
 *   new-paragraph line (e.g. right after pressing Enter at document end);
 * - Not inside a code block, math block, front matter, HTML block, comment
 *   block, table, or block-replaced range.
 */
export function isSingleParagraphGapLine(
  state: EditorState,
  lineNumber: number,
  skipRanges?: readonly SelRange[],
): boolean {
  const doc = state.doc
  if (lineNumber <= 1 || lineNumber >= doc.lines) return false
  const line = doc.line(lineNumber)
  if (line.length !== 0) return false
  const prev = doc.line(lineNumber - 1)
  if (prev.text.trim() === '') return false
  const next = doc.line(lineNumber + 1)
  const followedByContent = next.text.trim() !== ''
  const followedByEmptyEofParagraph =
    lineNumber + 1 === doc.lines && (next.length === 0 || /^\t+$/.test(next.text))
  if (!followedByContent && !followedByEmptyEofParagraph) return false
  if (isPosInSkipRanges(line.from, skipRanges)) return false
  if (isInsideExcludedContainer(state, line.from)) return false
  return true
}

/**
 * Collects `.wb-para-gap` line decorations strictly within `ranges` (typically
 * `view.visibleRanges`) in O(visible lines). Deduplicates overlapping ranges.
 */
export function collectParagraphGapLines(
  state: EditorState,
  ranges: readonly SelRange[],
  skipRanges?: readonly SelRange[],
): ParagraphGapLine[] {
  const doc = state.doc
  const out: ParagraphGapLine[] = []
  let lastLineNo = 0
  for (const r of ranges) {
    const from = Math.max(0, Math.min(r.from, doc.length))
    const to = Math.max(from, Math.min(r.to, doc.length))
    const startNo = Math.max(doc.lineAt(from).number, lastLineNo + 1)
    const endNo = doc.lineAt(to).number
    for (let n = startNo; n <= endNo; n++) {
      lastLineNo = n
      if (isSingleParagraphGapLine(state, n, skipRanges)) {
        out.push({ from: doc.line(n).from, class: 'wb-para-gap' })
      }
    }
  }
  return out
}

function singleEmptyCaret(view: EditorView): number | null {
  if (view.composing) return null
  const sel = view.state.selection
  if (sel.ranges.length !== 1 || !sel.main.empty) return null
  return sel.main.head
}

function localSkipRanges(state: EditorState, pos: number): readonly SelRange[] {
  return blockReplacedRanges(state, {
    from: Math.max(0, pos - 2),
    to: Math.min(state.doc.length, pos + 2),
  })
}

function tryEnterReplacedBlockOnLine(
  view: EditorView,
  line: Line,
  direction: 'down' | 'up' | 'left' | 'right',
): boolean {
  const replaced = replacedBlockList(view.state, { from: line.from, to: line.to })
  for (const b of replaced) {
    const hit =
      direction === 'down' || direction === 'right'
        ? b.lineFrom <= line.from && line.from <= b.lineTo
        : b.lineFrom <= line.to && line.to <= b.lineTo
    if (hit) {
      return enterReplacedBlock(view, b, direction)
    }
  }
  return false
}

export function moveVerticallyAcrossGap(view: EditorView, forward: boolean): boolean {
  if (completionStatus(view.state) === 'active') return false
  const pos = singleEmptyCaret(view)
  if (pos === null) return false

  const state = view.state
  const doc = state.doc
  const curLine = doc.lineAt(pos)
  const first = view.moveVertically(state.selection.main, forward)
  if (first.head === pos) return false

  const firstLine = doc.lineAt(first.head)
  // Still moving within wrapped visual lines of the same document line.
  if (firstLine.number === curLine.number) return false

  const skip = localSkipRanges(state, firstLine.from)
  if (!isSingleParagraphGapLine(state, firstLine.number, skip)) return false

  const targetLineNo = forward ? firstLine.number + 1 : firstLine.number - 1
  if (targetLineNo < 1 || targetLineNo > doc.lines) return false
  const targetLine = doc.line(targetLineNo)

  if (tryEnterReplacedBlockOnLine(view, targetLine, forward ? 'down' : 'up')) {
    return true
  }

  // Advance one more visual line from the gap line while preserving goalColumn.
  const second = view.moveVertically(first, forward)
  const nextRange =
    second.head !== first.head && doc.lineAt(second.head).number !== firstLine.number
      ? second
      : EditorSelection.cursor(forward ? targetLine.from : targetLine.to)
  view.dispatch({
    selection: EditorSelection.create([nextRange]),
    scrollIntoView: true,
    userEvent: 'select',
  })
  return true
}

export function moveHorizontallyAcrossGap(view: EditorView, forward: boolean): boolean {
  const pos = singleEmptyCaret(view)
  if (pos === null) return false

  const state = view.state
  const doc = state.doc
  const curLine = doc.lineAt(pos)

  if (forward) {
    if (pos !== curLine.to || curLine.number + 2 > doc.lines) return false
    const gapLineNo = curLine.number + 1
    const gapLine = doc.line(gapLineNo)
    if (!isSingleParagraphGapLine(state, gapLineNo, localSkipRanges(state, gapLine.from))) {
      return false
    }
    const targetLine = doc.line(gapLineNo + 1)
    if (tryEnterReplacedBlockOnLine(view, targetLine, 'right')) return true
    view.dispatch({
      selection: EditorSelection.cursor(targetLine.from),
      scrollIntoView: true,
      userEvent: 'select',
    })
    return true
  }

  if (pos !== curLine.from || curLine.number - 2 < 1) return false
  const gapLineNo = curLine.number - 1
  const gapLine = doc.line(gapLineNo)
  if (!isSingleParagraphGapLine(state, gapLineNo, localSkipRanges(state, gapLine.from))) {
    return false
  }
  const targetLine = doc.line(gapLineNo - 1)
  if (tryEnterReplacedBlockOnLine(view, targetLine, 'left')) return true
  view.dispatch({
    selection: EditorSelection.cursor(targetLine.to),
    scrollIntoView: true,
    userEvent: 'select',
  })
  return true
}

export function deleteAcrossGap(view: EditorView, forward: boolean): boolean {
  if (view.state.readOnly) return false
  const pos = singleEmptyCaret(view)
  if (pos === null) return false

  const state = view.state
  const doc = state.doc
  const curLine = doc.lineAt(pos)

  if (!forward) {
    // Backspace at column 0 of the line immediately after a single paragraph gap.
    if (pos !== curLine.from || curLine.number - 2 < 1) return false
    const gapLineNo = curLine.number - 1
    const gapLine = doc.line(gapLineNo)
    if (!isSingleParagraphGapLine(state, gapLineNo, localSkipRanges(state, gapLine.from))) {
      return false
    }
    const prevLine = doc.line(gapLineNo - 1)
    if (
      curLine.length > 0 &&
      (isNonMergeableLine(state, prevLine) ||
        isNonMergeableLine(state, curLine) ||
        isLineInReplacedBlock(state, prevLine) ||
        isLineInReplacedBlock(state, curLine))
    ) {
      return false
    }
    view.dispatch({
      changes: { from: prevLine.to, to: curLine.from, insert: '' },
      selection: EditorSelection.cursor(prevLine.to),
      scrollIntoView: true,
      userEvent: 'delete.backward',
    })
    return true
  }

  // Forward Delete at the end of the line immediately before a single paragraph gap.
  if (pos !== curLine.to || curLine.number + 2 > doc.lines) return false
  const gapLineNo = curLine.number + 1
  const gapLine = doc.line(gapLineNo)
  if (!isSingleParagraphGapLine(state, gapLineNo, localSkipRanges(state, gapLine.from))) {
    return false
  }
  const nextLine = doc.line(gapLineNo + 1)
  if (
    nextLine.length > 0 &&
    (isNonMergeableLine(state, curLine) ||
      isNonMergeableLine(state, nextLine) ||
      isLineInReplacedBlock(state, curLine) ||
      isLineInReplacedBlock(state, nextLine))
  ) {
    return false
  }
  view.dispatch({
    changes: { from: curLine.to, to: nextLine.from, insert: '' },
    selection: EditorSelection.cursor(curLine.to),
    scrollIntoView: true,
    userEvent: 'delete.forward',
  })
  return true
}

/**
 * Hybrid-mode base editing keymap for skipping single paragraph gaps with
 * arrow keys and merging paragraphs with a single Backspace/Delete (ADR 0002
 * §2.6 fixed base editing layer, same category as `hybridEnter` and
 * `blockArrowKeys`).
 */
export function paragraphGapKeymapExtension(): Extension {
  return Prec.high(
    keymap.of([
      { key: 'ArrowDown', run: (v) => moveVerticallyAcrossGap(v, true) },
      { key: 'ArrowUp', run: (v) => moveVerticallyAcrossGap(v, false) },
      { key: 'ArrowRight', run: (v) => moveHorizontallyAcrossGap(v, true) },
      { key: 'ArrowLeft', run: (v) => moveHorizontallyAcrossGap(v, false) },
      { key: 'Backspace', run: (v) => deleteAcrossGap(v, false) },
      { key: 'Delete', run: (v) => deleteAcrossGap(v, true) },
    ]),
  )
}
