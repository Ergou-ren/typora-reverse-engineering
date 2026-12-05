import { describe, it, expect, vi, afterEach } from 'vitest'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { ensureSyntaxTree } from '@codemirror/language'
import { mermaidInfoMatch } from './mermaid'
import { scanSpans } from './scan'
import { debounce } from '../mermaidrender'
import './mermaid'

function stateOf(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage })],
  })
}

function parseAll(state: EditorState): void {
  ensureSyntaxTree(state, state.doc.length, 2000)
}

describe('mermaidInfoMatch', () => {
  it('matches exact mermaid info, case-insensitive, trimmed', () => {
    expect(mermaidInfoMatch('mermaid')).toBe(true)
    expect(mermaidInfoMatch('  Mermaid  ')).toBe(true)
    expect(mermaidInfoMatch('MERMAID')).toBe(true)
  })
  it('rejects other info strings', () => {
    expect(mermaidInfoMatch('js')).toBe(false)
    expect(mermaidInfoMatch('mermaid2')).toBe(false)
    expect(mermaidInfoMatch('')).toBe(false)
    expect(mermaidInfoMatch('mermaid extra')).toBe(false)
  })
})

describe('mermaid block scanning', () => {
  it('discovers a mermaid fence as a block with extracted source', () => {
    const state = stateOf('before\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\nafter\n')
    parseAll(state)
    const blocks = scanSpans(state, [{ from: 0, to: state.doc.length }])
    expect(blocks).toHaveLength(1)
    expect(blocks[0].kind).toBe('mermaid')
    expect(blocks[0].data.src).toBe('flowchart LR\n  A --> B')
  })
  it('does not match non-mermaid fences', () => {
    const state = stateOf('```js\nconst x = 1\n```\n')
    parseAll(state)
    const blocks = scanSpans(state, [{ from: 0, to: state.doc.length }])
    expect(blocks).toHaveLength(0)
  })
  it('does not match plain fences', () => {
    const state = stateOf('```\nplain\n```\n')
    parseAll(state)
    const blocks = scanSpans(state, [{ from: 0, to: state.doc.length }])
    expect(blocks).toHaveLength(0)
  })
  it('matches case-insensitive info', () => {
    const state = stateOf('```Mermaid\nflowchart LR\n A-->B\n```\n')
    parseAll(state)
    const blocks = scanSpans(state, [{ from: 0, to: state.doc.length }])
    expect(blocks).toHaveLength(1)
  })
})

describe('MermaidWidget eq semantics', () => {
  it('widgets with same src/preview/readiness are equal, differing are not', async () => {
    const { scanSpans: scan } = await import('./scan')
    const state = stateOf('```mermaid\nflowchart LR\n A-->B\n```\n')
    parseAll(state)
    const blocks = scan(state, [{ from: 0, to: state.doc.length }])
    const { rendererForKind } = await import('./registry')
    const r = rendererForKind('mermaid')!
    const w1 = r.render(state, blocks[0])
    const w2 = r.render(state, blocks[0])
    expect(w1.eq(w2 as never)).toBe(true)
    const other = { ...blocks[0], data: { src: 'different' } }
    const w3 = r.render(state, other)
    expect(w1.eq(w3 as never)).toBe(false)
  })
})

describe('debounce', () => {
  afterEach(() => {
    vi.useRealTimers()
  })
  it('delays invocation until ms after the last call', () => {
    vi.useFakeTimers()
    const fn = vi.fn()
    const d = debounce(fn, 300)
    d()
    d()
    d()
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(299)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fn).toHaveBeenCalledTimes(1)
  })
  it('cancel prevents invocation', () => {
    vi.useFakeTimers()
    const fn = vi.fn()
    const d = debounce(fn, 300)
    d()
    d.cancel()
    vi.advanceTimersByTime(500)
    expect(fn).not.toHaveBeenCalled()
  })
  it('passes the latest arguments', () => {
    vi.useFakeTimers()
    const fn = vi.fn()
    const d = debounce((x: number) => fn(x), 100)
    d(1)
    d(2)
    vi.advanceTimersByTime(100)
    expect(fn).toHaveBeenCalledWith(2)
  })
})
