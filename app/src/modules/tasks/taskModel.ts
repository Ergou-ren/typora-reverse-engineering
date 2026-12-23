// Pure task date parsing, Markdown task scanning, grouping/sorting, and
// quick-add formatting (ADR 0017 §2.3 Decision 3A, Issue #179).
// Zero DOM, React, or platform imports — testable in Node and aligned 1:1
// with Rust `app/src-tauri/src/metadata/md_index.rs`.

import type { MdTaskItem } from '../../platform/types'
import { isValidDailyNotesFolder, type DailyNotesFormat } from '../../settings/store'

export type TaskDateSyntax = 'emoji' | 'at'
export type TaskDateUrgency = 'overdue' | 'today' | 'upcoming'
export type TaskGroupKey = 'overdue' | 'today' | 'upcoming' | 'nodate' | 'completed'

export interface TaskDateMatch {
  date: string
  /** UTF-16 start offset inside the scanned text. */
  from: number
  /** UTF-16 end offset (exclusive) inside the scanned text. */
  to: number
  syntax: TaskDateSyntax
}

export interface ParsedTaskLine {
  checked: boolean
  /** UTF-16 offset of the inner checkbox character (` `, `x`, or `X`) in the raw line. */
  checkboxOffset: number
  /** UTF-16 offset where the task body begins after `[ ] ` / `[x] `. */
  bodyStart: number
  text: string
  dueDate: string | null
  /** Date match with offsets relative to the full raw line (or null if none). */
  dateMatch: TaskDateMatch | null
}

export interface GroupedTasks {
  overdue: MdTaskItem[]
  today: MdTaskItem[]
  upcoming: MdTaskItem[]
  nodate: MdTaskItem[]
  completed: MdTaskItem[]
}

export interface WidgetTaskSelection {
  items: MdTaskItem[]
  openCount: number
  completedCount: number
}

export interface QuickAddFormattedTask {
  line: string
  text: string
  dueDate: string | null
}

const CALENDAR_EMOJI = '📅'
const VARIATION_SELECTOR_16 = '\uFE0F'

function isAsciiDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39
}

function isAsciiWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d || code === 0x0c
}

function isAsciiAlnum(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a)
  )
}

/** Strict Gregorian calendar validation matching Rust `is_valid_calendar_date`. */
export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 1900 ||
    year > 2999 ||
    month < 1 ||
    month > 12 ||
    day < 1
  ) {
    return false
  }
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  let maxDay = 31
  if (month === 4 || month === 6 || month === 9 || month === 11) maxDay = 30
  else if (month === 2) maxDay = isLeap ? 29 : 28
  return day <= maxDay
}

