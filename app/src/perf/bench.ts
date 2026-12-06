// Typing/snapshot benchmark (dev only, WORKBENCH_BENCH): 200 single-char
// inserts, one per frame, measuring only the synchronous dispatch duration;
// then the main-thread cost of a recovery snapshot (ADR 0003 §2.7). Moved
// out of the shell — operates on the focused card.
import type { MarkdownCard } from '../modules/markdown/card'
import { platform } from '../platform'
import { logPerf } from './index'
import { setStatus } from '../store'
import { stats } from './stats'

export async function runTypingBench(card: MarkdownCard): Promise<void> {
  const v = card.view
  const mid = Math.floor(v.state.doc.length / 2)
  v.dispatch({ selection: { anchor: mid } })
  const times: number[] = []
  let i = 0
  await new Promise<void>((resolve) => {
    const step = () => {
      if (i >= 200) {
        resolve()
        return
      }
      const pos = v.state.selection.main.head
      const t0 = performance.now()
      v.dispatch({ changes: { from: pos, insert: 'x' } })
      times.push(performance.now() - t0)
      i++
      requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })
  times.sort((a, b) => a - b)
  const p50 = times[Math.floor(times.length * 0.5)].toFixed(1)
  const p95 = times[Math.floor(times.length * 0.95)].toFixed(1)
  const max = times[times.length - 1].toFixed(1)
  logPerf('typing', `p50 ${p50}ms`, `p95 ${p95}ms`, `max ${max}ms`)
  // Snapshot main-thread cost: stringifying the document plus the
  // synchronous part of the invoke round-trip of one real recovery write.
  const s0 = performance.now()
  const snapText = v.state.doc.toString()
  const s1 = performance.now()
  const sid = card.currentRecoverySessionId()
  let sendMs = '0'
  let rtMs = '0'
  if (sid) {
    const w0 = performance.now()
    const writePromise = platform.writeRecovery(sid, snapText, card.filePath)
    sendMs = (performance.now() - w0).toFixed(1)
    await writePromise
    rtMs = (performance.now() - w0).toFixed(1)
    await platform.deleteRecovery(sid)
  }
  const strMs = (s1 - s0).toFixed(1)
  const mainMs = (s1 - s0 + parseFloat(sendMs)).toFixed(1)
  logPerf(
    'recovery-snapshot',
    `main-thread ${mainMs}ms`,
    `(toString ${strMs} + send ${sendMs})`,
    `roundtrip ${rtMs}ms`,
  )
  setStatus({
    bench: `typing p50 ${p50} p95 ${p95} max ${max}ms · snap main ${mainMs} (str ${strMs} + send ${sendMs}) rt ${rtMs}ms · ${stats.line()}`,
  })
}
