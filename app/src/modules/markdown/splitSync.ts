// Split-view bidirectional incremental ChangeSet sync channel, unified undo
// history isolation, IME composition queueing, and line-anchor scroll sync
// (Issues #105 & #106, ADR 0015).
// Strict O(log N) contract: never calls `doc.toString()`, never walks the
// whole document, and never triggers React re-renders.
import {
  Annotation,
  EditorState,
  Transaction,
  type ChangeSet,
  type Extension,
  type StateEffect,
} from '@codemirror/state'
import { isolateHistory } from '@codemirror/commands'
import type { EditorView, ViewUpdate } from '@codemirror/view'

export type SplitSyncOrigin = 'source' | 'preview'

/** Marks transactions forwarded across the split-view sync channel to prevent echo loops. */
export const splitSyncOrigin = Annotation.define<SplitSyncOrigin>()

export const DEFAULT_SPLIT_RATIO = 0.5
export const MIN_SPLIT_RATIO = 0.2
export const MAX_SPLIT_RATIO = 0.8

/** Relative placement of the source pane vs. the hybrid preview pane in split mode (Issue #110). */
export type SplitLayout = 'left-right' | 'top-bottom' | 'right-left' | 'bottom-top'

export const DEFAULT_SPLIT_LAYOUT: SplitLayout = 'left-right'

export const SPLIT_LAYOUT_CYCLE: readonly SplitLayout[] = [
  'left-right',
  'top-bottom',
  'right-left',
  'bottom-top',
]

/** Clamps a split divider ratio into `[0.2, 0.8]`, defaulting to `0.5` when invalid. */
export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_SPLIT_RATIO
  return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, ratio))
}

/** Validates a persisted/external split layout value, falling back to `'left-right'`. */
export function normalizeSplitLayout(value: unknown): SplitLayout {
  return typeof value === 'string' && (SPLIT_LAYOUT_CYCLE as readonly string[]).includes(value)
    ? (value as SplitLayout)
    : DEFAULT_SPLIT_LAYOUT
}

/** Advances split layout clockwise: `left-right → top-bottom → right-left → bottom-top → left-right`. */
export function nextSplitLayout(current: SplitLayout): SplitLayout {
  const idx = SPLIT_LAYOUT_CYCLE.indexOf(current)
  return SPLIT_LAYOUT_CYCLE[(idx + 1) % SPLIT_LAYOUT_CYCLE.length]
}

/** True when source and preview are stacked vertically (`top-bottom` or `bottom-top`). */
export function isVerticalSplitLayout(layout: SplitLayout): boolean {
  return layout === 'top-bottom' || layout === 'bottom-top'
}

export interface DividerRect {
  left: number
  right: number
  top: number
  bottom: number
  width: number
  height: number
}

/**
 * Computes the clamped source-pane ratio (`[0.2, 0.8]`) from pointer coordinates
 * for any of the four split layouts, reversing coordinates for `right-left` and
 * `bottom-top` so dragging always tracks the mouse naturally.
 */
