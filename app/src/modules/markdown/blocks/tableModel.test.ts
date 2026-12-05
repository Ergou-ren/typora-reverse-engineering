import { describe, it, expect } from 'vitest'
import { EditorState, Text } from '@codemirror/state'
import { parseTable, cellEdit, addRowChange, type TableModel } from './tableModel'

function modelOf(src: string): TableModel {
  const doc = Text.of(src.split('\n'))
  const m = parseTable(doc, 0, doc.length)
  if (!m) throw new Error('parse failed')
  return m
}

function apply(src: string, change: ReturnType<typeof cellEdit>): string {
  const state = EditorState.create({ doc: src })
  const tr = state.update({ changes: change })
  return tr.state.doc.toString()
}

const SIMPLE = '| a | b |\n| --- | --- |\n| 1 | 2 |'

describe('parseTable', () => {
  it('parses a simple table with positions', () => {
    const m = modelOf(SIMPLE)
    expect(m.columnCount).toBe(2)
    expect(m.header.cells[0].text).toBe('a')
    expect(m.header.cells[1].text).toBe('b')
    expect(m.rows).toHaveLength(1)
    expect(m.rows[0].cells[0].text).toBe('1')
    // Positions: 'a' sits at index 2 in the doc.
    expect(m.header.cells[0].contentFrom).toBe(2)
    expect(m.header.cells[0].contentTo).toBe(3)
  })
  it('parses alignments', () => {
    const m = modelOf('| a | b | c | d |\n| :-- | :-: | --: | --- |\n| 1 | 2 | 3 | 4 |')
    expect(m.align).toEqual(['left', 'center', 'right', 'none'])
  })
  it('handles rows without outer pipes', () => {
    const m = modelOf('a | b\n--- | ---\n1 | 2')
    expect(m.columnCount).toBe(2)
    expect(m.rows[0].cells[1].text).toBe('2')
  })
  it('unescapes pipes in display text but keeps positions on source', () => {
    const src = '| a \\| x | b |\n| --- | --- |\n| 1 | 2 |'
    const m = modelOf(src)
    expect(m.header.cells[0].text).toBe('a | x')
    // The content range covers the escaped source form.
    expect(src.slice(m.header.cells[0].contentFrom, m.header.cells[0].contentTo)).toBe('a \\| x')
  })
  it('handles empty cells with zero-width ranges', () => {
    const m = modelOf('| a | |\n| --- | --- |\n| 1 | 2 |')
    expect(m.header.cells[1].text).toBe('')
    expect(m.header.cells[1].contentFrom).toBe(m.header.cells[1].contentTo)
  })
  it('reports missing cells for irregular rows', () => {
    const m = modelOf('| a | b | c |\n| --- | --- | --- |\n| 1 |')
    expect(m.rows[0].cells[0].text).toBe('1')
    expect(m.rows[0].cells[1].missing).toBe(true)
    expect(m.rows[0].cells[2].missing).toBe(true)
  })
  it('ignores extra cells for display', () => {
    const m = modelOf('| a |\n| --- |\n| 1 | 2 | 3 |')
    expect(m.rows[0].cells).toHaveLength(1)
  })
})

describe('cellEdit', () => {
  it('replaces only the cell content range', () => {
    const out = apply(SIMPLE, cellEdit(modelOf(SIMPLE), 1, 0, 'xy'))
    expect(out).toBe('| a | b |\n| --- | --- |\n| xy | 2 |')
  })
  it('writes into an empty cell with padding', () => {
    const src = '| a | |\n| --- | --- |\n| 1 | 2 |'
    const out = apply(src, cellEdit(modelOf(src), 0, 1, 'z'))
    expect(out).toBe('| a | z |\n| --- | --- |\n| 1 | 2 |')
  })
  it('appends a missing cell at the row end reusing the trailing pipe', () => {
    const src = '| a | b | c |\n| --- | --- | --- |\n| 1 |'
    const out = apply(src, cellEdit(modelOf(src), 1, 1, 'z'))
    expect(out).toBe('| a | b | c |\n| --- | --- | --- |\n| 1 | z |')
  })
  it('appends missing cells with gaps for skipped columns', () => {
    const src = '| a | b | c |\n| --- | --- | --- |\n| 1 |'
    const out = apply(src, cellEdit(modelOf(src), 1, 2, 'z'))
    const lastLine = out.split('\n')[2]
    // Parses back: col 2 is z.
    const m2 = modelOf(out)
    expect(m2.rows[0].cells[2].text).toBe('z')
    expect(lastLine).toContain('z')
  })
  it('appends after a row without trailing pipe', () => {
    const src = 'a | b | c\n--- | --- | ---\n1'
    const m = modelOf(src)
    const out = apply(src, cellEdit(m, 1, 1, 'z'))
    const m2 = modelOf(out)
    expect(m2.rows[0].cells[1].text).toBe('z')
  })
  it('escapes pipes and strips newlines', () => {
    const out = apply(SIMPLE, cellEdit(modelOf(SIMPLE), 1, 0, 'x|y\nz'))
    expect(out).toBe('| a | b |\n| --- | --- |\n| x\\|y z | 2 |')
  })
  it('handles unicode', () => {
    const out = apply(SIMPLE, cellEdit(modelOf(SIMPLE), 1, 1, '表格'))
    expect(out).toContain('表格')
  })
})

describe('addRowChange', () => {
  it('inserts an empty row with the header column count', () => {
    const out = apply(SIMPLE, addRowChange(modelOf(SIMPLE), 1))
    expect(out).toBe('| a | b |\n| --- | --- |\n| 1 | 2 |\n|  |  |')
    // The result still parses with two body rows.
    const m2 = modelOf(out)
    expect(m2.rows).toHaveLength(2)
    expect(m2.rows[1].cells[0].text).toBe('')
  })
})

describe('state-level consistency', () => {
  it('positions stay consistent after applying a cellEdit and reparsing', () => {
    const src = SIMPLE
    const m = modelOf(src)
    const state = EditorState.create({ doc: src })
    const tr = state.update({ changes: cellEdit(m, 1, 0, 'longer-text') })
    const m2 = parseTable(tr.state.doc, 0, tr.state.doc.length)!
    expect(m2.rows[0].cells[0].text).toBe('longer-text')
    expect(
      tr.state.doc.sliceString(m2.rows[0].cells[0].contentFrom, m2.rows[0].cells[0].contentTo),
    ).toBe('longer-text')
    // Other cells byte-identical.
    expect(m2.rows[0].cells[1].text).toBe('2')
    expect(m2.header.cells[0].text).toBe('a')
  })
})
