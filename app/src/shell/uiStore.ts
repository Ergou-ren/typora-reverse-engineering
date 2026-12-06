// Shell UI state (sidebar, workspace, notices) — external store like the
// status store so React re-renders only on meaningful changes.
export type NoticeKind = 'changed' | 'deleted'

export interface UiState {
  sidebarOpen: boolean
  homeTab: 'files' | 'outline'
  workspaceRoot: string | null
  /** Bumped on every tree mutation so the panel re-renders. */
  treeVersion: number
  /** External-change notice for the focused card, or null. */
  notice: { kind: NoticeKind } | null
  /** Status-bar transient message mirror is in the status store; this only
   * covers sidebar/workspace concerns. */
}

let state: UiState = {
  sidebarOpen: true,
  homeTab: 'files',
  workspaceRoot: null,
  treeVersion: 0,
  notice: null,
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
