import { describe, it, expect } from 'vitest'
import { Text, type ChangeSpec } from '@codemirror/state'
import {
  parseTable,
  insertRowChange,
  deleteRowChange,
  deleteTableChange,
  insertColumnChange,
  deleteColumnChange,
  moveRowChange,
  moveColumnChange,
  setAlignChange,
  formatTableChange,
  insertTableText,
  displayWidth,
  type TableModel,
} from './tableModel'

function apply(src: string, spec: ChangeSpec): string {
  // Manual application, back to front: simple and dependency-free.
  const arr = Array.isArray(spec) ? spec : [spec]
  const changes: { from: number; to?: number; insert?: string }[] = []
  for (const c of arr) {
    if ('changes' in (c as never)) continue
    changes.push(c as { from: number; to?: number; insert?: string })
  }
  changes.sort((a, b) => b.from - a.from)
  let out = src
  for (const c of changes) {
    out = out.slice(0, c.from) + (c.insert ?? '') + out.slice(c.to ?? c.from)
  }
  return out
}

function applyToModel(src: string, fn: (model: TableModel, doc: Text) => ChangeSpec): string {
  const doc = Text.of(src.split('\n'))
  const model = parseTable(doc, 0, src.length)!
  return apply(src, fn(model, doc))
}

const SIMPLE = `| a | b |
| --- | --- |
| 1 | 2 |
| 3 | 4 |`

describe('row transforms', () => {
  it('insert row above the header is a no-op (preserves GFM header/delimiter)', () => {
    const out = applyToModel(SIMPLE, (m) => insertRowChange(m, 0, 'above'))
    expect(out).toBe(SIMPLE)
  })
  it('insert row above a body row', () => {
    const out = applyToModel(SIMPLE, (m) => insertRowChange(m, 1, 'above'))
    expect(out).toBe(`| a | b |
| --- | --- |
|  |  |
| 1 | 2 |
| 3 | 4 |`)
  })
  it('insert row below the header', () => {
    const out = applyToModel(SIMPLE, (m) => insertRowChange(m, 0, 'below'))
    expect(out).toBe(`| a | b |
| --- | --- |
|  |  |
| 1 | 2 |
| 3 | 4 |`)
  })
  it('delete a middle row keeps everything else byte-identical', () => {
    const out = applyToModel(SIMPLE, (m) => deleteRowChange(m, 1))
    expect(out).toBe(`| a | b |
| --- | --- |
| 3 | 4 |`)
  })
  it('delete the last row', () => {
    const out = applyToModel(SIMPLE, (m) => deleteRowChange(m, 2))
    expect(out).toBe(`| a | b |
| --- | --- |
| 1 | 2 |`)
  })
  it('deleting the header is a no-op', () => {
    const out = applyToModel(SIMPLE, (m) => deleteRowChange(m, 0))
    expect(out).toBe(SIMPLE)
  })
  it('move row down swaps whole lines', () => {
    const out = applyToModel(SIMPLE, (m, d) => moveRowChange(m, 1, 'down', d))
    expect(out).toBe(`| a | b |
| --- | --- |
| 3 | 4 |
| 1 | 2 |`)
  })
  it('move row up at first body row is a no-op', () => {
    const out = applyToModel(SIMPLE, (m, d) => moveRowChange(m, 1, 'up', d))
    expect(out).toBe(SIMPLE)
  })
  it('move row up', () => {
    const out = applyToModel(SIMPLE, (m, d) => moveRowChange(m, 2, 'up', d))
    expect(out).toBe(`| a | b |
| --- | --- |
| 3 | 4 |
| 1 | 2 |`)
  })
  it('header cannot move', () => {
    expect(applyToModel(SIMPLE, (m, d) => moveRowChange(m, 0, 'down', d))).toBe(SIMPLE)
  })
})

