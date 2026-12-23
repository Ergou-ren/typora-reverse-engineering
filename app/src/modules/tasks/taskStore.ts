// Shared reactive task store (ADR 0017 §2.2 & §2.4, Issue #179):
// Backed directly by the shared `workspaceIndex` (`getMergedTasks` +
// `subscribeWorkspaceIndex` + 500ms debounced Live Overlay from #178).
// Never runs synchronous `doc.toString()` scans on card switches or keystrokes;
// only updates the target card's live overlay on explicit user task mutations.

import { useSyncExternalStore } from 'react'
import type { MdDateTaskCount, MdTaskItem, Platform } from '../../platform/types'
import type { CardManager } from '../../shell/cardManager'
import { isMarkdownCard } from '../../shell/markdownGuard'
import { getUi, notify, subscribeUi, type NotifyFn } from '../../shell/uiStore'
import {
  cancelLiveOverlayTimer,
  extractLiveDocSnapshot,
  getMergedTasks,
  getWorkspaceIndexRoot,
  getWorkspaceIndexVersion,
  pathOverlayKey,
  refreshWorkspaceIndexFile,
  resetWorkspaceIndexForTest,
  setLiveOverlay,
  subscribeWorkspaceIndex,
  syncWorkspaceIndex,
} from '../../shell/workspaceIndex'
import {
  quickAddWorkspaceTask,
  toggleWorkspaceTask,
  type OpenMarkdownCardLike,
  type QuickAddTaskOutcome,
  type ToggleTaskOutcome,
} from './toggleTask'

export interface TasksStoreSnapshot {
  workspaceRoot: string | null
  tasks: MdTaskItem[]
  countsByDate: Record<string, MdDateTaskCount>
  loading: boolean
  version: number
}

const EMPTY_SNAPSHOT: TasksStoreSnapshot = {
  workspaceRoot: null,
  tasks: [],
  countsByDate: {},
  loading: false,
  version: 0,
}

let cachedSnapshot: TasksStoreSnapshot = EMPTY_SNAPSHOT
let cachedIndexVersion = -1
let cachedRoot: string | null = null
let cachedLoading = false

let boundManager: CardManager | null = null
let boundPlatform: Platform | null = null
let boundNotify: NotifyFn = notify
let unsubs: Array<() => void> = []
let loadInFlight: Promise<unknown> | null = null
let loading = false

const listeners = new Set<() => void>()

function emit(): void {
  for (const cb of Array.from(listeners)) cb()
}

function trackAsync<T>(promise: Promise<T>): Promise<T> {
  loadInFlight = promise
  return promise.finally(() => {
    if (loadInFlight === promise) loadInFlight = null
  })
}

function ensureSynced(root: string | null, plat: Platform): void {
  const indexRoot = getWorkspaceIndexRoot()
  if (root === null) {
    if (indexRoot !== null) {
      void trackAsync(syncWorkspaceIndex(null, plat))
    }
    return
  }
  if (indexRoot && pathOverlayKey(indexRoot, plat.os) === pathOverlayKey(root, plat.os)) {
    return
  }
  loading = true
  emit()
  void trackAsync(
    syncWorkspaceIndex(root, plat).finally(() => {
      loading = false
      emit()
    }),
  )
}

/**
 * Starts the shared tasks store bound to the workbench shell's `CardManager`
 * and `Platform`. Delegates index sync & 500ms Live Overlay lifecycle to
 * `workspaceIndex.ts` (`#178`). Returns a cleanup callback.
 */
export function startTasksStore(
  manager: CardManager,
  plat: Platform,
  notifyFn: NotifyFn = notify,
): () => void {
  stopTasksStore()
  boundManager = manager
  boundPlatform = plat
  boundNotify = notifyFn

  let prevRoot = getUi().workspaceRoot
  unsubs = [
    subscribeWorkspaceIndex(() => {
      emit()
    }),
    subscribeUi(() => {
      const nextRoot = getUi().workspaceRoot
      if (nextRoot !== prevRoot) {
        prevRoot = nextRoot
        ensureSynced(nextRoot, plat)
        emit()
      }
    }),
  ]

  if (prevRoot) {
    ensureSynced(prevRoot, plat)
  } else {
    emit()
  }

  return stopTasksStore
}

export function stopTasksStore(): void {
  for (const u of unsubs) u()
  unsubs = []
  boundManager = null
  boundPlatform = null
  loading = false
}

