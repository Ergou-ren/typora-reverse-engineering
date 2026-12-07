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

function firstTableModel(state: EditorState): TableModel {
  ensureSyntaxTree(state, state.doc.length, 2000)
  const blocks = scanSpans(state, [{ from: 0, to: syntaxTree(state).length }])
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

    // Unmodified ArrowDown on the last row exits below.
    expect(handleCellKey(row2Col0, new KeyboardEvent('keydown', { key: 'ArrowDown' }), live)).toBe(
      true,
    )
    expect(view.state.selection.main.head).toBe(view.state.doc.line(6).from)
  })
})

describe('exitBelowPlan and exitBelow (A4-4)', () => {
  it('following blank line + content: no edit, caret lands after the blank line', () => {
    const src = '| a | b |\n| --- | --- |\n| 1 | 2 |\n\nNext paragraph'
    const doc = Text.of(src.split('\n'))
    const tableTo = doc.line(3).to
    const plan = exitBelowPlan(doc, tableTo)
    expect(plan.changes).toBeUndefined()
    expect(plan.anchor).toBe(doc.line(5).from)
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

  it('following non-empty line: inserts one blank line and moves caret past it', () => {
    const src = '| a | b |\n| --- | --- |\n| 1 | 2 |\n# Heading'
    const state = mdState(src)
    const tableTo = state.doc.line(3).to
    const plan = exitBelowPlan(state.doc, tableTo)
    expect(plan.changes).toEqual({ from: tableTo, to: tableTo, insert: '\n' })
    expect(plan.anchor).toBe(tableTo + 2)

    const next = state.update({ changes: plan.changes, selection: { anchor: plan.anchor } }).state
    expect(next.doc.toString()).toBe('| a | b |\n| --- | --- |\n| 1 | 2 |\n\n# Heading')
    expect(next.doc.line(4).text).toBe('')
    expect(next.selection.main.head).toBe(next.doc.line(5).from)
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

  it('typing after exitBelow on every table in fixtures/tables.md never merges into the table', () => {
    const src = readFileSync('fixtures/tables.md', 'utf8')
    const baseState = mdState(src)
    ensureSyntaxTree(baseState, baseState.doc.length, 2000)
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

      ensureSyntaxTree(afterType, afterType.doc.length, 2000)
      const reparsed = scanSpans(afterType, [{ from: 0, to: syntaxTree(afterType).length }]).find(
        (b) => b.kind === 'table' && b.from === origModel.from,
      )
      expect(reparsed).toBeTruthy()
      const newModel = parseTable(afterType.doc, reparsed!.from, reparsed!.to)!
      expect(afterType.doc.sliceString(newModel.from, newModel.to)).toBe(origSlice)
      expect(newModel.rows.length).toBe(origModel.rows.length)
    }
  })
})
