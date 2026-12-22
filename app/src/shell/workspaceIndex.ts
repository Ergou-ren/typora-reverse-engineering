// Shared workspace Markdown index + 500ms Live Overlay merge layer (ADR 0017 §2.2, Issue #178).
//
// Combines Rust SQLite v5 derived index results (`md_index_files`, `md_links`,
// `md_tasks`) with an in-memory Live Overlay for open dirty Markdown cards.
// Live Overlay updates are strictly debounced (500ms idle) — never called per
// keystroke — to honor ADR 0001 §6. When a card is saved, reloaded, undone back
// to saved, or closed, its overlay entry is cleared and SQLite takes over.
//
// Consumers: BacklinksPanel (#178), Tasks widget/card (#179), Calendar (#180).

import { platform as defaultPlatform } from '../platform'
import type {
  MdBacklinkItem,
  MdDateTaskCount,
  MdIndexedFileInfo,
  MdIndexSyncStats,
  MdTaskItem,
  MdTasksFilter,
  MdTasksQueryResult,
  Platform,
  PlatformOS,
} from '../platform/types'
import { normalizeWindowsVerbatimPath } from '../platform/windowsPath'
import { getWorkspaceFiles } from './workspaceFiles'

export const LIVE_OVERLAY_DEBOUNCE_MS = 500
const MAX_CONTEXT_CHARS = 240

export interface LiveOverlayLink {
  line: number
  col: number
  targetRaw: string
  heading: string
  alias: string
  kind: 'wikilink' | 'markdown'
  context: string
}

export interface LiveOverlayTask {
  line: number
  checked: boolean
  text: string
  dueDate: string | null
  /** Empty for in-memory live overlays because open cards toggle via CM6 transactions,
   * never via the closed-file Rust hash-checked `toggle_markdown_task` command. */
  rawLineHash: string
}

export interface LiveDocSnapshot {
  sourcePath: string
  relPath: string | null
  title: string
  headings: string[]
  links: LiveOverlayLink[]
  tasks: LiveOverlayTask[]
  updatedAt: number
}

export interface BacklinkQueryOptions {
  /** Whether to include intra-document self-links (e.g. `[[#Heading]]`). Defaults to `false`. */
  includeSelf?: boolean
}

// ---------- Path normalization & catalog helpers (mirrors Rust md_index.rs) ----------

export function isMarkdownPath(path: string): boolean {
  const lower = path.toLowerCase()
  return lower.endsWith('.md') || lower.endsWith('.markdown')
}

export function isIndexableWorkspaceRelPath(relPosix: string): boolean {
  if (!relPosix) return false
  for (const seg of relPosix.split('/')) {
    if (!seg || seg.startsWith('.') || seg === 'node_modules') return false
  }
  return true
}

function isWindowsDriveRoot(s: string): boolean {
  return s.length === 3 && /^[a-zA-Z]:\/$/.test(s)
}

/** Canonical storage key matching Rust `md_index::normalize_path_key`. */
export function normalizePathKey(raw: string): string {
  const stripped = normalizeWindowsVerbatimPath(raw)
  const unified = stripped.replace(/\\/g, '/')
  if (unified.length > 1 && !isWindowsDriveRoot(unified)) {
    return unified.replace(/\/+$/, '') || '/'
  }
  return unified
}

/** Map key for matching `sourcePath` across SQLite rows and Live Overlay entries. */
export function pathOverlayKey(raw: string, os: PlatformOS = currentOs): string {
  const key = normalizePathKey(raw)
  return os === 'windows' ? key.toLowerCase() : key
}

export function relativePosixPath(
  workspaceRoot: string,
  filePath: string,
  os: PlatformOS = currentOs,
): string | null {
  const ws = normalizePathKey(workspaceRoot).replace(/\/+$/, '')
  const fp = normalizePathKey(filePath)
  if (fp === ws) return ''
  const prefix = `${ws}/`
  if (fp.startsWith(prefix)) return fp.slice(prefix.length)
  if (os === 'windows') {
    const wsLower = ws.toLowerCase()
    const fpLower = fp.toLowerCase()
    if (fpLower === wsLower) return ''
    const prefixLower = `${wsLower}/`
    if (fpLower.startsWith(prefixLower)) return fp.slice(prefixLower.length)
  }
  return null
}

export function stripMarkdownExt(path: string): string {
  const lower = path.toLowerCase()
  if (lower.endsWith('.markdown')) return path.slice(0, -'.markdown'.length)
  if (lower.endsWith('.md')) return path.slice(0, -'.md'.length)
  return path
}

export function normalizeRelNoExt(rel: string): string {
  const unified = rel.replace(/\\/g, '/')
  const trimmed = unified
    .trim()
    .replace(/^\.\//, '')
    .replace(/^\/+|\/+$/g, '')
  return stripMarkdownExt(trimmed).toLowerCase()
}

export function normalizeBasenameNoExt(rel: string): string {
  const unified = rel.replace(/\\/g, '/')
  const trimmed = unified.trim().replace(/\/+$/, '')
  const idx = trimmed.lastIndexOf('/')
  const base = idx >= 0 ? trimmed.slice(idx + 1) : trimmed
  return stripMarkdownExt(base).toLowerCase()
}

function parentDirPosix(rel: string): string {
  const idx = rel.lastIndexOf('/')
  return idx >= 0 ? rel.slice(0, idx) : ''
}

function resolveRelativePosix(baseDir: string, target: string): string | null {
  const combined = baseDir ? `${baseDir}/${target}` : target
  const stack: string[] = []
  for (const seg of combined.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (stack.length === 0) return null
      stack.pop()
      continue
    }
    stack.push(seg)
  }
  return stack.length === 0 ? null : stack.join('/')
}

