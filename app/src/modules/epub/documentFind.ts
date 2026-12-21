// Cross-chapter plain-text search and in-iframe highlight rendering for EPUB
// cards (Issue #149, ADR 0016). Reuses `findPdfSearchMatches` from
// `../pdf/textNormalize` so selective NFKC and CJK whitespace normalization stay
// consistent across PDF and EPUB without pulling in `pdfjs-dist`.
import {
  findPdfSearchMatches,
  type PdfTextSearchOptions,
  type TextSpan,
} from '../pdf/textNormalize'

export interface EpubFindMatch {
  spineIndex: number
  /** 0-based index of this match within its chapter. */
  localIndex: number
  start: number
  end: number
}

const MARK_CLASS = 'pica-epub-find-hit'
const ACTIVE_CLASS = 'is-active'

/**
 * Extracts searchable plain text from an EPUB chapter's sanitized body HTML
 * (or raw XHTML) using DOMParser without mounting an iframe.
 */
export function extractChapterPlainText(xhtmlOrBodyHtml: string): string {
  if (!xhtmlOrBodyHtml) return ''
  const parser = new DOMParser()
  const doc = parser.parseFromString(xhtmlOrBodyHtml, 'text/html')
  for (const el of Array.from(doc.querySelectorAll('script, style, noscript, head'))) {
    el.remove()
  }
  return doc.body?.textContent ?? ''
}

/**
 * Finds all normalized matches in a single chapter's plain text.
 */
export function findMatchesInChapterText(
  spineIndex: number,
  plainText: string,
  query: string,
  opts: PdfTextSearchOptions = {},
): EpubFindMatch[] {
  const spans: TextSpan[] = findPdfSearchMatches(plainText, query, opts)
  return spans.map((s, localIndex) => ({
    spineIndex,
    localIndex,
    start: s.start,
    end: s.end,
  }))
}

/**
 * Removes all find `<mark>` wrappers from an iframe document and normalizes
 * adjacent text nodes back together cleanly.
 */
export function clearFindHighlightsInDocument(doc: Document): void {
  const marks = Array.from(doc.querySelectorAll(`mark.${MARK_CLASS}`))
  if (marks.length === 0) return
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
    if (typeof (parent as Element).normalize === 'function') {
      ;(parent as Element).normalize()
    }
  }
}

interface TextSegment {
  node: Text
  start: number
  end: number
}

function collectBodyTextSegments(doc: Document): { text: string; segments: TextSegment[] } {
  const body = doc.body
  if (!body) return { text: '', segments: [] }
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  const segments: TextSegment[] = []
  let text = ''
  let node: Node | null = walker.nextNode()
  while (node) {
    const t = node as Text
    const val = t.nodeValue ?? ''
    if (val.length > 0) {
      const start = text.length
      text += val
      segments.push({ node: t, start, end: text.length })
    }
    node = walker.nextNode()
  }
  return { text, segments }
}

/**
 * Highlights all matches of `query` inside `doc.body` using `<mark>` elements,
 * marks `activeLocalIndex` with `.is-active`, and scrolls the active hit into
 * view. Returns the total number of matches highlighted in this document.
 */
export function highlightFindMatchesInDocument(
  doc: Document,
  query: string,
  activeLocalIndex: number,
  opts: PdfTextSearchOptions = {},
): number {
  clearFindHighlightsInDocument(doc)
  if (!query.trim() || !doc.body) return 0

  const { text, segments } = collectBodyTextSegments(doc)
  if (!text || segments.length === 0) return 0

  const spans = findPdfSearchMatches(text, query, opts)
  if (spans.length === 0) return 0

  let activeMark: HTMLElement | null = null

  // Wrap in reverse offset order so earlier text-node offsets stay valid.
  for (let matchIdx = spans.length - 1; matchIdx >= 0; matchIdx--) {
    const span = spans[matchIdx]
    const isActive = matchIdx === activeLocalIndex

    for (let segIdx = segments.length - 1; segIdx >= 0; segIdx--) {
      const seg = segments[segIdx]
      if (seg.end <= span.start || seg.start >= span.end) continue

      const localStart = Math.max(0, span.start - seg.start)
      const localEnd = Math.min(seg.end - seg.start, span.end - seg.start)
      if (localEnd <= localStart) continue

      const textNode = seg.node
      if (!textNode.parentNode) continue

      let target = textNode
      if (localEnd < target.data.length) {
        target.splitText(localEnd)
      }
      if (localStart > 0) {
        target = target.splitText(localStart)
      }

      const mark = doc.createElement('mark')
      mark.className = isActive ? `${MARK_CLASS} ${ACTIVE_CLASS}` : MARK_CLASS
      mark.setAttribute('data-find-index', String(matchIdx))
      target.parentNode!.insertBefore(mark, target)
      mark.appendChild(target)
      if (isActive && !activeMark) {
        activeMark = mark
      }
    }
  }

  if (activeMark && typeof activeMark.scrollIntoView === 'function') {
    activeMark.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }
  return spans.length
}
