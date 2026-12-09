// Pure PDF annotation geometry, anchor construction, screen projection, and
// quote-based relocation (ADR 0009 §2.4). No DOM, no pdf.js dependency.
import type { AnnotationAnchorV1, AnnotationColor, PdfRect } from '../../platform/types'
import { normalizePdfText } from './layout'

export const ANNOTATION_COLORS: readonly AnnotationColor[] = ['yellow', 'green', 'blue', 'pink']
export const QUOTE_CONTEXT_LEN = 32

export interface RectLike {
  left: number
  top: number
  right: number
  bottom: number
}

export interface ScreenRect {
  left: number
  top: number
  width: number
  height: number
}

export type AffineTransform = readonly [number, number, number, number, number, number]

export interface PdfPageViewportMetrics {
  /** Natural page width in PDF points (at scale 1.0). */
  width: number
  /** Natural page height in PDF points (at scale 1.0). */
  height: number
  /** Current CSS scale factor. */
  scale: number
  /** Optional 6-element pdf.js viewport transform (PDF user space -> CSS viewport px). */
  transform?: AffineTransform
}

export interface PdfTextItem {
  str: string
  /** Bounding box in PDF page coordinates `[x1, y1, x2, y2]` (`x1 < x2, y1 < y2`). */
  rect: PdfRect
  hasEOL?: boolean
}

export type RelocationResult =
  { status: 'relocated'; page: number; rects: PdfRect[] } | { status: 'unlocated' }

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/** Standard unrotated PDF viewport transform: origin at bottom-left, +Y upward. */
export function defaultViewportTransform(height: number, scale: number): AffineTransform {
  return [scale, 0, 0, -scale, 0, height * scale]
}

function resolveTransform(metrics: PdfPageViewportMetrics): AffineTransform {
  return metrics.transform ?? defaultViewportTransform(metrics.height, metrics.scale)
}

function applyTransform(m: AffineTransform, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
}

function invertTransform(m: AffineTransform): AffineTransform | null {
  const det = m[0] * m[3] - m[1] * m[2]
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null
  const invDet = 1 / det
  const a = m[3] * invDet
  const b = -m[1] * invDet
  const c = -m[2] * invDet
  const d = m[0] * invDet
  const e = -(a * m[4] + c * m[5])
  const f = -(b * m[4] + d * m[5])
  return [a, b, c, d, e, f]
}

/** Converts a point in page-slot CSS px into PDF page coordinates. */
export function screenPointToPdfPoint(
  vx: number,
  vy: number,
  metrics: PdfPageViewportMetrics,
): [number, number] | null {
  const inv = invertTransform(resolveTransform(metrics))
  if (!inv) return null
  return applyTransform(inv, vx, vy)
}

/**
 * Merges overlapping or adjacent PDF rects on the same line so multi-span
 * pdf.js text selections produce clean, compact highlight bars.
 */
export function mergePdfRects(rects: readonly PdfRect[]): PdfRect[] {
  const valid = rects
    .filter((r) => r.every((n) => Number.isFinite(n)) && r[2] - r[0] > 0.25 && r[3] - r[1] > 0.25)
    .map((r): PdfRect => [round2(r[0]), round2(r[1]), round2(r[2]), round2(r[3])])

  if (valid.length <= 1) return valid

  // Sort top-to-bottom in visual reading order (higher y2 first in PDF coords),
  // then left-to-right (smaller x1 first).
  valid.sort((a, b) => {
    const midA = (a[1] + a[3]) * 0.5
    const midB = (b[1] + b[3]) * 0.5
    const minH = Math.min(a[3] - a[1], b[3] - b[1])
    if (Math.abs(midA - midB) > minH * 0.45) return midB - midA
    return a[0] - b[0]
  })

  const merged: PdfRect[] = [valid[0]]
  for (let i = 1; i < valid.length; i++) {
    const cur = valid[i]
    const prev = merged[merged.length - 1]
    const overlapY = Math.min(prev[3], cur[3]) - Math.max(prev[1], cur[1])
    const minH = Math.min(prev[3] - prev[1], cur[3] - cur[1])
    const sameLine = minH > 0 && overlapY >= minH * 0.55
    const horizGap = cur[0] - prev[2]
    if (sameLine && horizGap <= 4.0) {
      merged[merged.length - 1] = [
        round2(Math.min(prev[0], cur[0])),
        round2(Math.min(prev[1], cur[1])),
        round2(Math.max(prev[2], cur[2])),
        round2(Math.max(prev[3], cur[3])),
      ]
    } else {
      merged.push(cur)
    }
  }
  return merged
}

