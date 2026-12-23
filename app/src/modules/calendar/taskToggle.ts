// Dual-path safe task checkbox toggle (ADR 0017 §2.3, Issue #180).
// - Path A (open Markdown card): dispatches a single-char CM6 transaction so
//   unsaved edits are preserved and native ⌘Z undo works cleanly.
// - Path B (closed file): calls Rust `toggleMarkdownTask` with SHA-256 line-hash
//   optimistic concurrency guard and surfaces conflict notices cleanly.
import { t } from '../../i18n'
import type { MdTaskItem, Platform } from '../../platform/types'
import type { CardManager } from '../../shell/cardManager'
import { isMarkdownCard } from '../../shell/markdownGuard'
import type { NotifyFn } from '../../shell/uiStore'
import {
  cancelLiveOverlayTimer,
  extractLiveDocSnapshot,
  getWorkspaceIndexRoot,
  pathOverlayKey,
  refreshWorkspaceIndexFile,
  setLiveOverlay,
} from '../../shell/workspaceIndex'

const TASK_CHECKBOX_RE = /^(\uFEFF?[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)([ xX])(\](?:[ \t]|$))/

export async function toggleTaskSafely(
  task: MdTaskItem,
  deps: { manager: CardManager; platform: Platform; notify: NotifyFn },
): Promise<boolean> {
  const targetKey = pathOverlayKey(task.sourcePath, deps.platform.os)
  const openCard = deps.manager.cards.find((c) => {
    const p = c.path()
    return p !== null && isMarkdownCard(c) && pathOverlayKey(p, deps.platform.os) === targetKey
  })

  // Path A: open Markdown card -> single-character CM6 transaction (preserves unsaved edits + ⌘Z).
  if (openCard && isMarkdownCard(openCard)) {
    const doc = openCard.view.state.doc
    if (task.line < 1 || task.line > doc.lines) return false
    const lineObj = doc.line(task.line)
    const m = TASK_CHECKBOX_RE.exec(lineObj.text)
    if (!m) {
      deps.notify('warning', t('calendar.taskConflict'))
      return false
    }
    const currentlyChecked = m[2] === 'x' || m[2] === 'X'
    if (currentlyChecked !== task.checked) {
      deps.notify('warning', t('calendar.taskConflict'))
      return false
    }
    const markPos = lineObj.from + m[1].length
    const nextChar = currentlyChecked ? ' ' : 'x'
    openCard.view.dispatch({
      changes: { from: markPos, to: markPos + 1, insert: nextChar },
      userEvent: 'input',
    })
    // Push live overlay immediately so Calendar/Mini-Calendar reflects the toggle without 500ms lag.
    const wsRoot = getWorkspaceIndexRoot()
    cancelLiveOverlayTimer(task.sourcePath)
    setLiveOverlay(
      task.sourcePath,
      extractLiveDocSnapshot({
        source: openCard.view.state.doc.toString(),
        sourcePath: task.sourcePath,
        workspaceRoot: wsRoot,
        os: deps.platform.os,
      }),
    )
    return true
  }

  // Path B: closed file -> Rust hash-checked atomic write-back.
  try {
    const res = await deps.platform.toggleMarkdownTask(
      task.sourcePath,
      task.line,
      task.checked,
      task.rawLineHash,
    )
    const wsRoot = getWorkspaceIndexRoot()
    if (res.conflict) {
      deps.notify('warning', t('calendar.taskConflict'))
      if (wsRoot) void refreshWorkspaceIndexFile(wsRoot, task.sourcePath, deps.platform)
      return false
    }
    if (wsRoot) {
      await refreshWorkspaceIndexFile(wsRoot, task.sourcePath, deps.platform)
    }
    return res.updated
  } catch (e) {
    deps.notify(
      'error',
      t('calendar.taskToggleError', { error: e instanceof Error ? e.message : String(e) }),
    )
    return false
  }
}
