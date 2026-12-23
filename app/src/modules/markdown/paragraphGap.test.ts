// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { markdown } from '@codemirror/lang-markdown'
import { history, undo } from '@codemirror/commands'
import { sharedMarkdownExtensions } from './parserConfig'
import { computeHybridDecorations } from './hybrid'
import {
  collectParagraphGapLines,
  deleteAcrossGap,
  isSingleParagraphGapLine,
  moveHorizontallyAcrossGap,
  moveVerticallyAcrossGap,
  paragraphGapKeymapExtension,
} from './paragraphGap'
import { blockLayerExtension } from './blocks'
import { createMarkdownEditor, createSplitHybridEditor, setEditorViewMode } from './editor'
import type { BindingTable } from '../../commands/keymap'

beforeAll(() => {
  if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => ({ length: 0, item: () => null }) as never
    Range.prototype.getBoundingClientRect = () => new DOMRect()
  }
})

const viewsToDestroy: EditorView[] = []
afterEach(() => {
  while (viewsToDestroy.length > 0) {
    viewsToDestroy.pop()?.destroy()
  }
  document.body.innerHTML = ''
})

function mkState(doc: string, anchor = 0): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(anchor),
    extensions: [markdown({ extensions: sharedMarkdownExtensions })],
  })
}

function stubVerticalMove(view: EditorView): void {
  // jsdom has no layout engine (DOMRect is 0x0), so simulate CM6's
  // line-by-line vertical step while preserving goalColumn semantics.
  view.moveVertically = (start, forward) => {
    const doc = view.state.doc
    const cur = doc.lineAt(start.head)
    const nextNo = forward ? cur.number + 1 : cur.number - 1
    if (nextNo < 1 || nextNo > doc.lines) return start
    const nextLine = doc.line(nextNo)
    const col = start.goalColumn ?? start.head - cur.from
    const targetPos = Math.min(nextLine.from + col, nextLine.to)
    return EditorSelection.cursor(targetPos, undefined, undefined, col)
  }
}

function mkHybridView(doc: string, anchor = 0, readOnly = false): EditorView {
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(anchor),
      extensions: [
        history(),
        markdown({ extensions: sharedMarkdownExtensions }),
        blockLayerExtension(),
        paragraphGapKeymapExtension(),
        ...(readOnly ? [EditorState.readOnly.of(true)] : []),
      ],
    }),
  })
  stubVerticalMove(view)
  viewsToDestroy.push(view)
  return view
}

function gapLineNumbers(doc: string): number[] {
  const state = mkState(doc)
  const out: number[] = []
  for (let n = 1; n <= state.doc.lines; n++) {
    if (isSingleParagraphGapLine(state, n)) out.push(n)
  }
  return out
}

describe('isSingleParagraphGapLine & hybrid decoration classification (Issue #190)', () => {
  it('classifies single blank separator lines between paragraphs and blocks', () => {
    expect(gapLineNumbers('第一段\n\n第二段')).toEqual([2])
    expect(gapLineNumbers('# 标题\n\n正文段落\n\n- 列表项\n\n> 引用')).toEqual([2, 4, 6])
    expect(gapLineNumbers('```js\nconst a = 1\n```\n\n后续段落')).toEqual([4])
    expect(gapLineNumbers('---\n\n分隔线后段落')).toEqual([2])
  })

  it('classifies the separator line right after pressing Enter at document end', () => {
    // hybridEnter at end of "第一段" produces "第一段\n\n" (3 lines: text, gap, empty caret line).
    expect(gapLineNumbers('第一段\n\n')).toEqual([2])
    // Last line itself is never compressed.
    const state = mkState('第一段\n\n')
    expect(isSingleParagraphGapLine(state, 3)).toBe(false)
  })

  it('excludes consecutive blank lines (2+ blank lines)', () => {
    expect(gapLineNumbers('第一段\n\n\n第二段')).toEqual([])
    expect(gapLineNumbers('第一段\n\n\n\n第二段')).toEqual([])
    expect(gapLineNumbers('第一段\n\n\n')).toEqual([])
    expect(gapLineNumbers('\n\n')).toEqual([])
  })

  it('excludes leading blank lines, single trailing EOF newline, and whitespace-only lines', () => {
    expect(gapLineNumbers('\n第一段')).toEqual([])
    expect(gapLineNumbers('\n\n第一段')).toEqual([])
    expect(gapLineNumbers('第一段\n')).toEqual([])
    expect(gapLineNumbers('第一段\n   \n第二段')).toEqual([])
    expect(gapLineNumbers('')).toEqual([])
  })

  it('excludes blank lines inside fenced code, indented code, block math, front matter, HTML & comments', () => {
    expect(gapLineNumbers('```js\nline1\n\nline2\n```')).toEqual([])
    expect(gapLineNumbers('~~~\nline1\n\nline2\n~~~')).toEqual([])
    expect(gapLineNumbers('```js\nline1\n\n')).toEqual([])
    expect(gapLineNumbers('    code1\n\n    code2')).toEqual([])
    expect(gapLineNumbers('$$\nx = 1\n\ny = 2\n$$')).toEqual([])
    expect(gapLineNumbers('---\ntitle: demo\n\nauthor: pica\n---\n\n正文')).toEqual([6])
    expect(gapLineNumbers('<pre>\na\n\nb\n</pre>\n\n正文')).toEqual([6])
    expect(gapLineNumbers('<!--\na\n\nb\n-->\n\n正文')).toEqual([6])
  })

  it('respects skipRanges and deduplicates overlapping visible ranges', () => {
    const doc = 'p1\n\np2\n\np3'
    const state = mkState(doc)
    const l2 = state.doc.line(2)
    const l4 = state.doc.line(4)

    // Overlapping ranges only emit each gap line once.
    const gaps = collectParagraphGapLines(state, [
      { from: 0, to: l4.from },
      { from: l2.from, to: doc.length },
    ])
    expect(gaps).toEqual([
      { from: l2.from, class: 'wb-para-gap' },
      { from: l4.from, class: 'wb-para-gap' },
    ])

    // Only inspects requested visible range.
    const partial = collectParagraphGapLines(state, [{ from: 0, to: l2.to }])
    expect(partial).toEqual([{ from: l2.from, class: 'wb-para-gap' }])

    // Skips lines covered by skipRanges.
    const skipped = collectParagraphGapLines(
      state,
      [{ from: 0, to: doc.length }],
      [{ from: 0, to: l2.to + 1 }],
    )
    expect(skipped).toEqual([{ from: l4.from, class: 'wb-para-gap' }])
  })

  it('emits wb-para-gap line decorations from computeHybridDecorations', () => {
    const doc = '第一段\n\n第二段\n\n\n第三段'
    const state = mkState(doc)
    const deco = computeHybridDecorations(state, [{ from: 0, to: doc.length }])
    const gapLines = deco.lines.filter((l) => l.class === 'wb-para-gap')
    expect(gapLines).toEqual([{ from: state.doc.line(2).from, class: 'wb-para-gap' }])
  })
})

