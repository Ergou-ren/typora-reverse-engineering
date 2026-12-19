// Typing/snapshot benchmark (dev only, WORKBENCH_BENCH): 200 single-char
// inserts, one per frame, measuring both the synchronous dispatch duration and
// the post-paint commit latency (dispatch + style + layout + paint via a
// post-rAF MessageChannel task); then the main-thread cost of a recovery
// snapshot (ADR 0003 §2.7). Moved out of the shell — operates on the focused
// card.
import type { EditorView } from '@codemirror/view'
import type { MarkdownCard } from '../modules/markdown/card'
import { platform } from '../platform'
import { logPerf } from './index'
import { setStatus } from '../store'
import { stats } from './stats'

interface TypingStats {
  p50: string
  p95: string
  max: string
  paintP50: string
  paintP95: string
  paintMax: string
}

function summarize(values: number[]): { p50: string; p95: string; max: string } {
  const sorted = [...values].sort((a, b) => a - b)
  return {
    p50: sorted[Math.floor(sorted.length * 0.5)].toFixed(1),
    p95: sorted[Math.floor(sorted.length * 0.95)].toFixed(1),
    max: sorted[sorted.length - 1].toFixed(1),
  }
}

async function benchViewTyping(v: EditorView): Promise<TypingStats> {
  const mid = Math.floor(v.state.doc.length / 2)
  v.dispatch({ selection: { anchor: mid } })
  const dispatchTimes: number[] = []
  const paintTimes: number[] = []
  const ch = new MessageChannel()
  let i = 0
  await new Promise<void>((resolve) => {
    const step = () => {
      if (i >= 200) {
        ch.port1.close()
        ch.port2.close()
        resolve()
        return
      }
      const pos = v.state.selection.main.head
      const t0 = performance.now()
      v.dispatch({ changes: { from: pos, insert: 'x' }, userEvent: 'input.type' })
      dispatchTimes.push(performance.now() - t0)
      ch.port1.onmessage = () => {
        paintTimes.push(performance.now() - t0)
        i++
        requestAnimationFrame(step)
      }
      ch.port2.postMessage(null)
    }
    requestAnimationFrame(step)
  })
  const d = summarize(dispatchTimes)
  const p = summarize(paintTimes)
  return {
    p50: d.p50,
    p95: d.p95,
    max: d.max,
    paintP50: p.p50,
    paintP95: p.p95,
    paintMax: p.max,
  }
}

export async function runTypingBench(card: MarkdownCard): Promise<void> {
  const v = card.view
  const left = await benchViewTyping(v)
  logPerf(
    'typing',
    `p50 ${left.p50}ms`,
    `p95 ${left.p95}ms`,
    `max ${left.max}ms`,
    `paint p50 ${left.paintP50}ms`,
    `p95 ${left.paintP95}ms`,
    `max ${left.paintMax}ms`,
  )
  let rightSummary = ''
  if (card.mode === 'split' && card.previewView) {
    const right = await benchViewTyping(card.previewView)
    logPerf(
      'typing-right',
      `p50 ${right.p50}ms`,
      `p95 ${right.p95}ms`,
      `max ${right.max}ms`,
      `paint p50 ${right.paintP50}ms`,
      `p95 ${right.paintP95}ms`,
      `max ${right.paintMax}ms`,
    )
    rightSummary = ` · right p50 ${right.p50} p95 ${right.p95} (paint p95 ${right.paintP95}) max ${right.max}ms`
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
    bench: `typing p50 ${left.p50} p95 ${left.p95} max ${left.max}ms · paint p50 ${left.paintP50} p95 ${left.paintP95} max ${left.paintMax}ms${rightSummary} · snap main ${mainMs} (str ${strMs} + send ${sendMs}) rt ${rtMs}ms · ${stats.line()}`,
  })
}
