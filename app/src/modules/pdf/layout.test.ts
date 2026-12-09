import { describe, it, expect } from 'vitest'
import {
  MAX_ZOOM,
  MIN_ZOOM,
  clampScale,
  computePageFraction,
  computePageOffsets,
  computeVisiblePages,
  formatZoomPercent,
  maxPageDimensions,
  normalizePdfText,
  parseReadingState,
  resolveRestoredScrollTop,
  resolveZoomScale,
  serializeReadingState,
  toggleZoomFit,
  zoomIn,
  zoomOut,
} from './layout'

describe('PDF visible-page virtualization', () => {
  it('renders only visible pages plus one before and after on a 320-page document', () => {
    const heights = Array.from({ length: 320 }, () => 800)

    // Top of document: page 1 visible -> render [1, 2]
    const top = computeVisiblePages(0, 600, heights)
    expect(top.visible).toEqual([1])
    expect(top.render).toEqual([1, 2])
    expect(top.currentPage).toBe(1)
    expect(top.render.length).toBeLessThanOrEqual(top.visible.length + 2)

    // Middle of document (page 150): render [149, 150, 151]
    const { tops } = computePageOffsets(heights)
    const mid = computeVisiblePages(tops[149] + 50, 600, heights)
    expect(mid.visible).toEqual([150])
    expect(mid.render).toEqual([149, 150, 151])
    expect(mid.currentPage).toBe(150)
    expect(mid.render.length).toBeLessThanOrEqual(mid.visible.length + 2)

    // Bottom of document (page 320): upper bound clamped at 320
    const bottom = computeVisiblePages(tops[319] + 100, 600, heights)
    expect(bottom.visible).toEqual([320])
    expect(bottom.render).toEqual([319, 320])
    expect(bottom.currentPage).toBe(320)
  })

  it('handles multi-page viewports and variable page heights', () => {
    const heights = [400, 900, 300, 500, 800]
    const { tops } = computePageOffsets(heights)

    // Viewport spanning boundary between pages 1 and 2, mostly on page 2
    const span = computeVisiblePages(tops[0] + 350, 600, heights)
    expect(span.visible).toEqual([1, 2])
    expect(span.currentPage).toBe(2)
    expect(span.render).toEqual([1, 2, 3])
    expect(span.render.length).toBeLessThanOrEqual(span.visible.length + 2)
  })

  it('handles empty documents and out-of-bounds scroll positions gracefully', () => {
    expect(computeVisiblePages(0, 600, [])).toEqual({ visible: [], render: [], currentPage: 1 })
    const heights = [500, 500]
    const pastBottom = computeVisiblePages(99999, 600, heights)
    expect(pastBottom.visible).toEqual([2])
    expect(pastBottom.render).toEqual([1, 2])
    expect(pastBottom.currentPage).toBe(2)
  })
})

describe('PDF zoom calculations', () => {
  it('resolves fit-width, fit-page, and explicit scale clamped to 50%-400%', () => {
    const letter = { width: 600, height: 800 }
    // Viewport 948x640 minus default padX=24*2=48, padY=20*2=40 -> 900x600
    expect(
      resolveZoomScale({ kind: 'fit-width' }, letter, { width: 948, height: 640 }),
    ).toBeCloseTo(1.5, 5)
    expect(resolveZoomScale({ kind: 'fit-page' }, letter, { width: 948, height: 640 })).toBeCloseTo(
      0.75,
      5,
    )

    // Clamping bounds
    expect(
      resolveZoomScale({ kind: 'scale', scale: 0.1 }, letter, { width: 800, height: 600 }),
    ).toBe(MIN_ZOOM)
    expect(
      resolveZoomScale({ kind: 'scale', scale: 10 }, letter, { width: 800, height: 600 }),
    ).toBe(MAX_ZOOM)
    expect(clampScale(Number.NaN)).toBe(1.0)
    expect(formatZoomPercent(1.25)).toBe('125%')
  })

  it('steps zoom in/out cleanly and toggles fit modes', () => {
    expect(zoomIn(1.0)).toEqual({ kind: 'scale', scale: 1.15 })
    expect(zoomIn(4.0)).toEqual({ kind: 'scale', scale: 4.0 })
    expect(zoomOut(1.0)).toEqual({ kind: 'scale', scale: 0.85 })
    expect(zoomOut(0.5)).toEqual({ kind: 'scale', scale: 0.5 })

    expect(toggleZoomFit({ kind: 'fit-width' })).toEqual({ kind: 'fit-page' })
    expect(toggleZoomFit({ kind: 'fit-page' })).toEqual({ kind: 'fit-width' })
    expect(toggleZoomFit({ kind: 'scale', scale: 1.5 })).toEqual({ kind: 'fit-width' })
  })

  it('computes stable monotonic maximum dimensions for mixed-size pages', () => {
    expect(
      maxPageDimensions([
        { width: 600, height: 800 },
        { width: 1200, height: 700 },
        { width: 500, height: 1100 },
      ]),
    ).toEqual({ width: 1200, height: 1100 })
    expect(maxPageDimensions([])).toEqual({ width: 612, height: 792 })
  })
})

