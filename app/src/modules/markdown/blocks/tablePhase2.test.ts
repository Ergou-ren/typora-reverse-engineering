// @vitest-environment jsdom
// Phase 2: cell rendering (rendered unfocused / raw focused) and the
// dispatcher's nested-editable decision.
import { describe, it, expect } from 'vitest'
import { renderCellHtml } from './cellRender'
import { targetInNestedEditable } from '../../../commands/dispatcher'
import { loadEmojiNames } from '../emoji'

describe('renderCellHtml', () => {
  it('renders inline markdown', () => {
    const out = renderCellHtml('**bold** and *em*')
    expect(out).toContain('<strong>bold</strong>')
    expect(out).toContain('<em>em</em>')
  })
  it('escapes raw HTML rather than passing it through', () => {
    const out = renderCellHtml('<b>x</b>')
    expect(out).not.toContain('<b>')
    expect(out).toContain('&lt;b&gt;')
  })
  it('strips active content even after markdown rendering', () => {
    const out = renderCellHtml('[x](javascript:alert(1))')
    expect(out).not.toContain('javascript:')
  })
  it('empty cells render empty', () => {
    expect(renderCellHtml('')).toBe('')
    expect(renderCellHtml('   ')).toBe('')
  })
  it('no wrapping paragraph remains', () => {
    const out = renderCellHtml('plain')
    expect(out).not.toMatch(/^<p>/)
    expect(out).toBe('plain')
  })
  it('code spans render', () => {
    expect(renderCellHtml('`code`')).toContain('<code>code</code>')
  })
  it('renders emoji shortcodes once the name table is loaded (ADR 0012 §2.2)', async () => {
    await loadEmojiNames()
    expect(renderCellHtml(':smile:')).toBe('😄')
    expect(renderCellHtml(':nope:')).toBe(':nope:')
    expect(renderCellHtml('`:smile:`')).toBe('<code>:smile:</code>')
  })
})

describe('targetInNestedEditable', () => {
  it('true for a table-cell-like editable inside .cm-editor', () => {
    document.body.innerHTML =
      '<div class="cm-editor"><div class="cm-content" contenteditable="true">' +
      '<div class="wb-table"><table class="wb-table-grid"><tr>' +
      '<td class="wb-table-cell" contenteditable="plaintext-only"></td>' +
      '</tr></table></div></div></div>'
    const cell = document.querySelector('.wb-table-cell')!
    expect(targetInNestedEditable(cell)).toBe(true)
    const inner = document.createElement('span')
    cell.appendChild(inner)
    expect(targetInNestedEditable(inner)).toBe(true)
  })
  it('false for the plain editor text flow', () => {
    document.body.innerHTML =
      '<div class="cm-editor"><div class="cm-content" contenteditable="true"><div class="cm-line">x</div></div></div>'
    expect(targetInNestedEditable(document.querySelector('.cm-line')!)).toBe(false)
    expect(targetInNestedEditable(document.querySelector('.cm-content')!)).toBe(false)
  })
  it('false outside the editor', () => {
    document.body.innerHTML = '<div contenteditable="true"></div>'
    expect(targetInNestedEditable(document.querySelector('[contenteditable]')!)).toBe(false)
  })
})

describe('widgetSafe dispatch decisions', () => {
  // The pure decision logic mirrors the dispatcher filter: global commands
  // always run; module commands in widget focus need widgetSafe.
  function shouldRun(scope: string, widgetSafe: boolean | undefined, inNested: boolean): boolean {
    if (scope === 'global') return true
    if (!inNested) return false
    return widgetSafe === true
  }
  it('non-widget-safe module binding does not run in a cell', () => {
    expect(shouldRun('module:markdown', undefined, true)).toBe(false)
    expect(shouldRun('module:markdown', false, true)).toBe(false)
  })
  it('widget-safe module binding runs in a cell', () => {
    expect(shouldRun('module:markdown', true, true)).toBe(true)
  })
  it('global commands always run', () => {
    expect(shouldRun('global', undefined, true)).toBe(true)
    expect(shouldRun('global', undefined, false)).toBe(true)
  })
})