export function computeDividerRatio(
  layout: SplitLayout,
  rect: DividerRect,
  pointer: { clientX: number; clientY: number },
): number {
  if (isVerticalSplitLayout(layout)) {
    if (rect.height <= 0) return DEFAULT_SPLIT_RATIO
    const raw =
      layout === 'top-bottom'
        ? (pointer.clientY - rect.top) / rect.height
        : (rect.bottom - pointer.clientY) / rect.height
    return clampSplitRatio(raw)
  }
  if (rect.width <= 0) return DEFAULT_SPLIT_RATIO
  const raw =
    layout === 'left-right'
      ? (pointer.clientX - rect.left) / rect.width
      : (rect.right - pointer.clientX) / rect.width
  return clampSplitRatio(raw)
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

/**
 * Source-view transaction filter (ADR 0015 §3.2): when the preceding edit
 * originated from the right hybrid pane (`'preview'`), seal that undo group
 * before applying a local `'source'` edit so alternating Left → Right → Left
 * edits always undo strictly in global reverse order even within CM6's 500ms
 * `newGroupDelay` window.
 */
export function splitHistoryIsolationFilter(
  getLastEditOrigin: () => SplitSyncOrigin | null,
): Extension {
  return EditorState.transactionFilter.of((tr) => {
    if (
      !tr.docChanged ||
      isRemoteSyncTransaction(tr) ||
      tr.annotation(Transaction.addToHistory) === false ||
      tr.isUserEvent('undo') ||
      tr.isUserEvent('redo')
    ) {
      return tr
    }
    if (getLastEditOrigin() === 'preview') {
      return [{ annotations: isolateHistory.of('before') }, tr]
    }
    return tr
  })
}

export interface SplitSyncBridgeOptions {
  sourceView: EditorView
  previewView: EditorView
  /** Fired after a local edit (or undo/redo sync) propagates from `origin`. */
  onLocalEdit?: (origin: SplitSyncOrigin) => void
  /** True when the right hybrid pane is the active editor (for undo/redo caret mapping). */
  isPreviewActive?: () => boolean
  /** True when a table cell inside `previewView` currently owns DOM focus. */
  isPreviewTableCellFocused?: () => boolean
}

export interface SplitSyncBridge {
  handleSourceUpdate(update: ViewUpdate): void
  handlePreviewUpdate(update: ViewUpdate): void
  /** Flushes any IME-queued `ChangeSet`s once neither pane is composing. */
  flushPending(): boolean
  /** Most recent non-undo edit origin (for `splitHistoryIsolationFilter`). */
  getLastEditOrigin(): SplitSyncOrigin | null
  /** Clears pending queues and resets edit origin (called on bulk reload/recovery). */
  reset(): void
  dispose(): void
}

function extractUserEvent(update: ViewUpdate): string | undefined {
  for (const tr of update.transactions) {
    const ev = tr.annotation(Transaction.userEvent)
    if (ev) return ev
  }
  return undefined
}

function isUndoOrRedoUpdate(update: ViewUpdate): boolean {
  return update.transactions.some((tr) => tr.isUserEvent('undo') || tr.isUserEvent('redo'))
}

function isAllRemoteFrom(update: ViewUpdate, origin: SplitSyncOrigin): boolean {
  return (
    update.transactions.length > 0 &&
    update.transactions.every((tr) => isRemoteSyncTransaction(tr, origin))
  )
}

function lastChangedPos(changes: ChangeSet): number | null {
  let pos: number | null = null
  changes.iterChanges((_fromA, _toA, _fromB, toB) => {
    pos = toB
  })
  return pos
}

/**
 * Bidirectional incremental `ChangeSet` bridge between the left source pane
 * (`sourceView`, sole text & history authority) and the right editable hybrid
 * pane (`previewView`, no local `history()`). Enforces ADR 0015:
 * - Echo prevention via `splitSyncOrigin`
 * - Unified single undo/redo stack with cross-pane `isolateHistory` boundaries
 * - IME composition isolation: defers remote dispatches via `ChangeSet.compose`
 *   while either pane has `view.composing === true` and flushes atomically on
 *   `compositionend`.
 */
export function createSplitSyncBridge(opts: SplitSyncBridgeOptions): SplitSyncBridge {
  const { sourceView, previewView, onLocalEdit, isPreviewActive, isPreviewTableCellFocused } = opts
  let pendingToPreview: ChangeSet | null = null
  let pendingToPreviewUndoRedo = false
  let pendingToSource: ChangeSet | null = null
  let pendingToSourceUserEvent: string | undefined
  let lastEditOrigin: SplitSyncOrigin | null = null
  let flushTimer: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  const dispatchToPreview = (changes: ChangeSet, isUndoRedo: boolean) => {
    if (changes.empty) return
    let selection: { anchor: number } | undefined
    let scrollIntoView = false
    if (isUndoRedo && isPreviewActive?.() && !isPreviewTableCellFocused?.()) {
      const pos = lastChangedPos(changes)
      if (pos !== null) {
        selection = { anchor: Math.max(0, Math.min(pos, changes.newLength)) }
        scrollIntoView = previewView.dom.isConnected && previewView.dom.clientHeight > 0
      }
    }
    previewView.dispatch({
      changes,
      ...(selection ? { selection, scrollIntoView } : {}),
      annotations: [splitSyncOrigin.of('source'), Transaction.addToHistory.of(false)],
    })
  }

  const dispatchToSource = (changes: ChangeSet, userEvent: string, isolateFull = false) => {
    if (changes.empty) return
    const shouldIsolate = lastEditOrigin !== 'preview'
    lastEditOrigin = 'preview'
    const annotations = [
      splitSyncOrigin.of('preview'),
      Transaction.userEvent.of(userEvent),
      ...(isolateFull
        ? [isolateHistory.of('full')]
        : shouldIsolate
          ? [isolateHistory.of('before')]
          : []),
    ]
    // Intentionally omit `Transaction.addToHistory.of(false)` so right-pane
    // edits are recorded on `sourceView`'s unified history stack.
    sourceView.dispatch({
      changes,
      annotations,
    })
  }

  const flushPending = (): boolean => {
    if (disposed || sourceView.composing || previewView.composing) return false
    let flushed = false
    if (pendingToSource) {
      const changes = pendingToSource
      const ev = pendingToSourceUserEvent ?? 'input'
      pendingToSource = null
      pendingToSourceUserEvent = undefined
      if (!changes.empty) {
        dispatchToSource(changes, ev)
        onLocalEdit?.('preview')
        flushed = true
      }
    }
    if (pendingToPreview) {
      const changes = pendingToPreview
      const wasUndoRedo = pendingToPreviewUndoRedo
      pendingToPreview = null
      pendingToPreviewUndoRedo = false
      if (!changes.empty) {
        dispatchToPreview(changes, wasUndoRedo)
        onLocalEdit?.('source')
        flushed = true
      }
    }
    return flushed
  }

  const scheduleCompositionFlush = () => {
    if (disposed) return
    if (flushTimer !== null) clearTimeout(flushTimer)
    flushTimer = setTimeout(() => {
      flushTimer = null
      flushPending()
    }, 0)
  }

  sourceView.contentDOM.addEventListener('compositionend', scheduleCompositionFlush)
  previewView.contentDOM.addEventListener('compositionend', scheduleCompositionFlush)

  return {
    handleSourceUpdate(update: ViewUpdate) {
      if (disposed || !update.docChanged) return
      if (isAllRemoteFrom(update, 'preview')) return
      const undoRedo = isUndoOrRedoUpdate(update)
      lastEditOrigin = undoRedo ? null : 'source'
      if (sourceView.composing || previewView.composing) {
        pendingToPreview = pendingToPreview
          ? pendingToPreview.compose(update.changes)
          : update.changes
        if (undoRedo) pendingToPreviewUndoRedo = true
        return
      }
      const changes = pendingToPreview ? pendingToPreview.compose(update.changes) : update.changes
      const wasUndoRedo = pendingToPreviewUndoRedo || undoRedo
      pendingToPreview = null
      pendingToPreviewUndoRedo = false
      if (!changes.empty) {
        dispatchToPreview(changes, wasUndoRedo)
        onLocalEdit?.('source')
      }
    },

    handlePreviewUpdate(update: ViewUpdate) {
      if (disposed || !update.docChanged) return
      if (isAllRemoteFrom(update, 'source')) return
      const userEvent = extractUserEvent(update) ?? 'input'
      const isolateFull = update.transactions.some((tr) => tr.annotation(isolateHistory) === 'full')
      if (previewView.composing || sourceView.composing) {
        pendingToSource = pendingToSource ? pendingToSource.compose(update.changes) : update.changes
        if (!pendingToSourceUserEvent) pendingToSourceUserEvent = userEvent
        return
      }
      const changes = pendingToSource ? pendingToSource.compose(update.changes) : update.changes
      const ev = pendingToSourceUserEvent ?? userEvent
      pendingToSource = null
      pendingToSourceUserEvent = undefined
      if (!changes.empty) {
        dispatchToSource(changes, ev, isolateFull)
        onLocalEdit?.('preview')
      }
    },

    flushPending,

    getLastEditOrigin() {
      return lastEditOrigin
    },

    reset() {
      pendingToPreview = null
      pendingToPreviewUndoRedo = false
      pendingToSource = null
      pendingToSourceUserEvent = undefined
      lastEditOrigin = null
      if (flushTimer !== null) {
        clearTimeout(flushTimer)
        flushTimer = null
      }
    },

    dispose() {
      if (disposed) return
      disposed = true
      this.reset()
      sourceView.contentDOM.removeEventListener('compositionend', scheduleCompositionFlush)
      previewView.contentDOM.removeEventListener('compositionend', scheduleCompositionFlush)
    },
  }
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
  /** Aligns source scroll to match the preview pane's current viewport top. */
  syncFromPreview(): void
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
    syncFromPreview() {
      scheduleSync('preview')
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
