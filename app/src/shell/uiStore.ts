// Shell UI state (sidebar, workspace, notices) — external store like the
// status store so React re-renders only on meaningful changes.
export type NoticeKind = 'changed' | 'deleted'

export interface UiState {
  sidebarOpen: boolean
  homeTab: 'files' | 'outline' | 'annotations'
  sidebarPanel: 'home' | 'search'
  /** Bumped to focus the search input (search.focus). */
  searchFocusVersion: number
  workspaceRoot: string | null
  /** Bumped on every tree mutation so the panel re-renders. */
  treeVersion: number
  workspaceFilesVersion: number
  /** External-change notice, or null. */
  notice: { kind: NoticeKind; cardId: string | null } | null
  /** Transient toast at the bottom center of the stage. */
  toast: string | null
  /** Transient focus mode (workbench-ui-design §8): never persisted to session.json. */
  focusMode: boolean
  /** Status-bar transient message mirror is in the status store; this only
   * covers sidebar/workspace concerns. */
}

let state: UiState = {
  sidebarOpen: true,
  homeTab: 'files',
  sidebarPanel: 'home',
  searchFocusVersion: 0,
  workspaceRoot: null,
  treeVersion: 0,
  workspaceFilesVersion: 0,
  notice: null,
  toast: null,
  focusMode: false,
}

let toastTimer: ReturnType<typeof setTimeout> | null = null
/** Transient stage toast (errors, "Reloaded from disk", exports). */
export function showToast(msg: string, ms = 4000): void {
  if (toastTimer) clearTimeout(toastTimer)
  setUi({ toast: msg })
  toastTimer = setTimeout(() => setUi({ toast: null }), ms)
}

const listeners = new Set<() => void>()

export function getUi(): UiState {
  return state
}

export function setUi(patch: Partial<UiState>): void {
  let changed = false
  for (const key of Object.keys(patch) as (keyof UiState)[]) {
    if (state[key] !== patch[key]) {
      changed = true
      break
    }
  }
  if (!changed) return
  state = { ...state, ...patch }
  for (const l of listeners) l()
}

export function subscribeUi(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}
