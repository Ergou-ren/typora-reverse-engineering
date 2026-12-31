// Shelf overlay (§5, Issue #278 Scheme 7v5 + Issue #326 4-edge docking,
// floating island & pointer-drag reorder): compact layered paper-spine tabs
// with single-tab pull-out, Pure White preview card, click-to-swap, dual
// conflict-free Pointer Events gestures, and the ⌃Tab switcher.
import { t } from '../../i18n'
import { CardKindIcon, Icon, X } from '../../ui/Icon'
import { isSshTerminalCard } from '../sessionsModel'
import { stats } from '../../perf/stats'
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useCallback,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import type { CardManager } from '../cardManager'
import type { CardInstance } from '../types'
import {
  computeShelfContainerPosition,
  computeShelfPreviewPosition,
  computeShelfReorderSlot,
  computeShelfSnapTarget,
  computeSpineStackLayout,
  formatShelfPreviewSubtitle,
  formatShelfSpineTitle,
  isPointerNearDockEdge,
  SHELF_DETACH_THRESHOLD_PX,
  SHELF_FLOATING_HANDLE_HEIGHT,
  SHELF_FLOATING_THICKNESS,
  SHELF_HORIZONTAL_EXPANDED_THICKNESS,
  SHELF_REORDER_THRESHOLD_PX,
  SHELF_SPINE_THICKNESS,
  SHELF_VERTICAL_EXPANDED_THICKNESS,
  shelfOrientationFor,
  type ShelfDockMode,
  type ShelfReorderSlot,
  type ShelfSnapResult,
} from './shelfModel'
import {
  extractMarkdownPreviewBlocks,
  type PreviewBlock,
  type PreviewInlineSegment,
  type PreviewLineDoc,
} from './markdownPreview'
import { runSwapAnimation, cancelSwapAnimation } from './swapAnimation'
import { reducer, initialSwitcher, type SwitcherState } from './tabSwitcher'
import { getUi, notify, setUi, subscribeUi } from '../uiStore'
import { registerKeyInterceptor } from '../../commands/dispatcher'
import { useSettings, motionScale } from '../../settings/store'
import { platform } from '../../platform'
import { shelfSwitcherApi } from './switcherApi'

type ShelfCardStatus = 'dirty' | 'running' | null

const SHELF_LEAVE_GRACE_MS = 180

type ShelfDragState =
  | {
      kind: 'reorder'
      fromIdx: number
      cardId: string
      drop: ShelfReorderSlot | null
    }
  | {
      kind: 'dock'
      left: number
      top: number
      width: number
      height: number
      snap: ShelfSnapResult
    }

function shelfCardStatus(card: CardInstance | null | undefined): ShelfCardStatus {
  if (!card) return null
  const dirty = typeof card.dirty === 'function' ? Boolean(card.dirty()) : false
  if (dirty) return 'dirty'
  if (card.kind === 'terminal') {
    const term = card as { isExited?: () => boolean }
    const exited = typeof term.isExited === 'function' ? Boolean(term.isExited()) : false
    return exited ? null : 'running'
  }
  return null
}

function shelfCardSshTarget(card: CardInstance | null | undefined): string | null {
  if (!card || !isSshTerminalCard(card)) return null
  const ssh = card as { sshTargetLabel?: () => string | null }
  return typeof ssh.sshTargetLabel === 'function' ? ssh.sshTargetLabel() : null
}

function shelfCardIconKind(card: CardInstance | null | undefined): string {
  if (!card) return 'markdown'
  if (card.kind === 'terminal' && isSshTerminalCard(card)) return 'ssh'
  return card.kind
}

function shelfCardFallbackLabel(card: CardInstance): string {
  if (card.kind === 'terminal') {
    return isSshTerminalCard(card) ? t('shelf.sshTerminal') : t('shelf.terminal')
  }
  if (card.kind === 'pdf' || card.kind === 'epub') return t('shelf.reader')
  return t('shelf.document')
}

function dockAriaLabel(dock: ShelfDockMode): string {
  switch (dock) {
    case 'left':
      return t('shelf.dockedLeft')
    case 'top':
      return t('shelf.dockedTop')
    case 'bottom':
      return t('shelf.dockedBottom')
    case 'floating':
      return t('shelf.floating')
    default:
      return t('shelf.dockedRight')
  }
}

function readStageBounds(stage: HTMLDivElement | null): {
  left: number
  top: number
  width: number
  height: number
} {
  const rect = stage?.getBoundingClientRect()
  const hasRect = Boolean(rect && rect.width > 0 && rect.height > 0)
  const width = hasRect
    ? rect!.width
    : stage && stage.clientWidth > 0
      ? stage.clientWidth
      : window.innerWidth || 1000
  const height = hasRect
    ? rect!.height
    : stage && stage.clientHeight > 0
      ? stage.clientHeight
      : window.innerHeight || 600
  return {
    left: hasRect ? rect!.left : 0,
    top: hasRect ? rect!.top : 0,
    width,
    height,
  }
}

function getMarkdownPreviewDoc(card: CardInstance | null | undefined): PreviewLineDoc | null {
  if (!card || card.kind !== 'markdown') return null
  const maybe = card as { view?: { state?: { doc?: unknown } } }
  const doc = maybe.view?.state?.doc
  if (
    !doc ||
    typeof doc !== 'object' ||
    typeof (doc as { lines?: unknown }).lines !== 'number' ||
    typeof (doc as { line?: unknown }).line !== 'function'
  ) {
    return null
  }
  return doc as PreviewLineDoc
}

