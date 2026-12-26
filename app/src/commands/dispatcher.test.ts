// @vitest-environment jsdom
// Dispatcher widget-safety: while focus is inside a block widget (a table
// cell), only widget-safe module commands may run — anything acting on CM's
// selection would hit the block boundary instead of the user's text.
import { describe, it, expect, beforeEach } from 'vitest'
import { EditorView } from '@codemirror/view'
import { history, undo } from '@codemirror/commands'
import { registerShellCommands } from '../shell/shellCommands'
import { coreDefaultBindings } from './defaults'
import { installDispatcher } from './dispatcher'
import { registerCommand } from './registry'
import type { Binding } from './types'

function setupDom() {
  document.body.innerHTML =
    '<div class="cm-editor"><div class="cm-content" contenteditable="true">' +
    '<div class="cm-line">text</div>' +
    '<div class="wb-table"><table class="wb-table-grid"><tr>' +
    '<td class="wb-table-cell" contenteditable="plaintext-only">cell</td>' +
    '</tr></table></div></div></div>'
  return {
    cell: document.querySelector('.wb-table-cell') as HTMLElement,
    line: document.querySelector('.cm-line') as HTMLElement,
  }
}

function keydownOn(target: HTMLElement, key: string, mods: Partial<KeyboardEventInit> = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods })
  target.dispatchEvent(event)
  return event
}