/** Parses a leading `YYYY-MM-DD` (exact 10 chars) and validates real calendar dates. */
export function parseYyyyMmDd(s: string, offset = 0): string | null {
  if (offset + 10 > s.length) return null
  if (
    !isAsciiDigit(s.charCodeAt(offset)) ||
    !isAsciiDigit(s.charCodeAt(offset + 1)) ||
    !isAsciiDigit(s.charCodeAt(offset + 2)) ||
    !isAsciiDigit(s.charCodeAt(offset + 3)) ||
    s.charCodeAt(offset + 4) !== 0x2d ||
    !isAsciiDigit(s.charCodeAt(offset + 5)) ||
    !isAsciiDigit(s.charCodeAt(offset + 6)) ||
    s.charCodeAt(offset + 7) !== 0x2d ||
    !isAsciiDigit(s.charCodeAt(offset + 8)) ||
    !isAsciiDigit(s.charCodeAt(offset + 9))
  ) {
    return null
  }
  const year = Number(s.slice(offset, offset + 4))
  const month = Number(s.slice(offset + 5, offset + 7))
  const day = Number(s.slice(offset + 8, offset + 10))
  if (!isValidCalendarDate(year, month, day)) return null
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** Local calendar date formatted as `YYYY-MM-DD`. */
export function formatLocalDate(d: Date = new Date()): string {
  const y = String(d.getFullYear()).padStart(4, '0')
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** Computes UTF-16 `[start, end)` spans occupied by inline backtick code or `$...$` math. */
export function computeInlineExcludedRanges(line: string): Array<[number, number]> {
  const len = line.length
  const ranges: Array<[number, number]> = []
  let i = 0

  while (i < len) {
    const ch = line.charCodeAt(i)
    if (ch === 0x60 /* ` */) {
      const start = i
      while (i < len && line.charCodeAt(i) === 0x60) i += 1
      const tickLen = i - start
      let j = i
      let found = -1
      while (j < len) {
        if (line.charCodeAt(j) === 0x60) {
          const closeStart = j
          while (j < len && line.charCodeAt(j) === 0x60) j += 1
          if (j - closeStart === tickLen) {
            found = j
            break
          }
        } else {
          j += 1
        }
      }
      if (found >= 0) {
        ranges.push([start, found])
        i = found
      }
    } else if (ch === 0x24 /* $ */) {
      const escaped = i > 0 && line.charCodeAt(i - 1) === 0x5c
      if (
        !escaped &&
        i + 1 < len &&
        line.charCodeAt(i + 1) !== 0x24 &&
        !isAsciiWhitespace(line.charCodeAt(i + 1))
      ) {
        const start = i
        let j = i + 1
        let found = -1
        while (j < len) {
          if (
            line.charCodeAt(j) === 0x24 &&
            line.charCodeAt(j - 1) !== 0x5c &&
            !isAsciiWhitespace(line.charCodeAt(j - 1)) &&
            (j + 1 >= len || !isAsciiDigit(line.charCodeAt(j + 1)))
          ) {
            found = j + 1
            break
          }
          j += 1
        }
        if (found >= 0) {
          ranges.push([start, found])
          i = found
          continue
        }
      }
      i += 1
    } else {
      i += 1
    }
  }

  return ranges
}

function inExcluded(pos: number, ranges: readonly [number, number][]): boolean {
  for (const [s, e] of ranges) {
    if (pos >= s && pos < e) return true
  }
  return false
}

/**
 * Extracts the first valid task due date (`📅 YYYY-MM-DD` or `@YYYY-MM-DD`)
 * outside inline code/math spans. Mirrors Rust `extract_task_due_date` 1:1.
 */
export function extractTaskDueDate(body: string): TaskDateMatch | null {
  const excluded = computeInlineExcludedRanges(body)
  const emojiLen = CALENDAR_EMOJI.length
  let i = 0

  while (i < body.length) {
    if (inExcluded(i, excluded)) {
      i += 1
      continue
    }
    if (body.startsWith(CALENDAR_EMOJI, i)) {
      let pos = i + emojiLen
      if (body.startsWith(VARIATION_SELECTOR_16, pos)) {
        pos += VARIATION_SELECTOR_16.length
      }
      if (body.charCodeAt(pos) === 0x20) {
        pos += 1
      }
      const date = parseYyyyMmDd(body, pos)
      if (date) {
        const after = pos + 10
        if (after >= body.length || !isAsciiDigit(body.charCodeAt(after))) {
          return { date, from: i, to: after, syntax: 'emoji' }
        }
      }
      i += emojiLen
      continue
    }
    if (body.charCodeAt(i) === 0x40 /* @ */) {
      const prevOk = i === 0 || isAsciiWhitespace(body.charCodeAt(i - 1))
      if (prevOk) {
        const pos = i + 1
        const date = parseYyyyMmDd(body, pos)
        if (date) {
          const after = pos + 10
          const nextOk =
            after >= body.length ||
            (!isAsciiAlnum(body.charCodeAt(after)) && body.charCodeAt(after) !== 0x2d)
          if (nextOk) {
            return { date, from: i, to: after, syntax: 'at' }
          }
        }
      }
    }
    i += 1
  }

  return null
}

/** Parses one raw Markdown line as a GFM task item, or returns null. */
export function parseTaskLine(rawLine: string): ParsedTaskLine | null {
  const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
  let i = 0
  if (line.startsWith('\uFEFF')) i += 1
  while (i < line.length && (line.charCodeAt(i) === 0x20 || line.charCodeAt(i) === 0x09)) {
    i += 1
  }
  if (i >= line.length) return null

  const ch = line.charCodeAt(i)
  if (ch === 0x2d /* - */ || ch === 0x2a /* * */ || ch === 0x2b /* + */) {
    i += 1
  } else if (isAsciiDigit(ch)) {
    const startDigits = i
    while (i < line.length && isAsciiDigit(line.charCodeAt(i)) && i - startDigits < 9) {
      i += 1
    }
    if (
      i < line.length &&
      (line.charCodeAt(i) === 0x2e /* . */ || line.charCodeAt(i) === 0x29) /* ) */
    ) {
      i += 1
    } else {
      return null
    }
  } else {
    return null
  }

  const spaceStart = i
  while (i < line.length && (line.charCodeAt(i) === 0x20 || line.charCodeAt(i) === 0x09)) {
    i += 1
  }
  if (i === spaceStart || i + 3 > line.length) return null
  if (line.charCodeAt(i) !== 0x5b /* [ */ || line.charCodeAt(i + 2) !== 0x5d /* ] */) return null

  const mark = line.charCodeAt(i + 1)
  let checked: boolean
  if (mark === 0x20) checked = false
  else if (mark === 0x78 || mark === 0x58) checked = true
  else return null

  const checkboxOffset = i + 1
  const afterBracket = i + 3
  if (
    afterBracket < line.length &&
    line.charCodeAt(afterBracket) !== 0x20 &&
    line.charCodeAt(afterBracket) !== 0x09
  ) {
    return null
  }

  let bodyStart = afterBracket
  while (
    bodyStart < line.length &&
    (line.charCodeAt(bodyStart) === 0x20 || line.charCodeAt(bodyStart) === 0x09)
  ) {
    bodyStart += 1
  }

  const body = line.slice(bodyStart)
  const text = body.trim()
  const match = extractTaskDueDate(body)
  const dateMatch: TaskDateMatch | null = match
    ? {
        ...match,
        from: bodyStart + match.from,
        to: bodyStart + match.to,
      }
    : null

  return {
    checked,
    checkboxOffset,
    bodyStart,
    text,
    dueDate: match ? match.date : null,
    dateMatch,
  }
}

function isListItemStart(trimmedStart: string): boolean {
  if (
    trimmedStart.length >= 2 &&
    (trimmedStart[0] === '-' || trimmedStart[0] === '*' || trimmedStart[0] === '+') &&
    (trimmedStart[1] === ' ' || trimmedStart[1] === '\t')
  ) {
    return true
  }
  let i = 0
  while (i < trimmedStart.length && isAsciiDigit(trimmedStart.charCodeAt(i)) && i < 9) i += 1
  return (
    i > 0 &&
    i + 1 < trimmedStart.length &&
    (trimmedStart[i] === '.' || trimmedStart[i] === ')') &&
    (trimmedStart[i + 1] === ' ' || trimmedStart[i + 1] === '\t')
  )
}

function leadingIndentColumns(line: string): number {
  let cols = 0
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i)
    if (c === 0x20) cols += 1
    else if (c === 0x09) cols += 4 - (cols % 4)
    else break
  }
  return cols
}

