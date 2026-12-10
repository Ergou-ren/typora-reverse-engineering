// @vitest-environment jsdom
// Regression tests for Issue #12: table cell undo/redo (A4-5), modified key
// passthrough in handleCellKey (A4-7), and blank-line-safe exitBelow (A4-4).
import { describe, it, expect, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { EditorState, Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { history, undo } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { workbenchSyntaxExtensions } from '../syntax/index'
import { markdownCommands } from '../commands'
import { blockLayerExtension } from './field'
import { scanSpans } from './scan'
import { parseTable, type TableModel } from './tableModel'
import { exitBelow, exitBelowPlan, handleCellKey } from './table'

const mountedViews: EditorView[] = []

afterEach(() => {
  while (mountedViews.length > 0) {
    mountedViews.pop()!.destroy()
  }
  document.body.innerHTML = ''
})

function mdState(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      history(),
      markdown({ base: markdownLanguage, extensions: [GFM, ...workbenchSyntaxExtensions] }),
    ],
  })
}

function mountHybridView(doc: string): EditorView {
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        history(),
        markdown({ base: markdownLanguage, extensions: [GFM, ...workbenchSyntaxExtensions] }),
        blockLayerExtension(),
      ],
    }),
  })
  // jsdom does not treat contenteditable elements as focusable unless tabIndex
  // is set; real browsers/WKWebView focus contenteditable cells natively.
  view.dom.querySelectorAll<HTMLElement>('.wb-table-cell').forEach((el) => {
    el.tabIndex = 0
  })
  mountedViews.push(view)
  return view
}

/**
 * Returns a state whose Language state field holds the complete parse tree.
 *
 * ensureSyntaxTree() only advances the parse context: syntaxTree(state) keeps
 * returning the tree snapshot taken when the state was created (a 20 ms
 * budget, and only the first 3000 characters of longer documents). When that
 * initial parse is interrupted, scans silently see a truncated document.
 * Applying an empty transaction makes the field adopt the finished tree — the
 * same thing forceParsing() does internally for views (Issue #30).
 */
function fullyParsed(state: EditorState, timeout = 5000): EditorState {
  const tree = ensureSyntaxTree(state, state.doc.length, timeout)
  if (!tree || tree.length < state.doc.length) {
    throw new Error(`syntax tree did not cover the document within ${timeout} ms`)
  }
  if (syntaxTree(state).length >= state.doc.length) return state
  const parsed = state.update({}).state
  if (syntaxTree(parsed).length < state.doc.length) {
    throw new Error('syntax tree field still holds a partial tree after re-applying it')
  }
  return parsed
}

function firstTableModel(state: EditorState): TableModel {
  const parsed = fullyParsed(state)
  const blocks = scanSpans(parsed, [{ from: 0, to: syntaxTree(parsed).length }])
  const table = blocks.find((b) => b.kind === 'table')
  expect(table).toBeTruthy()
  return table!.data.model as TableModel
}

