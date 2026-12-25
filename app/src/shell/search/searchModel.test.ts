import { describe, it, expect, vi } from 'vitest'
import { Text } from '@codemirror/state'
import {
  searchText,
  searchDoc,
  resolveMarkdownMatchInDoc,
  mergeResults,
  clipLine,
  buildSearchRegex,
  searchRegexError,
  countTotals,
  pdfResultsToFileResults,
  epubResultsToFileResults,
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

  it('converts and merges grouped EPUB chapter and annotation results after PDF results', () => {
    const open = [{ path: '/ws/notes.md', source: 'open' as const, matches: [], totalInFile: 1 }]
    const disk = [{ path: '/ws/readme.md', source: 'disk' as const, matches: [], totalInFile: 1 }]
    const pdf = [{ path: '/ws/papers/a.pdf', source: 'pdf' as const, matches: [], totalInFile: 2 }]
    const epub = epubResultsToFileResults([
      {
        documentId: 'epub-z',
        path: '/ws/books/z-guide.epub',
        totalInFile: 3,
        matches: [
          {
            kind: 'chapter',
            spineIndex: 1,
            chapterTitle: '第一章 共识算法',
            snippet: '分布式系统中的共识算法原理',
            ranges: [[7, 11]],
            clippedStart: false,
            clippedEnd: true,
          },
          {
            kind: 'annotation',
            spineIndex: 2,
            chapterTitle: '',
            snippet: '复习共识算法笔记',
            ranges: [[2, 6]],
            clippedStart: false,
            clippedEnd: false,
            annotationId: 'epub-ann-1',
            annotationField: 'note',
          },
        ],
      },
      {
        documentId: 'epub-a',
        path: '/ws/books/a-handbook.epub',
        totalInFile: 1,
        matches: [
          {
            kind: 'chapter',
            spineIndex: 0,
            chapterTitle: 'Intro',
            snippet: 'Consensus overview',
            ranges: [[0, 9]],
            clippedStart: false,
            clippedEnd: false,
          },
        ],
      },
    ])

    expect(epub.map((r) => r.path)).toEqual(['/ws/books/a-handbook.epub', '/ws/books/z-guide.epub'])
    expect(epub[1].matches[0]).toMatchObject({
      lineNumber: 2,
      spineIndex: 1,
      chapterTitle: '第一章 共识算法',
      matchKind: 'chapter',
      clippedEnd: true,
    })
    expect(epub[1].matches[1]).toMatchObject({
      lineNumber: 3,
      spineIndex: 2,
      chapterTitle: '',
      matchKind: 'annotation',
      annotationId: 'epub-ann-1',
      annotationField: 'note',
    })

    const merged = mergeResults(open, disk, pdf, epub)
    expect(merged.map((r) => [r.source, r.path])).toEqual([
      ['open', '/ws/notes.md'],
      ['disk', '/ws/readme.md'],
      ['pdf', '/ws/papers/a.pdf'],
      ['epub', '/ws/books/a-handbook.epub'],
      ['epub', '/ws/books/z-guide.epub'],
    ])
    expect(countTotals(merged)).toEqual({ files: 5, matches: 8 })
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

describe('searchDoc and resolveMarkdownMatchInDoc (Issue #224)', () => {
  it('searchDoc iterates CodeMirror Text via iterLines without calling doc.toString', () => {
    const doc = Text.of(['first line', '段落二 abc Frost42'])
    const toStringSpy = vi.spyOn(doc, 'toString')
    const r = searchDoc('/ws/note.md', doc, 'Frost42', OPTS)
    expect(toStringSpy).not.toHaveBeenCalled()
    expect(r?.totalInFile).toBe(1)
    expect(r?.matches[0]).toEqual({
      line: '段落二 abc Frost42',
      lineNumber: 2,
      ranges: [{ start: 8, end: 15 }],
    })
  })

  it('mergeResults excludes openPaths from diskResults even when openResults has 0 hits', () => {
    const disk = [
      { path: '/ws/open-deleted.md', source: 'disk' as const, matches: [], totalInFile: 1 },
      { path: '/ws/closed.md', source: 'disk' as const, matches: [], totalInFile: 1 },
    ]
    const merged = mergeResults([], disk, [], [], new Set(['/ws/open-deleted.md']))
    expect(merged.map((r) => r.path)).toEqual(['/ws/closed.md'])
  })

  it('resolveMarkdownMatchInDoc returns null when last line was shortened and match was deleted', () => {
    const doc = Text.of(['段落一', '段落二'])
    const staleHit = {
      line: '段落二 abc Frost42',
      lineNumber: 2,
      ranges: [{ start: 8, end: 15 }],
    }
    expect(resolveMarkdownMatchInDoc(doc, staleHit, 'Frost42', OPTS)).toBeNull()
  })

  it('resolveMarkdownMatchInDoc relocates to exact moved match after lines inserted above', () => {
    const doc = Text.of(['A', 'B', 'C', '段落一', '段落二 abc Frost42'])
    const staleHit = {
      line: '段落二 abc Frost42',
      lineNumber: 2,
      ranges: [{ start: 8, end: 15 }],
    }
    const resolved = resolveMarkdownMatchInDoc(doc, staleHit, 'Frost42', OPTS)
    expect(resolved).not.toBeNull()
    expect(resolved!.lineNumber).toBe(5)
    expect(resolved!.relocated).toBe(true)
    expect(doc.sliceString(resolved!.from, resolved!.to)).toBe('Frost42')
  })

  it('resolveMarkdownMatchInDoc handles same-line column shifts accurately', () => {
    const doc = Text.of(['段落二 prefix abc Frost42'])
    const staleHit = {
      line: '段落二 abc Frost42',
      lineNumber: 1,
      ranges: [{ start: 8, end: 15 }],
    }
    const resolved = resolveMarkdownMatchInDoc(doc, staleHit, 'Frost42', OPTS)
    expect(resolved).not.toBeNull()
    expect(doc.sliceString(resolved!.from, resolved!.to)).toBe('Frost42')
  })
})
