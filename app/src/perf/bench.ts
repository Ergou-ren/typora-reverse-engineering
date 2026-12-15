// Typing/snapshot benchmark (dev only, WORKBENCH_BENCH): 200 single-char
// inserts, one per frame, measuring only the synchronous dispatch duration;
// then the main-thread cost of a recovery snapshot (ADR 0003 §2.7). Moved
// out of the shell — operates on the focused card.
import type { EditorView } from '@codemirror/view'
import type { MarkdownCard } from '../modules/markdown/card'
import { platform } from '../platform'
import { logPerf } from './index'
import { setStatus } from '../store'
import { stats } from './stats'

async function benchViewTyping(v: EditorView): Promise<{ p50: string; p95: string; max: string }> {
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
      v.dispatch({ changes: { from: pos, insert: 'x' }, userEvent: 'input.type' })
      times.push(performance.now() - t0)
      i++
      requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })
  times.sort((a, b) => a - b)
  return {
    p50: times[Math.floor(times.length * 0.5)].toFixed(1),
    p95: times[Math.floor(times.length * 0.95)].toFixed(1),
    max: times[times.length - 1].toFixed(1),
  }
}

export async function runTypingBench(card: MarkdownCard): Promise<void> {
  const v = card.view
  const left = await benchViewTyping(v)
  logPerf('typing', `p50 ${left.p50}ms`, `p95 ${left.p95}ms`, `max ${left.max}ms`)
  let rightSummary = ''
  if (card.mode === 'split' && card.previewView) {
    const right = await benchViewTyping(card.previewView)
    logPerf('typing-right', `p50 ${right.p50}ms`, `p95 ${right.p95}ms`, `max ${right.max}ms`)
    rightSummary = ` · right p50 ${right.p50} p95 ${right.p95} max ${right.max}ms`
  }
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
    bench: `typing p50 ${left.p50} p95 ${left.p95} max ${left.max}ms${rightSummary} · snap main ${mainMs} (str ${strMs} + send ${sendMs}) rt ${rtMs}ms · ${stats.line()}`,
  })
}
