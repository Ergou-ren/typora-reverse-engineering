// O(1) Markdown miniature preview extractor for restored Shelf cards (Issue #282).
// Pure module (zero DOM dependencies): reads strictly via `doc.line(n)` within
// hard line and character caps — never calls `doc.toString()` or walks full docs.

export const MAX_PREVIEW_SCAN_LINES = 28
export const MAX_PREVIEW_CHARS = 1400
export const MAX_PREVIEW_BLOCKS = 12
const MAX_CODE_LINES = 5
const MAX_TABLE_ROWS = 3
const MAX_TABLE_COLS = 4
const MAX_LINE_CHARS = 240
const MAX_PARAGRAPH_CHARS = 220
const MAX_QUOTE_CHARS = 180
const LOOKBACK_FENCE_LINES = 8
const BACKTRACK_EMPTY_LINES = 10

export interface PreviewLineDoc {
  readonly lines: number
  line(n: number): { readonly text: string }
}

export type PreviewInlineSegment =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong'; text: string }
  | { kind: 'em'; text: string }
  | { kind: 'strike'; text: string }
  | { kind: 'link'; text: string }

export type PreviewBlock =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; segments: PreviewInlineSegment[] }
  | { kind: 'paragraph'; segments: PreviewInlineSegment[] }
  | { kind: 'quote'; segments: PreviewInlineSegment[] }
  | { kind: 'code'; lang: string; lines: string[]; truncated: boolean }
  | { kind: 'list'; ordered: boolean; marker: string; segments: PreviewInlineSegment[] }
  | { kind: 'task'; checked: boolean; segments: PreviewInlineSegment[] }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'hr' }

export interface ExtractPreviewOptions {
  /** 1-based line number to start extracting near (e.g. restored `scrollTopLine`). */
  startLine?: number
  /** Maximum number of `doc.line(n)` reads allowed. Defaults to 28. */
  maxLines?: number
  /** Maximum cumulative characters read from `doc`. Defaults to 1400. */
  maxChars?: number
  /** Maximum number of structured blocks emitted. Defaults to 12. */
  maxBlocks?: number
}

interface FenceInfo {
  char: '`' | '~'
  len: number
  lang: string
}

function clipText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text
  return `${text.slice(0, maxLen - 1).trimEnd()}…`
}

function pushSegment(out: PreviewInlineSegment[], seg: PreviewInlineSegment): void {
  if (!seg.text) return
  if (seg.kind === 'text' && out.length > 0 && out[out.length - 1].kind === 'text') {
    out[out.length - 1] = { kind: 'text', text: out[out.length - 1].text + seg.text }
    return
  }
  out.push(seg)
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch)
}

/**
 * Lightweight, linear-time inline Markdown parser.
 * Strips raw formatting markers (`**`, `*`, `~~`, `` ` ``, `[text](url)`,
 * `![alt](url)`, `[[wiki]]`) into structured segments for safe React rendering.
 */
