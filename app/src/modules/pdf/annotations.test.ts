import { describe, it, expect } from 'vitest'
import type { AnnotationAnchorV1 } from '../../platform/types'
import {
  anchorToScreenRects,
  buildQuoteContext,
  clientRectToPdfRect,
  clientRectsToPdfRects,
  hitTestPdfPoint,
  joinTextSegmentsWithSpacing,
  mergePdfRects,
  normalizeForRelocation,
  relocateAnnotationInPages,
  screenPointToPdfPoint,
  selectionToAnchor,
  type PdfPageViewportMetrics,
  type PdfTextItem,
} from './annotations'

describe('PDF annotation coordinate projection', () => {
  const slotRect = { left: 100, top: 50, right: 100 + 600 * 1.5, bottom: 50 + 800 * 1.5 }
  const metrics150 = { width: 600, height: 800, scale: 1.5 }

  it('converts DOM client rects at 150% zoom to PDF page coordinates and projects back across zoom levels', () => {
    // At 150% zoom, a box at slot-local (90, 120) -> (390, 150) is PDF x=[60, 260], y=[800-100, 800-80] = [700, 720].
    const pdfRects = clientRectsToPdfRects(
      [{ left: 100 + 90, top: 50 + 120, right: 100 + 390, bottom: 50 + 150 }],
      slotRect,
      metrics150,
    )
    expect(pdfRects).toEqual([[60, 700, 260, 720]])

    const anchor: AnnotationAnchorV1 = {
      v: 1,
      page: 1,
      rects: pdfRects,
      quote: { exact: 'sample', prefix: '', suffix: '' },
    }

    // Reproject at 100% zoom
    expect(anchorToScreenRects(anchor, { width: 600, height: 800, scale: 1.0 })).toEqual([
      { left: 60, top: 80, width: 200, height: 20 },
    ])

    // Reproject at 200% zoom
    expect(anchorToScreenRects(anchor, { width: 600, height: 800, scale: 2.0 })).toEqual([
      { left: 120, top: 160, width: 400, height: 40 },
    ])

    // Reproject at 50% zoom
    expect(anchorToScreenRects(anchor, { width: 600, height: 800, scale: 0.5 })).toEqual([
      { left: 30, top: 40, width: 100, height: 10 },
    ])
  })

  it('handles 90-degree rotated viewport transforms symmetrically', () => {
    // 90deg clockwise rotation of 600x800 page at scale 2: transform = [0, 2, 2, 0, 0, 0]
    const metrics = {
      width: 800,
      height: 600,
      scale: 2,
      transform: [0, 2, 2, 0, 0, 0] as const,
    }
    const slot = { left: 10, top: 20, right: 10 + 1600, bottom: 20 + 1200 }
    const pdfRects = clientRectsToPdfRects(
      [{ left: 10 + 200, top: 20 + 100, right: 10 + 240, bottom: 20 + 300 }],
      slot,
      metrics,
    )
    expect(pdfRects).toEqual([[50, 100, 150, 120]])

    const screen = anchorToScreenRects(
      { v: 1, page: 1, rects: pdfRects, quote: { exact: 'x', prefix: '', suffix: '' } },
      metrics,
    )
    expect(screen).toEqual([{ left: 200, top: 100, width: 40, height: 200 }])
  })

  it('merges adjacent same-line spans and keeps distinct lines separate', () => {
    const merged = mergePdfRects([
      [100, 700, 160, 714],
      [162, 700, 230, 714],
      [100, 680, 210, 694],
    ])
    expect(merged).toEqual([
      [100, 700, 230, 714],
      [100, 680, 210, 694],
    ])
  })

  it('builds a v1 anchor from selection rects with 32-char prefix/suffix and NFKC normalization', () => {
    const prefix50 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN'
    const suffix50 = 'ZYXWVUTSRQPONMLKJIHGFEDCBAzyxwvutsrqponmlkjihgfedc'
    const exactRaw = 'CoreGraphics \u2F42\u2F64 test' // Kangxi radicals ⽂ ⽤
    const pageText = `${prefix50}${exactRaw}${suffix50}`
    const anchor = selectionToAnchor({
      page: 4,
      clientRects: [{ left: 100 + 90, top: 50 + 120, right: 100 + 390, bottom: 50 + 150 }],
      slotRect,
      metrics: metrics150,
      pageText,
      startOffset: prefix50.length,
      endOffset: prefix50.length + exactRaw.length,
    })

    expect(anchor).not.toBeNull()
    expect(anchor!.v).toBe(1)
    expect(anchor!.page).toBe(4)
    expect(anchor!.rects).toEqual([[60, 700, 260, 720]])
    expect(anchor!.quote.exact).toBe('CoreGraphics 文用 test')
    expect(Array.from(anchor!.quote.prefix)).toHaveLength(32)
    expect(anchor!.quote.prefix).toBe(prefix50.slice(-32))
    expect(Array.from(anchor!.quote.suffix)).toHaveLength(32)
    expect(anchor!.quote.suffix).toBe(suffix50.slice(0, 32))
  })

  it('returns null when selection rects lie outside slot or quote is blank', () => {
    expect(
      selectionToAnchor({
        page: 1,
        clientRects: [{ left: 0, top: 0, right: 10, bottom: 10 }], // outside slotRect
        slotRect,
        metrics: metrics150,
        pageText: 'hello world',
        startOffset: 0,
        endOffset: 5,
      }),
    ).toBeNull()

    expect(
      selectionToAnchor({
        page: 1,
        clientRects: [{ left: 120, top: 70, right: 200, bottom: 90 }],
        slotRect,
        metrics: metrics150,
        pageText: '   ',
        startOffset: 0,
        endOffset: 3,
      }),
    ).toBeNull()
  })

  it('hit-tests screen clicks converted to PDF coordinates', () => {
    const pt = screenPointToPdfPoint(150, 135, metrics150)
    expect(pt).toEqual([100, 710])
    expect(hitTestPdfPoint(pt![0], pt![1], [[60, 700, 260, 720]])).toBe(true)
    expect(hitTestPdfPoint(10, 10, [[60, 700, 260, 720]])).toBe(false)
  })

  it('handles multibyte CJK code points accurately in buildQuoteContext', () => {
    const pageText = '甲'.repeat(40) + '关键结论' + '乙'.repeat(40)
    const q = buildQuoteContext(pageText, 40, 44)
    expect(q.exact).toBe('关键结论')
    expect(Array.from(q.prefix)).toHaveLength(32)
    expect(Array.from(q.suffix)).toHaveLength(32)
  })

  it('inserts spaces between cross-line and gapped Latin segments in PDF space but not between CJK segments', () => {
    const latin = joinTextSegmentsWithSpacing(
      [
        { text: 'hello', pdfRect: [72, 700, 112, 714] },
        { text: 'world', pdfRect: [122, 700, 162, 714] }, // horizontal gap in PDF pts
        { text: 'next', pdfRect: [72, 680, 112, 694] }, // new line in PDF pts
      ],
      0,
      2,
      2,
      4,
    )
    expect(latin.pageText).toBe('hello world next')
    expect(latin.pageText.slice(latin.startOffset, latin.endOffset)).toBe('llo world next')

    const cjk = joinTextSegmentsWithSpacing(
      [
        { text: '技术写作', pdfRect: [72, 700, 152, 714] },
        { text: '工作台', pdfRect: [72, 680, 132, 694] },
      ],
      0,
      2,
      1,
      3,
    )
    expect(cjk.pageText).toBe('技术写作工作台')
    expect(cjk.pageText.slice(cjk.startOffset, cjk.endOffset)).toBe('写作工作台')
  })

  it('projects rotated 90-degree viewport DOM rects back to PDF space for cross-span spacing', () => {
    const slotRect = { left: 40, top: 30, right: 1240, bottom: 930 }
    // 90-degree rotated viewport at scale 1.5: PDF x -> screen y, PDF y -> screen x.
    const rotatedMetrics: PdfPageViewportMetrics = {
      width: 800,
      height: 600,
      scale: 1.5,
      transform: [0, 1.5, 1.5, 0, 0, 0],
    }
    const toScreen = (pdf: [number, number, number, number]) => ({
      left: slotRect.left + pdf[1] * 1.5,
      top: slotRect.top + pdf[0] * 1.5,
      right: slotRect.left + pdf[3] * 1.5,
      bottom: slotRect.top + pdf[2] * 1.5,
    })

    // Same PDF line (y=[700,714]), adjacent spans with large screen-Y difference: no space.
    const r1 = clientRectToPdfRect(toScreen([72, 700, 120, 714]), slotRect, rotatedMetrics)
    const r2 = clientRectToPdfRect(toScreen([120, 700, 168, 714]), slotRect, rotatedMetrics)
    // Different PDF line (y=[676,690]): single space.
    const r3 = clientRectToPdfRect(toScreen([72, 676, 130, 690]), slotRect, rotatedMetrics)

    const joined = joinTextSegmentsWithSpacing(
      [
        { text: 'micro', pdfRect: r1 },
        { text: 'scope', pdfRect: r2 },
        { text: 'optics', pdfRect: r3 },
      ],
      0,
      0,
      2,
      6,
    )
    expect(joined.pageText).toBe('microscope optics')
    expect(joined.pageText.slice(joined.startOffset, joined.endOffset)).toBe('microscope optics')
  })
})