function renderPreviewSegments(segments: PreviewInlineSegment[]) {
  return segments.map((seg, i) => {
    switch (seg.kind) {
      case 'code':
        return (
          <code key={i} className="wb-shelfpreview-md-inline-code">
            {seg.text}
          </code>
        )
      case 'strong':
        return <strong key={i}>{seg.text}</strong>
      case 'em':
        return <em key={i}>{seg.text}</em>
      case 'strike':
        return <del key={i}>{seg.text}</del>
      case 'link':
        return (
          <span key={i} className="wb-shelfpreview-md-link">
            {seg.text}
          </span>
        )
      default:
        return seg.text
    }
  })
}

function renderPreviewBlock(block: PreviewBlock, index: number) {
  switch (block.kind) {
    case 'heading':
      return (
        <div key={index} className={`wb-shelfpreview-md-h wb-shelfpreview-md-h${block.level}`}>
          {renderPreviewSegments(block.segments)}
        </div>
      )
    case 'paragraph':
      return (
        <p key={index} className="wb-shelfpreview-md-p">
          {renderPreviewSegments(block.segments)}
        </p>
      )
    case 'quote':
      return (
        <blockquote key={index} className="wb-shelfpreview-md-quote">
          {renderPreviewSegments(block.segments)}
        </blockquote>
      )
    case 'code':
      return (
        <div key={index} className="wb-shelfpreview-md-code">
          {block.lang && <div className="wb-shelfpreview-md-code-head">{block.lang}</div>}
          <pre className="wb-shelfpreview-md-code-body">{block.lines.join('\n')}</pre>
        </div>
      )
    case 'list':
      return (
        <div key={index} className="wb-shelfpreview-md-list">
          <span className="wb-shelfpreview-md-marker">{block.marker}</span>
          <span className="wb-shelfpreview-md-list-text">
            {renderPreviewSegments(block.segments)}
          </span>
        </div>
      )
    case 'task':
      return (
        <div key={index} className="wb-shelfpreview-md-list">
          <span className={`wb-shelfpreview-md-check ${block.checked ? 'checked' : ''}`}>
            {block.checked ? '✓' : ''}
          </span>
          <span className={`wb-shelfpreview-md-list-text ${block.checked ? 'checked' : ''}`}>
            {renderPreviewSegments(block.segments)}
          </span>
        </div>
      )
    case 'table':
      return (
        <table key={index} className="wb-shelfpreview-md-table">
          <thead>
            <tr>
              {block.headers.map((cell, ci) => (
                <th key={ci}>{cell}</th>
              ))}
            </tr>
          </thead>
          {block.rows.length > 0 && (
            <tbody>
              {block.rows.map((row, ri) => (
                <tr key={ri}>
                  {block.headers.map((_, ci) => (
                    <td key={ci}>{row[ci] ?? ''}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          )}
        </table>
      )
    case 'hr':
      return <div key={index} className="wb-shelfpreview-md-hr" />
  }
}

function ShelfPreviewBody(props: {
  snapUrl: string | undefined
  doc: PreviewLineDoc | null
  startLine: number
  cardKind: CardInstance['kind']
  iconKind: string
  isSsh: boolean
  title: string
}) {
  const { snapUrl, doc, startLine, cardKind, iconKind, isSsh, title } = props
  const mdBlocks = useMemo(
    () => (doc && !snapUrl ? extractMarkdownPreviewBlocks(doc, { startLine }) : []),
    [doc, snapUrl, startLine],
  )
  if (snapUrl) {
    return <img className="wb-shelfpreview-img" src={snapUrl} alt="" draggable={false} />
  }
  if (mdBlocks.length > 0) {
    return (
      <div className="wb-shelfpreview-img wb-shelfpreview-md" aria-hidden="true">
        <div className="wb-shelfpreview-md-page">
          {mdBlocks.map((block, idx) => renderPreviewBlock(block, idx))}
        </div>
      </div>
    )
  }
  return (
    <div className="wb-shelfpreview-img wb-shelfpreview-tile">
      <span className="wb-shelfpreview-icon" data-card-icon-kind={iconKind}>
        <CardKindIcon kind={cardKind} isSsh={isSsh} size={18} />
      </span>
      <span className="wb-shelfpreview-tile-title">{title}</span>
    </div>
  )
}

export function Shelf(props: {
  manager: CardManager
  stageRef: React.RefObject<HTMLDivElement | null>
}) {
  const { manager, stageRef } = props
  // oxlint-disable-next-line -- bench-only counter
  stats.shelfRenders++
  const [, force] = useState(0)
  const focusMode = useSyncExternalStore(subscribeUi, () => getUi().focusMode)
  const workspaceRoot = useSyncExternalStore(subscribeUi, () => getUi().workspaceRoot)
  const dockState = useSyncExternalStore(subscribeUi, () => getUi().shelfDock)
  const sidebarLayoutKey = useSyncExternalStore(subscribeUi, () => {
    const u = getUi()
    return `${u.sidebarOpen ? u.sidebarWidth : 0}:${u.rightSidebarOpen ? u.rightSidebarWidth : 0}:${u.rightRailOrder.length}`
  })
  const appSettings = useSettings()
  const displayMode = appSettings['shelf.displayMode'] // autoHide | float | floatAvoid
  const swapVariant = appSettings['motion.swap']
  const durScale = motionScale(appSettings['motion.slow'])
  const [revealed, setRevealed] = useState(false)
  const [dodged, setDodged] = useState(false)
  const [shelfHovered, setShelfHovered] = useState(false)
  const [hovered, setHovered] = useState<number | null>(null)
  const [switcher, setSwitcher] = useState<SwitcherState>(initialSwitcher)
  const [suppressHover, setSuppressHover] = useState(false)
  const [dragState, setDragState] = useState<ShelfDragState | null>(null)
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1000,
    height: typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 600,
  }))
  const rootRef = useRef<HTMLDivElement>(null)
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const graceTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const peekTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dragCancelRef = useRef<(() => void) | null>(null)
  const suppressClickRef = useRef(false)
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const unsubChange = manager.onChange(() => force((n) => n + 1))
    const unsubCard = manager.onCardEvent?.(() => force((n) => n + 1))
    return () => {
      unsubChange()
      unsubCard?.()
    }
  }, [manager])

  // Observe stage bounds so docked offsets & floating island stay strictly
  // clamped inside the visible stage across window resizes and sidebar toggles.
  useLayoutEffect(() => {
    const syncSize = () => {
      const b = readStageBounds(stageRef.current)
      setStageSize((prev) =>
        prev.width === b.width && prev.height === b.height
          ? prev
          : { width: b.width, height: b.height },
      )
    }
    syncSize()
    const stage = stageRef.current
    let ro: ResizeObserver | null = null
    if (stage && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(syncSize)
      ro.observe(stage)
    }
    window.addEventListener('resize', syncSize)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', syncSize)
    }
  }, [stageRef, sidebarLayoutKey])

  useEffect(() => {
    return () => {
      dragCancelRef.current?.()
      document.body.classList.remove('wb-shelf-dragging')
      if (suppressClickTimerRef.current) {
        clearTimeout(suppressClickTimerRef.current)
        suppressClickTimerRef.current = null
      }
      if (leaveTimer.current) clearTimeout(leaveTimer.current)
      if (graceTimer.current) clearTimeout(graceTimer.current)
      if (peekTimer.current) clearTimeout(peekTimer.current)
    }
  }, [])

  const shelfIds = manager.shelf
  const empty = shelfIds.length === 0
  const dock = dockState.dock

  // ---- reveal / retract (§5.2 auto-hide) ----
  const reveal = useCallback(() => {
    if (leaveTimer.current) clearTimeout(leaveTimer.current)
    if (graceTimer.current) clearTimeout(graceTimer.current)
    // An explicit reveal (edge hover, demo) must outlive a pending peek
    // retract: the peek timer from a stash would otherwise slide the shelf
    // away mid-demo — the "preview thumbnails has no effect" report.
    if (peekTimer.current) clearTimeout(peekTimer.current)
    setRevealed(true)
  }, [])
  const scheduleRetract = useCallback(() => {
    if (leaveTimer.current) clearTimeout(leaveTimer.current)
    leaveTimer.current = setTimeout(() => {
      // don't retract while the switcher or a pointer drag is active
      setRevealed((r) => (switcher.active || dragCancelRef.current ? r : false))
    }, 380)
  }, [switcher.active])

  const peek = useCallback(() => {
    if (getUi().focusMode) return
    reveal()
    if (peekTimer.current) clearTimeout(peekTimer.current)
    peekTimer.current = setTimeout(() => scheduleRetract(), 1400)
  }, [reveal, scheduleRetract])

  useEffect(() => {
    // oxlint-disable-next-line -- intentional late-bound hook on the manager
    manager.onShelfPeek = peek
    return () => {
      manager.onShelfPeek = null
    }
  }, [manager, peek])

  // once at startup (when the shelf first becomes non-empty it peeks via
  // collapse anyway — startup peek is for restored shelves)
  const didStartupPeek = useRef(false)
  useEffect(() => {
    if (!didStartupPeek.current && shelfIds.length > 0) {
      didStartupPeek.current = true
      peek()
    }
  }, [shelfIds.length, peek])

  // edge hover: pointer within 14px of the currently docked stage edge reveals
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (suppressHover) setSuppressHover(false)
      if (empty || focusMode || dock === 'floating') return
      const b = readStageBounds(stageRef.current)
      const nearEdge = isPointerNearDockEdge(
        dock,
        e.clientX - b.left,
        e.clientY - b.top,
        b.width,
        b.height,
        14,
      )
      if (nearEdge) reveal()
    }
    window.addEventListener('mousemove', onMove)
    return () => window.removeEventListener('mousemove', onMove)
  }, [empty, focusMode, dock, reveal, suppressHover, stageRef])

  // ---- ⌃Tab switcher (§5.5) ----
  const dispatch = useCallback(
    (ev: Parameters<typeof reducer>[1]) => {
      setSwitcher((st) => {
        const { state, result } = reducer(st, ev)
        if (result.kind === 'commit') {
          const id = manager.shelf[result.selected]
          if (id) void doSwap(id, result.selected)
        }
        return state
      })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [manager],
  )

  useEffect(() => {
    // ⌃Tab/⇧⌃Tab keydowns reach the reducer through the command table
    // (shelf.next/previous, bound to Ctrl-Tab/Ctrl-Shift-Tab). What the
    // table can't express — Escape during drag or switcher and keydown
    // prevention when focus is outside any editor — goes through the
    // dispatcher's interceptor chain, keeping it the only window keydown listener.
    const unregister = registerKeyInterceptor((e) => {
      if (e.key === 'Escape' && dragCancelRef.current) {
        dragCancelRef.current()
        return true
      }
      if (e.key === 'Escape' && switcher.active) {
        dispatch({ type: 'escape' })
        return true
      }
      if (e.key === 'Tab' && e.ctrlKey) {
        // ensure the key never falls through to focus navigation even if
        // the binding is removed; the command itself runs via the table.
        e.preventDefault()
      }
      return false
    })
    const keyup = (e: KeyboardEvent) => {
      if (e.key === 'Control' && switcher.active) dispatch({ type: 'release' })
    }
    const blur = () => dispatch({ type: 'blur' })
    window.addEventListener('keyup', keyup, true)
    window.addEventListener('blur', blur)
    return () => {
      unregister()
      window.removeEventListener('keyup', keyup, true)
      window.removeEventListener('blur', blur)
    }
  }, [switcher.active, shelfIds.length, empty, dispatch, reveal])

  // Cancel any active shelf overlay/switcher/drag when focus mode activates.
  useEffect(() => {
    return subscribeUi(() => {
      if (!getUi().focusMode) return
      dragCancelRef.current?.()
      dispatch({ type: 'escape' })
      setRevealed(false)
      setShelfHovered(false)
      setHovered(null)
    })
  }, [dispatch])

  // expose for the command table (shelf.next / shelf.previous)
  useEffect(() => {
    shelfSwitcherApi.next = (backwards: boolean) => {
      if (getUi().focusMode) {
        notify('info', t('focus.shelfDisabled'))
        return
      }
      if (empty) {
        notify('info', t('shelf.empty'))
        return
      }
      reveal()
      if (!switcher.active) dispatch({ type: 'start', shelfCount: shelfIds.length, backwards })
      else dispatch({ type: 'tab', backwards, shelfCount: shelfIds.length })
    }
    shelfSwitcherApi.isActive = () => switcher.active
  })

  // ---- swap ----
  async function doSwap(cardId: string, slotIndex: number) {
    if (graceTimer.current) clearTimeout(graceTimer.current)
    if (peekTimer.current) clearTimeout(peekTimer.current)
    setHovered(null)
    setSuppressHover(true)
    const stage = stageRef.current
    const focused = manager.focused
    if (!stage || !focused) {
      await manager.swapIn(cardId)
      return
    }
    // Clear any in-flight swap layers / `wb-swapping` hidden state BEFORE
    // capturing the outgoing card so the snapshot is never blank or polluted.
    cancelSwapAnimation()
    stage.classList.remove('wb-swapping')
    const outHost = manager.hostFor(focused)
    const outFrame = outHost?.closest('[data-card-id]') as HTMLElement | null
    const stageRect = outFrame?.getBoundingClientRect()
    const thumbEl = rootRef.current?.querySelectorAll('.wb-shelfslot')[slotIndex]
    const thumbRect = thumbEl?.getBoundingClientRect()
    const inSnap = manager.snapshots.get(cardId)
    // Capture the outgoing card cleanly (CardManager hides shelf/preview
    // overlays during capture), then skip the duplicate recapture in swapIn.
    await manager.captureSnapshot(focused)
    if (manager.focused !== focused || !manager.shelf.includes(cardId)) return
    const outSnap = manager.snapshots.get(manager.cardId(focused))
    stage.classList.add('wb-swapping')
    void (async () => {
      if (stageRect && thumbRect && inSnap && outSnap && swapVariant !== 'none') {
        await runSwapAnimation({
          container: document.body,
          stageRect,
          thumbRect,
          inUrl: inSnap.url,
          outUrl: outSnap.url,
          durationScale: durScale,
          variant: swapVariant,
        })
      }
      stage.classList.remove('wb-swapping')
    })()
    await manager.swapIn(cardId, { skipOutgoingSnapshot: true })
  }

  // ---- dual conflict-free Pointer Events gestures (Issue #326) ----
  const startPointerGesture = (
    e: ReactPointerEvent<HTMLElement>,
    opts: { mode: 'spine'; fromIdx: number; cardId: string } | { mode: 'handle' },
  ) => {
    if (e.button !== 0) return
    if (opts.mode === 'spine' && (e.target as HTMLElement | null)?.closest('.wb-shelfclose')) {
      return
    }
    dragCancelRef.current?.()

    const pointerId = e.pointerId
    const startX = e.clientX
    const startY = e.clientY
    const originDockState = getUi().shelfDock
    const originDock = originDockState.dock
    const originOrientation = shelfOrientationFor(originDock)
    const originIsHorizontal = originOrientation === 'horizontal'
    const bounds = readStageBounds(stageRef.current)
    const count = manager.shelf.length
    const originCompactLayout = computeSpineStackLayout(
      count,
      null,
      originIsHorizontal ? bounds.width : bounds.height,
    )
    const verticalCompactLayout = computeSpineStackLayout(count, null, bounds.height)
    const originThickness =
      originDock === 'floating' ? SHELF_FLOATING_THICKNESS : SHELF_SPINE_THICKNESS
    const originHandleH = 0
    const originBox = computeShelfContainerPosition({
      dockState: originDockState,
      stageWidth: bounds.width,
      stageHeight: bounds.height,
      stackMainLength: originCompactLayout.totalHeight,
      compactMainLength: originCompactLayout.totalHeight,
      thickness: originThickness,
      compactThickness: originThickness,
      handleHeight: originHandleH,
      inset: 16,
    })

    const rootRect = rootRef.current?.getBoundingClientRect()
    const hasRootRect = Boolean(rootRect && rootRect.width > 0 && rootRect.height > 0)
    const startStageX = startX - bounds.left
    const startStageY = startY - bounds.top

    const draggedW = SHELF_FLOATING_THICKNESS
    const draggedH = verticalCompactLayout.totalHeight
    const grabOffsetX =
      opts.mode === 'handle' || originIsHorizontal
        ? draggedW / 2
        : Math.max(0, Math.min(draggedW, startStageX - originBox.left))
    const grabOffsetY =
      opts.mode === 'handle'
        ? -Math.round(SHELF_FLOATING_HANDLE_HEIGHT / 2)
        : originIsHorizontal
          ? draggedH / 2
          : Math.max(0, Math.min(draggedH, startStageY - originBox.top))

    const originSlot =
      opts.mode === 'spine' ? (originCompactLayout.slots[opts.fromIdx] ?? null) : null
    const originSlotCenter = originSlot
      ? originSlot.top +
        (opts.mode === 'spine' && opts.fromIdx < count - 1
          ? originCompactLayout.step / 2
          : originSlot.height / 2)
      : 0

    let phase: 'pending' | 'reorder' | 'dock' = 'pending'
    let disposed = false
    let latestDrop: ShelfReorderSlot | null = null
    let latestSnap: ShelfSnapResult | null = null

    const scheduleSuppressClick = () => {
      suppressClickRef.current = true
      if (suppressClickTimerRef.current) clearTimeout(suppressClickTimerRef.current)
      suppressClickTimerRef.current = setTimeout(() => {
        suppressClickTimerRef.current = null
        suppressClickRef.current = false
      }, 0)
    }

    const cleanup = () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('blur', onWindowBlur)
      document.body.classList.remove('wb-shelf-dragging')
      setDragState(null)
      if (dragCancelRef.current === cancel) {
        dragCancelRef.current = null
      }
    }

    const cancel = () => {
      if (disposed) return
      disposed = true
      if (phase !== 'pending') scheduleSuppressClick()
      cleanup()
    }

    const updateDockDrag = (clientX: number, clientY: number) => {
      const liveBounds = readStageBounds(stageRef.current)
      const pointerX = clientX - liveBounds.left
      const pointerY = clientY - liveBounds.top
      const left = Math.max(0, Math.min(liveBounds.width - draggedW, pointerX - grabOffsetX))
      const top = Math.max(16, Math.min(liveBounds.height - draggedH, pointerY - grabOffsetY))
      const horizontalCompactLayout = computeSpineStackLayout(count, null, liveBounds.width)
      const snap = computeShelfSnapTarget({
        pointerX,
        pointerY,
        shelfRect: { left, top, width: draggedW, height: draggedH },
        stageWidth: liveBounds.width,
        stageHeight: liveBounds.height,
        compactMainLength: verticalCompactLayout.totalHeight,
        compactHorizontalLength: horizontalCompactLayout.totalHeight,
      })
      latestSnap = snap
      setDragState({
        kind: 'dock',
        left,
        top,
        width: draggedW,
        height: draggedH,
        snap,
      })
    }

    const updateReorderDrag = (clientX: number, clientY: number) => {
      if (opts.mode !== 'spine') return
      let pointerOffset: number
      if (hasRootRect && rootRef.current) {
        const curRect = rootRef.current.getBoundingClientRect()
        pointerOffset = originIsHorizontal
          ? clientX - curRect.left
          : clientY - (curRect.top + originHandleH)
      } else {
        pointerOffset =
          originSlotCenter + (originIsHorizontal ? clientX - startX : clientY - startY)
      }
      const nextDrop = computeShelfReorderSlot(originCompactLayout, opts.fromIdx, pointerOffset)
      latestDrop = nextDrop
      setDragState((prev) => {
        if (
          prev?.kind === 'reorder' &&
          prev.drop?.insertIndex === nextDrop?.insertIndex &&
          prev.drop?.indicatorOffset === nextDrop?.indicatorOffset
        ) {
          return prev
        }
        return {
          kind: 'reorder',
          fromIdx: opts.fromIdx,
          cardId: opts.cardId,
          drop: nextDrop,
        }
      })
    }

    const enterActiveDrag = (nextPhase: 'reorder' | 'dock') => {
      phase = nextPhase
      if (graceTimer.current) clearTimeout(graceTimer.current)
      if (leaveTimer.current) clearTimeout(leaveTimer.current)
      if (peekTimer.current) clearTimeout(peekTimer.current)
      setHovered(null)
      setDodged(false)
      setRevealed(true)
      document.body.classList.add('wb-shelf-dragging')
      dragCancelRef.current = cancel
    }

    const onPointerMove = (ev: PointerEvent) => {
      if (disposed || ev.pointerId !== pointerId) return
      const dx = ev.clientX - startX
      const dy = ev.clientY - startY
      if (phase === 'pending') {
        if (opts.mode === 'handle') {
          if (Math.hypot(dx, dy) < 2) return
          enterActiveDrag('dock')
          updateDockDrag(ev.clientX, ev.clientY)
          return
        }
        const mainDelta = originIsHorizontal ? Math.abs(dx) : Math.abs(dy)
        const crossDelta = originIsHorizontal ? Math.abs(dy) : Math.abs(dx)
        if (crossDelta >= SHELF_DETACH_THRESHOLD_PX) {
          enterActiveDrag('dock')
          updateDockDrag(ev.clientX, ev.clientY)
          return
        }
        if (count > 1 && mainDelta >= SHELF_REORDER_THRESHOLD_PX && mainDelta >= crossDelta) {
          enterActiveDrag('reorder')
          updateReorderDrag(ev.clientX, ev.clientY)
          return
        }
        return
      }
      if (phase === 'reorder') {
        updateReorderDrag(ev.clientX, ev.clientY)
      } else {
        updateDockDrag(ev.clientX, ev.clientY)
      }
    }

    const onPointerUp = (ev: PointerEvent) => {
      if (disposed || ev.pointerId !== pointerId) return
      disposed = true
      if (phase === 'reorder' && opts.mode === 'spine') {
        scheduleSuppressClick()
        const drop = latestDrop
        cleanup()
        if (drop) {
          manager.reorderShelf(opts.fromIdx, drop.insertIndex)
        }
        return
      }
      if (phase === 'dock') {
        scheduleSuppressClick()
        const snap = latestSnap
        cleanup()
        if (snap) {
          setUi({
            shelfDock: {
              dock: snap.dock,
              edgeOffsetRatio: snap.edgeOffsetRatio,
              floatingPos: snap.floatingPos,
            },
          })
        }
        return
      }
      cleanup()
    }

    const onPointerCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return
      cancel()
    }

    const onWindowBlur = () => {
      cancel()
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('blur', onWindowBlur)
  }

  // §5.2 display modes: float/floatAvoid never retract; floating island has no
  // edge to hide against so it stays visible even in autoHide mode.
  const alwaysShown = displayMode !== 'autoHide' || dock === 'floating'
  const shown = alwaysShown || revealed || dragState !== null

  // float-and-dodge (§5.2): interacting with the stage area dims/indents the
  // shelf; nearing the currently docked edge (24px) or hovering restores it.
  useEffect(() => {
    if (displayMode !== 'floatAvoid') return
    const stage = stageRef.current
    const dodge = (e: Event) => {
      if (dragCancelRef.current) return
      const target = e.target as HTMLElement | null
      if (target?.closest?.('.wb-shelf, .wb-shelfpreview')) return
      setDodged(true)
    }
    const onMove = (e: MouseEvent) => {
      if (dock === 'floating') return
      const b = readStageBounds(stageRef.current)
      if (
        isPointerNearDockEdge(dock, e.clientX - b.left, e.clientY - b.top, b.width, b.height, 24)
      ) {
        setDodged(false)
      }
    }
    stage?.addEventListener('mousedown', dodge)
    stage?.addEventListener('keydown', dodge, true)
    window.addEventListener('mousemove', onMove)
    return () => {
      stage?.removeEventListener('mousedown', dodge)
      stage?.removeEventListener('keydown', dodge, true)
      window.removeEventListener('mousemove', onMove)
    }
  }, [displayMode, dock, stageRef])

  // preference demos (§9): "preview swap" swaps in the first shelf card;
  // "preview thumbnails" walks the hover highlight down the stack. An empty
  // shelf has nothing to reveal, so say so instead of staying silent. A new
  // demo press restarts the walk instead of running two walks at once.
  useEffect(() => {
    let walk: ReturnType<typeof setInterval> | null = null
    const stopWalk = () => {
      if (walk !== null) {
        clearInterval(walk)
        walk = null
      }
    }
    const unlisten = platform.onAppEvent('prefs-preview', (payload) => {
      const kind = (payload as { kind?: string })?.kind
      if (kind !== 'swap' && kind !== 'thumbs') return
      stopWalk()
      setHovered(null)
      if (shelfIds.length === 0) {
        notify('info', t('shelf.empty'))
        return
      }
      reveal()
      if (kind === 'swap') {
        const first = manager.shelf[0]
        if (first) void doSwap(first, 0)
        return
      }
      let i = 0
      walk = setInterval(() => {
        if (i >= shelfIds.length) {
          stopWalk()
          setHovered(null)
          return
        }
        setHovered(i)
        i++
      }, 420 * durScale)
    })
    return () => {
      unlisten()
      stopWalk()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manager, shelfIds.length, reveal, durScale])

  if (empty || focusMode) return null

  // ---- Scheme 7v5 layered spine geometry (4 edges + floating island) ----
  const stageW = stageSize.width
  const stageH = stageSize.height
  const isDockDragging = dragState?.kind === 'dock'
  const activeDock: ShelfDockMode = isDockDragging ? 'floating' : dock
  const activeOrientation = shelfOrientationFor(activeDock)
  const isHorizontal = activeOrientation === 'horizontal'
  const showHandle = shelfHovered || hovered !== null || isDockDragging

  const selectedRaw = dragState ? null : switcher.active ? switcher.selected : hovered
  const selected =
    selectedRaw !== null && selectedRaw >= 0 && selectedRaw < shelfIds.length ? selectedRaw : null

  const mainStageSpan = isHorizontal ? stageW : stageH
  const edgeLayout = computeSpineStackLayout(shelfIds.length, null, mainStageSpan)
  const stackLayout = computeSpineStackLayout(shelfIds.length, selected, mainStageSpan)

  const compactThickness =
    activeDock === 'floating' ? SHELF_FLOATING_THICKNESS : SHELF_SPINE_THICKNESS
  const expandedThickness = isHorizontal
    ? SHELF_HORIZONTAL_EXPANDED_THICKNESS
    : SHELF_VERTICAL_EXPANDED_THICKNESS
  const currentThickness = selected !== null ? expandedThickness : compactThickness

  const edgeBox = computeShelfContainerPosition({
    dockState,
    stageWidth: stageW,
    stageHeight: stageH,
    stackMainLength: edgeLayout.totalHeight,
    compactMainLength: edgeLayout.totalHeight,
    thickness: SHELF_SPINE_THICKNESS,
    compactThickness: SHELF_SPINE_THICKNESS,
    handleHeight: 0,
    inset: 16,
  })
  const stackBox = computeShelfContainerPosition({
    dockState,
    stageWidth: stageW,
    stageHeight: stageH,
    stackMainLength: stackLayout.totalHeight,
    compactMainLength: edgeLayout.totalHeight,
    thickness: currentThickness,
    compactThickness,
    handleHeight: 0,
    inset: 16,
  })

  const edgeContainerStyle: CSSProperties = isHorizontal
    ? { left: edgeBox.left, width: edgeBox.width }
    : { top: edgeBox.top, height: edgeBox.height }

  const shelfContainerStyle: CSSProperties = isDockDragging
    ? {
        left: dragState.left,
        top: dragState.top,
        width: dragState.width,
        height: dragState.height,
      }
    : activeDock === 'floating'
      ? {
          left: stackBox.left,
          top: stackBox.top,
          height: stackBox.height,
        }
      : isHorizontal
        ? { left: stackBox.left, width: stackBox.width }
        : { top: stackBox.top, height: stackBox.height }

  const selectedCard = selected !== null ? manager.byId(shelfIds[selected]) : null
  const selectedSlot = selected !== null ? stackLayout.slots[selected] : null
  const selectedStatus = shelfCardStatus(selectedCard)
  const selectedIsSsh = isSshTerminalCard(selectedCard)
  const selectedSnap = selected !== null ? manager.snapshots.get(shelfIds[selected]) : undefined
  const selectedMdDoc =
    shown && selected !== null && !selectedSnap ? getMarkdownPreviewDoc(selectedCard) : null
  const selectedMdStartLine =
    selectedCard && selectedMdDoc ? (manager.restoredScrollTopLine?.(selectedCard) ?? 1) : 1

  const previewPos =
    selectedSlot !== null
      ? computeShelfPreviewPosition({
          dock: activeDock,
          anchorRect: isHorizontal
            ? {
                left: stackBox.left + selectedSlot.top,
                top: activeDock === 'top' ? 0 : Math.max(0, stageH - expandedThickness),
                width: selectedSlot.height,
                height: expandedThickness,
              }
            : {
                left:
                  activeDock === 'right'
                    ? Math.max(0, stageW - expandedThickness)
                    : activeDock === 'left'
                      ? 0
                      : stackBox.left,
                top: stackBox.top + selectedSlot.top,
                width: expandedThickness,
                height: selectedSlot.height,
              },
          stageWidth: stageW,
          stageHeight: stageH,
        })
      : null

  const cancelHoverLeave = () => {
    if (graceTimer.current) clearTimeout(graceTimer.current)
    if (leaveTimer.current) clearTimeout(leaveTimer.current)
    setShelfHovered(true)
    if (dodged) setDodged(false)
  }

  const scheduleHoverLeave = () => {
    if (dragCancelRef.current) return
    // 180ms grace before treating it as a real leave so pointer travel across
    // the spine <-> preview gap never flickers or collapses the preview card.
    if (graceTimer.current) clearTimeout(graceTimer.current)
    graceTimer.current = setTimeout(() => {
      setShelfHovered(false)
      setHovered(null)
      scheduleRetract()
    }, SHELF_LEAVE_GRACE_MS)
  }

  const previewInteractive = !switcher.active && !dragState

  return (
    <>
      {/* 4-edge dashed snap zone preview while dragging the whole shelf */}
      {isDockDragging && dragState.snap.previewRect && (
        <div
          className="wb-shelf-snap-preview"
          data-snap-edge={dragState.snap.dock}
          aria-label={t('shelf.snapPreview')}
          style={{
            left: dragState.snap.previewRect.left,
            top: dragState.snap.previewRect.top,
            width: dragState.snap.previewRect.width,
            height: dragState.snap.previewRect.height,
          }}
        />
      )}

      {/* Unhovered compact layered paper-spine edge (bottom-over-top, no count pill) */}
      {!shown && activeDock !== 'floating' && (
        <div
          className="wb-shelfedge"
          data-dock={activeDock}
          data-orientation={activeOrientation}
          style={edgeContainerStyle}
          onMouseEnter={reveal}
        >
          {shelfIds.map((id, i) => {
            const card = manager.byId(id)
            const slot = edgeLayout.slots[i]
            const isSsh = isSshTerminalCard(card)
            const statusDot = shelfCardStatus(card)
            const tabStyle: CSSProperties = isHorizontal
              ? { left: slot.top, width: slot.height, zIndex: slot.zIndex }
              : { top: slot.top, height: slot.height, zIndex: slot.zIndex }
            return (
              <div
                key={id}
                className="wb-shelfedge-tab"
                data-card-kind={card?.kind ?? 'markdown'}
                data-depth={i < shelfIds.length - 1 ? 'back' : 'front'}
                style={tabStyle}
                onMouseEnter={() => {
                  reveal()
                  if (!suppressHover && !switcher.active) setHovered(i)
                }}
              >
                <span className="wb-shelfspine-icon" data-card-icon-kind={shelfCardIconKind(card)}>
                  <CardKindIcon kind={card?.kind} isSsh={isSsh} size={12} />
                </span>
                {statusDot && <span className={`wb-shelfspine-dot ${statusDot}`} />}
              </div>
            )
          })}
        </div>
      )}

      <div
        ref={rootRef}
        className={`wb-shelf ${shown ? 'revealed' : ''} ${dodged && alwaysShown && !dragState ? 'dodged' : ''} ${dragState ? 'is-dragging' : ''}`}
        data-dock={activeDock}
        data-orientation={activeOrientation}
        data-dragging={dragState ? dragState.kind : undefined}
        aria-label={dockAriaLabel(activeDock)}
        style={shelfContainerStyle}
        onMouseLeave={scheduleHoverLeave}
        onMouseEnter={cancelHoverLeave}
      >
        {/* Pure-paper 3-dot drag handle revealed on hover across all 5 dock states (Issue #326) */}
        <div
          className={`wb-shelf-handle${showHandle ? ' visible' : ''}`}
          role="button"
          tabIndex={-1}
          data-visible={showHandle ? 'true' : 'false'}
          data-dock={activeDock}
          data-orientation={activeOrientation}
          aria-hidden={!showHandle || undefined}
          aria-label={t('shelf.dragHandle')}
          title={t('shelf.dragHandle')}
          onMouseEnter={() => {
            cancelHoverLeave()
            if (!dragState) setHovered(null)
          }}
          onPointerDown={(e) => startPointerGesture(e, { mode: 'handle' })}
        >
          <span className="wb-shelf-handle-dot" />
          <span className="wb-shelf-handle-dot" />
          <span className="wb-shelf-handle-dot" />
        </div>

        {shelfIds.map((id, i) => {
          const card = manager.byId(id)
          const slot = stackLayout.slots[i]
          const isSel = slot.expanded
          const isSsh = isSshTerminalCard(card)
          const statusDot = shelfCardStatus(card)
          const spineTitle = formatShelfSpineTitle(card?.title() ?? '')
          const isDraggedSlot = dragState?.kind === 'reorder' && dragState.fromIdx === i
          const slotStyle: CSSProperties = isHorizontal
            ? {
                left: slot.top,
                width: slot.height,
                zIndex: slot.zIndex,
              }
            : {
                top: slot.top,
                height: slot.height,
                zIndex: slot.zIndex,
              }
          return (
            <div
              key={id}
              className="wb-shelfslot"
              data-card-id={id}
              data-expanded={isSel ? 'true' : 'false'}
              data-dragging-slot={isDraggedSlot ? 'true' : undefined}
              style={slotStyle}
              onMouseEnter={() => {
                if (!dragState && !suppressHover && !switcher.active) setHovered(i)
              }}
              onPointerDown={(e) =>
                startPointerGesture(e, { mode: 'spine', fromIdx: i, cardId: id })
              }
              onClick={() => {
                if (suppressClickRef.current) {
                  suppressClickRef.current = false
                  return
                }
                void doSwap(id, i)
              }}
            >
              <div
                className={`wb-shelfthumb ${isSel ? 'selected' : ''}`}
                data-spine-state={isSel ? 'expanded' : 'compact'}
                data-card-kind={card?.kind ?? 'markdown'}
                data-depth={i < shelfIds.length - 1 ? 'back' : 'front'}
              >
                <span className="wb-shelfspine-icon" data-card-icon-kind={shelfCardIconKind(card)}>
                  <CardKindIcon kind={card?.kind} isSsh={isSsh} size={isSel ? 14 : 12} />
                </span>
                {isSel && <span className="wb-shelfspine-title">{spineTitle}</span>}
                {statusDot && <span className={`wb-shelfspine-dot ${statusDot}`} />}
                {isSel && (
                  <button
                    type="button"
                    className="wb-shelfclose"
                    aria-label={t('card.closeTip')}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation()
                      void manager.closeShelfCard(id)
                    }}
                  >
                    <Icon icon={X} size={10} />
                  </button>
                )}
              </div>
            </div>
          )
        })}

        {/* 2px soft C1 insertion line while reordering spines along stack axis */}
        {dragState?.kind === 'reorder' && dragState.drop && (
          <div
            className="wb-shelf-insert-line"
            data-orientation={activeOrientation}
            style={
              isHorizontal
                ? { left: dragState.drop.indicatorOffset }
                : { top: dragState.drop.indicatorOffset }
            }
          />
        )}
      </div>

      {/* Pure White preview card (§5.4, Issue #278 / #326) — opens inward, clickable to swap */}
      {shown && !dragState && selected !== null && selectedCard && previewPos && (
        <div
          className="wb-shelfpreview"
          role={previewInteractive ? 'button' : undefined}
          tabIndex={previewInteractive ? -1 : undefined}
          aria-label={
            previewInteractive ? t('shelf.swapHint', { title: selectedCard.title() }) : undefined
          }
          data-interactive={previewInteractive ? 'true' : 'false'}
          data-placement={previewPos.placement}
          data-dock={activeDock}
          style={{
            left: previewPos.left,
            top: previewPos.top,
            width: previewPos.width,
          }}
          onMouseEnter={() => {
            if (previewInteractive) cancelHoverLeave()
          }}
          onMouseLeave={() => {
            if (previewInteractive) scheduleHoverLeave()
          }}
          onMouseDown={(e) => {
            if (previewInteractive) e.stopPropagation()
          }}
          onClick={() => {
            if (!previewInteractive) return
            const cardId = shelfIds[selected]
            if (!cardId) return
            setShelfHovered(false)
            scheduleRetract()
            void doSwap(cardId, selected)
          }}
        >
          <div className="wb-shelfpreview-surface">
            <div className="wb-shelfpreview-head">
              <span
                className="wb-shelfpreview-icon"
                data-card-icon-kind={shelfCardIconKind(selectedCard)}
              >
                <CardKindIcon kind={selectedCard.kind} isSsh={selectedIsSsh} size={14} />
              </span>
              {selectedIsSsh && <span className="wb-ssh-badge">SSH</span>}
              <span className="wb-shelfpreview-title">{selectedCard.title()}</span>
              {selectedStatus && <span className={`wb-shelfspine-dot ${selectedStatus}`} />}
              <span className="wb-shelfpreview-index">
                {selected + 1} / {shelfIds.length}
              </span>
            </div>
            <div className="wb-shelfpreview-body">
              <ShelfPreviewBody
                snapUrl={selectedSnap?.url}
                doc={selectedMdDoc}
                startLine={selectedMdStartLine}
                cardKind={selectedCard.kind}
                iconKind={shelfCardIconKind(selectedCard)}
                isSsh={selectedIsSsh}
                title={selectedCard.title()}
              />
            </div>
            <div className="wb-shelfpreview-foot">
              <span className="wb-shelfpreview-meta">
                {formatShelfPreviewSubtitle({
                  path: selectedCard.path(),
                  workspaceRoot,
                  title: selectedCard.title(),
                  isSsh: selectedIsSsh,
                  sshTarget: shelfCardSshTarget(selectedCard),
                  fallbackLabel: shelfCardFallbackLabel(selectedCard),
                })}
              </span>
              <span className="wb-shelfpreview-hint">
                {switcher.active ? t('shelf.releaseToSwap') : t('shelf.clickToSwap')}
              </span>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
