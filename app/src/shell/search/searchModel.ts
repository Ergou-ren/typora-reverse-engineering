// Global search model (§6.3, ADR 0005 §2.5, ADR 0009 §2.6, ADR 0016 §2.4):
// pure logic for querying open documents' unsaved text and merging with
// streamed Rust disk Markdown results and indexed SQLite FTS5/annotation PDF
// & EPUB results.
import { MapMode, type ChangeDesc } from '@codemirror/state'
import type { EpubSearchDocumentResult, PdfSearchDocumentResult } from '../../platform/types'

export interface SearchOptions {
  caseSensitive: boolean
  regex: boolean
  wholeWord: boolean
}

export interface MatchRange {
  start: number
  end: number
}

export interface LineMatch {
  line: string
  /** 1-based line number (Markdown), 1-based page number (PDF), or 1-based chapter index (EPUB). */
  lineNumber: number
  ranges: MatchRange[]
  /** True when the line/snippet text was clipped at the start (leading ellipsis). */
  clippedStart?: boolean
  /** True when the snippet text was clipped at the end (trailing ellipsis). */
  clippedEnd?: boolean
  /** UTF-16 code-unit offset where `line` begins in the full source line (for clipped disk snippets). */
  snippetOffset?: number
  /** Snapshot document UTF-16 start/end of the primary match (for open CM6 ChangeDesc mapping). */
  docFrom?: number
  docTo?: number
  /** Present for PDF/EPUB matches (`'page'`, `'chapter'`, or `'annotation'`). */
  matchKind?: 'page' | 'chapter' | 'annotation'
  /** 0-based spine index for EPUB hits. */
  spineIndex?: number
  /** Human-readable chapter title for EPUB hits (may be empty). */
  chapterTitle?: string
  /** Present for PDF/EPUB annotation hits. */
  annotationId?: string
  /** Whether the annotation hit matched the quote or user note. */
  annotationField?: 'quote' | 'note'
}

export interface FileResult {
  path: string
  /** 'open' = open Markdown card; 'disk' = Rust Markdown scan; 'pdf'/'epub' = SQLite FTS5/annotation index. */
  source: 'open' | 'disk' | 'pdf' | 'epub'
  matches: LineMatch[]
  totalInFile: number
  /** Metadata document id for PDF/EPUB results. */
  documentId?: string
}

/** Extracts the display file name from a POSIX or Windows path. */
export function fileDisplayName(path: string): string {
  const parts = path.split(/[/\\]/)
  return parts[parts.length - 1] || path
}

/** Extracts a compact relative parent directory label (e.g. `docs/`), returning
 * `''` when the file lives directly at the workspace root. */
export function fileRelativeDir(filePath: string, root: string | null): string {
  const normFile = normalizeSearchPath(filePath)
  const lastSlash = normFile.lastIndexOf('/')
  if (lastSlash <= 0) return ''
  const dir = normFile.slice(0, lastSlash)
  if (root) {
    const normRoot = normalizeSearchPath(root)
    if (dir === normRoot) return ''
    if (dir.startsWith(`${normRoot}/`)) {
      return `${dir.slice(normRoot.length + 1)}/`
    }
  }
  const parts = dir.split('/').filter(Boolean)
  return parts.length > 0 ? `${parts[parts.length - 1]}/` : ''
}

/** Normalizes a file path for cross-event identity comparisons (POSIX slashes,
 * lowercase Windows drive letters, and macOS `/private/tmp` -> `/tmp`). */
export function normalizeSearchPath(path: string): string {
  let slashed = path.replace(/\\/g, '/').replace(/\/+$/, '')
  if (/^[A-Za-z]:\//.test(slashed)) {
    slashed = slashed[0].toLowerCase() + slashed.slice(1)
  }
  if (slashed === '/private/tmp' || slashed.startsWith('/private/tmp/')) {
    slashed = slashed.slice('/private'.length)
  }
  return slashed
}

/** True when `filePath` lives strictly inside workspace directory `root`
 * (normalizing Windows separators and macOS `/tmp` <-> `/private/tmp`). */
export function isPathInsideWorkspace(filePath: string, root: string): boolean {
  const f = normalizeSearchPath(filePath)
  const r = normalizeSearchPath(root)
  if (!f || !r) return false
  return f.startsWith(`${r}/`)
}

