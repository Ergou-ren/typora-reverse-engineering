// Shell UI state (sidebar, workspace, notices, notifications, in-app dialog)
// — external store so React re-renders only on meaningful changes.
import { SIDEBAR_DEFAULT_WIDTH } from './sidebarResize'
import {
  normalizeRailOrder,
  railOrdersEqual,
  readStoredRailOrder,
  writeStoredRailOrder,
  type RailPanelId,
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
  /** User-ordered left icon rail panels (Issue #322); persisted via session.json + localStorage. */
  sidebarRailOrder: RailPanelId[]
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
}

const MAX_NOTIFICATIONS = 4
const DEFAULT_DURATIONS: Record<Exclude<NotifyLevel, 'error'>, number> = {
  info: 3500,
  success: 3500,
  warning: 5000,
}

let state: UiState = {
  sidebarOpen: true,
  sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
  sidebarWidgetsHeight: null,
  calendarWidgetCollapsed: false,
  homeTab: 'files',
  sidebarPanel: 'home',
  sidebarRailOrder: readStoredRailOrder(),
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
}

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
  if (patch.sidebarRailOrder !== undefined) {
    const normalized = normalizeRailOrder(patch.sidebarRailOrder)
    if (railOrdersEqual(state.sidebarRailOrder, normalized)) {
      const rest = { ...patch }
      delete rest.sidebarRailOrder
      patch = rest
    } else {
      patch = { ...patch, sidebarRailOrder: normalized }
      writeStoredRailOrder(normalized)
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

export function subscribeUi(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}