export class WorkspaceCatalog {
  private readonly relNormSet = new Set<string>()
  private readonly byBasename = new Map<string, string[]>()

  constructor(relPaths: Iterable<string>) {
    const seenRel = new Set<string>()
    for (const raw of relPaths) {
      const rel = raw.replace(/\\/g, '/').replace(/^\/+/, '')
      if (!rel || seenRel.has(rel)) continue
      seenRel.add(rel)
      const norm = normalizeRelNoExt(rel)
      if (!norm) continue
      this.relNormSet.add(norm)
      const base = normalizeBasenameNoExt(rel)
      if (base) {
        const list = this.byBasename.get(base)
        if (list) list.push(rel)
        else this.byBasename.set(base, [rel])
      }
    }
  }

  /** Resolves a parsed link from `sourceRel` into a canonical `targetNorm` key (ADR 0017 §2.1). */
  resolveTarget(sourceRel: string, targetRaw: string, kind: 'wikilink' | 'markdown'): string {
    const trimmed = targetRaw.trim().replace(/\\/g, '/')
    if (!trimmed) return normalizeRelNoExt(sourceRel)

    const sourceDir = parentDirPosix(sourceRel)
    const isPathLike = kind === 'markdown' || trimmed.includes('/') || trimmed.startsWith('.')

    if (isPathLike) {
      const cleaned = trimmed.replace(/^\/+/, '')
      if (trimmed.startsWith('/')) return normalizeRelNoExt(cleaned)

      const relFromSource = resolveRelativePosix(sourceDir, trimmed)
      if (relFromSource !== null) {
        const normFromSource = normalizeRelNoExt(relFromSource)
        if (this.relNormSet.has(normFromSource) || kind === 'markdown') {
          return normFromSource
        }
        const relFromRoot = resolveRelativePosix('', trimmed)
        if (relFromRoot !== null) {
          const normFromRoot = normalizeRelNoExt(relFromRoot)
          if (this.relNormSet.has(normFromRoot)) return normFromRoot
        }
        return normFromSource
      }
      return normalizeRelNoExt(trimmed)
    }

    const baseKey = normalizeBasenameNoExt(trimmed)
    const candidates = this.byBasename.get(baseKey)
    if (candidates && candidates.length > 0) {
      let best = candidates[0]
      for (let i = 1; i < candidates.length; i++) {
        const cand = candidates[i]
        if (compareDisambiguation(cand, best, sourceDir) < 0) {
          best = cand
        }
      }
      return normalizeRelNoExt(best)
    }
    return baseKey
  }
}

function compareDisambiguation(a: string, b: string, sourceDir: string): number {
  const aSame = parentDirPosix(a) === sourceDir ? 0 : 1
  const bSame = parentDirPosix(b) === sourceDir ? 0 : 1
  if (aSame !== bSame) return aSame - bSame
  if (a.length !== b.length) return a.length - b.length
  const aLow = a.toLowerCase()
  const bLow = b.toLowerCase()
  return aLow < bLow ? -1 : aLow > bLow ? 1 : 0
}

// ---------- Pure Markdown live snapshot extractor (mirrors Rust md_index.rs) ----------

function trimContext(line: string): string {
  const trimmed = line.trim()
  const chars = Array.from(trimmed)
  if (chars.length <= MAX_CONTEXT_CHARS) return trimmed
  return chars.slice(0, MAX_CONTEXT_CHARS).join('')
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1) return false
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  const maxDay = month === 2 ? (isLeap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31
  return day <= maxDay
}

function parseYyyyMmDd(s: string, offset: number): string | null {
  if (offset + 10 > s.length) return null
  const slice = s.slice(offset, offset + 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(slice)) return null
  const year = Number(slice.slice(0, 4))
  const month = Number(slice.slice(5, 7))
  const day = Number(slice.slice(8, 10))
  return isValidCalendarDate(year, month, day) ? slice : null
}

