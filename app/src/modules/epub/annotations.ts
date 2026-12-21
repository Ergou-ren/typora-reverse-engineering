// Pure EPUB annotation anchor construction, dual-anchor (CFI -> quote)
// relocation across current & neighboring chapters (ADR 0016 §2.3, ADR 0011,
// Issue #150), and non-destructive `<mark>` highlight rendering.
import type { AnnotationAnchor, AnnotationAnchorV2, AnnotationColor } from '../../platform/types'
import { normalizePdfText } from '../pdf/layout'
import {
  cfiFromRange,
  EPUB_HIGHLIGHT_ATTR,
  isTransparentHighlightElement,
  rangeFromEpubCfi,
  type TransparentElementPredicate,
} from './cfi'

export const EPUB_ANNOTATION_COLORS: readonly AnnotationColor[] = [
  'yellow',
  'green',
  'blue',
  'pink',
]
export const EPUB_QUOTE_CONTEXT_LEN = 32

export interface EpubQuote {
  exact: string
  prefix: string
  suffix: string
}

export type EpubRelocationResult =
  | {
      status: 'located'
      method: 'cfi'
      spineIndex: number
      chapterTitle: string
      cfi: string
      range: Range
    }
  | {
      status: 'relocated'
      method: 'quote'
      spineIndex: number
      chapterTitle: string
      cfi: string
      range: Range
    }
  | { status: 'unlocated' }

export interface EpubChapterSnapshot {
  spineIndex: number
  chapterTitle: string
  doc: Document
}

/** Runtime type guard narrowing an `AnnotationAnchor` to EPUB v2. */
export function isEpubAnchorV2(anchor: AnnotationAnchor): anchor is AnnotationAnchorV2 {
  return anchor.v === 2 && anchor.kind === 'epub'
}

function isWhitespaceChar(ch: string): boolean {
  return /\s/.test(ch)
}

function isCjkChar(ch: string): boolean {
  const cp = ch.codePointAt(0)
  if (cp === undefined) return false
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x3000 && cp <= 0x303f) ||
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xff00 && cp <= 0xffef)
  )
}

/**
 * Normalizes EPUB chapter text or quote excerpts for layout-tolerant matching:
 * Kangxi/NFKC normalization, collapsing whitespace runs to a single space, and
 * dropping spaces adjacent to CJK characters so XHTML line wraps never break matching.
 */
