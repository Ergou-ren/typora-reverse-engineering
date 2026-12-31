// Shell UI state (sidebar, workspace, notices, notifications, in-app dialog)
// — external store so React re-renders only on meaningful changes.
import { clampDualSidebarWidths, SIDEBAR_DEFAULT_WIDTH } from './sidebarResize'
import {
  dualRailOrdersEqual,
  isAgentEngineId,
  moveRailPanel,
  normalizeDualRailOrder,
  readStoredAgentEngine,
  readStoredDualRailOrder,
  resolvePanelSide,
  writeStoredAgentEngine,
  writeStoredDualRailOrder,
  type AgentEngineId,
  type RailPanelId,
  type SidebarSide,
} from './iconRailOrder'
import {
  normalizeShelfDockState,
  readStoredShelfDockState,
  shelfDockStatesEqual,
  writeStoredShelfDockState,
  type ShelfDockState,
} from './shelf/shelfModel'
import type { SshSavedHost } from '../platform/types'

export type NoticeKind = 'changed' | 'deleted'

/** Semantic notification severity (Issue #70):
 * - `info` / `success` / `warning` auto-dismiss with `role="status"`
 * - `error` persists until explicitly dismissed by the user with `role="alert"` */
export type NotifyLevel = 'info' | 'success' | 'warning' | 'error'

export type NotifyFn = (level: NotifyLevel, message: string, ms?: number) => void

export interface NotificationItem {
  id: number
  level: NotifyLevel
  message: string
}

export interface ConfirmDialogOptions {
  title: string
  message: string
  /** Optional prominent warning callout rendered above `message` (e.g. remote SSH target). */
  warningBanner?: string
  /** Optional monospace code preview rendered below `message` (e.g. multi-line terminal paste). */
  codePreview?: string
  confirmLabel?: string
  cancelLabel?: string
  tone?: 'default' | 'danger'
}

export interface ConfirmDialogState {
  id: number
  title: string
  message: string
  warningBanner?: string
  codePreview?: string
  confirmLabel?: string
  cancelLabel?: string
  tone: 'default' | 'danger'
}

export interface SshDialogState {
  id: number
  mode: 'connect' | 'edit'
  bookmark?: SshSavedHost
}

export interface UiState {
  sidebarOpen: boolean
  /** Expanded sidebar width in px (Issue #138); preserved across collapses. */
  sidebarWidth: number
  /** Resizable sidebar bottom-widgets container height in px (ADR 0017 §2.4, Issue #180). */
  sidebarWidgetsHeight: number | null
  /** Whether the sidebar mini-calendar widget is collapsed. */
  calendarWidgetCollapsed: boolean
  homeTab: 'files' | 'outline' | 'annotations' | 'backlinks'
  sidebarPanel: RailPanelId
  /** User-ordered left icon rail panels (Issues #322 & #325). */
  sidebarRailOrder: RailPanelId[]
  /** User-ordered right icon rail panels (Issue #325); empty array hides right sidebar completely. */
  rightRailOrder: RailPanelId[]
  /** Right sidebar drawer open state (Issue #325); always false when rightRailOrder is empty. */
  rightSidebarOpen: boolean
  /** Active panel inside the right sidebar drawer, or null when rightRailOrder is empty. */
  rightSidebarPanel: RailPanelId | null
  /** Expanded right sidebar width in px (Issue #325); preserved across collapses. */
  rightSidebarWidth: number
  /** Active Agent engine inside the unified `'agent'` sidebar panel (Issue #352). */
  activeAgentEngine: AgentEngineId
  /** Shelf docking position & floating coordinates (Issue #326); persisted via session.json + localStorage. */
  shelfDock: ShelfDockState
  /** Bumped to focus the search input (search.focus). */
  searchFocusVersion: number
  workspaceRoot: string | null
  /** Bumped on every tree mutation so the panel re-renders. */
  treeVersion: number
  workspaceFilesVersion: number
  /** External-change notice mirror for legacy callers/tests; per-card source of
   * truth lives in `cardNotices`. */
  notice: { kind: NoticeKind; cardId: string | null } | null
  /** Per-card external-change notices (Issue #222) so resolving one card never
   * clears another card's active conflict banner. */
  cardNotices: Record<string, NoticeKind>
  /** Active notification stack (Issue #70). */
  notifications: NotificationItem[]
  /** Mirror of the newest active notification message (for legacy callers/tests). */
  toast: string | null
  /** Active in-app confirmation dialog, or null (Issue #70). */
  confirmDialog: ConfirmDialogState | null
  /** Active in-app SSH connection / bookmark dialog, or null (ADR 0018, Issue #195). */
  sshDialog: SshDialogState | null
  /** Transient focus mode (workbench-ui-design §8): never persisted to session.json. */
  focusMode: boolean
  /** One-shot request to reveal & highlight a file in FileTreePanel (Issue #330). */
  revealTreeRequest: { path: string; seq: number } | null
}