export function parseInlineSegments(raw: string): PreviewInlineSegment[] {
  const input = clipText(raw.trim(), MAX_PARAGRAPH_CHARS)
  if (!input) return []
  const out: PreviewInlineSegment[] = []
  let i = 0
  const n = input.length

  while (i < n) {
    const ch = input[i]

    // Backslash escape for Markdown punctuation
    if (ch === '\\' && i + 1 < n && /[\\`*_{}[\]()#+\-.!~|>]/.test(input[i + 1])) {
      pushSegment(out, { kind: 'text', text: input[i + 1] })
      i += 2
      continue
    }

    // Inline code `...`
    if (ch === '`') {
      let tickLen = 1
      while (i + tickLen < n && input[i + tickLen] === '`') tickLen++
      const closer = '`'.repeat(tickLen)
      const end = input.indexOf(closer, i + tickLen)
      if (end > i + tickLen) {
        const inner = input.slice(i + tickLen, end).trim()
        if (inner) pushSegment(out, { kind: 'code', text: inner })
        i = end + tickLen
        continue
      }
    }

    // Image ![alt](url)
    if (ch === '!' && input[i + 1] === '[') {
      const closeBracket = input.indexOf(']', i + 2)
      if (closeBracket > i + 1 && input[closeBracket + 1] === '(') {
        const closeParen = input.indexOf(')', closeBracket + 2)
        if (closeParen > closeBracket + 1) {
          const alt = input.slice(i + 2, closeBracket).trim()
          if (alt) pushSegment(out, { kind: 'text', text: alt })
          i = closeParen + 1
          continue
        }
      }
    }

    // Wikilink [[target|alias]] or [[target]]
    if (ch === '[' && input[i + 1] === '[') {
      const closeWiki = input.indexOf(']]', i + 2)
      if (closeWiki > i + 2) {
        const body = input.slice(i + 2, closeWiki)
        const pipe = body.indexOf('|')
        const label = (pipe >= 0 ? body.slice(pipe + 1) : body).trim()
        if (label) pushSegment(out, { kind: 'link', text: label })
        i = closeWiki + 2
        continue
      }
    }

    // Standard link [label](url)
    if (ch === '[') {
      const closeBracket = input.indexOf(']', i + 1)
      if (closeBracket > i + 1 && input[closeBracket + 1] === '(') {
        const closeParen = input.indexOf(')', closeBracket + 2)
        if (closeParen > closeBracket + 1) {
          const label = stripInlineMarkdown(input.slice(i + 1, closeBracket))
          if (label) pushSegment(out, { kind: 'link', text: label })
          i = closeParen + 1
          continue
        }
      }
    }

    // Bold + Italic ***text*** or ___text___
    if ((ch === '*' || ch === '_') && input[i + 1] === ch && input[i + 2] === ch) {
      const delim = ch.repeat(3)
      const end = input.indexOf(delim, i + 3)
      if (end > i + 3) {
        const inner = stripInlineMarkdown(input.slice(i + 3, end))
        if (inner) pushSegment(out, { kind: 'strong', text: inner })
        i = end + 3
        continue
      }
    }

    // Bold **text** or __text__ (word-boundary safe for __)
    if ((ch === '*' || ch === '_') && input[i + 1] === ch) {
      const validStart = ch === '*' || !isWordChar(input[i - 1])
      if (validStart) {
        const delim = ch + ch
        const end = input.indexOf(delim, i + 2)
        if (end > i + 2 && (ch === '*' || !isWordChar(input[end + 2]))) {
          const inner = stripInlineMarkdown(input.slice(i + 2, end))
          if (inner) pushSegment(out, { kind: 'strong', text: inner })
          i = end + 2
          continue
        }
      }
    }

    // Strikethrough ~~text~~
    if (ch === '~' && input[i + 1] === '~') {
      const end = input.indexOf('~~', i + 2)
      if (end > i + 2) {
        const inner = stripInlineMarkdown(input.slice(i + 2, end))
        if (inner) pushSegment(out, { kind: 'strike', text: inner })
        i = end + 2
        continue
      }
    }

    // Highlight ==text==
    if (ch === '=' && input[i + 1] === '=') {
      const end = input.indexOf('==', i + 2)
      if (end > i + 2) {
        const inner = stripInlineMarkdown(input.slice(i + 2, end))
        if (inner) pushSegment(out, { kind: 'strong', text: inner })
        i = end + 2
        continue
      }
    }

    // Italic *text* or _text_ (word-boundary safe for _)
    if (ch === '*' || ch === '_') {
      const validStart = ch === '*' || !isWordChar(input[i - 1])
      const nextCh = input[i + 1]
      if (validStart && nextCh && nextCh !== ' ' && nextCh !== '\t' && nextCh !== ch) {
        const end = input.indexOf(ch, i + 1)
        if (
          end > i + 1 &&
          input[end - 1] !== ' ' &&
          input[end - 1] !== '\t' &&
          (ch === '*' || !isWordChar(input[end + 1]))
        ) {
          const inner = stripInlineMarkdown(input.slice(i + 1, end))
          if (inner) pushSegment(out, { kind: 'em', text: inner })
          i = end + 1
          continue
        }
      }
    }

    pushSegment(out, { kind: 'text', text: ch })
    i++
  }

  return out
}

export function stripInlineMarkdown(raw: string): string {
  return parseInlineSegments(raw)
    .map((s) => s.text)
    .join('')
}

function matchFenceOpen(line: string): FenceInfo | null {
  const tick = /^ {0,3}(`{3,})[ \t]*([^`]*)$/.exec(line)
  if (tick) {
    const lang = tick[2].trim().split(/\s+/)[0] ?? ''
    return { char: '`', len: tick[1].length, lang }
  }
  const tilde = /^ {0,3}(~{3,})[ \t]*(.*)$/.exec(line)
  if (tilde) {
    const lang = tilde[2].trim().split(/\s+/)[0] ?? ''
    return { char: '~', len: tilde[1].length, lang }
  }
  return null
}