describe('PDF reading-state serialization and page-anchored restore', () => {
  it('round-trips valid states including optional pageFraction and clamps out-of-range values', () => {
    const fw = serializeReadingState({
      v: 1,
      page: 12,
      zoom: { kind: 'fit-width' },
      scrollTop: 3456.7,
      pageFraction: 0.375,
    })
    expect(fw).toEqual({
      v: 1,
      page: 12,
      zoom: { kind: 'fit-width' },
      scrollTop: 3457,
      pageFraction: 0.375,
    })
    expect(parseReadingState(fw)).toEqual(fw)

    // Legacy state without pageFraction remains valid.
    const legacy = parseReadingState({
      v: 1,
      page: 5,
      zoom: { kind: 'fit-width' },
      scrollTop: 4200,
    })
    expect(legacy).toEqual({ v: 1, page: 5, zoom: { kind: 'fit-width' }, scrollTop: 4200 })

    const scaled = serializeReadingState({
      v: 1,
      page: 3,
      zoom: { kind: 'scale', scale: 5.5 },
      scrollTop: -10,
      pageFraction: 1.5,
    })
    expect(scaled).toEqual({
      v: 1,
      page: 3,
      zoom: { kind: 'scale', scale: 4 },
      scrollTop: 0,
      pageFraction: 0.9999,
    })
    expect(parseReadingState(scaled)).toEqual(scaled)
  })

  it('anchors restored scrollTop on the saved page across scale and mixed-height changes', () => {
    const narrowHeights = [400, 600, 300, 500, 400]
    const { tops } = computePageOffsets(narrowHeights)

    // With pageFraction: preserves intra-page offset on page 4 even when stale scrollTop is way off
    const withFrac = resolveRestoredScrollTop(
      { v: 1, page: 4, zoom: { kind: 'fit-width' }, scrollTop: 9999, pageFraction: 0.5 },
      narrowHeights,
    )
    expect(withFrac).toBe(tops[3] + 250)
    expect(computePageFraction(withFrac, 4, narrowHeights)).toBeCloseTo(0.5, 3)

    // Legacy state (no pageFraction) with stale scrollTop from a different scale -> anchors to page 4 top
    const legacyStale = resolveRestoredScrollTop(
      { v: 1, page: 4, zoom: { kind: 'fit-width' }, scrollTop: 9999 },
      narrowHeights,
    )
    expect(legacyStale).toBe(tops[3])

    // Legacy state whose scrollTop still falls inside page 4 keeps intra-page offset
    const legacyMatching = resolveRestoredScrollTop(
      { v: 1, page: 4, zoom: { kind: 'fit-width' }, scrollTop: tops[3] + 120 },
      narrowHeights,
    )
    expect(legacyMatching).toBe(tops[3] + 120)
  })

  it('rejects malformed or wrong-version payloads', () => {
    expect(parseReadingState(null)).toBeNull()
    expect(parseReadingState({})).toBeNull()
    expect(
      parseReadingState({ v: 2, page: 1, zoom: { kind: 'fit-width' }, scrollTop: 0 }),
    ).toBeNull()
    expect(
      parseReadingState({ v: 1, page: 0, zoom: { kind: 'fit-width' }, scrollTop: 0 }),
    ).toBeNull()
    expect(parseReadingState({ v: 1, page: 1, zoom: { kind: 'bogus' }, scrollTop: 0 })).toBeNull()
    expect(
      parseReadingState({ v: 1, page: 1, zoom: { kind: 'fit-width' }, scrollTop: -5 }),
    ).toBeNull()
  })
})

describe('PDF Unicode Kangxi text normalization', () => {
  it('normalizes Kangxi radical compatibility code points', () => {
    // U+2F42 ⽂ -> U+6587 文, U+2F64 ⽤ -> U+7528 用, U+2F47 ⽇ -> U+65E5 日
    expect(normalizePdfText('\u2F42\u2F64\u2F47')).toBe('文用日')
  })

  it('normalizes CJK Radicals Supplement code points', () => {
    // U+2E9F ⺟ -> U+6BCD 母
    expect(normalizePdfText('\u2E9F')).toBe('母')
  })

  it('preserves fullwidth CJK punctuation verbatim while normalizing Kangxi radicals', () => {
    const pureFullwidth = '标题：中文（示例），第一项；第二项！？'
    expect(normalizePdfText(pureFullwidth)).toBe(pureFullwidth)

    const mixed = '说明：中\u2F42（\u2F64例），\u2F47志：正常！'
    expect(normalizePdfText(mixed)).toBe('说明：中文（用例），日志：正常！')
  })
})