describe('editor.undo / editor.redo widgetSafe (A4-5)', () => {
  it('marks editor.undo and editor.redo as widgetSafe', () => {
    const { commands } = markdownCommands({
      getMode: () => 'hybrid',
      onToggleMode: () => {},
    })
    const undoCmd = commands.find((c) => c.id === 'editor.undo')
    const redoCmd = commands.find((c) => c.id === 'editor.redo')
    expect(undoCmd?.widgetSafe).toBe(true)
    expect(redoCmd?.widgetSafe).toBe(true)
  })

  it('undoes and redoes a cell edit via commands while keeping focus in the cell', () => {
    const doc = '| Name | Value |\n| --- | --- |\n| alpha | 1 |\n'
    const view = mountHybridView(doc)
    const { commands } = markdownCommands({
      getMode: () => 'hybrid',
      onToggleMode: () => {},
    })
    const undoCmd = commands.find((c) => c.id === 'editor.undo')!
    const redoCmd = commands.find((c) => c.id === 'editor.redo')!

    const cell = view.dom.querySelector<HTMLElement>('[data-row="1"][data-col="0"]')
    expect(cell).toBeTruthy()
    cell!.focus()
    expect(document.activeElement).toBe(cell)

    cell!.textContent = 'updated'
    cell!.dispatchEvent(new Event('input', { bubbles: true }))
    expect(view.state.doc.toString()).toContain('| updated | 1 |')

    expect(undoCmd.run({ editor: view, card: null })).toBe(true)
    expect(view.state.doc.toString()).toBe(doc)
    expect(cell!.textContent).toBe('alpha')
    expect(document.activeElement).toBe(cell)

    expect(redoCmd.run({ editor: view, card: null })).toBe(true)
    expect(view.state.doc.toString()).toContain('| updated | 1 |')
    expect(cell!.textContent).toBe('updated')
    expect(document.activeElement).toBe(cell)
  })

  it('keeps focus in cell when undo reverts cell back to empty', () => {
    const doc = '| A | B |\n| --- | --- |\n|  | x |\n'
    const view = mountHybridView(doc)
    const { commands } = markdownCommands({
      getMode: () => 'hybrid',
      onToggleMode: () => {},
    })
    const undoCmd = commands.find((c) => c.id === 'editor.undo')!

    const cell = view.dom.querySelector<HTMLElement>('[data-row="1"][data-col="0"]')!
    cell.focus()
    cell.textContent = 'filled'
    cell.dispatchEvent(new Event('input', { bubbles: true }))
    expect(view.state.doc.toString()).toContain('| filled | x |')

    expect(undoCmd.run({ editor: view, card: null })).toBe(true)
    expect(view.state.doc.toString()).toBe(doc)
    expect(cell.textContent).toBe('')
    expect(document.activeElement).toBe(cell)
  })
})

