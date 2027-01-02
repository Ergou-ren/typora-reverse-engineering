// Dual-sidebar icon rail + drawer + resizer (workbench-ui-design §3/§6.1–6.2,
// Issues #138, #180, #272, #322 & #325). Supports left <-> right cross-side
// Pointer Events drag docking, same-side vertical reorder, right-click move
// menu, independent width/open state, and 0px auto-hide when right rail is empty.
import { t } from '../i18n'
import { activeScopes, runCommand } from '../commands'
import { registerKeyInterceptor } from '../commands/dispatcher'
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { dockRailPanel, getUi, setUi, subscribeUi, toggleRightSidebar } from './uiStore'
import {
  RAIL_DRAG_THRESHOLD_PX,
  resolveRailDragTarget,
  type RailDragTarget,
  type RailItemRect,
  type RailPanelId,
  type SidebarSide,
} from './iconRailOrder'
import {
  clampDualSidebarWidths,
  clampSidebarWidth,
  ICON_RAIL_WIDTH,
  maxSidebarWidth,
  resolveSidebarDrag,
  SIDEBAR_KEY_STEP,
  SIDEBAR_MIN_WIDTH,
} from './sidebarResize'
import { getUpdaterState, subscribeUpdater, type UpdaterState } from './updaterStore'
import { summarizeReleaseNotes } from './updaterController'
import type { WorkspaceController } from './workspaceController'
import type { CardManager } from './cardManager'
import type { SshTargetInput } from '../platform/types'
import { FileTreePanel } from './FileTreePanel'
import { copyPathToClipboard } from './copyPath'
import { OutlinePanel } from './OutlinePanel'
import { AnnotationsPanel } from './AnnotationsPanel'
import { BacklinksPanel } from './BacklinksPanel'
import { CalendarWidget } from './CalendarWidget'
import { SearchPanel } from './search/SearchPanel'
import { SessionsPanel } from './SessionsPanel'
import { getGitState, subscribeGit } from './gitStore'
import { getAntigravityState, subscribeAntigravity } from './antigravityStore'
import { getCodexState, subscribeCodex } from './codexStore'

// On-demand lazy sidebar panels (Issue #360): keep heavy Git & Agent UI code
// out of the initial main entry chunk until the user opens or wakes them.
const LazyGitPanel = lazy(() => import('./GitPanel').then((m) => ({ default: m.GitPanel })))
const LazyAgentPanel = lazy(() => import('./AgentPanel').then((m) => ({ default: m.AgentPanel })))
import { TasksWidget } from './TasksWidget'
import { countRunningTerminals } from './sessionsModel'
import {
  BOTTOM_WIDGETS_MIN_HEIGHT,
  clampBottomWidgetsHeight,
  defaultBottomWidgetsHeight,
} from '../modules/calendar/calendarModel'
import {
  Check,
  Copy,
  Download,
  Folder,
  GitPullRequest,
  House,
  Icon,
  PanelLeft,
  PanelRight,
  Plus,
  RotateCw,
  Search,
  Settings,
  Sparkles,
  Terminal,
} from '../ui/Icon'

export interface SidebarProps {
  side?: SidebarSide
  controller: WorkspaceController
  manager: CardManager
  onNewTerminal?: () => void
  onOpenTerminalInDir?: (dir: string) => void
  onConnectSsh?: (target: SshTargetInput) => void
  onNewSsh?: () => void
  onUpdateAction?: () => void
}

function panelLabel(panelId: RailPanelId): string {
  switch (panelId) {
    case 'home':
      return t('sidebar.home')
    case 'search':
      return t('sidebar.search')
    case 'sessions':
      return t('sidebar.sessions')
    case 'git':
      return t('sidebar.git')
    case 'agent':
      return t('sidebar.agent')
  }
}

function updaterTooltip(state: UpdaterState): string {
  switch (state.status) {
    case 'available': {
      const notes = summarizeReleaseNotes(state.info.body)
      return notes
        ? t('updater.btn.availableWithNotes', { version: state.info.version, notes })
        : t('updater.btn.available', { version: state.info.version })
    }
    case 'downloading':
      return state.percent !== null
        ? t('updater.btn.downloadingPct', {
            version: state.info.version,
            percent: state.percent,
          })
        : t('updater.btn.downloading', { version: state.info.version })
    case 'ready':
      return t('updater.btn.ready', { version: state.info.version })
    case 'installing':
      return t('updater.btn.installing', { version: state.info.version })
    case 'error':
      return t('updater.btn.retry', { error: state.message })
    default:
      return ''
  }
}

function collectRailRects(side: SidebarSide, fallbackEl: HTMLElement | null): RailItemRect[] {
  const railEl =
    document.querySelector<HTMLElement>(`.wb-iconrail[data-rail-side="${side}"]`) ?? fallbackEl
  if (!railEl) return []
  const order = side === 'left' ? getUi().sidebarRailOrder : getUi().rightRailOrder
  const rects: RailItemRect[] = []
  for (const id of order) {
    const btn = railEl.querySelector<HTMLElement>(`[data-rail-panel="${id}"]`)
    if (!btn) continue
    const r = btn.getBoundingClientRect()
    rects.push({ id, top: r.top, height: r.height })
  }
  return rects
}

