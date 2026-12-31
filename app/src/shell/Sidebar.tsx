// Icon rail + side panel per workbench-ui-design §3/§6.1–6.2. Only the Home
// panel exists in v0.3 step 2 — search/sessions/bookmarks land later.
import { t } from '../i18n'
import { activeScopes, runCommand } from '../commands'
import { registerKeyInterceptor } from '../commands/dispatcher'
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { getUi, setUi, subscribeUi } from './uiStore'
import {
  computeRailDropSlot,
  RAIL_DRAG_THRESHOLD_PX,
  reorderRailItems,
  type RailDropSlot,
  type RailItemRect,
  type RailPanelId,
} from './iconRailOrder'
import {
  clampSidebarWidth,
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
import { GitPanel } from './GitPanel'
import { getGitState, subscribeGit } from './gitStore'
import { CodexPanel } from './CodexPanel'
import { getCodexState, subscribeCodex } from './codexStore'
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
  Plus,
  RotateCw,
  Search,
  Settings,
  Sparkles,
  Terminal,
} from '../ui/Icon'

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

export function Sidebar(props: {
  controller: WorkspaceController
  manager: CardManager
  onNewTerminal?: () => void
  onOpenTerminalInDir?: (dir: string) => void
  onConnectSsh?: (target: SshTargetInput) => void
  onNewSsh?: () => void
  onUpdateAction?: () => void
}) {
  const ui = useSyncExternalStore(subscribeUi, getUi)
  const git = useSyncExternalStore(subscribeGit, getGitState)
  const codex = useSyncExternalStore(subscribeCodex, getCodexState)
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
  const showUpdateBtn = updater.status !== 'idle' && updater.status !== 'checking'
  const updateBusy = updater.status === 'downloading' || updater.status === 'installing'
  const updateTip = showUpdateBtn ? updaterTooltip(updater) : ''

  const iconRailRef = useRef<HTMLDivElement>(null)
  const sidebarRef = useRef<HTMLDivElement>(null)
  const resizerRef = useRef<HTMLDivElement>(null)
  const [railDragVisual, setRailDragVisual] = useState<{
    draggedId: RailPanelId
    targetId: RailPanelId | null
    position: 'before' | 'after' | null
  } | null>(null)
  const railSuppressClickRef = useRef<RailPanelId | null>(null)
  const railSuppressTimerRef = useRef<number | null>(null)
  const railCancelDragRef = useRef<(() => void) | null>(null)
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
    }
  }, [])

  const onRailBtnPointerDown = (e: ReactPointerEvent<HTMLButtonElement>, panelId: RailPanelId) => {
    if (e.button !== 0) return
    railCancelDragRef.current?.()

    const sourceBtn = e.currentTarget
    const btnRect = sourceBtn.getBoundingClientRect()
    const pointerId = e.pointerId
    const startY = e.clientY
    const offsetX = e.clientX - btnRect.left
    const offsetY = e.clientY - btnRect.top
    const baseLeft = btnRect.left

    let active = false
    let disposed = false
    let ghostEl: HTMLDivElement | null = null
    let currentDrop: RailDropSlot | null = null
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

    const positionGhost = (clientX: number, clientY: number) => {
      if (!ghostEl) return
      const rawLeft = clientX - offsetX
      const x = Math.round(Math.max(baseLeft - 12, Math.min(baseLeft + 12, rawLeft)))
      const y = Math.round(clientY - offsetY)
      ghostEl.style.transform = `translate3d(${x}px, ${y}px, 0)`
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
      if (ghostEl) {
        ghostEl.remove()
        ghostEl = null
      }
      document.body.classList.remove('wb-rail-dragging')
      setRailDragVisual(null)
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
        if (Math.abs(ev.clientY - startY) < RAIL_DRAG_THRESHOLD_PX) return
        active = true
        document.body.classList.add('wb-rail-dragging')
        const ghost = document.createElement('div')
        ghost.className = 'wb-rail-drag-ghost'
        ghost.setAttribute('aria-hidden', 'true')
        ghost.dataset.dragPanel = panelId
        const clone = sourceBtn.cloneNode(true) as HTMLElement
        clone.removeAttribute('data-rail-panel')
        clone.removeAttribute('id')
        while (clone.firstChild) ghost.appendChild(clone.firstChild)
        document.body.appendChild(ghost)
        ghostEl = ghost
        positionGhost(ev.clientX, ev.clientY)
        unregisterKey = registerKeyInterceptor((keyEv) => {
          if (keyEv.key === 'Escape') {
            cancel()
            return true
          }
          return false
        })
        setRailDragVisual({ draggedId: panelId, targetId: null, position: null })
      }
      positionGhost(ev.clientX, ev.clientY)
      const railEl = iconRailRef.current
      if (!railEl) return
      const order = getUi().sidebarRailOrder
      const rects: RailItemRect[] = []
      for (const id of order) {
        const btn = railEl.querySelector<HTMLElement>(`[data-rail-panel="${id}"]`)
        if (!btn) continue
        const r = btn.getBoundingClientRect()
        rects.push({ id, top: r.top, height: r.height })
      }
      const nextDrop = computeRailDropSlot(rects, panelId, ev.clientY)
      if (
        nextDrop?.targetId !== currentDrop?.targetId ||
        nextDrop?.position !== currentDrop?.position ||
        nextDrop?.insertIndex !== currentDrop?.insertIndex
      ) {
        currentDrop = nextDrop
        setRailDragVisual({
          draggedId: panelId,
          targetId: nextDrop?.targetId ?? null,
          position: nextDrop?.position ?? null,
        })
      }
    }

    const onPointerUp = (ev: PointerEvent) => {
      if (disposed || ev.pointerId !== pointerId) return
      disposed = true
      const wasActive = active
      const drop = currentDrop
      cleanup()
      if (wasActive) {
        scheduleSuppressClick(panelId)
        if (drop) {
          const curOrder = getUi().sidebarRailOrder
          const nextOrder = reorderRailItems(curOrder, panelId, drop.insertIndex)
          if (nextOrder !== curOrder) {
            setUi({ sidebarRailOrder: nextOrder })
          }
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
    if (ui.sidebarPanel === panelId) {
      setUi({ sidebarOpen: !ui.sidebarOpen })
    } else {
      setUi({ sidebarPanel: panelId, sidebarOpen: true })
    }
  }

  // Clamp persisted/expanded sidebar width when the window narrows so the stage
  // always keeps at least STAGE_MIN_WIDTH.
  useEffect(() => {
    let rafId: number | null = null
    const onResize = () => {
      if (rafId !== null) return
      rafId = requestAnimationFrame(() => {
        rafId = null
        const cur = getUi().sidebarWidth
        const clamped = clampSidebarWidth(cur, window.innerWidth)
        if (clamped !== cur) setUi({ sidebarWidth: clamped })
      })
    }
    window.addEventListener('resize', onResize, { passive: true })
    return () => {
      window.removeEventListener('resize', onResize)
      if (rafId !== null) cancelAnimationFrame(rafId)
      document.body.classList.remove('wb-resizing-col')
    }
  }, [])

  const onResizerPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const railRect = iconRailRef.current?.getBoundingClientRect()
    const originX = railRect && railRect.width > 0 ? railRect.right : 44
    const cur = getUi()
    dragRef.current = {
      pointerId: e.pointerId,
      originX,
      open: cur.sidebarOpen,
      latestWidth: cur.sidebarOpen ? cur.sidebarWidth : null,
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
    const rawWidth = e.clientX - drag.originX
    const next = resolveSidebarDrag(rawWidth, window.innerWidth)
    const sidebarEl = sidebarRef.current
    const resizerEl = resizerRef.current
    if (next.open && next.width !== null) {
      drag.latestWidth = next.width
      if (sidebarEl) sidebarEl.style.setProperty('--sidebar-w', `${next.width}px`)
      if (resizerEl) resizerEl.setAttribute('aria-valuenow', String(next.width))
      if (!drag.open) {
        drag.open = true
        setUi({ sidebarOpen: true })
      }
    } else {
      if (resizerEl) resizerEl.setAttribute('aria-valuenow', '0')
      if (drag.open) {
        drag.open = false
        setUi({ sidebarOpen: false })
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
      setUi({ sidebarWidth: drag.latestWidth })
    } else if (sidebarEl) {
      // Collapsed or cancelled: restore CSS var to the preserved expanded width
      // so the next ⌘\ / icon-rail toggle expands cleanly to pre-collapse width.
      sidebarEl.style.setProperty('--sidebar-w', `${getUi().sidebarWidth}px`)
    }
  }

  const onResizerKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const cur = getUi()
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      setUi({ sidebarOpen: !cur.sidebarOpen })
      return
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      if (!cur.sidebarOpen) {
        setUi({ sidebarOpen: true })
      } else {
        setUi({
          sidebarWidth: clampSidebarWidth(cur.sidebarWidth + SIDEBAR_KEY_STEP, window.innerWidth),
        })
      }
      return
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      if (!cur.sidebarOpen) return
      const next = cur.sidebarWidth - SIDEBAR_KEY_STEP
      if (next < SIDEBAR_MIN_WIDTH) {
        setUi({ sidebarOpen: false })
      } else {
        setUi({ sidebarWidth: clampSidebarWidth(next, window.innerWidth) })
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

  const sidebarStyle = { '--sidebar-w': `${ui.sidebarWidth}px` } as CSSProperties
  const widgetsStyle = (
    !allWidgetsCollapsed && ui.sidebarWidgetsHeight !== null
      ? { '--sidebar-widgets-h': `${ui.sidebarWidgetsHeight}px` }
      : {}
  ) as CSSProperties
  const maxWidth = maxSidebarWidth(typeof window !== 'undefined' ? window.innerWidth : undefined)

  return (
    <>
      <div ref={iconRailRef} className="wb-iconrail">
        {ui.sidebarRailOrder.map((panelId) => {
          const isActive = ui.sidebarOpen && ui.sidebarPanel === panelId
          const isDragSource = railDragVisual?.draggedId === panelId
          const isDropBefore =
            railDragVisual?.targetId === panelId && railDragVisual.position === 'before'
          const isDropAfter =
            railDragVisual?.targetId === panelId && railDragVisual.position === 'after'
          const btnClass = [
            'wb-railbtn',
            isActive ? 'active' : '',
            isDragSource ? 'wb-rail-drag-source' : '',
            isDropBefore ? 'wb-rail-drop-before' : '',
            isDropAfter ? 'wb-rail-drop-after' : '',
          ]
            .filter(Boolean)
            .join(' ')

          const label =
            panelId === 'home'
              ? t('sidebar.home')
              : panelId === 'search'
                ? t('sidebar.search')
                : panelId === 'sessions'
                  ? t('sidebar.sessions')
                  : panelId === 'git'
                    ? t('sidebar.git')
                    : t('sidebar.codex')

          return (
            <button
              key={panelId}
              type="button"
              className={btnClass}
              data-rail-panel={panelId}
              title={label}
              aria-label={label}
              onPointerDown={(e) => onRailBtnPointerDown(e, panelId)}
              onClick={(e) => onRailBtnClick(e, panelId)}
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
                  {git.totalChanges > 0 && (
                    <span
                      className="wb-railbadge-count"
                      data-testid="git-rail-badge"
                      data-count={git.totalChanges}
                      aria-label={t('sidebar.gitChanges', { count: git.totalChanges })}
                    >
                      {git.totalChanges > 99 ? '99+' : git.totalChanges}
                    </span>
                  )}
                </>
              )}
              {panelId === 'codex' && (
                <>
                  <Icon icon={Sparkles} size={16} />
                  {codex.pendingApprovalCount > 0 && (
                    <span
                      className="wb-railbadge-count wb-railbadge-amber"
                      data-testid="codex-rail-badge"
                      data-count={codex.pendingApprovalCount}
                      aria-label={t('sidebar.codexApprovals', {
                        count: codex.pendingApprovalCount,
                      })}
                    >
                      {codex.pendingApprovalCount}
                    </span>
                  )}
                </>
              )}
            </button>
          )
        })}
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
      </div>
      <div
        ref={sidebarRef}
        className={`wb-sidebar ${ui.sidebarOpen ? '' : 'collapsed'}`}
        style={sidebarStyle}
      >
        <div ref={sidebarInnerRef} className="wb-sidebar-inner">
          {ui.sidebarPanel === 'search' ? (
            <div className="wb-panelbody">
              <SearchPanel manager={props.manager} />
            </div>
          ) : ui.sidebarPanel === 'sessions' ? (
            <div className="wb-panelbody">
              <SessionsPanel
                manager={props.manager}
                onNewTerminal={openNewTerminal}
                onConnectSsh={props.onConnectSsh}
                onNewSsh={props.onNewSsh}
              />
            </div>
          ) : ui.sidebarPanel === 'git' ? (
            <div className="wb-panelbody">
              <GitPanel controller={props.controller} manager={props.manager} />
            </div>
          ) : ui.sidebarPanel === 'codex' ? (
            <div className="wb-panelbody">
              <CodexPanel manager={props.manager} onNewTerminal={openNewTerminal} />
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
      <div
        ref={resizerRef}
        className="wb-sidebar-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label={t('sidebar.resizeHandle')}
        aria-valuemin={SIDEBAR_MIN_WIDTH}
        aria-valuemax={maxWidth}
        aria-valuenow={ui.sidebarOpen ? ui.sidebarWidth : 0}
        tabIndex={0}
        onPointerDown={onResizerPointerDown}
        onPointerMove={onResizerPointerMove}
        onPointerUp={(e) => finishResizerDrag(e, false)}
        onPointerCancel={(e) => finishResizerDrag(e, true)}
        onKeyDown={onResizerKeyDown}
      />
    </>
  )
}
