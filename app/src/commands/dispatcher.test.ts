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

  it('card-scoped bindings run via dispatcher when focus is outside any CM editor', () => {
    registerCommand({
      id: 'test.pdfZoomIn',
      title: 'zoom in',
      scope: 'card:pdf',
      run: () => (ran.push('pdfZoomIn'), true),
    })
    const pdfRoot = document.createElement('div')
    pdfRoot.className = 'wb-pdf-root'
    const pageInput = document.createElement('input')
    pdfRoot.appendChild(pageInput)
    document.body.appendChild(pdfRoot)

    const uninstall = installDispatcher({
      getTable: () => [
        { key: 'Meta-=', command: 'test.pdfZoomIn', scope: 'card:pdf', source: 'module' },
      ],
      getActiveScopes: () => ['card:pdf', 'module:pdf', 'global'],
      getContext: () => ({ editor: null, card: null }),
    })

    keydownOn(pdfRoot, '=', { metaKey: true })
    expect(ran).toEqual(['pdfZoomIn'])

    pdfRoot.remove()
    uninstall()
  })
})
