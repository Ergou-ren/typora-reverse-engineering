// External reactive Git store for sidebar panel, icon-rail badge, file-tree
// status badges, and open git-diff cards (ADR 0023, Issue #318).
// Event-driven & debounced — zero per-keystroke work.

import { platform } from '../platform'
import type { GitStatusCode, GitStatusResult, Platform } from '../platform/types'
import { buildGitBadgeMaps } from './gitTreeModel'

export type GitViewMode = 'tree' | 'list'

export interface GitStoreState {
  workspaceRoot: string | null
  status: GitStatusResult | null
  loading: boolean
  busyAction: string | null
  error: string | null
  viewMode: GitViewMode
  fileBadges: Map<string, GitStatusCode>
  dirtyFolders: Set<string>
  totalChanges: number
  revision: number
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
  fileBadges: new Map(),
  dirtyFolders: new Set(),
  totalChanges: 0,
  revision: 0,
}

const listeners = new Set<() => void>()
let refreshTimer: ReturnType<typeof setTimeout> | null = null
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

export function setGitBusyAction(action: string | null): void {
  if (state.busyAction === action) return
  state = { ...state, busyAction: action }
  emit()
}

export async function refreshGitStatus(
  workspaceRoot: string | null,
  plat: Platform = platform,
): Promise<GitStatusResult | null> {
  if (refreshTimer !== null) {
    clearTimeout(refreshTimer)
    refreshTimer = null
  }
  const seq = ++requestSeq

  if (!workspaceRoot) {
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
}

export function scheduleGitRefresh(
  workspaceRoot: string | null,
  delayMs = 260,
  plat: Platform = platform,
): void {
  if (refreshTimer !== null) clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => {
    refreshTimer = null
    void refreshGitStatus(workspaceRoot, plat)
  }, delayMs)
}

export function resetGitStoreForTests(): void {
  if (refreshTimer !== null) {
    clearTimeout(refreshTimer)
    refreshTimer = null
  }
  requestSeq += 1
  state = {
    workspaceRoot: null,
    status: null,
    loading: false,
    busyAction: null,
    error: null,
    viewMode: 'tree',
    fileBadges: new Map(),
    dirtyFolders: new Set(),
    totalChanges: 0,
    revision: 0,
  }
  emit()
}