const MAX_NOTIFICATIONS = 4
const DEFAULT_DURATIONS: Record<Exclude<NotifyLevel, 'error'>, number> = {
  info: 3500,
  success: 3500,
  warning: 5000,
}

const initialDualRailOrder = readStoredDualRailOrder()

let state: UiState = {
  sidebarOpen: true,
  sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
  sidebarWidgetsHeight: null,
  calendarWidgetCollapsed: false,
  homeTab: 'files',
  sidebarPanel: initialDualRailOrder.left[0] ?? 'home',
  sidebarRailOrder: initialDualRailOrder.left,
  rightRailOrder: initialDualRailOrder.right,
  rightSidebarOpen: false,
  rightSidebarPanel: initialDualRailOrder.right[0] ?? null,
  rightSidebarWidth: SIDEBAR_DEFAULT_WIDTH,
  activeAgentEngine: readStoredAgentEngine(),
  shelfDock: readStoredShelfDockState(),
  searchFocusVersion: 0,
  workspaceRoot: null,
  treeVersion: 0,
  workspaceFilesVersion: 0,
  notice: null,
  cardNotices: {},
  notifications: [],
  toast: null,
  confirmDialog: null,
  sshDialog: null,
  focusMode: false,
  revealTreeRequest: null,
}

let nextRevealTreeSeq = 1

let nextNotificationId = 1
const notificationTimers = new Map<number, ReturnType<typeof setTimeout>>()

let nextDialogId = 1
let pendingDialogResolve: ((confirmed: boolean) => void) | null = null

const listeners = new Set<() => void>()

function emit(): void {
  for (const l of listeners) l()
}

function clearTimer(id: number): void {
  const timer = notificationTimers.get(id)
  if (timer !== undefined) {
    clearTimeout(timer)
    notificationTimers.delete(id)
  }
}

/** Pushes a semantic notification onto the stack (Issue #70).
 * Errors persist until the user dismisses them; all other levels auto-dismiss. */
export function notify(level: NotifyLevel, message: string, ms?: number): number {
  const id = nextNotificationId++
  const item: NotificationItem = { id, level, message }
  let next = [...state.notifications, item]

  while (next.length > MAX_NOTIFICATIONS) {
    // Prefer evicting the oldest non-error notification before dropping an error.
    const evictIdx = next.findIndex((n) => n.level !== 'error')
    const idx = evictIdx >= 0 ? evictIdx : 0
    const [removed] = next.splice(idx, 1)
    if (removed) clearTimer(removed.id)
  }

  state = {
    ...state,
    notifications: next,
    toast: message,
  }
  emit()

  if (level !== 'error') {
    const duration = ms ?? DEFAULT_DURATIONS[level]
    if (duration > 0) {
      notificationTimers.set(
        id,
        setTimeout(() => {
          notificationTimers.delete(id)
          dismissNotification(id)
        }, duration),
      )
    }
  }
  return id
}

export function notifyInfo(message: string, ms?: number): number {
  return notify('info', message, ms)
}

export function notifySuccess(message: string, ms?: number): number {
  return notify('success', message, ms)
}

export function notifyWarning(message: string, ms?: number): number {
  return notify('warning', message, ms)
}

export function notifyError(message: string): number {
  return notify('error', message)
}

export function dismissNotification(id: number): void {
  clearTimer(id)
  const next = state.notifications.filter((n) => n.id !== id)
  if (next.length === state.notifications.length) return
  state = {
    ...state,
    notifications: next,
    toast: next.length > 0 ? next[next.length - 1].message : null,
  }
  emit()
}

export function clearNotifications(): void {
  for (const timer of notificationTimers.values()) clearTimeout(timer)
  notificationTimers.clear()
  if (state.notifications.length === 0 && state.toast === null) return
  state = { ...state, notifications: [], toast: null }
  emit()
}