// Matches Rust `regex` / `grep-regex` Unicode `\w` (UTS #18 Annex C) so
// whole-word matching agrees across Rust disk search, open-card search, and
// click verification for CJK, punctuation, and ASCII words (Issue #224).
const UNICODE_WORD_CHAR =
  '[\\p{Alphabetic}\\p{Mark}\\p{Decimal_Number}\\p{Connector_Punctuation}\\u200C\\u200D]'

function searchPattern(query: string, opts: SearchOptions): string {
  let pattern = opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (opts.wholeWord) {
    pattern = `(?<!${UNICODE_WORD_CHAR})(?:${pattern})(?!${UNICODE_WORD_CHAR})`
  }
  return pattern
}

function compilePattern(
  pattern: string,
  flags: string,
): { re: RegExp | null; error: string | null } {
  try {
    return { re: new RegExp(pattern, flags), error: null }
  } catch (err) {
    return { re: null, error: err instanceof Error ? err.message : String(err) }
  }
}

function compileSearchRegex(
  query: string,
  opts: SearchOptions,
): { re: RegExp | null; error: string | null } {
  const flags = opts.caseSensitive ? 'gu' : 'giu'
  if (opts.regex && opts.wholeWord) {
    // Compile the raw pattern first so the reason names the user's input, not the wrapper.
    const raw = compilePattern(query, flags)
    if (raw.error) return raw
  }
  return compilePattern(searchPattern(query, opts), flags)
}

/** Builds a RegExp from user options; null when the regex is invalid. */
export function buildSearchRegex(query: string, opts: SearchOptions): RegExp | null {
  if (!query) return null
  return compileSearchRegex(query, opts).re
}

/** Engine reason the query cannot be compiled, or null when it is valid. */
export function searchRegexError(query: string, opts: SearchOptions): string | null {
  // Literal queries are escaped, so they can never fail to compile.
  if (!query || !opts.regex) return null
  return compileSearchRegex(query, opts).error
}

export interface SearchableTextDoc {
  iterLines?: () => Iterable<string>
  toString(): string
}

export interface LiveTextLine {
  readonly from: number
  readonly to: number
  readonly text: string
  readonly number?: number
}

export interface LiveTextDoc {
  readonly lines: number
  readonly length: number
  line(n: number): LiveTextLine
  lineAt?(pos: number): LiveTextLine & { readonly number: number }
}

export interface ResolvedMarkdownMatch {
  from: number
  to: number
  lineNumber: number
  relocated: boolean
}

function findLineRanges(line: string, re: RegExp, limit = 256) {
  re.lastIndex = 0
  const ranges: MatchRange[] = []
  let m: RegExpExecArray | null
  let count = 0
  while ((m = re.exec(line)) !== null) {
    count++
    if (ranges.length < limit) ranges.push({ start: m.index, end: m.index + m[0].length })
    if (m[0].length === 0) {
      // Advance by full Unicode code-point width under `/u` so surrogate pairs
      // (e.g. `🙂`) never stall V8 back at the lead surrogate (Issue #224).
      if (re.lastIndex >= line.length) break
      const cp = line.codePointAt(re.lastIndex)
      re.lastIndex += cp !== undefined && cp > 0xffff ? 2 : 1
    }
  }
  return { ranges, count }
}

function pickClosestRange(ranges: MatchRange[], target: MatchRange): MatchRange {
  const exact = ranges.find((r) => r.start === target.start && r.end === target.end)
  if (exact) return exact
  let best = ranges[0]
  let bestDist = Math.abs(best.start - target.start)
  for (let i = 1; i < ranges.length; i++) {
    const dist = Math.abs(ranges[i].start - target.start)
    if (dist < bestDist) {
      best = ranges[i]
      bestDist = dist
    }
  }
  return best
}

function searchIterableLines(
  path: string,
  lines: Iterable<string>,
  query: string,
  opts: SearchOptions,
  maxLines = 5,
  recordDocOffsets = false,
): FileResult | null {
  const re = buildSearchRegex(query, opts)
  if (!re) return null
  const matches: LineMatch[] = []
  let total = 0
  let lineNumber = 0
  let lineFrom = 0
  for (const line of lines) {
    lineNumber++
    const { ranges, count } = findLineRanges(line, re, matches.length < maxLines ? 256 : 0)
    total += count
    if (ranges.length) {
      const primary = ranges[0]
      matches.push(
        recordDocOffsets && primary
          ? {
              line,
              lineNumber,
              ranges,
              docFrom: lineFrom + primary.start,
              docTo: lineFrom + primary.end,
            }
          : { line, lineNumber, ranges },
      )
    }
    lineFrom += line.length + 1
  }
  if (!total) return null
  return { path, source: 'open', matches, totalInFile: total }
}