const HTML_RAW_BLOCK_TAGS = new Set(['script', 'pre', 'style', 'textarea'])
const HTML_BLOCK_TAGS = new Set([
  'address',
  'article',
  'aside',
  'base',
  'basefont',
  'blockquote',
  'body',
  'caption',
  'center',
  'col',
  'colgroup',
  'dd',
  'details',
  'dialog',
  'dir',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'frame',
  'frameset',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'head',
  'header',
  'hr',
  'html',
  'iframe',
  'legend',
  'li',
  'link',
  'main',
  'menu',
  'menuitem',
  'nav',
  'noframes',
  'ol',
  'optgroup',
  'option',
  'p',
  'param',
  'search',
  'section',
  'summary',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'title',
  'tr',
  'track',
  'ul',
])

/**
 * Extracts all GFM tasks from Markdown source, skipping fenced code blocks,
 * indented code blocks, `$$` math blocks, and HTML blocks (mirrors Rust
 * `parse_markdown_doc` task extraction for live open-card overlays).
 */
export function extractTasksFromMarkdown(
  source: string,
  sourcePath: string,
  sourceTitle: string,
): MdTaskItem[] {
  const lines = source.split('\n')
  const tasks: MdTaskItem[] = []
  let fenceChar: '`' | '~' | null = null
  let fenceLen = 0
  let inBlockMath = false
  let htmlEndTag: string | null = null
  let inHtmlComment = false
  let inHtmlBlockUntilBlank = false
  let prevBlankOrStart = true
  let inListContext = false

  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx].endsWith('\r') ? lines[idx].slice(0, -1) : lines[idx]
    const trimmed = raw.trim()
    const trimmedStart = raw.replace(/^[ \t]+/, '')
    const indentCols = leadingIndentColumns(raw)

    // 1. Inside fenced code block
    if (fenceChar !== null) {
      if (indentCols < 4 && trimmedStart.startsWith(fenceChar.repeat(fenceLen))) {
        let restIdx = fenceLen
        while (restIdx < trimmedStart.length && trimmedStart[restIdx] === fenceChar) restIdx += 1
        if (trimmedStart.slice(restIdx).trim() === '') {
          fenceChar = null
          fenceLen = 0
        }
      }
      prevBlankOrStart = false
      continue
    }

    // 2. Inside $$ block math
    if (inBlockMath) {
      if (trimmed.startsWith('$$')) {
        inBlockMath = false
      }
      prevBlankOrStart = false
      continue
    }

    // 3. Inside HTML comment or raw HTML block
    if (inHtmlComment) {
      if (raw.includes('-->')) inHtmlComment = false
      prevBlankOrStart = false
      continue
    }
    if (htmlEndTag !== null) {
      if (raw.toLowerCase().includes(htmlEndTag)) htmlEndTag = null
      prevBlankOrStart = false
      continue
    }
    if (inHtmlBlockUntilBlank) {
      if (trimmed === '') {
        inHtmlBlockUntilBlank = false
        prevBlankOrStart = true
        inListContext = false
      }
      continue
    }

    if (trimmed === '') {
      prevBlankOrStart = true
      continue
    }

    // Check opening fenced code (0–3 spaces)
    if (indentCols < 4 && (trimmedStart.startsWith('```') || trimmedStart.startsWith('~~~'))) {
      const ch = trimmedStart[0] as '`' | '~'
      let run = 0
      while (run < trimmedStart.length && trimmedStart[run] === ch) run += 1
      const info = trimmedStart.slice(run)
      if (ch === '~' || !info.includes('`')) {
        fenceChar = ch
        fenceLen = run
        prevBlankOrStart = false
        inListContext = false
        continue
      }
    }

    // Check opening $$ block math
    if (indentCols < 4 && trimmedStart.startsWith('$$')) {
      const after = trimmedStart.slice(2)
      if (!after.includes('$$')) {
        inBlockMath = true
      }
      prevBlankOrStart = false
      inListContext = false
      continue
    }

    // Check HTML blocks (0–3 spaces)
    if (indentCols < 4 && trimmedStart.startsWith('<')) {
      if (trimmedStart.startsWith('<!--')) {
        if (!trimmedStart.includes('-->')) inHtmlComment = true
        prevBlankOrStart = false
        inListContext = false
        continue
      }
      const tagMatch = /^<\/?([a-zA-Z][a-zA-Z0-9-]*)(?:[\s/>]|$)/.exec(trimmedStart)
      if (tagMatch) {
        const tag = tagMatch[1].toLowerCase()
        if (HTML_RAW_BLOCK_TAGS.has(tag)) {
          const endMarker = `</${tag}>`
          if (!raw.toLowerCase().includes(endMarker)) htmlEndTag = endMarker
          prevBlankOrStart = false
          inListContext = false
          continue
        }
        if (HTML_BLOCK_TAGS.has(tag)) {
          inHtmlBlockUntilBlank = true
          prevBlankOrStart = false
          inListContext = false
          continue
        }
      }
    }

    // Indented code block: >= 4 spaces when not continuing a list item
    if (indentCols >= 4 && !inListContext && prevBlankOrStart) {
      continue
    }

    const parsed = parseTaskLine(raw)
    if (parsed) {
      tasks.push({
        sourcePath,
        sourceTitle,
        line: idx + 1,
        checked: parsed.checked,
        text: parsed.text,
        dueDate: parsed.dueDate,
        rawLineHash: '',
      })
      inListContext = true
      prevBlankOrStart = false
      continue
    }

    if (isListItemStart(trimmedStart)) {
      inListContext = true
    } else if (indentCols < 2) {
      inListContext = false
    }
    prevBlankOrStart = false
  }

  return tasks
}