/** Opens the unified in-app confirmation dialog (macOS order: Cancel left,
 * Confirm right). Resolves to `true` when confirmed, `false` when cancelled. */
export function openConfirmDialog(opts: ConfirmDialogOptions): Promise<boolean> {
  if (pendingDialogResolve) {
    const prev = pendingDialogResolve
    pendingDialogResolve = null
    prev(false)
  }
  const id = nextDialogId++
  state = {
    ...state,
    confirmDialog: {
      id,
      title: opts.title,
      message: opts.message,
      warningBanner: opts.warningBanner,
      codePreview: opts.codePreview,
      confirmLabel: opts.confirmLabel,
      cancelLabel: opts.cancelLabel,
      tone: opts.tone ?? 'default',
    },
  }
  emit()
  return new Promise<boolean>((resolve) => {
    pendingDialogResolve = resolve
  })
}

export function resolveConfirmDialog(confirmed: boolean): void {
  const resolve = pendingDialogResolve
  pendingDialogResolve = null
  if (state.confirmDialog !== null) {
    state = { ...state, confirmDialog: null }
    emit()
  }
  resolve?.(confirmed)
}

/** Opens the in-app "New SSH Connection…" or "Edit SSH Bookmark" modal (ADR 0018). */
export function openSshDialog(
  opts: { mode?: 'connect' | 'edit'; bookmark?: SshSavedHost } = {},
): void {
  const id = nextDialogId++
  state = {
    ...state,
    sshDialog: {
      id,
      mode: opts.mode ?? (opts.bookmark ? 'edit' : 'connect'),
      bookmark: opts.bookmark,
    },
  }
  emit()
}

export function closeSshDialog(): void {
  if (state.sshDialog === null) return
  state = { ...state, sshDialog: null }
  emit()
}

/** Switches to the Files tab on whichever sidebar hosts `home` (single or dual sidebar) and requests FileTreePanel to reveal & highlight `path` (Issue #330). */
export function requestRevealInFileTree(path: string): void {
  activateSidebarPanel('home')
  setUi({
    homeTab: 'files',
    revealTreeRequest: { path, seq: nextRevealTreeSeq++ },
  })
}

export function getUi(): UiState {
  return state
}

export function setCardNotice(cardId: string, kind: NoticeKind): void {
  if (
    state.cardNotices[cardId] === kind &&
    state.notice?.cardId === cardId &&
    state.notice.kind === kind
  ) {
    return
  }
  state = {
    ...state,
    cardNotices: { ...state.cardNotices, [cardId]: kind },
    notice: { kind, cardId },
  }
  emit()
}

export function clearCardNotice(cardId: string): void {
  const hasEntry = Object.prototype.hasOwnProperty.call(state.cardNotices, cardId)
  const matchesMirror = state.notice?.cardId === cardId
  if (!hasEntry && !matchesMirror) return
  const nextNotices = { ...state.cardNotices }
  delete nextNotices[cardId]
  const remaining = Object.entries(nextNotices)
  const nextMirror =
    remaining.length > 0
      ? { cardId: remaining[remaining.length - 1][0], kind: remaining[remaining.length - 1][1] }
      : null
  state = {
    ...state,
    cardNotices: nextNotices,
    notice: nextMirror,
  }
  emit()
}

export function getCardNotice(cardId: string, ui: UiState = state): NoticeKind | null {
  if (Object.prototype.hasOwnProperty.call(ui.cardNotices, cardId)) {
    return ui.cardNotices[cardId]
  }
  return ui.notice && ui.notice.cardId === cardId ? ui.notice.kind : null
}

