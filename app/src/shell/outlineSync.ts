// Pure outline active-row synchronization & viewport top-line helpers (Issue #284).
// Keeps geometry math, Click-Pin resolution, and multi-kind (Markdown/PDF/EPUB/
// Table/MindMap) matching decoupled from React for deterministic unit testing.
import { currentHeadingIndex } from '../modules/markdown/outline'
import type { StructureNode } from './types'

export interface OutlineViewLike {
  readonly state: {
    readonly doc: {
      readonly length: number
      readonly lines: number
      lineAt(pos: number): { readonly number: number }
    }
    readonly selection?: {
      readonly main: { readonly head: number }
    }
  }
  readonly contentDOM: { getBoundingClientRect(): { readonly top: number } }
  readonly documentTop?: number
  lineBlockAtHeight(height: number): { readonly from: number }
}

export interface OutlineScrollerLike {
  readonly scrollTop: number
  getBoundingClientRect(): { readonly top: number; readonly height: number }
}

export interface OutlineRowLike {
  readonly node: StructureNode
  readonly flatIndex: number
  readonly key: string
}

export type OutlinePin =
  | { kind: 'markdown'; key: string; line: number }
  | { kind: 'pdf'; key: string; page: number }
  | { kind: 'epub'; key: string; spineIndex: number }
  | { kind: 'table'; key: string; sheetIndex: number }
  | { kind: 'mindmap'; key: string; nodeId: string }

/**
 * Computes the 1-based document line currently near the top of `scroller` using
 * CodeMirror's `lineBlockAtHeight` (replacing fragile `document.elementFromPoint`
 * + `posAtDOM` hit-testing). Returns `null` when layout/geometry is unavailable
 * so callers preserve the previous active heading instead of snapping back to H1.
 */
export function computeTopVisibleLine(
  view: OutlineViewLike | null | undefined,
  scroller: OutlineScrollerLike | null | undefined,
  topOffset = 24,
): number | null {
  if (!view || !scroller) return null
  const doc = view.state?.doc
  if (!doc || doc.lines <= 0) return null
  try {
    const scrollerRect = scroller.getBoundingClientRect()
    const contentTop =
      typeof view.documentTop === 'number' && Number.isFinite(view.documentTop)
        ? view.documentTop
        : view.contentDOM.getBoundingClientRect().top
    const hasLayout = scrollerRect.height > 0 || scrollerRect.top !== 0 || contentTop !== 0
    const height = hasLayout
      ? Math.max(0, scrollerRect.top - contentTop + topOffset)
      : Math.max(0, scroller.scrollTop + topOffset)
    const block = view.lineBlockAtHeight(height)
    const clampedPos = Math.min(Math.max(0, block.from), doc.length)
    return doc.lineAt(clampedPos).number
  } catch {
    return null
  }
}

/** Returns the 1-based line of the primary cursor in `view`, or `null` if unavailable. */
export function cursorLineOfView(view: OutlineViewLike | null | undefined): number | null {
  if (!view) return null
  const doc = view.state?.doc
  const head = view.state?.selection?.main?.head
  if (!doc || doc.lines <= 0 || typeof head !== 'number') return null
  try {
    const clamped = Math.min(Math.max(0, head), doc.length)
    return doc.lineAt(clamped).number
  } catch {
    return null
  }
}

/** True when a keyboard event inside the editor represents cursor navigation
 * that may move the caret across Markdown sections. */
export function isOutlineNavigationKey(key: string): boolean {
  return (
    key === 'ArrowUp' ||
    key === 'ArrowDown' ||
    key === 'ArrowLeft' ||
    key === 'ArrowRight' ||
    key === 'PageUp' ||
    key === 'PageDown' ||
    key === 'Home' ||
    key === 'End'
  )
}

/**
 * Finds the active PDF outline row for `currentPage`: the last outline item in
 * document order whose `page <= currentPage`, or `-1` before the first bookmark.
 */
export function resolvePdfActiveRowIndex(
  rows: readonly OutlineRowLike[],
  currentPage: number,
): number {
  let matched = -1
  for (let i = 0; i < rows.length; i++) {
    const p = rows[i].node.page
    if (p !== undefined && p <= currentPage) {
      matched = rows[i].flatIndex
    }
  }
  return matched
}

export interface ResolveActiveOutlineParams {
  isMd: boolean
  headings: StructureNode[]
  allRows: readonly OutlineRowLike[]
  currentLine: number
  pin: OutlinePin | null
  pdfPage?: number
  epubSpine?: number
  tableSheet?: number
  mindmapNodeId?: string
}

/**
 * Resolves the active `flatIndex` in `OutlinePanel` across Markdown, PDF, EPUB,
 * Table, and MindMap cards, honoring an active Click-Pin when the target row
 * still exists and has not been superseded by card navigation.
 */
export function resolveActiveOutlineIndex(params: ResolveActiveOutlineParams): number {
  const {
    isMd,
    headings,
    allRows,
    currentLine,
    pin,
    pdfPage,
    epubSpine,
    tableSheet,
    mindmapNodeId,
  } = params

  if (isMd) {
    if (pin?.kind === 'markdown') {
      const exactKey = allRows.find((r) => r.key === pin.key)
      if (exactKey) return exactKey.flatIndex
      const exactLine = allRows.find((r) => r.node.line === pin.line)
      if (exactLine) return exactLine.flatIndex
    }
    return currentHeadingIndex(headings, currentLine)
  }

  if (pdfPage !== undefined) {
    if (pin?.kind === 'pdf') {
      const exact = allRows.find((r) => r.key === pin.key)
      if (exact) return exact.flatIndex
    }
    return resolvePdfActiveRowIndex(allRows, pdfPage)
  }

  if (epubSpine !== undefined) {
    if (pin?.kind === 'epub') {
      const exact = allRows.find((r) => r.key === pin.key)
      if (exact) return exact.flatIndex
    }
    const found = allRows.find((r) => r.node.spineIndex === epubSpine)
    return found ? found.flatIndex : -1
  }

  if (tableSheet !== undefined) {
    if (pin?.kind === 'table') {
      const exact = allRows.find((r) => r.key === pin.key)
      if (exact) return exact.flatIndex
    }
    const found = allRows.find((r) => r.node.sheetIndex === tableSheet)
    return found ? found.flatIndex : -1
  }

  if (mindmapNodeId !== undefined) {
    if (pin?.kind === 'mindmap') {
      const exact = allRows.find((r) => r.key === pin.key)
      if (exact) return exact.flatIndex
    }
    const found = allRows.find((r) => r.node.nodeId === mindmapNodeId)
    return found ? found.flatIndex : -1
  }

  // Fallback for mock/minimal non-MD cards without a state accessor: still honor pin
  if (pin) {
    const exact = allRows.find((r) => r.key === pin.key)
    if (exact) return exact.flatIndex
  }
  return -1
}
