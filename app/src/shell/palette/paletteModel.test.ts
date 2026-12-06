import { describe, it, expect } from 'vitest'
import { filterPaletteItems, fileItems, paletteReducer, type PaletteItem } from './paletteModel'

function item(
  id: string,
  group: PaletteItem['group'],
  title: string,
  keywords: string[] = [],
): PaletteItem {
  return { id, group, title, keywords, action: { kind: 'command', commandId: id } }
}

describe('filterPaletteItems', () => {
  const items = [
    item('c1', 'commands', 'Toggle Sidebar'),
    item('f1', 'files', 'readme.md', ['docs/readme.md']),
    item('s1', 'shelf', 'notes.md'),
    item('n1', 'create', 'New Markdown Document', ['xinjian']),
  ]
  it('empty query returns group order, all items', () => {
    const out = filterPaletteItems('', items)
    expect(out.map((i) => i.id)).toEqual(['s1', 'f1', 'n1', 'c1'])
  })
  it('query filters within groups, groups stay ordered', () => {
    const out = filterPaletteItems('md', items)
    expect(out.map((i) => i.group)).toEqual(['shelf', 'files', 'create'])
  })
  it('matches keywords incl. pinyin', () => {
    const out = filterPaletteItems('xinjian', items)
    expect(out.map((i) => i.id)).toEqual(['n1'])
  })
  it('matches relPath detail', () => {
    const out = filterPaletteItems('docs', items)
    expect(out.map((i) => i.id)).toEqual(['f1'])
  })
})

describe('paletteReducer selection', () => {
  const items = [item('a', 'files', 'a'), item('b', 'files', 'b')]
  it('move wraps around', () => {
    let s = { query: '', items, selected: 0 }
    s = paletteReducer(s, { type: 'move', delta: -1 })
    expect(s.selected).toBe(1)
    s = paletteReducer(s, { type: 'move', delta: 1 })
    expect(s.selected).toBe(0)
  })
  it('empty list keeps -1', () => {
    const s = paletteReducer({ query: '', items: [], selected: -1 }, { type: 'move', delta: 1 })
    expect(s.selected).toBe(-1)
  })
})

describe('fileItems', () => {
  it('builds split-open actions with relPath detail', () => {
    const out = fileItems([{ path: '/w/a/b.md', relPath: 'a/b.md', name: 'b.md' }])
    expect(out[0].action).toEqual({ kind: 'openFile', path: '/w/a/b.md', mode: 'split' })
    expect(out[0].detail).toBe('a/b.md')
  })
})