/**
 * Projects a single DOM client rect into PDF page coordinates `[x1, y1, x2, y2]`
 * (`x1 < x2, y1 < y2`) by inverse-transforming all four corners with the page's
 * viewport transform.
 */
export function clientRectToPdfRect(
  rect: RectLike,
  slotRect: RectLike,
  metrics: PdfPageViewportMetrics,
): PdfRect | null {
  const inv = invertTransform(resolveTransform(metrics))
  if (!inv) return null
  if (rect.right - rect.left <= 0 || rect.bottom - rect.top <= 0) return null

  const vx1 = rect.left - slotRect.left
  const vy1 = rect.top - slotRect.top
  const vx2 = rect.right - slotRect.left
  const vy2 = rect.bottom - slotRect.top

  const c1 = applyTransform(inv, vx1, vy1)
  const c2 = applyTransform(inv, vx2, vy1)
  const c3 = applyTransform(inv, vx1, vy2)
  const c4 = applyTransform(inv, vx2, vy2)

  const x1 = Math.min(c1[0], c2[0], c3[0], c4[0])
  const x2 = Math.max(c1[0], c2[0], c3[0], c4[0])
  const y1 = Math.min(c1[1], c2[1], c3[1], c4[1])
  const y2 = Math.max(c1[1], c2[1], c3[1], c4[1])
  if (
    !Number.isFinite(x1) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(x2) ||
    !Number.isFinite(y2) ||
    x2 <= x1 ||
    y2 <= y1
  ) {
    return null
  }
  return [x1, y1, x2, y2]
}

/**
 * Projects DOM client rects from a page selection into zoom-independent PDF
 * page coordinates `[x1, y1, x2, y2]` (`x1 < x2, y1 < y2`).
 */
export function clientRectsToPdfRects(
  clientRects: readonly RectLike[],
  slotRect: RectLike,
  metrics: PdfPageViewportMetrics,
): PdfRect[] {
  const inv = invertTransform(resolveTransform(metrics))
  if (!inv) return []

  const slotW = slotRect.right - slotRect.left
  const slotH = slotRect.bottom - slotRect.top
  if (!(slotW > 0 && slotH > 0)) return []

  const raw: PdfRect[] = []
  for (const r of clientRects) {
    const left = Math.max(slotRect.left, r.left)
    const right = Math.min(slotRect.right, r.right)
    const top = Math.max(slotRect.top, r.top)
    const bottom = Math.min(slotRect.bottom, r.bottom)
    if (right - left < 0.5 || bottom - top < 0.5) continue

    const vx1 = left - slotRect.left
    const vy1 = top - slotRect.top
    const vx2 = right - slotRect.left
    const vy2 = bottom - slotRect.top

    const c1 = applyTransform(inv, vx1, vy1)
    const c2 = applyTransform(inv, vx2, vy1)
    const c3 = applyTransform(inv, vx1, vy2)
    const c4 = applyTransform(inv, vx2, vy2)

    const x1 = Math.min(c1[0], c2[0], c3[0], c4[0])
    const x2 = Math.max(c1[0], c2[0], c3[0], c4[0])
    const y1 = Math.min(c1[1], c2[1], c3[1], c4[1])
    const y2 = Math.max(c1[1], c2[1], c3[1], c4[1])
    if (x2 - x1 > 0.25 && y2 - y1 > 0.25) {
      raw.push([x1, y1, x2, y2])
    }
  }
  return mergePdfRects(raw)
}

/**
 * Projects PDF-space rects into page-slot-relative CSS screen rectangles for
 * the current zoom/viewport transform.
 */
