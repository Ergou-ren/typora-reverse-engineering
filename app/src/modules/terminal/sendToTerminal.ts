// Pure, DOM-free 4A safest-policy preparation for sending Markdown code blocks
// to a local PTY terminal (ADR 0010 §2.4, Issue #164).
//
// Hard security redline:
// - NEVER append `\r` or `\n` to auto-execute single-line or multi-line code.
// - Multi-line code ALWAYS requires an in-app confirmation dialog and is wrapped
//   in Bracketed Paste (`\x1b[200~...\x1b[201~`) after fixed-point sanitization
//   of embedded paste-escape sequences (`\x1b[201~` / `\x1b[200~` / C1 variants).

export const BRACKETED_PASTE_START = '\u001b[200~'
export const BRACKETED_PASTE_END = '\u001b[201~'

const PASTE_MARKER_RE = new RegExp(`(?:${String.fromCharCode(0x1b)}\\[|\\u009b)20[01]~`, 'g')

export interface MultiLinePreview {
  lineCount: number
  previewLines: string[]
  truncatedLines: number
}

export type TerminalSendPlan =
  | { kind: 'empty' }
  | {
      kind: 'single'
      /** Single-line payload guaranteed free of trailing `\r`/`\n` and paste markers. */
      payload: string
      lineCount: 1
    }
  | {
      kind: 'multi'
      /** Sanitized multi-line text (normalized `\n`, no trailing newline). */
      rawText: string
      /** Bracketed Paste payload (`\x1b[200~...\x1b[201~`), never auto-executed. */
      payload: string
      lineCount: number
      previewLines: string[]
      truncatedLines: number
    }

export interface PreviewOptions {
  maxLines?: number
  maxLineChars?: number
}

/**
 * Repeatedly strips Bracketed Paste start/end escape sequences (7-bit CSI and
 * 8-bit C1 CSI) until a fixed point so nested obfuscations such as
 * `\x1b[20\x1b[201~1~` cannot reassemble into a valid escape marker, and strips
 * raw carriage returns (`\r`).
 */
export function sanitizeForBracketedPaste(text: string): string {
  let prev = text.replace(/\r\n/g, '\n').replace(/\r/g, '')
  while (true) {
    const next = prev.replace(PASTE_MARKER_RE, '')
    if (next === prev) return next
    prev = next
  }
}

/**
 * Wraps `text` in Bracketed Paste markers after stripping any embedded paste
 * escape sequences. Never appends a trailing newline or carriage return.
 */
export function encodeBracketedPaste(text: string): string {
  const sanitized = sanitizeForBracketedPaste(text)
  return `${BRACKETED_PASTE_START}${sanitized}${BRACKETED_PASTE_END}`
}

/**
 * Builds bounded preview lines and total/truncated counts for the multi-line
 * confirmation dialog.
 */
export function formatMultiLinePreview(
  normalizedText: string,
  opts: PreviewOptions = {},
): MultiLinePreview {
  const maxLines = Math.max(1, Math.trunc(opts.maxLines ?? 6))
  const maxLineChars = Math.max(8, Math.trunc(opts.maxLineChars ?? 120))
  const lines = normalizedText.split('\n')
  const previewLines = lines.slice(0, maxLines).map((line) => {
    if (line.length <= maxLineChars) return line
    return `${line.slice(0, maxLineChars - 1)}…`
  })
  return {
    lineCount: lines.length,
    previewLines,
    truncatedLines: Math.max(0, lines.length - maxLines),
  }
}

/**
 * Prepares Markdown code block text for safe 4A terminal insertion:
 * - Normalizes `\r\n` / `\r` to `\n` and trims leading/trailing empty lines so
 *   trailing newlines can never trigger accidental Enter execution.
 * - Rejects empty/whitespace-only blocks (`kind: 'empty'`).
 * - Single-line commands return `kind: 'single'` without any trailing `\r`/`\n`.
 * - Multi-line blocks return `kind: 'multi'` with confirmation preview metadata
 *   and a sanitized Bracketed Paste payload.
 */
export function prepareTerminalSend(
  rawCode: string,
  previewOpts?: PreviewOptions,
): TerminalSendPlan {
  const normalized = rawCode.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const lines = normalized.split('\n')

  let first = 0
  while (first < lines.length && lines[first].trim().length === 0) {
    first++
  }
  if (first >= lines.length) {
    return { kind: 'empty' }
  }

  let last = lines.length - 1
  while (last > first && lines[last].trim().length === 0) {
    last--
  }

  const trimmed = lines.slice(first, last + 1).join('\n')
  const cleaned = sanitizeForBracketedPaste(trimmed)
  if (cleaned.trim().length === 0) {
    return { kind: 'empty' }
  }

  if (!cleaned.includes('\n')) {
    return {
      kind: 'single',
      payload: cleaned,
      lineCount: 1,
    }
  }

  const preview = formatMultiLinePreview(cleaned, previewOpts)
  return {
    kind: 'multi',
    rawText: cleaned,
    payload: encodeBracketedPaste(cleaned),
    lineCount: preview.lineCount,
    previewLines: preview.previewLines,
    truncatedLines: preview.truncatedLines,
  }
}
