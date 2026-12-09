// Pure helpers for PDF document find (ADR 0009 §2.3). Page scanning and
// projection reuse the same normalization as global PDF search, so typed
// queries match across pdf.js text items, line wraps, and selective NFKC
// compatibility characters.
import type { PdfRect } from '../../platform/types'
import type { PdfTextItem } from './annotations'
import { findSearchMatchRectsOnPage, type PdfTextSearchOptions } from './textNormalize'

export interface PdfDocumentFindMatch {
  /** 1-based PDF page number. */
  page: number
  /** Zoom-independent PDF-space rectangles for one match. */
  rects: PdfRect[]
}

export function findDocumentMatchesOnPage(
  items: readonly PdfTextItem[],
  page: number,
  query: string,
  opts: PdfTextSearchOptions = {},
): PdfDocumentFindMatch[] {
  return findSearchMatchRectsOnPage(items, query, opts).map((rects) => ({ page, rects }))
}

/** Circular next/previous index. A negative current index means no match has
 * been activated yet: next chooses the first, previous the last. */
export function stepMatchIndex(current: number, total: number, direction: 1 | -1): number {
  if (total <= 0) return -1
  if (current < 0 || current >= total) return direction === 1 ? 0 : total - 1
  return (current + direction + total) % total
}