export function pdfRectsToScreenRects(
  rects: readonly PdfRect[],
  metrics: PdfPageViewportMetrics,
): ScreenRect[] {
  const m = resolveTransform(metrics)
  const out: ScreenRect[] = []
  for (const [x1, y1, x2, y2] of rects) {
    const c1 = applyTransform(m, x1, y1)
    const c2 = applyTransform(m, x2, y1)
    const c3 = applyTransform(m, x1, y2)
    const c4 = applyTransform(m, x2, y2)
    const left = Math.min(c1[0], c2[0], c3[0], c4[0])
    const right = Math.max(c1[0], c2[0], c3[0], c4[0])
    const top = Math.min(c1[1], c2[1], c3[1], c4[1])
    const bottom = Math.max(c1[1], c2[1], c3[1], c4[1])
    const width = right - left
    const height = bottom - top
    if (width > 0 && height > 0) {
      out.push({ left, top, width, height })
    }
  }
  return out
}

export function anchorToScreenRects(
  anchor: AnnotationAnchorV1,
  metrics: PdfPageViewportMetrics,
): ScreenRect[] {
  return pdfRectsToScreenRects(anchor.rects, metrics)
}

/** Hit-tests a PDF-space point against an annotation's rects (with small padding). */
export function hitTestPdfPoint(
  px: number,
  py: number,
  rects: readonly PdfRect[],
  pad = 1.5,
): boolean {
  for (const [x1, y1, x2, y2] of rects) {
    if (px >= x1 - pad && px <= x2 + pad && py >= y1 - pad && py <= y2 + pad) {
      return true
    }
  }
  return false
}

/** Takes the last `maxChars` Unicode code points of `s`. */
function tailCodePoints(s: string, maxChars: number): string {
  const cps = Array.from(s)
  return cps.length <= maxChars ? s : cps.slice(cps.length - maxChars).join('')
}

/** Takes the first `maxChars` Unicode code points of `s`. */
function headCodePoints(s: string, maxChars: number): string {
  const cps = Array.from(s)
  return cps.length <= maxChars ? s : cps.slice(0, maxChars).join('')
}

/**
 * Extracts normalized `{ exact, prefix, suffix }` (32 code points of context
 * on each side) from a page's text and selection offsets.
 */
export function buildQuoteContext(
  pageText: string,
  startOffset: number,
  endOffset: number,
  contextLen = QUOTE_CONTEXT_LEN,
): { exact: string; prefix: string; suffix: string } {
  const s = Math.max(0, Math.min(pageText.length, Math.min(startOffset, endOffset)))
  const e = Math.max(s, Math.min(pageText.length, Math.max(startOffset, endOffset)))
  const exact = normalizePdfText(pageText.slice(s, e))
  const prefix = tailCodePoints(normalizePdfText(pageText.slice(0, s)), contextLen)
  const suffix = headCodePoints(normalizePdfText(pageText.slice(e)), contextLen)
  return { exact, prefix, suffix }
}

/**
 * Builds an ADR 0009 §2.4 v1 anchor from DOM selection client rects and
 * page text offsets. Returns null when selection has no valid rects or text.
 */
export function selectionToAnchor(params: {
  page: number
  clientRects: readonly RectLike[]
  slotRect: RectLike
  metrics: PdfPageViewportMetrics
  pageText: string
  startOffset: number
  endOffset: number
  fallbackExact?: string
}): AnnotationAnchorV1 | null {
  if (!Number.isInteger(params.page) || params.page < 1) return null
  const rects = clientRectsToPdfRects(params.clientRects, params.slotRect, params.metrics)
  if (rects.length === 0) return null

  let quote = buildQuoteContext(params.pageText, params.startOffset, params.endOffset)
  if (!quote.exact.trim() && params.fallbackExact) {
    const exact = normalizePdfText(params.fallbackExact)
    if (!exact.trim()) return null
    const normPage = normalizePdfText(params.pageText)
    const idx = normPage.indexOf(exact)
    quote =
      idx >= 0
        ? buildQuoteContext(normPage, idx, idx + exact.length)
        : { exact, prefix: '', suffix: '' }
  }
  if (!quote.exact.trim()) return null

  return {
    v: 1,
    page: params.page,
    rects,
    quote,
  }
}

// ---- Quote-based relocation ----

