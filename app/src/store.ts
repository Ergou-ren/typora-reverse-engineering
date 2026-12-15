// Tiny external store so React re-renders only on meaningful status changes,
// never per keystroke.
export interface StatusState {
  mode: 'hybrid' | 'source' | 'split'
  fileName: string | null
  dirty: boolean
  words: number
  startupMs: number | null
  openMs: number | null
  openBytes: number | null
  bench: string | null
  error: string | null
  kbWarnings: number
  kbWarningText: string | null
  cmdLog: string | null
}

type Listener = () => void

let state: StatusState = {
  mode: 'hybrid',
  fileName: null,
  dirty: false,
  words: 0,
  startupMs: null,
  openMs: null,
  openBytes: null,
  bench: null,
  error: null,
  kbWarnings: 0,
  kbWarningText: null,
  cmdLog: null,
}

const listeners = new Set<Listener>()

export function getStatus(): StatusState {
  return state
}

/** No-op (no listener notifications) when the patch changes nothing. */
export function setStatus(patch: Partial<StatusState>): void {
  let changed = false
  for (const key of Object.keys(patch) as (keyof StatusState)[]) {
    if (state[key] !== patch[key]) {
      changed = true
      break
    }
  }
  if (!changed) return
  state = { ...state, ...patch }
  for (const l of listeners) l()
}

export function subscribeStatus(l: Listener): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** Reset between tests. */
export function resetStatus(s: StatusState): void {
  state = s
}