function createDockOverlayElement(targetSide: SidebarSide): HTMLDivElement {
  const overlay = document.createElement('div')
  overlay.className = `wb-rail-dock-overlay wb-rail-dock-overlay-${targetSide}`
  overlay.dataset.dockSide = targetSide
  overlay.setAttribute('aria-hidden', 'true')

  const card = document.createElement('div')
  card.className = 'wb-rail-dock-overlay-card'
  const title = document.createElement('div')
  title.className = 'wb-rail-dock-overlay-title'
  title.textContent =
    targetSide === 'right' ? t('sidebar.dockRightTitle') : t('sidebar.dockLeftTitle')
  const hint = document.createElement('div')
  hint.className = 'wb-rail-dock-overlay-hint'
  hint.textContent = t('sidebar.dockHint')
  card.append(title, hint)
  overlay.appendChild(card)
  return overlay
}

function otherSideOccupiedWidth(side: SidebarSide): number {
  const cur = getUi()
  if (side === 'left') {
    const hasRight = cur.rightRailOrder.length > 0
    return (
      (hasRight ? ICON_RAIL_WIDTH : 0) +
      (hasRight && cur.rightSidebarOpen ? cur.rightSidebarWidth : 0)
    )
  }
  return (
    ICON_RAIL_WIDTH + (cur.sidebarOpen && cur.sidebarRailOrder.length > 0 ? cur.sidebarWidth : 0)
  )
}