/** Searches one in-memory text (an open card's current content or a single disk file). */
export function searchText(
  path: string,
  text: string,
  query: string,
  opts: SearchOptions,
  maxLines = 5,
): FileResult | null {
  return searchIterableLines(path, text.split(/\r?\n/), query, opts, maxLines, false)
}

/** Searches a CodeMirror `Text` document line-by-line via `iterLines()` when
 * available, avoiding whole-document `doc.toString()` copies (ADR 0001 §6) and
 * recording snapshot UTF-16 document offsets for exact `ChangeDesc` mapping. */
export function searchDoc(
  path: string,
  doc: SearchableTextDoc,
  query: string,
  opts: SearchOptions,
  maxLines = 5,
): FileResult | null {
  if (typeof doc.iterLines === 'function') {
    return searchIterableLines(path, doc.iterLines(), query, opts, maxLines, true)
  }
  return searchText(path, doc.toString(), query, opts, maxLines)
}

function lineMatchesOriginalIdentity(liveText: string, match: LineMatch): boolean {
  if (match.clippedStart || match.clippedEnd) {
    if (match.line.length === 0) return false
    if (
      match.snippetOffset !== undefined &&
      liveText.slice(match.snippetOffset, match.snippetOffset + match.line.length) === match.line
    ) {
      return true
    }
    return liveText.includes(match.line)
  }
  return liveText === match.line
}

function adjustedTargetForIdentity(
  liveText: string,
  match: LineMatch,
  target: MatchRange,
): MatchRange {
  if (match.clippedStart || match.clippedEnd) {
    if (
      match.snippetOffset !== undefined &&
      liveText.slice(match.snippetOffset, match.snippetOffset + match.line.length) === match.line
    ) {
      return { start: match.snippetOffset + target.start, end: match.snippetOffset + target.end }
    }
    const offset = liveText.indexOf(match.line)
    if (offset >= 0) {
      return { start: offset + target.start, end: offset + target.end }
    }
  }
  return target
}

function findLiveLineAtPos(
  doc: LiveTextDoc,
  pos: number,
): (LiveTextLine & { readonly number: number }) | null {
  if (pos < 0 || pos > doc.length || doc.lines <= 0) return null
  if (typeof doc.lineAt === 'function') return doc.lineAt(pos)
  let lo = 1
  let hi = doc.lines
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const line = doc.line(mid)
    if (pos < line.from) hi = mid - 1
    else if (pos > line.to) lo = mid + 1
    else return { ...line, number: mid }
  }
  return null
}

/**
 * Verifies a clicked search hit against the live CodeMirror document before
 * dispatching a selection or highlight (Issue #224):
 * - When `changeDesc` is supplied for an open Markdown snapshot carrying
 *   `docFrom`/`docTo`, maps the exact original match span via CM6
 *   `ChangeDesc.mapPos(..., MapMode.TrackDel)` and verifies the mapped span is
 *   still a valid match of `query`/`opts` on that live line. Deleted spans
 *   (e.g. `B Frost42` deleted while `B2 Frost42` shifts into its line) always
 *   return `null` — never confusing paragraph replacement with in-line edits.
 * - Otherwise (freshly opened disk hits, unchanged open snapshots, or fallback):
 *   1. Priority 1: `match.lineNumber` still matches original paragraph identity
 *      (supporting full lines and clipped snippets with `snippetOffset`) and
 *      matches `query`/`opts`.
 *   2. Priority 2: Relocate to the unique closest live line matching original
 *      paragraph identity and `query`/`opts` (ambiguous ties return `null`).
 *   3. Otherwise return `null` — callers must NOT clamp stale offsets to line
 *      end or select/flash another paragraph, and should refresh the list only.
 */
