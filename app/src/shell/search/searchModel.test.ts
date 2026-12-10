import { describe, it, expect } from 'vitest'
import {
  searchText,
  mergeResults,
  clipLine,
  buildSearchRegex,
  searchRegexError,
  countTotals,
  pdfResultsToFileResults,
  fileDisplayName,
} from './searchModel'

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

  it('converts and merges grouped PDF page and annotation results with Markdown results', () => {
    const open = [
      {
        path: '/ws/notes.md',
        source: 'open' as const,
        matches: [{ line: 'neural network notes', lineNumber: 2, ranges: [{ start: 0, end: 14 }] }],
        totalInFile: 1,
      },
    ]
    const disk = [
      {
        path: '/ws/readme.md',
        source: 'disk' as const,
        matches: [
          { line: 'neural network overview', lineNumber: 1, ranges: [{ start: 0, end: 14 }] },
        ],
        totalInFile: 2,
      },
    ]
    const pdf = pdfResultsToFileResults([
      {
        documentId: 'doc-b',
        path: '/ws/papers/z-paper.pdf',
        totalInFile: 3,
        matches: [
          {
            kind: 'page',
            page: 12,
            snippet: 'attention neural network layer',
            ranges: [[10, 24]],
            clippedStart: true,
            clippedEnd: false,
          },
          {
            kind: 'annotation',
            page: 12,
            snippet: 'Check neural network weights',
            ranges: [[6, 20]],
            clippedStart: false,
            clippedEnd: false,
            annotationId: 'ann-1',
            annotationField: 'note',
          },
        ],
      },
      {
        documentId: 'doc-a',
        path: '/ws/papers/a-paper.pdf',
        totalInFile: 1,
        matches: [
          {
            kind: 'page',
            page: 3,
            snippet: 'neural network intro',
            ranges: [[0, 14]],
            clippedStart: false,
            clippedEnd: true,
          },
        ],
      },
    ])

    expect(pdf.map((r) => r.path)).toEqual(['/ws/papers/a-paper.pdf', '/ws/papers/z-paper.pdf'])
    expect(pdf[1].matches[0]).toMatchObject({
      lineNumber: 12,
      matchKind: 'page',
      clippedStart: true,
    })
    expect(pdf[1].matches[1]).toMatchObject({
      lineNumber: 12,
      matchKind: 'annotation',
      annotationId: 'ann-1',
      annotationField: 'note',
    })

    const merged = mergeResults(open, disk, pdf)
    expect(merged.map((r) => [r.source, r.path])).toEqual([
      ['open', '/ws/notes.md'],
      ['disk', '/ws/readme.md'],
      ['pdf', '/ws/papers/a-paper.pdf'],
      ['pdf', '/ws/papers/z-paper.pdf'],
    ])
    expect(countTotals(merged)).toEqual({ files: 4, matches: 7 })
    expect(fileDisplayName('C:\\Users\\Alice\\papers\\a.pdf')).toBe('a.pdf')
    expect(fileDisplayName('/ws/papers/a.pdf')).toBe('a.pdf')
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

describe('searchRegexError', () => {
  const REGEX = { ...OPTS, regex: true }
  it('returns null for a valid regex', () => {
    expect(searchRegexError('foo\\d+', REGEX)).toBeNull()
  })
  it('reports the engine reason for every invalid regex buildSearchRegex rejects', () => {
    for (const q of ['(', '[a-', '*']) {
      expect(buildSearchRegex(q, REGEX)).toBeNull()
      expect(searchRegexError(q, REGEX)).toBeTruthy()
    }
  })
  it('reports the reason for the user pattern, not the whole-word wrapper', () => {
    const raw = searchRegexError('(', REGEX)
    const wrapped = searchRegexError('(', { ...REGEX, wholeWord: true })
    expect(wrapped).toBeTruthy()
    expect(wrapped).toBe(raw)
    expect(wrapped).not.toContain('\\b')
  })
  it('never reports an error in literal mode or for an empty query', () => {
    expect(searchRegexError('([', OPTS)).toBeNull()
    expect(searchRegexError('', REGEX)).toBeNull()
  })
  it('does not compile in literal mode, where escaping makes every query valid', () => {
    const realRegExp = globalThis.RegExp
    globalThis.RegExp = (() => {
      throw new Error('must not compile')
    }) as unknown as typeof RegExp
    let reason: string | null = 'not called'
    try {
      reason = searchRegexError('(', OPTS)
    } finally {
      globalThis.RegExp = realRegExp
    }
    expect(reason).toBeNull()
  })
})
