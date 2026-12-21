// Pure, DOM-free ANSI/OSC stripping and dynamic Markdown fenced code block
// formatting for terminal-to-Markdown insertion (ADR 0010 §2.4, Issue #164).

// Build control-character regexes dynamically to stay clean under oxlint
// `no-control-regex` while preserving exact ECMA-48 matching semantics.
const ESC = '\u001b'
const BEL = '\u0007'
const C1_CSI = '\u009b'
const C1_ST = '\u009c'
const C1_OSC = '\u009d'

// OSC sequences (e.g. OSC 8 hyperlinks, OSC 0/2 window title) terminated by BEL, ESC \, or C1 ST.
const OSC_RE = new RegExp(
  `(?:${ESC}\\]|${C1_OSC})[^${BEL}${ESC}${C1_ST}]*(?:${BEL}|${ESC}\\\\|${C1_ST})`,
  'g',
)

// DCS / SOS / PM / APC string sequences terminated by ESC \, BEL, or C1 ST.
const STRING_SEQ_RE = new RegExp(
  `${ESC}[PX^_][^${BEL}${ESC}${C1_ST}]*(?:${ESC}\\\\|${BEL}|${C1_ST})`,
  'g',
)

// ECMA-48 CSI sequences (7-bit ESC [ or 8-bit C1 CSI): parameter bytes 0x30-0x3F,
// intermediate bytes 0x20-0x2F, final byte 0x40-0x7E.
const CSI_RE = new RegExp(`(?:${ESC}\\[|${C1_CSI})[0-?]*[ -/]*[@-~]`, 'g')

// 2- and 3-byte ESC sequences (character set designation, save/restore cursor, keypad mode).
const ESC_SHORT_RE = new RegExp(`${ESC}(?:[()*+][0-9A-Za-z]|[@-Z\\\\\\-_]|[=>78])`, 'g')

// Remaining C0/C1 control characters and isolated CR (strictly preserves \n and \t).
const STRAY_CTRL_RE = new RegExp(
  `[${String.fromCharCode(0x00)}-${String.fromCharCode(0x08)}${String.fromCharCode(0x0b)}-${String.fromCharCode(0x1f)}${String.fromCharCode(0x7f)}-${String.fromCharCode(0x9f)}]`,
  'g',
)

/**
 * Strips ANSI CSI, SGR color, OSC (hyperlinks/titles), DCS/APC, and stray
 * control sequences from terminal output while preserving UTF-8 text, tabs,
 * and normalized `\n` line breaks.
 */
export function stripAnsi(text: string): string {
  return text
    .replace(OSC_RE, '')
    .replace(STRING_SEQ_RE, '')
    .replace(CSI_RE, '')
    .replace(ESC_SHORT_RE, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '')
    .replace(STRAY_CTRL_RE, '')
}

/**
 * Computes the minimal safe CommonMark backtick fence that cannot be closed
 * prematurely by any contiguous backtick run inside `text` (at least 3 ticks).
 */
export function computeSafeFence(text: string): string {
  let maxTicks = 0
  const matches = text.match(/`+/g)
  if (matches) {
    for (const run of matches) {
      if (run.length > maxTicks) maxTicks = run.length
    }
  }
  return '`'.repeat(Math.max(3, maxTicks + 1))
}

/**
 * Cleans selected terminal output (strips ANSI/OSC/control chars, normalizes
 * CRLF, trims leading/trailing empty lines while preserving indentation) and
 * wraps it in a dynamically-sized backtick fenced code block.
 *
 * Returns `null` when the cleaned selection contains no non-whitespace content.
 */
export function formatTerminalOutputBlock(rawSelection: string): string | null {
  const cleaned = stripAnsi(rawSelection)
  const lines = cleaned.split('\n')

  let first = 0
  while (first < lines.length && lines[first].trim().length === 0) {
    first++
  }
  if (first >= lines.length) return null

  let last = lines.length - 1
  while (last > first && lines[last].trim().length === 0) {
    last--
  }

  const body = lines.slice(first, last + 1).join('\n')
  const fence = computeSafeFence(body)
  return `${fence}\n${body}\n${fence}`
}