export function setUi(patch: Partial<UiState>): void {
  // Keep legacy `setUi({ toast: null })` callers/tests clearing the stack cleanly.
  if (patch.toast === null && patch.notifications === undefined && state.notifications.length > 0) {
    for (const timer of notificationTimers.values()) clearTimeout(timer)
    notificationTimers.clear()
    patch = { ...patch, notifications: [] }
  }
  // Keep legacy `setUi({ notice: ... })` callers/tests in sync with `cardNotices`.
  if (patch.notice !== undefined && patch.cardNotices === undefined) {
    if (patch.notice === null) {
      patch = { ...patch, cardNotices: {} }
    } else if (patch.notice.cardId) {
      patch = {
        ...patch,
        cardNotices: { ...state.cardNotices, [patch.notice.cardId]: patch.notice.kind },
      }
    }
  }
  if (patch.sidebarRailOrder !== undefined || patch.rightRailOrder !== undefined) {
    const rawLeft =
      patch.sidebarRailOrder !== undefined
        ? patch.sidebarRailOrder
        : state.sidebarRailOrder.filter((id) => !(patch.rightRailOrder ?? []).includes(id))
    const rawRight =
      patch.rightRailOrder !== undefined
        ? patch.rightRailOrder
        : state.rightRailOrder.filter((id) => !(patch.sidebarRailOrder ?? []).includes(id))
    const normalized = normalizeDualRailOrder(rawLeft, rawRight)
    const curDual = { left: state.sidebarRailOrder, right: state.rightRailOrder }
    if (dualRailOrdersEqual(curDual, normalized)) {
      const rest = { ...patch }
      delete rest.sidebarRailOrder
      delete rest.rightRailOrder
      patch = rest
    } else {
      const nextRightPanel =
        normalized.right.length === 0
          ? null
          : patch.rightSidebarPanel && normalized.right.includes(patch.rightSidebarPanel)
            ? patch.rightSidebarPanel
            : state.rightSidebarPanel && normalized.right.includes(state.rightSidebarPanel)
              ? state.rightSidebarPanel
              : normalized.right[0]
      const nextLeftPanel =
        normalized.left.length === 0
          ? state.sidebarPanel
          : patch.sidebarPanel && normalized.left.includes(patch.sidebarPanel)
            ? patch.sidebarPanel
            : normalized.left.includes(state.sidebarPanel)
              ? state.sidebarPanel
              : normalized.left[0]
      patch = {
        ...patch,
        sidebarRailOrder: normalized.left,
        rightRailOrder: normalized.right,
        sidebarPanel: nextLeftPanel,
        rightSidebarPanel: nextRightPanel,
        ...(normalized.right.length === 0 ? { rightSidebarOpen: false } : {}),
        ...(normalized.left.length === 0 ? { sidebarOpen: false } : {}),
      }
      writeStoredDualRailOrder(normalized)
    }
  }
  // When both left and right drawers are expanded simultaneously, immediately
  // clamp both widths jointly so the main stage always retains >= STAGE_MIN_WIDTH.
  const viewportWidth =
    typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0
      ? window.innerWidth
      : undefined
  if (
    viewportWidth !== undefined &&
    (patch.sidebarOpen !== undefined ||
      patch.rightSidebarOpen !== undefined ||
      patch.sidebarRailOrder !== undefined ||
      patch.rightRailOrder !== undefined ||
      patch.sidebarWidth !== undefined ||
      patch.rightSidebarWidth !== undefined)
  ) {
    const nextLeftOrder = patch.sidebarRailOrder ?? state.sidebarRailOrder
    const nextRightOrder = patch.rightRailOrder ?? state.rightRailOrder
    const nextLeftOpen = (patch.sidebarOpen ?? state.sidebarOpen) && nextLeftOrder.length > 0
    const nextRightOpen =
      (patch.rightSidebarOpen ?? state.rightSidebarOpen) && nextRightOrder.length > 0
    if (nextLeftOpen && nextRightOpen) {
      const curLeftW = patch.sidebarWidth ?? state.sidebarWidth
      const curRightW = patch.rightSidebarWidth ?? state.rightSidebarWidth
      const clamped = clampDualSidebarWidths(curLeftW, curRightW, {
        viewportWidth,
        leftOpen: true,
        rightOpen: true,
        rightRailVisible: true,
      })
      if (clamped.leftWidth !== curLeftW || clamped.rightWidth !== curRightW) {
        patch = {
          ...patch,
          sidebarWidth: clamped.leftWidth,
          rightSidebarWidth: clamped.rightWidth,
        }
      }
    }
  }
  if (patch.activeAgentEngine !== undefined) {
    if (!isAgentEngineId(patch.activeAgentEngine)) {
      const rest = { ...patch }
      delete rest.activeAgentEngine
      patch = rest
    } else if (patch.activeAgentEngine !== state.activeAgentEngine) {
      writeStoredAgentEngine(patch.activeAgentEngine)
    }
  }
  if (patch.shelfDock !== undefined) {
    const normalized = normalizeShelfDockState(patch.shelfDock)
    if (shelfDockStatesEqual(state.shelfDock, normalized)) {
      const rest = { ...patch }
      delete rest.shelfDock
      patch = rest
    } else {
      patch = { ...patch, shelfDock: normalized }
      writeStoredShelfDockState(normalized)
    }
  }
  let changed = false
  for (const key of Object.keys(patch) as (keyof UiState)[]) {
    if (state[key] !== patch[key]) {
      changed = true
      break
    }
  }
  if (!changed) return
  state = { ...state, ...patch }
  emit()
}