/** Classifies a valid `YYYY-MM-DD` due date relative to `today` (`YYYY-MM-DD`). */
export function classifyTaskDate(dueDate: string, today: string): TaskDateUrgency {
  if (dueDate < today) return 'overdue'
  if (dueDate === today) return 'today'
  return 'upcoming'
}

/** Classifies a task into one of the 5 canonical groups. */
export function classifyTaskGroup(
  task: Pick<MdTaskItem, 'checked' | 'dueDate'>,
  today: string,
): TaskGroupKey {
  if (task.checked) return 'completed'
  if (!task.dueDate) return 'nodate'
  return classifyTaskDate(task.dueDate, today)
}

function compareTaskLocation(a: MdTaskItem, b: MdTaskItem): number {
  const p = a.sourcePath.localeCompare(b.sourcePath)
  if (p !== 0) return p
  return a.line - b.line
}

function compareDatedAsc(a: MdTaskItem, b: MdTaskItem): number {
  const da = a.dueDate ?? ''
  const db = b.dueDate ?? ''
  if (da !== db) return da < db ? -1 : 1
  return compareTaskLocation(a, b)
}

function compareCompleted(a: MdTaskItem, b: MdTaskItem): number {
  if (a.dueDate && !b.dueDate) return -1
  if (!a.dueDate && b.dueDate) return 1
  if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) {
    return a.dueDate > b.dueDate ? -1 : 1
  }
  return compareTaskLocation(a, b)
}

