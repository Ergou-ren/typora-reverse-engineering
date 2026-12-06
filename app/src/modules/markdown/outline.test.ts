import { describe, it, expect } from 'vitest'
import { EditorState } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { ensureSyntaxTree } from '@codemirror/language'
import { extractHeadings, currentHeadingIndex } from './outline'

function stateFor(doc: string) {
  return EditorState.create({ doc, extensions: [markdown()] })
}

// extraction needs the tree parsed — force a full parse
function parse(state: EditorState) {
  ensureSyntaxTree(state, state.doc.length, 5000)
  return state
}

describe('outline extraction', () => {
  it('extracts ATX H1–H3 with levels and lines', () => {
    const s = parse(stateFor('# One\n\ntext\n\n## Two\n\n### Three\n\n#### Four\n'))
    const hs = extractHeadings(s)
    expect(hs.map((h) => [h.title, h.level, h.line])).toEqual([
      ['One', 1, 1],
      ['Two', 2, 5],
      ['Three', 3, 7],
    ])
    // H4 excluded
    expect(hs.find((h) => h.title === 'Four')).toBeUndefined()
  })

  it('extracts setext H1/H2', () => {
    const s = parse(stateFor('Title One\n=========\n\nSub\n---\n'))
    const hs = extractHeadings(s)
    expect(hs.map((h) => [h.title, h.level])).toEqual([
      ['Title One', 1],
      ['Sub', 2],
    ])
  })

  it('strips trailing ATX hashes and keeps inline markup text', () => {
    const s = parse(stateFor('## Hello **world** ##\n'))
    const hs = extractHeadings(s)
    expect(hs[0].title).toBe('Hello **world**')
  })

  it('skips empty headings', () => {
    const s = parse(stateFor('#\n\n# Real\n'))
    const hs = extractHeadings(s)
    expect(hs.length).toBe(1)
    expect(hs[0].title).toBe('Real')
  })
})

describe('currentHeadingIndex', () => {
  const hs = [
    { title: 'a', level: 1 as const, line: 1 },
    { title: 'b', level: 2 as const, line: 10 },
    { title: 'c', level: 1 as const, line: 20 },
  ]
  it('before the first heading ⇒ -1', () => {
    expect(currentHeadingIndex([], 5)).toBe(-1)
  })
  it('exactly on a heading line', () => {
    expect(currentHeadingIndex(hs, 10)).toBe(1)
  })
  it('between headings picks the preceding one', () => {
    expect(currentHeadingIndex(hs, 15)).toBe(1)
    expect(currentHeadingIndex(hs, 99)).toBe(2)
  })
  it('line 1 picks the first', () => {
    expect(currentHeadingIndex(hs, 1)).toBe(0)
  })
})