export function findOpenMarkdownCard(targetPath: string): OpenMarkdownCardLike | null {
  if (!boundManager) return null
  const os = boundPlatform?.os ?? 'mac'
  const want = pathOverlayKey(targetPath, os)
  for (const card of boundManager.cards) {
    if (!isMarkdownCard(card)) continue
    const p = card.path()
    if (p && pathOverlayKey(p, os) === want) return card
  }
  return null
}

function pushOpenCardOverlay(card: OpenMarkdownCardLike): void {
  const sourcePath = card.path()
  if (!sourcePath) return
  cancelLiveOverlayTimer(sourcePath)
  const snap = extractLiveDocSnapshot({
    source: card.view.state.doc.toString(),
    sourcePath,
    workspaceRoot: getWorkspaceIndexRoot() ?? getUi().workspaceRoot,
    os: boundPlatform?.os ?? 'mac',
  })
  setLiveOverlay(sourcePath, snap)
}

function refreshDiskTaskPath(path?: string): void {
  const plat = boundPlatform
  const root = getWorkspaceIndexRoot() ?? getUi().workspaceRoot
  if (!plat || !root) return
  if (path) {
    void trackAsync(refreshWorkspaceIndexFile(root, path, plat))
  } else {
    void trackAsync(syncWorkspaceIndex(root, plat))
  }
}

/** Toggles a task via the dual-path safe write-back contract and syncs all subscribers. */
export async function toggleTaskFromStore(task: MdTaskItem): Promise<ToggleTaskOutcome> {
  if (!boundPlatform) {
    return { ok: false, conflict: false, reason: 'store_not_started' }
  }
  return toggleWorkspaceTask(task, {
    platform: boundPlatform,
    findOpenCard: findOpenMarkdownCard,
    workspaceRoot: getUi().workspaceRoot,
    notify: boundNotify,
    onOpenCardMutated: (card) => {
      pushOpenCardOverlay(card)
    },
    onIndexMutated: (path) => {
      refreshDiskTaskPath(path ?? task.sourcePath)
    },
  })
}

/** Quick-adds a task from the sidebar widget or tasks card and syncs all subscribers. */
export async function quickAddTaskFromStore(
  rawInput: string,
  opts?: { today?: string; defaultDate?: string | null },
): Promise<QuickAddTaskOutcome> {
  if (!boundPlatform) {
    return { ok: false, reason: 'store_not_started' }
  }
  return quickAddWorkspaceTask(rawInput, {
    platform: boundPlatform,
    findOpenCard: findOpenMarkdownCard,
    workspaceRoot: getUi().workspaceRoot,
    notify: boundNotify,
    today: opts?.today,
    defaultDate: opts?.defaultDate,
    onOpenCardMutated: (card) => {
      pushOpenCardOverlay(card)
    },
    onIndexMutated: (path) => {
      refreshDiskTaskPath(path)
    },
  })
}

export function getTasksSnapshot(): TasksStoreSnapshot {
  const root = getUi().workspaceRoot
  const idxVersion = getWorkspaceIndexVersion()
  if (cachedIndexVersion === idxVersion && cachedRoot === root && cachedLoading === loading) {
    return cachedSnapshot
  }
  cachedIndexVersion = idxVersion
  cachedRoot = root
  cachedLoading = loading
  if (!root) {
    cachedSnapshot = {
      workspaceRoot: null,
      tasks: [],
      countsByDate: {},
      loading: false,
      version: idxVersion,
    }
    return cachedSnapshot
  }
  const merged = getMergedTasks()
  cachedSnapshot = {
    workspaceRoot: root,
    tasks: merged.tasks,
    countsByDate: merged.countsByDate,
    loading,
    version: idxVersion,
  }
  return cachedSnapshot
}

export function subscribeTasksStore(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function useWorkspaceTasks(): TasksStoreSnapshot {
  return useSyncExternalStore(subscribeTasksStore, getTasksSnapshot)
}

/** Test hook: resets store & shared workspaceIndex state cleanly between unit tests. */
export function resetTasksStoreForTests(): void {
  stopTasksStore()
  resetWorkspaceIndexForTest()
  loadInFlight = null
  cachedIndexVersion = -1
  cachedRoot = null
  cachedLoading = false
  cachedSnapshot = EMPTY_SNAPSHOT
  emit()
}

/** Test hook: awaits any pending workspace index sync/refresh triggered by the store. */
export async function flushTasksStoreForTests(): Promise<void> {
  if (loadInFlight) await loadInFlight
}
