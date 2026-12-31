// Pure, DOM-free diagnostic context extractor for Terminal & SSH cards (Issue #339).
// Priority:
//   1. Non-empty active selection (ANSI/OSC stripped)
//   2. Up to the last 40 non-empty logical lines from xterm.js active buffer
// Truncation always preserves the tail so the latest traceback / exit error is never lost.

import { t } from '../../i18n'
import type { AgentContextAttachment } from '../../shell/agentHandoff'
import { stripAnsi } from './ansiStrip'

/** Minimal xterm.js buffer line surface (real IBufferLine satisfies this structurally). */
export interface TerminalBufferLineLike {
  readonly isWrapped?: boolean
  translateToString(trimRight?: boolean): string
}

/** Minimal xterm.js active buffer surface (real IBuffer satisfies this structurally). */
export interface TerminalBufferLike {
  readonly length: number
  getLine(y: number): TerminalBufferLineLike | undefined
}

export interface TerminalDiagnosticInput {
  selection?: string | null
  buffer?: TerminalBufferLike | null
  sessionKind: 'local' | 'ssh'
  cwd?: string | null
  sshTarget?: string | null
  shellName?: string | null
  title?: string | null
  workspaceRoot?: string | null
  exitCode?: number | null
  exited?: boolean
  /** Maximum non-empty lines extracted from the active buffer when no selection is present. */
  maxLines?: number
  /** Maximum character budget for the cleaned diagnostic snippet (<= 8000; default matches agentHandoff ceiling). */
  maxChars?: number
  /** When true, only extract from the active selection and never fall back to the buffer. */
  selectionOnly?: boolean
}

export interface TerminalDiagnosticPayload {
  source: 'selection' | 'buffer'
  attachment: AgentContextAttachment
  prompt: string
  snippet: string
  locationLabel: string
  truncated: boolean
}

export const DEFAULT_DIAGNOSTIC_MAX_LINES = 40
/** Matches agentHandoff MAX_EXCERPT_CHARS (4000, strictly <= 8000) so tail-clamping
 * preserves the latest error lines instead of letting downstream front-slicing drop them. */
export const DEFAULT_DIAGNOSTIC_MAX_CHARS = 4000
const TRUNCATED_PREFIX = '… (earlier terminal output truncated)\n'

function normalizeTextLines(raw: string): string[] {
  const cleaned = stripAnsi(raw)
  const lines = cleaned.split('\n').map((line) => line.replace(/[ \t]+$/g, ''))
  let first = 0
  while (first < lines.length && lines[first].trim().length === 0) first++
  if (first >= lines.length) return []
  let last = lines.length - 1
  while (last > first && lines[last].trim().length === 0) last--

  // Collapse runs of multiple blank lines into a single blank line for concise context.
  const out: string[] = []
  let prevBlank = false
  for (let i = first; i <= last; i++) {
    const isBlank = lines[i].trim().length === 0
    if (isBlank) {
      if (!prevBlank) out.push('')
      prevBlank = true
    } else {
      out.push(lines[i])
      prevBlank = false
    }
  }
  return out
}

/**
 * Extracts up to `maxLines` recent non-empty logical lines from an xterm.js active
 * buffer, joining soft-wrapped physical rows (`isWrapped`) and skipping trailing blank
 * viewport rows.
 */
export function extractTerminalBufferTail(
  buffer: TerminalBufferLike | null | undefined,
  maxLines: number = DEFAULT_DIAGNOSTIC_MAX_LINES,
): string | null {
  if (!buffer || buffer.length <= 0 || maxLines <= 0) return null

  const collectedReversed: string[] = []
  let nonEmptyCount = 0
  let started = false
  let prevWasBlank = false
  let y = buffer.length - 1

  while (y >= 0 && nonEmptyCount < maxLines) {
    // Reconstruct one logical line ending at physical row `y` by walking upward across wrapped rows.
    const partsReversed: string[] = []
    let cursor = y
    let isEndOfLogical = true
    while (cursor >= 0) {
      const line = buffer.getLine(cursor)
      if (!line) break
      partsReversed.push(line.translateToString(isEndOfLogical))
      isEndOfLogical = false
      if (!line.isWrapped) break
      cursor--
    }
    y = cursor - 1

    if (partsReversed.length === 0) continue
    partsReversed.reverse()
    const logical = stripAnsi(partsReversed.join('')).replace(/[ \t]+$/g, '')
    const isBlank = logical.trim().length === 0

    if (!started) {
      if (isBlank) continue
      started = true
    }

    if (isBlank) {
      if (!prevWasBlank) {
        collectedReversed.push('')
        prevWasBlank = true
      }
    } else {
      collectedReversed.push(logical)
      prevWasBlank = false
      nonEmptyCount++
    }
  }

  if (nonEmptyCount === 0) return null

  // Remove any leading blank line (which sits at the end of collectedReversed).
  while (collectedReversed.length > 0 && collectedReversed[collectedReversed.length - 1] === '') {
    collectedReversed.pop()
  }

  collectedReversed.reverse()
  return collectedReversed.join('\n')
}

