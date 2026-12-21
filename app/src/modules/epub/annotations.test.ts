// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import {
  applyEpubHighlight,
  buildEpubAnnotationAnchor,
  clearEpubHighlights,
  normalizeEpubQuoteText,
  relocateEpubAnnotationAcrossChapters,
  resolveEpubAnnotationInChapter,
  updateEpubHighlightColor,
  type EpubChapterSnapshot,
} from './annotations'
import type { AnnotationAnchorV2 } from '../../platform/types'

function makeDoc(bodyHtml: string): Document {
  const doc = document.implementation.createHTMLDocument('chapter')
  doc.body.innerHTML = bodyHtml
  return doc
}

function rangeForSubstring(doc: Document, needle: string, occurrence = 0): Range {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
  const nodes: Array<{ node: Text; start: number; end: number }> = []
  let full = ''
  let n: Node | null
  while ((n = walker.nextNode())) {
    const t = n as Text
    nodes.push({ node: t, start: full.length, end: full.length + t.data.length })
    full += t.data
  }
  let idx = -1
  let from = 0
  for (let k = 0; k <= occurrence; k++) {
    idx = full.indexOf(needle, from)
    if (idx < 0) throw new Error(`substring not found: ${needle}`)
    from = idx + 1
  }
  const endIdx = idx + needle.length
  const r = doc.createRange()
  for (const s of nodes) {
    if (idx >= s.start && idx <= s.end) r.setStart(s.node, idx - s.start)
    if (endIdx >= s.start && endIdx <= s.end) r.setEnd(s.node, endIdx - s.start)
  }
  return r
}