export function resolveMarkdownMatchInDoc(
  doc: LiveTextDoc,
  match: LineMatch,
  query: string,
  opts: SearchOptions,
  changeDesc?: ChangeDesc | null,
): ResolvedMarkdownMatch | null {
  const re = buildSearchRegex(query, opts)
  if (!re || doc.lines <= 0) return null

  // Exact CodeMirror ChangeDesc mapping for open-card snapshots edited before idle refresh.
  if (
    changeDesc &&
    match.docFrom !== undefined &&
    match.docTo !== undefined &&
    match.docFrom >= 0 &&
    match.docTo >= match.docFrom &&
    match.docTo <= changeDesc.length &&
    changeDesc.newLength === doc.length
  ) {
    const mappedFrom = changeDesc.mapPos(match.docFrom, 1, MapMode.TrackDel)
    const mappedTo =
      match.docFrom === match.docTo
        ? mappedFrom
        : changeDesc.mapPos(match.docTo, -1, MapMode.TrackDel)
    if (
      mappedFrom === null ||
      mappedTo === null ||
      mappedFrom < 0 ||
      mappedTo < mappedFrom ||
      mappedTo > doc.length
    ) {
      return null
    }
    const liveLine = findLiveLineAtPos(doc, mappedFrom)
    if (!liveLine || mappedTo > liveLine.to) return null
    const { ranges: liveRanges } = findLineRanges(liveLine.text, re)
    const relFrom = mappedFrom - liveLine.from
    const relTo = mappedTo - liveLine.from
    const stillValid = liveRanges.some((r) => r.start === relFrom && r.end === relTo)
    if (!stillValid) return null
    return {
      from: mappedFrom,
      to: mappedTo,
      lineNumber: liveLine.number,
      relocated:
        mappedFrom !== match.docFrom ||
        mappedTo !== match.docTo ||
        liveLine.number !== match.lineNumber,
    }
  }

  const target: MatchRange = match.ranges[0] ?? { start: 0, end: 0 }

  // Priority 1: original line still holds the same paragraph identity and valid match.
  if (match.lineNumber >= 1 && match.lineNumber <= doc.lines) {
    const liveLine = doc.line(match.lineNumber)
    if (lineMatchesOriginalIdentity(liveLine.text, match)) {
      const { ranges: liveRanges } = findLineRanges(liveLine.text, re)
      if (liveRanges.length > 0) {
        const adjTarget = adjustedTargetForIdentity(liveLine.text, match, target)
        const picked = pickClosestRange(liveRanges, adjTarget)
        const from = liveLine.from + picked.start
        const to = liveLine.from + picked.end
        if (from >= 0 && to >= from && to <= doc.length && to <= liveLine.to) {
          return { from, to, lineNumber: match.lineNumber, relocated: false }
        }
      }
    }
  }

  // Priority 2: relocate to the unique closest live line with original paragraph identity.
  let bestLine: LiveTextLine | null = null
  let bestLineNum = 0
  let bestRange: MatchRange | null = null
  let bestLineDist = Number.POSITIVE_INFINITY
  let bestDistCount = 0

  for (let n = 1; n <= doc.lines; n++) {
    const liveLine = doc.line(n)
    if (!lineMatchesOriginalIdentity(liveLine.text, match)) continue
    const { ranges: liveRanges } = findLineRanges(liveLine.text, re)
    if (liveRanges.length === 0) continue
    const dist = Math.abs(n - match.lineNumber)
    const adjTarget = adjustedTargetForIdentity(liveLine.text, match, target)
    if (dist < bestLineDist) {
      bestLineDist = dist
      bestDistCount = 1
      bestLine = liveLine
      bestLineNum = n
      bestRange = pickClosestRange(liveRanges, adjTarget)
    } else if (dist === bestLineDist) {
      bestDistCount++
    }
  }

  if (bestLine && bestRange) {
    if (bestDistCount > 1) return null
    const from = bestLine.from + bestRange.start
    const to = bestLine.from + bestRange.end
    if (from >= 0 && to >= from && to <= doc.length && to <= bestLine.to) {
      return { from, to, lineNumber: bestLineNum, relocated: true }
    }
    return null
  }

  return null
}

