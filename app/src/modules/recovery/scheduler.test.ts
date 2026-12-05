import { describe, it, expect } from 'vitest'
import { createRecoveryScheduler } from './scheduler'

function harness() {
  let time = 0
  const timers: { at: number; cb: () => void; cancelled: boolean }[] = []
  const flushes: number[] = []
  const sched = createRecoveryScheduler({
    now: () => time,
    setTimer: (cb, ms) => {
      const t = { at: time + ms, cb, cancelled: false }
      timers.push(t)
      return t
    },
    clearTimer: (h) => {
      ;(h as { cancelled: boolean }).cancelled = true
    },
    flush: () => flushes.push(time),
  })
  /** Advance time, firing any due timers. */
  function advance(ms: number) {
    const target = time + ms
    for (;;) {
      const next = timers
        .filter((t) => !t.cancelled && t.at <= target && t.at > time)
        .sort((a, b) => a.at - b.at)[0]
      if (!next) break
      time = next.at
      next.cancelled = true
      next.cb()
    }
    time = target
  }
  return {
    sched,
    flushes,
    advance,
    setTime: (t: number) => {
      time = t
    },
  }
}

describe('createRecoveryScheduler', () => {
  it('flushes after 2s of idle', () => {
    const h = harness()
    h.sched.noteChange() // t=0
    h.advance(1999)
    expect(h.flushes).toEqual([])
    h.advance(1) // t=2000
    expect(h.flushes).toEqual([2000])
  })

  it('typing resets the idle deadline', () => {
    const h = harness()
    h.sched.noteChange() // t=0
    h.advance(1500) // t=1500
    h.sched.noteChange()
    h.advance(1500) // t=3000: idle since last change, but only 1.5s — no flush yet
    expect(h.flushes).toEqual([])
    h.advance(500) // t=3500: 2s after last change
    expect(h.flushes).toEqual([3500])
  })

  it('continuous typing flushes at the 10s cap from first unflushed change', () => {
    const h = harness()
    h.sched.noteChange() // t=0 first change
    // type every second for 9 seconds
    for (let i = 0; i < 9; i++) {
      h.advance(1000)
      h.sched.noteChange()
    }
    // t=9000, last change at 9000 — idle deadline 11000, cap 10000
    h.advance(999) // t=9999
    expect(h.flushes).toEqual([])
    h.advance(1) // t=10000
    expect(h.flushes).toEqual([10000])
  })

  it('after a flush, new changes start a fresh cycle', () => {
    const h = harness()
    h.sched.noteChange()
    h.advance(2000)
    expect(h.flushes).toEqual([2000])
    h.sched.noteChange() // t=2000
    h.advance(2000)
    expect(h.flushes).toEqual([2000, 4000])
  })

  it('blur flushes immediately when changes are pending', () => {
    const h = harness()
    h.sched.noteChange()
    h.advance(300) // only 300ms in — idle deadline far away
    h.sched.flushNow()
    expect(h.flushes).toEqual([300])
  })

  it('blur with no pending changes does nothing', () => {
    const h = harness()
    h.sched.flushNow()
    expect(h.flushes).toEqual([])
    h.sched.noteChange()
    h.advance(2000)
    h.sched.flushNow() // already flushed by the timer
    expect(h.flushes).toEqual([2000])
  })

  it('blur-flushed state does not fire the timer again', () => {
    const h = harness()
    h.sched.noteChange()
    h.sched.flushNow()
    h.advance(5000)
    expect(h.flushes).toEqual([0])
  })

  it('reset cancels pending work', () => {
    const h = harness()
    h.sched.noteChange()
    h.sched.reset()
    h.advance(10000)
    expect(h.flushes).toEqual([])
  })
})
