// Dual-path safe task toggle & quick-add write-back (ADR 0017 §2.3, Issue #179):
// - Path 1 (open MarkdownCard on stage or shelf): exact single-character CM6
//   transaction (`[ ]` <-> `[x]`) entering the card's native ⌘Z undo stack.
//   Never bypasses the unsaved editor buffer to write disk directly.
// - Path 2 (closed file): Rust `toggle_markdown_task` with path grant + SHA-256
//   line-hash guard; on conflict notifies with a warning and refreshes the index.

import type { EditorView } from '@codemirror/view'
import { t } from '../../i18n'
import type { MdTaskItem, Platform } from '../../platform/types'
import { getSettings } from '../../settings/store'
import { normalizePath } from '../../shell/cardManager'
import { scheduleWorkspaceFilesRefresh } from '../../shell/workspaceFiles'
import type { NotifyFn } from '../../shell/uiStore'
import {
  formatLocalDate,
  formatQuickAddTask,
  parseTaskLine,
  resolveQuickAddTargets,
} from './taskModel'

export interface OpenMarkdownCardLike {
  path(): string | null
  view: EditorView
  dirty?(): boolean
}

export type ToggleTaskOutcome =
  | {
      ok: true
      path: 'editor' | 'disk'
      checked: boolean
      newLineHash?: string
    }
  | {
      ok: false
      conflict: boolean
      reason: string
    }

export interface ToggleTaskDeps {
  platform: Platform
  findOpenCard: (path: string) => OpenMarkdownCardLike | null
  workspaceRoot: string | null
  notify: NotifyFn
  onOpenCardMutated?: (card: OpenMarkdownCardLike) => void
  onIndexMutated?: (path?: string) => void
}

export interface QuickAddTaskDeps extends ToggleTaskDeps {
  today?: string
  /** Pass `null` to omit default date when the user did not type one; defaults to `today`. */
  defaultDate?: string | null
}

export interface QuickAddTaskOutcome {
  ok: boolean
  path?: string
  line?: number
  reason?: string
}

/**
 * Path 1: Dispatches a single-character `[ ]` <-> `[x]` replacement on `view`
 * at 1-based `line`, natively entering CM6's undo stack (`⌘Z`).
 * Refuses to mutate if the line is no longer a matching task item.
 */
export function toggleTaskInEditorView(
  view: EditorView,
  line: number,
  expectedChecked: boolean,
): ToggleTaskOutcome {
  const doc = view.state.doc
  if (!Number.isInteger(line) || line < 1 || line > doc.lines) {
    return { ok: false, conflict: true, reason: 'line_out_of_range' }
  }
  const lineObj = doc.line(line)
  const parsed = parseTaskLine(lineObj.text)
  if (!parsed) {
    return { ok: false, conflict: true, reason: 'not_a_task_line' }
  }
  if (parsed.checked !== expectedChecked) {
    return { ok: false, conflict: true, reason: 'checked_state_mismatch' }
  }
  const from = lineObj.from + parsed.checkboxOffset
  const to = from + 1
  const nextChecked = !expectedChecked
  view.dispatch({
    changes: { from, to, insert: nextChecked ? 'x' : ' ' },
  })
  return { ok: true, path: 'editor', checked: nextChecked }
}

/**
 * Dual-path safe toggle for any workspace task item.
 */
export async function toggleWorkspaceTask(
  task: MdTaskItem,
  deps: ToggleTaskDeps,
): Promise<ToggleTaskOutcome> {
  const openCard = deps.findOpenCard(task.sourcePath)
  if (openCard) {
    const res = toggleTaskInEditorView(openCard.view, task.line, task.checked)
    if (!res.ok) {
      deps.notify('warning', t('tasks.toggleConflict'))
      deps.onOpenCardMutated?.(openCard)
      return res
    }
    deps.onOpenCardMutated?.(openCard)
    return res
  }

  try {
    const res = await deps.platform.toggleMarkdownTask(
      task.sourcePath,
      task.line,
      task.checked,
      task.rawLineHash,
    )
    if (res.conflict || !res.updated) {
      deps.notify('warning', t('tasks.toggleConflict'))
      if (deps.workspaceRoot) {
        await deps.platform.mdIndexRefreshFile(deps.workspaceRoot, task.sourcePath).catch(() => {})
      }
      deps.onIndexMutated?.(task.sourcePath)
      return {
        ok: false,
        conflict: true,
        reason: res.conflictReason ?? 'conflict',
      }
    }
    deps.onIndexMutated?.(task.sourcePath)
    return {
      ok: true,
      path: 'disk',
      checked: res.checked,
      newLineHash: res.newLineHash,
    }
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e)
    deps.notify('warning', t('tasks.toggleFailed', { error: reason }))
    if (deps.workspaceRoot) {
      await deps.platform.mdIndexRefreshFile(deps.workspaceRoot, task.sourcePath).catch(() => {})
    }
    deps.onIndexMutated?.(task.sourcePath)
    return { ok: false, conflict: false, reason }
  }
}

