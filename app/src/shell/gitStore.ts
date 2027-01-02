// External reactive Git store for sidebar panel, icon-rail badge, file-tree
// status badges, and open git-diff cards (ADR 0023, Issue #318).
// Event-driven & debounced — zero per-keystroke work.

import { t } from '../i18n'
import { platform } from '../platform'
import type { GitStatusCode, GitStatusResult, Platform } from '../platform/types'
import { buildGitBadgeMaps } from './gitTreeModel'
import { activateSidebarPanel, notifyInfo } from './uiStore'

export type GitViewMode = 'tree' | 'list'
export type GitPanelTab = 'changes' | 'history' | 'stashes'

export interface GitStoreState {
  workspaceRoot: string | null
  status: GitStatusResult | null
  loading: boolean
  busyAction: string | null
  error: string | null
  viewMode: GitViewMode
  activeTab: GitPanelTab
  fileBadges: Map<string, GitStatusCode>
  dirtyFolders: Set<string>
  totalChanges: number
  revision: number
  commitDraft: string
  commitFocusSeq: number
  commitDraftRequestActive: boolean
}

const VIEW_MODE_STORAGE_KEY = 'pica.git.viewMode'

function loadInitialViewMode(): GitViewMode {
  try {
    const raw =
      typeof localStorage !== 'undefined' ? localStorage.getItem(VIEW_MODE_STORAGE_KEY) : null
    if (raw === 'list' || raw === 'tree') return raw
  } catch {
    /* ignore storage errors in private/jsdom contexts */
  }
  return 'tree'
}

let state: GitStoreState = {
  workspaceRoot: null,
  status: null,
  loading: false,
  busyAction: null,
  error: null,
  viewMode: loadInitialViewMode(),
  activeTab: 'changes',
  fileBadges: new Map(),
  dirtyFolders: new Set(),
  totalChanges: 0,
  revision: 0,
  commitDraft: '',
  commitFocusSeq: 0,
  commitDraftRequestActive: false,
}

const listeners = new Set<() => void>()
let refreshTimer: ReturnType<typeof setTimeout> | null = null
let inFlightRefresh: Promise<GitStatusResult | null> | null = null
let pendingScheduledRefresh: { workspaceRoot: string | null; plat: Platform } | null = null

function takePendingScheduledRefresh(): { workspaceRoot: string | null; plat: Platform } | null {
  const next = pendingScheduledRefresh
  pendingScheduledRefresh = null
  return next
}
let requestSeq = 0

function emit(): void {
  for (const l of listeners) l()
}

export function getGitState(): GitStoreState {
  return state
}

export function subscribeGit(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setGitViewMode(mode: GitViewMode): void {
  if (state.viewMode === mode) return
  state = { ...state, viewMode: mode }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode)
    }
  } catch {
    /* ignore */
  }
  emit()
}

export function setGitPanelTab(tab: GitPanelTab): void {
  if (state.activeTab === tab) return
  state = { ...state, activeTab: tab }
  emit()
}

export function setGitBusyAction(action: string | null): void {
  if (state.busyAction === action) return
  state = { ...state, busyAction: action }
  emit()
}

export function setGitCommitDraft(draft: string): void {
  if (state.commitDraft === draft) return
  state = { ...state, commitDraft: draft }
  emit()
}

export function setGitCommitDraftRequestActive(active: boolean): void {
  if (state.commitDraftRequestActive === active) return
  state = { ...state, commitDraftRequestActive: active }
  emit()
}

/**
 * One-click fill-back bridge from Agent replies into the Git Commit input
 * (Issue #338). Updates the draft, wakes the Git sidebar, focuses the Commit
 * input, and NEVER executes `git commit` automatically.
 */
export function fillGitCommitMessage(message: string): void {
  const cleaned = message.replace(/\r?\n+/g, ' ').trim()
  if (!cleaned) return
  state = {
    ...state,
    activeTab: 'changes',
    commitDraft: cleaned,
    commitFocusSeq: state.commitFocusSeq + 1,
    commitDraftRequestActive: false,
  }
  emit()
  activateSidebarPanel('git')
  notifyInfo(t('git.agent.commitFilled'))
}

export async function refreshGitStatus(
  workspaceRoot: string | null,
  plat: Platform = platform,
): Promise<GitStatusResult | null> {
  if (refreshTimer !== null) {
    clearTimeout(refreshTimer)
    refreshTimer = null
  }
  pendingScheduledRefresh = null
  const seq = ++requestSeq

  if (!workspaceRoot) {
    inFlightRefresh = null
    state = {
      ...state,
      workspaceRoot: null,
      status: null,
      loading: false,
      error: null,
      fileBadges: new Map(),
      dirtyFolders: new Set(),
      totalChanges: 0,
      revision: state.revision + 1,
    }
    emit()
    return null
  }

  state = {
    ...state,
    workspaceRoot,
    loading: true,
    error: null,
  }
  emit()

  const runPromise = (async (): Promise<GitStatusResult | null> => {
    try {
      const res = await plat.gitStatus(workspaceRoot)
      if (seq !== requestSeq) return res
      const maps = buildGitBadgeMaps(workspaceRoot, res)
      state = {
        ...state,
        workspaceRoot,
        status: res,
        loading: false,
        error: null,
        fileBadges: maps.fileBadges,
        dirtyFolders: maps.dirtyFolders,
        totalChanges: maps.totalChanges,
        revision: state.revision + 1,
      }
      emit()
      return res
    } catch (err) {
      if (seq !== requestSeq) return null
      const message = err instanceof Error ? err.message : String(err)
      state = {
        ...state,
        workspaceRoot,
        loading: false,
        error: message,
        revision: state.revision + 1,
      }
      emit()
      return null
    }
  })()

  inFlightRefresh = runPromise
  try {
    return await runPromise
  } finally {
    if (inFlightRefresh === runPromise) {
      inFlightRefresh = null
      const trailing = takePendingScheduledRefresh()
      if (trailing) {
        void refreshGitStatus(trailing.workspaceRoot, trailing.plat)
      }
    }
  }
}

export function scheduleGitRefresh(
  workspaceRoot: string | null,
  delayMs = 260,
  plat: Platform = platform,
): void {
  if (refreshTimer !== null) clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => {
    refreshTimer = null
    if (inFlightRefresh !== null) {
      pendingScheduledRefresh = { workspaceRoot, plat }
      return
    }
    void refreshGitStatus(workspaceRoot, plat)
  }, delayMs)
}

export function resetGitStoreForTests(): void {
  if (refreshTimer !== null) {
    clearTimeout(refreshTimer)
    refreshTimer = null
  }
  inFlightRefresh = null
  pendingScheduledRefresh = null
  requestSeq += 1
  state = {
    workspaceRoot: null,
    status: null,
    loading: false,
    busyAction: null,
    error: null,
    viewMode: 'tree',
    activeTab: 'changes',
    fileBadges: new Map(),
    dirtyFolders: new Set(),
    totalChanges: 0,
    revision: 0,
    commitDraft: '',
    commitFocusSeq: 0,
    commitDraftRequestActive: false,
  }
  emit()
}
