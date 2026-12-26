// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { history } from '@codemirror/commands'
import { search } from '@codemirror/search'
import {
  buildMenuSpec,
  dispatchMenuCommand,
  menuAcceleratorKeyForCommand,
  syncFocusModeMenuChecked,
} from './menu'
import { setUi } from './shell/uiStore'
import { registerCommand } from './commands/registry'
import {
  initCommandsSync,
  normalizeKey,
  registerModule,
  toAccelerator,
  type BindingTable,
} from './commands'
import { installPlainInputUndoTracker } from './commands/plainInputUndo'
import { platform } from './platform'
import { browserPlatform } from './platform/browser'
import { markdownCommands } from './modules/markdown/commands'
import { createSearchPanel } from './modules/markdown/find'
import { MarkdownCard } from './modules/markdown/card'
import { SearchPanel } from './shell/search/SearchPanel'
import type { CardManager } from './shell/cardManager'
import { setLocale, resetLocaleForTests } from './i18n'

beforeEach(() => {
  resetLocaleForTests()
  setUi({ focusMode: false })
  registerCommand({
    id: 'file.save',
    title: 'Save',
    titleKey: 'cmd.file.save',
    scope: 'global',
    run: () => true,
  })
})

afterEach(() => {
  setUi({ focusMode: false })
})

function findItemByTitle(title: string) {
  const spec = buildMenuSpec()
  for (const sub of spec.submenus) {
    for (const item of sub.items) {
      if (item.kind === 'command' && item.title === title) return item
    }
  }
  return null
}

function findItemById(spec: ReturnType<typeof buildMenuSpec>, id: string) {
  for (const sub of spec.submenus) {
    for (const item of sub.items) {
      if (item.kind === 'command' && item.id === id) return item
    }
  }
  return null
}

describe('buildMenuSpec locales', () => {
  it('submenu + command titles are Chinese in zh', () => {
    setLocale('zh')
    const spec = buildMenuSpec()
    const titles = spec.submenus.map((s) => s.title)
    expect(titles).toContain('文件')
    expect(titles).toContain('编辑')
    expect(titles).toContain('表格')
    expect(findItemByTitle('保存')).not.toBeNull()
  })

  it('submenu + command titles are English in en', () => {
    setLocale('en')
    const spec = buildMenuSpec()
    const titles = spec.submenus.map((s) => s.title)
    expect(titles).toContain('File')
    expect(titles).toContain('Edit')
    expect(findItemByTitle('Save')).not.toBeNull()
  })

  it('predefined items carry localized titles', () => {
    setLocale('zh')
    const spec = buildMenuSpec()
    const edit = spec.submenus.find((s) => s.title === '编辑')
    const copy = edit?.items.find((i) => i.kind === 'predefined' && i.name === 'copy')
    expect(copy && 'title' in copy ? copy.title : null).toBe('拷贝')
  })
})