describe('handleCellKey modifier handling (A4-7)', () => {
  function setupCellDom(doc: string, row = 1, col = 0) {
    const view = mountHybridView(doc)
    const model = firstTableModel(view.state)
    const cell = view.dom.querySelector<HTMLElement>(`[data-row="${row}"][data-col="${col}"]`)!
    cell.focus()
    return { view, model, cell, live: { model, view } }
  }

  it('does not handle Enter, arrow keys, Escape, or Tab with Cmd/Alt/Ctrl (or Shift on non-Tab)', () => {
    const doc = '| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n\nAfter'
    const { cell, live } = setupCellDom(doc, 1, 0)

    const modified: KeyboardEventInit[] = [
      { key: 'Enter', metaKey: true },
      { key: 'Enter', ctrlKey: true },
      { key: 'Enter', altKey: true },
      { key: 'Enter', shiftKey: true },
      { key: 'Enter', metaKey: true, shiftKey: true },
      { key: 'ArrowUp', altKey: true },
      { key: 'ArrowDown', altKey: true },
      { key: 'ArrowDown', metaKey: true },
      { key: 'ArrowUp', ctrlKey: true },
      { key: 'ArrowDown', shiftKey: true },
      { key: 'ArrowUp', shiftKey: true },
      { key: 'ArrowLeft', shiftKey: true },
      { key: 'ArrowRight', shiftKey: true },
      { key: 'ArrowLeft', altKey: true },
      { key: 'ArrowRight', metaKey: true },
      { key: 'Escape', metaKey: true },
      { key: 'Escape', altKey: true },
      { key: 'Escape', ctrlKey: true },
      { key: 'Escape', shiftKey: true },
      { key: 'Tab', ctrlKey: true },
      { key: 'Tab', metaKey: true },
      { key: 'Tab', altKey: true },
    ]

    for (const init of modified) {
      const ev = new KeyboardEvent('keydown', { ...init, cancelable: true })
      expect(handleCellKey(cell, ev, live), `should ignore ${JSON.stringify(init)}`).toBe(false)
      expect(document.activeElement).toBe(cell)
    }
  })

  it('lets Shift+Enter keydown bubble for custom remaps while blocking line-break beforeinput in cells', () => {
    const doc = '| a | b |\n| --- | --- |\n| 1 | 2 |\n\nAfter'
    const { view, cell, live } = setupCellDom(doc, 1, 0)

    // Keydown falls through so a user remapping Shift+Enter can reach the dispatcher.
    const keyEv = new KeyboardEvent('keydown', {
      key: 'Enter',
      shiftKey: true,
      cancelable: true,
      bubbles: true,
    })
    expect(handleCellKey(cell, keyEv, live)).toBe(false)
    cell.dispatchEvent(keyEv)
    expect(keyEv.defaultPrevented).toBe(false)

    // Native line-break / paragraph insertion is blocked at the input layer.
    for (const inputType of ['insertLineBreak', 'insertParagraph']) {
      const bi = new InputEvent('beforeinput', { inputType, cancelable: true, bubbles: true })
      cell.dispatchEvent(bi)
      expect(bi.defaultPrevented, `${inputType} must be prevented`).toBe(true)
    }

    // Normal text insertion is not blocked.
    const textBi = new InputEvent('beforeinput', {
      inputType: 'insertText',
      data: 'x',
      cancelable: true,
      bubbles: true,
    })
    cell.dispatchEvent(textBi)
    expect(textBi.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(cell)
    expect(cell.querySelector('br')).toBeNull()
    expect(view.state.doc.toString()).toBe(doc)
  })

  it('still handles unmodified Enter, arrows, Escape, Tab, and Shift+Tab', () => {
    const doc = '| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n\nAfter'
    const { view, cell, live } = setupCellDom(doc, 1, 0)

    // Unmodified Enter moves to next row, same column.
    expect(handleCellKey(cell, new KeyboardEvent('keydown', { key: 'Enter' }), live)).toBe(true)
    const row2Col0 = view.dom.querySelector<HTMLElement>('[data-row="2"][data-col="0"]')!
    expect(document.activeElement).toBe(row2Col0)

    // Shift+Tab moves to previous cell (row 1, col 1).
    expect(
      handleCellKey(row2Col0, new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true }), live),
    ).toBe(true)
    const row1Col1 = view.dom.querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!
    expect(document.activeElement).toBe(row1Col1)

    // Unmodified Tab moves forward to row 2, col 0.
    expect(handleCellKey(row1Col1, new KeyboardEvent('keydown', { key: 'Tab' }), live)).toBe(true)
    expect(document.activeElement).toBe(row2Col0)

    // Unmodified ArrowDown on the last row exits below onto its own empty line.
    expect(handleCellKey(row2Col0, new KeyboardEvent('keydown', { key: 'ArrowDown' }), live)).toBe(
      true,
    )
    expect(view.state.selection.main.head).toBe(view.state.doc.line(6).from)
    expect(view.state.doc.line(5).text).toBe('')
    expect(view.state.doc.line(6).text).toBe('')
    expect(view.state.doc.line(7).text).toBe('')
    expect(view.state.doc.line(8).text).toBe('After')
  })
})

