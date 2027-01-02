// @vitest-environment jsdom
// Integration tests for Issue #133: Tab / Shift-Tab indentation via ADR 0002
// command registry + generatedKeymapExtension across plain paragraphs, lists,
// fenced code blocks, blockquotes, multi-line selections, zero-indent lines,
// IME composing / readOnly guards, hybrid/source/split modes, table cell
// priority, and preferences keybinding model visibility.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readCombinedAppStyles } from '../../testUtils/readCombinedStyles'
import { EditorState, EditorSelection } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { indentUnit, syntaxTree } from '@codemirror/language'
import { deleteCharBackward, cursorCharLeft, cursorCharRight } from '@codemirror/commands'
import { createMarkdownEditor, reconfigureIndent } from './editor'
import { computeHybridDecorations } from './hybrid'
import { tabIndentSettingFacet, type TabIndentInput } from './tabIndent'
import { MarkdownCard } from './card'
import { markdownCommands } from './commands'
import { __setSettingsForTest } from '../../settings/store'
import { coreDefaultBindings } from '../../commands/defaults'
import { formatKey, mergeBindings, normalizeKey, type BindingTable } from '../../commands/keymap'
import {
  type Binding,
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

function setupMarkdownTable(user: Binding[] = []): BindingTable {
  const md = markdownCommands({ getMode: () => 'hybrid', onToggleMode: () => {} })
  registerModule(md.commands, md.bindings)
  const commands = listCommands()
  const { table } = mergeBindings({
    core: coreDefaultBindings,
    modules: md.bindings,
    user,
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
    opts: { mode?: 'hybrid' | 'source'; readOnly?: boolean; initialTabSize?: TabIndentInput } = {},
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
      const view = mountEditor(tc.initial, { mode: 'hybrid', initialTabSize: '2' })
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
    const view = mountEditor(initial, { mode: 'hybrid', initialTabSize: '2' })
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

  it('keeps a saved unbinding of the former Tab default without disabling other shortcuts', () => {
    const table = setupMarkdownTable([{ key: 'tab', command: 'editor.indentMore', unbind: true }])
    expect(table.find((entry) => entry.key === 'Tab')).toBeUndefined()
    expect(table.find((entry) => entry.key === 'Meta-]')?.command).toBe('editor.indentMore')
    expect(table.find((entry) => entry.key === 'Shift-Tab')?.command).toBe('editor.indentLess')
  })

  it('keeps explicit Tab assignments and only unbinds their matching command', () => {
    const line = { key: 'Tab', command: 'editor.indentMore' }
    const tab = { key: 'Tab', command: 'editor.insertTab' }
    const unbind = { ...line, unbind: true }
    const bound = (user: Binding[]) =>
      setupMarkdownTable(user).find((e) => e.key === 'Tab')?.command
    expect(bound([{ ...line, command: 'unknown' }, unbind])).toBeUndefined()
    expect(bound([unbind, line])).toBe(line.command)
    expect(bound([line, unbind])).toBeUndefined()
    expect(bound([tab, unbind])).toBe(tab.command)
    expect(bound([{ ...unbind, scope: 'card:pdf' }])).toBe(tab.command)
  })

  it('preserves Mod-] / Mod-[ and exposes localized titleKeys with both bindings in keybindingsModel', () => {
    const view = mountEditor('alpha', { mode: 'source', initialTabSize: '2' })
    view.dispatch({ selection: { anchor: 2 } })

    expect(keydownOn(view.contentDOM, ']', { metaKey: true }).defaultPrevented).toBe(true)
    expect(view.state.doc.toString()).toBe('  alpha')

    expect(keydownOn(view.contentDOM, '[', { metaKey: true }).defaultPrevented).toBe(true)
    expect(view.state.doc.toString()).toBe('alpha')

    // Verify localized labels + multi-binding display in preferences model.
    expect(t('cmd.editor.insertTab')).toBe('插入制表符或缩进')
    expect(t('cmd.editor.indentMore')).toBe('增加缩进')
    expect(t('cmd.editor.indentLess')).toBe('减少缩进')
    setLocale('en')
    expect(t('cmd.editor.insertTab')).toBe('Insert Tab or Indent')
    expect(t('cmd.editor.indentMore')).toBe('Indent More')
    expect(t('cmd.editor.indentLess')).toBe('Indent Less')

    const macTable = setupMarkdownTable()
    const macRows = buildRows(listCommands(), macTable, macTable)
    const macMore = macRows.find((r) => r.commandId === 'editor.indentMore')
    const macLess = macRows.find((r) => r.commandId === 'editor.indentLess')
    const tab = macRows.find((r) => r.commandId === 'editor.insertTab')
    expect(tab?.keys.map((k) => formatKey(k, 'mac'))).toEqual(['⇥'])
    expect(macMore?.keys.map((k) => formatKey(k, 'mac'))).toEqual(['⌘]'])
    expect(macLess?.keys.map((k) => formatKey(k, 'mac'))).toEqual(
      expect.arrayContaining(['⌘[', '⇧⇥']),
    )

    const uninstall = initCommandsSync(() => ({ editor: view, card: null }))
    cleanups.push(uninstall)
    const rows = buildRows(listCommands(), currentTable(), defaultTable())
    const moreRow = rows.find((r) => r.commandId === 'editor.indentMore')
    const lessRow = rows.find((r) => r.commandId === 'editor.indentLess')
    expect(rows.find((r) => r.commandId === 'editor.insertTab')?.keys).toEqual(['Tab'])
    expect(moreRow?.keys).toEqual([normalizeKey('Mod-]', platform.os)])
    expect(lessRow?.keys).toEqual(
      expect.arrayContaining([normalizeKey('Mod-[', platform.os), 'Shift-Tab']),
    )
  })

  it('does not indent while IME composing or in readOnly state', () => {
    const view = mountEditor('hello', { mode: 'hybrid' })
    view.dispatch({ selection: { anchor: 2 } })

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
    expect(srcView.state.doc.toString()).toBe('\tsource line')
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
    expect(rightView!.state.doc.toString()).toBe('\tsplit line')
    expect(leftView.state.doc.toString()).toBe('\tsplit line')

    expect(card.undo()).toBe(true)
    expect(leftView.state.doc.toString()).toBe('split line')
    expect(rightView!.state.doc.toString()).toBe('split line')

    // Tab / Shift-Tab in left source pane syncs to right hybrid pane too.
    leftView.dispatch({ selection: { anchor: 0 } })
    expect(keydownOn(leftView.contentDOM, 'Tab').defaultPrevented).toBe(true)
    expect(leftView.state.doc.toString()).toBe('\tsplit line')
    expect(rightView!.state.doc.toString()).toBe('\tsplit line')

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
    __setSettingsForTest({ 'editor.tabSize': '2' })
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

  it('inserts real \\t for prose/blockquotes/fenced code and keeps 2-space nesting for lists when editor.tabSize is "tab" (Issue #191)', () => {
    const cases: { name: string; initial: string; cursorLine: number; expectedIndented: string }[] =
      [
        {
          name: 'plain Chinese paragraph',
          initial: '中文正文段落',
          cursorLine: 1,
          expectedIndented: '\t中文正文段落',
        },
        {
          name: 'empty line',
          initial: '',
          cursorLine: 1,
          expectedIndented: '\t',
        },
        {
          name: 'blockquote line',
          initial: '> 引用段落',
          cursorLine: 1,
          expectedIndented: '> \t引用段落',
        },
        {
          name: 'nested blockquote line',
          initial: '> > 深层引用',
          cursorLine: 1,
          expectedIndented: '> > \t深层引用',
        },
        {
          name: 'unordered list item stays 2 spaces',
          initial: '- parent\n- child',
          cursorLine: 2,
          expectedIndented: '- parent\n  - child',
        },
        {
          name: 'ordered list item stays 2 spaces',
          initial: '1. first\n2. second',
          cursorLine: 2,
          expectedIndented: '1. first\n  2. second',
        },
        {
          name: 'task list item stays 2 spaces',
          initial: '- [ ] root\n- [x] sub',
          cursorLine: 2,
          expectedIndented: '- [ ] root\n  - [x] sub',
        },
        {
          name: 'list item inside blockquote stays 2 spaces after >',
          initial: '> - parent\n> - child',
          cursorLine: 2,
          expectedIndented: '> - parent\n>   - child',
        },
        {
          name: 'fenced code block inserts real tab',
          initial: '```ts\nconst x = 1\n```',
          cursorLine: 2,
          expectedIndented: '```ts\n\tconst x = 1\n```',
        },
      ]

    for (const tc of cases) {
      const view = mountEditor(tc.initial, { mode: 'hybrid', initialTabSize: 'tab' })
      expect(view.state.facet(tabIndentSettingFacet)).toBe('tab')
      expect(view.state.tabSize).toBe(4)
      expect(view.state.facet(indentUnit)).toBe('\t')

      const line = view.state.doc.line(tc.cursorLine)
      view.dispatch({ selection: { anchor: line.from } })

      const tabEv = keydownOn(view.contentDOM, 'Tab')
      expect(tabEv.defaultPrevented, `${tc.name}: Tab consumed`).toBe(true)
      expect(view.state.doc.toString(), `${tc.name}: Tab indented`).toBe(tc.expectedIndented)

      const shiftTabEv = keydownOn(view.contentDOM, 'Tab', { shiftKey: true })
      expect(shiftTabEv.defaultPrevented, `${tc.name}: Shift-Tab consumed`).toBe(true)
      expect(view.state.doc.toString(), `${tc.name}: Shift-Tab dedented`).toBe(tc.initial)
    }
  })

  it.each(['中文', 'English', 'WWWW', 'iiii'])(
    'defaults to one real tab per indent before %s',
    (text) => {
      const view = mountEditor(text)
      for (const count of [1, 2]) {
        keydownOn(view.contentDOM, 'Tab')
        expect(view.state.doc.toString()).toBe('\t'.repeat(count) + text)
        expect(view.state.selection.main.head).toBe(count)
      }
      deleteCharBackward(view)
      expect(view.state.doc.toString()).toBe('\t' + text)
    },
  )

  it('keeps the same one-character indent through Enter, Tab, first input and undo without inline-block span (#232, #356)', () => {
    const start = '对照正文起点\n\n\t正文'
    const view = mountEditor(start)
    view.focus()
    view.dispatch({ selection: { anchor: start.length } })
    expect(keydownOn(view.contentDOM, 'Enter').defaultPrevented).toBe(true)
    expect(keydownOn(view.contentDOM, 'Tab').defaultPrevented).toBe(true)
    const indented = start + '\n\n\t'
    const caret = indented.length
    expect(view.state.doc.toString()).toBe(indented)
    expect(view.state.selection.main.head).toBe(caret)
    const lastLine = () => view.contentDOM.lastElementChild
    expect(lastLine()?.classList.contains('wb-para-tab-line')).toBe(true)
    expect(lastLine()?.querySelector('.wb-para-tab')).toBeNull()
    expect(lastLine()?.firstChild?.nodeType).toBe(Node.TEXT_NODE)
    expect(lastLine()?.firstChild?.textContent).toBe('\t')
    expect(window.getSelection()?.anchorNode).toBe(lastLine()?.firstChild)
    expect(window.getSelection()?.anchorOffset).toBe(1)

    view.dispatch({ ...view.state.replaceSelection('正'), userEvent: 'input.type' })
    expect(view.state.doc.toString()).toBe(indented + '正')
    expect(view.state.selection.main.head).toBe(caret + 1)
    cursorCharLeft(view)
    expect(view.state.selection.main.head).toBe(caret)
    expect(lastLine()?.classList.contains('wb-para-tab-line')).toBe(true)
    expect(lastLine()?.querySelector('.wb-para-tab')).toBeNull()
    expect(lastLine()?.firstChild?.textContent).toBe('\t正')
    cursorCharLeft(view)
    expect(view.state.selection.main.head).toBe(caret - 1)
    cursorCharRight(view)
    deleteCharBackward(view)
    expect(view.state.doc.toString()).toBe(start + '\n\n正')
    expect(lastLine()?.classList.contains('wb-para-tab-line')).toBe(false)
    keydownOn(view.contentDOM, 'z', { metaKey: true })
    expect(view.state.doc.toString()).toBe(indented + '正')
    expect(view.state.selection.main.head).toBe(caret)
    expect(lastLine()?.classList.contains('wb-para-tab-line')).toBe(true)
    expect(lastLine()?.querySelector('.wb-para-tab')).toBeNull()
  })

  it.each(['中文', 'English'])(
    'preserves the optional imported prefix while editing %s (#233, #356)',
    (text) => {
      for (const prefix of ['', '\u200b']) {
        for (const count of [1, 2]) {
          const source = prefix + '\t'.repeat(count) + text
          const view = mountEditor(source)
          const firstLine = () => view.contentDOM.firstElementChild
          expect(firstLine()?.classList.contains('wb-para-tab-line')).toBe(true)
          expect(view.contentDOM.querySelectorAll('.wb-para-tab')).toHaveLength(0)
          view.dispatch({ selection: { anchor: source.length } })
          keydownOn(view.contentDOM, 'Tab', { shiftKey: true })
          expect(view.state.doc.toString()).toBe(prefix + '\t'.repeat(count - 1) + text)
          expect(firstLine()?.classList.contains('wb-para-tab-line')).toBe(count > 1)
          keydownOn(view.contentDOM, 'z', { metaKey: true })
          expect(view.state.doc.toString()).toBe(source)
          expect(firstLine()?.classList.contains('wb-para-tab-line')).toBe(true)
          keydownOn(view.contentDOM, ']', { metaKey: true })
          expect(view.state.doc.toString()).toBe(prefix + '\t'.repeat(count + 1) + text)
          expect(firstLine()?.classList.contains('wb-para-tab-line')).toBe(true)
          expect(view.contentDOM.querySelectorAll('.wb-para-tab')).toHaveLength(0)
        }
      }
    },
  )

  it('leaves lone zero-width spaces, fenced code and lists alone (#233, #356)', () => {
    const before = '\u200b正文\n\n- \u200b\titem\n\n~~~\n\u200b\tcode\n~~~'
    const view = mountEditor(before)
    expect(view.contentDOM.querySelector('.wb-para-tab')).toBeNull()
    expect(view.contentDOM.querySelector('.wb-para-tab-line')).toBeNull()
    for (const n of [1, 3, 6]) {
      view.dispatch({ selection: { anchor: view.state.doc.line(n).to } })
      keydownOn(view.contentDOM, 'Tab', { shiftKey: true })
      expect(view.state.doc.toString()).toBe(before)
    }
  })

  it.each([
    ['左边', '右边'],
    ['left', 'RIGHT'],
    ['\tleft', 'RIGHT'],
  ])('inserts a single tab between %s and %s only for the Tab command (#235)', (left, right) => {
    const text = left + right
    const view = mountEditor(text)
    view.dispatch({ selection: { anchor: left.length } })
    expect(keydownOn(view.contentDOM, 'Tab').defaultPrevented).toBe(true)
    expect(view.state.doc.toString()).toBe(left + '\t' + right)
    expect(view.state.selection.main.head).toBe(left.length + 1)
    const tab = view.domAtPos(left.length, 1).node.parentElement
    expect(tab?.classList.contains('wb-para-tab')).toBe(true)
    expect(view.contentDOM.querySelectorAll('.wb-para-tab')).toHaveLength(1)
    expect(view.contentDOM.firstElementChild?.classList.contains('wb-para-tab-line')).toBe(
      left.startsWith('\t'),
    )
    keydownOn(view.contentDOM, 'z', { metaKey: true })
    expect(view.state.doc.toString()).toBe(text)
    expect(view.state.selection.main.head).toBe(left.length)
    keydownOn(view.contentDOM, 'Tab')
    deleteCharBackward(view)
    expect(view.state.doc.toString()).toBe(text)
    keydownOn(view.contentDOM, ']', { metaKey: true })
    expect(view.state.doc.toString()).toBe('\t' + text)
  })

  it('limits inline Tab to a single cursor between text in ordinary hybrid paragraphs (#235)', () => {
    for (const [text, expected] of [
      ['a|b', '\tab'],
      ['ab|', '\tab'],
      ['# a|b', '\t# ab'],
      ['- a|b', '  - ab'],
      ['> a|b', '> \tab'],
      ['~~~\na|b\n~~~', '~~~\n\tab\n~~~'],
      ['    a|b', '\t    ab'],
      ['`a|b`', '\t`ab`'],
    ]) {
      const view = mountEditor(text.replace('|', ''), {
        mode: text === 'a|b' ? 'source' : 'hybrid',
      })
      view.dispatch({ selection: { anchor: text.indexOf('|') } })
      keydownOn(view.contentDOM, 'Tab')
      expect(view.state.doc.toString()).toBe(expected)
    }
    const loaded = mountEditor('left\tRIGHT')
    expect(loaded.contentDOM.querySelector('.wb-para-tab')?.textContent).toBe('\t')
    reconfigureIndent(loaded, 4)
    expect(loaded.contentDOM.querySelector('.wb-para-tab')).toBeNull()
    const spaces = mountEditor('ab', { initialTabSize: '4' })
    spaces.dispatch({ selection: { anchor: 1 } })
    keydownOn(spaces.contentDOM, 'Tab')
    expect(spaces.state.doc.toString()).toBe('    ab')
    const multi = mountEditor('abc')
    multi.dispatch({
      selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(2)]),
    })
    keydownOn(multi.contentDOM, 'Tab')
    expect(multi.state.doc.toString()).toBe('\tabc')
    const range = mountEditor('abc')
    range.dispatch({ selection: { anchor: 1, head: 2 } })
    keydownOn(range.contentDOM, 'Tab')
    expect(range.state.doc.toString()).toBe('\tabc')
  })

  it('supports 1-step arrow crossing, 1-step Backspace deletion, multi-line mixed undo, and guards in "tab" mode (Issue #191)', () => {
    const view = mountEditor('中文首行缩进', { mode: 'hybrid', initialTabSize: 'tab' })
    view.dispatch({ selection: { anchor: 0 } })

    expect(keydownOn(view.contentDOM, 'Tab').defaultPrevented).toBe(true)
    expect(view.state.doc.toString()).toBe('\t中文首行缩进')
    expect(view.state.selection.main.head).toBe(1)

    // Left / Right cross the single \t in 1 step each.
    cursorCharLeft(view)
    expect(view.state.selection.main.head).toBe(0)
    cursorCharRight(view)
    expect(view.state.selection.main.head).toBe(1)

    // Backspace deletes the single \t in 1 step.
    deleteCharBackward(view)
    expect(view.state.doc.toString()).toBe('中文首行缩进')
    expect(view.state.selection.main.head).toBe(0)

    // Multi-line selection across prose + list + blockquote indents context-aware and reverts in 1 undo.
    const mixed = '正文段\n\n- 列表项\n\n> 引用段'
    const mixedView = mountEditor(mixed, { mode: 'hybrid', initialTabSize: 'tab' })
    mixedView.dispatch({ selection: EditorSelection.range(0, mixedView.state.doc.length) })
    expect(keydownOn(mixedView.contentDOM, 'Tab').defaultPrevented).toBe(true)
    expect(mixedView.state.doc.toString()).toBe('\t正文段\n\t\n  - 列表项\n\t\n> \t引用段')
    expect(keydownOn(mixedView.contentDOM, 'z', { metaKey: true }).defaultPrevented).toBe(true)
    expect(mixedView.state.doc.toString()).toBe(mixed)

    // Zero-indent Shift-Tab consumes event without modifying text; legacy 2-space line dedents gracefully.
    const legacyView = mountEditor('  legacy\nplain', { mode: 'hybrid', initialTabSize: 'tab' })
    legacyView.dispatch({ selection: { anchor: 2 } })
    expect(keydownOn(legacyView.contentDOM, 'Tab', { shiftKey: true }).defaultPrevented).toBe(true)
    expect(legacyView.state.doc.toString()).toBe('legacy\nplain')
    legacyView.dispatch({ selection: { anchor: legacyView.state.doc.line(2).from } })
    expect(keydownOn(legacyView.contentDOM, 'Tab', { shiftKey: true }).defaultPrevented).toBe(true)
    expect(legacyView.state.doc.toString()).toBe('legacy\nplain')

    // IME composing and readOnly guards hold in "tab" mode.
    Object.defineProperty(view, 'composing', { configurable: true, get: () => true })
    keydownOn(view.contentDOM, 'Tab')
    expect(view.state.doc.toString()).toBe('中文首行缩进')

    const roView = mountEditor('\treadonly', {
      mode: 'hybrid',
      readOnly: true,
      initialTabSize: 'tab',
    })
    roView.dispatch({ selection: { anchor: 1 } })
    keydownOn(roView.contentDOM, 'Tab')
    keydownOn(roView.contentDOM, 'Tab', { shiftKey: true })
    expect(roView.state.doc.toString()).toBe('\treadonly')
  })

  it('exempts leading \\t from IndentedCode while preserving 4-space CodeBlock and emits wb-para-tab-line line decorations in hybrid mode (Issue #191, #356)', () => {
    const doc = [
      '\t中文段落',
      '',
      '\t\t双缩进段落',
      '',
      '\t',
      '',
      '> \t引用缩进段落',
      '',
      '    const indentedCode = 4',
      '',
      '```ts',
      '\tconst fencedCode = 1',
      '```',
      '',
      '  - foo',
      '',
      '\tbar',
      '',
      '> \t',
    ].join('\n')

    const view = mountEditor(doc, { mode: 'hybrid', initialTabSize: 'tab' })
    // Place caret inside the first indented paragraph to confirm wb-para-tab-line stays active while typing.
    view.dispatch({ selection: { anchor: 2 } })

    const tree = syntaxTree(view.state)
    const nodeNamesAt = (lineNum: number): string[] => {
      const l = view.state.doc.line(lineNum)
      const names: string[] = []
      let p = l.from
      while (p < l.to && (l.text[p - l.from] === ' ' || l.text[p - l.from] === '\t')) p++
      for (let cur = tree.resolveInner(p, 1); cur; cur = cur.parent!) {
        names.push(cur.name)
      }
      return names
    }

    // Leading \t lines are Paragraphs (NOT CodeBlock); 4-space line remains CodeBlock.
    expect(nodeNamesAt(1)).toContain('Paragraph')
    expect(nodeNamesAt(1)).not.toContain('CodeBlock')
    expect(nodeNamesAt(3)).toContain('Paragraph')
    expect(nodeNamesAt(3)).not.toContain('CodeBlock')
    expect(nodeNamesAt(7)).toContain('Blockquote')
    expect(nodeNamesAt(7)).not.toContain('CodeBlock')
    expect(nodeNamesAt(9)).toContain('CodeBlock')

    const decos = computeHybridDecorations(view.state, [{ from: 0, to: view.state.doc.length }])
    const tabMarks = decos.marks.filter((m) => m.class === 'wb-para-tab')
    const tabLines = decos.lines.filter((l) => l.class === 'wb-para-tab-line')

    const l1 = view.state.doc.line(1)
    const l3 = view.state.doc.line(3)
    const l5 = view.state.doc.line(5)
    const l7 = view.state.doc.line(7)
    const l9 = view.state.doc.line(9)
    const l12 = view.state.doc.line(12)
    const l17 = view.state.doc.line(17)
    const l19 = view.state.doc.line(19)

    // Leading \t never creates inline-block wb-para-tab spans (#356).
    expect(tabMarks).toHaveLength(0)
    expect(view.contentDOM.querySelector('.wb-para-tab')).toBeNull()

    // Prose, double-tab prose, blank tab-only prose line, and blockquote prose/blank-tab lines get wb-para-tab-line.
    expect(tabLines).toContainEqual({ from: l1.from, class: 'wb-para-tab-line' })
    expect(tabLines).toContainEqual({ from: l3.from, class: 'wb-para-tab-line' })
    expect(tabLines).toContainEqual({ from: l5.from, class: 'wb-para-tab-line' })
    expect(tabLines).toContainEqual({ from: l7.from, class: 'wb-para-tab-line' })
    expect(tabLines).toContainEqual({ from: l19.from, class: 'wb-para-tab-line' })

    // Blockquote lines keep both wb-quote and wb-para-tab-line merged on the rendered .cm-line DOM node.
    const cmLines = Array.from(view.contentDOM.querySelectorAll<HTMLElement>('.cm-line'))
    expect(cmLines[6]?.classList.contains('wb-quote')).toBe(true)
    expect(cmLines[6]?.classList.contains('wb-para-tab-line')).toBe(true)
    expect(cmLines[18]?.classList.contains('wb-quote')).toBe(true)
    expect(cmLines[18]?.classList.contains('wb-para-tab-line')).toBe(true)

    // 4-space code block, fenced code block tab, and list-item continuation tab do NOT receive wb-para-tab-line.
    expect(tabLines.some((l) => l.from === l9.from)).toBe(false)
    expect(tabLines.some((l) => l.from === l12.from)).toBe(false)
    expect(tabLines.some((l) => l.from === l17.from)).toBe(false)

    // Leading \t paragraphs do NOT get wb-codeblock line class; 4-space code block DOES.
    expect(decos.lines.some((l) => l.from === l1.from && l.class.includes('wb-codeblock'))).toBe(
      false,
    )
    expect(decos.lines.some((l) => l.from === l9.from && l.class.includes('wb-codeblock'))).toBe(
      true,
    )

    // Interop with #190 paragraphGap: pressing Tab on a new EOF paragraph line
    // keeps `.wb-para-gap` on the preceding separator blank line (zero jump)
    // and applies `.wb-para-tab-line` on the tab line without `.wb-para-tab` span.
    const eofView = mountEditor('第一段\n\n\t', { mode: 'hybrid', initialTabSize: 'tab' })
    const eofDecos = computeHybridDecorations(eofView.state, [
      { from: 0, to: eofView.state.doc.length },
    ])
    const gapLine = eofView.state.doc.line(2)
    const tabLine = eofView.state.doc.line(3)
    expect(eofDecos.lines).toContainEqual({ from: gapLine.from, class: 'wb-para-gap' })
    expect(eofDecos.lines).toContainEqual({ from: tabLine.from, class: 'wb-para-tab-line' })
    expect(eofDecos.marks.filter((m) => m.class === 'wb-para-tab')).toHaveLength(0)

    // Verify CSS contracts (line-level 2em tab-size with zero vertical margin/inline-block,
    // inline .wb-para-tab preserved for #235, matching export.css).
    const appStyles = readCombinedAppStyles()
    const exportStyles = readFileSync(join(__dirname, '../export/export.css'), 'utf8')
    const lineRuleMatch = appStyles.match(/\.cm-line\.wb-para-tab-line\s*\{([^}]*)\}/s)
    expect(lineRuleMatch).not.toBeNull()
    expect(lineRuleMatch![1]).toMatch(/tab-size:\s*2em/)
    expect(lineRuleMatch![1]).not.toMatch(/margin|inline-block|transition/)
    expect(appStyles).toMatch(/\.wb-para-tab\s*\{[^}]*tab-size:\s*2em/s)
    expect(appStyles).toMatch(/\.wb-para-tab\s*\{[^}]*min-width:\s*2em/s)
    expect(exportStyles).toMatch(/\.wb-export\s+p\.wb-indent\s*\{[^}]*text-indent:\s*2em/s)
  })

  it('live-reconfigures split MarkdownCard to "tab" mode without recreating views and keeps table Tab priority (Issue #191)', () => {
    __setSettingsForTest({ 'editor.tabSize': '2' })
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
        path: '/docs/real-tab-split.md',
        text: '首行段落\n| A | B |\n| --- | --- |\n| 1 | 2 |',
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

    __setSettingsForTest({ 'editor.tabSize': 'tab' })
    expect(card.view).toBe(leftView)
    expect(card.previewView).toBe(rightView)
    expect(leftView.state.facet(tabIndentSettingFacet)).toBe('tab')
    expect(rightView.state.facet(tabIndentSettingFacet)).toBe('tab')
    expect(leftView.state.tabSize).toBe(4)
    expect(rightView.state.tabSize).toBe(4)

    rightView.dispatch({ selection: { anchor: 0 } })
    expect(keydownOn(rightView.contentDOM, 'Tab').defaultPrevented).toBe(true)
    expect(leftView.state.doc.line(1).text).toBe('\t首行段落')
    expect(rightView.state.doc.line(1).text).toBe('\t首行段落')
    expect(card.undo()).toBe(true)
    expect(leftView.state.doc.line(1).text).toBe('首行段落')

    rightView.dispatch({ selection: { anchor: 2 } })
    keydownOn(rightView.contentDOM, 'Tab')
    expect(leftView.state.doc.line(1).text).toBe('首行\t段落')
    expect(rightView.state.doc.line(1).text).toBe('首行\t段落')
    expect(card.undo()).toBe(true)
    leftView.dispatch({ selection: { anchor: 2 } })
    keydownOn(leftView.contentDOM, 'Tab')
    expect(rightView.state.doc.line(1).text).toBe('\t首行段落')
    expect(card.undo()).toBe(true)

    // Localized Preferences labels for the new 'tab' option.
    expect(t('prefs.editorTabSize.tab')).toBe('制表符 \\t（2 汉字宽，默认）')
    setLocale('en')
    expect(t('prefs.editorTabSize.tab')).toBe('Tab character (2 CJK chars, default)')

    // Table cell Tab priority remains unaffected in "tab" mode.
    rightView.dispatch({ selection: { anchor: 0 } })
    const cells = Array.from(rightView.dom.querySelectorAll<HTMLElement>('.wb-table-cell'))
    expect(cells.length).toBeGreaterThanOrEqual(4)
    const tableTabEv = keydownOn(cells[2], 'Tab')
    expect(tableTabEv.defaultPrevented).toBe(true)
    expect(cells[3].contains(window.getSelection()?.anchorNode ?? null)).toBe(true)
  })
})