describe('scope-aware menu accelerators', () => {
  const table: BindingTable = [
    { key: 'Meta-s', command: 'file.save', scope: 'global', source: 'core' },
    { key: 'Shift-Meta-s', command: 'file.saveAs', scope: 'global', source: 'core' },
    { key: 'Meta-z', command: 'editor.undo', scope: 'module:markdown', source: 'module' },
    { key: 'Shift-Meta-s', command: 'pdf.annotationSave', scope: 'card:pdf', source: 'user' },
  ]

  it('keeps global accelerators in global and markdown scopes, suppresses when overridden by card:pdf', () => {
    expect(menuAcceleratorKeyForCommand(table, 'file.saveAs', ['global'])).toBe('Shift-Meta-s')
    expect(
      menuAcceleratorKeyForCommand(table, 'file.saveAs', [
        'card:markdown',
        'module:markdown',
        'global',
      ]),
    ).toBe('Shift-Meta-s')
    expect(
      menuAcceleratorKeyForCommand(table, 'file.saveAs', ['card:pdf', 'module:pdf', 'global']),
    ).toBeNull()

    // Non-conflicting global binding stays active in every scope.
    expect(menuAcceleratorKeyForCommand(table, 'file.save', ['global'])).toBe('Meta-s')
    expect(
      menuAcceleratorKeyForCommand(table, 'file.save', [
        'card:markdown',
        'module:markdown',
        'global',
      ]),
    ).toBe('Meta-s')
    expect(
      menuAcceleratorKeyForCommand(table, 'file.save', ['card:pdf', 'module:pdf', 'global']),
    ).toBe('Meta-s')

    // Scoped menu command keeps accelerator in its active scope and drops it outside.
    expect(
      menuAcceleratorKeyForCommand(table, 'editor.undo', [
        'card:markdown',
        'module:markdown',
        'global',
      ]),
    ).toBe('Meta-z')
    expect(
      menuAcceleratorKeyForCommand(table, 'editor.undo', ['card:pdf', 'module:pdf', 'global']),
    ).toBeNull()

    // Unbound command yields null.
    expect(menuAcceleratorKeyForCommand(table, 'file.unknown', ['global'])).toBeNull()
  })

  it('omits file.saveAs accelerator in buildMenuSpec under PDF scopes when overridden, keeps it in Markdown and global', () => {
    registerCommand({
      id: 'file.saveAs',
      title: 'Save As…',
      titleKey: 'cmd.file.saveAs',
      scope: 'global',
      run: () => true,
    })
    registerModule(
      [
        {
          id: 'pdf.annotationSave',
          title: 'PDF: Save Annotation',
          scope: 'card:pdf',
          run: () => true,
        },
      ],
      [{ key: 'Mod-Shift-s', command: 'pdf.annotationSave', scope: 'card:pdf' }],
    )
    const uninstall = initCommandsSync(() => ({ editor: null, card: null }))
    try {
      const saveAcc = toAccelerator(normalizeKey('Mod-s', platform.os))
      const saveAsAcc = toAccelerator(normalizeKey('Mod-Shift-s', platform.os))
      expect(saveAcc).not.toBeNull()
      expect(saveAsAcc).not.toBeNull()

      const pdfSpec = buildMenuSpec(['card:pdf', 'module:pdf', 'global'])
      expect(findItemById(pdfSpec, 'file.saveAs')?.accelerator).toBeNull()
      expect(findItemById(pdfSpec, 'file.save')?.accelerator).toBe(saveAcc)

      const mdSpec = buildMenuSpec(['card:markdown', 'module:markdown', 'global'])
      expect(findItemById(mdSpec, 'file.saveAs')?.accelerator).toBe(saveAsAcc)
      expect(findItemById(mdSpec, 'file.save')?.accelerator).toBe(saveAcc)

      const globalSpec = buildMenuSpec(['global'])
      expect(findItemById(globalSpec, 'file.saveAs')?.accelerator).toBe(saveAsAcc)
    } finally {
      uninstall()
    }
  })
})

describe('format menu (ADR 0012 §2.2)', () => {
  it('lists 高亮 / 上标 / 下标 with their default accelerators', () => {
    const md = markdownCommands({ getMode: () => 'hybrid', onToggleMode: () => {} })
    registerModule(md.commands, md.bindings)
    const uninstall = initCommandsSync(() => ({ editor: null, card: null }))
    try {
      setLocale('zh')
      const spec = buildMenuSpec(['card:markdown', 'module:markdown', 'global'])
      const format = spec.submenus.find((s) => s.title === '格式')
      expect(format).toBeDefined()
      expect(format?.items.map((i) => (i.kind === 'command' ? i.id : i.kind))).toEqual([
        'editor.toggleBold',
        'editor.toggleItalic',
        'editor.toggleHighlight',
        'editor.toggleSuperscript',
        'editor.toggleSubscript',
      ])
      expect(findItemByTitle('加粗')).not.toBeNull()
      expect(findItemByTitle('斜体')).not.toBeNull()
      expect(findItemByTitle('高亮')).not.toBeNull()
      expect(findItemByTitle('上标')).not.toBeNull()
      expect(findItemByTitle('下标')).not.toBeNull()
      for (const id of [
        'editor.toggleBold',
        'editor.toggleItalic',
        'editor.toggleHighlight',
        'editor.toggleSuperscript',
        'editor.toggleSubscript',
      ]) {
        expect(findItemById(spec, id)?.accelerator).not.toBeNull()
      }

      setLocale('en')
      expect(findItemByTitle('Bold')).not.toBeNull()
      expect(findItemByTitle('Italic')).not.toBeNull()
      expect(findItemByTitle('Highlight')).not.toBeNull()
      expect(findItemByTitle('Superscript')).not.toBeNull()
      expect(findItemByTitle('Subscript')).not.toBeNull()
    } finally {
      uninstall()
    }
  })

  it('places app.checkForUpdates in the app submenu without a hardcoded accelerator (ADR 0014)', () => {
    registerCommand({
      id: 'app.checkForUpdates',
      title: 'Check for Updates…',
      titleKey: 'cmd.app.checkForUpdates',
      scope: 'global',
      run: () => true,
    })
    setLocale('zh')
    const zhSpec = buildMenuSpec(['global'])
    const zhItem = findItemById(zhSpec, 'app.checkForUpdates')
    expect(zhItem?.title).toBe('检查更新…')
    expect(zhItem?.accelerator).toBeNull()

    setLocale('en')
    const enSpec = buildMenuSpec(['global'])
    const enItem = findItemById(enSpec, 'app.checkForUpdates')
    expect(enItem?.title).toBe('Check for Updates…')
    expect(enItem?.accelerator).toBeNull()
  })
})

