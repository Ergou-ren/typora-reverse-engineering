// Split-view incremental ChangeSet sync channel and line-anchor scroll sync
// (Issue #105; designed so Phase 2 Issue #106 / ADR 0015 can reuse the same
// `splitSyncOrigin` annotation and `syncChanges` channel bidirectionally).
// Strict O(log N) contract: never calls `doc.toString()`, never walks the
// whole document, and never triggers React re-renders.
import { Annotation, Transaction, type ChangeSet, type StateEffect } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

export type SplitSyncOrigin = 'source' | 'preview'

/** Marks transactions forwarded across the split-view sync channel to prevent echo loops. */
export const splitSyncOrigin = Annotation.define<SplitSyncOrigin>()

export const DEFAULT_SPLIT_RATIO = 0.5
export const MIN_SPLIT_RATIO = 0.2
export const MAX_SPLIT_RATIO = 0.8

/** Clamps a split divider ratio into `[0.2, 0.8]`, defaulting to `0.5` when invalid. */
export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_SPLIT_RATIO
  return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, ratio))
}

/** True when `tr` originated from the peer split pane rather than a local edit. */
export function isRemoteSyncTransaction(
  tr: Transaction,
  expectedOrigin?: SplitSyncOrigin,
): boolean {
  const origin = tr.annotation(splitSyncOrigin)
  if (!origin) return false
  return expectedOrigin === undefined ? true : origin === expectedOrigin
}

/**
 * Forwards an incremental `ChangeSet` (and/or optional state effects such as
 * `setDocPath`) from one split pane to its peer without polluting history or
 * touching `doc.toString()`. Returns false when there is nothing to dispatch.
 */
export function syncChanges(
  targetView: EditorView,
  changes: ChangeSet,
  origin: SplitSyncOrigin,
  extraEffects?: readonly StateEffect<unknown>[],
): boolean {
  const hasChanges = !changes.empty
  const hasEffects = Boolean(extraEffects && extraEffects.length > 0)
  if (!hasChanges && !hasEffects) return false
  targetView.dispatch({
    ...(hasChanges ? { changes } : {}),
    ...(hasEffects ? { effects: extraEffects } : {}),
    annotations: [splitSyncOrigin.of(origin), Transaction.addToHistory.of(false)],
  })
  return true
}

// ---- Pure line-anchor scroll mapping (testable without DOM) ----

export interface ScrollAnchor {
  /** 1-based source line number aligned with the viewport top. */
  line: number
  /** Fractional offset within that line block, in `[0, 1]`. */
  fraction: number
}

export interface LineBlockMetrics {
  from: number
  top: number
  height: number
}