describe('dispatcher widget safety', () => {
  const ran: string[] = []
  beforeEach(() => {
    ran.length = 0
    registerCommand({
      id: 'test.unsafeModule',
      title: 'unsafe',
      scope: 'module:markdown',
      run: () => (ran.push('unsafe'), true),
    })
    registerCommand({
      id: 'test.safeModule',
      title: 'safe',
      scope: 'module:markdown',
      widgetSafe: true,
      run: () => (ran.push('safe'), true),
    })
    registerCommand({
      id: 'test.globalCmd',
      title: 'global',
      scope: 'global',
      run: () => (ran.push('global'), true),
    })
  })

  function install() {
    const bindings: Binding[] = [
      { key: 'F5', command: 'test.unsafeModule', scope: 'module:markdown' },
      { key: 'F6', command: 'test.safeModule', scope: 'module:markdown' },
      { key: 'F7', command: 'test.globalCmd' },
    ]
    return installDispatcher({
      getTable: () =>
        bindings.map((b) => ({
          key: b.key,
          command: b.command,
          scope: b.scope ?? ('global' as const),
          source: 'core' as const,
        })),
      getActiveScopes: () => ['global', 'module:markdown'],
      getContext: () => ({ editor: null, card: null }),
    })
  }

  it('a non-widget-safe module binding does not run from a cell', () => {
    const { cell } = setupDom()
    const uninstall = install()
    keydownOn(cell, 'F5')
    expect(ran).toEqual([])
    uninstall()
  })
  it('a widget-safe module binding runs from a cell', () => {
    const { cell } = setupDom()
    const uninstall = install()
    keydownOn(cell, 'F6')
    expect(ran).toEqual(['safe'])
    uninstall()
  })
  it('global commands run from a cell too', () => {
    const { cell } = setupDom()
    const uninstall = install()
    keydownOn(cell, 'F7')
    expect(ran).toEqual(['global'])
    uninstall()
  })
  it('module bindings never run via dispatcher in the plain text flow', () => {
    const { line } = setupDom()
    const uninstall = install()
    // CM's keymap owns module keys in the text flow — dispatcher must not.
    keydownOn(line, 'F6')
    expect(ran).toEqual([])
    uninstall()
  })

  it('card-scoped bindings run via dispatcher inside a focused non-CM card, not from sidebar/search inputs', () => {
    registerCommand({
      id: 'test.pdfZoomIn',
      title: 'zoom in',
      scope: 'card:pdf',
      run: () => (ran.push('pdfZoomIn'), true),
    })
    registerCommand({
      id: 'test.moveLineUp',
      title: 'move line up',
      scope: 'module:markdown',
      run: () => (ran.push('moveLineUp'), true),
    })

    const focusedCard = document.createElement('div')
    focusedCard.className = 'wb-card focused'
    const pdfRoot = document.createElement('div')
    pdfRoot.className = 'wb-pdf-root'
    focusedCard.appendChild(pdfRoot)

    const unfocusedCard = document.createElement('div')
    unfocusedCard.className = 'wb-card'
    const otherPdfRoot = document.createElement('div')
    otherPdfRoot.className = 'wb-pdf-root'
    unfocusedCard.appendChild(otherPdfRoot)

    const sidebar = document.createElement('div')
    sidebar.className = 'wb-sidebar'
    const searchInput = document.createElement('input')
    searchInput.className = 'wb-search-input'
    sidebar.appendChild(searchInput)

    document.body.append(focusedCard, unfocusedCard, sidebar)

    // While a Markdown card is focused and focus sits in the workspace search
    // input, Alt+ArrowUp must NOT reach module:markdown, while global still works.
    let activeScopes: ('global' | 'card:markdown' | 'module:markdown' | 'card:pdf')[] = [
      'card:markdown',
      'module:markdown',
      'global',
    ]
    const uninstall = installDispatcher({
      getTable: () => [
        {
          key: 'Alt-ArrowUp',
          command: 'test.moveLineUp',
          scope: 'module:markdown',
          source: 'module',
        },
        { key: 'Meta-=', command: 'test.pdfZoomIn', scope: 'card:pdf', source: 'module' },
        { key: 'Meta-k', command: 'test.globalCmd', scope: 'global', source: 'core' },
      ],
      getActiveScopes: () => activeScopes,
      getContext: () => ({ editor: null, card: null }),
    })

    keydownOn(searchInput, 'ArrowUp', { altKey: true })
    expect(ran).toEqual([])

    keydownOn(searchInput, 'k', { metaKey: true })
    expect(ran).toEqual(['global'])

    // Inside a focused PDF card, card:pdf bindings run; inside an unfocused card
    // or sidebar input, they do not.
    ran.length = 0
    activeScopes = ['card:pdf', 'global']
    keydownOn(otherPdfRoot, '=', { metaKey: true })
    keydownOn(searchInput, '=', { metaKey: true })
    expect(ran).toEqual([])

    keydownOn(pdfRoot, '=', { metaKey: true })
    expect(ran).toEqual(['pdfZoomIn'])

    focusedCard.remove()
    unfocusedCard.remove()
    sidebar.remove()
    uninstall()
  })

  it('dispatches Meta-Enter inside a focused PDF card textarea to card:pdf commands without intercepting plain Enter', () => {
    let popoverOpen = true
    registerCommand({
      id: 'test.pdfAnnotationSave',
      title: 'save annotation',
      scope: 'card:pdf',
      run: () => {
        if (!popoverOpen) return false
        ran.push('pdfAnnotationSave')
        popoverOpen = false
        return true
      },
    })
    registerCommand({
      id: 'test.pdfPlainEnter',
      title: 'plain enter',
      scope: 'card:pdf',
      run: () => (ran.push('plainEnter'), true),
    })

    const focusedCard = document.createElement('div')
    focusedCard.className = 'wb-card focused'
    const textarea = document.createElement('textarea')
    textarea.className = 'wb-pdf-annot-textarea'
    focusedCard.appendChild(textarea)
    document.body.appendChild(focusedCard)

    const uninstall = installDispatcher({
      getTable: () => [
        {
          key: 'Meta-Enter',
          command: 'test.pdfAnnotationSave',
          scope: 'card:pdf',
          source: 'module',
        },
        {
          key: 'Enter',
          command: 'test.pdfPlainEnter',
          scope: 'card:pdf',
          source: 'module',
        },
      ],
      getActiveScopes: () => ['card:pdf', 'global'],
      getContext: () => ({ editor: null, card: null }),
    })

    // Unmodified Enter stays local to the textarea.
    const plainEv = keydownOn(textarea, 'Enter')
    expect(ran).toEqual([])
    expect(plainEv.defaultPrevented).toBe(false)

    // Meta-Enter reaches card:pdf and prevents default when handled.
    const saveEv = keydownOn(textarea, 'Enter', { metaKey: true })
    expect(ran).toEqual(['pdfAnnotationSave'])
    expect(saveEv.defaultPrevented).toBe(true)

    // When the popover is closed and the command returns false, event is not consumed.
    const idleEv = keydownOn(textarea, 'Enter', { metaKey: true })
    expect(ran).toEqual(['pdfAnnotationSave'])
    expect(idleEv.defaultPrevented).toBe(false)

    focusedCard.remove()
    uninstall()
  })

  it('does not intercept Tab / Shift-Tab on focused card chrome controls or outside the focused card (Issue #133)', () => {
    registerCommand({
      id: 'test.indentMore',
      title: 'indent more',
      scope: 'module:markdown',
      run: () => (ran.push('indentMore'), true),
    })
    registerCommand({
      id: 'test.indentLess',
      title: 'indent less',
      scope: 'module:markdown',
      run: () => (ran.push('indentLess'), true),
    })

    const focusedCard = document.createElement('div')
    focusedCard.className = 'wb-card focused'
    const btn = document.createElement('button')
    btn.className = 'wb-modebtn'
    const select = document.createElement('select')
    const input = document.createElement('input')
    const link = document.createElement('a')
    link.href = '#top'
    const divider = document.createElement('div')
    divider.tabIndex = 0
    focusedCard.append(btn, select, input, link, divider)

    const unfocusedCard = document.createElement('div')
    unfocusedCard.className = 'wb-card'
    const unfocusedDiv = document.createElement('div')
    unfocusedCard.appendChild(unfocusedDiv)

    const sidebar = document.createElement('div')
    sidebar.className = 'wb-sidebar'
    const sidebarBtn = document.createElement('button')
    sidebar.appendChild(sidebarBtn)

    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    const dialogBtn = document.createElement('button')
    dialog.appendChild(dialogBtn)

    document.body.append(focusedCard, unfocusedCard, sidebar, dialog)

    const uninstall = installDispatcher({
      getTable: () => [
        { key: 'Tab', command: 'test.indentMore', scope: 'module:markdown', source: 'module' },
        {
          key: 'Shift-Tab',
          command: 'test.indentLess',
          scope: 'module:markdown',
          source: 'module',
        },
      ],
      getActiveScopes: () => ['card:markdown', 'module:markdown', 'global'],
      getContext: () => ({ editor: null, card: null }),
    })

    try {
      for (const el of [btn, select, input, link, divider, unfocusedDiv, sidebarBtn, dialogBtn]) {
        const tabEv = keydownOn(el, 'Tab')
        const shiftTabEv = keydownOn(el, 'Tab', { shiftKey: true })
        expect(tabEv.defaultPrevented).toBe(false)
        expect(shiftTabEv.defaultPrevented).toBe(false)
      }
      expect(ran).toEqual([])
    } finally {
      focusedCard.remove()
      unfocusedCard.remove()
      sidebar.remove()
      dialog.remove()
      uninstall()
    }
  })

  it('never leaks card/module Undo/Redo shortcuts from plain <input>/<textarea> controls while keeping find.replace and global shortcuts working (Issue #223)', () => {
    registerCommand({
      id: 'editor.undo',
      title: 'undo',
      scope: 'module:markdown',
      widgetSafe: true,
      run: () => (ran.push('editor.undo'), true),
    })
    registerCommand({
      id: 'editor.redo',
      title: 'redo',
      scope: 'module:markdown',
      widgetSafe: true,
      run: () => (ran.push('editor.redo'), true),
    })
    registerCommand({
      id: 'mindmap.undo',
      title: 'mindmap undo',
      scope: 'card:mindmap',
      run: () => (ran.push('mindmap.undo'), true),
    })
    registerCommand({
      id: 'find.replace',
      title: 'find replace',
      scope: 'module:markdown',
      widgetSafe: true,
      run: () => (ran.push('find.replace'), true),
    })

    const mdCard = document.createElement('div')
    mdCard.className = 'wb-card focused'
    const cmEditor = document.createElement('div')
    cmEditor.className = 'cm-editor'
    const cmPanels = document.createElement('div')
    cmPanels.className = 'cm-panels'
    const findInput = document.createElement('input')
    findInput.className = 'wb-search-input'
    cmPanels.appendChild(findInput)
    cmEditor.appendChild(cmPanels)
    mdCard.appendChild(cmEditor)

    const mindmapCard = document.createElement('div')
    mindmapCard.className = 'wb-card focused'
    const nodeInput = document.createElement('input')
    nodeInput.className = 'wb-mindmap-editor'
    mindmapCard.appendChild(nodeInput)

    document.body.append(mdCard, mindmapCard)

    let activeScopes: ('global' | 'card:markdown' | 'module:markdown' | 'card:mindmap')[] = [
      'card:markdown',
      'module:markdown',
      'global',
    ]
    const uninstall = installDispatcher({
      getTable: () => [
        { key: 'Meta-z', command: 'editor.undo', scope: 'module:markdown', source: 'module' },
        { key: 'Shift-Meta-z', command: 'editor.redo', scope: 'module:markdown', source: 'module' },
        { key: 'Meta-Alt-f', command: 'find.replace', scope: 'module:markdown', source: 'module' },
        { key: 'Meta-z', command: 'mindmap.undo', scope: 'card:mindmap', source: 'module' },
        { key: 'Meta-k', command: 'test.globalCmd', scope: 'global', source: 'core' },
      ],
      getActiveScopes: () => activeScopes,
      getContext: () => ({ editor: null, card: null }),
    })

    try {
      // Find input inside .cm-editor: Meta-z / Shift-Meta-z must not invoke editor.undo/redo.
      const undoEv = keydownOn(findInput, 'z', { metaKey: true })
      const redoEv = keydownOn(findInput, 'z', { metaKey: true, shiftKey: true })
      expect(ran).toEqual([])
      expect(undoEv.defaultPrevented).toBe(false)
      expect(redoEv.defaultPrevented).toBe(false)

      // find.replace and global shortcuts still work from Find input.
      const replaceEv = keydownOn(findInput, 'f', { metaKey: true, altKey: true })
      const globalEv = keydownOn(findInput, 'k', { metaKey: true })
      expect(ran).toEqual(['find.replace', 'global'])
      expect(replaceEv.defaultPrevented).toBe(true)
      expect(globalEv.defaultPrevented).toBe(true)

      // MindMap inline input inside focused card: Meta-z must not invoke mindmap.undo.
      ran.length = 0
      activeScopes = ['card:mindmap', 'global']
      const mmUndoEv = keydownOn(nodeInput, 'z', { metaKey: true })
      expect(ran).toEqual([])
      expect(mmUndoEv.defaultPrevented).toBe(false)
    } finally {
      mdCard.remove()
      mindmapCard.remove()
      uninstall()
    }
  })
})

