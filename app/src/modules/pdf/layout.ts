// Pure PDF reader math: visible-page virtualization window, zoom calculations,
// reading-state serialization, and NFKC text normalization. No DOM, no pdf.js.

export type ZoomMode =
  { kind: 'fit-width' } | { kind: 'fit-page' } | { kind: 'scale'; scale: number }

export interface PageDimension {
  /** Page width in CSS px at scale 1.0 (PDF points). */
  width: number
  /** Page height in CSS px at scale 1.0 (PDF points). */
  height: number
}

export interface PdfReadingState {
  v: 1
  /** 1-based current page number. */
  page: number
  zoom: ZoomMode
  /** Vertical scroll offset in CSS px (kept for backward compatibility). */
  scrollTop: number
  /** Optional intra-page scroll fraction in [0, 1) within `page`. */
  pageFraction?: number
}

export const MIN_ZOOM = 0.5
export const MAX_ZOOM = 4.0
export const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.85, 1.0, 1.15, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 4.0]
export const PAGE_GAP = 16
export const VIEWPORT_PAD_X = 24
export const VIEWPORT_PAD_Y = 20

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return 1.0
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale))
}

export function clampPage(page: number, totalPages: number): number {
  if (totalPages <= 0) return 1
  const rounded = Math.trunc(page)
  if (!Number.isFinite(rounded) || rounded < 1) return 1
  return Math.min(totalPages, rounded)
}

/**
 * Returns the maximum width and height across known page dimensions, used as a
 * stable monotonic reference for document-level fit-width / fit-page scaling.
 */
export function maxPageDimensions(dims: readonly PageDimension[]): PageDimension {
  if (dims.length === 0) return { width: 612, height: 792 }
  let maxW = 0
  let maxH = 0
  for (const d of dims) {
    if (Number.isFinite(d.width) && d.width > maxW) maxW = d.width
    if (Number.isFinite(d.height) && d.height > maxH) maxH = d.height
  }
  return { width: maxW > 0 ? maxW : 612, height: maxH > 0 ? maxH : 792 }
}

/** Resolves a ZoomMode into a clamped numeric scale for the given page and viewport. */
export function resolveZoomScale(
  mode: ZoomMode,
  pageDim: PageDimension,
  viewport: { width: number; height: number },
  padX = VIEWPORT_PAD_X,
  padY = VIEWPORT_PAD_Y,
): number {
  if (mode.kind === 'scale') return clampScale(mode.scale)
  const availW = Math.max(1, viewport.width - padX * 2)
  const availH = Math.max(1, viewport.height - padY * 2)
  const pageW = pageDim.width > 0 ? pageDim.width : 612
  const pageH = pageDim.height > 0 ? pageDim.height : 792
  if (mode.kind === 'fit-width') {
    return clampScale(availW / pageW)
  }
  return clampScale(Math.min(availW / pageW, availH / pageH))
}

/** Next zoom step strictly above `currentScale` (clamped at 400%). */
export function zoomIn(currentScale: number): ZoomMode {
  const eps = 0.001
  for (const step of ZOOM_STEPS) {
    if (step > currentScale + eps) return { kind: 'scale', scale: step }
  }
  return { kind: 'scale', scale: MAX_ZOOM }
}

/** Previous zoom step strictly below `currentScale` (clamped at 50%). */
export function zoomOut(currentScale: number): ZoomMode {
  const eps = 0.001
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
    if (ZOOM_STEPS[i] < currentScale - eps) return { kind: 'scale', scale: ZOOM_STEPS[i] }
  }
  return { kind: 'scale', scale: MIN_ZOOM }
}

/** Toggles between fit-width and fit-page; custom zoom resets to fit-width. */
export function toggleZoomFit(current: ZoomMode): ZoomMode {
  return current.kind === 'fit-width' ? { kind: 'fit-page' } : { kind: 'fit-width' }
}

export function formatZoomPercent(scale: number): string {
  return `${Math.round(clampScale(scale) * 100)}%`
}