describe('focus mode menu checkmark state (Issue #63)', () => {
  it('reflects uiStore.focusMode in buildMenuSpec checked flag and omits checked on regular items', () => {
    setUi({ focusMode: false })
    const offSpec = buildMenuSpec(['global'])
    expect(findItemById(offSpec, 'view.focusMode')?.checked).toBe(false)
    expect(findItemById(offSpec, 'view.toggleSidebar')?.checked).toBeUndefined()

    setUi({ focusMode: true })
    const onSpec = buildMenuSpec(['global'])
    expect(findItemById(onSpec, 'view.focusMode')?.checked).toBe(true)
    expect(findItemById(onSpec, 'view.toggleSidebar')?.checked).toBeUndefined()
  })

  it('syncFocusModeMenuChecked updates only when focusMode changes and stops on unsubscribe', () => {
    setUi({ focusMode: false, sidebarOpen: true, toast: null })
    const setMenuItemChecked = vi.fn(async () => {})
    const unsub = syncFocusModeMenuChecked({ setMenuItemChecked })
    try {
      // Unrelated UI updates must not touch the native menu.
      setUi({ toast: 'hello' })
      setUi({ sidebarOpen: false })
      setUi({ treeVersion: 1 })
      expect(setMenuItemChecked).not.toHaveBeenCalled()

      // Entering and exiting focus mode syncs exact boolean state.
      setUi({ focusMode: true })
      expect(setMenuItemChecked).toHaveBeenCalledTimes(1)
      expect(setMenuItemChecked).toHaveBeenNthCalledWith(1, 'view.focusMode', true)

      // Unrelated updates while in focus mode stay silent.
      setUi({ toast: 'still in focus mode' })
      expect(setMenuItemChecked).toHaveBeenCalledTimes(1)

      setUi({ focusMode: false })
      expect(setMenuItemChecked).toHaveBeenCalledTimes(2)
      expect(setMenuItemChecked).toHaveBeenNthCalledWith(2, 'view.focusMode', false)
    } finally {
      unsub()
    }

    // No further calls after unsubscribe.
    setUi({ focusMode: true })
    expect(setMenuItemChecked).toHaveBeenCalledTimes(2)
  })
})

function simulateInputEdit(
  el: HTMLInputElement | HTMLTextAreaElement,
  nextValue: string,
  inputType = 'insertText',
): void {
  el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType }))
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (setter) setter.call(el, nextValue)
  else el.value = nextValue
  try {
    el.setSelectionRange(nextValue.length, nextValue.length)
  } catch {
    // ignore
  }
  el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType }))
}

