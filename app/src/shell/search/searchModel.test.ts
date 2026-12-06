import { describe, it, expect } from 'vitest'
import { searchText, mergeResults, clipLine, buildSearchRegex, countTotals } from './searchModel'

const OPTS = { caseSensitive: false, regex: false, wholeWord: false }

describe('searchText', () => {
  it('finds literal matches with ranges', () => {
    const r = searchText('/a.md', 'hello world\nsay hello again', 'hello', OPTS)
    expect(r?.totalInFile).toBe(2)
    expect(r?.matches[0].ranges).toEqual([{ start: 0, end: 5 }])
    expect(r?.matches[1].lineNumber).toBe(2)
  })
  it('case sensitive respects case', () => {
    expect(searchText('/a.md', 'Hello', 'hello', { ...OPTS, caseSensitive: true })).toBeNull()
  })
  it('whole word excludes substrings', () => {
    expect(searchText('/a.md', 'cathedral', 'cat', { ...OPTS, wholeWord: true })).toBeNull()
    expect(
      searchText('/a.md', 'the cat sat', 'cat', { ...OPTS, wholeWord: true })?.totalInFile,
    ).toBe(1)
  })
  it('regex mode', () => {
    const r = searchText('/a.md', 'foo123 bar', 'foo\\d+', { ...OPTS, regex: true })
    expect(r?.matches[0].ranges).toEqual([{ start: 0, end: 6 }])
  })
  it('invalid regex returns null', () => {
    expect(buildSearchRegex('([', { ...OPTS, regex: true })).toBeNull()
  })
  it('caps sent lines at 5 but counts all', () => {
    const text = Array.from({ length: 10 }, (_, i) => `hit line ${i}`).join('\n')
    const r = searchText('/a.md', text, 'hit', OPTS)
    expect(r?.matches.length).toBe(5)
    expect(r?.totalInFile).toBe(10)
  })
})

describe('mergeResults', () => {
  it('open results first, disk sorted by path, no duplicates', () => {
    const open = [{ path: '/b.md', source: 'open' as const, matches: [], totalInFile: 1 }]
    const disk = [
      { path: '/z.md', source: 'disk' as const, matches: [], totalInFile: 1 },
      { path: '/b.md', source: 'disk' as const, matches: [], totalInFile: 1 },
      { path: '/a.md', source: 'disk' as const, matches: [], totalInFile: 1 },
    ]
    const merged = mergeResults(open, disk)
    expect(merged.map((r) => r.path)).toEqual(['/b.md', '/a.md', '/z.md'])
    expect(countTotals(merged)).toEqual({ files: 3, matches: 3 })
  })
})

describe('clipLine', () => {
  it('leaves short lines alone', () => {
    expect(clipLine('short', [{ start: 0, end: 2 }]).line).toBe('short')
  })
  it('clips long lines around the first match with leading-ellipsis flag', () => {
    const line = 'x'.repeat(200) + 'needle' + 'y'.repeat(200)
    const out = clipLine(line, [{ start: 200, end: 206 }])
    expect(out.line.length).toBeLessThanOrEqual(300)
    expect(out.clippedStart).toBe(true)
    expect(out.line.includes('needle')).toBe(true)
    const needleIdx = out.line.indexOf('needle')
    expect(out.ranges.some((r) => r.start === needleIdx)).toBe(true)
  })
})