/** Converts Rust `metadata_search_pdf` document results into grouped `FileResult`s. */
export function pdfResultsToFileResults(docs: readonly PdfSearchDocumentResult[]): FileResult[] {
  const byPath = new Map<string, FileResult>()
  for (const doc of docs) {
    const converted: LineMatch[] = doc.matches.map((m) => ({
      line: m.snippet,
      lineNumber: m.page,
      ranges: m.ranges.map(([start, end]) => ({ start, end })),
      clippedStart: m.clippedStart,
      clippedEnd: m.clippedEnd,
      matchKind: m.kind,
      ...(m.annotationId ? { annotationId: m.annotationId } : {}),
      ...(m.annotationField ? { annotationField: m.annotationField } : {}),
    }))
    const existing = byPath.get(doc.path)
    if (existing) {
      existing.matches.push(...converted)
      existing.totalInFile += doc.totalInFile
    } else {
      byPath.set(doc.path, {
        path: doc.path,
        source: 'pdf',
        documentId: doc.documentId,
        matches: converted,
        totalInFile: doc.totalInFile,
      })
    }
  }
  return Array.from(byPath.values()).sort((a, b) => a.path.localeCompare(b.path))
}

/** Converts Rust `metadata_search_epub` document results into grouped `FileResult`s. */
export function epubResultsToFileResults(docs: readonly EpubSearchDocumentResult[]): FileResult[] {
  const byPath = new Map<string, FileResult>()
  for (const doc of docs) {
    const converted: LineMatch[] = doc.matches.map((m) => ({
      line: m.snippet,
      lineNumber: m.spineIndex + 1,
      spineIndex: m.spineIndex,
      chapterTitle: m.chapterTitle,
      ranges: m.ranges.map(([start, end]) => ({ start, end })),
      clippedStart: m.clippedStart,
      clippedEnd: m.clippedEnd,
      matchKind: m.kind,
      ...(m.annotationId ? { annotationId: m.annotationId } : {}),
      ...(m.annotationField ? { annotationField: m.annotationField } : {}),
    }))
    const existing = byPath.get(doc.path)
    if (existing) {
      existing.matches.push(...converted)
      existing.totalInFile += doc.totalInFile
    } else {
      byPath.set(doc.path, {
        path: doc.path,
        source: 'epub',
        documentId: doc.documentId,
        matches: converted,
        totalInFile: doc.totalInFile,
      })
    }
  }
  return Array.from(byPath.values()).sort((a, b) => a.path.localeCompare(b.path))
}

/** Merges open-document Markdown results, disk Markdown results, and indexed
 * PDF & EPUB results: open Markdown first (fresher), then disk Markdown
 * sorted by path, then PDF and EPUB results grouped by file and sorted by path.
 * Any path present in `openPaths` is excluded from `diskResults` even when the
 * open card currently has 0 matches (prevents stale/late disk hits from
 * resurrecting deleted matches, Issue #224). */
export function mergeResults(
  openResults: FileResult[],
  diskResults: FileResult[],
  pdfResults: FileResult[] = [],
  epubResults: FileResult[] = [],
  openPaths?: ReadonlySet<string>,
): FileResult[] {
  const seen = new Set(openResults.map((r) => r.path))
  const disk = diskResults
    .filter((r) => !seen.has(r.path) && !openPaths?.has(r.path))
    .sort((a, b) => a.path.localeCompare(b.path))
  for (const r of disk) seen.add(r.path)
  const pdf = pdfResults
    .filter((r) => !seen.has(r.path))
    .sort((a, b) => a.path.localeCompare(b.path))
  for (const r of pdf) seen.add(r.path)
  const epub = epubResults
    .filter((r) => !seen.has(r.path))
    .sort((a, b) => a.path.localeCompare(b.path))
  return [...openResults, ...disk, ...pdf, ...epub]
}

export function countTotals(results: FileResult[]): { files: number; matches: number } {
  return {
    files: results.length,
    matches: results.reduce((n, r) => n + r.totalInFile, 0),
  }
}

/** Clips a long line around its first match (§6.3): keeps at most ~300
 * chars, leading ellipsis when the clip cuts text before the match. */
export function clipLine(line: string, ranges: MatchRange[], maxLen = 300): LineMatch {
  if (line.length <= maxLen) return { line, lineNumber: 0, ranges }
  const first = ranges[0]?.start ?? 0
  const keepBefore = 40
  const start = Math.max(0, first - keepBefore)
  const clipped = line.slice(start, start + maxLen)
  const delta = start
  return {
    line: clipped,
    lineNumber: 0,
    ranges: ranges
      .map((r) => ({ start: r.start - delta, end: Math.min(clipped.length, r.end - delta) }))
      .filter((r) => r.end > 0 && r.start < clipped.length),
    clippedStart: start > 0,
    clippedEnd: start + clipped.length < line.length,
  }
}