/**
 * Stably groups and sorts tasks:
 * overdue (date asc) -> today -> upcoming (date asc) -> nodate -> completed.
 */
export function groupAndSortTasks(
  tasks: readonly MdTaskItem[],
  today: string = formatLocalDate(),
): GroupedTasks {
  const grouped: GroupedTasks = {
    overdue: [],
    today: [],
    upcoming: [],
    nodate: [],
    completed: [],
  }
  for (const task of tasks) {
    grouped[classifyTaskGroup(task, today)].push(task)
  }
  grouped.overdue.sort(compareDatedAsc)
  grouped.today.sort(compareTaskLocation)
  grouped.upcoming.sort(compareDatedAsc)
  grouped.nodate.sort(compareTaskLocation)
  grouped.completed.sort(compareCompleted)
  return grouped
}

/**
 * Selects up to `maxItems` (default 6) incomplete tasks for the sidebar widget,
 * prioritizing overdue -> today -> upcoming -> nodate.
 */
export function selectWidgetTasks(
  tasks: readonly MdTaskItem[],
  today: string = formatLocalDate(),
  maxItems = 6,
): WidgetTaskSelection {
  const grouped = groupAndSortTasks(tasks, today)
  const openOrdered = [...grouped.overdue, ...grouped.today, ...grouped.upcoming, ...grouped.nodate]
  return {
    items: openOrdered.slice(0, Math.max(0, maxItems)),
    openCount: openOrdered.length,
    completedCount: grouped.completed.length,
  }
}