function computeInlineExcludedRanges(line: string): [number, number][] {
  const ranges: [number, number][] = []
  const len = line.length
  let i = 0
  while (i < len) {
    const ch = line.charCodeAt(i)
    if (ch === 96 /* ` */) {
      const start = i
      while (i < len && line.charCodeAt(i) === 96) i++
      const tickLen = i - start
      let j = i
      let found = -1
      while (j < len) {
        if (line.charCodeAt(j) === 96) {
          const closeStart = j
          while (j < len && line.charCodeAt(j) === 96) j++
          if (j - closeStart === tickLen) {
            found = j
            break
          }
        } else {
          j++
        }
      }
      if (found !== -1) {
        ranges.push([start, found])
        i = found
      }
    } else if (ch === 36 /* $ */) {
      const escaped = i > 0 && line.charCodeAt(i - 1) === 92 /* \ */
      if (!escaped && i + 1 < len && line.charCodeAt(i + 1) !== 36 && !/\s/.test(line[i + 1])) {
        const start = i
        let j = i + 1
        let found = -1
        while (j < len) {
          if (
            line.charCodeAt(j) === 36 &&
            line.charCodeAt(j - 1) !== 92 &&
            !/\s/.test(line[j - 1]) &&
            (j + 1 >= len || !/\d/.test(line[j + 1]))
          ) {
            found = j + 1
            break
          }
          j++
        }
        if (found !== -1) {
          ranges.push([start, found])
          i = found
          continue
        }
      }
      i++
    } else {
      i++
    }
  }
  return ranges
}

function inExcluded(pos: number, ranges: [number, number][]): boolean {
  for (const [s, e] of ranges) {
    if (pos >= s && pos < e) return true
  }
  return false
}

export function extractTaskDueDate(body: string): string | null {
  const excluded = computeInlineExcludedRanges(body)
  const emoji = '📅'
  let i = 0
  while (i < body.length) {
    if (inExcluded(i, excluded)) {
      i++
      continue
    }
    if (body.startsWith(emoji, i)) {
      let pos = i + emoji.length
      if (body.charCodeAt(pos) === 0xfe0f) pos++
      if (body.charCodeAt(pos) === 32) pos++
      const date = parseYyyyMmDd(body, pos)
      if (date) {
        const after = pos + 10
        if (after >= body.length || !/\d/.test(body[after])) return date
      }
      i += emoji.length
      continue
    }
    if (body.charCodeAt(i) === 64 /* @ */) {
      const prevOk = i === 0 || /\s/.test(body[i - 1])
      if (prevOk) {
        const pos = i + 1
        const date = parseYyyyMmDd(body, pos)
        if (date) {
          const after = pos + 10
          const nextOk = after >= body.length || !/[a-zA-Z0-9-]/.test(body[after])
          if (nextOk) return date
        }
      }
    }
    i++
  }
  return null
}

function parseTaskLine(rawLine: string): { checked: boolean; text: string } | null {
  let i = 0
  if (rawLine.charCodeAt(0) === 0xfeff) i = 1
  while (i < rawLine.length && (rawLine[i] === ' ' || rawLine[i] === '\t')) i++
  if (i >= rawLine.length) return null

  const ch = rawLine[i]
  if (ch === '-' || ch === '*' || ch === '+') {
    i++
  } else if (ch >= '0' && ch <= '9') {
    const start = i
    while (i < rawLine.length && rawLine[i] >= '0' && rawLine[i] <= '9' && i - start < 9) i++
    if (i < rawLine.length && (rawLine[i] === '.' || rawLine[i] === ')')) i++
    else return null
  } else {
    return null
  }

  const spaceStart = i
  while (i < rawLine.length && (rawLine[i] === ' ' || rawLine[i] === '\t')) i++
  if (i === spaceStart || i + 3 > rawLine.length) return null
  if (rawLine[i] !== '[' || rawLine[i + 2] !== ']') return null

  const mark = rawLine[i + 1]
  let checked: boolean
  if (mark === ' ') checked = false
  else if (mark === 'x' || mark === 'X') checked = true
  else return null

  const afterBracket = i + 3
  if (
    afterBracket < rawLine.length &&
    rawLine[afterBracket] !== ' ' &&
    rawLine[afterBracket] !== '\t'
  ) {
    return null
  }

  let bodyStart = afterBracket
  while (
    bodyStart < rawLine.length &&
    (rawLine[bodyStart] === ' ' || rawLine[bodyStart] === '\t')
  ) {
    bodyStart++
  }
  return { checked, text: rawLine.slice(bodyStart).trim() }
}