const CJK_CHAR_RE = /[\u3000-\u303F\u3400-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/

function isCjkChar(ch: string): boolean {
  return ch.length > 0 && CJK_CHAR_RE.test(ch)
}

function isWhitespaceChar(ch: string): boolean {
  return ch.length > 0 && /\s/.test(ch)
}

export interface TextSegmentInput {
  text: string
  /** Optional bounding rect of the text node's element in PDF page coordinates `[x1, y1, x2, y2]`. */
  pdfRect?: PdfRect | null
  /** True when an explicit line break (`<br>`) appeared before this segment. */
  precededByBreak?: boolean
}

function pdfRectsNeedSpace(prevRect: PdfRect, curRect: PdfRect): boolean {
  const prevH = prevRect[3] - prevRect[1]
  const curH = curRect[3] - curRect[1]
  if (!(prevH > 0 && curH > 0)) return false
  const prevMidY = (prevRect[1] + prevRect[3]) * 0.5
  const curMidY = (curRect[1] + curRect[3]) * 0.5
  const sameLine = Math.abs(prevMidY - curMidY) < Math.max(2, prevH * 0.5)
  const gap = curRect[0] - prevRect[2]
  return !sameLine || gap > 1.5
}

function shouldInsertSpaceBetweenSegments(prev: TextSegmentInput, cur: TextSegmentInput): boolean {
  if (!prev.text || !cur.text) return false
  if (/\s$/.test(prev.text) || /^\s/.test(cur.text)) return false
  const prevCps = Array.from(prev.text)
  const curCps = Array.from(cur.text)
  const prevLast = prevCps[prevCps.length - 1] ?? ''
  const curFirst = curCps[0] ?? ''
  if (isCjkChar(prevLast) || isCjkChar(curFirst)) return false
  if (cur.precededByBreak) return true
  if (prev.pdfRect && cur.pdfRect && pdfRectsNeedSpace(prev.pdfRect, cur.pdfRect)) {
    return true
  }
  return false
}

/**
 * Joins text segments using the same PDF-coordinate inter-item spacing rules as
 * `indexPageTextItems` (vertical line breaks, horizontal gaps, `<br>`, and no
 * synthetic spaces adjacent to CJK) while mapping segment-local selection
 * offsets into the joined string.
 */
export function joinTextSegmentsWithSpacing(
  segments: readonly TextSegmentInput[],
  startSegIndex: number,
  startCharOffset: number,
  endSegIndex: number,
  endCharOffset: number,
): { pageText: string; startOffset: number; endOffset: number } {
  const parts: string[] = []
  let total = 0
  let prevNonEmpty: TextSegmentInput | null = null
  let startOffset = -1
  let endOffset = -1

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    if (seg.text.length > 0 && prevNonEmpty) {
      if (shouldInsertSpaceBetweenSegments(prevNonEmpty, seg)) {
        parts.push(' ')
        total += 1
      }
    }
    if (i === startSegIndex) {
      startOffset = total + Math.max(0, Math.min(seg.text.length, startCharOffset))
    }
    if (i === endSegIndex) {
      endOffset = total + Math.max(0, Math.min(seg.text.length, endCharOffset))
    }
    if (seg.text.length > 0) {
      parts.push(seg.text)
      total += seg.text.length
      prevNonEmpty = seg
    }
  }

  const pageText = parts.join('')
  return {
    pageText,
    startOffset: startOffset < 0 ? 0 : Math.max(0, Math.min(pageText.length, startOffset)),
    endOffset: endOffset < 0 ? pageText.length : Math.max(0, Math.min(pageText.length, endOffset)),
  }
}

/**
 * Normalizes text for layout-tolerant matching: NFKC Kangxi normalization,
 * collapsing whitespace runs to a single space, and omitting whitespace
 * adjacent to CJK characters so CJK line wraps never break matching.
 */
export function normalizeForRelocation(text: string): string {
  const nfkc = normalizePdfText(text)
  const chars = Array.from(nfkc)
  const out: string[] = []
  let pendingSpace = false

  for (const ch of chars) {
    if (isWhitespaceChar(ch)) {
      pendingSpace = true
      continue
    }
    if (pendingSpace && out.length > 0) {
      const prev = out[out.length - 1]
      if (!isCjkChar(prev) && !isCjkChar(ch)) {
        out.push(' ')
      }
    }
    pendingSpace = false
    out.push(ch)
  }
  return out.join('')
}

interface CharSource {
  itemIndex: number
  /** 0-based code-point index within the item's normalized string. */
  charIndex: number
  /** Total code points in the item's normalized string (>= 1). */
  itemLen: number
}

interface IndexedPageText {
  /** Normalized characters (joined string via `text`). */
  chars: string[]
  text: string
  /** Source item position for each char in `chars` (null for synthetic space). */
  sources: (CharSource | null)[]
}