describe('PDF annotation quote relocation', () => {
  it('relocates a highlight on the same page when layout shifts and reflows across lines', () => {
    const anchor: AnnotationAnchorV1 = {
      v: 1,
      page: 2,
      rects: [[72, 600, 260, 614]],
      quote: {
        exact: 'writing-first technical workbench',
        prefix: 'We are building a ',
        suffix: ' with local Markdown files.',
      },
    }

    // Revised PDF shifts paragraph down and wraps the quote across two lines.
    const pages = new Map<number, PdfTextItem[]>([
      [
        2,
        [
          { str: 'We are building a writing-first', rect: [80, 520, 310, 534], hasEOL: true },
          {
            str: 'technical workbench with local Markdown files.',
            rect: [80, 502, 360, 516],
            hasEOL: true,
          },
        ],
      ],
    ])

    const res = relocateAnnotationInPages(anchor, pages, 5)
    expect(res.status).toBe('relocated')
    if (res.status === 'relocated') {
      expect(res.page).toBe(2)
      expect(res.rects).toHaveLength(2)
      // First line slice ("writing-first") is on the right portion of [80..310], y=[520..534]
      expect(res.rects[0][1]).toBe(520)
      expect(res.rects[0][3]).toBe(534)
      expect(res.rects[0][0]).toBeGreaterThan(180)
      // Second line slice ("technical workbench") is on the left portion of [80..360], y=[502..516]
      expect(res.rects[1][0]).toBe(80)
      expect(res.rects[1][1]).toBe(502)
      expect(res.rects[1][2]).toBeLessThan(260)
    }
  })

  it('disambiguates repeated quotes using prefix and suffix context', () => {
    const anchor: AnnotationAnchorV1 = {
      v: 1,
      page: 1,
      rects: [[72, 500, 120, 514]],
      quote: {
        exact: 'Theorem 1',
        prefix: 'Proof of ',
        suffix: ' follows directly.',
      },
    }

    const pages = new Map<number, PdfTextItem[]>([
      [
        1,
        [
          { str: 'See Theorem 1 in section two.', rect: [72, 700, 260, 714], hasEOL: true },
          { str: 'Proof of Theorem 1 follows directly.', rect: [72, 420, 300, 434], hasEOL: true },
        ],
      ],
    ])

    const res = relocateAnnotationInPages(anchor, pages, 3)
    expect(res.status).toBe('relocated')
    if (res.status === 'relocated') {
      expect(res.page).toBe(1)
      expect(res.rects).toHaveLength(1)
      // Matched the second occurrence at y=420..434, not the first at y=700..714.
      expect(res.rects[0][1]).toBe(420)
      expect(res.rects[0][3]).toBe(434)
    }
  })

  it('uses existing coordinates to break ties between identical repeated quotes', () => {
    const anchor: AnnotationAnchorV1 = {
      v: 1,
      page: 1,
      rects: [[104, 420, 140, 434]],
      quote: {
        exact: 'same',
        prefix: 'pre ',
        suffix: ' post',
      },
    }
    const pages = new Map<number, PdfTextItem[]>([
      [
        1,
        [
          { str: 'pre same post', rect: [72, 700, 180, 714], hasEOL: true },
          { str: 'pre same post', rect: [72, 420, 180, 434], hasEOL: true },
        ],
      ],
    ])

    const res = relocateAnnotationInPages(anchor, pages, 1)
    expect(res.status).toBe('relocated')
    if (res.status === 'relocated') {
      expect(res.rects).toHaveLength(1)
      expect(res.rects[0][1]).toBe(420)
      expect(res.rects[0][3]).toBe(434)
    }
  })

  it('picks the second repeated English quote when prefix ends and suffix starts with spaces', () => {
    const anchor: AnnotationAnchorV1 = {
      v: 1,
      page: 1,
      rects: [[72, 300, 180, 314]],
      quote: {
        exact: 'repeated phrase',
        prefix: 'unique context before ',
        suffix: ' unique context after.',
      },
    }

    const pages = new Map<number, PdfTextItem[]>([
      [
        1,
        [
          {
            str: 'completely different lead repeated phrase unrelated tail here.',
            rect: [72, 700, 420, 714],
            hasEOL: true,
          },
          {
            str: 'unique context before repeated phrase unique context after.',
            rect: [72, 420, 420, 434],
            hasEOL: true,
          },
        ],
      ],
    ])

    const res = relocateAnnotationInPages(anchor, pages, 1)
    expect(res.status).toBe('relocated')
    if (res.status === 'relocated') {
      expect(res.page).toBe(1)
      expect(res.rects).toHaveLength(1)
      expect(res.rects[0][1]).toBe(420)
      expect(res.rects[0][3]).toBe(434)
    }
  })

  it('finds a quote that shifted onto an adjacent page (page - 1 or page + 1)', () => {
    const anchor: AnnotationAnchorV1 = {
      v: 1,
      page: 3,
      rects: [[72, 100, 200, 114]],
      quote: {
        exact: 'shifted paragraph',
        prefix: 'Intro ',
        suffix: ' end.',
      },
    }

    const pages = new Map<number, PdfTextItem[]>([
      [2, [{ str: 'Unrelated page two.', rect: [72, 700, 200, 714], hasEOL: true }]],
      [3, [{ str: 'Page three after insertion.', rect: [72, 700, 240, 714], hasEOL: true }]],
      [4, [{ str: 'Intro shifted paragraph end.', rect: [72, 740, 280, 754], hasEOL: true }]],
    ])

    const res = relocateAnnotationInPages(anchor, pages, 5)
    expect(res.status).toBe('relocated')
    if (res.status === 'relocated') {
      expect(res.page).toBe(4)
      expect(res.rects).toHaveLength(1)
      expect(res.rects[0][1]).toBe(740)
    }
  })

  it('matches CJK text across line breaks and Kangxi radical normalization', () => {
    expect(normalizeForRelocation('技术写作 \n 工作台')).toBe('技术写作工作台')
    const anchor: AnnotationAnchorV1 = {
      v: 1,
      page: 1,
      rects: [[72, 600, 200, 614]],
      quote: {
        exact: '技术写作工作台',
        prefix: '这是一个',
        suffix: '的说明。',
      },
    }
    const pages = new Map<number, PdfTextItem[]>([
      [
        1,
        [
          { str: '这是一个技术写作', rect: [72, 580, 200, 594], hasEOL: true },
          { str: '工作台的说明。', rect: [72, 560, 180, 574], hasEOL: true },
        ],
      ],
    ])
    const res = relocateAnnotationInPages(anchor, pages, 1)
    expect(res.status).toBe('relocated')
    if (res.status === 'relocated') {
      expect(res.rects).toHaveLength(2)
    }
  })

  it('returns unlocated when quote is absent from original and adjacent pages', () => {
    const anchor: AnnotationAnchorV1 = {
      v: 1,
      page: 2,
      rects: [[72, 600, 200, 614]],
      quote: {
        exact: 'deleted sentence that no longer exists',
        prefix: '',
        suffix: '',
      },
    }
    const pages = new Map<number, PdfTextItem[]>([
      [1, [{ str: 'Page one content.', rect: [72, 700, 200, 714] }]],
      [2, [{ str: 'Completely rewritten page two.', rect: [72, 700, 260, 714] }]],
      [3, [{ str: 'Page three content.', rect: [72, 700, 200, 714] }]],
    ])
    expect(relocateAnnotationInPages(anchor, pages, 3)).toEqual({ status: 'unlocated' })
  })
})
