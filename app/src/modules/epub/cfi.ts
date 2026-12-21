// Pure, zero-dependency EPUB CFI (Canonical Fragment Identifier) generator and
// resolver for Reflowable EPUB chapters (ADR 0016 §2.3, Issue #150).
//
// Highlight-wrapper invariance:
// Both CFI generation and CFI resolution operate over a logical view of the
// chapter DOM that transparently flattens injected highlight wrapper elements
// (`<mark data-wb-epub-hl>`, `<mark data-wb-find-hl>`), merging adjacent text
// fragments back into single logical text chunks per W3C EPUB CFI 1.1. As a
// result, adding, removing, or overlapping highlights in a paragraph NEVER
// shifts or invalidates CFI paths or character offsets.

export const EPUB_HIGHLIGHT_ATTR = 'data-wb-epub-hl'
export const EPUB_FIND_HIGHLIGHT_ATTR = 'data-wb-find-hl'

export type TransparentElementPredicate = (el: Element) => boolean

/** Default predicate identifying injected non-semantic highlight wrappers. */
export function isTransparentHighlightElement(el: Element): boolean {
  return (
    el.hasAttribute(EPUB_HIGHLIGHT_ATTR) ||
    el.hasAttribute(EPUB_FIND_HIGHLIGHT_ATTR) ||
    el.hasAttribute('data-find-index') ||
    el.classList.contains('wb-epub-hl') ||
    el.classList.contains('wb-epub-find-hit') ||
    el.classList.contains('pica-epub-find-hit')
  )
}

export interface CfiPoint {
  /** Path steps starting from the chapter root (e.g. `[4, 12, 1]` for `body` -> 6th child -> 1st text chunk). */
  steps: number[]
  /** UTF-16 character offset within the target text chunk (undefined for element-only points). */
  offset?: number
}

export interface ParsedEpubCfi {
  /** 0-based spine index decoded from `/6/<2*(spineIndex+1)>!`. */
  spineIndex: number
  start: CfiPoint
  end: CfiPoint
  isRange: boolean
}

interface TextSegment {
  node: Text
  /** Cumulative UTF-16 start offset inside this logical text chunk. */
  startOffset: number
  length: number
}

interface LogicalChildren {
  /** 1-based real (non-transparent) element children: index `k-1` has CFI step `2*k`. */
  elements: Element[]
  /**
   * Logical text chunks keyed by odd CFI step (`1` before 1st element,
   * `3` between 1st and 2nd element, ..., `2*k + 1` after `k`-th element).
   */
  textChunks: Map<number, TextSegment[]>
}

function isElementNode(node: Node): node is Element {
  return node.nodeType === 1
}

function isTextNode(node: Node): node is Text {
  return node.nodeType === 3
}

function collectLogicalNodes(
  container: Element,
  isTransparent: TransparentElementPredicate,
  out: Array<Element | Text>,
): void {
  for (let child = container.firstChild; child; child = child.nextSibling) {
    if (isElementNode(child)) {
      if (isTransparent(child)) {
        collectLogicalNodes(child, isTransparent, out)
      } else {
        out.push(child)
      }
    } else if (isTextNode(child)) {
      out.push(child)
    }
  }
}

function getLogicalChildren(
  parent: Element,
  isTransparent: TransparentElementPredicate,
): LogicalChildren {
  const flat: Array<Element | Text> = []
  collectLogicalNodes(parent, isTransparent, flat)

  const elements: Element[] = []
  const textChunks = new Map<number, TextSegment[]>()
  let elemCount = 0

  for (const node of flat) {
    if (isElementNode(node)) {
      elemCount += 1
      elements.push(node)
    } else {
      const oddStep = elemCount * 2 + 1
      let list = textChunks.get(oddStep)
      if (!list) {
        list = []
        textChunks.set(oddStep, list)
      }
      const prev = list.length > 0 ? list[list.length - 1] : null
      const startOffset = prev ? prev.startOffset + prev.length : 0
      list.push({ node, startOffset, length: node.data.length })
    }
  }

  return { elements, textChunks }
}

function nearestRealAncestor(
  node: Node,
  body: Element,
  isTransparent: TransparentElementPredicate,
): Element | null {
  let cur: Node | null = isElementNode(node) ? node : node.parentNode
  while (cur) {
    if (cur === body) return body
    if (isElementNode(cur) && !isTransparent(cur)) return cur
    cur = cur.parentNode
  }
  return null
}

