// Shared external store for read-only `$HOME/.ssh/config` hosts and saved
// password-free SSH bookmarks (ADR 0018 §2.2, Issue #195). Keeps Sidebar
// SessionsPanel, SshConnectDialog, and Command Palette in sync without
// redundant IPC calls.
import type { Platform, SshConfigHost, SshSavedHost, SshSavedHostInput } from '../platform/types'

export interface SshHostsState {
  configHosts: readonly SshConfigHost[]
  savedHosts: readonly SshSavedHost[]
  loaded: boolean
  loading: boolean
}

let state: SshHostsState = {
  configHosts: [],
  savedHosts: [],
  loaded: false,
  loading: false,
}

const listeners = new Set<() => void>()

function emit(): void {
  for (const l of listeners) l()
}

export function getSshHostsState(): SshHostsState {
  return state
}

export function subscribeSshHosts(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export async function refreshSshHosts(platform: Platform): Promise<SshHostsState> {
  state = { ...state, loading: true }
  emit()
  try {
    const [configHosts, savedHosts] = await Promise.all([
      platform.sshListConfigHosts().catch(() => [] as SshConfigHost[]),
      platform.sshSavedHostsList().catch(() => [] as SshSavedHost[]),
    ])
    state = {
      configHosts,
      savedHosts,
      loaded: true,
      loading: false,
    }
    emit()
    return state
  } catch {
    state = { ...state, loaded: true, loading: false }
    emit()
    return state
  }
}

export async function upsertSshBookmark(
  platform: Platform,
  input: SshSavedHostInput,
): Promise<SshSavedHost> {
  const saved = await platform.sshSavedHostUpsert(input)
  const existingIdx = state.savedHosts.findIndex((h) => h.id === saved.id)
  const next =
    existingIdx >= 0
      ? state.savedHosts.map((h, i) => (i === existingIdx ? saved : h))
      : [...state.savedHosts, saved]
  state = { ...state, savedHosts: next, loaded: true }
  emit()
  return saved
}

export async function deleteSshBookmark(platform: Platform, id: string): Promise<boolean> {
  const removed = await platform.sshSavedHostDelete(id)
  if (removed) {
    state = { ...state, savedHosts: state.savedHosts.filter((h) => h.id !== id) }
    emit()
  }
  return removed
}

/** Resets in-memory SSH host cache (unit tests only). */
export function resetSshHostsStore(): void {
  state = { configHosts: [], savedHosts: [], loaded: false, loading: false }
  emit()
}