function indexPageTextItems(items: readonly PdfTextItem[]): IndexedPageText {
  const chars: string[] = []
  const sources: (CharSource | null)[] = []
  let pendingSpace = false

  for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
    const item = items[itemIndex]
    const normStr = normalizePdfText(item.str)
    const itemCps = Array.from(normStr)
    const itemLen = Math.max(1, itemCps.length)

    // Between consecutive items, if previous item ended with EOL or items are
    // horizontally separated on the same/new line, treat as potential space.
    if (itemIndex > 0) {
      const prev = items[itemIndex - 1]
      if (prev.hasEOL || pdfRectsNeedSpace(prev.rect, item.rect)) {
        pendingSpace = true
      }
    }

    for (let charIndex = 0; charIndex < itemCps.length; charIndex++) {
      const ch = itemCps[charIndex]
      if (isWhitespaceChar(ch)) {
        pendingSpace = true
        continue
      }
      if (pendingSpace && chars.length > 0) {
        const prevCh = chars[chars.length - 1]
        if (!isCjkChar(prevCh) && !isCjkChar(ch)) {
          chars.push(' ')
          sources.push(null)
        }
      }
      pendingSpace = false
      chars.push(ch)
      sources.push({ itemIndex, charIndex, itemLen })
    }
  }

  return { chars, text: chars.join(''), sources }
}

/** Converts a UTF-16 code-unit index in `indexed.text` to code-point index in `indexed.chars`. */
function codeUnitToCodePointIndex(chars: readonly string[], targetUnit: number): number {
  let units = 0
  for (let i = 0; i < chars.length; i++) {
    if (units >= targetUnit) return i
    units += chars[i].length
  }
  return chars.length
}

function scoreContextMatch(
  pageChars: readonly string[],
  matchStartCp: number,
  matchEndCp: number,
  prefixChars: readonly string[],
  suffixChars: readonly string[],
  expectPrefixSpace: boolean,
  expectSuffixSpace: boolean,
): number {
  let score = 0

  // `normalizeForRelocation` trims outer whitespace on prefix/suffix; skip any
  // separating space right before/after the matched quote in `pageChars` so
  // character positions stay aligned (CJK already omits adjacent spaces).
  let pEnd = matchStartCp
  while (pEnd > 0 && pageChars[pEnd - 1] === ' ') pEnd--
  if (prefixChars.length > 0 && pEnd < matchStartCp === expectPrefixSpace) {
    score += 0.25
  }

  // Compare prefix backwards from pEnd.
  const pLen = Math.min(prefixChars.length, pEnd)
  let contiguousPrefix = 0
  for (let i = 1; i <= pLen; i++) {
    if (pageChars[pEnd - i] === prefixChars[prefixChars.length - i]) {
      score += 1
      if (contiguousPrefix === i - 1) contiguousPrefix = i
    }
  }
  score += contiguousPrefix * 0.5

  let sStart = matchEndCp
  while (sStart < pageChars.length && pageChars[sStart] === ' ') sStart++
  if (suffixChars.length > 0 && sStart > matchEndCp === expectSuffixSpace) {
    score += 0.25
  }

  // Compare suffix forwards from sStart.
  const sLen = Math.min(suffixChars.length, pageChars.length - sStart)
  let contiguousSuffix = 0
  for (let i = 0; i < sLen; i++) {
    if (pageChars[sStart + i] === suffixChars[i]) {
      score += 1
      if (contiguousSuffix === i) contiguousSuffix = i + 1
    }
  }
  score += contiguousSuffix * 0.5

  return score
}

function rectArea(rect: PdfRect): number {
  return Math.max(0, rect[2] - rect[0]) * Math.max(0, rect[3] - rect[1])
}

function rectIntersectionArea(a: PdfRect, b: PdfRect): number {
  const width = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]))
  const height = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]))
  return width * height
}

function rectSetOverlapRatio(reference: readonly PdfRect[], candidate: readonly PdfRect[]): number {
  const referenceArea = reference.reduce((sum, rect) => sum + rectArea(rect), 0)
  if (referenceArea <= 0) return 0
  let intersection = 0
  for (const a of reference) {
    for (const b of candidate) {
      intersection += rectIntersectionArea(a, b)
    }
  }
  return Math.min(1, intersection / referenceArea)
}