function elementStepsFromBody(
  el: Element,
  body: Element,
  isTransparent: TransparentElementPredicate,
): number[] | null {
  const rev: number[] = []
  let cur: Element | null = el
  while (cur && cur !== body) {
    if (isTransparent(cur)) {
      cur = cur.parentElement
      continue
    }
    const parent = nearestRealAncestor(cur.parentNode ?? body, body, isTransparent)
    if (!parent) return null
    const { elements } = getLogicalChildren(parent, isTransparent)
    const idx = elements.indexOf(cur)
    if (idx < 0) return null
    rev.push((idx + 1) * 2)
    cur = parent
  }
  if (cur !== body) return null
  rev.push(4) // <body> is step /4 under <html>
  rev.reverse()
  return rev
}

function findFirstTextIn(
  root: Node,
  isTransparent: TransparentElementPredicate,
): { node: Text; offset: number } | null {
  if (isTextNode(root)) return { node: root, offset: 0 }
  if (!isElementNode(root)) return null
  for (let c = root.firstChild; c; c = c.nextSibling) {
    const found = findFirstTextIn(c, isTransparent)
    if (found) return found
  }
  return null
}

function findLastTextIn(
  root: Node,
  isTransparent: TransparentElementPredicate,
): { node: Text; offset: number } | null {
  if (isTextNode(root)) return { node: root, offset: root.data.length }
  if (!isElementNode(root)) return null
  for (let c = root.lastChild; c; c = c.previousSibling) {
    const found = findLastTextIn(c, isTransparent)
    if (found) return found
  }
  return null
}

function normalizeBoundaryPoint(
  container: Node,
  offset: number,
  isEnd: boolean,
  body: Element,
  isTransparent: TransparentElementPredicate,
): { node: Node; offset: number } | null {
  if (container !== body && !body.contains(container)) return null
  if (isTextNode(container)) {
    const clamped = Math.max(0, Math.min(container.data.length, offset))
    return { node: container, offset: clamped }
  }
  if (!isElementNode(container)) return null

  const count = container.childNodes.length
  const clamped = Math.max(0, Math.min(count, offset))

  if (!isEnd) {
    // Prefer the first text node at or after `clamped`.
    for (let i = clamped; i < count; i++) {
      const hit = findFirstTextIn(container.childNodes[i], isTransparent)
      if (hit) return hit
    }
    for (let i = clamped - 1; i >= 0; i--) {
      const hit = findLastTextIn(container.childNodes[i], isTransparent)
      if (hit) return hit
    }
  } else {
    // Prefer the last text node before `clamped`.
    for (let i = clamped - 1; i >= 0; i--) {
      const hit = findLastTextIn(container.childNodes[i], isTransparent)
      if (hit) return hit
    }
    for (let i = clamped; i < count; i++) {
      const hit = findFirstTextIn(container.childNodes[i], isTransparent)
      if (hit) return hit
    }
  }

  return { node: container, offset: clamped }
}

function pointToCfi(
  rawContainer: Node,
  rawOffset: number,
  isEnd: boolean,
  body: Element,
  isTransparent: TransparentElementPredicate,
): CfiPoint | null {
  const norm = normalizeBoundaryPoint(rawContainer, rawOffset, isEnd, body, isTransparent)
  if (!norm) return null

  if (isTextNode(norm.node)) {
    const parent = nearestRealAncestor(norm.node, body, isTransparent)
    if (!parent) return null
    const parentSteps = elementStepsFromBody(parent, body, isTransparent)
    if (!parentSteps) return null
    const { textChunks } = getLogicalChildren(parent, isTransparent)
    for (const [oddStep, segments] of textChunks) {
      for (const seg of segments) {
        if (seg.node === norm.node) {
          return {
            steps: [...parentSteps, oddStep],
            offset: seg.startOffset + norm.offset,
          }
        }
      }
    }
    return null
  }

  if (isElementNode(norm.node)) {
    const realEl = nearestRealAncestor(norm.node, body, isTransparent)
    if (!realEl) return null
    const steps = elementStepsFromBody(realEl, body, isTransparent)
    if (!steps) return null
    return { steps }
  }

  return null
}

function formatPointTail(steps: readonly number[], offset?: number): string {
  const path = steps.map((s) => `/${s}`).join('')
  return offset !== undefined ? `${path}:${offset}` : path
}

/**
 * Generates a W3C EPUB CFI range string (`epubcfi(/6/<spineStep>!<parent>,<start>,<end>)`)
 * for a DOM `Range` inside a chapter document, transparently ignoring injected
 * highlight wrapper elements.
 */