export interface ScrollSurface {
  readonly docLines: number
  readonly scrollTop: number
  readonly scrollHeight: number
  readonly clientHeight: number
  lineBlockAtHeight(y: number): LineBlockMetrics
  lineNumberAtPos(pos: number): number
  lineBlockForLine(line: number): LineBlockMetrics
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** Computes the 1-based source line + intra-block fraction at a pane's viewport top. */
export function computeScrollAnchor(surface: ScrollSurface): ScrollAnchor {
  if (surface.docLines <= 1 || surface.scrollTop <= 0) {
    return { line: 1, fraction: 0 }
  }
  const maxScroll = Math.max(0, surface.scrollHeight - surface.clientHeight)
  if (maxScroll > 0 && surface.scrollTop >= maxScroll - 2) {
    return { line: surface.docLines, fraction: 1 }
  }
  const block = surface.lineBlockAtHeight(surface.scrollTop)
  const line = clamp(surface.lineNumberAtPos(block.from), 1, surface.docLines)
  const fraction =
    block.height > 0 ? clamp((surface.scrollTop - block.top) / block.height, 0, 1) : 0
  return { line, fraction }
}

/** Maps a source-line scroll anchor to the target pane's `scrollTop` (clamped). */
export function targetScrollTopForAnchor(target: ScrollSurface, anchor: ScrollAnchor): number {
  const maxScroll = Math.max(0, target.scrollHeight - target.clientHeight)
  if (target.docLines <= 1 || maxScroll === 0) return 0
  if (anchor.line <= 1 && anchor.fraction <= 0) return 0
  if (anchor.line >= target.docLines && anchor.fraction >= 1) return maxScroll
  const line = clamp(anchor.line, 1, target.docLines)
  const block = target.lineBlockForLine(line)
  const raw = block.top + clamp(anchor.fraction, 0, 1) * block.height
  return Math.round(clamp(raw, 0, maxScroll))
}

/** Wraps a CM6 `EditorView` and its vertical scroll container as a `ScrollSurface`. */
export function makeViewScrollSurface(view: EditorView, scroller: HTMLElement): ScrollSurface {
  // Account for any top padding between the scroll container and CM's document
  // origin (e.g. `.wb-editor-column` top padding).
  let docOffset = 0
  try {
    const scrollerTop = scroller.getBoundingClientRect().top
    docOffset = Math.max(0, view.documentTop - scrollerTop + scroller.scrollTop)
  } catch {
    docOffset = 0
  }
  return {
    get docLines() {
      return view.state.doc.lines
    },
    get scrollTop() {
      return scroller.scrollTop
    },
    get scrollHeight() {
      return scroller.scrollHeight
    },
    get clientHeight() {
      return scroller.clientHeight
    },
    lineBlockAtHeight(y: number): LineBlockMetrics {
      const b = view.lineBlockAtHeight(Math.max(0, y - docOffset))
      return { from: b.from, top: b.top + docOffset, height: b.height }
    },
    lineNumberAtPos(pos: number): number {
      const clamped = clamp(pos, 0, view.state.doc.length)
      return view.state.doc.lineAt(clamped).number
    },
    lineBlockForLine(line: number): LineBlockMetrics {
      const clamped = clamp(line, 1, view.state.doc.lines)
      const b = view.lineBlockAt(view.state.doc.line(clamped).from)
      return { from: b.from, top: b.top + docOffset, height: b.height }
    },
  }
}

export interface ScrollSyncController {
  /** Aligns preview scroll to match the source pane's current viewport top. */
  syncFromSource(): void
  /** Aligns preview scroll to bring `line` (1-based) to the center of the preview pane. */
  scrollPreviewToLine(line: number, behavior?: ScrollBehavior): void
  dispose(): void
}

const SYNC_LOCK_RELEASE_MS = 80

/**
 * Bidirectional rAF-throttled line-anchor scroll synchronizer with a directional
 * lock (`syncLock`) to prevent ping-pong feedback loops between panes.
 */
export function createScrollSyncController(
  sourceView: EditorView,
  sourceScroller: HTMLElement,
  previewView: EditorView,
  previewScroller: HTMLElement,
): ScrollSyncController {
  let activeDriver: SplitSyncOrigin | null = null
  let rafId = 0
  let pendingDriver: SplitSyncOrigin | null = null
  let unlockTimer: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  const releaseLockLater = () => {
    if (unlockTimer !== null) clearTimeout(unlockTimer)
    unlockTimer = setTimeout(() => {
      unlockTimer = null
      activeDriver = null
    }, SYNC_LOCK_RELEASE_MS)
  }

  const runSync = (driver: SplitSyncOrigin) => {
    if (disposed) return
    const fromView = driver === 'source' ? sourceView : previewView
    const fromScroller = driver === 'source' ? sourceScroller : previewScroller
    const toView = driver === 'source' ? previewView : sourceView
    const toScroller = driver === 'source' ? previewScroller : sourceScroller
    if (fromScroller.clientHeight <= 0 || toScroller.clientHeight <= 0) return
    try {
      const fromSurface = makeViewScrollSurface(fromView, fromScroller)
      const toSurface = makeViewScrollSurface(toView, toScroller)
      const anchor = computeScrollAnchor(fromSurface)
      const nextTop = targetScrollTopForAnchor(toSurface, anchor)
      if (Math.abs(toScroller.scrollTop - nextTop) >= 1) {
        toScroller.scrollTop = nextTop
      }
    } catch {
      // Geometry not ready yet; ignore until next scroll frame.
    }
    releaseLockLater()
  }

  const scheduleSync = (driver: SplitSyncOrigin) => {
    if (disposed) return
    if (activeDriver !== null && activeDriver !== driver) return
    activeDriver = driver
    pendingDriver = driver
    if (rafId !== 0) return
    rafId = requestAnimationFrame(() => {
      rafId = 0
      const d = pendingDriver
      pendingDriver = null
      if (d) runSync(d)
    })
  }

  const onSourceScroll = () => scheduleSync('source')
  const onPreviewScroll = () => scheduleSync('preview')

  sourceScroller.addEventListener('scroll', onSourceScroll, { passive: true })
  previewScroller.addEventListener('scroll', onPreviewScroll, { passive: true })

  return {
    syncFromSource() {
      scheduleSync('source')
    },
    scrollPreviewToLine(line: number, behavior: ScrollBehavior = 'smooth') {
      if (disposed || previewScroller.clientHeight <= 0) return
      activeDriver = 'source'
      try {
        const surface = makeViewScrollSurface(previewView, previewScroller)
        const clamped = clamp(line, 1, surface.docLines)
        const block = surface.lineBlockForLine(clamped)
        const maxScroll = Math.max(0, surface.scrollHeight - surface.clientHeight)
        const centered = clamp(block.top - surface.clientHeight / 2, 0, maxScroll)
        previewScroller.scrollTo({ top: centered, behavior })
      } catch {
        // Ignore if preview geometry is not yet measured.
      }
      releaseLockLater()
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (rafId !== 0) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
      if (unlockTimer !== null) {
        clearTimeout(unlockTimer)
        unlockTimer = null
      }
      sourceScroller.removeEventListener('scroll', onSourceScroll)
      previewScroller.removeEventListener('scroll', onPreviewScroll)
    },
  }
}
