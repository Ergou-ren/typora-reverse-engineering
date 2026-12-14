// External store for OTA update state (ADR 0014) so React re-renders only
// when updater status or throttled progress changes.
import type { UpdateInfo } from '../platform/types'

export type UpdaterState =
  | { status: 'idle' }
  | { status: 'checking'; manual: boolean }
  | { status: 'available'; info: UpdateInfo }
  | {
      status: 'downloading'
      info: UpdateInfo
      downloaded: number
      total: number | null
      percent: number | null
    }
  | { status: 'ready'; info: UpdateInfo }
  | { status: 'installing'; info: UpdateInfo }
  | {
      status: 'error'
      info: UpdateInfo | null
      phase: 'check' | 'download' | 'install'
      message: string
    }

type Listener = () => void

let state: UpdaterState = { status: 'idle' }
const listeners = new Set<Listener>()

export function getUpdaterState(): UpdaterState {
  return state
}

export function setUpdaterState(next: UpdaterState): void {
  if (state === next) return
  state = next
  for (const l of listeners) l()
}

export function subscribeUpdater(l: Listener): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** Reset between tests. */
export function resetUpdaterState(): void {
  setUpdaterState({ status: 'idle' })
}