export function cfiFromRange(
  spineIndex: number,
  range: Range,
  doc: Document,
  isTransparent: TransparentElementPredicate = isTransparentHighlightElement,
): string | null {
  if (!Number.isInteger(spineIndex) || spineIndex < 0) return null
  const body = doc.body
  if (!body) return null
  if (range.collapsed) return null

  const start = pointToCfi(range.startContainer, range.startOffset, false, body, isTransparent)
  const end = pointToCfi(range.endContainer, range.endOffset, true, body, isTransparent)
  if (!start || !end) return null

  // Longest common element-step prefix (always even steps, at least `[4]`).
  let commonLen = 0
  const maxCommon = Math.min(start.steps.length, end.steps.length)
  while (
    commonLen < maxCommon &&
    start.steps[commonLen] === end.steps[commonLen] &&
    start.steps[commonLen] % 2 === 0
  ) {
    commonLen += 1
  }
  if (commonLen === 0) return null

  const parentSteps = start.steps.slice(0, commonLen)
  const startTail = start.steps.slice(commonLen)
  const endTail = end.steps.slice(commonLen)

  const spineStep = (spineIndex + 1) * 2
  const parentPath = `/6/${spineStep}!${parentSteps.map((s) => `/${s}`).join('')}`
  return `epubcfi(${parentPath},${formatPointTail(startTail, start.offset)},${formatPointTail(endTail, end.offset)})`
}

/** Generates a single-point EPUB CFI (`epubcfi(/6/<spineStep>!/4/...)`) for a DOM boundary. */
export function cfiFromPoint(
  spineIndex: number,
  container: Node,
  offset: number,
  doc: Document,
  isTransparent: TransparentElementPredicate = isTransparentHighlightElement,
): string | null {
  if (!Number.isInteger(spineIndex) || spineIndex < 0) return null
  const body = doc.body
  if (!body) return null
  const pt = pointToCfi(container, offset, false, body, isTransparent)
  if (!pt) return null
  const spineStep = (spineIndex + 1) * 2
  return `epubcfi(/6/${spineStep}!${formatPointTail(pt.steps, pt.offset)})`
}

function parseLocalPath(raw: string): CfiPoint | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  // Optional trailing `:offset` (UTF-16 character offset).
  let pathPart = trimmed
  let offset: number | undefined
  const colonIdx = trimmed.lastIndexOf(':')
  if (colonIdx >= 0) {
    const offStr = trimmed.slice(colonIdx + 1)
    if (!/^\d+$/.test(offStr)) return null
    offset = Number.parseInt(offStr, 10)
    pathPart = trimmed.slice(0, colonIdx)
  }

  const steps: number[] = []
  if (pathPart.length > 0) {
    const re = /\/(\d+)(?:\[[^\]]*\])?/g
    let consumed = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(pathPart)) !== null) {
      if (m.index !== consumed) return null
      const step = Number.parseInt(m[1], 10)
      if (!Number.isFinite(step) || step <= 0) return null
      steps.push(step)
      consumed = re.lastIndex
    }
    if (consumed !== pathPart.length) return null
  }

  if (steps.length === 0 && offset === undefined) return null
  return { steps, offset }
}

function parseSpinePrefix(raw: string): { spineIndex: number; afterBang: string } | null {
  const bangIdx = raw.indexOf('!')
  if (bangIdx < 0) return null
  const before = raw.slice(0, bangIdx).trim()
  const afterBang = raw.slice(bangIdx + 1).trim()
  // Expect `/6/<evenSpineStep>` (optional `[id]` assertions ignored).
  const m = /^\/6(?:\[[^\]]*\])?\/(\d+)(?:\[[^\]]*\])?$/.exec(before)
  if (!m) return null
  const spineStep = Number.parseInt(m[1], 10)
  if (!Number.isFinite(spineStep) || spineStep < 2 || spineStep % 2 !== 0) return null
  return { spineIndex: spineStep / 2 - 1, afterBang }
}

/**
 * Parses an EPUB CFI string (with or without `epubcfi(...)` wrapper) supporting:
 * - Standard 3-part range: `epubcfi(/6/8!/4/12,/1:14,/1:52)`
 * - 2-part shorthand range: `epubcfi(/6/8!/4/12/1:14,/4/12/1:52)`
 * - 1-part point CFI: `epubcfi(/6/8!/4/12/1:14)`
 */