function parseAtxHeading(line: string): { level: number; text: string } | null {
  const trimmed = line.replace(/^\uFEFF/, '')
  const m = /^[ ]{0,3}(#{1,6})(?:[ \t]+(.*))?$/.exec(trimmed)
  if (!m) return null
  const level = m[1].length
  const rest = (m[2] ?? '')
    .trim()
    .replace(/[ \t]+#+[ \t]*$/, '')
    .trim()
  if (!rest) return null
  return { level, text: rest }
}

function isListLine(line: string): boolean {
  const trimmed = line.trimStart()
  if (!trimmed) return false
  if (/^[-*+][ \t]/.test(trimmed)) return true
  return /^\d{1,9}[.)][ \t]/.test(trimmed)
}

function isIndentedCodeLine(line: string, prevWasList: boolean): boolean {
  if (prevWasList) return false
  if (line.startsWith('\t')) return line.trim().length > 0
  return line.startsWith('    ') && line.trim().length > 0
}

function detectFenceOpen(line: string): { ch: string; len: number } | null {
  const m = /^[ ]{0,3}(`{3,}|~{3,})/.exec(line)
  if (!m) return null
  const fence = m[1]
  if (fence[0] === '`' && line.slice(m[0].length).includes('`')) return null
  return { ch: fence[0], len: fence.length }
}

function isFenceClose(line: string, ch: string, len: number): boolean {
  const trimmed = line.replace(/^[ ]{0,3}/, '')
  let count = 0
  while (count < trimmed.length && trimmed[count] === ch) count++
  return count >= len && trimmed.slice(count).trim() === ''
}

function htmlBlockEndTag(line: string): string | null {
  const trimmed = line.trimStart().toLowerCase()
  if (trimmed.startsWith('<!--')) return '-->'
  if (/^<pre(?:\s|>|$)/.test(trimmed)) return '</pre>'
  if (/^<script(?:\s|>|$)/.test(trimmed)) return '</script>'
  if (/^<style(?:\s|>|$)/.test(trimmed)) return '</style>'
  return null
}

function isExternalScheme(dest: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(dest)
}

function percentDecodeSafe(raw: string): string {
  if (!raw.includes('%')) return raw
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function extractLineLinks(line: string, lineNo: number): LiveOverlayLink[] {
  const excluded = computeInlineExcludedRanges(line)
  const out: LiveOverlayLink[] = []
  const context = trimContext(line)
  const len = line.length

  // 1. Wikilinks `[[...]]` (skipping embeds `![[...]]`)
  let i = 0
  while (i + 1 < len) {
    if (inExcluded(i, excluded)) {
      i++
      continue
    }
    if (line[i] === '[' && line[i + 1] === '[') {
      const isEmbed = i > 0 && line[i - 1] === '!'
      const isEscaped = i > 0 && line[i - 1] === '\\'
      if (!isEmbed && !isEscaped) {
        const closeIdx = line.indexOf(']]', i + 2)
        if (closeIdx !== -1) {
          const inner = line.slice(i + 2, closeIdx)
          if (!inner.includes('[') && !inner.includes(']') && inner.trim().length > 0) {
            const pipeIdx = inner.indexOf('|')
            const targetPart = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim()
            const alias = (pipeIdx >= 0 ? inner.slice(pipeIdx + 1) : '').trim()
            const hashIdx = targetPart.indexOf('#')
            const targetRaw = (hashIdx >= 0 ? targetPart.slice(0, hashIdx) : targetPart).trim()
            const heading = (hashIdx >= 0 ? targetPart.slice(hashIdx + 1) : '').trim()
            if (targetRaw || heading) {
              out.push({
                line: lineNo,
                col: i + 1,
                targetRaw,
                heading,
                alias,
                kind: 'wikilink',
                context,
              })
            }
          }
          i = closeIdx + 2
          continue
        }
      }
    }
    i++
  }

  // 2. Standard relative Markdown links `[label](dest)` (skipping `![...]` and `[[...]]`)
  i = 0
  while (i < len) {
    if (inExcluded(i, excluded)) {
      i++
      continue
    }
    if (
      line[i] === '[' &&
      line[i + 1] !== '[' &&
      !(i > 0 && (line[i - 1] === '!' || line[i - 1] === '\\' || line[i - 1] === '['))
    ) {
      let labelEnd = -1
      let depth = 1
      let j = i + 1
      while (j < len) {
        if (line[j] === '\\' && j + 1 < len) {
          j += 2
          continue
        }
        if (line[j] === '[') depth++
        else if (line[j] === ']') {
          depth--
          if (depth === 0) {
            labelEnd = j
            break
          }
        }
        j++
      }
      if (labelEnd !== -1 && line[labelEnd + 1] === '(') {
        let destEnd = -1
        let parenDepth = 1
        let k = labelEnd + 2
        while (k < len) {
          if (line[k] === '\\' && k + 1 < len) {
            k += 2
            continue
          }
          if (line[k] === '(') parenDepth++
          else if (line[k] === ')') {
            parenDepth--
            if (parenDepth === 0) {
              destEnd = k
              break
            }
          }
          k++
        }
        if (destEnd !== -1) {
          const label = line.slice(i + 1, labelEnd).trim()
          let rawDest = line.slice(labelEnd + 2, destEnd).trim()
          if (rawDest.startsWith('<')) {
            const gt = rawDest.indexOf('>')
            if (gt > 1) rawDest = rawDest.slice(1, gt).trim()
          } else {
            // Strip optional title after whitespace: `path.md "title"`
            const ws = rawDest.search(/\s/)
            if (ws > 0) rawDest = rawDest.slice(0, ws)
          }
          if (rawDest && !rawDest.startsWith('#') && !isExternalScheme(rawDest)) {
            const hashIdx = rawDest.indexOf('#')
            const filePartRaw = hashIdx >= 0 ? rawDest.slice(0, hashIdx) : rawDest
            const headingPart = hashIdx >= 0 ? percentDecodeSafe(rawDest.slice(hashIdx + 1)) : ''
            const queryIdx = filePartRaw.indexOf('?')
            const cleanFileRaw = queryIdx >= 0 ? filePartRaw.slice(0, queryIdx) : filePartRaw
            const decodedFile = percentDecodeSafe(cleanFileRaw).trim()
            if (decodedFile && isMarkdownPath(decodedFile)) {
              out.push({
                line: lineNo,
                col: i + 1,
                targetRaw: decodedFile,
                heading: headingPart.trim(),
                alias: label,
                kind: 'markdown',
                context,
              })
            }
          }
          i = destEnd + 1
          continue
        }
      }
    }
    i++
  }

  out.sort((a, b) => a.col - b.col)
  return out
}

function fallbackTitleFromPath(path: string): string {
  const norm = normalizePathKey(path)
  const idx = norm.lastIndexOf('/')
  const name = idx >= 0 ? norm.slice(idx + 1) : norm
  return stripMarkdownExt(name) || name
}

/** Pure extraction of title, headings, links, and tasks from a Markdown source string. */
export function extractLiveDocSnapshot(params: {
  source: string
  sourcePath: string
  workspaceRoot: string | null
  os?: PlatformOS
}): LiveDocSnapshot {
  const os = params.os ?? currentOs
  const sourcePath = normalizePathKey(params.sourcePath)
  const relPath = params.workspaceRoot
    ? relativePosixPath(params.workspaceRoot, sourcePath, os)
    : null

  const lines = params.source.split(/\r?\n/)
  const headings: string[] = []
  const links: LiveOverlayLink[] = []
  const tasks: LiveOverlayTask[] = []
  let firstH1: string | null = null

  let inFrontmatter = false
  let fence: { ch: string; len: number } | null = null
  let inMathBlock = false
  let htmlEndTag: string | null = null
  let prevWasList = false

  for (let idx = 0; idx < lines.length; idx++) {
    const rawLine = lines[idx]
    const lineNo = idx + 1
    const trimmed = rawLine.trim()

    if (idx === 0 && (trimmed === '---' || trimmed === '\uFEFF---')) {
      inFrontmatter = true
      prevWasList = false
      continue
    }
    if (inFrontmatter) {
      if (trimmed === '---' || trimmed === '...') inFrontmatter = false
      prevWasList = false
      continue
    }

    if (fence) {
      if (isFenceClose(rawLine, fence.ch, fence.len)) fence = null
      prevWasList = false
      continue
    }

    if (inMathBlock) {
      if (trimmed === '$$') inMathBlock = false
      prevWasList = false
      continue
    }

    if (htmlEndTag) {
      if (rawLine.toLowerCase().includes(htmlEndTag)) htmlEndTag = null
      prevWasList = false
      continue
    }

    const openedFence = detectFenceOpen(rawLine)
    if (openedFence) {
      fence = openedFence
      prevWasList = false
      continue
    }

    if (trimmed === '$$') {
      inMathBlock = true
      prevWasList = false
      continue
    }
    if (trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4) {
      prevWasList = false
      continue
    }

    const maybeHtmlEnd = htmlBlockEndTag(rawLine)
    if (maybeHtmlEnd) {
      if (!rawLine.toLowerCase().includes(maybeHtmlEnd)) {
        htmlEndTag = maybeHtmlEnd
      }
      prevWasList = false
      continue
    }

    if (isIndentedCodeLine(rawLine, prevWasList)) {
      continue
    }

    const heading = parseAtxHeading(rawLine)
    if (heading) {
      headings.push(heading.text)
      if (heading.level === 1 && firstH1 === null) firstH1 = heading.text
    }

    const task = parseTaskLine(rawLine)
    if (task) {
      tasks.push({
        line: lineNo,
        checked: task.checked,
        text: task.text,
        dueDate: extractTaskDueDate(task.text),
        rawLineHash: '',
      })
    }

    const lineLinks = extractLineLinks(rawLine, lineNo)
    if (lineLinks.length > 0) links.push(...lineLinks)

    prevWasList = isListLine(rawLine) || (prevWasList && trimmed.length > 0)
  }

  const title = firstH1 ?? headings[0] ?? fallbackTitleFromPath(sourcePath)

  return {
    sourcePath,
    relPath,
    title,
    headings,
    links,
    tasks,
    updatedAt: Date.now(),
  }
}

// ---------- Reactive shared workspace index store ----------

const listeners = new Set<() => void>()
let currentOs: PlatformOS = defaultPlatform.os
let activePlatform: Platform = defaultPlatform
let workspaceRoot: string | null = null
let version = 0
let sqlRevision = 0
let syncEpoch = 0

let cachedFiles: MdIndexedFileInfo[] = []
let cachedTasksResult: MdTasksQueryResult = { tasks: [], countsByDate: {} }
const backlinksCache = new Map<string, MdBacklinkItem[]>()
const backlinksFetchedRevision = new Map<string, number>()
const backlinksInFlight = new Map<string, Promise<MdBacklinkItem[]>>()
let lastBacklinksTargetPath: string | null = null
const liveOverlays = new Map<string, LiveDocSnapshot>()
const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>()

let cachedCatalogVersion = -1
let cachedCatalog: WorkspaceCatalog | null = null
let eventReloadTimer: ReturnType<typeof setTimeout> | null = null

function notify(): void {
  version++
  cachedCatalog = null
  for (const listener of listeners) listener()
}

export function subscribeWorkspaceIndex(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getWorkspaceIndexVersion(): number {
  return version
}

export function getWorkspaceIndexRoot(): string | null {
  return workspaceRoot
}

export function getLiveOverlay(sourcePath: string): LiveDocSnapshot | null {
  return liveOverlays.get(pathOverlayKey(sourcePath)) ?? null
}

function getCurrentCatalog(): WorkspaceCatalog {
  if (cachedCatalog && cachedCatalogVersion === version) return cachedCatalog
  const rels: string[] = []
  for (const f of cachedFiles) {
    if (f.relPath) rels.push(f.relPath)
  }
  for (const wf of getWorkspaceFiles()) {
    if (wf.relPath && isMarkdownPath(wf.relPath)) rels.push(wf.relPath)
  }
  for (const snap of liveOverlays.values()) {
    if (snap.relPath && isIndexableWorkspaceRelPath(snap.relPath)) rels.push(snap.relPath)
  }
  cachedCatalog = new WorkspaceCatalog(rels)
  cachedCatalogVersion = version
  return cachedCatalog
}

async function fetchSqlSnapshot(root: string, plat: Platform, epoch: number): Promise<void> {
  const activeTarget = lastBacklinksTargetPath
  const [files, tasksRes, activeBacklinks] = await Promise.all([
    plat.mdIndexFiles(root).catch(() => [] as MdIndexedFileInfo[]),
    plat.mdIndexTasks(root).catch(() => ({ tasks: [], countsByDate: {} }) as MdTasksQueryResult),
    activeTarget
      ? plat
          .mdIndexBacklinks(root, normalizePathKey(activeTarget))
          .catch(() => null as MdBacklinkItem[] | null)
      : Promise.resolve(null),
  ])
  if (epoch !== syncEpoch) return
  cachedFiles = files
  cachedTasksResult = tasksRes
  backlinksFetchedRevision.clear()
  backlinksInFlight.clear()
  sqlRevision++
  if (activeTarget && activeBacklinks !== null) {
    const key = pathOverlayKey(activeTarget, plat.os)
    backlinksCache.set(key, activeBacklinks)
    backlinksFetchedRevision.set(key, sqlRevision)
  }
  notify()
}

/** Triggers incremental Rust SQLite v5 sync for `root` (or resets when `null`). */
export async function syncWorkspaceIndex(
  root: string | null,
  plat: Platform = defaultPlatform,
): Promise<MdIndexSyncStats | null> {
  activePlatform = plat
  currentOs = plat.os
  const epoch = ++syncEpoch
  if (eventReloadTimer !== null) {
    clearTimeout(eventReloadTimer)
    eventReloadTimer = null
  }
  if (!root) {
    workspaceRoot = null
    lastBacklinksTargetPath = null
    cachedFiles = []
    cachedTasksResult = { tasks: [], countsByDate: {} }
    backlinksCache.clear()
    backlinksFetchedRevision.clear()
    backlinksInFlight.clear()
    sqlRevision++
    notify()
    return null
  }
  const normalizedRoot = normalizePathKey(root)
  if (workspaceRoot !== normalizedRoot) {
    workspaceRoot = normalizedRoot
    lastBacklinksTargetPath = null
    cachedFiles = []
    cachedTasksResult = { tasks: [], countsByDate: {} }
    backlinksCache.clear()
    backlinksFetchedRevision.clear()
    backlinksInFlight.clear()
    notify()
  }
  let stats: MdIndexSyncStats | null = null
  try {
    stats = await plat.mdIndexSyncWorkspace(normalizedRoot)
  } catch (e) {
    console.warn('[workspaceIndex] sync failed', e)
    return null
  }
  if (epoch !== syncEpoch) return null
  await fetchSqlSnapshot(normalizedRoot, plat, epoch)
  return stats
}

/** Refreshes a single Markdown file in the SQLite index and reloads cached views. */
export async function refreshWorkspaceIndexFile(
  root: string,
  path: string,
  plat: Platform = defaultPlatform,
): Promise<boolean> {
  activePlatform = plat
  currentOs = plat.os
  const normalizedRoot = normalizePathKey(root)
  if (workspaceRoot !== normalizedRoot) return false
  const epoch = syncEpoch
  try {
    const ok = await plat.mdIndexRefreshFile(normalizedRoot, normalizePathKey(path))
    if (epoch !== syncEpoch) return false
    await fetchSqlSnapshot(normalizedRoot, plat, epoch)
    return ok
  } catch (e) {
    console.warn('[workspaceIndex] refresh file failed', e)
    return false
  }
}

/** Subscribes to Rust `md-index-updated` events so watcher/toggle updates stay live. */
export function startWorkspaceIndexEvents(plat: Platform = defaultPlatform): () => void {
  activePlatform = plat
  currentOs = plat.os
  return plat.onMdIndexUpdated((updatedRoot) => {
    if (!workspaceRoot) return
    if (
      updatedRoot &&
      pathOverlayKey(updatedRoot, plat.os) !== pathOverlayKey(workspaceRoot, plat.os)
    ) {
      return
    }
    const targetRoot = workspaceRoot
    const epoch = syncEpoch
    if (eventReloadTimer !== null) clearTimeout(eventReloadTimer)
    eventReloadTimer = setTimeout(() => {
      eventReloadTimer = null
      if (epoch !== syncEpoch || workspaceRoot !== targetRoot) return
      void fetchSqlSnapshot(targetRoot, plat, epoch)
    }, 60)
  })
}

/** Fetches SQLite backlinks for `targetPath` when stale and returns the merged list. */
export async function loadBacklinksFor(
  targetPath: string,
  plat: Platform = activePlatform,
  opts?: BacklinkQueryOptions,
): Promise<MdBacklinkItem[]> {
  if (!workspaceRoot || !targetPath) return []
  lastBacklinksTargetPath = normalizePathKey(targetPath)
  const key = pathOverlayKey(targetPath, plat.os)
  const revisionAtCall = sqlRevision
  if (backlinksFetchedRevision.get(key) === revisionAtCall) {
    return getBacklinksFor(targetPath, opts)
  }
  const existing = backlinksInFlight.get(key)
  if (existing) {
    await existing
    return getBacklinksFor(targetPath, opts)
  }
  const rootSnapshot = workspaceRoot
  const epoch = syncEpoch
  const p = (async () => {
    try {
      const rows = await plat.mdIndexBacklinks(rootSnapshot, normalizePathKey(targetPath))
      if (epoch !== syncEpoch || workspaceRoot !== rootSnapshot) return []
      backlinksCache.set(key, rows)
      backlinksFetchedRevision.set(key, revisionAtCall)
      notify()
      return rows
    } catch (e) {
      console.warn('[workspaceIndex] load backlinks failed', e)
      return []
    }
  })()
  backlinksInFlight.set(key, p)
  try {
    await p
  } finally {
    if (backlinksInFlight.get(key) === p) backlinksInFlight.delete(key)
  }
  return getBacklinksFor(targetPath, opts)
}

/** Synchronously merges SQLite backlinks with open dirty-card Live Overlays. */
export function getBacklinksFor(targetPath: string, opts?: BacklinkQueryOptions): MdBacklinkItem[] {
  if (!workspaceRoot || !targetPath) return []
  const includeSelf = opts?.includeSelf ?? false
  const targetKey = pathOverlayKey(targetPath)
  const targetRel = relativePosixPath(workspaceRoot, targetPath, currentOs)
  if (targetRel === null || targetRel === '') return []
  const targetNorm = normalizeRelNoExt(targetRel)
  if (!targetNorm) return []

  const sqlRows = backlinksCache.get(targetKey) ?? []
  const merged: MdBacklinkItem[] = []

  // 1. Keep SQLite rows for files that do NOT currently have an open dirty overlay.
  for (const row of sqlRows) {
    const srcKey = pathOverlayKey(row.sourcePath)
    if (liveOverlays.has(srcKey)) continue
    if (!includeSelf && srcKey === targetKey) continue
    merged.push(row)
  }

  // 2. Append live overlay matches for dirty open cards (resolved against current catalog).
  if (liveOverlays.size > 0) {
    const catalog = getCurrentCatalog()
    for (const [srcKey, snap] of liveOverlays) {
      if (!includeSelf && srcKey === targetKey) continue
      const sourceRel = snap.relPath ?? relativePosixPath(workspaceRoot, snap.sourcePath, currentOs)
      if (!sourceRel || !isIndexableWorkspaceRelPath(sourceRel)) continue
      for (const link of snap.links) {
        const resolvedNorm = catalog.resolveTarget(sourceRel, link.targetRaw, link.kind)
        if (resolvedNorm !== targetNorm) continue
        merged.push({
          sourcePath: snap.sourcePath,
          sourceTitle: snap.title,
          line: link.line,
          col: link.col,
          targetRaw: link.targetRaw,
          heading: link.heading,
          alias: link.alias,
          kind: link.kind,
          context: link.context,
        })
      }
    }
  }

  merged.sort((a, b) => {
    if (a.sourcePath !== b.sourcePath) return a.sourcePath < b.sourcePath ? -1 : 1
    if (a.line !== b.line) return a.line - b.line
    return a.col - b.col
  })
  return merged
}

/** Synchronously merges SQLite tasks with open dirty-card Live Overlays (for #179 & #180). */
export function getMergedTasks(filter?: MdTasksFilter): MdTasksQueryResult {
  const allTasks: MdTaskItem[] = []

  for (const row of cachedTasksResult.tasks) {
    if (liveOverlays.has(pathOverlayKey(row.sourcePath))) continue
    allTasks.push(row)
  }

  for (const snap of liveOverlays.values()) {
    if (workspaceRoot) {
      const rel = snap.relPath ?? relativePosixPath(workspaceRoot, snap.sourcePath, currentOs)
      if (!rel || !isIndexableWorkspaceRelPath(rel)) continue
    }
    for (const task of snap.tasks) {
      allTasks.push({
        sourcePath: snap.sourcePath,
        sourceTitle: snap.title,
        line: task.line,
        checked: task.checked,
        text: task.text,
        dueDate: task.dueDate,
        rawLineHash: task.rawLineHash,
      })
    }
  }

  allTasks.sort((a, b) => {
    const aNull = a.dueDate === null ? 1 : 0
    const bNull = b.dueDate === null ? 1 : 0
    if (aNull !== bNull) return aNull - bNull
    if (a.dueDate !== b.dueDate) {
      return (a.dueDate ?? '') < (b.dueDate ?? '') ? -1 : 1
    }
    if (a.sourcePath !== b.sourcePath) return a.sourcePath < b.sourcePath ? -1 : 1
    return a.line - b.line
  })

  const countsByDate: Record<string, MdDateTaskCount> = {}
  const filtered: MdTaskItem[] = []

  for (const item of allTasks) {
    if (item.dueDate !== null) {
      const bucket = countsByDate[item.dueDate] ?? { total: 0, open: 0, completed: 0 }
      bucket.total++
      if (item.checked) bucket.completed++
      else bucket.open++
      countsByDate[item.dueDate] = bucket
    }

    if (filter?.checked !== undefined && item.checked !== filter.checked) continue
    if (filter?.hasDueDate !== undefined && (item.dueDate !== null) !== filter.hasDueDate) continue
    if (filter?.dueFrom !== undefined && (item.dueDate === null || item.dueDate < filter.dueFrom)) {
      continue
    }
    if (filter?.dueTo !== undefined && (item.dueDate === null || item.dueDate > filter.dueTo)) {
      continue
    }
    filtered.push(item)
  }

  return { tasks: filtered, countsByDate }
}

/** Synchronously returns indexed Markdown files merged with open dirty-card titles/headings. */
export function getIndexedFiles(): MdIndexedFileInfo[] {
  const byKey = new Map<string, MdIndexedFileInfo>()
  for (const f of cachedFiles) {
    byKey.set(pathOverlayKey(f.path), f)
  }
  for (const [key, snap] of liveOverlays) {
    const existing = byKey.get(key)
    const relPath =
      existing?.relPath ??
      snap.relPath ??
      (workspaceRoot ? relativePosixPath(workspaceRoot, snap.sourcePath, currentOs) : null)
    if (!relPath || !isIndexableWorkspaceRelPath(relPath)) continue
    byKey.set(key, {
      path: snap.sourcePath,
      relPath,
      title: snap.title,
      headings: snap.headings,
    })
  }
  return Array.from(byKey.values()).sort((a, b) =>
    a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0,
  )
}

/** Immediately installs or replaces the in-memory Live Overlay for `sourcePath`. */
export function setLiveOverlay(sourcePath: string, snapshot: LiveDocSnapshot): void {
  const key = pathOverlayKey(sourcePath)
  liveOverlays.set(key, snapshot)
  notify()
}

/** Cancels any pending 500ms debounce timer for `sourcePath`. */
export function cancelLiveOverlayTimer(sourcePath: string): void {
  const key = pathOverlayKey(sourcePath)
  const timer = debounceTimers.get(key)
  if (timer !== undefined) {
    clearTimeout(timer)
    debounceTimers.delete(key)
  }
}

/** Removes the in-memory Live Overlay for `sourcePath` (e.g. on save, reload, or close). */
export function clearLiveOverlay(sourcePath: string): void {
  const key = pathOverlayKey(sourcePath)
  cancelLiveOverlayTimer(sourcePath)
  if (liveOverlays.delete(key)) {
    notify()
  }
}

/**
 * Schedules a 500ms idle-debounced Live Overlay refresh for an open dirty card.
 * `readSource` is invoked ONLY when the 500ms timer fires — never per keystroke
 * (ADR 0001 §6). Returning `null` clears any existing overlay for `sourcePath`.
 */
export function scheduleLiveOverlayUpdate(
  sourcePath: string,
  readSource: () => string | null,
  opts?: { delayMs?: number; os?: PlatformOS },
): void {
  const os = opts?.os ?? currentOs
  const key = pathOverlayKey(sourcePath, os)
  const existing = debounceTimers.get(key)
  if (existing !== undefined) clearTimeout(existing)
  const delay = opts?.delayMs ?? LIVE_OVERLAY_DEBOUNCE_MS
  const timer = setTimeout(() => {
    debounceTimers.delete(key)
    const source = readSource()
    if (source === null) {
      if (liveOverlays.delete(key)) notify()
      return
    }
    const snapshot = extractLiveDocSnapshot({
      source,
      sourcePath,
      workspaceRoot,
      os,
    })
    liveOverlays.set(key, snapshot)
    notify()
  }, delay)
  debounceTimers.set(key, timer)
}

/** Test hook: resets all workspace index state and cancels timers. */
export function resetWorkspaceIndexForTest(): void {
  for (const timer of debounceTimers.values()) clearTimeout(timer)
  debounceTimers.clear()
  if (eventReloadTimer !== null) {
    clearTimeout(eventReloadTimer)
    eventReloadTimer = null
  }
  liveOverlays.clear()
  backlinksCache.clear()
  backlinksFetchedRevision.clear()
  backlinksInFlight.clear()
  lastBacklinksTargetPath = null
  cachedFiles = []
  cachedTasksResult = { tasks: [], countsByDate: {} }
  workspaceRoot = null
  sqlRevision = 0
  syncEpoch++
  cachedCatalog = null
  cachedCatalogVersion = -1
  activePlatform = defaultPlatform
  currentOs = defaultPlatform.os
  notify()
}
