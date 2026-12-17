// @vitest-environment jsdom
// Integration tests for Issue #133: Tab / Shift-Tab indentation via ADR 0002
// command registry + generatedKeymapExtension across plain paragraphs, lists,
// fenced code blocks, blockquotes, multi-line selections, zero-indent lines,
// IME composing / readOnly guards, hybrid/source/split modes, table cell
// priority, and preferences keybinding model visibility.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { EditorState, EditorSelection } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { indentUnit } from '@codemirror/language'
import { createMarkdownEditor, reconfigureIndent } from './editor'
import { MarkdownCard } from './card'
import { markdownCommands } from './commands'
import { __setSettingsForTest } from '../../settings/store'
import { coreDefaultBindings } from '../../commands/defaults'
import { formatKey, mergeBindings, normalizeKey, type BindingTable } from '../../commands/keymap'
import {
  initCommandsSync,
  registerModule,
  setFocusedCardScope,
  listCommands,
  currentTable,
  defaultTable,
} from '../../commands'
import { buildRows } from '../../preferences/keybindingsModel'
import { t, setLocale, resetLocaleForTests } from '../../i18n'
import { platform } from '../../platform'
import { browserPlatform } from '../../platform/browser'

// jsdom lacks Range.prototype.getClientRects used by CM6 layout measurement ticks.
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () =>
    ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList
}

function keydownOn(
  target: HTMLElement,
  key: string,
  mods: Partial<KeyboardEventInit> = {},
): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods })
  target.dispatchEvent(ev)
  return ev
}

function setupMarkdownTable(): BindingTable {
  const md = markdownCommands({ getMode: () => 'hybrid', onToggleMode: () => {} })
  registerModule(md.commands, md.bindings)
  const commands = listCommands()
  const { table } = mergeBindings({
    core: coreDefaultBindings,
    modules: md.bindings,
    user: [],
    os: 'mac',
    commandIds: new Set(commands.map((c) => c.id)),
    commandScopes: new Map(commands.map((c) => [c.id, c.scope])),
  })
  return table
}

