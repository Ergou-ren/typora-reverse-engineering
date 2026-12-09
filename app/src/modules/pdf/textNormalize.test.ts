import { describe, it, expect } from 'vitest'
import sharedCases from '../../../fixtures/text-norm/cases.json'
import {
  extractNormalizedPdfPageText,
  findPdfSearchMatches,
  findSearchMatchRectsOnPage,
  normalizePdfSearchText,
} from './textNormalize'
import type { PdfTextItem } from './annotations'

interface SharedTextNormCase {
  name?: string
  input: string
  normalized: string
  query?: string
  caseSensitive?: boolean
  wholeWord?: boolean
  matches?: [number, number][]
}

function utf16OffsetToCharIndex(text: string, utf16Offset: number): number {
  return Array.from(text.slice(0, utf16Offset)).length
}

describe('PDF search text normalization and original-position mapping', () => {
  it('matches a phrase split across two lines and maps highlight range back to original offsets', () => {
    const raw = 'Intro neural\nnetwork architecture'
    const norm = normalizePdfSearchText(raw)
    expect(norm.text).toBe('Intro neural network architecture')

    const hits = findPdfSearchMatches(raw, 'neural network')
    expect(hits).toHaveLength(1)
    expect(raw.slice(hits[0].start, hits[0].end)).toBe('neural\nnetwork')
  })

  it('removes line-ending hyphens and maps highlight range across both lines', () => {
    const raw = 'The algo-\nrithm scales well and self-\r\n  contained design'
    const norm = normalizePdfSearchText(raw)
    expect(norm.text).toBe('The algorithm scales well and selfcontained design')

    const h1 = findPdfSearchMatches(raw, 'algorithm')
    expect(h1).toHaveLength(1)
    expect(raw.slice(h1[0].start, h1[0].end)).toBe('algo-\nrithm')

    const h2 = findPdfSearchMatches(raw, 'selfcontained')
    expect(h2).toHaveLength(1)
    expect(raw.slice(h2[0].start, h2[0].end)).toBe('self-\r\n  contained')
  })

  it('joins Chinese across newlines without inserting a space and maps highlights accurately', () => {
    const raw = '关于深度\n神经\n网络的论文'
    const norm = normalizePdfSearchText(raw)
    expect(norm.text).toBe('关于深度神经网络的论文')

    const hits = findPdfSearchMatches(raw, '神经网络')
    expect(hits).toHaveLength(1)
    expect(raw.slice(hits[0].start, hits[0].end)).toBe('神经\n网络')
  })

  it('selectively NFKC-normalizes Kangxi radicals, compatibility ideographs, and ligatures while preserving fullwidth CJK punctuation', () => {
    // U+2F64 ⽤ -> 用, U+2F42 ⽂ -> 文, U+F900 豈 -> 豈, U+FB01 ﬁ -> fi, fullwidth ，（） preserved.
    const raw = '使\u2F64 \uFB01le，\u2F42档（\uF900）'
    const norm = normalizePdfSearchText(raw)
    expect(norm.text).toBe('使用 file，文档（\u8C48）')

    const h1 = findPdfSearchMatches(raw, '使用')
    expect(h1).toHaveLength(1)
    expect(raw.slice(h1[0].start, h1[0].end)).toBe('使\u2F64')

    const h2 = findPdfSearchMatches(raw, 'file，')
    expect(h2).toHaveLength(1)
    expect(raw.slice(h2[0].start, h2[0].end)).toBe('\uFB01le，')
  })

  it('supports caseSensitive and wholeWord filtering', () => {
    const raw = 'Cathedral has Cat and cat'
    expect(findPdfSearchMatches(raw, 'cat')).toHaveLength(3)
    expect(findPdfSearchMatches(raw, 'cat', { wholeWord: true })).toHaveLength(2)
    expect(findPdfSearchMatches(raw, 'Cat', { caseSensitive: true, wholeWord: true })).toHaveLength(
      1,
    )
    const exact = findPdfSearchMatches(raw, 'Cat', { caseSensitive: true, wholeWord: true })
    expect(raw.slice(exact[0].start, exact[0].end)).toBe('Cat')
  })

  it('extracts normalized page text from PdfTextItems and maps cross-line/hyphen/CJK matches back to PDF rects', () => {
    const items: PdfTextItem[] = [
      { str: 'The algo-', rect: [50, 700, 120, 714], hasEOL: true },
      { str: 'rithm and', rect: [50, 680, 130, 694], hasEOL: true },
      { str: '深度', rect: [50, 660, 80, 674], hasEOL: true },
      { str: '神经', rect: [50, 640, 80, 654], hasEOL: true },
      { str: '网络', rect: [50, 620, 80, 634], hasEOL: false },
    ]

    expect(extractNormalizedPdfPageText(items)).toBe('The algorithm and 深度神经网络')

    const hyphenRects = findSearchMatchRectsOnPage(items, 'algorithm')
    expect(hyphenRects).toHaveLength(1)
    // Covers end of line 1 ("algo-") and start of line 2 ("rithm") -> 2 rects on 2 lines.
    expect(hyphenRects[0]).toHaveLength(2)
    expect(hyphenRects[0][0][1]).toBe(700)
    expect(hyphenRects[0][1][1]).toBe(680)

    const cjkRects = findSearchMatchRectsOnPage(items, '神经网络')
    expect(cjkRects).toHaveLength(1)
    expect(cjkRects[0]).toHaveLength(2)
    expect(cjkRects[0][0][1]).toBe(640)
    expect(cjkRects[0][1][1]).toBe(620)
  })

  it('matches all shared Rust/TS text-norm fixture cases identically', () => {
    const cases = sharedCases as SharedTextNormCase[]
    expect(cases.length).toBeGreaterThan(0)

    for (const [idx, c] of cases.entries()) {
      const label = c.name ?? `case #${idx}`
      const norm = normalizePdfSearchText(c.input)
      expect(norm.text, `${label}: normalized`).toBe(c.normalized)

      if (c.query !== undefined && c.matches !== undefined) {
        const spans = findPdfSearchMatches(c.input, c.query, {
          caseSensitive: c.caseSensitive ?? false,
          wholeWord: c.wholeWord ?? false,
        })
        const charSpans = spans.map((s) => [
          utf16OffsetToCharIndex(c.input, s.start),
          utf16OffsetToCharIndex(c.input, s.end),
        ])
        expect(charSpans, `${label}: matches`).toEqual(c.matches)
      }
    }
  })
})
