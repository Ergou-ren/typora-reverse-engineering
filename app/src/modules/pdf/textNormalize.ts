// Pure PDF search text normalization, cross-line matching, and original-offset
// / PDF-rect mapping (ADR 0005 §2.5, ADR 0009 §2.6). No DOM, no pdf.js.
import type { PdfRect } from '../../platform/types'
import { mergePdfRects, type PdfTextItem } from './annotations'

export interface NormalizedPdfText {
  text: string
  /** Inclusive start UTF-16 offset in original text for each UTF-16 unit in `text`. */
  origStarts: number[]
  /** Exclusive end UTF-16 offset in original text for each UTF-16 unit in `text`. */
  origEnds: number[]
}

export interface TextSpan {
  start: number
  end: number
}

export interface PdfTextSearchOptions {
  caseSensitive?: boolean
  wholeWord?: boolean
}

export interface PageTextCharSource {
  itemIndex: number
  /** 0-based UTF-16 offset inside `items[itemIndex].str`. */
  charIndex: number
  /** Total UTF-16 length of `items[itemIndex].str` (>= 1). */
  itemLen: number
}

export interface JoinedPdfPageText {
  rawText: string
  /** Source item offset for each UTF-16 code unit in `rawText` (null for synthetic separators). */
  sources: (PageTextCharSource | null)[]
}

export function isCjkChar(ch: string): boolean {
  if (!ch) return false
  const cp = ch.codePointAt(0)!
  return (
    (cp >= 0x3000 && cp <= 0x303f) ||
    (cp >= 0x3400 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff00 && cp <= 0xffef) ||
    (cp >= 0x20000 && cp <= 0x2ffff)
  )
}

function isSelectiveNfkcCodePoint(cp: number): boolean {
  return (
    (cp >= 0x2e80 && cp <= 0x2eff) ||
    (cp >= 0x2f00 && cp <= 0x2fdf) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfb00 && cp <= 0xfb06)
  )
}

/**
 * Selectively NFKC-normalizes Kangxi radicals, CJK radicals supplement, CJK
 * compatibility ideographs, and Latin typographic ligatures while preserving
 * fullwidth CJK punctuation (matching `normalizeExcerptText` and Rust `text_norm`).
 */
export function selectiveNfkcChar(ch: string): string {
  const cp = ch.codePointAt(0)
  if (cp === undefined || !isSelectiveNfkcCodePoint(cp)) return ch
  return ch.normalize('NFKC')
}

function isLineHyphen(ch: string): boolean {
  return ch === '-' || ch === '\u00ad' || ch === '\u2010'
}

function isWhitespace(ch: string): boolean {
  return /^\p{White_Space}$/u.test(ch)
}

function isHorizontalWs(ch: string): boolean {
  return isWhitespace(ch) && ch !== '\n' && ch !== '\r'
}

/**
 * Normalizes PDF text-layer text for indexing and cross-line search while
 * preserving a UTF-16 code-unit map back to exact original positions:
 * - Selective NFKC (Kangxi radicals, CJK compatibility ideographs, Latin ligatures)
 * - Removes line-ending hyphens (`-` immediately followed by a line break)
 * - Collapses line breaks and whitespace runs to a single space
 * - Omits spaces across line breaks between CJK characters
 * - Preserves fullwidth CJK punctuation
 */
export function normalizePdfSearchText(raw: string): NormalizedPdfText {
  const units: Array<{ ch: string; start: number; end: number }> = []
  let offset = 0
  for (const ch of raw) {
    units.push({ ch, start: offset, end: offset + ch.length })
    offset += ch.length
  }

  let text = ''
  const origStarts: number[] = []
  const origEnds: number[] = []

  let i = 0
  let lastOutChar = ''
  let pendingWs: { start: number; end: number; hasNewline: boolean } | null = null

  while (i < units.length) {
    const cur = units[i]

    // Line-ending hyphen immediately followed by a newline (`algo-\nrithm`).
    if (
      isLineHyphen(cur.ch) &&
      lastOutChar !== '' &&
      pendingWs === null &&
      i + 1 < units.length &&
      (units[i + 1].ch === '\n' || units[i + 1].ch === '\r')
    ) {
      i += 1
      if (units[i].ch === '\r' && i + 1 < units.length && units[i + 1].ch === '\n') {
        i += 2
      } else {
        i += 1
      }
      while (i < units.length && isHorizontalWs(units[i].ch)) {
        i += 1
      }
      continue
    }

    if (isWhitespace(cur.ch)) {
      const isNl = cur.ch === '\n' || cur.ch === '\r'
      if (pendingWs) {
        pendingWs.end = cur.end
        if (isNl) pendingWs.hasNewline = true
      } else {
        pendingWs = { start: cur.start, end: cur.end, hasNewline: isNl }
      }
      i += 1
      continue
    }

    const norm = selectiveNfkcChar(cur.ch)
    const normChars = Array.from(norm)
    const firstNormChar = normChars[0] ?? cur.ch

    if (pendingWs) {
      if (
        lastOutChar !== '' &&
        !(pendingWs.hasNewline && isCjkChar(lastOutChar) && isCjkChar(firstNormChar))
      ) {
        text += ' '
        origStarts.push(pendingWs.start)
        origEnds.push(pendingWs.end)
      }
      pendingWs = null
    }

    text += norm
    for (let u = 0; u < norm.length; u++) {
      origStarts.push(cur.start)
      origEnds.push(cur.end)
    }
    lastOutChar = normChars[normChars.length - 1] ?? cur.ch
    i += 1
  }

  return { text, origStarts, origEnds }
}