export function Sidebar(props: SidebarProps) {
  const side: SidebarSide = props.side ?? 'left'
  const isRight = side === 'right'
  const ui = useSyncExternalStore(subscribeUi, getUi)
  const gitTotalChanges = useSyncExternalStore(subscribeGit, () => getGitState().totalChanges)
  const agyPendingCount = useSyncExternalStore(
    subscribeAntigravity,
    () => getAntigravityState().pendingPermissions.length,
  )
  const codexPendingCount = useSyncExternalStore(
    subscribeCodex,
    () => getCodexState().pendingApprovalCount,
  )
  const agentPendingCount = agyPendingCount + codexPendingCount
  const updater = useSyncExternalStore(subscribeUpdater, getUpdaterState)
  const [runningTerminals, setRunningTerminals] = useState(() =>
    countRunningTerminals(props.manager),
  )
  const [focusedKind, setFocusedKind] = useState<string | null>(
    () => props.manager.focused?.kind ?? null,
  )
  const [wsCopied, setWsCopied] = useState(false)
  const wsCopiedTimerRef = useRef<number | null>(null)
  useEffect(() => {
    return () => {
      if (wsCopiedTimerRef.current !== null) {
        window.clearTimeout(wsCopiedTimerRef.current)
      }
    }
  }, [])
  const triggerWorkspaceCopy = async (rootPath: string) => {
    const ok = await copyPathToClipboard(rootPath, 'absolute')
    if (!ok) return
    setWsCopied(true)
    if (wsCopiedTimerRef.current !== null) {
      window.clearTimeout(wsCopiedTimerRef.current)
    }
    wsCopiedTimerRef.current = window.setTimeout(() => {
      wsCopiedTimerRef.current = null
      setWsCopied(false)
    }, 1200)
  }
  useEffect(() => {
    const sync = () => {
      setRunningTerminals(countRunningTerminals(props.manager))
      setFocusedKind(props.manager.focused?.kind ?? null)
    }
    sync()
    const u1 = props.manager.onChange(sync)
    const u2 = props.manager.onCardEvent(sync)
    return () => {
      u1()
      u2()
    }
  }, [props.manager])

  const isMarkdownFocused = focusedKind === 'markdown'
  const isReaderFocused = focusedKind === 'pdf' || focusedKind === 'epub'
  const contextualTab: 'backlinks' | 'annotations' | null = isMarkdownFocused
    ? 'backlinks'
    : isReaderFocused
      ? 'annotations'
      : null
  const activeHomeTab: 'files' | 'outline' | 'backlinks' | 'annotations' =
    ui.homeTab === 'files' || ui.homeTab === 'outline' ? ui.homeTab : (contextualTab ?? 'files')

  useEffect(() => {
    if (ui.homeTab === 'annotations' && isMarkdownFocused) {
      setUi({ homeTab: 'backlinks' })
    } else if (ui.homeTab === 'backlinks' && isReaderFocused) {
      setUi({ homeTab: 'annotations' })
    }
  }, [ui.homeTab, isMarkdownFocused, isReaderFocused])

  const openNewTerminal = props.onNewTerminal ?? (() => void props.manager.openKind('terminal'))
  const rootName = ui.workspaceRoot ? (ui.workspaceRoot.split('/').pop() ?? ui.workspaceRoot) : null
  const showUpdateBtn = !isRight && updater.status !== 'idle' && updater.status !== 'checking'
  const updateBusy = updater.status === 'downloading' || updater.status === 'installing'
  const updateTip = showUpdateBtn ? updaterTooltip(updater) : ''

  const railOrder = isRight ? ui.rightRailOrder : ui.sidebarRailOrder
  const activePanel = isRight ? ui.rightSidebarPanel : ui.sidebarPanel
  const drawerOpen = isRight
    ? ui.rightSidebarOpen && railOrder.length > 0
    : ui.sidebarOpen && railOrder.length > 0
  const drawerWidth = isRight ? ui.rightSidebarWidth : ui.sidebarWidth

  const iconRailRef = useRef<HTMLDivElement>(null)
  const sidebarRef = useRef<HTMLDivElement>(null)
  const resizerRef = useRef<HTMLDivElement>(null)
  const railSuppressClickRef = useRef<RailPanelId | null>(null)
  const railSuppressTimerRef = useRef<number | null>(null)
  const railCancelDragRef = useRef<(() => void) | null>(null)

  const [railContextMenu, setRailContextMenu] = useState<{
    panelId: RailPanelId
    x: number
    y: number
  } | null>(null)
  const railMenuRef = useRef<HTMLDivElement>(null)

  const dragRef = useRef<{
    pointerId: number
    originX: number
    open: boolean
    latestWidth: number | null
  } | null>(null)

  useEffect(() => {
    return () => {
      railCancelDragRef.current?.()
      if (railSuppressTimerRef.current !== null) {
        window.clearTimeout(railSuppressTimerRef.current)
        railSuppressTimerRef.current = null
      }
      document.body.classList.remove('wb-resizing-col')
      document.body.classList.remove('wb-resizing-row')
    }
  }, [])

  // Close icon rail context menu on outside pointerdown, Escape, or window blur.
  useEffect(() => {
    if (!railContextMenu) return
    const firstItem = railMenuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')
    firstItem?.focus({ preventScroll: true })
    const onPointerDown = (ev: PointerEvent) => {
      if (railMenuRef.current?.contains(ev.target as Node)) return
      setRailContextMenu(null)
    }
    const onBlur = () => setRailContextMenu(null)
    const unregKey = registerKeyInterceptor((ev) => {
      if (ev.key === 'Escape') {
        setRailContextMenu(null)
        return true
      }
      return false
    })
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('blur', onBlur)
      unregKey()
    }
  }, [railContextMenu])

  // Clamp persisted/expanded left & right sidebar widths jointly on window resize
  // so the stage always retains at least STAGE_MIN_WIDTH. Registered once on left.
  useEffect(() => {
    if (isRight) return
    let rafId: number | null = null
    const onResize = () => {
      if (rafId !== null) return
      rafId = requestAnimationFrame(() => {
        rafId = null
        const cur = getUi()
        const next = clampDualSidebarWidths(cur.sidebarWidth, cur.rightSidebarWidth, {
          viewportWidth: window.innerWidth,
          leftOpen: cur.sidebarOpen && cur.sidebarRailOrder.length > 0,
          rightOpen: cur.rightSidebarOpen && cur.rightRailOrder.length > 0,
          rightRailVisible: cur.rightRailOrder.length > 0,
        })
        if (next.leftWidth !== cur.sidebarWidth || next.rightWidth !== cur.rightSidebarWidth) {
          setUi({ sidebarWidth: next.leftWidth, rightSidebarWidth: next.rightWidth })
        }
      })
    }
    window.addEventListener('resize', onResize, { passive: true })
    return () => {
      window.removeEventListener('resize', onResize)
      if (rafId !== null) cancelAnimationFrame(rafId)
    }
  }, [isRight])

  const onRailBtnPointerDown = (e: ReactPointerEvent<HTMLButtonElement>, panelId: RailPanelId) => {
    if (e.button !== 0) return
    setRailContextMenu(null)
    railCancelDragRef.current?.()

    const sourceBtn = e.currentTarget
    const btnRect = sourceBtn.getBoundingClientRect()
    const pointerId = e.pointerId
    const startX = e.clientX
    const startY = e.clientY
    const offsetX = e.clientX - btnRect.left
    const offsetY = e.clientY - btnRect.top
    const labelText = panelLabel(panelId)

    let active = false
    let disposed = false
    let ghostEl: HTMLDivElement | null = null
    let ghostLabelEl: HTMLSpanElement | null = null
    let overlayEl: HTMLDivElement | null = null
    let dropIndicatorEl: HTMLElement | null = null
    let dropIndicatorClass: string | null = null
    let currentTarget: RailDragTarget | null = null
    let unregisterKey: (() => void) | null = null

    const scheduleSuppressClick = (id: RailPanelId) => {
      railSuppressClickRef.current = id
      if (railSuppressTimerRef.current !== null) {
        window.clearTimeout(railSuppressTimerRef.current)
      }
      railSuppressTimerRef.current = window.setTimeout(() => {
        railSuppressTimerRef.current = null
        if (railSuppressClickRef.current === id) {
          railSuppressClickRef.current = null
        }
      }, 0)
    }

    const clearDropIndicator = () => {
      if (dropIndicatorEl && dropIndicatorClass) {
        dropIndicatorEl.classList.remove(dropIndicatorClass)
      }
      dropIndicatorEl = null
      dropIndicatorClass = null
    }

    const clearDockOverlay = () => {
      if (overlayEl) {
        overlayEl.remove()
        overlayEl = null
      }
    }

    const positionGhost = (clientX: number, clientY: number, docking: boolean) => {
      if (!ghostEl) return
      const x = Math.round(docking ? clientX - 18 : clientX - offsetX)
      const y = Math.round(clientY - offsetY)
      ghostEl.style.transform = `translate3d(${x}px, ${y}px, 0)`
    }

    const syncTargetVisuals = (next: RailDragTarget | null) => {
      const sameTarget =
        next?.kind === currentTarget?.kind &&
        next?.side === currentTarget?.side &&
        next?.insertIndex === currentTarget?.insertIndex &&
        next?.targetId === currentTarget?.targetId &&
        next?.position === currentTarget?.position
      if (sameTarget) return
      currentTarget = next

      clearDropIndicator()
      if (next?.targetId && next.position) {
        const targetRail = document.querySelector<HTMLElement>(
          `.wb-iconrail[data-rail-side="${next.side}"]`,
        )
        const targetBtn = targetRail?.querySelector<HTMLElement>(
          `[data-rail-panel="${next.targetId}"]`,
        )
        if (targetBtn) {
          const cls = next.position === 'before' ? 'wb-rail-drop-before' : 'wb-rail-drop-after'
          targetBtn.classList.add(cls)
          dropIndicatorEl = targetBtn
          dropIndicatorClass = cls
        }
      }

      if (next?.kind === 'dock') {
        if (!overlayEl || overlayEl.dataset.dockSide !== next.side) {
          clearDockOverlay()
          const hostEl = iconRailRef.current?.closest<HTMLElement>('.wb-body') ?? document.body
          overlayEl = createDockOverlayElement(next.side)
          hostEl.appendChild(overlayEl)
        }
        if (ghostEl && ghostLabelEl) {
          ghostEl.classList.add('is-docking')
          ghostLabelEl.textContent =
            next.side === 'right'
              ? t('sidebar.dockPillRight', { panel: labelText })
              : t('sidebar.dockPillLeft', { panel: labelText })
        }
      } else {
        clearDockOverlay()
        if (ghostEl && ghostLabelEl) {
          ghostEl.classList.remove('is-docking')
          ghostLabelEl.textContent = ''
        }
      }
    }

    const cleanup = () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('blur', onWindowBlur)
      if (unregisterKey) {
        unregisterKey()
        unregisterKey = null
      }
      clearDropIndicator()
      clearDockOverlay()
      sourceBtn.classList.remove('wb-rail-drag-source')
      if (ghostEl) {
        ghostEl.remove()
        ghostEl = null
        ghostLabelEl = null
      }
      document.body.classList.remove('wb-rail-dragging')
      if (railCancelDragRef.current === cancel) {
        railCancelDragRef.current = null
      }
    }

    const cancel = () => {
      if (disposed) return
      disposed = true
      if (active) scheduleSuppressClick(panelId)
      cleanup()
    }

    const onPointerMove = (ev: PointerEvent) => {
      if (disposed || ev.pointerId !== pointerId) return
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < RAIL_DRAG_THRESHOLD_PX) return
        active = true
        document.body.classList.add('wb-rail-dragging')
        sourceBtn.classList.add('wb-rail-drag-source')
        const ghost = document.createElement('div')
        ghost.className = 'wb-rail-drag-ghost'
        ghost.setAttribute('aria-hidden', 'true')
        ghost.dataset.dragPanel = panelId
        const clone = sourceBtn.cloneNode(true) as HTMLElement
        clone.removeAttribute('data-rail-panel')
        clone.removeAttribute('id')
        while (clone.firstChild) ghost.appendChild(clone.firstChild)
        const pillLabel = document.createElement('span')
        pillLabel.className = 'wb-rail-drag-ghost-label'
        ghost.appendChild(pillLabel)
        document.body.appendChild(ghost)
        ghostEl = ghost
        ghostLabelEl = pillLabel
        positionGhost(ev.clientX, ev.clientY, false)
        unregisterKey = registerKeyInterceptor((keyEv) => {
          if (keyEv.key === 'Escape') {
            cancel()
            return true
          }
          return false
        })
      }

      const bodyEl = iconRailRef.current?.closest<HTMLElement>('.wb-body')
      const rawBodyRect = bodyEl?.getBoundingClientRect()
      const bodyRect =
        rawBodyRect && rawBodyRect.width > 0
          ? { left: rawBodyRect.left, right: rawBodyRect.right, width: rawBodyRect.width }
          : { left: 0, right: window.innerWidth || 1280, width: window.innerWidth || 1280 }

      const leftRects = collectRailRects('left', side === 'left' ? iconRailRef.current : null)
      const rightRects = collectRailRects('right', side === 'right' ? iconRailRef.current : null)
      const nextTarget = resolveRailDragTarget({
        bodyRect,
        sourceSide: side,
        draggedId: panelId,
        clientX: ev.clientX,
        clientY: ev.clientY,
        leftRects,
        rightRects,
      })
      syncTargetVisuals(nextTarget)
      positionGhost(ev.clientX, ev.clientY, nextTarget?.kind === 'dock')
    }

    const onPointerUp = (ev: PointerEvent) => {
      if (disposed || ev.pointerId !== pointerId) return
      disposed = true
      const wasActive = active
      const drop = currentTarget
      cleanup()
      if (wasActive) {
        scheduleSuppressClick(panelId)
        if (drop) {
          dockRailPanel(panelId, drop.side, drop.insertIndex)
        }
      }
    }

    const onPointerCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return
      cancel()
    }

    const onWindowBlur = () => {
      cancel()
    }

    railCancelDragRef.current = cancel
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('blur', onWindowBlur)
  }

  const onRailBtnClick = (e: ReactMouseEvent<HTMLButtonElement>, panelId: RailPanelId) => {
    if (railSuppressClickRef.current === panelId) {
      railSuppressClickRef.current = null
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if (isRight) {
      if (ui.rightSidebarPanel === panelId) {
        toggleRightSidebar()
      } else {
        setUi({ rightSidebarPanel: panelId, rightSidebarOpen: true })
      }
      return
    }
    if (ui.sidebarPanel === panelId) {
      setUi({ sidebarOpen: !ui.sidebarOpen })
    } else {
      setUi({ sidebarPanel: panelId, sidebarOpen: true })
    }
  }

  const onRailBtnContextMenu = (e: ReactMouseEvent<HTMLButtonElement>, panelId: RailPanelId) => {
    e.preventDefault()
    e.stopPropagation()
    const vw = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280
    const vh = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 800
    const x = Math.max(8, Math.min(e.clientX, vw - 188))
    const y = Math.max(8, Math.min(e.clientY, vh - 52))
    setRailContextMenu({ panelId, x, y })
  }

  const onResizerPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || railOrder.length === 0) return
    e.preventDefault()
    const railRect = iconRailRef.current?.getBoundingClientRect()
    const originX = isRight
      ? railRect && railRect.width > 0
        ? railRect.left
        : (window.innerWidth || 1280) - ICON_RAIL_WIDTH
      : railRect && railRect.width > 0
        ? railRect.right
        : ICON_RAIL_WIDTH
    const cur = getUi()
    const curOpen = isRight ? cur.rightSidebarOpen : cur.sidebarOpen
    const curWidth = isRight ? cur.rightSidebarWidth : cur.sidebarWidth
    dragRef.current = {
      pointerId: e.pointerId,
      originX,
      open: curOpen,
      latestWidth: curOpen ? curWidth : null,
    }
    sidebarRef.current?.classList.add('resizing')
    resizerRef.current?.classList.add('dragging')
    document.body.classList.add('wb-resizing-col')
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* jsdom or synthetic pointer without active pointerId */
    }
  }

  const onResizerPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || e.pointerId !== drag.pointerId) return
    const rawWidth = isRight ? drag.originX - e.clientX : e.clientX - drag.originX
    const next = resolveSidebarDrag(rawWidth, window.innerWidth, otherSideOccupiedWidth(side))
    const sidebarEl = sidebarRef.current
    const resizerEl = resizerRef.current
    if (next.open && next.width !== null) {
      drag.latestWidth = next.width
      if (sidebarEl) sidebarEl.style.setProperty('--sidebar-w', `${next.width}px`)
      if (resizerEl) resizerEl.setAttribute('aria-valuenow', String(next.width))
      if (!drag.open) {
        drag.open = true
        setUi(isRight ? { rightSidebarOpen: true } : { sidebarOpen: true })
      }
    } else {
      if (resizerEl) resizerEl.setAttribute('aria-valuenow', '0')
      if (drag.open) {
        drag.open = false
        setUi(isRight ? { rightSidebarOpen: false } : { sidebarOpen: false })
      }
    }
  }

  const finishResizerDrag = (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const drag = dragRef.current
    if (!drag || e.pointerId !== drag.pointerId) return
    dragRef.current = null
    const sidebarEl = sidebarRef.current
    sidebarEl?.classList.remove('resizing')
    resizerRef.current?.classList.remove('dragging')
    document.body.classList.remove('wb-resizing-col')
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    } catch {
      /* best effort */
    }
    if (!cancelled && drag.open && drag.latestWidth !== null) {
      setUi(isRight ? { rightSidebarWidth: drag.latestWidth } : { sidebarWidth: drag.latestWidth })
    } else if (sidebarEl) {
      const preserved = isRight ? getUi().rightSidebarWidth : getUi().sidebarWidth
      sidebarEl.style.setProperty('--sidebar-w', `${preserved}px`)
    }
  }

  const onResizerKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (railOrder.length === 0) return
    const cur = getUi()
    const curOpen = isRight ? cur.rightSidebarOpen : cur.sidebarOpen
    const curWidth = isRight ? cur.rightSidebarWidth : cur.sidebarWidth
    const otherOccupied = otherSideOccupiedWidth(side)
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      if (isRight) toggleRightSidebar()
      else setUi({ sidebarOpen: !curOpen })
      return
    }
    const growKey = isRight ? 'ArrowLeft' : 'ArrowRight'
    const shrinkKey = isRight ? 'ArrowRight' : 'ArrowLeft'
    if (e.key === growKey) {
      e.preventDefault()
      if (!curOpen) {
        setUi(isRight ? { rightSidebarOpen: true } : { sidebarOpen: true })
      } else {
        const nextW = clampSidebarWidth(
          curWidth + SIDEBAR_KEY_STEP,
          window.innerWidth,
          otherOccupied,
        )
        setUi(isRight ? { rightSidebarWidth: nextW } : { sidebarWidth: nextW })
      }
      return
    }
    if (e.key === shrinkKey) {
      e.preventDefault()
      if (!curOpen) return
      const next = curWidth - SIDEBAR_KEY_STEP
      if (next < SIDEBAR_MIN_WIDTH) {
        setUi(isRight ? { rightSidebarOpen: false } : { sidebarOpen: false })
      } else {
        const nextW = clampSidebarWidth(next, window.innerWidth, otherOccupied)
        setUi(isRight ? { rightSidebarWidth: nextW } : { sidebarWidth: nextW })
      }
    }
  }

  const [tasksCollapsed, setTasksCollapsed] = useState(false)
  const allWidgetsCollapsed = tasksCollapsed && ui.calendarWidgetCollapsed
  const widgetsDragRef = useRef<{
    pointerId: number
    startY: number
    startHeight: number
    sidebarHeight: number
    latestHeight: number
  } | null>(null)
  const widgetsContainerRef = useRef<HTMLDivElement>(null)
  const sidebarInnerRef = useRef<HTMLDivElement>(null)

  const resolvedWidgetsHeight =
    ui.sidebarWidgetsHeight ??
    defaultBottomWidgetsHeight(typeof window !== 'undefined' ? window.innerHeight : 760)

  const onWidgetsResizerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || allWidgetsCollapsed) return
    e.preventDefault()
    const sidebarH =
      sidebarInnerRef.current?.getBoundingClientRect().height ||
      sidebarRef.current?.getBoundingClientRect().height ||
      window.innerHeight ||
      760
    const currentH =
      widgetsContainerRef.current?.getBoundingClientRect().height || resolvedWidgetsHeight
    widgetsDragRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startHeight: currentH,
      sidebarHeight: sidebarH,
      latestHeight: currentH,
    }
    e.currentTarget.classList.add('dragging')
    document.body.classList.add('wb-resizing-row')
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* synthetic pointer in jsdom */
    }
  }

  const onWidgetsResizerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = widgetsDragRef.current
    if (!drag || e.pointerId !== drag.pointerId) return
    const delta = drag.startY - e.clientY
    const clamped = clampBottomWidgetsHeight(drag.startHeight + delta, drag.sidebarHeight)
    drag.latestHeight = clamped
    if (widgetsContainerRef.current) {
      widgetsContainerRef.current.style.setProperty('--sidebar-widgets-h', `${clamped}px`)
    }
    e.currentTarget.setAttribute('aria-valuenow', String(clamped))
  }

  const finishWidgetsResizerDrag = (e: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
    const drag = widgetsDragRef.current
    if (!drag || e.pointerId !== drag.pointerId) return
    widgetsDragRef.current = null
    e.currentTarget.classList.remove('dragging')
    document.body.classList.remove('wb-resizing-row')
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    } catch {
      /* best effort */
    }
    if (cancelled) {
      if (widgetsContainerRef.current) {
        widgetsContainerRef.current.style.setProperty(
          '--sidebar-widgets-h',
          `${drag.startHeight}px`,
        )
      }
      return
    }
    setUi({ sidebarWidgetsHeight: drag.latestHeight })
  }

  const onWidgetsResizerKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (allWidgetsCollapsed) return
    const sidebarH =
      sidebarInnerRef.current?.getBoundingClientRect().height ||
      sidebarRef.current?.getBoundingClientRect().height ||
      window.innerHeight ||
      760
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      const delta = e.key === 'ArrowUp' ? SIDEBAR_KEY_STEP : -SIDEBAR_KEY_STEP
      const next = clampBottomWidgetsHeight(resolvedWidgetsHeight + delta, sidebarH)
      setUi({ sidebarWidgetsHeight: next })
    }
  }

  const sidebarStyle = { '--sidebar-w': `${drawerWidth}px` } as CSSProperties
  const widgetsStyle = (
    !allWidgetsCollapsed && ui.sidebarWidgetsHeight !== null
      ? { '--sidebar-widgets-h': `${ui.sidebarWidgetsHeight}px` }
      : {}
  ) as CSSProperties
  const maxWidth = maxSidebarWidth(
    typeof window !== 'undefined' ? window.innerWidth : undefined,
    otherSideOccupiedWidth(side),
  )

  const iconRailNode = (
    <div
      ref={iconRailRef}
      className={isRight ? 'wb-iconrail wb-iconrail-right' : 'wb-iconrail'}
      data-rail-side={side}
    >
      {railOrder.map((panelId) => {
        const isActive = drawerOpen && activePanel === panelId
        const label = panelLabel(panelId)
        return (
          <button
            key={panelId}
            type="button"
            className={isActive ? 'wb-railbtn active' : 'wb-railbtn'}
            data-rail-panel={panelId}
            title={label}
            aria-label={label}
            onPointerDown={(e) => onRailBtnPointerDown(e, panelId)}
            onClick={(e) => onRailBtnClick(e, panelId)}
            onContextMenu={(e) => onRailBtnContextMenu(e, panelId)}
          >
            {panelId === 'home' && <Icon icon={House} size={16} />}
            {panelId === 'search' && <Icon icon={Search} size={16} />}
            {panelId === 'sessions' && (
              <>
                <Icon icon={Terminal} size={16} />
                {runningTerminals > 0 && (
                  <span
                    className="wb-railbadge"
                    data-count={runningTerminals}
                    aria-label={t('sidebar.runningTerminals', { count: runningTerminals })}
                  />
                )}
              </>
            )}
            {panelId === 'git' && (
              <>
                <Icon icon={GitPullRequest} size={16} />
                {gitTotalChanges > 0 && (
                  <span
                    className="wb-railbadge-count"
                    data-testid="git-rail-badge"
                    data-count={gitTotalChanges}
                    aria-label={t('sidebar.gitChanges', { count: gitTotalChanges })}
                  >
                    {gitTotalChanges > 99 ? '99+' : gitTotalChanges}
                  </span>
                )}
              </>
            )}
            {panelId === 'agent' && (
              <>
                <Icon icon={Sparkles} size={16} />
                {agentPendingCount > 0 && (
                  <span
                    className="wb-railbadge-count wb-railbadge-amber"
                    data-testid="agent-rail-badge"
                    data-count={agentPendingCount}
                    aria-label={t('sidebar.agentPending', {
                      count: agentPendingCount,
                    })}
                  >
                    {agentPendingCount > 99 ? '99+' : agentPendingCount}
                  </span>
                )}
              </>
            )}
          </button>
        )
      })}
      {!isRight && (
        <div className="wb-iconrail-bottom">
          {showUpdateBtn && (
            <button
              type="button"
              className={`wb-railbtn wb-update-btn wb-update-${updater.status}`}
              title={updateTip}
              aria-label={updateTip}
              disabled={updateBusy}
              onClick={() => props.onUpdateAction?.()}
            >
              <Icon
                icon={updater.status === 'error' ? RotateCw : Download}
                size={16}
                className="wb-update-icon"
              />
              {(updater.status === 'available' || updater.status === 'ready') && (
                <span className="wb-update-badge" aria-hidden="true" />
              )}
              {updater.status === 'downloading' && updater.percent !== null && (
                <span className="wb-update-pct">{updater.percent}%</span>
              )}
            </button>
          )}
          <button
            type="button"
            className="wb-railbtn wb-rail-prefs-btn"
            data-rail-action="preferences"
            title={t('sidebar.preferences')}
            aria-label={t('sidebar.preferences')}
            onClick={() =>
              void runCommand('app.preferences', { editor: null, card: null }, activeScopes())
            }
          >
            <Icon icon={Settings} size={16} />
          </button>
        </div>
      )}
    </div>
  )

  const drawerNode = (
    <div
      ref={sidebarRef}
      className={['wb-sidebar', isRight ? 'wb-sidebar-right' : '', drawerOpen ? '' : 'collapsed']
        .filter(Boolean)
        .join(' ')}
      data-sidebar-side={side}
      style={sidebarStyle}
    >
      <div ref={sidebarInnerRef} className="wb-sidebar-inner">
        {railOrder.length === 0 ? null : activePanel === 'search' ? (
          <div className="wb-panelbody">
            <SearchPanel manager={props.manager} />
          </div>
        ) : activePanel === 'sessions' ? (
          <div className="wb-panelbody">
            <SessionsPanel
              manager={props.manager}
              onNewTerminal={openNewTerminal}
              onConnectSsh={props.onConnectSsh}
              onNewSsh={props.onNewSsh}
            />
          </div>
        ) : activePanel === 'git' ? (
          <div className="wb-panelbody">
            {drawerOpen ? (
              <Suspense
                fallback={
                  <div
                    className="wb-sidebar-lazy-fallback"
                    data-testid="sidebar-lazy-fallback"
                    aria-busy="true"
                  />
                }
              >
                <LazyGitPanel controller={props.controller} manager={props.manager} />
              </Suspense>
            ) : null}
          </div>
        ) : activePanel === 'agent' ? (
          <div className="wb-panelbody">
            {drawerOpen ? (
              <Suspense
                fallback={
                  <div
                    className="wb-sidebar-lazy-fallback"
                    data-testid="sidebar-lazy-fallback"
                    aria-busy="true"
                  />
                }
              >
                <LazyAgentPanel
                  controller={props.controller}
                  manager={props.manager}
                  onNewTerminal={openNewTerminal}
                  onOpenTerminalInDir={props.onOpenTerminalInDir}
                />
              </Suspense>
            ) : null}
          </div>
        ) : (
          <>
            <div className="wb-hometabs">
              <div className="wb-hometabs-track">
                <button
                  type="button"
                  className={activeHomeTab === 'files' ? 'active' : ''}
                  onClick={() => setUi({ homeTab: 'files' })}
                >
                  {t('sidebar.files')}
                </button>
                <button
                  type="button"
                  className={activeHomeTab === 'outline' ? 'active' : ''}
                  onClick={() => setUi({ homeTab: 'outline' })}
                >
                  {t('sidebar.outline')}
                </button>
                {contextualTab === 'backlinks' && (
                  <button
                    type="button"
                    className={activeHomeTab === 'backlinks' ? 'active' : ''}
                    onClick={() => setUi({ homeTab: 'backlinks' })}
                  >
                    {t('sidebar.backlinks')}
                  </button>
                )}
                {contextualTab === 'annotations' && (
                  <button
                    type="button"
                    className={activeHomeTab === 'annotations' ? 'active' : ''}
                    onClick={() => setUi({ homeTab: 'annotations' })}
                  >
                    {t('sidebar.annotations')}
                  </button>
                )}
              </div>
            </div>
            <div className="wb-panelbody">
              {activeHomeTab === 'files' ? (
                <FileTreePanel
                  controller={props.controller}
                  manager={props.manager}
                  onOpenTerminalInDir={props.onOpenTerminalInDir}
                />
              ) : activeHomeTab === 'outline' ? (
                <OutlinePanel manager={props.manager} />
              ) : activeHomeTab === 'backlinks' ? (
                <BacklinksPanel manager={props.manager} />
              ) : (
                <AnnotationsPanel manager={props.manager} />
              )}
            </div>
            <div
              className={`wb-homewidgets-resizer ${allWidgetsCollapsed ? 'disabled' : ''}`}
              role="separator"
              aria-orientation="horizontal"
              aria-label={t('sidebar.widgetsResizeHandle')}
              aria-valuemin={BOTTOM_WIDGETS_MIN_HEIGHT}
              aria-valuenow={resolvedWidgetsHeight}
              tabIndex={0}
              onPointerDown={onWidgetsResizerDown}
              onPointerMove={onWidgetsResizerMove}
              onPointerUp={(e) => finishWidgetsResizerDrag(e, false)}
              onPointerCancel={(e) => finishWidgetsResizerDrag(e, true)}
              onKeyDown={onWidgetsResizerKeyDown}
            />
            <div
              ref={widgetsContainerRef}
              className={[
                'wb-homewidgets',
                allWidgetsCollapsed ? 'all-collapsed' : '',
                ui.sidebarWidgetsHeight !== null ? 'custom-height' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              style={widgetsStyle}
            >
              <div className="wb-homewidgets-slot" data-slot="sidebar-calendar-widget">
                <CalendarWidget manager={props.manager} />
              </div>
              <TasksWidget
                manager={props.manager}
                collapsed={tasksCollapsed}
                onCollapsedChange={setTasksCollapsed}
              />
            </div>
            <div className="wb-panelbottom">
              <span className="wb-wsinfo" title={ui.workspaceRoot ?? undefined}>
                <Icon icon={Folder} size={14} className="wb-wsicon" />
                <span className="wb-wsname">{rootName ?? t('sidebar.noFolder')}</span>
                {ui.workspaceRoot && (
                  <button
                    type="button"
                    className={`wb-wscopy${wsCopied ? ' is-copied' : ''}`}
                    data-workspace-action="copy-path"
                    title={t('fileTree.copyPath')}
                    aria-label={t('fileTree.copyPath')}
                    onClick={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      if (ui.workspaceRoot) {
                        void triggerWorkspaceCopy(ui.workspaceRoot)
                      }
                    }}
                  >
                    <Icon icon={wsCopied ? Check : Copy} size={13} />
                  </button>
                )}
              </span>
              <button
                type="button"
                className="wb-newdoc"
                title={t('sidebar.newDocument')}
                aria-label={t('sidebar.newDocument')}
                onClick={() =>
                  void runCommand('file.new', { editor: null, card: null }, activeScopes())
                }
              >
                <Icon icon={Plus} size={14} />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )

  const resizerNode = (
    <div
      ref={resizerRef}
      className={isRight ? 'wb-sidebar-resizer wb-sidebar-resizer-right' : 'wb-sidebar-resizer'}
      data-sidebar-resizer={side}
      role="separator"
      aria-orientation="vertical"
      aria-label={isRight ? t('sidebar.rightResizerLabel') : t('sidebar.resizeHandle')}
      aria-valuemin={SIDEBAR_MIN_WIDTH}
      aria-valuemax={maxWidth}
      aria-valuenow={drawerOpen ? drawerWidth : 0}
      tabIndex={0}
      onPointerDown={onResizerPointerDown}
      onPointerMove={onResizerPointerMove}
      onPointerUp={(e) => finishResizerDrag(e, false)}
      onPointerCancel={(e) => finishResizerDrag(e, true)}
      onKeyDown={onResizerKeyDown}
    />
  )

  const targetSideForMenu: SidebarSide = isRight ? 'left' : 'right'
  const contextMenuNode = railContextMenu ? (
    <div
      ref={railMenuRef}
      className="wb-rail-context-menu"
      role="menu"
      aria-label={panelLabel(railContextMenu.panelId)}
      style={{ left: `${railContextMenu.x}px`, top: `${railContextMenu.y}px` }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          setRailContextMenu(null)
        }
      }}
    >
      <button
        type="button"
        role="menuitem"
        className="wb-rail-context-item"
        data-rail-menu-action={isRight ? 'move-to-left' : 'move-to-right'}
        onClick={() => {
          const panel = railContextMenu.panelId
          setRailContextMenu(null)
          dockRailPanel(panel, targetSideForMenu)
        }}
      >
        <Icon icon={isRight ? PanelLeft : PanelRight} size={14} />
        <span>{isRight ? t('sidebar.moveToLeft') : t('sidebar.moveToRight')}</span>
      </button>
    </div>
  ) : null

  return isRight ? (
    <>
      {resizerNode}
      {drawerNode}
      {iconRailNode}
      {contextMenuNode}
    </>
  ) : (
    <>
      {iconRailNode}
      {drawerNode}
      {resizerNode}
      {contextMenuNode}
    </>
  )
}

/** Right sidebar host: renders 0 DOM nodes (0px width) when no panels are docked on the right. */
export function RightSidebar(props: Omit<SidebarProps, 'side'>) {
  const ui = useSyncExternalStore(subscribeUi, getUi)
  if (ui.rightRailOrder.length === 0) return null
  return <Sidebar {...props} side="right" />
}
