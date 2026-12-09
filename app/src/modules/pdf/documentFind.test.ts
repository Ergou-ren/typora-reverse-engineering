import { describe, expect, it } from 'vitest'
import { findDocumentMatchesOnPage, stepMatchIndex } from './documentFind'
import type { PdfTextItem } from './annotations'

describe('PDF document find pure helpers', () => {
  const items: PdfTextItem[] = [
    { str: 'The quick brown ', rect: [72, 700, 180, 714], hasEOL: false },
    { str: 'fox jumps', rect: [180, 700, 250, 714], hasEOL: true },
  ]

  it('returns PDF-space match rectangles for matches across pdf.js text items', () => {
    const matches = findDocumentMatchesOnPage(items, 7, 'brown fox')
    expect(matches).toHaveLength(1)
    expect(matches[0].page).toBe(7)
    expect(matches[0].rects.length).toBeGreaterThan(0)
    expect(matches[0].rects[0][1]).toBe(700)
  })

  it('honors caseSensitive and wholeWord options', () => {
    const page: PdfTextItem[] = [
      { str: 'Cat cat concatenate', rect: [72, 700, 220, 714], hasEOL: true },
    ]
    expect(findDocumentMatchesOnPage(page, 1, 'cat')).toHaveLength(3)
    expect(findDocumentMatchesOnPage(page, 1, 'cat', { wholeWord: true })).toHaveLength(2)
    expect(
      findDocumentMatchesOnPage(page, 1, 'Cat', { caseSensitive: true, wholeWord: true }),
    ).toHaveLength(1)
  })

  it('steps circularly and starts at first or last when nothing is active', () => {
    expect(stepMatchIndex(-1, 3, 1)).toBe(0)
    expect(stepMatchIndex(-1, 3, -1)).toBe(2)
    expect(stepMatchIndex(2, 3, 1)).toBe(0)
    expect(stepMatchIndex(0, 3, -1)).toBe(2)
    expect(stepMatchIndex(0, 0, 1)).toBe(-1)
  })
})