/** Maps a non-empty UTF-16 range `[start, end)` in `norm.text` back to original offsets. */
export function mapNormalizedRangeToOriginal(
  norm: NormalizedPdfText,
  start: number,
  end: number,
): TextSpan | null {
  if (start < 0 || end <= start || end > norm.text.length) return null
  return {
    start: norm.origStarts[start],
    end: norm.origEnds[end - 1],
  }
}

function isWordChar(ch: string): boolean {
  if (!ch) return false
  return /^[\p{Alphabetic}\p{N}_]$/u.test(ch)
}

function prevCodePoint(s: string, index: number): string {
  if (index <= 0) return ''
  const cp = s.codePointAt(index - 1)
  if (cp === undefined) return ''
  // If index-1 is a low surrogate, step back one more code unit.
  if (cp >= 0xdc00 && cp <= 0xdfff && index >= 2) {
    const full = s.codePointAt(index - 2)
    if (full !== undefined) return String.fromCodePoint(full)
  }
  return String.fromCodePoint(cp)
}

function nextCodePoint(s: string, index: number): string {
  if (index >= s.length) return ''
  const cp = s.codePointAt(index)
  return cp === undefined ? '' : String.fromCodePoint(cp)
}

function checkWordBoundaries(
  haystack: string,
  start: number,
  end: number,
  needle: string,
): boolean {
  const first = nextCodePoint(needle, 0)
  const last = prevCodePoint(needle, needle.length)
  if (isWordChar(first) && isWordChar(prevCodePoint(haystack, start))) return false
  if (isWordChar(last) && isWordChar(nextCodePoint(haystack, end))) return false
  return true
}

function lowercaseWithMap(s: string): { lower: string; starts: number[]; ends: number[] } {
  let lower = ''
  const starts: number[] = []
  const ends: number[] = []
  let idx = 0
  for (const ch of s) {
    const end = idx + ch.length
    // Fold Greek final sigma (ς, U+03C2) to medial sigma (σ, U+03C3) so
    // char-by-char lowercasing matches Rust `lowercase_with_map`.
    const lc = ch.toLowerCase().replaceAll('\u03c2', '\u03c3')
    lower += lc
    for (let u = 0; u < lc.length; u++) {
      starts.push(idx)
      ends.push(end)
    }
    idx = end
  }
  return { lower, starts, ends }
}

/**
 * Finds all non-overlapping matches of `query` in `rawText` after applying
 * selective NFKC and cross-line normalization, returning highlight spans in
 * `rawText`'s original UTF-16 coordinates.
 */
export function findPdfSearchMatches(
  rawText: string,
  query: string,
  opts: PdfTextSearchOptions = {},
): TextSpan[] {
  const normQuery = normalizePdfSearchText(query).text
  if (!normQuery || !rawText) return []
  const norm = normalizePdfSearchText(rawText)
  if (!norm.text) return []

  const caseSensitive = Boolean(opts.caseSensitive)
  const wholeWord = Boolean(opts.wholeWord)
  const out: TextSpan[] = []
  let lastOrigEnd = 0

  if (caseSensitive) {
    let from = 0
    while (from <= norm.text.length - normQuery.length) {
      const start = norm.text.indexOf(normQuery, from)
      if (start < 0) break
      const end = start + normQuery.length
      if (!wholeWord || checkWordBoundaries(norm.text, start, end, normQuery)) {
        const mapped = mapNormalizedRangeToOriginal(norm, start, end)
        if (mapped && mapped.start >= lastOrigEnd) {
          out.push(mapped)
          lastOrigEnd = mapped.end
        }
        from = end
      } else {
        from = start + (nextCodePoint(norm.text, start).length || 1)
      }
    }
  } else {
    const { lower, starts, ends } = lowercaseWithMap(norm.text)
    const needleLower = lowercaseWithMap(normQuery).lower
    if (!needleLower) return []
    let from = 0
    while (from <= lower.length - needleLower.length) {
      const lstart = lower.indexOf(needleLower, from)
      if (lstart < 0) break
      const lend = lstart + needleLower.length
      const normStart = starts[lstart]
      const normEnd = ends[lend - 1]
      if (!wholeWord || checkWordBoundaries(norm.text, normStart, normEnd, normQuery)) {
        const mapped = mapNormalizedRangeToOriginal(norm, normStart, normEnd)
        if (mapped && mapped.start >= lastOrigEnd) {
          out.push(mapped)
          lastOrigEnd = mapped.end
        }
        let nextFrom = lend
        while (nextFrom < starts.length && starts[nextFrom] < normEnd) {
          nextFrom += 1
        }
        from = nextFrom
      } else {
        from = lstart + (nextCodePoint(lower, lstart).length || 1)
      }
    }
  }

  return out
}