function appendLineToEditorView(view: EditorView, taskLine: string): number {
  const doc = view.state.doc
  const len = doc.length
  const prefix = len === 0 || doc.sliceString(len - 1, len) === '\n' ? '' : '\n'
  const insert = `${prefix}${taskLine}\n`
  view.dispatch({
    changes: { from: len, to: len, insert },
  })
  // The appended task sits on the line before the trailing newline.
  return Math.max(1, view.state.doc.lines - 1)
}

function appendLineToText(existing: string, taskLine: string): { next: string; line: number } {
  const eol = existing.includes('\r\n') ? '\r\n' : '\n'
  if (existing.length === 0) {
    return { next: `${taskLine}${eol}`, line: 1 }
  }
  const endsWithNewline = existing.endsWith('\n')
  const sep = endsWithNewline ? '' : eol
  const next = `${existing}${sep}${taskLine}${eol}`
  const line = next.split('\n').length - 1
  return { next, line }
}

async function tryAppendToTarget(
  targetPath: string,
  initialContent: string,
  taskLine: string,
  deps: QuickAddTaskDeps,
): Promise<QuickAddTaskOutcome> {
  const normalized = normalizePath(targetPath, deps.platform.os)
  const openCard = deps.findOpenCard(normalized)
  if (openCard) {
    const line = appendLineToEditorView(openCard.view, taskLine)
    deps.onOpenCardMutated?.(openCard)
    return { ok: true, path: normalized, line }
  }

  let granted = false
  try {
    granted = await deps.platform.isPathGranted(normalized)
  } catch {
    granted = false
  }
  if (!granted) {
    return { ok: false, reason: 'unauthorized' }
  }

  let existing: string | null = null
  try {
    existing = await deps.platform.readTextFile(normalized)
  } catch {
    existing = null
  }

  let nextText: string
  let line: number
  if (existing !== null) {
    const appended = appendLineToText(existing, taskLine)
    nextText = appended.next
    line = appended.line
  } else {
    nextText = `${initialContent}${taskLine}\n`
    line = nextText.split('\n').length - 1
  }

  try {
    await deps.platform.writeTextFile(normalized, nextText)
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) }
  }

  scheduleWorkspaceFilesRefresh()
  if (deps.workspaceRoot) {
    await deps.platform.mdIndexRefreshFile(deps.workspaceRoot, normalized).catch(() => {})
  }
  deps.onIndexMutated?.(normalized)
  return { ok: true, path: normalized, line }
}

/**
 * Quick-adds a task line (defaulting to `📅 YYYY-MM-DD`) to today's daily note
 * or, if the daily-notes subfolder does not yet exist, safely falls back to
 * `<workspaceRoot>/Tasks.md` inside the authorized workspace directory.
 */
export async function quickAddWorkspaceTask(
  rawInput: string,
  deps: QuickAddTaskDeps,
): Promise<QuickAddTaskOutcome> {
  const today = deps.today ?? formatLocalDate()
  const defaultDate = deps.defaultDate === undefined ? today : deps.defaultDate
  const formatted = formatQuickAddTask(rawInput, defaultDate)
  if (!formatted) return { ok: false, reason: 'empty' }

  if (!deps.workspaceRoot) {
    deps.notify('warning', t('tasks.quickAddNoWorkspace'))
    return { ok: false, reason: 'no_workspace' }
  }

  const settings = getSettings()
  const targets = resolveQuickAddTargets(
    deps.workspaceRoot,
    today,
    settings['dailyNotes.folder'],
    settings['dailyNotes.format'],
  )

  const dailyAttempt = await tryAppendToTarget(
    targets.dailyPath,
    targets.dailyInitialContent,
    formatted.line,
    deps,
  )
  if (dailyAttempt.ok) return dailyAttempt

  // If the daily note lives in a subfolder that hasn't been created yet, fall
  // back to the authorized workspace root inbox (`Tasks.md`).
  if (targets.dailyPath !== targets.inboxPath) {
    const inboxAttempt = await tryAppendToTarget(
      targets.inboxPath,
      targets.inboxInitialContent,
      formatted.line,
      deps,
    )
    if (inboxAttempt.ok) return inboxAttempt
    deps.notify('error', t('tasks.quickAddFailed', { error: inboxAttempt.reason ?? 'unknown' }))
    return inboxAttempt
  }

  deps.notify('error', t('tasks.quickAddFailed', { error: dailyAttempt.reason ?? 'unknown' }))
  return dailyAttempt
}