/**
 * Removes the first recognized date marker from display text so UI rows can
 * render a clean semantic badge separately without duplicating the raw token.
 */
export function stripTaskDateForDisplay(text: string): string {
  const match = extractTaskDueDate(text)
  if (!match) return text
  const before = text.slice(0, match.from).trimEnd()
  const after = text.slice(match.to).trimStart()
  const joined = before && after ? `${before} ${after}` : before || after
  return joined.length > 0 ? joined : text
}

/**
 * Formats user quick-add input into a canonical GFM task line.
 * - Normalizes `@YYYY-MM-DD` to `📅 YYYY-MM-DD`.
 * - Preserves existing `📅 YYYY-MM-DD`.
 * - When no date is typed and `defaultDate` is non-null, appends `📅 ${defaultDate}`.
 */
export function formatQuickAddTask(
  rawInput: string,
  defaultDate: string | null = formatLocalDate(),
): QuickAddFormattedTask | null {
  let body = rawInput.trim()
  if (!body) return null
  // Strip optional leading GFM task prefix if the user typed `- [ ] ...`
  body = body.replace(/^(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s+/, '').trim()
  if (!body) return null

  const match = extractTaskDueDate(body)
  if (match) {
    if (match.syntax === 'at') {
      const before = body.slice(0, match.from)
      const after = body.slice(match.to)
      body = `${before}${CALENDAR_EMOJI} ${match.date}${after}`.replace(/\s{2,}/g, ' ').trim()
    }
    return {
      line: `- [ ] ${body}`,
      text: body,
      dueDate: match.date,
    }
  }

  if (defaultDate && parseYyyyMmDd(defaultDate)) {
    const text = `${body} ${CALENDAR_EMOJI} ${defaultDate}`
    return {
      line: `- [ ] ${text}`,
      text,
      dueDate: defaultDate,
    }
  }

  return {
    line: `- [ ] ${body}`,
    text: body,
    dueDate: null,
  }
}

/** Resolves the daily-note target path and fallback inbox path inside a workspace. */
export function resolveQuickAddTargets(
  workspaceRoot: string,
  today: string,
  dailyNotesFolder: string,
  dailyNotesFormat: DailyNotesFormat,
): {
  dailyPath: string
  dailyInitialContent: string
  inboxPath: string
  inboxInitialContent: string
} {
  const root = workspaceRoot.replace(/\/+$/, '')
  const folder = isValidDailyNotesFolder(dailyNotesFolder) ? dailyNotesFolder : 'daily'
  const [year, month] = today.split('-')
  let relFile: string
  if (dailyNotesFormat === 'YYYY/MM/YYYY-MM-DD') {
    relFile = `${year}/${month}/${today}.md`
  } else if (dailyNotesFormat === 'YYYY/YYYY-MM-DD') {
    relFile = `${year}/${today}.md`
  } else {
    relFile = `${today}.md`
  }
  const dailyPath = folder ? `${root}/${folder}/${relFile}` : `${root}/${relFile}`
  return {
    dailyPath,
    dailyInitialContent: `# ${today}\n\n`,
    inboxPath: `${root}/Tasks.md`,
    inboxInitialContent: '# Tasks\n\n',
  }
}