function itemsShareLine(prev: PdfRect, cur: PdfRect): boolean {
  const prevH = prev[3] - prev[1]
  const curH = cur[3] - cur[1]
  if (!(prevH > 0 && curH > 0)) return true
  const prevMidY = (prev[1] + prev[3]) * 0.5
  const curMidY = (cur[1] + cur[3]) * 0.5
  return Math.abs(prevMidY - curMidY) < Math.max(2, Math.min(prevH, curH) * 0.5)
}

/**
 * Joins pdf.js `PdfTextItem[]` into raw text preserving line breaks (`hasEOL`
 * or vertical baseline jumps) and horizontal gaps while mapping each UTF-16
 * code unit back to its source item.
 */
export function joinPdfTextItemsToRaw(items: readonly PdfTextItem[]): JoinedPdfPageText {
  let rawText = ''
  const sources: (PageTextCharSource | null)[] = []

  for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
    const item = items[itemIndex]
    if (!item.str) continue

    if (rawText.length > 0) {
      const prev = items[itemIndex - 1]
      const sameLine = itemsShareLine(prev.rect, item.rect)
      if (prev.hasEOL || !sameLine) {
        rawText += '\n'
        sources.push(null)
      } else {
        const gap = item.rect[0] - prev.rect[2]
        if (
          gap > 1.5 &&
          !/\p{White_Space}$/u.test(rawText) &&
          !/^\p{White_Space}/u.test(item.str)
        ) {
          rawText += ' '
          sources.push(null)
        }
      }
    }

    const itemLen = item.str.length
    rawText += item.str
    for (let charIndex = 0; charIndex < itemLen; charIndex++) {
      sources.push({ itemIndex, charIndex, itemLen })
    }
  }

  return { rawText, sources }
}

/** Extracts normalized, cross-line-ready text for a PDF page to store in `pdf_text`. */
export function extractNormalizedPdfPageText(items: readonly PdfTextItem[]): string {
  const { rawText } = joinPdfTextItemsToRaw(items)
  return normalizePdfSearchText(rawText).text
}

/**
 * Finds all matches of `query` on a PDF page's `PdfTextItem[]` (supporting
 * selective NFKC, cross-line phrases, line-ending hyphens, and CJK line wraps)
 * and projects each match back to zoom-independent PDF-space rectangles.
 */
export function findSearchMatchRectsOnPage(
  items: readonly PdfTextItem[],
  query: string,
  opts: PdfTextSearchOptions = {},
): PdfRect[][] {
  if (items.length === 0 || !query.trim()) return []
  const { rawText, sources } = joinPdfTextItemsToRaw(items)
  const spans = findPdfSearchMatches(rawText, query, opts)
  if (spans.length === 0) return []

  const results: PdfRect[][] = []
  for (const span of spans) {
    const itemSpans = new Map<number, { minChar: number; maxChar: number; itemLen: number }>()
    for (let i = span.start; i < span.end; i++) {
      const src = sources[i]
      if (!src) continue
      const existing = itemSpans.get(src.itemIndex)
      if (!existing) {
        itemSpans.set(src.itemIndex, {
          minChar: src.charIndex,
          maxChar: src.charIndex + 1,
          itemLen: src.itemLen,
        })
      } else {
        existing.minChar = Math.min(existing.minChar, src.charIndex)
        existing.maxChar = Math.max(existing.maxChar, src.charIndex + 1)
      }
    }

    const rawRects: PdfRect[] = []
    for (const [itemIndex, s] of itemSpans) {
      const item = items[itemIndex]
      if (!item) continue
      const [ix1, iy1, ix2, iy2] = item.rect
      const w = ix2 - ix1
      if (!(w > 0 && iy2 > iy1)) continue
      const rx1 = ix1 + w * (s.minChar / s.itemLen)
      const rx2 = ix1 + w * (s.maxChar / s.itemLen)
      if (rx2 - rx1 > 0.25) {
        rawRects.push([rx1, iy1, rx2, iy2])
      }
    }
    const merged = mergePdfRects(rawRects)
    if (merged.length > 0) results.push(merged)
  }

  return results
}