export interface PageOffsets {
  /** Top Y offset in CSS px for each 0-based page. */
  tops: number[]
  /** Total scrollable content height including top/bottom padding. */
  totalHeight: number
}

export function computePageOffsets(
  pageHeights: readonly number[],
  gap = PAGE_GAP,
  padY = VIEWPORT_PAD_Y,
): PageOffsets {
  const tops: number[] = []
  let y = padY
  for (let i = 0; i < pageHeights.length; i++) {
    tops.push(y)
    const h = Math.max(1, pageHeights[i])
    y += h + (i < pageHeights.length - 1 ? gap : 0)
  }
  const totalHeight = pageHeights.length > 0 ? y + padY : padY * 2
  return { tops, totalHeight }
}

export interface VisiblePagesResult {
  /** 1-based page numbers intersecting the viewport. */
  visible: number[]
  /** 1-based page numbers that must be rendered (visible ± buffer). */
  render: number[]
  /** 1-based page occupying the largest vertical slice of the viewport. */
  currentPage: number
}

/**
 * Computes which pages intersect the viewport and which pages should be
 * rendered (visible pages plus `buffer` pages before and after, default 1).
 */
export function computeVisiblePages(
  scrollTop: number,
  viewportHeight: number,
  pageHeights: readonly number[],
  options: { buffer?: number; gap?: number; padY?: number } = {},
): VisiblePagesResult {
  const count = pageHeights.length
  if (count === 0) {
    return { visible: [], render: [], currentPage: 1 }
  }
  const buffer = Math.max(0, options.buffer ?? 1)
  const gap = options.gap ?? PAGE_GAP
  const padY = options.padY ?? VIEWPORT_PAD_Y
  const { tops } = computePageOffsets(pageHeights, gap, padY)
  const viewTop = Math.max(0, scrollTop)
  const viewBottom = viewTop + Math.max(1, viewportHeight)

  const visible: number[] = []
  let bestPage = 1
  let bestOverlap = -1

  for (let i = 0; i < count; i++) {
    const top = tops[i]
    const bottom = top + Math.max(1, pageHeights[i])
    if (bottom > viewTop && top < viewBottom) {
      const page = i + 1
      visible.push(page)
      const overlap = Math.min(bottom, viewBottom) - Math.max(top, viewTop)
      if (overlap > bestOverlap) {
        bestOverlap = overlap
        bestPage = page
      }
    }
  }

  // If viewport sits strictly in padding or beyond the bottom, anchor to the nearest page.
  if (visible.length === 0) {
    let nearest = 1
    let minDist = Infinity
    for (let i = 0; i < count; i++) {
      const top = tops[i]
      const bottom = top + Math.max(1, pageHeights[i])
      const dist = viewTop < top ? top - viewTop : viewTop > bottom ? viewTop - bottom : 0
      if (dist < minDist) {
        minDist = dist
        nearest = i + 1
      }
    }
    visible.push(nearest)
    bestPage = nearest
  }

  const first = Math.max(1, visible[0] - buffer)
  const last = Math.min(count, visible[visible.length - 1] + buffer)
  const render: number[] = []
  for (let p = first; p <= last; p++) render.push(p)

  return { visible, render, currentPage: bestPage }
}

function clampFraction(f: number): number {
  if (!Number.isFinite(f) || f <= 0) return 0
  return Math.min(0.9999, f)
}

/** Computes the intra-page scroll fraction [0, 1) for `page` at `scrollTop`. */
export function computePageFraction(
  scrollTop: number,
  page: number,
  pageHeights: readonly number[],
  options: { gap?: number; padY?: number } = {},
): number {
  if (pageHeights.length === 0) return 0
  const idx = clampPage(page, pageHeights.length) - 1
  const { tops } = computePageOffsets(pageHeights, options.gap, options.padY)
  const top = tops[idx] ?? 0
  const h = Math.max(1, pageHeights[idx] ?? 1)
  return clampFraction((scrollTop - top) / h)
}