/**
 * Clamps diagnostic text to `maxChars`, always preserving the tail (most recent output)
 * and attempting to snap the cut point to a line boundary when possible.
 */
export function clampTerminalTail(
  text: string,
  maxChars: number = DEFAULT_DIAGNOSTIC_MAX_CHARS,
): { text: string; truncated: boolean } {
  if (maxChars <= 0) return { text: '', truncated: text.length > 0 }
  if (text.length <= maxChars) return { text, truncated: false }

  if (maxChars <= TRUNCATED_PREFIX.length + 16) {
    return { text: text.slice(text.length - maxChars), truncated: true }
  }

  const budget = maxChars - TRUNCATED_PREFIX.length
  let tail = text.slice(text.length - budget)
  // Prefer starting cleanly on a full line if a newline appears within the first 25% of the tail.
  const firstNl = tail.indexOf('\n')
  if (firstNl >= 0 && firstNl < Math.floor(budget * 0.25) && firstNl < tail.length - 1) {
    tail = tail.slice(firstNl + 1)
  }
  return { text: `${TRUNCATED_PREFIX}${tail}`, truncated: true }
}

/**
 * Formats a clean, single-line location metadata label for the terminal attachment:
 * - SSH: `SSH · <target>` (+ optional ` · exit <code>`)
 * - Local: `Terminal · <shell> · <workspace-relative cwd or path>` (+ optional ` · exit <code>`)
 */
export function formatTerminalDiagnosticLocation(opts: {
  sessionKind: 'local' | 'ssh'
  cwd?: string | null
  sshTarget?: string | null
  shellName?: string | null
  title?: string | null
  workspaceRoot?: string | null
  exitCode?: number | null
  exited?: boolean
}): string {
  const cleanSingleLine = (val: string | null | undefined): string =>
    (val ?? '').replace(/[\r\n]+/g, ' ').trim()

  const exitSuffix =
    opts.exited && typeof opts.exitCode === 'number' && Number.isFinite(opts.exitCode)
      ? ` · exit ${opts.exitCode}`
      : ''

  if (opts.sessionKind === 'ssh') {
    const target = cleanSingleLine(opts.sshTarget) || cleanSingleLine(opts.title) || 'remote'
    return `SSH · ${target}${exitSuffix}`
  }

  const shell = cleanSingleLine(opts.shellName)
  const rawCwd = cleanSingleLine(opts.cwd)
  let cwdDisplay = ''
  if (rawCwd) {
    const normCwd = rawCwd.replace(/\\/g, '/').replace(/\/+$/, '') || '/'
    const rawRoot = cleanSingleLine(opts.workspaceRoot)
    const normRoot = rawRoot ? rawRoot.replace(/\\/g, '/').replace(/\/+$/, '') : ''
    if (normRoot && normCwd === normRoot) {
      cwdDisplay = '.'
    } else if (normRoot && normCwd.startsWith(`${normRoot}/`)) {
      cwdDisplay = normCwd.slice(normRoot.length + 1)
    } else {
      cwdDisplay = normCwd
    }
  }

  const parts = ['Terminal']
  if (shell) parts.push(shell)
  if (cwdDisplay) parts.push(cwdDisplay)
  else if (!shell) {
    const title = cleanSingleLine(opts.title)
    if (title) parts.push(title)
  }
  return `${parts.join(' · ')}${exitSuffix}`
}

/**
 * Extracts structured diagnostic context from a Terminal or SSH card for `sendToAgent`.
 * Returns `null` when both selection and recent buffer output are empty.
 */
export function extractTerminalDiagnosticContext(
  input: TerminalDiagnosticInput,
): TerminalDiagnosticPayload | null {
  const maxLines = input.maxLines ?? DEFAULT_DIAGNOSTIC_MAX_LINES
  const maxChars = input.maxChars ?? DEFAULT_DIAGNOSTIC_MAX_CHARS

  let source: 'selection' | 'buffer' | null = null
  let rawBody: string | null = null

  if (input.selection) {
    const selLines = normalizeTextLines(input.selection)
    if (selLines.length > 0) {
      source = 'selection'
      rawBody = selLines.join('\n')
    }
  }

  if (!rawBody && !input.selectionOnly) {
    const tail = extractTerminalBufferTail(input.buffer, maxLines)
    if (tail) {
      source = 'buffer'
      rawBody = tail
    }
  }

  if (!rawBody || !source) return null

  const { text: snippet, truncated } = clampTerminalTail(rawBody, maxChars)
  if (!snippet.trim()) return null

  const locationLabel = formatTerminalDiagnosticLocation(input)
  const attachment: AgentContextAttachment = {
    kind: 'terminal',
    relPath: null,
    absPath: null,
    excerpt: snippet,
    label: locationLabel,
  }

  const prompt =
    input.sessionKind === 'ssh'
      ? t('agent.prompt.diagnoseSshTerminal')
      : source === 'selection'
        ? t('agent.prompt.diagnoseTerminalSelection')
        : t('agent.prompt.diagnoseTerminal')

  return {
    source,
    attachment,
    prompt,
    snippet,
    locationLabel,
    truncated,
  }
}