export function normalizeEpubQuoteText(text: string): string {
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

function isSkippedContentElement(el: Element): boolean {
  const tag = el.tagName.toLowerCase()
  return (
    tag === 'script' ||
    tag === 'style' ||
    tag === 'noscript' ||
    tag === 'template' ||
    tag === 'head'
  )
}

function isBlockBoundaryElement(el: Element): boolean {
  const tag = el.tagName.toLowerCase()
  return (
    tag === 'p' ||
    tag === 'div' ||
    tag === 'section' ||
    tag === 'article' ||
    tag === 'aside' ||
    tag === 'header' ||
    tag === 'footer' ||
    tag === 'blockquote' ||
    tag === 'pre' ||
    tag === 'li' ||
    tag === 'dt' ||
    tag === 'dd' ||
    tag === 'tr' ||
    tag === 'td' ||
    tag === 'th' ||
    tag === 'br' ||
    tag === 'hr' ||
    tag === 'h1' ||
    tag === 'h2' ||
    tag === 'h3' ||
    tag === 'h4' ||
    tag === 'h5' ||
    tag === 'h6'
  )
}

interface RawTextSlice {
  node: Text
  /** Synthetic space inserted before this node due to a block element boundary. */
  precededByBlockBreak: boolean
}

function collectChapterTextNodes(root: Element): RawTextSlice[] {
  const slices: RawTextSlice[] = []
  let pendingBreak = false

  function walk(node: Node): void {
    if (node.nodeType === 3) {
      const textNode = node as Text
      if (textNode.data.length > 0) {
        slices.push({ node: textNode, precededByBlockBreak: pendingBreak })
        pendingBreak = false
      }
      return
    }
    if (node.nodeType !== 1) return
    const el = node as Element
    if (isSkippedContentElement(el)) return
    const isBlock = isBlockBoundaryElement(el)
    if (isBlock && slices.length > 0) pendingBreak = true
    for (let c = el.firstChild; c; c = c.nextSibling) {
      walk(c)
    }
    if (isBlock && slices.length > 0) pendingBreak = true
  }

  walk(root)
  return slices
}

interface IndexedCharSource {
  node: Text
  /** Inclusive UTF-16 start offset inside `node.data`. */
  startOffset: number
  /** Exclusive UTF-16 end offset inside `node.data`. */
  endOffset: number
}

interface IndexedChapterText {
  chars: string[]
  text: string
  sources: (IndexedCharSource | null)[]
}

function indexChapterBody(body: Element): IndexedChapterText {
  const slices = collectChapterTextNodes(body)
  const chars: string[] = []
  const sources: (IndexedCharSource | null)[] = []
  let pendingSpace = false

  for (const slice of slices) {
    if (slice.precededByBlockBreak && chars.length > 0) {
      pendingSpace = true
    }
    const raw = slice.node.data
    // Walk raw UTF-16 code points so every normalized char maps accurately back
    // to its exact `[startOffset, endOffset)` inside `slice.node.data`.
    let utf16 = 0
    while (utf16 < raw.length) {
      const cp = raw.codePointAt(utf16)!
      const rawStep = cp > 0xffff ? 2 : 1
      const rawChar = raw.slice(utf16, utf16 + rawStep)
      const norm = normalizePdfText(rawChar)
      const normChars = Array.from(norm)
      const charStart = utf16
      const charEnd = utf16 + rawStep
      utf16 = charEnd

      for (const ch of normChars) {
        if (isWhitespaceChar(ch)) {
          pendingSpace = true
          continue
        }
        if (pendingSpace && chars.length > 0) {
          const prev = chars[chars.length - 1]
          if (!isCjkChar(prev) && !isCjkChar(ch)) {
            chars.push(' ')
            sources.push(null)
          }
        }
        pendingSpace = false
        chars.push(ch)
        sources.push({ node: slice.node, startOffset: charStart, endOffset: charEnd })
      }
    }
  }

  return { chars, text: chars.join(''), sources }
}

/**
 * Extracts `{ exact, prefix, suffix }` quote context around a DOM `Range`
 * inside `doc.body`, taking up to `contextLen` characters before and after.
 */
export function extractQuoteFromRange(
  doc: Document,
  range: Range,
  contextLen = EPUB_QUOTE_CONTEXT_LEN,
): EpubQuote | null {
  const body = doc.body
  if (!body || range.collapsed) return null
  const exact = range.toString().trim()
  if (!exact) return null

  // Collect full body text in document order and compute start/end offsets of `range`.
  const preRange = doc.createRange()
  preRange.setStart(body, 0)
  preRange.setEnd(range.startContainer, range.startOffset)
  const beforeRaw = preRange.toString()

  const postRange = doc.createRange()
  postRange.setStart(range.endContainer, range.endOffset)
  postRange.setEnd(body, body.childNodes.length)
  const afterRaw = postRange.toString()

  const beforeCompact = beforeRaw.replace(/\s+/g, ' ')
  const afterCompact = afterRaw.replace(/\s+/g, ' ')

  const beforeCps = Array.from(beforeCompact)
  const afterCps = Array.from(afterCompact)
  const prefix = beforeCps.slice(Math.max(0, beforeCps.length - contextLen)).join('')
  const suffix = afterCps.slice(0, contextLen).join('')

  return { exact, prefix, suffix }
}

/**
 * Builds a validated EPUB `v: 2` annotation anchor from a live selection `Range`
 * inside a chapter document.
 */
export function buildEpubAnnotationAnchor(args: {
  spineIndex: number
  chapterTitle: string
  range: Range
  doc: Document
  isTransparent?: TransparentElementPredicate
}): AnnotationAnchorV2 | null {
  const quote = extractQuoteFromRange(args.doc, args.range)
  if (!quote) return null
  const cfi = cfiFromRange(
    args.spineIndex,
    args.range,
    args.doc,
    args.isTransparent ?? isTransparentHighlightElement,
  )
  if (!cfi) return null
  return {
    v: 2,
    kind: 'epub',
    spineIndex: args.spineIndex,
    chapterTitle: args.chapterTitle,
    cfi,
    quote,
  }
}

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

  let pEnd = matchStartCp
  while (pEnd > 0 && pageChars[pEnd - 1] === ' ') pEnd--
  if (prefixChars.length > 0 && pEnd < matchStartCp === expectPrefixSpace) {
    score += 0.25
  }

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

interface QuoteCandidate {
  range: Range
  score: number
}

function findBestQuoteRangeInDoc(doc: Document, quote: EpubQuote): QuoteCandidate | null {
  const body = doc.body
  if (!body) return null
  const needle = normalizeEpubQuoteText(quote.exact)
  if (!needle) return null

  const indexed = indexChapterBody(body)
  if (!indexed.text) return null

  const prefixNorm = normalizeEpubQuoteText(quote.prefix)
  const suffixNorm = normalizeEpubQuoteText(quote.suffix)
  const prefixChars = Array.from(prefixNorm)
  const suffixChars = Array.from(suffixNorm)
  const expectPrefixSpace = /\s$/.test(quote.prefix)
  const expectSuffixSpace = /^\s/.test(quote.suffix)

  let best: QuoteCandidate | null = null
  let from = 0
  while (from <= indexed.text.length - needle.length) {
    const idx = indexed.text.indexOf(needle, from)
    if (idx < 0) break
    const startCp = codeUnitToCodePointIndex(indexed.chars, idx)
    const endCp = codeUnitToCodePointIndex(indexed.chars, idx + needle.length)

    // Find first and last non-synthetic source char inside `[startCp, endCp)`.
    let firstSrc: IndexedCharSource | null = null
    let lastSrc: IndexedCharSource | null = null
    for (let i = startCp; i < endCp; i++) {
      const s = indexed.sources[i]
      if (s) {
        if (!firstSrc) firstSrc = s
        lastSrc = s
      }
    }

    if (firstSrc && lastSrc) {
      const range = doc.createRange()
      range.setStart(firstSrc.node, firstSrc.startOffset)
      range.setEnd(lastSrc.node, lastSrc.endOffset)
      const score = scoreContextMatch(
        indexed.chars,
        startCp,
        endCp,
        prefixChars,
        suffixChars,
        expectPrefixSpace,
        expectSuffixSpace,
      )
      if (!best || score > best.score) {
        best = { range, score }
      }
    }
    from = idx + 1
  }

  return best
}

/**
 * Resolves an EPUB `v: 2` annotation inside a single mounted chapter document:
 * 1. Fast path: resolve `anchor.cfi` and verify normalized text matches `anchor.quote.exact`.
 * 2. Fallback: relocate by `anchor.quote` (`exact` + `prefix`/`suffix` scoring)
 *    and compute an updated CFI.
 */
export function resolveEpubAnnotationInChapter(
  doc: Document,
  spineIndex: number,
  chapterTitle: string,
  anchor: AnnotationAnchorV2,
  options?: {
    preferQuote?: boolean
    isTransparent?: TransparentElementPredicate
  },
): EpubRelocationResult {
  const isTransparent = options?.isTransparent ?? isTransparentHighlightElement
  const expectedNorm = normalizeEpubQuoteText(anchor.quote.exact)
  if (!expectedNorm) return { status: 'unlocated' }

  // 1. Primary CFI path (skipped only if caller explicitly forces quote relocation,
  // e.g. when the file content hash changed — `possiblyOutdated`).
  if (!options?.preferQuote && anchor.spineIndex === spineIndex) {
    const cfiRange = rangeFromEpubCfi(doc, anchor.cfi, isTransparent)
    if (cfiRange && !cfiRange.collapsed) {
      const resolvedNorm = normalizeEpubQuoteText(cfiRange.toString())
      if (resolvedNorm === expectedNorm) {
        return {
          status: 'located',
          method: 'cfi',
          spineIndex,
          chapterTitle: chapterTitle || anchor.chapterTitle,
          cfi: anchor.cfi,
          range: cfiRange,
        }
      }
    }
  }

  // 2. Fallback quote relocation path.
  const match = findBestQuoteRangeInDoc(doc, anchor.quote)
  if (!match) return { status: 'unlocated' }
  const updatedCfi = cfiFromRange(spineIndex, match.range, doc, isTransparent)
  if (!updatedCfi) return { status: 'unlocated' }

  return {
    status: 'relocated',
    method: 'quote',
    spineIndex,
    chapterTitle: chapterTitle || anchor.chapterTitle,
    cfi: updatedCfi,
    range: match.range,
  }
}

/**
 * Dual-anchor relocation across the annotation's recorded chapter and its
 * immediate neighbors (`spineIndex`, `spineIndex - 1`, `spineIndex + 1`)
 * per ADR 0016 §2.3 & ADR 0011.
 */
export function relocateEpubAnnotationAcrossChapters(
  anchor: AnnotationAnchorV2,
  chapters: ReadonlyMap<number, EpubChapterSnapshot>,
  options?: {
    possiblyOutdated?: boolean
    isTransparent?: TransparentElementPredicate
  },
): EpubRelocationResult {
  const isTransparent = options?.isTransparent ?? isTransparentHighlightElement
  const home = chapters.get(anchor.spineIndex)

  // Fast path: when hash has not changed, try exact CFI in the recorded chapter first.
  if (!options?.possiblyOutdated && home) {
    const expectedNorm = normalizeEpubQuoteText(anchor.quote.exact)
    const cfiRange = rangeFromEpubCfi(home.doc, anchor.cfi, isTransparent)
    if (
      cfiRange &&
      !cfiRange.collapsed &&
      normalizeEpubQuoteText(cfiRange.toString()) === expectedNorm
    ) {
      return {
        status: 'located',
        method: 'cfi',
        spineIndex: home.spineIndex,
        chapterTitle: home.chapterTitle || anchor.chapterTitle,
        cfi: anchor.cfi,
        range: cfiRange,
      }
    }
  }

  // Quote fallback: score candidates in recorded chapter + neighbors (`spineIndex ± 1`).
  const searchOrder = [anchor.spineIndex, anchor.spineIndex - 1, anchor.spineIndex + 1]
  let best: { chapter: EpubChapterSnapshot; candidate: QuoteCandidate; distance: number } | null =
    null

  for (const idx of searchOrder) {
    const chap = chapters.get(idx)
    if (!chap) continue
    const candidate = findBestQuoteRangeInDoc(chap.doc, anchor.quote)
    if (!candidate) continue
    const distance = Math.abs(idx - anchor.spineIndex)
    if (
      !best ||
      candidate.score > best.candidate.score ||
      (candidate.score === best.candidate.score && distance < best.distance)
    ) {
      best = { chapter: chap, candidate, distance }
    }
  }

  if (!best) return { status: 'unlocated' }
  const updatedCfi = cfiFromRange(
    best.chapter.spineIndex,
    best.candidate.range,
    best.chapter.doc,
    isTransparent,
  )
  if (!updatedCfi) return { status: 'unlocated' }

  return {
    status: 'relocated',
    method: 'quote',
    spineIndex: best.chapter.spineIndex,
    chapterTitle: best.chapter.chapterTitle || anchor.chapterTitle,
    cfi: updatedCfi,
    range: best.candidate.range,
  }
}

/**
 * Wraps the text segments covered by `range` with `<mark>` elements carrying
 * `data-wb-epub-hl="<annotationId>"` and `data-color="<color>"`.
 *
 * Safe for cross-element selections and multiple/overlapping highlights in the
 * same paragraph: `cfi.ts` treats `[data-wb-epub-hl]` as transparent so CFI
 * indices remain invariant.
 */
export function applyEpubHighlight(
  doc: Document,
  range: Range,
  annotationId: string,
  color: AnnotationColor,
): HTMLElement[] {
  if (range.collapsed) return []
  const body = doc.body
  if (!body) return []

  // Snapshot all intersecting text slices BEFORE mutating the DOM.
  const slices: Array<{ node: Text; start: number; end: number }> = []
  const walker = doc.createTreeWalker(body, 4 /* NodeFilter.SHOW_TEXT */)
  let current: Node | null
  while ((current = walker.nextNode()) !== null) {
    const textNode = current as Text
    if (textNode.data.length === 0) continue
    const parentEl = textNode.parentElement
    if (parentEl && isSkippedContentElement(parentEl)) continue

    let intersects = false
    try {
      intersects = range.intersectsNode(textNode)
    } catch {
      intersects = false
    }
    if (!intersects) continue

    const start = textNode === range.startContainer ? range.startOffset : 0
    const end = textNode === range.endContainer ? range.endOffset : textNode.data.length
    if (end > start) {
      slices.push({ node: textNode, start, end })
    }
  }

  const created: HTMLElement[] = []
  for (const slice of slices) {
    let target = slice.node
    let len = slice.end - slice.start
    if (slice.start > 0) {
      target = target.splitText(slice.start)
    }
    if (len < target.data.length) {
      target.splitText(len)
    }
    if (target.data.length === 0) continue

    const mark = doc.createElement('mark')
    mark.className = 'wb-epub-hl'
    mark.setAttribute(EPUB_HIGHLIGHT_ATTR, annotationId)
    mark.setAttribute('data-color', color)
    target.parentNode?.insertBefore(mark, target)
    mark.appendChild(target)
    created.push(mark)
  }

  return created
}

function escapeAttrValue(val: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(val)
  }
  return val.replace(/["\\]/g, '\\$&')
}

/** Removes all (or one specific annotation's) `<mark data-wb-epub-hl>` wrappers cleanly. */
export function clearEpubHighlights(doc: Document, annotationId?: string): void {
  const selector = annotationId
    ? `mark[${EPUB_HIGHLIGHT_ATTR}="${escapeAttrValue(annotationId)}"]`
    : `mark[${EPUB_HIGHLIGHT_ATTR}]`
  const marks = Array.from(doc.querySelectorAll<HTMLElement>(selector))
  const touchedParents = new Set<Node>()
  for (const mark of marks) {
    const parent = mark.parentNode
    if (!parent) continue
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark)
    }
    parent.removeChild(mark)
    touchedParents.add(parent)
  }
  for (const parent of touchedParents) {
    if ('normalize' in parent && typeof parent.normalize === 'function') {
      parent.normalize()
    }
  }
}