describe('column transforms', () => {
  it('insert column right keeps existing cells byte-identical', () => {
    const out = applyToModel(SIMPLE, (m, d) => insertColumnChange(m, 0, 'right', d))
    const lines = out.split('\n')
    expect(lines[0]).toContain('| a |')
    expect(lines[0]).toContain('| b |')
    // a new empty column between them
    expect(lines[1]).toContain('---')
    expect(out.split('\n').length).toBe(4)
    // parse result has 3 columns
    const doc2 = Text.of(out.split('\n'))
    expect(parseTable(doc2, 0, out.length)!.columnCount).toBe(3)
  })
  it('insert column at the right edge', () => {
    const out = applyToModel(SIMPLE, (m, d) => insertColumnChange(m, 1, 'right', d))
    const doc2 = Text.of(out.split('\n'))
    const m2 = parseTable(doc2, 0, out.length)!
    expect(m2.columnCount).toBe(3)
    expect(m2.header.cells[1].text).toBe('b')
    expect(m2.header.cells[2].text).toBe('')
  })
  it('delete column removes it from every row', () => {
    const out = applyToModel(SIMPLE, (m, d) => deleteColumnChange(m, 0, d))
    const doc2 = Text.of(out.split('\n'))
    const m2 = parseTable(doc2, 0, out.length)!
    expect(m2.columnCount).toBe(1)
    expect(m2.header.cells[0].text).toBe('b')
    expect(m2.rows[0].cells[0].text).toBe('2')
  })
  it('delete the last remaining column is a no-op', () => {
    const oneCol = '| a |\n| --- |\n| 1 |'
    expect(applyToModel(oneCol, (m, d) => deleteColumnChange(m, 0, d))).toBe(oneCol)
  })
  it('move column right swaps cell contents only', () => {
    const out = applyToModel(SIMPLE, (m, d) => moveColumnChange(m, 0, 'right', d))
    const doc2 = Text.of(out.split('\n'))
    const m2 = parseTable(doc2, 0, out.length)!
    expect(m2.header.cells[0].text).toBe('b')
    expect(m2.header.cells[1].text).toBe('a')
    expect(m2.rows[0].cells[0].text).toBe('2')
    expect(m2.rows[0].cells[1].text).toBe('1')
    // pipe structure unchanged: same number of pipes per line
    for (let i = 0; i < 4; i++) {
      expect((out.split('\n')[i].match(/\|/g) ?? []).length).toBe(
        (SIMPLE.split('\n')[i].match(/\|/g) ?? []).length,
      )
    }
  })
  it('move column left at the left edge is a no-op', () => {
    expect(applyToModel(SIMPLE, (m, d) => moveColumnChange(m, 0, 'left', d))).toBe(SIMPLE)
  })
})

describe('alignment', () => {
  it('set center alignment rewrites only the delimiter cell', () => {
    const out = applyToModel(SIMPLE, (m) => setAlignChange(m, 0, 'center'))
    expect(out).toBe(`| a | b |
| :-: | --- |
| 1 | 2 |
| 3 | 4 |`)
  })
  it('set right alignment', () => {
    const out = applyToModel(SIMPLE, (m) => setAlignChange(m, 1, 'right'))
    expect(out).toContain('| --- | --: |')
  })
  it('clearing alignment', () => {
    const aligned = '| a |\n| :-: |\n| 1 |'
    const out = applyToModel(aligned, (m) => setAlignChange(m, 0, 'none'))
    expect(out).toContain('| --- |')
  })
})

