import { describe, it, expect, vi } from 'vitest'
import { ChangeSet, Text } from '@codemirror/state'
import {
  searchText,
  searchDoc,
  isPathInsideWorkspace,
  normalizeSearchPath,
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
  it('counts hits beyond the highlight limit and jumps to the entire clipped match', () => {
    const line = 'G42 '.repeat(320)
    expect(searchText('/a.md', line, 'G42', OPTS)?.totalInFile).toBe(320)
    const query = '^payload=.+'
    const text = 'payload=' + 'x'.repeat(1 << 20)
    const match = { ...clipLine(text, [{ start: 0, end: text.length }]), lineNumber: 1 }
    expect(match.ranges).toEqual([{ start: 0, end: 300 }])
    expect(
      resolveMarkdownMatchInDoc(Text.of([text]), match, query, { ...OPTS, regex: true }),
    ).toMatchObject({ from: 0, to: text.length })
  })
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
      docFrom: 19,
      docTo: 26,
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

  it('resolveMarkdownMatchInDoc handles same-line column shifts via CM6 ChangeDesc and rejects deleted B when B2 shifts in', () => {
    const oldDoc = Text.of(['段落二 abc Frost42'])
    const hit = searchDoc('/ws/note.md', oldDoc, 'Frost42', OPTS)!.matches[0]
    const changes = ChangeSet.of({ from: 4, insert: 'prefix ' }, oldDoc.length)
    const newDoc = changes.apply(oldDoc)
    const resolved = resolveMarkdownMatchInDoc(newDoc, hit, 'Frost42', OPTS, changes.desc)
    expect(resolved).not.toBeNull()
    expect(newDoc.sliceString(resolved!.from, resolved!.to)).toBe('Frost42')

    // Deleting "B Frost42\n" while "B2 Frost42" shifts into line 2 must return null!
    const multiOld = Text.of(['A Frost42', 'B Frost42', 'B2 Frost42'])
    const hitB = searchDoc('/ws/multi.md', multiOld, 'Frost42', OPTS)!.matches[1]
    const line2 = multiOld.line(2)
    const delB = ChangeSet.of({ from: line2.from, to: line2.to + 1 }, multiOld.length)
    const multiNew = delB.apply(multiOld)
    expect(resolveMarkdownMatchInDoc(multiNew, hitB, 'Frost42', OPTS, delB.desc)).toBeNull()
  })

  it('resolveMarkdownMatchInDoc verifies front-clipped, tail-clipped, and full CJK lines accurately', () => {
    // 1. Front-clipped: 120 × "中" + " Orbit95 结尾"
    const longLine = `${'中'.repeat(120)} Orbit95 结尾`
    const longDoc = Text.of(['说明', longLine])
    const frontClipped = {
      line: `${'中'.repeat(13)} Orbit95 结尾`,
      lineNumber: 2,
      ranges: [{ start: 14, end: 21 }],
      clippedStart: true,
      clippedEnd: false,
      snippetOffset: 107,
    }
    const rFront = resolveMarkdownMatchInDoc(longDoc, frontClipped, 'Orbit95', OPTS)
    expect(rFront).not.toBeNull()
    expect(rFront!.from).toBe(124)
    expect(rFront!.to).toBe(131)
    expect(longDoc.sliceString(rFront!.from, rFront!.to)).toBe('Orbit95')

    // 2. Tail-clipped: "Orbit95 " + 120 × "中"
    const tailDoc = Text.of([`Orbit95 ${'中'.repeat(120)}`])
    const tailClipped = {
      line: `Orbit95 ${'中'.repeat(90)}`,
      lineNumber: 1,
      ranges: [{ start: 0, end: 7 }],
      clippedStart: false,
      clippedEnd: true,
      snippetOffset: 0,
    }
    const rTail = resolveMarkdownMatchInDoc(tailDoc, tailClipped, 'Orbit95', OPTS)
    expect(rTail).not.toBeNull()
    expect(rTail!.from).toBe(0)
    expect(rTail!.to).toBe(7)
    expect(tailDoc.sliceString(rTail!.from, rTail!.to)).toBe('Orbit95')

    // 3. Full CJK + ASCII mixed multi-hit: selects first Spark89 at [8, 15)
    const mixedDoc = Text.of(['说明', '中文测试 Spark89 Spark89'])
    const mixedHit = {
      line: '中文测试 Spark89 Spark89',
      lineNumber: 2,
      ranges: [
        { start: 5, end: 12 },
        { start: 13, end: 20 },
      ],
      clippedStart: false,
      clippedEnd: false,
      snippetOffset: 0,
    }
    const rMixed = resolveMarkdownMatchInDoc(mixedDoc, mixedHit, 'Spark89', OPTS)
    expect(rMixed).not.toBeNull()
    expect(rMixed!.from).toBe(8)
    expect(rMixed!.to).toBe(15)
    expect(mixedDoc.sliceString(rMixed!.from, rMixed!.to)).toBe('Spark89')
  })

  it('advances zero-length Unicode regex matches by full code-point width on surrogate pairs (🙂)', () => {
    const rCaret = searchText('/ws/emoji.md', '🙂', '^', { ...OPTS, regex: true })
    expect(rCaret?.totalInFile).toBe(1)
    expect(rCaret?.matches[0].ranges).toEqual([{ start: 0, end: 0 }])

    const rEmpty = searchText('/ws/emoji.md', 'a🙂b', '(?:)', { ...OPTS, regex: true })
    expect(rEmpty?.totalInFile).toBe(4)
    expect(rEmpty?.matches[0].ranges).toEqual([
      { start: 0, end: 0 },
      { start: 1, end: 1 },
      { start: 3, end: 3 },
      { start: 4, end: 4 },
    ])
  })

  it('matches Unicode whole-word boundaries consistently for CJK, CJK punctuation, English words, and substrings', () => {
    const WW = { ...OPTS, wholeWord: true }

    // Standalone Chinese line
    const cnStandalone = searchText('/ws/CN.md', '说明\n中文', '中文', WW)
    expect(cnStandalone?.totalInFile).toBe(1)
    expect(cnStandalone?.matches[0]).toEqual({
      line: '中文',
      lineNumber: 2,
      ranges: [{ start: 0, end: 2 }],
    })

    // Chinese adjacent to Chinese punctuation
    const cnPunct = searchText('/ws/CN.md', '这是「中文」，以及，中文。', '中文', WW)
    expect(cnPunct?.totalInFile).toBe(2)
    expect(cnPunct?.matches[0].ranges).toEqual([
      { start: 3, end: 5 },
      { start: 10, end: 12 },
    ])

    // Substring inside continuous Chinese word characters is excluded (matches Rust grep-regex)
    expect(searchText('/ws/CN.md', '这是中文词', '中文', WW)).toBeNull()
    expect(searchText('/ws/CN.md', 'abc中文def', '中文', WW)).toBeNull()

    // English word vs substring
    const enHit = searchText('/ws/EN.md', 'the cat sat\n（cat）\ncathedral cat_1', 'cat', WW)
    expect(enHit?.totalInFile).toBe(2)
    expect(enHit?.matches.map((m) => m.lineNumber)).toEqual([1, 2])
  })

  it('verifies original paragraph identity first when multiple paragraphs contain the same keyword', () => {
    // Inserting Intro\n above A Frost42 / B Frost42: stale click on B (old line 2)
    // must relocate to B on line 3, NOT select A on line 2.
    const insertedDoc = Text.of(['Intro', 'A Frost42', 'B Frost42'])
    const staleB = { line: 'B Frost42', lineNumber: 2, ranges: [{ start: 2, end: 9 }] }
    const resolvedInserted = resolveMarkdownMatchInDoc(insertedDoc, staleB, 'Frost42', OPTS)
    expect(resolvedInserted).not.toBeNull()
    expect(resolvedInserted!.lineNumber).toBe(3)
    expect(insertedDoc.sliceString(resolvedInserted!.from, resolvedInserted!.to)).toBe('Frost42')

    // Deleting Intro\n above A Frost42 / B Frost42: stale click on B (old line 3)
    // must relocate to B on line 2.
    const deletedAboveDoc = Text.of(['A Frost42', 'B Frost42'])
    const staleB3 = { line: 'B Frost42', lineNumber: 3, ranges: [{ start: 2, end: 9 }] }
    const resolvedDeletedAbove = resolveMarkdownMatchInDoc(
      deletedAboveDoc,
      staleB3,
      'Frost42',
      OPTS,
    )
    expect(resolvedDeletedAbove).not.toBeNull()
    expect(resolvedDeletedAbove!.lineNumber).toBe(2)
    expect(deletedAboveDoc.sliceString(resolvedDeletedAbove!.from, resolvedDeletedAbove!.to)).toBe(
      'Frost42',
    )

    // Deleting B so C shifts up into B's old line 2: must return null (NEVER select C!).
    const shiftedDoc = Text.of(['A Frost42', 'C Frost42'])
    expect(resolveMarkdownMatchInDoc(shiftedDoc, staleB, 'Frost42', OPTS)).toBeNull()

    // Shared prefix/suffix paragraphs where B is deleted and C shifts up: must return null!
    const sharedPrefixDoc = Text.of(['Paragraph A: Frost42', 'Paragraph C: Frost42'])
    const staleParaB = {
      line: 'Paragraph B: Frost42',
      lineNumber: 2,
      ranges: [{ start: 13, end: 20 }],
    }
    expect(resolveMarkdownMatchInDoc(sharedPrefixDoc, staleParaB, 'Frost42', OPTS)).toBeNull()

    // Ambiguous equidistant duplicate lines: return null rather than guessing.
    const ambiguousDoc = Text.of(['B Frost42', 'Middle', 'B Frost42'])
    expect(resolveMarkdownMatchInDoc(ambiguousDoc, staleB, 'Frost42', OPTS)).toBeNull()
  })

  it('isPathInsideWorkspace and normalizeSearchPath handle POSIX, Windows, and /private/tmp', () => {
    expect(isPathInsideWorkspace('/ws/Plain.md', '/ws')).toBe(true)
    expect(isPathInsideWorkspace('/ws-other/Plain.md', '/ws')).toBe(false)
    expect(isPathInsideWorkspace('/private/tmp/ws/Plain.md', '/tmp/ws')).toBe(true)
    expect(isPathInsideWorkspace('C:\\ws\\Plain.md', 'c:/ws')).toBe(true)
    expect(normalizeSearchPath('/private/tmp/ws/a.md')).toBe('/tmp/ws/a.md')
  })
})
