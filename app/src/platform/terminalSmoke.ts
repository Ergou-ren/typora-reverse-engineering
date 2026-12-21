// Dev-only end-to-end PTY IPC smoke runner for Task 1 (#161).
// Invoked only when WORKBENCH_DEBUG_CMDS=1 and WORKBENCH_OPEN ends with `.pty-smoke`.
// Exercises the real Tauri WKWebView -> Channel -> Rust portable-pty pipeline
// and writes a structured verification report to `reportPath`.

import { platform } from './index'
import type { TerminalForegroundInfo, TerminalOutputEvent, TerminalSessionInfo } from './types'

interface PtySmokeReport {
  ok: boolean
  error?: string
  spawned?: TerminalSessionInfo
  echoReceived?: boolean
  attachSnapshotMatched?: boolean
  attachLiveReceived?: boolean
  resized?: { cols: number; rows: number }
  foregroundIdle?: TerminalForegroundInfo
  foregroundBusy?: TerminalForegroundInfo
  foregroundCleared?: TerminalForegroundInfo
  listAfterKillCount?: number
  durationMs?: number
}

function waitForText(getText: () => string, needle: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const start = performance.now()
    const check = () => {
      if (getText().includes(needle)) {
        resolve(true)
        return
      }
      if (performance.now() - start >= timeoutMs) {
        resolve(false)
        return
      }
      setTimeout(check, 25)
    }
    check()
  })
}

async function pollCondition(fn: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const start = performance.now()
  while (performance.now() - start < timeoutMs) {
    if (await fn()) return true
    await new Promise((r) => setTimeout(r, 40))
  }
  return false
}

export async function runTerminalPtySmoke(reportPath: string): Promise<void> {
  const t0 = performance.now()
  const decoder = new TextDecoder()
  const report: PtySmokeReport = { ok: false }
  let sessionId: string | null = null

  try {
    let stream1 = ''
    const onOut1 = (ev: TerminalOutputEvent) => {
      if (ev.kind === 'data') stream1 += decoder.decode(ev.data, { stream: true })
    }

    const spawned = await platform.terminalSpawn({ cols: 80, rows: 24 }, onOut1)
    sessionId = spawned.sessionId
    report.spawned = spawned

    const token1 = 'PICA_APP_PTY_SMOKE_161_ECHO'
    const nl = platform.os === 'windows' ? '\r\n' : '\n'
    await platform.terminalWrite(sessionId, `echo ${token1}${nl}`)
    report.echoReceived = await waitForText(() => stream1, token1, 8000)
    if (!report.echoReceived) {
      throw new Error(`timed out waiting for ${token1}`)
    }

    let stream2 = ''
    const attached = await platform.terminalAttach(sessionId, (ev) => {
      if (ev.kind === 'data') stream2 += decoder.decode(ev.data, { stream: true })
    })
    const snapshotText = new TextDecoder().decode(attached.snapshot)
    report.attachSnapshotMatched = snapshotText.includes(token1)
    if (!report.attachSnapshotMatched) {
      throw new Error('attach snapshot did not contain echoed token')
    }

    await platform.terminalResize(sessionId, 120, 40)
    const afterResize = (await platform.terminalList()).find((s) => s.sessionId === sessionId)
    report.resized = afterResize
      ? { cols: afterResize.cols, rows: afterResize.rows }
      : { cols: 0, rows: 0 }
    if (report.resized.cols !== 120 || report.resized.rows !== 40) {
      throw new Error(`unexpected resized dims: ${JSON.stringify(report.resized)}`)
    }

    const token2 = 'PICA_APP_PTY_SMOKE_161_ATTACH'
    await platform.terminalWrite(sessionId, `echo ${token2}${nl}`)
    report.attachLiveReceived = await waitForText(() => stream2, token2, 8000)
    if (!report.attachLiveReceived) {
      throw new Error(`timed out waiting for ${token2} after attach`)
    }

    report.foregroundIdle = await platform.terminalHasForegroundProcess(sessionId)

    const fgCmd =
      platform.os === 'windows'
        ? `ping -n 3 127.0.0.1 > nul && echo PICA_FG_SMOKE_DONE${nl}`
        : `sleep 1 && echo PICA_FG_SMOKE_DONE${nl}`
    await platform.terminalWrite(sessionId, fgCmd)
    let busyInfo: TerminalForegroundInfo = { hasForegroundProcess: false }
    await pollCondition(async () => {
      busyInfo = await platform.terminalHasForegroundProcess(sessionId!)
      return busyInfo.hasForegroundProcess
    }, 4000)
    report.foregroundBusy = busyInfo

    await waitForText(() => stream2, 'PICA_FG_SMOKE_DONE', 8000)
    let clearedInfo: TerminalForegroundInfo = { hasForegroundProcess: true }
    await pollCondition(async () => {
      clearedInfo = await platform.terminalHasForegroundProcess(sessionId!)
      return !clearedInfo.hasForegroundProcess
    }, 3000)
    report.foregroundCleared = clearedInfo

    await platform.terminalKill(sessionId)
    sessionId = null

    const listAfter = await platform.terminalList()
    report.listAfterKillCount = listAfter.length
    if (listAfter.length !== 0) {
      throw new Error(`expected 0 sessions after kill, got ${listAfter.length}`)
    }

    report.ok =
      Boolean(report.echoReceived) &&
      Boolean(report.attachSnapshotMatched) &&
      Boolean(report.attachLiveReceived) &&
      report.resized.cols === 120 &&
      report.resized.rows === 40 &&
      !report.foregroundIdle.hasForegroundProcess &&
      report.foregroundBusy.hasForegroundProcess &&
      !report.foregroundCleared.hasForegroundProcess &&
      report.listAfterKillCount === 0
  } catch (err) {
    report.ok = false
    report.error = err instanceof Error ? err.message : String(err)
    if (sessionId) {
      await platform.terminalKill(sessionId).catch(() => {})
    }
  } finally {
    report.durationMs = Math.round(performance.now() - t0)
    await platform.writeTextFile(reportPath, JSON.stringify(report, null, 2))
  }
}