function rectsForSpan(
  items: readonly PdfTextItem[],
  sources: readonly (CharSource | null)[],
  startCp: number,
  endCp: number,
): PdfRect[] {
  // Group contiguous character ranges per itemIndex.
  const itemSpans = new Map<number, { minChar: number; maxChar: number; itemLen: number }>()
  for (let i = startCp; i < endCp; i++) {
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

  const raw: PdfRect[] = []
  for (const [itemIndex, span] of itemSpans) {
    const item = items[itemIndex]
    if (!item) continue
    const [ix1, iy1, ix2, iy2] = item.rect
    const w = ix2 - ix1
    if (!(w > 0 && iy2 > iy1)) continue
    const startFrac = span.minChar / span.itemLen
    const endFrac = span.maxChar / span.itemLen
    const rx1 = ix1 + w * startFrac
    const rx2 = ix1 + w * endFrac
    if (rx2 - rx1 > 0.25) {
      raw.push([rx1, iy1, rx2, iy2])
    }
  }
  return mergePdfRects(raw)
}

/**
 * Relocates an annotation's quote across the original page and its immediate
 * neighbors (`page`, `page - 1`, `page + 1`) when a PDF file's bytes changed
 * (`possiblyOutdated` per ADR 0005 §2.3 & ADR 0009 §2.4).
 */
export function relocateAnnotationInPages(
  anchor: AnnotationAnchorV1,
  pages: ReadonlyMap<number, readonly PdfTextItem[]>,
  totalPages: number,
): RelocationResult {
  const normExact = normalizeForRelocation(anchor.quote.exact)
  if (!normExact) return { status: 'unlocated' }

  const prefixChars = Array.from(normalizeForRelocation(anchor.quote.prefix))
  const suffixChars = Array.from(normalizeForRelocation(anchor.quote.suffix))
  const exactChars = Array.from(normExact)
  const exactCpLen = exactChars.length
  const expectPrefixSpace =
    prefixChars.length > 0 &&
    /\s$/.test(anchor.quote.prefix) &&
    !isCjkChar(prefixChars[prefixChars.length - 1]) &&
    !isCjkChar(exactChars[0])
  const expectSuffixSpace =
    suffixChars.length > 0 &&
    /^\s/.test(anchor.quote.suffix) &&
    !isCjkChar(exactChars[exactChars.length - 1]) &&
    !isCjkChar(suffixChars[0])

  const candidatePages: number[] = []
  for (const p of [anchor.page, anchor.page - 1, anchor.page + 1]) {
    if (p >= 1 && p <= totalPages && !candidatePages.includes(p)) {
      candidatePages.push(p)
    }
  }

  let best: { page: number; rects: PdfRect[]; score: number; overlap: number } | null = null

  for (const pageNum of candidatePages) {
    const items = pages.get(pageNum)
    if (!items || items.length === 0) continue
    const indexed = indexPageTextItems(items)
    if (!indexed.text) continue

    let searchFrom = 0
    while (searchFrom <= indexed.text.length - normExact.length) {
      const foundUnit = indexed.text.indexOf(normExact, searchFrom)
      if (foundUnit < 0) break

      const startCp = codeUnitToCodePointIndex(indexed.chars, foundUnit)
      const endCp = startCp + exactCpLen
      const rects = rectsForSpan(items, indexed.sources, startCp, endCp)
      if (rects.length > 0) {
        const ctxScore = scoreContextMatch(
          indexed.chars,
          startCp,
          endCp,
          prefixChars,
          suffixChars,
          expectPrefixSpace,
          expectSuffixSpace,
        )
        const pageBonus = pageNum === anchor.page ? 0.5 : 0
        const totalScore = ctxScore + pageBonus
        const overlap = pageNum === anchor.page ? rectSetOverlapRatio(anchor.rects, rects) : 0
        // Quote context is the primary evidence. When repeated text has identical
        // context, existing coordinates break the tie; this also preserves freshly
        // imported annotations whose hash already matches the current PDF exactly.
        if (
          !best ||
          totalScore > best.score ||
          (totalScore === best.score && overlap > best.overlap)
        ) {
          best = { page: pageNum, rects, score: totalScore, overlap }
        }
      }
      searchFrom = foundUnit + 1
    }
  }

  if (!best) return { status: 'unlocated' }
  return { status: 'relocated', page: best.page, rects: best.rects }
}