/** Updates the color attribute on an existing rendered highlight without re-wrapping. */
export function updateEpubHighlightColor(
  doc: Document,
  annotationId: string,
  color: AnnotationColor,
): void {
  const selector = `mark[${EPUB_HIGHLIGHT_ATTR}="${escapeAttrValue(annotationId)}"]`
  for (const mark of doc.querySelectorAll<HTMLElement>(selector)) {
    mark.setAttribute('data-color', color)
  }
}

/** Scrolls the first `<mark>` of `annotationId` into view and briefly flashes it. */
export function flashEpubHighlight(
  doc: Document,
  annotationId: string,
  durationMs = 1400,
): boolean {
  const selector = `mark[${EPUB_HIGHLIGHT_ATTR}="${escapeAttrValue(annotationId)}"]`
  const marks = Array.from(doc.querySelectorAll<HTMLElement>(selector))
  if (marks.length === 0) return false

  marks[0].scrollIntoView?.({ block: 'center', behavior: 'smooth' })
  for (const m of marks) {
    m.classList.remove('wb-epub-hl-flash')
    void m.offsetWidth
    m.classList.add('wb-epub-hl-flash')
  }
  setTimeout(() => {
    for (const m of marks) m.classList.remove('wb-epub-hl-flash')
  }, durationMs)
  return true
}