describe('Tab / Shift-Tab indentation via command keymap (Issue #133)', () => {
  const cleanups: (() => void)[] = []

  beforeEach(() => {
    resetLocaleForTests()
    setLocale('zh')
    __setSettingsForTest({})
  })

  afterEach(() => {
    setFocusedCardScope(null)
    __setSettingsForTest({})
    while (cleanups.length > 0) cleanups.pop()!()
  })

  function mountEditor(
    doc: string,
    opts: { mode?: 'hybrid' | 'source'; readOnly?: boolean; initialTabSize?: number } = {},
  ): EditorView {
    const table = setupMarkdownTable()
    const host = document.createElement('div')
    document.body.appendChild(host)
    const view = createMarkdownEditor({
      parent: host,
      doc,
      initialMode: opts.mode ?? 'hybrid',
      initialTable: table,
      initialTabSize: opts.initialTabSize,
      onDocChanged: () => {},
      extraExtensions: opts.readOnly ? [EditorState.readOnly.of(true)] : [],
    })
    cleanups.push(() => {
      view.destroy()
      host.remove()
    })
    return view
  }

  it('indents and dedents paragraphs, lists, task lists, fenced code blocks, and blockquotes while consuming events', () => {
    const cases: { name: string; initial: string; cursorLine: number; expectedIndented: string }[] =
      [
        {
          name: 'plain paragraph',
          initial: 'hello world',
          cursorLine: 1,
          expectedIndented: '  hello world',
        },
        {
          name: 'unordered list item',
          initial: '- parent\n- child',
          cursorLine: 2,
          expectedIndented: '- parent\n  - child',
        },
        {
          name: 'ordered list item',
          initial: '1. first\n2. second',
          cursorLine: 2,
          expectedIndented: '1. first\n  2. second',
        },
        {
          name: 'task list item',
          initial: '- [ ] root\n- [x] sub',
          cursorLine: 2,
          expectedIndented: '- [ ] root\n  - [x] sub',
        },
        {
          name: 'fenced code block line',
          initial: '```ts\nconst x = 1\n```',
          cursorLine: 2,
          expectedIndented: '```ts\n  const x = 1\n```',
        },
        {
          name: 'blockquote line',
          initial: '> quoted line',
          cursorLine: 1,
          expectedIndented: '  > quoted line',
        },
      ]

    for (const tc of cases) {
      const view = mountEditor(tc.initial, { mode: 'hybrid' })
      const line = view.state.doc.line(tc.cursorLine)
      view.dispatch({ selection: { anchor: line.to } })

      const tabEv = keydownOn(view.contentDOM, 'Tab')
      expect(tabEv.defaultPrevented, `${tc.name}: Tab consumed`).toBe(true)
      expect(view.state.doc.toString(), `${tc.name}: Tab indented`).toBe(tc.expectedIndented)

      const shiftTabEv = keydownOn(view.contentDOM, 'Tab', { shiftKey: true })
      expect(shiftTabEv.defaultPrevented, `${tc.name}: Shift-Tab consumed`).toBe(true)
      expect(view.state.doc.toString(), `${tc.name}: Shift-Tab dedented`).toBe(tc.initial)
    }
  })

  it('indents and dedents multi-line selections and restores cleanly in a single undo step', () => {
    const initial = 'line one\nline two\nline three'
    const view = mountEditor(initial, { mode: 'hybrid' })
    view.dispatch({ selection: EditorSelection.range(0, view.state.doc.length) })

    const tabEv = keydownOn(view.contentDOM, 'Tab')
    expect(tabEv.defaultPrevented).toBe(true)
    expect(view.state.doc.toString()).toBe('  line one\n  line two\n  line three')

    const undoEv = keydownOn(view.contentDOM, 'z', { metaKey: true })
    expect(undoEv.defaultPrevented).toBe(true)
    expect(view.state.doc.toString()).toBe(initial)

    // Re-indent and then Shift-Tab dedent all selected lines.
    view.dispatch({ selection: EditorSelection.range(0, view.state.doc.length) })
    keydownOn(view.contentDOM, 'Tab')
    expect(view.state.doc.toString()).toBe('  line one\n  line two\n  line three')

    const dedentEv = keydownOn(view.contentDOM, 'Tab', { shiftKey: true })
    expect(dedentEv.defaultPrevented).toBe(true)
    expect(view.state.doc.toString()).toBe(initial)
  })

  it('consumes Shift-Tab on zero-indent lines without changing text or leaking focus', () => {
    const view = mountEditor('no leading spaces', { mode: 'hybrid' })
    view.dispatch({ selection: { anchor: 3 } })

    const ev = keydownOn(view.contentDOM, 'Tab', { shiftKey: true })
    expect(ev.defaultPrevented).toBe(true)
    expect(view.state.doc.toString()).toBe('no leading spaces')
  })

  it('preserves Mod-] / Mod-[ and exposes localized titleKeys with both bindings in keybindingsModel', () => {
    const view = mountEditor('alpha', { mode: 'source' })
    view.dispatch({ selection: { anchor: 2 } })

    expect(keydownOn(view.contentDOM, ']', { metaKey: true }).defaultPrevented).toBe(true)
    expect(view.state.doc.toString()).toBe('  alpha')

    expect(keydownOn(view.contentDOM, '[', { metaKey: true }).defaultPrevented).toBe(true)
    expect(view.state.doc.toString()).toBe('alpha')

    // Verify localized labels + multi-binding display in preferences model.
    expect(t('cmd.editor.indentMore')).toBe('增加缩进')
    expect(t('cmd.editor.indentLess')).toBe('减少缩进')
    setLocale('en')
    expect(t('cmd.editor.indentMore')).toBe('Indent More')
    expect(t('cmd.editor.indentLess')).toBe('Indent Less')

    const macTable = setupMarkdownTable()
    const macRows = buildRows(listCommands(), macTable, macTable)
    const macMore = macRows.find((r) => r.commandId === 'editor.indentMore')
    const macLess = macRows.find((r) => r.commandId === 'editor.indentLess')
    expect(macMore?.keys.map((k) => formatKey(k, 'mac'))).toEqual(
      expect.arrayContaining(['⌘]', '⇥']),
    )
    expect(macLess?.keys.map((k) => formatKey(k, 'mac'))).toEqual(
      expect.arrayContaining(['⌘[', '⇧⇥']),
    )

    const uninstall = initCommandsSync(() => ({ editor: view, card: null }))
    cleanups.push(uninstall)
    const rows = buildRows(listCommands(), currentTable(), defaultTable())
    const moreRow = rows.find((r) => r.commandId === 'editor.indentMore')
    const lessRow = rows.find((r) => r.commandId === 'editor.indentLess')
    expect(moreRow?.keys).toEqual(
      expect.arrayContaining([normalizeKey('Mod-]', platform.os), 'Tab']),
    )
    expect(lessRow?.keys).toEqual(
      expect.arrayContaining([normalizeKey('Mod-[', platform.os), 'Shift-Tab']),
    )
  })

  it('does not indent while IME composing or in readOnly state', () => {
    const view = mountEditor('hello', { mode: 'hybrid' })
    view.dispatch({ selection: { anchor: 5 } })

    Object.defineProperty(view, 'composing', { configurable: true, get: () => true })
    keydownOn(view.contentDOM, 'Tab')
    keydownOn(view.contentDOM, 'Tab', { shiftKey: true })
    expect(view.state.doc.toString()).toBe('hello')

    const roView = mountEditor('  readonly line', { mode: 'hybrid', readOnly: true })
    roView.dispatch({ selection: { anchor: 4 } })
    keydownOn(roView.contentDOM, 'Tab')
    keydownOn(roView.contentDOM, 'Tab', { shiftKey: true })
    expect(roView.state.doc.toString()).toBe('  readonly line')
  })

  it('works in source mode and both split-mode panes with unified single-step undo', () => {
    // Source mode check
    const srcView = mountEditor('source line', { mode: 'source' })
    srcView.dispatch({ selection: { anchor: 0 } })
    expect(keydownOn(srcView.contentDOM, 'Tab').defaultPrevented).toBe(true)
    expect(srcView.state.doc.toString()).toBe('  source line')
    expect(keydownOn(srcView.contentDOM, 'Tab', { shiftKey: true }).defaultPrevented).toBe(true)
    expect(srcView.state.doc.toString()).toBe('source line')

    // Split mode check (left source pane + right hybrid pane sharing unified undo stack)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const md = markdownCommands({ getMode: () => 'split', onToggleMode: () => {} })
    registerModule(md.commands, md.bindings)
    let activeCard: MarkdownCard | null = null
    const uninstall = initCommandsSync(() => ({
      editor: activeCard?.activeEditor() ?? null,
      card: activeCard,
    }))
    setFocusedCardScope('card:markdown')

    const card = new MarkdownCard(
      {
        platform: browserPlatform,
        notify: () => {},
      },
      { path: '/docs/split.md', text: 'split line', initialMode: 'split' },
    )
    card.mount(host)
    activeCard = card
    cleanups.push(() => {
      card.dispose()
      uninstall()
      host.remove()
    })

    const leftView = card.view
    const rightView = card.previewView
    expect(rightView).not.toBeNull()

    // Tab in right hybrid pane indents both panes, and single undo reverts both.
    rightView!.dispatch({ selection: { anchor: 0 } })
    expect(keydownOn(rightView!.contentDOM, 'Tab').defaultPrevented).toBe(true)
    expect(rightView!.state.doc.toString()).toBe('  split line')
    expect(leftView.state.doc.toString()).toBe('  split line')

    expect(card.undo()).toBe(true)
    expect(leftView.state.doc.toString()).toBe('split line')
    expect(rightView!.state.doc.toString()).toBe('split line')

    // Tab / Shift-Tab in left source pane syncs to right hybrid pane too.
    leftView.dispatch({ selection: { anchor: 0 } })
    expect(keydownOn(leftView.contentDOM, 'Tab').defaultPrevented).toBe(true)
    expect(leftView.state.doc.toString()).toBe('  split line')
    expect(rightView!.state.doc.toString()).toBe('  split line')

    expect(keydownOn(leftView.contentDOM, 'Tab', { shiftKey: true }).defaultPrevented).toBe(true)
    expect(leftView.state.doc.toString()).toBe('split line')
    expect(rightView!.state.doc.toString()).toBe('split line')
  })

  it('keeps table cell Tab / Shift-Tab priority over editor indentation', () => {
    const mdTable = '| A | B |\n| --- | --- |\n| 1 | 2 |\n\nafter'
    const view = mountEditor(mdTable, { mode: 'hybrid' })
    const uninstall = initCommandsSync(() => ({ editor: view, card: null }))
    setFocusedCardScope('card:markdown')
    cleanups.push(uninstall)

    // Place CM cursor outside the table so the table widget renders.
    view.dispatch({ selection: { anchor: view.state.doc.length } })

    const cells = Array.from(view.dom.querySelectorAll<HTMLElement>('.wb-table-cell'))
    expect(cells.length).toBeGreaterThanOrEqual(4)

    // Focus first data cell ("1") and press Tab -> moves to "2", never indents markdown lines.
    const dataCell0 = cells[2]
    dataCell0.focus()
    const tabEv = keydownOn(dataCell0, 'Tab')
    expect(tabEv.defaultPrevented).toBe(true)
    expect(view.state.doc.toString()).toBe(mdTable)
    expect(cells[3].contains(window.getSelection()?.anchorNode ?? null)).toBe(true)

    // Shift-Tab from "2" moves selection back to "1", never indents/dedents markdown lines.
    const shiftTabEv = keydownOn(cells[3], 'Tab', { shiftKey: true })
    expect(shiftTabEv.defaultPrevented).toBe(true)
    expect(view.state.doc.toString()).toBe(mdTable)
    expect(cells[2].contains(window.getSelection()?.anchorNode ?? null)).toBe(true)

    // Press Tab on the last cell ("2") -> appends a new table row, never indents lines.
    const lastCell = cells[3]
    const appendEv = keydownOn(lastCell, 'Tab')
    expect(appendEv.defaultPrevented).toBe(true)
    const lines = view.state.doc.toString().split('\n')
    expect(lines.some((l) => l.startsWith('  |'))).toBe(false)
    expect(lines.filter((l) => l.startsWith('|')).length).toBe(4)
  })

  it('respects initialTabSize (2 / 4 / 8) for Tab/Shift-Tab, Mod-]/Mod-[, tabSize, and indentUnit (Issue #136)', () => {
    for (const width of [2, 4, 8] as const) {
      const spaces = ' '.repeat(width)
      const view = mountEditor('item', { mode: 'hybrid', initialTabSize: width })
      expect(view.state.tabSize).toBe(width)
      expect(view.state.facet(indentUnit)).toBe(spaces)

      view.dispatch({ selection: { anchor: 4 } })
      expect(keydownOn(view.contentDOM, 'Tab').defaultPrevented).toBe(true)
      expect(view.state.doc.toString()).toBe(`${spaces}item`)

      expect(keydownOn(view.contentDOM, 'Tab', { shiftKey: true }).defaultPrevented).toBe(true)
      expect(view.state.doc.toString()).toBe('item')

      expect(keydownOn(view.contentDOM, ']', { metaKey: true }).defaultPrevented).toBe(true)
      expect(view.state.doc.toString()).toBe(`${spaces}item`)

      expect(keydownOn(view.contentDOM, '[', { metaKey: true }).defaultPrevented).toBe(true)
      expect(view.state.doc.toString()).toBe('item')
    }
  })

  it('live-reconfigures open single and split MarkdownCards via settings without recreating views (Issue #136)', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const md = markdownCommands({ getMode: () => 'split', onToggleMode: () => {} })
    registerModule(md.commands, md.bindings)
    let activeCard: MarkdownCard | null = null
    const uninstall = initCommandsSync(() => ({
      editor: activeCard?.activeEditor() ?? null,
      card: activeCard,
    }))
    setFocusedCardScope('card:markdown')

    const card = new MarkdownCard(
      { platform: browserPlatform, notify: () => {} },
      {
        path: '/docs/tabsize.md',
        text: 'line one\n| A | B |\n| --- | --- |\n| 1 | 2 |',
        initialMode: 'split',
      },
    )
    card.mount(host)
    activeCard = card
    cleanups.push(() => {
      card.dispose()
      uninstall()
      host.remove()
    })

    const leftView = card.view
    const rightView = card.previewView!
    expect(leftView.state.tabSize).toBe(2)
    expect(rightView.state.tabSize).toBe(2)

    // Switch setting live to 4 spaces -> both panes update in place without view recreation.
    __setSettingsForTest({ 'editor.tabSize': '4' })
    expect(card.view).toBe(leftView)
    expect(card.previewView).toBe(rightView)
    expect(leftView.state.tabSize).toBe(4)
    expect(leftView.state.facet(indentUnit)).toBe('    ')
    expect(rightView.state.tabSize).toBe(4)
    expect(rightView.state.facet(indentUnit)).toBe('    ')

    // Tab in right hybrid pane inserts 4 spaces and syncs to left source pane; single undo reverts.
    rightView.dispatch({ selection: { anchor: 0 } })
    expect(keydownOn(rightView.contentDOM, 'Tab').defaultPrevented).toBe(true)
    expect(leftView.state.doc.line(1).text).toBe('    line one')
    expect(rightView.state.doc.line(1).text).toBe('    line one')
    expect(card.undo()).toBe(true)
    expect(leftView.state.doc.line(1).text).toBe('line one')

    // Switch live to 8 spaces -> left source pane inserts 8 spaces.
    __setSettingsForTest({ 'editor.tabSize': '8' })
    expect(leftView.state.tabSize).toBe(8)
    expect(rightView.state.tabSize).toBe(8)
    leftView.dispatch({ selection: { anchor: 0 } })
    expect(keydownOn(leftView.contentDOM, 'Tab').defaultPrevented).toBe(true)
    expect(leftView.state.doc.line(1).text).toBe('        line one')
    expect(rightView.state.doc.line(1).text).toBe('        line one')

    // Reconfiguring to 4 and pressing Shift-Tab on a 2-space-indented line removes both spaces and consumes event.
    const partialView = mountEditor('  partial', { mode: 'hybrid', initialTabSize: 2 })
    reconfigureIndent(partialView, 4)
    expect(partialView.state.tabSize).toBe(4)
    partialView.dispatch({ selection: { anchor: 2 } })
    const dedentEv = keydownOn(partialView.contentDOM, 'Tab', { shiftKey: true })
    expect(dedentEv.defaultPrevented).toBe(true)
    expect(partialView.state.doc.toString()).toBe('partial')

    // Table cell Tab priority remains unaffected after tabSize reconfiguration.
    rightView.dispatch({ selection: { anchor: 0 } })
    const cells = Array.from(rightView.dom.querySelectorAll<HTMLElement>('.wb-table-cell'))
    expect(cells.length).toBeGreaterThanOrEqual(4)
    const tableTabEv = keydownOn(cells[2], 'Tab')
    expect(tableTabEv.defaultPrevented).toBe(true)
    expect(cells[3].contains(window.getSelection()?.anchorNode ?? null)).toBe(true)
  })
})