export function parseEpubCfi(cfi: string): ParsedEpubCfi | null {
  let body = cfi.trim()
  if (!body) return null
  if (body.startsWith('epubcfi(')) {
    if (!body.endsWith(')')) return null
    body = body.slice('epubcfi('.length, -1).trim()
  }
  if (!body) return null

  const parts = body.split(',')
  if (parts.length === 1) {
    const prefix = parseSpinePrefix(parts[0])
    if (!prefix) return null
    const pt = parseLocalPath(prefix.afterBang)
    if (!pt || pt.steps.length === 0) return null
    return { spineIndex: prefix.spineIndex, start: pt, end: pt, isRange: false }
  }

  if (parts.length === 2) {
    const prefix = parseSpinePrefix(parts[0])
    if (!prefix) return null
    const start = parseLocalPath(prefix.afterBang)
    const end = parseLocalPath(parts[1])
    if (!start || !end || start.steps.length === 0 || end.steps.length === 0) return null
    return { spineIndex: prefix.spineIndex, start, end, isRange: true }
  }

  if (parts.length === 3) {
    const prefix = parseSpinePrefix(parts[0])
    if (!prefix) return null
    const parent = prefix.afterBang ? parseLocalPath(prefix.afterBang) : { steps: [] }
    if (!parent || parent.offset !== undefined) return null
    const startRel = parseLocalPath(parts[1])
    const endRel = parseLocalPath(parts[2])
    if (!startRel || !endRel) return null
    const start: CfiPoint = {
      steps: [...parent.steps, ...startRel.steps],
      offset: startRel.offset,
    }
    const end: CfiPoint = {
      steps: [...parent.steps, ...endRel.steps],
      offset: endRel.offset,
    }
    if (start.steps.length === 0 || end.steps.length === 0) return null
    return { spineIndex: prefix.spineIndex, start, end, isRange: true }
  }

  return null
}

function resolveCfiPoint(
  body: Element,
  point: CfiPoint,
  isEnd: boolean,
  isTransparent: TransparentElementPredicate,
): { node: Node; offset: number } | null {
  if (point.steps.length === 0) return null
  let idx = 0
  if (point.steps[0] === 4) {
    idx = 1
  }

  let curEl: Element = body
  for (; idx < point.steps.length; idx++) {
    const step = point.steps[idx]
    const logical = getLogicalChildren(curEl, isTransparent)
    if (step % 2 === 0) {
      const elemIdx = step / 2 - 1
      if (elemIdx < 0 || elemIdx >= logical.elements.length) return null
      curEl = logical.elements[elemIdx]
    } else {
      // Odd step must be the terminal text-chunk step.
      if (idx !== point.steps.length - 1) return null
      const segments = logical.textChunks.get(step)
      if (!segments || segments.length === 0) return null
      const totalLen =
        segments[segments.length - 1].startOffset + segments[segments.length - 1].length
      const target = point.offset ?? (isEnd ? totalLen : 0)
      if (target < 0 || target > totalLen) return null

      // Locate the exact Text segment containing `target`.
      // At a boundary between two split segments (from a highlight wrapper),
      // `isEnd` prefers the end of the earlier segment while `!isEnd` prefers
      // the start of the later segment so the resolved range doesn't include
      // empty zero-length tails.
      for (let s = 0; s < segments.length; s++) {
        const seg = segments[s]
        const segEnd = seg.startOffset + seg.length
        if (isEnd) {
          if (target <= segEnd) {
            return { node: seg.node, offset: Math.max(0, target - seg.startOffset) }
          }
        } else if (target < segEnd || (target === segEnd && s === segments.length - 1)) {
          return { node: seg.node, offset: Math.max(0, target - seg.startOffset) }
        }
      }
      const last = segments[segments.length - 1]
      return { node: last.node, offset: last.length }
    }
  }

  // Element-only CFI point (no text step).
  return { node: curEl, offset: isEnd ? curEl.childNodes.length : 0 }
}

/**
 * Resolves an EPUB CFI back into a live DOM `Range` inside `doc`, transparently
 * traversing any injected highlight wrappers without offset drift.
 */
export function rangeFromEpubCfi(
  doc: Document,
  cfi: string,
  isTransparent: TransparentElementPredicate = isTransparentHighlightElement,
): Range | null {
  const body = doc.body
  if (!body) return null
  const parsed = parseEpubCfi(cfi)
  if (!parsed) return null

  const start = resolveCfiPoint(body, parsed.start, false, isTransparent)
  const end = resolveCfiPoint(body, parsed.end, true, isTransparent)
  if (!start || !end) return null

  const range = doc.createRange()
  try {
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
  } catch {
    return null
  }
  return range
}