it('returns from workspace search to the same selection and undo history after composition', () => {
  const view = new EditorView({ doc: '原文', parent: document.body, extensions: [history()] })
  const input = document.createElement('input')
  input.className = 'wb-searchinput'
  document.body.append(input)
  const card = { focus: () => view.focus() }
  registerShellCommands({ manager: () => ({ focused: card }) as never, notify: () => {} })
  const binding = coreDefaultBindings.find((b) => b.command === 'search.returnToCard')!
  const dispose = installDispatcher({
    getTable: () => [{ ...binding, scope: 'module:search', source: 'core' }],
    getActiveScopes: () => ['global'],
    getContext: () => ({ card: null, editor: null }),
  })
  try {
    view.dispatch({ changes: { from: 2, insert: '追加' }, selection: { anchor: 4, head: 2 } })
    input.focus()
    keydownOn(input, 'Escape', { isComposing: true })
    expect(document.activeElement).toBe(input)
    expect(keydownOn(input, 'z', { metaKey: true }).defaultPrevented).toBe(false)
    expect(keydownOn(input, 'Escape').defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(view.contentDOM)
    expect(view.state.selection.main).toMatchObject({ anchor: 4, head: 2 })
    expect(view.state.doc.toString()).toBe('原文追加')
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe('原文')
  } finally {
    dispose()
    input.remove()
    view.destroy()
  }
})