describe('format table', () => {
  it('re-pads ragged cells', () => {
    const ragged = `| aa | b |
| --- | --- |
| 1 | long cell |`
    const out = applyToModel(ragged, (m, d) => formatTableChange(m, d))
    const lines = out.split('\n')
    // all pipes in a column align
    const firstPipe = lines[0].indexOf('|', 1)
    for (const l of lines) expect(l.indexOf('|', 1)).toBe(firstPipe)
    const m2 = parseTable(Text.of(out.split('\n')), 0, out.length)!
    expect(m2.rows[0].cells[0].text).toBe('1')
    expect(m2.rows[0].cells[1].text).toBe('long cell')
  })
  it('is display-width aware for CJK', () => {
    const cjk = `| a | 名称 |
| --- | --- |
| bb | x |`
    const out = applyToModel(cjk, (m, d) => formatTableChange(m, d))
    const lines = out.split('\n')
    // pipes visually align: byte length of the CJK line is shorter but the
    // display width matches, so compare display widths of prefixes.
    const secondPipe = (l: string) => l.indexOf('|', 2)
    const w0 = displayWidth(lines[0].slice(0, secondPipe(lines[0])))
    const w1 = displayWidth(lines[1].slice(0, secondPipe(lines[1])))
    const w2 = displayWidth(lines[2].slice(0, secondPipe(lines[2])))
    expect(w0).toBe(w1)
    expect(w1).toBe(w2)
  })
  it('keeps alignment markers in the delimiter row', () => {
    const aligned = `| a | b |
| :-: | ---: |
| 1 | 2 |`
    const out = applyToModel(aligned, (m, d) => formatTableChange(m, d))
    expect(out).toContain(':')
    const m2 = parseTable(Text.of(out.split('\n')), 0, out.length)!
    expect(m2.align[0]).toBe('center')
    expect(m2.align[1]).toBe('right')
  })
})

describe('displayWidth', () => {
  it('ascii is 1 per char', () => {
    expect(displayWidth('abc')).toBe(3)
  })
  it('CJK is 2 per char', () => {
    expect(displayWidth('名称')).toBe(4)
  })
  it('combining marks are zero width', () => {
    expect(displayWidth('é')).toBe(1)
  })
})

describe('insertTableText', () => {
  it('parses as a valid 3-column table', () => {
    const text = insertTableText()
    const doc = Text.of(text.split('\n'))
    const m = parseTable(doc, 0, text.length)!
    expect(m).not.toBeNull()
    expect(m.columnCount).toBe(3)
    expect(m.rows.length).toBe(2)
  })
})

describe('deleteTableChange (Issue #140)', () => {
  function deleteFirstTable(src: string): { out: string; anchor: number } {
    const doc = Text.of(src.split('\n'))
    const start = src.indexOf('|')
    const lines = src.slice(start).split('\n')
    let len = 0
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].trim().startsWith('|')) break
      len += lines[i].length + (i > 0 ? 1 : 0)
    }
    const model = parseTable(doc, start, start + len)!
    expect(model).not.toBeNull()
    const plan = deleteTableChange(model, doc)
    return { out: apply(src, plan.changes), anchor: plan.anchor }
  }

  it('deletes a standalone table at doc start/end leaving empty doc', () => {
    expect(deleteFirstTable(SIMPLE)).toEqual({ out: '', anchor: 0 })
    expect(deleteFirstTable(`${SIMPLE}\n`)).toEqual({ out: '', anchor: 0 })
  })

  it('deletes a table at doc start followed by a blank line and paragraph without stray blank lines', () => {
    const src = `${SIMPLE}\n\nNext paragraph\n`
    expect(deleteFirstTable(src)).toEqual({ out: 'Next paragraph\n', anchor: 0 })
  })

  it('deletes a table at doc end preceded by a blank line cleanly', () => {
    const src = `Intro\n\n${SIMPLE}\n`
    const res = deleteFirstTable(src)
    expect(res.out).toBe('Intro\n')
    expect(res.anchor).toBe('Intro\n'.length)

    const srcNoTrailing = `Intro\n\n${SIMPLE}`
    const res2 = deleteFirstTable(srcNoTrailing)
    expect(res2.out).toBe('Intro')
    expect(res2.anchor).toBe('Intro'.length)
  })

  it('deletes a table between two paragraphs and converges double blank lines into one', () => {
    const src = `Para 1\n\n${SIMPLE}\n\nPara 2\n`
    const res = deleteFirstTable(src)
    expect(res.out).toBe('Para 1\n\nPara 2\n')
    expect(res.anchor).toBe('Para 1\n'.length)
  })

  it('deletes the first of two adjacent tables cleanly', () => {
    const second = '| x | y |\n| --- | --- |\n| 9 | 8 |\n'
    const src = `${SIMPLE}\n\n${second}`
    const res = deleteFirstTable(src)
    expect(res.out).toBe(second)
    expect(res.anchor).toBe(0)
  })
})
