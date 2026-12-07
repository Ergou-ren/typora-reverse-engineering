// @vitest-environment jsdom
// Dispatcher widget-safety: while focus is inside a block widget (a table
// cell), only widget-safe module commands may run — anything acting on CM's
// selection would hit the block boundary instead of the user's text.
import { describe, it, expect, beforeEach } from 'vitest'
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
})