describe('focus-aware menu command routing (Issue #223)', () => {
  const MD_SCOPES = ['card:markdown', 'module:markdown', 'global'] as const

  beforeEach(() => {
    const md = markdownCommands({ getMode: () => 'hybrid', onToggleMode: () => {} })
    registerModule(md.commands, md.bindings)
  })

  it.each(['read-only', 'composing'])(
    'keeps formatting commands out of a %s editor',
    async (mode) => {
      const view = new EditorView({
        parent: document.body,
        doc: '正文',
        selection: { anchor: 2 },
        extensions: [EditorState.readOnly.of(mode === 'read-only')],
      })
      try {
        view.focus()
        if (mode === 'composing') {
          view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
          const { node } = view.domAtPos(2)
          node.textContent += 'zh'
          window.getSelection()!.collapse(node, 4)
          view.contentDOM.dispatchEvent(
            new InputEvent('input', {
              bubbles: true,
              isComposing: true,
              inputType: 'insertCompositionText',
              data: 'zh',
            }),
          )
          await Promise.resolve()
          expect(view.composing).toBe(true)
        }
        const before = view.state.doc.toString()
        for (const id of ['editor.toggleBold', 'editor.toggleItalic']) {
          expect(dispatchMenuCommand(id, { editor: view, card: null, scopes: MD_SCOPES })).toBe(
            false,
          )
        }
        expect(view.state.doc.toString()).toBe(before)
      } finally {
        view.destroy()
      }
    },
  )

  it('routes Undo/Redo in Document Find & Replace inputs only to that input, preserving Markdown doc/selection/dirty, then undoes Markdown once after returning focus', () => {
    const uninstallTracker = installPlainInputUndoTracker()
    const host = document.createElement('div')
    document.body.appendChild(host)
    let dirty = false
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: 'Hello world',
        extensions: [
          history(),
          search({ createPanel: createSearchPanel }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) dirty = u.state.doc.toString() !== 'Hello world'
          }),
        ],
      }),
    })

    try {
      // 1. Edit Markdown body and verify dirty state.
      view.dispatch({
        changes: { from: 11, insert: ' EchoCheck' },
        selection: { anchor: 21 },
      })
      expect(view.state.doc.toString()).toBe('Hello world EchoCheck')
      expect(dirty).toBe(true)

      // 2. Open Document Find + Replace panel (mounted inside `.cm-editor` `.cm-panels`).
      expect(
        dispatchMenuCommand('find.replace', {
          editor: view,
          card: null,
          scopes: MD_SCOPES,
          activeElement: view.contentDOM,
        }),
      ).toBe(true)
      const inputs = host.querySelectorAll<HTMLInputElement>('input.wb-search-input')
      expect(inputs.length).toBe(2)
      const [findInput, replaceInput] = [inputs[0]!, inputs[1]!]
      findInput.focus()
      expect(document.activeElement).toBe(findInput)

      // 3. Type into Document Find input, then Undo via native menu path.
      simulateInputEdit(findInput, 'OtherQuery')
      expect(findInput.value).toBe('OtherQuery')

      expect(
        dispatchMenuCommand('editor.undo', {
          editor: view,
          card: null,
          scopes: MD_SCOPES,
          activeElement: findInput,
        }),
      ).toBe(true)
      expect(findInput.value).toBe('')
      expect(view.state.doc.toString()).toBe('Hello world EchoCheck')
      expect(view.state.selection.main.head).toBe(21)
      expect(dirty).toBe(true)

      // 4. Extra Undo when Find input history is empty must be a safe no-op (never touch Markdown).
      expect(
        dispatchMenuCommand('editor.undo', {
          editor: view,
          card: null,
          scopes: MD_SCOPES,
          activeElement: findInput,
        }),
      ).toBe(false)
      expect(findInput.value).toBe('')
      expect(view.state.doc.toString()).toBe('Hello world EchoCheck')
      expect(view.state.selection.main.head).toBe(21)
      expect(dirty).toBe(true)

      // 5. Redo restores Find input only.
      expect(
        dispatchMenuCommand('editor.redo', {
          editor: view,
          card: null,
          scopes: MD_SCOPES,
          activeElement: findInput,
        }),
      ).toBe(true)
      expect(findInput.value).toBe('OtherQuery')
      expect(view.state.doc.toString()).toBe('Hello world EchoCheck')

      // 6. Replace input keeps its own isolated history separate from Find input and Markdown.
      replaceInput.focus()
      simulateInputEdit(replaceInput, 'Replacement')
      expect(
        dispatchMenuCommand('editor.undo', {
          editor: view,
          card: null,
          scopes: MD_SCOPES,
          activeElement: replaceInput,
        }),
      ).toBe(true)
      expect(replaceInput.value).toBe('')
      expect(findInput.value).toBe('OtherQuery')
      expect(view.state.doc.toString()).toBe('Hello world EchoCheck')
      expect(dirty).toBe(true)

      // 7. Non-global document-mutation menu commands are blocked in plain inputs,
      // while global commands still run.
      expect(
        dispatchMenuCommand('editor.toggleHighlight', {
          editor: view,
          card: null,
          scopes: MD_SCOPES,
          activeElement: findInput,
        }),
      ).toBe(false)
      expect(view.state.doc.toString()).toBe('Hello world EchoCheck')
      expect(
        dispatchMenuCommand('file.save', {
          editor: view,
          card: null,
          scopes: MD_SCOPES,
          activeElement: findInput,
        }),
      ).toBe(true)

      // 8. Return focus to Markdown body: Undo reverts the body edit cleanly once.
      view.focus()
      expect(
        dispatchMenuCommand('editor.undo', {
          editor: view,
          card: null,
          scopes: MD_SCOPES,
          activeElement: view.contentDOM,
        }),
      ).toBe(true)
      expect(view.state.doc.toString()).toBe('Hello world')
      expect(dirty).toBe(false)
    } finally {
      view.destroy()
      host.remove()
      uninstallTracker()
    }
  })

  it('routes Undo/Redo in React-controlled Workspace Global Search <SearchPanel> without touching Markdown body', () => {
    const uninstallTracker = installPlainInputUndoTracker()
    const editorHost = document.createElement('div')
    const panelHost = document.createElement('div')
    document.body.append(editorHost, panelHost)

    const view = new EditorView({
      parent: editorHost,
      state: EditorState.create({
        doc: 'Original line',
        extensions: [history()],
      }),
    })
    view.dispatch({ changes: { from: 13, insert: ' EchoCheck' } })
    expect(view.state.doc.toString()).toBe('Original line EchoCheck')

    const stubManager = {
      cards: [],
      focused: null,
      openFile: vi.fn(),
    } as unknown as CardManager
    const root = createRoot(panelHost)
    try {
      act(() => {
        root.render(createElement(SearchPanel, { manager: stubManager }))
      })
      const searchInput = panelHost.querySelector<HTMLInputElement>('input.wb-searchinput')
      expect(searchInput).not.toBeNull()
      searchInput!.focus()
      for (const id of ['editor.toggleBold', 'editor.toggleItalic']) {
        expect(
          dispatchMenuCommand(id, {
            editor: view,
            card: null,
            scopes: MD_SCOPES,
            activeElement: searchInput,
          }),
        ).toBe(false)
      }
      expect(view.state.doc.toString()).toBe('Original line EchoCheck')

      // Empty history undo must be a no-op and leave Markdown untouched.
      act(() => {
        expect(
          dispatchMenuCommand('editor.undo', {
            editor: view,
            card: null,
            scopes: MD_SCOPES,
            activeElement: searchInput,
          }),
        ).toBe(false)
      })
      expect(view.state.doc.toString()).toBe('Original line EchoCheck')

      // Typing into React controlled input updates React state; Undo reverts input only.
      act(() => {
        simulateInputEdit(searchInput!, 'EchoCheck')
      })
      expect(searchInput!.value).toBe('EchoCheck')

      act(() => {
        expect(
          dispatchMenuCommand('editor.undo', {
            editor: view,
            card: null,
            scopes: MD_SCOPES,
            activeElement: searchInput,
          }),
        ).toBe(true)
      })
      expect(searchInput!.value).toBe('')
      expect(view.state.doc.toString()).toBe('Original line EchoCheck')

      // Redo restores the controlled React input value.
      act(() => {
        expect(
          dispatchMenuCommand('editor.redo', {
            editor: view,
            card: null,
            scopes: MD_SCOPES,
            activeElement: searchInput,
          }),
        ).toBe(true)
      })
      expect(searchInput!.value).toBe('EchoCheck')
      expect(view.state.doc.toString()).toBe('Original line EchoCheck')

      // Returning focus to Markdown undoes the document edit cleanly once.
      view.focus()
      expect(
        dispatchMenuCommand('editor.undo', {
          editor: view,
          card: null,
          scopes: MD_SCOPES,
          activeElement: view.contentDOM,
        }),
      ).toBe(true)
      expect(view.state.doc.toString()).toBe('Original line')
    } finally {
      act(() => {
        root.unmount()
      })
      view.destroy()
      editorHost.remove()
      panelHost.remove()
      uninstallTracker()
    }
  })

  it('undoes IME composition in a plain input in a single step without affecting Markdown', () => {
    const uninstallTracker = installPlainInputUndoTracker()
    const host = document.createElement('div')
    document.body.appendChild(host)
    const view = new EditorView({
      parent: host,
      state: EditorState.create({ doc: 'Base', extensions: [history()] }),
    })
    view.dispatch({ changes: { from: 4, insert: ' Edited' } })

    const input = document.createElement('input')
    host.appendChild(input)
    try {
      input.focus()
      input.dispatchEvent(new Event('compositionstart', { bubbles: true }))
      input.value = 'zhong'
      input.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          inputType: 'insertCompositionText',
          isComposing: true,
        }),
      )
      input.value = '中文'
      input.dispatchEvent(new Event('compositionend', { bubbles: true }))

      expect(
        dispatchMenuCommand('editor.undo', {
          editor: view,
          card: null,
          scopes: MD_SCOPES,
          activeElement: input,
        }),
      ).toBe(true)
      expect(input.value).toBe('')
      expect(view.state.doc.toString()).toBe('Base Edited')
    } finally {
      view.destroy()
      host.remove()
      uninstallTracker()
    }
  })

  it('keeps Markdown table cell Undo/Redo and non-widgetSafe guard intact (Issue #12 / #133)', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: '| A | B |\n| - | - |\n| 1 | 2 |\n',
        extensions: [history()],
      }),
    })

    const attachFocusedCell = () => {
      const wrap = document.createElement('div')
      wrap.className = 'wb-table'
      ;(wrap as unknown as { _wbLive: Record<string, unknown> })._wbLive = {}
      const cell = document.createElement('td')
      cell.className = 'wb-table-cell'
      cell.setAttribute('contenteditable', 'plaintext-only')
      cell.dataset.row = '1'
      cell.dataset.col = '0'
      cell.tabIndex = 0
      wrap.appendChild(cell)
      view.contentDOM.appendChild(wrap)
      cell.focus()
      return cell
    }

    try {
      view.dispatch({ changes: { from: 22, to: 23, insert: '9' } })
      expect(view.state.doc.toString()).toContain('| 9 | 2 |')

      // Simulate a nested `.wb-table-cell` inside `.cm-content` holding focus.
      let cell = attachFocusedCell()
      expect(document.activeElement).toBe(cell)

      // widgetSafe editor.undo MUST still run against CM6 doc.
      expect(
        dispatchMenuCommand('editor.undo', {
          editor: view,
          card: null,
          scopes: MD_SCOPES,
          activeElement: cell,
        }),
      ).toBe(true)
      expect(view.state.doc.toString()).toContain('| 1 | 2 |')

      // Re-attach simulated cell after CM6 doc reconciliation and verify Redo + guard.
      cell = attachFocusedCell()
      expect(
        dispatchMenuCommand('editor.redo', {
          editor: view,
          card: null,
          scopes: MD_SCOPES,
          activeElement: cell,
        }),
      ).toBe(true)
      expect(view.state.doc.toString()).toContain('| 9 | 2 |')

      cell = attachFocusedCell()
      // Non-widgetSafe format command remains blocked in table cell.
      expect(
        dispatchMenuCommand('editor.toggleHighlight', {
          editor: view,
          card: null,
          scopes: MD_SCOPES,
          activeElement: cell,
        }),
      ).toBe(false)
    } finally {
      view.destroy()
      host.remove()
    }
  })

  it('keeps Split-View left/right pane shared Undo/Redo intact (ADR 0015)', () => {
    if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
      Range.prototype.getClientRects = () =>
        ({
          length: 0,
          item: () => null,
          [Symbol.iterator]: function* () {},
        }) as unknown as DOMRectList
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    const card = new MarkdownCard(
      { platform: browserPlatform, notify: () => {} },
      { path: '/docs/split-undo.md', text: 'Line 1\n' },
    )
    card.mount(host)
    try {
      card.setMode('split')
      const rightView = card.previewView!
      expect(rightView).not.toBeNull()

      // Edit in left source pane.
      card.view.dispatch({ changes: { from: 7, insert: 'FromLeft' } })
      expect(card.view.state.doc.toString()).toBe('Line 1\nFromLeft')
      expect(rightView.state.doc.toString()).toBe('Line 1\nFromLeft')

      // Focus right preview pane (.cm-content) and run menu Undo/Redo.
      rightView.focus()
      expect(
        dispatchMenuCommand('editor.undo', {
          editor: card.activeEditor(),
          card,
          scopes: MD_SCOPES,
          activeElement: rightView.contentDOM,
        }),
      ).toBe(true)
      expect(card.view.state.doc.toString()).toBe('Line 1\n')
      expect(rightView.state.doc.toString()).toBe('Line 1\n')

      expect(
        dispatchMenuCommand('editor.redo', {
          editor: card.activeEditor(),
          card,
          scopes: MD_SCOPES,
          activeElement: rightView.contentDOM,
        }),
      ).toBe(true)
      expect(card.view.state.doc.toString()).toBe('Line 1\nFromLeft')
      expect(rightView.state.doc.toString()).toBe('Line 1\nFromLeft')
    } finally {
      card.dispose()
      host.remove()
    }
  })
})