describe('Typora-aligned arrow skipping & single-Backspace/Delete merge (Issue #190)', () => {
  it('ArrowDown and ArrowUp skip a single paragraph gap line and preserve column', () => {
    const doc = '第一段文字\n\n第二段文字'
    const view = mkHybridView(doc, 3)
    expect(moveVerticallyAcrossGap(view, true)).toBe(true)
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(3)
    expect(view.state.selection.main.head).toBe(view.state.doc.line(3).from + 3)

    expect(moveVerticallyAcrossGap(view, false)).toBe(true)
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(1)
    expect(view.state.selection.main.head).toBe(3)
  })

  it('ArrowRight and ArrowLeft skip a single paragraph gap line at line boundaries', () => {
    const doc = '第一段\n\n第二段'
    const view = mkHybridView(doc, 3) // end of line 1
    expect(moveHorizontallyAcrossGap(view, true)).toBe(true)
    expect(view.state.selection.main.head).toBe(5) // start of line 3

    expect(moveHorizontallyAcrossGap(view, false)).toBe(true)
    expect(view.state.selection.main.head).toBe(3) // end of line 1
  })

  it('does not skip consecutive blank lines or blank lines inside fenced code', () => {
    const multi = mkHybridView('a\n\n\nb', 1)
    expect(moveHorizontallyAcrossGap(multi, true)).toBe(false)
    expect(moveVerticallyAcrossGap(multi, true)).toBe(false)

    const code = mkHybridView('```js\na\n\nb\n```', 7) // end of `a`
    expect(moveHorizontallyAcrossGap(code, true)).toBe(false)
    expect(moveVerticallyAcrossGap(code, true)).toBe(false)
  })

  it('enters/reveals an adjacent replaced block when skipping a single gap line', () => {
    const doc = '第一段\n\n$$\nx = 1\n$$'
    const view = mkHybridView(doc, 3) // end of 第一段
    const mathStart = view.state.doc.line(3).from
    expect(moveHorizontallyAcrossGap(view, true)).toBe(true)
    expect(view.state.selection.main.head).toBe(mathStart)

    const view2 = mkHybridView(doc, 0)
    expect(moveVerticallyAcrossGap(view2, true)).toBe(true)
    expect(view2.state.selection.main.head).toBe(mathStart)
  })

  it('Backspace at paragraph start merges \\n\\n in one step and Cmd+Z restores it in one step', () => {
    const doc = '第一段\n\n第二段'
    const view = mkHybridView(doc, 5) // col 0 of 第二段
    expect(deleteAcrossGap(view, false)).toBe(true)
    expect(view.state.doc.toString()).toBe('第一段第二段')
    expect(view.state.selection.main.head).toBe(3)

    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe('第一段\n\n第二段')
    expect(view.state.selection.main.head).toBe(5)
  })

  it('Backspace on the empty EOF paragraph right after Enter deletes \\n\\n in one step', () => {
    const view = mkHybridView('第一段\n\n', 5) // col 0 of empty line 3
    expect(deleteAcrossGap(view, false)).toBe(true)
    expect(view.state.doc.toString()).toBe('第一段')
    expect(view.state.selection.main.head).toBe(3)

    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe('第一段\n\n')
  })

  it('Delete at paragraph end merges \\n\\n in one step and Cmd+Z restores it in one step', () => {
    const doc = '第一段\n\n第二段'
    const view = mkHybridView(doc, 3) // end of 第一段
    expect(deleteAcrossGap(view, true)).toBe(true)
    expect(view.state.doc.toString()).toBe('第一段第二段')
    expect(view.state.selection.main.head).toBe(3)

    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe('第一段\n\n第二段')
  })

  it('does not corrupt structural blocks (code fence, HR, table, math) when merging non-empty text', () => {
    const afterCode = '```js\nx\n```\n\n第二段'
    const vCode = mkHybridView(afterCode, afterCode.indexOf('第二段'))
    expect(deleteAcrossGap(vCode, false)).toBe(false)
    expect(vCode.state.doc.toString()).toBe(afterCode)

    const afterHr = '---\n\n第二段'
    const vHr = mkHybridView(afterHr, afterHr.indexOf('第二段'))
    expect(deleteAcrossGap(vHr, false)).toBe(false)

    const beforeCode = '第一段\n\n```js\nx\n```'
    const vBeforeCode = mkHybridView(beforeCode, 3)
    expect(deleteAcrossGap(vBeforeCode, true)).toBe(false)

    const beforeTable = '第一段\n\n| a | b |\n| - | - |\n| 1 | 2 |'
    const vBeforeTable = mkHybridView(beforeTable, 3)
    expect(deleteAcrossGap(vBeforeTable, true)).toBe(false)

    // Consecutive blank lines still delete one newline at a time.
    const multi = mkHybridView('第一段\n\n\n第二段', 6)
    expect(deleteAcrossGap(multi, false)).toBe(false)
  })

  it('respects non-empty selection, multi-cursor, readOnly, and IME composing guards', () => {
    const view = mkHybridView('第一段\n\n第二段', 5)
    // Non-empty selection
    view.dispatch({ selection: EditorSelection.range(5, 7) })
    expect(deleteAcrossGap(view, false)).toBe(false)
    expect(moveHorizontallyAcrossGap(view, false)).toBe(false)
    expect(moveVerticallyAcrossGap(view, false)).toBe(false)

    // Multi-cursor
    view.dispatch({
      selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(5)]),
    })
    expect(deleteAcrossGap(view, false)).toBe(false)

    // IME composing
    view.dispatch({ selection: EditorSelection.cursor(5) })
    Object.defineProperty(view, 'composing', { value: true, configurable: true })
    expect(deleteAcrossGap(view, false)).toBe(false)
    expect(moveHorizontallyAcrossGap(view, false)).toBe(false)
    expect(moveVerticallyAcrossGap(view, false)).toBe(false)

    // Read-only view
    const ro = mkHybridView('第一段\n\n第二段', 5, true)
    expect(deleteAcrossGap(ro, false)).toBe(false)
    expect(deleteAcrossGap(ro, true)).toBe(false)
  })

  it('applies .wb-para-gap in hybrid & split-hybrid views, and never in source mode', () => {
    const table: BindingTable = []
    const parent = document.createElement('div')
    document.body.appendChild(parent)
    const view = createMarkdownEditor({
      parent,
      doc: '第一段\n\n第二段\n\n\n第三段',
      initialMode: 'hybrid',
      initialTable: table,
      onDocChanged: () => {},
    })
    viewsToDestroy.push(view)

    expect(view.dom.querySelectorAll('.cm-line.wb-para-gap').length).toBe(1)

    // Switching to source mode removes .wb-para-gap completely.
    setEditorViewMode(view, 'source')
    expect(view.dom.querySelectorAll('.cm-line.wb-para-gap').length).toBe(0)

    // Split-view right hybrid pane applies .wb-para-gap.
    const splitParent = document.createElement('div')
    document.body.appendChild(splitParent)
    const split = createSplitHybridEditor({
      parent: splitParent,
      doc: view.state.doc,
      docPath: null,
      initialTable: table,
      onDocChanged: () => {},
      onUndo: () => false,
      onRedo: () => false,
    })
    viewsToDestroy.push(split.view)
    expect(split.view.dom.querySelectorAll('.cm-line.wb-para-gap').length).toBe(1)
  })

  it('styles.css never applies vertical margin to .cm-line.wb-para-gap (CM6 HeightMap redline)', () => {
    const css = readFileSync(join(__dirname, '../../styles.css'), 'utf8')
    const match = /\.cm-line\.wb-para-gap\s*\{([^}]*)\}/.exec(css)
    expect(match).not.toBeNull()
    const body = match![1]
    expect(body).not.toMatch(/\bmargin(-top|-bottom)?\s*:/i)
  })
})