describe('exitBelowPlan and exitBelow (A4-4)', () => {
  it('following one blank line + content: inserts two newlines as one undoable edit so typed text is its own paragraph', () => {
    const src = '| a | b |\n| --- | --- |\n| 1 | 2 |\n\nNext paragraph'
    const view = mountHybridView(src)
    const model = firstTableModel(view.state)

    exitBelow({ model, view })
    expect(view.state.doc.toString()).toBe(
      '| a | b |\n| --- | --- |\n| 1 | 2 |\n\n\n\nNext paragraph',
    )
    expect(view.state.selection.main.head).toBe(view.state.doc.line(5).from)
    expect(view.state.doc.line(4).text).toBe('')
    expect(view.state.doc.line(5).text).toBe('')
    expect(view.state.doc.line(6).text).toBe('')
    expect(view.state.doc.line(7).text).toBe('Next paragraph')

    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(src)
  })

  it('adjacent tables separated by one blank line: typing below table 1 leaves both tables intact', () => {
    const t1 = '| a | b |\n| --- | --- |\n| 1 | 2 |'
    const t2 = '| c | d |\n| --- | --- |\n| 3 | 4 |'
    const src = `${t1}\n\n${t2}`
    const state = mdState(src)
    const plan = exitBelowPlan(state.doc, state.doc.line(3).to)
    expect(plan.changes).toEqual({
      from: state.doc.line(4).to,
      to: state.doc.line(4).to,
      insert: '\n\n',
    })

    const afterExit = state.update({
      changes: plan.changes,
      selection: { anchor: plan.anchor },
    }).state
    const afterType = afterExit.update({
      changes: { from: plan.anchor, to: plan.anchor, insert: 'between' },
    }).state
    expect(afterType.doc.toString()).toBe(`${t1}\n\nbetween\n\n${t2}`)

    const parsed = fullyParsed(afterType)
    const tables = scanSpans(parsed, [{ from: 0, to: syntaxTree(parsed).length }]).filter(
      (b) => b.kind === 'table',
    )
    expect(tables).toHaveLength(2)
    expect(parsed.doc.sliceString(tables[0].from, tables[0].to)).toBe(t1)
    expect(parsed.doc.sliceString(tables[1].from, tables[1].to)).toBe(t2)
  })

  it('already has blank separator + empty paragraph line (+ trailing blank): makes no edit', () => {
    const withFollowing = '| a | b |\n| --- | --- |\n| 1 | 2 |\n\n\n\nNext'
    const doc1 = Text.of(withFollowing.split('\n'))
    const plan1 = exitBelowPlan(doc1, doc1.line(3).to)
    expect(plan1.changes).toBeUndefined()
    expect(plan1.anchor).toBe(doc1.line(5).from)

    const atEof = '| a | b |\n| --- | --- |\n| 1 | 2 |\n\n'
    const doc2 = Text.of(atEof.split('\n'))
    const plan2 = exitBelowPlan(doc2, doc2.line(3).to)
    expect(plan2.changes).toBeUndefined()
    expect(plan2.anchor).toBe(doc2.line(5).from)
  })

  it('two blank lines followed by content: inserts one newline to keep a blank line before following content', () => {
    const src = '| a | b |\n| --- | --- |\n| 1 | 2 |\n\n\nNext'
    const state = mdState(src)
    const plan = exitBelowPlan(state.doc, state.doc.line(3).to)
    expect(plan.changes).toEqual({
      from: state.doc.line(5).to,
      to: state.doc.line(5).to,
      insert: '\n',
    })
    expect(plan.anchor).toBe(state.doc.line(5).from)

    const next = state.update({ changes: plan.changes, selection: { anchor: plan.anchor } }).state
    expect(next.doc.toString()).toBe('| a | b |\n| --- | --- |\n| 1 | 2 |\n\n\n\nNext')
    expect(next.selection.main.head).toBe(next.doc.line(5).from)
  })

  it('following single trailing newline at EOF: inserts one newline so line 4 stays blank', () => {
    const src = '| a | b |\n| --- | --- |\n| 1 | 2 |\n'
    const state = mdState(src)
    const tableTo = state.doc.line(3).to
    const plan = exitBelowPlan(state.doc, tableTo)
    expect(plan.changes).toEqual({ from: state.doc.length, to: state.doc.length, insert: '\n' })
    expect(plan.anchor).toBe(state.doc.length + 1)

    const next = state.update({ changes: plan.changes, selection: { anchor: plan.anchor } }).state
    expect(next.doc.toString()).toBe('| a | b |\n| --- | --- |\n| 1 | 2 |\n\n')
    expect(next.doc.lineAt(next.selection.main.head).number).toBe(5)
    expect(next.doc.line(4).text).toBe('')
  })

  it('following non-empty line: inserts three newlines as one undoable edit for a standalone paragraph', () => {
    const src = '| a | b |\n| --- | --- |\n| 1 | 2 |\n# Heading'
    const view = mountHybridView(src)
    const model = firstTableModel(view.state)

    exitBelow({ model, view })
    expect(view.state.doc.toString()).toBe('| a | b |\n| --- | --- |\n| 1 | 2 |\n\n\n\n# Heading')
    expect(view.state.doc.line(4).text).toBe('')
    expect(view.state.doc.line(5).text).toBe('')
    expect(view.state.doc.line(6).text).toBe('')
    expect(view.state.doc.line(7).text).toBe('# Heading')
    expect(view.state.selection.main.head).toBe(view.state.doc.line(5).from)

    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(src)
  })

  it('end-of-document table (no trailing newline): inserts two newlines as one undoable edit', () => {
    const src = '| a | b |\n| --- | --- |\n| 1 | 2 |'
    const view = mountHybridView(src)
    const model = firstTableModel(view.state)

    exitBelow({ model, view })
    expect(view.state.doc.toString()).toBe('| a | b |\n| --- | --- |\n| 1 | 2 |\n\n')
    expect(view.state.selection.main.head).toBe(view.state.doc.line(5).from)
    expect(view.state.doc.line(4).text).toBe('')

    // Single undo reverts the inserted newlines cleanly.
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(src)
  })

  it('typing after exitBelow on every table in fixtures/tables.md creates a standalone paragraph and leaves tables intact', () => {
    const src = readFileSync('fixtures/tables.md', 'utf8')
    const baseState = fullyParsed(mdState(src))
    const tables = scanSpans(baseState, [{ from: 0, to: syntaxTree(baseState).length }]).filter(
      (b) => b.kind === 'table',
    )
    expect(tables.length).toBeGreaterThanOrEqual(7)

    for (const block of tables) {
      const origModel = block.data.model as TableModel
      const origSlice = baseState.doc.sliceString(origModel.from, origModel.to)

      const plan = exitBelowPlan(baseState.doc, origModel.to)
      const afterExit = baseState.update({
        ...(plan.changes ? { changes: plan.changes } : {}),
        selection: { anchor: plan.anchor },
      }).state
      const afterType = afterExit.update({
        changes: { from: plan.anchor, to: plan.anchor, insert: 'typed text' },
      }).state

      const typedLine = afterType.doc.lineAt(plan.anchor)
      expect(typedLine.text).toBe('typed text')
      expect(afterType.doc.line(typedLine.number - 1).text).toBe('')
      if (typedLine.number < afterType.doc.lines) {
        expect(afterType.doc.line(typedLine.number + 1).text).toBe('')
      }

      const parsed = fullyParsed(afterType)
      const reparsed = scanSpans(parsed, [{ from: 0, to: syntaxTree(parsed).length }]).find(
        (b) => b.kind === 'table' && b.from === origModel.from,
      )
      expect(reparsed).toBeTruthy()
      const newModel = parseTable(parsed.doc, reparsed!.from, reparsed!.to)!
      expect(parsed.doc.sliceString(newModel.from, newModel.to)).toBe(origSlice)
      expect(newModel.rows.length).toBe(origModel.rows.length)
    }
  })

  it('scans every table when the tree cached at state creation is truncated', () => {
    // States for documents over 3000 characters are created with only the
    // init viewport parsed; the cached field tree stays partial until
    // something applies the finished parse. Scanning it after a bare
    // ensureSyntaxTree() finds too few tables — the Issue #30 flake (3 of 8
    // fixture tables). This test fails without fullyParsed().
    const table = '| a | b |\n| --- | --- |\n| 1 | 2 |'
    const count = 120
    const doc = Array.from({ length: count }, () => table).join('\n\n')
    expect(doc.length).toBeGreaterThan(3000)

    const state = fullyParsed(mdState(doc))
    expect(syntaxTree(state).length).toBe(state.doc.length)
    const tables = scanSpans(state, [{ from: 0, to: syntaxTree(state).length }]).filter(
      (b) => b.kind === 'table',
    )
    expect(tables).toHaveLength(count)
  })
})