function isFenceClose(line: string, fence: FenceInfo): boolean {
  const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
  return m !== null && m[1][0] === fence.char && m[1].length >= fence.len
}

function isBareFence(line: string): boolean {
  return /^ {0,3}(`{3,}|~{3,})[ \t]*$/.test(line)
}

function isHorizontalRule(line: string): boolean {
  return /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line)
}

function matchHeading(line: string): { level: 1 | 2 | 3 | 4 | 5 | 6; text: string } | null {
  const m = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/.exec(line)
  if (!m) return null
  const text = (m[2] ?? '').replace(/[ \t]+#+[ \t]*$/, '').trim()
  if (!text) return null
  return { level: m[1].length as 1 | 2 | 3 | 4 | 5 | 6, text }
}

function matchQuote(line: string): string | null {
  const m = /^ {0,3}>+[ \t]?(.*)$/.exec(line)
  return m ? m[1] : null
}

function matchTask(line: string): { checked: boolean; text: string } | null {
  const m = /^ {0,3}[-*+][ \t]+\[([ xX])\][ \t]+(.*)$/.exec(line)
  if (!m) return null
  return { checked: m[1].toLowerCase() === 'x', text: m[2] }
}

function matchList(line: string): { ordered: boolean; marker: string; text: string } | null {
  const ul = /^ {0,3}[-*+][ \t]+(.*)$/.exec(line)
  if (ul) return { ordered: false, marker: '•', text: ul[1] }
  const ol = /^ {0,3}(\d{1,3}[.)])[ \t]+(.*)$/.exec(line)
  if (ol) return { ordered: true, marker: ol[1], text: ol[2] }
  return null
}

function isTableSeparator(line: string): boolean {
  return (
    /^\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)+\|?[ \t]*$/.test(line) ||
    /^\|[ \t]*:?-{2,}:?[ \t]*\|[ \t]*$/.test(line)
  )
}

function splitTableCells(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1)
  const cells: string[] = []
  let current = ''
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      current += '|'
      i++
      continue
    }
    if (trimmed[i] === '|') {
      cells.push(stripInlineMarkdown(current.trim()))
      current = ''
      continue
    }
    current += trimmed[i]
  }
  cells.push(stripInlineMarkdown(current.trim()))
  return cells.slice(0, MAX_TABLE_COLS)
}

function isYamlFrontmatterLine(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed) return true
  if (trimmed.startsWith('#')) return true
  if (/^[A-Za-z0-9_.-]+[ \t]*:/.test(trimmed)) return true
  if (/^[ \t]+/.test(line)) return true
  if (/^-[ \t]+/.test(trimmed)) return true
  return false
}

function looksLikeBlockStarter(line: string): boolean {
  return (
    matchHeading(line) !== null ||
    matchFenceOpen(line) !== null ||
    matchQuote(line) !== null ||
    matchTask(line) !== null ||
    matchList(line) !== null ||
    isHorizontalRule(line)
  )
}

/**
 * Extracts bounded structured preview blocks from a CodeMirror-like line doc.
 * Reads at most `maxLines` lines (default 28) and `maxChars` characters (default 1400).
 * Returns `[]` for empty / whitespace-only / frontmatter-only documents.
 */
export function extractMarkdownPreviewBlocks(
  doc: PreviewLineDoc | null | undefined,
  opts: ExtractPreviewOptions = {},
): PreviewBlock[] {
  if (!doc || doc.lines <= 0) return []

  const maxLines = Math.max(1, opts.maxLines ?? MAX_PREVIEW_SCAN_LINES)
  const maxChars = Math.max(64, opts.maxChars ?? MAX_PREVIEW_CHARS)
  const maxBlocks = Math.max(1, opts.maxBlocks ?? MAX_PREVIEW_BLOCKS)

  const cache = new Map<number, string>()
  let linesRead = 0
  let charsRead = 0

  const readLine = (lineNum: number): string | null => {
    if (lineNum < 1 || lineNum > doc.lines) return null
    const cached = cache.get(lineNum)
    if (cached !== undefined) return cached
    if (linesRead >= maxLines || charsRead >= maxChars) return null
    const raw = doc.line(lineNum).text
    linesRead++
    charsRead += raw.length + 1
    cache.set(lineNum, raw)
    return raw
  }

  const rawStart = opts.startLine ?? 1
  const clampedStart = Math.min(Math.max(1, Math.floor(rawStart)), doc.lines)

  const scanFrom = (startCursor: number, allowFrontmatter: boolean): PreviewBlock[] => {
    let cursor = startCursor
    let activeFence: FenceInfo | null = null

    // 1. Skip leading YAML frontmatter when starting at line 1
    if (allowFrontmatter && cursor === 1) {
      const first = readLine(1)
      if (first !== null && /^---[ \t]*$/.test(first)) {
        let validYaml = true
        let sawYamlKey = false
        let closingLine: number | null = null
        let probe = 2
        while (probe <= doc.lines) {
          const line = readLine(probe)
          if (line === null) break
          if (/^(?:---|\.\.\.)[ \t]*$/.test(line)) {
            closingLine = probe
            break
          }
          if (/^[A-Za-z0-9_.-]+[ \t]*:/.test(line.trim())) {
            sawYamlKey = true
          }
          if (!isYamlFrontmatterLine(line)) {
            validYaml = false
            break
          }
          probe++
        }
        if (validYaml && closingLine !== null) {
          cursor = closingLine + 1
        } else if (validYaml && closingLine === null && sawYamlKey) {
          // Document consists solely of unclosed/large YAML frontmatter within budget
          return []
        }
      }
    }

    // 2. When restoring mid-document (`scrollTopLine > 1`), peek back a small
    // bounded window to see if `startCursor` sits inside a language-tagged fence.
    if (startCursor > 1) {
      const minLookback = Math.max(1, startCursor - LOOKBACK_FENCE_LINES)
      for (let back = startCursor - 1; back >= minLookback; back--) {
        const line = readLine(back)
        if (line === null) break
        const fence = matchFenceOpen(line)
        if (fence) {
          if (fence.lang) activeFence = fence
          break
        }
      }
    }

    const blocks: PreviewBlock[] = []
    let sawExplicitMarkdownBlock = false
    let leadingPlainLines: string[] = []
    let canConvertLeadingToCode = startCursor > 1 && activeFence === null

    while (cursor <= doc.lines && blocks.length < maxBlocks) {
      // If we started inside a fenced code block (from lookback), consume until close
      if (activeFence) {
        const codeLines: string[] = []
        let truncated = false
        let closed = false
        while (cursor <= doc.lines) {
          const line = readLine(cursor)
          if (line === null) {
            truncated = true
            break
          }
          cursor++
          if (isFenceClose(line, activeFence)) {
            closed = true
            break
          }
          if (codeLines.length < MAX_CODE_LINES) {
            codeLines.push(clipText(line, MAX_LINE_CHARS))
          } else {
            truncated = true
          }
        }
        if (!closed) truncated = true
        if (codeLines.length > 0 || activeFence.lang) {
          blocks.push({
            kind: 'code',
            lang: activeFence.lang,
            lines: codeLines,
            truncated,
          })
        }
        activeFence = null
        sawExplicitMarkdownBlock = true
        canConvertLeadingToCode = false
        continue
      }

      const line = readLine(cursor)
      if (line === null) break

      if (line.trim() === '') {
        cursor++
        continue
      }

      // Handle bare closing fence encountered when `startCursor > 1` landed
      // inside an untagged fenced code block whose opening fence was far above.
      if (
        canConvertLeadingToCode &&
        !sawExplicitMarkdownBlock &&
        isBareFence(line) &&
        leadingPlainLines.length > 0
      ) {
        const nextLine = readLine(cursor + 1)
        const nextNonBlank =
          nextLine !== null && nextLine.trim() === '' ? readLine(cursor + 2) : nextLine
        const looksLikeClosingFence =
          nextNonBlank === null ||
          nextNonBlank.trim() === '' ||
          looksLikeBlockStarter(nextNonBlank) ||
          nextNonBlank.includes('|')
        if (looksLikeClosingFence) {
          const codeLines = leadingPlainLines
            .slice(0, MAX_CODE_LINES)
            .map((l) => clipText(l, MAX_LINE_CHARS))
          blocks.length = 0
          blocks.push({
            kind: 'code',
            lang: '',
            lines: codeLines,
            truncated: leadingPlainLines.length > MAX_CODE_LINES,
          })
          leadingPlainLines = []
          canConvertLeadingToCode = false
          sawExplicitMarkdownBlock = true
          cursor++
          continue
        }
      }

      // Fenced code block (``` or ~~~)
      const fence = matchFenceOpen(line)
      if (fence) {
        sawExplicitMarkdownBlock = true
        canConvertLeadingToCode = false
        cursor++
        const codeLines: string[] = []
        let truncated = false
        let closed = false
        while (cursor <= doc.lines) {
          const codeLine = readLine(cursor)
          if (codeLine === null) {
            truncated = true
            break
          }
          cursor++
          if (isFenceClose(codeLine, fence)) {
            closed = true
            break
          }
          if (codeLines.length < MAX_CODE_LINES) {
            codeLines.push(clipText(codeLine, MAX_LINE_CHARS))
          } else {
            truncated = true
          }
        }
        if (!closed) truncated = true
        blocks.push({
          kind: 'code',
          lang: fence.lang,
          lines: codeLines,
          truncated,
        })
        continue
      }

      // Heading H1–H6
      const heading = matchHeading(line)
      if (heading) {
        sawExplicitMarkdownBlock = true
        canConvertLeadingToCode = false
        const segments = parseInlineSegments(heading.text)
        if (segments.length > 0) {
          blocks.push({ kind: 'heading', level: heading.level, segments })
        }
        cursor++
        continue
      }

      // Horizontal rule
      if (isHorizontalRule(line)) {
        sawExplicitMarkdownBlock = true
        canConvertLeadingToCode = false
        blocks.push({ kind: 'hr' })
        cursor++
        continue
      }

      // Blockquote (merge consecutive quote lines)
      const quoteFirst = matchQuote(line)
      if (quoteFirst !== null) {
        sawExplicitMarkdownBlock = true
        canConvertLeadingToCode = false
        const parts: string[] = []
        if (quoteFirst.trim()) parts.push(quoteFirst.trim())
        cursor++
        while (cursor <= doc.lines) {
          const next = readLine(cursor)
          if (next === null) break
          const q = matchQuote(next)
          if (q === null) break
          cursor++
          if (q.trim()) parts.push(q.trim())
        }
        const joined = clipText(parts.join(' '), MAX_QUOTE_CHARS)
        const segments = parseInlineSegments(joined)
        if (segments.length > 0) {
          blocks.push({ kind: 'quote', segments })
        }
        continue
      }

      // Task list item
      const task = matchTask(line)
      if (task) {
        sawExplicitMarkdownBlock = true
        canConvertLeadingToCode = false
        const segments = parseInlineSegments(task.text)
        if (segments.length > 0) {
          blocks.push({ kind: 'task', checked: task.checked, segments })
        }
        cursor++
        continue
      }

      // Ordered / unordered list item
      const list = matchList(line)
      if (list) {
        sawExplicitMarkdownBlock = true
        canConvertLeadingToCode = false
        const segments = parseInlineSegments(list.text)
        if (segments.length > 0) {
          blocks.push({
            kind: 'list',
            ordered: list.ordered,
            marker: list.marker,
            segments,
          })
        }
        cursor++
        continue
      }

      // Markdown table (header row + separator row + up to MAX_TABLE_ROWS body rows)
      if (line.includes('|')) {
        const sep = readLine(cursor + 1)
        if (sep !== null && isTableSeparator(sep)) {
          sawExplicitMarkdownBlock = true
          canConvertLeadingToCode = false
          const headers = splitTableCells(line)
          cursor += 2
          const rows: string[][] = []
          while (cursor <= doc.lines && rows.length < MAX_TABLE_ROWS) {
            const rowLine = readLine(cursor)
            if (rowLine === null || rowLine.trim() === '' || !rowLine.includes('|')) break
            if (looksLikeBlockStarter(rowLine)) break
            rows.push(splitTableCells(rowLine))
            cursor++
          }
          // Skip extra table rows within remaining budget only if we hit MAX_TABLE_ROWS
          while (cursor <= doc.lines) {
            const skipLine = readLine(cursor)
            if (skipLine === null || skipLine.trim() === '' || !skipLine.includes('|')) break
            if (looksLikeBlockStarter(skipLine)) break
            cursor++
          }
          if (headers.some((h) => h.length > 0)) {
            blocks.push({ kind: 'table', headers, rows })
          }
          continue
        }
      }

      // Paragraph: merge consecutive plain lines
      const paraLines: string[] = [line.trim()]
      if (canConvertLeadingToCode) leadingPlainLines.push(line)
      cursor++
      while (cursor <= doc.lines) {
        const next = readLine(cursor)
        if (next === null || next.trim() === '') break
        if (looksLikeBlockStarter(next)) break
        if (next.includes('|')) {
          const maybeSep = readLine(cursor + 1)
          if (maybeSep !== null && isTableSeparator(maybeSep)) break
        }
        paraLines.push(next.trim())
        if (canConvertLeadingToCode) leadingPlainLines.push(next)
        cursor++
        if (paraLines.join(' ').length >= MAX_PARAGRAPH_CHARS) break
      }
      const segments = parseInlineSegments(paraLines.join(' '))
      if (segments.length > 0) {
        blocks.push({ kind: 'paragraph', segments })
      }
    }

    return blocks
  }

  const initialBlocks = scanFrom(clampedStart, clampedStart === 1)
  if (initialBlocks.length > 0 || clampedStart <= 1) {
    return initialBlocks
  }

  // Near-EOF graceful fallback: if `scrollTopLine` landed on trailing blank lines,
  // step back a bounded window (still sharing the exact same O(1) read budget).
  const fallbackStart = Math.max(1, clampedStart - BACKTRACK_EMPTY_LINES)
  return scanFrom(fallbackStart, fallbackStart === 1)
}
