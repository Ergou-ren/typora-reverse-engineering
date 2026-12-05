// Pure snapshot scheduler (ADR 0003 §2.2): flush when `idleMs` pass with no
// change, or `maxMs` after the first unflushed change, whichever comes
// first; a blur flush fires immediately when changes are pending. All time
// and timer plumbing is injected so tests control it.

export interface RecoverySchedulerOptions {
  idleMs?: number
  maxMs?: number
  now: () => number
  setTimer: (cb: () => void, ms: number) => unknown
  clearTimer: (handle: unknown) => void
  flush: () => void
}

export interface RecoveryScheduler {
  noteChange(): void
  /** Window blur: flush immediately if there are unflushed changes. */
  flushNow(): void
  /** Document switched or session ended: drop all pending state. */
  reset(): void
}

export function createRecoveryScheduler(opts: RecoverySchedulerOptions): RecoveryScheduler {
  const idleMs = opts.idleMs ?? 2000
  const maxMs = opts.maxMs ?? 10000
  let pending = false
  let firstChangeAt = 0
  let timer: unknown = null

  function clearPending() {
    if (timer !== null) {
      opts.clearTimer(timer)
      timer = null
    }
  }

  function fire() {
    timer = null
    pending = false
    opts.flush()
  }

  return {
    noteChange() {
      const t = opts.now()
      if (!pending) {
        pending = true
        firstChangeAt = t
      }
      clearPending()
      const deadline = Math.min(t + idleMs, firstChangeAt + maxMs)
      timer = opts.setTimer(fire, Math.max(0, deadline - t))
    },

    flushNow() {
      if (!pending) return
      clearPending()
      pending = false
      opts.flush()
    },

    reset() {
      clearPending()
      pending = false
    },
  }
}