/**
 * Resolves the scroll offset for a restored reading state anchored on
 * `state.page`. Uses `pageFraction` when present so intra-page position
 * survives viewport/scale changes; for legacy states without `pageFraction`,
 * reuses `scrollTop` only if it still falls inside `state.page`, otherwise
 * anchors cleanly to the top of `state.page`.
 */
export function resolveRestoredScrollTop(
  state: PdfReadingState,
  pageHeights: readonly number[],
  options: { gap?: number; padY?: number } = {},
): number {
  if (pageHeights.length === 0) return 0
  const idx = clampPage(state.page, pageHeights.length) - 1
  const { tops } = computePageOffsets(pageHeights, options.gap, options.padY)
  const pageTop = tops[idx] ?? 0
  const pageH = Math.max(1, pageHeights[idx] ?? 1)
  if (state.pageFraction !== undefined) {
    return Math.max(0, Math.round(pageTop + clampFraction(state.pageFraction) * pageH))
  }
  if (state.scrollTop >= pageTop && state.scrollTop < pageTop + pageH) {
    return Math.max(0, Math.round(state.scrollTop))
  }
  return Math.max(0, Math.round(pageTop))
}

/** Serializes reading state into a validated plain JSON payload for SQLite / suspend. */
export function serializeReadingState(state: PdfReadingState): PdfReadingState {
  const zoom: ZoomMode =
    state.zoom.kind === 'scale'
      ? { kind: 'scale', scale: Math.round(clampScale(state.zoom.scale) * 1000) / 1000 }
      : { kind: state.zoom.kind }
  const out: PdfReadingState = {
    v: 1,
    page: Math.max(1, Math.trunc(Number.isFinite(state.page) ? state.page : 1)),
    zoom,
    scrollTop: Math.max(0, Math.round(Number.isFinite(state.scrollTop) ? state.scrollTop : 0)),
  }
  if (state.pageFraction !== undefined && Number.isFinite(state.pageFraction)) {
    out.pageFraction = Math.round(clampFraction(state.pageFraction) * 10000) / 10000
  }
  return out
}

/** Parses and validates a persisted reading_state / SuspendedState payload. */
export function parseReadingState(raw: unknown): PdfReadingState | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (o.v !== 1) return null
  if (typeof o.page !== 'number' || !Number.isFinite(o.page) || o.page < 1) return null
  if (typeof o.scrollTop !== 'number' || !Number.isFinite(o.scrollTop) || o.scrollTop < 0) {
    return null
  }
  const z = o.zoom
  if (!z || typeof z !== 'object') return null
  const zo = z as Record<string, unknown>
  let zoom: ZoomMode
  if (zo.kind === 'fit-width' || zo.kind === 'fit-page') {
    zoom = { kind: zo.kind }
  } else if (zo.kind === 'scale' && typeof zo.scale === 'number' && Number.isFinite(zo.scale)) {
    zoom = { kind: 'scale', scale: clampScale(zo.scale) }
  } else {
    return null
  }
  const out: PdfReadingState = {
    v: 1,
    page: Math.max(1, Math.trunc(o.page)),
    zoom,
    scrollTop: Math.max(0, o.scrollTop),
  }
  if (
    typeof o.pageFraction === 'number' &&
    Number.isFinite(o.pageFraction) &&
    o.pageFraction >= 0
  ) {
    out.pageFraction = clampFraction(o.pageFraction)
  }
  return out
}

/**
 * Selectively NFKC-normalizes Kangxi Radicals (U+2F00–U+2FDF) and CJK
 * Radicals Supplement (U+2E80–U+2EFF) emitted by macOS CoreGraphics PDFs
 * (ADR 0009 §2.1 #4, e.g. U+2F42 ⽂ → U+6587 文) without altering fullwidth
 * CJK punctuation (`：`, `，`, `（）`, etc.).
 */
export function normalizePdfText(text: string): string {
  return text.replace(/[\u2E80-\u2EFF\u2F00-\u2FDF]/g, (ch) => ch.normalize('NFKC'))
}