/** Moves a rail panel within its current side or across left/right sides (Issue #325). */
export function dockRailPanel(
  panelId: RailPanelId,
  targetSide: SidebarSide,
  targetIndex?: number,
): void {
  const curDual = { left: state.sidebarRailOrder, right: state.rightRailOrder }
  const sourceSide = resolvePanelSide(curDual, panelId)
  const nextDual = moveRailPanel(curDual, panelId, targetSide, targetIndex)
  if (dualRailOrdersEqual(curDual, nextDual)) return

  if (sourceSide === targetSide) {
    setUi({ sidebarRailOrder: nextDual.left, rightRailOrder: nextDual.right })
    return
  }

  if (targetSide === 'right') {
    const nextLeftPanel =
      nextDual.left.length === 0
        ? state.sidebarPanel
        : state.sidebarPanel === panelId
          ? nextDual.left[0]
          : state.sidebarPanel
    setUi({
      sidebarRailOrder: nextDual.left,
      rightRailOrder: nextDual.right,
      sidebarPanel: nextLeftPanel,
      sidebarOpen: nextDual.left.length === 0 ? false : state.sidebarOpen,
      rightSidebarPanel: panelId,
      rightSidebarOpen: true,
    })
    return
  }

  // targetSide === 'left'
  const nextRightPanel =
    nextDual.right.length === 0
      ? null
      : state.rightSidebarPanel === panelId
        ? nextDual.right[0]
        : state.rightSidebarPanel
  setUi({
    sidebarRailOrder: nextDual.left,
    rightRailOrder: nextDual.right,
    sidebarPanel: panelId,
    sidebarOpen: true,
    rightSidebarPanel: nextRightPanel,
    rightSidebarOpen: nextDual.right.length === 0 ? false : state.rightSidebarOpen,
  })
}

/** Switches the active engine inside the unified Agent panel (Issue #352). */
export function setActiveAgentEngine(engine: AgentEngineId): void {
  if (!isAgentEngineId(engine)) return
  setUi({ activeAgentEngine: engine })
}

/** Activates the unified `'agent'` sidebar panel and optionally selects an engine (Issue #352). */
export function activateAgentPanel(engine?: AgentEngineId): void {
  if (engine && isAgentEngineId(engine)) {
    setUi({ activeAgentEngine: engine })
  }
  activateSidebarPanel('agent')
}

/** Activates and reveals a panel on whichever sidebar (left or right) currently hosts it.
 * Legacy `'antigravity'` / `'codex'` panel IDs are seamlessly routed to the unified `'agent'` panel. */
export function activateSidebarPanel(
  panelId: RailPanelId | AgentEngineId,
  opts?: { focusSearch?: boolean },
): void {
  if (isAgentEngineId(panelId)) {
    activateAgentPanel(panelId)
    return
  }
  const side = resolvePanelSide(
    { left: state.sidebarRailOrder, right: state.rightRailOrder },
    panelId,
  )
  const searchPatch = opts?.focusSearch ? { searchFocusVersion: state.searchFocusVersion + 1 } : {}
  if (side === 'right') {
    setUi({
      focusMode: false,
      rightSidebarOpen: true,
      rightSidebarPanel: panelId,
      ...searchPatch,
    })
    return
  }
  setUi({
    focusMode: false,
    sidebarOpen: true,
    sidebarPanel: panelId,
    ...searchPatch,
  })
}

/** Toggles right sidebar open/collapsed state when at least one panel is docked on the right. */
export function toggleRightSidebar(): void {
  if (state.rightRailOrder.length === 0) return
  const activePanel =
    state.rightSidebarPanel && state.rightRailOrder.includes(state.rightSidebarPanel)
      ? state.rightSidebarPanel
      : state.rightRailOrder[0]
  if (state.focusMode) {
    setUi({ focusMode: false, rightSidebarOpen: true, rightSidebarPanel: activePanel })
    return
  }
  setUi({
    rightSidebarOpen: !state.rightSidebarOpen,
    rightSidebarPanel: activePanel,
  })
}

export function subscribeUi(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}