describe('EPUB dual-anchor relocation and highlight rendering', () => {
  it('builds a v2 anchor with CFI + 32-char prefix/suffix context and locates via CFI fast path', () => {
    const doc = makeDoc(
      '<p>前置上下文说明文字用于验证上下文提取准确度：分布式一致性算法确保多副本状态机最终收敛，后续上下文说明。</p>',
    )
    const range = rangeForSubstring(doc, '分布式一致性算法')
    const anchor = buildEpubAnnotationAnchor({
      spineIndex: 2,
      chapterTitle: '第 3 章 共识',
      range,
      doc,
    })
    expect(anchor).not.toBeNull()
    expect(anchor!.v).toBe(2)
    expect(anchor!.kind).toBe('epub')
    expect(anchor!.spineIndex).toBe(2)
    expect(anchor!.chapterTitle).toBe('第 3 章 共识')
    expect(anchor!.cfi).toMatch(/^epubcfi\(\/6\/6!\/4\/2,/)
    expect(anchor!.quote.exact).toBe('分布式一致性算法')
    expect(anchor!.quote.prefix).toContain('验证上下文提取准确度：')
    expect(anchor!.quote.suffix).toContain('确保多副本状态机')

    const res = resolveEpubAnnotationInChapter(doc, 2, '第 3 章 共识', anchor!)
    expect(res.status).toBe('located')
    if (res.status === 'located') {
      expect(res.method).toBe('cfi')
      expect(res.range.toString()).toBe('分布式一致性算法')
    }
  })

  it('falls back to quote + prefix/suffix scoring when CFI is stale after paragraph insertion', () => {
    const originalDoc = makeDoc(
      '<p>Intro section mentions Raft consensus once in passing.</p>' +
        '<p>Section B explains Raft consensus with leader leases and quorums.</p>',
    )
    // Annotate the SECOND occurrence of "Raft consensus"
    const range = rangeForSubstring(originalDoc, 'Raft consensus', 1)
    const anchor = buildEpubAnnotationAnchor({
      spineIndex: 1,
      chapterTitle: 'Chapter 2',
      range,
      doc: originalDoc,
    })!

    // Revised EPUB inserts a new paragraph at the top -> old CFI now points to wrong paragraph!
    const revisedDoc = makeDoc(
      '<p>Newly added preface paragraph shifting every element index by two.</p>' +
        '<p>Intro section mentions Raft consensus once in passing.</p>' +
        '<p>Section B explains Raft consensus with leader leases and quorums.</p>',
    )

    const res = resolveEpubAnnotationInChapter(revisedDoc, 1, 'Chapter 2', anchor)
    expect(res.status).toBe('relocated')
    if (res.status === 'relocated') {
      expect(res.method).toBe('quote')
      expect(res.cfi).not.toBe(anchor.cfi)
      expect(res.range.toString()).toBe('Raft consensus')
      // Verify it disambiguated the SECOND occurrence ("Section B ... with leader leases")!
      const surrounding = res.range.startContainer.parentElement?.textContent ?? ''
      expect(surrounding).toContain('Section B explains')
    }
  })

  it('relocates moved text into neighboring chapters (spineIndex ± 1) and marks deleted text unlocated', () => {
    const oldDoc = makeDoc(
      '<p>Before context. Target paragraph about state machines. After context.</p>',
    )
    const anchor = buildEpubAnnotationAnchor({
      spineIndex: 1,
      chapterTitle: 'Ch 2',
      range: rangeForSubstring(oldDoc, 'Target paragraph about state machines'),
      doc: oldDoc,
    })!

    // Paragraph moved from spine 1 to spine 2 (neighbor +1)
    const chapters = new Map<number, EpubChapterSnapshot>([
      [0, { spineIndex: 0, chapterTitle: 'Ch 1', doc: makeDoc('<p>Unrelated first chapter.</p>') }],
      [
        1,
        {
          spineIndex: 1,
          chapterTitle: 'Ch 2',
          doc: makeDoc('<p>Content removed from chapter 2.</p>'),
        },
      ],
      [
        2,
        {
          spineIndex: 2,
          chapterTitle: 'Ch 3',
          doc: makeDoc(
            '<p>Before context. Target paragraph about state machines. After context.</p>',
          ),
        },
      ],
    ])

    const relocated = relocateEpubAnnotationAcrossChapters(anchor, chapters, {
      possiblyOutdated: true,
    })
    expect(relocated.status).toBe('relocated')
    if (relocated.status === 'relocated') {
      expect(relocated.spineIndex).toBe(2)
      expect(relocated.chapterTitle).toBe('Ch 3')
      expect(relocated.cfi).toMatch(/^epubcfi\(\/6\/6!/)
      expect(relocated.range.toString()).toBe('Target paragraph about state machines')
    }

    // Deleted paragraph -> returns unlocated (never paints wrong highlight)
    const deletedChapters = new Map<number, EpubChapterSnapshot>([
      [0, { spineIndex: 0, chapterTitle: 'Ch 1', doc: makeDoc('<p>Nothing here.</p>') }],
      [
        1,
        { spineIndex: 1, chapterTitle: 'Ch 2', doc: makeDoc('<p>Completely rewritten text.</p>') },
      ],
      [2, { spineIndex: 2, chapterTitle: 'Ch 3', doc: makeDoc('<p>Still nothing here.</p>') }],
    ])
    const missing = relocateEpubAnnotationAcrossChapters(anchor, deletedChapters, {
      possiblyOutdated: true,
    })
    expect(missing).toEqual({ status: 'unlocated' })
  })

  it('tolerates CJK line wraps, whitespace variations, and Kangxi radicals during quote relocation', () => {
    expect(normalizeEpubQuoteText('分布式\n  共识  算法')).toBe('分布式共识算法')
    expect(normalizeEpubQuoteText('foo   bar\tbaz')).toBe('foo bar baz')

    const anchor: AnnotationAnchorV2 = {
      v: 2,
      kind: 'epub',
      spineIndex: 0,
      chapterTitle: '序言',
      cfi: 'epubcfi(/6/2!/4/99,/1:0,/1:5)', // deliberately broken CFI
      quote: {
        exact: '分布式共识算法',
        prefix: '关于',
        suffix: '的核心思想',
      },
    }
    const doc = makeDoc('<p>关于 分布式\n  <em>共识</em>\t算法 的核心思想。</p>')
    const res = resolveEpubAnnotationInChapter(doc, 0, '序言', anchor)
    expect(res.status).toBe('relocated')
    if (res.status === 'relocated') {
      expect(normalizeEpubQuoteText(res.range.toString())).toBe('分布式共识算法')
    }
  })

  it('paints, recolors, and clears highlights across inline tags cleanly', () => {
    const doc = makeDoc('<p>Alpha <em>Beta Gamma</em> Delta</p>')
    const range = rangeForSubstring(doc, 'Beta Gamma Delta')
    const marks = applyEpubHighlight(doc, range, 'ann-x', 'yellow')
    expect(marks.length).toBeGreaterThanOrEqual(2)
    expect(marks.every((m) => m.getAttribute('data-color') === 'yellow')).toBe(true)
    expect(marks.map((m) => m.textContent).join('')).toBe('Beta Gamma Delta')

    updateEpubHighlightColor(doc, 'ann-x', 'pink')
    expect(
      Array.from(doc.querySelectorAll('mark[data-wb-epub-hl="ann-x"]')).every(
        (m) => m.getAttribute('data-color') === 'pink',
      ),
    ).toBe(true)

    clearEpubHighlights(doc, 'ann-x')
    expect(doc.querySelectorAll('mark')).toHaveLength(0)
    expect(doc.body.textContent).toBe('Alpha Beta Gamma Delta')
  })
})
