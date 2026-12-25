// Global search model (§6.3, ADR 0005 §2.5, ADR 0009 §2.6, ADR 0016 §2.4):
// pure logic for querying open documents' unsaved text and merging with
// streamed Rust disk Markdown results and indexed SQLite FTS5/annotation PDF
// & EPUB results.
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

function searchPattern(query: string, opts: SearchOptions): string {
  let pattern = opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (opts.wholeWord) pattern = `\\b(?:${pattern})\\b`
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
  const flags = opts.caseSensitive ? 'g' : 'gi'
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
}

export interface LiveTextDoc {
  readonly lines: number
  readonly length: number
  line(n: number): LiveTextLine
}

export interface ResolvedMarkdownMatch {
  from: number
  to: number
  lineNumber: number
  relocated: boolean
}

function findLineRanges(line: string, re: RegExp): MatchRange[] {
  re.lastIndex = 0
  const ranges: MatchRange[] = []
  let m: RegExpExecArray | null
  let guard = 0
  while ((m = re.exec(line)) !== null && guard++ < 256) {
    ranges.push({ start: m.index, end: m.index + m[0].length })
    if (m[0].length === 0) re.lastIndex++
  }
  return ranges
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
): FileResult | null {
  const re = buildSearchRegex(query, opts)
  if (!re) return null
  const matches: LineMatch[] = []
  let total = 0
  let lineNumber = 0
  for (const line of lines) {
    lineNumber++
    const ranges = findLineRanges(line, re)
    if (ranges.length) {
      total += ranges.length
      if (matches.length < maxLines) matches.push({ line, lineNumber, ranges })
    }
  }
  if (!total) return null
  return { path, source: 'open', matches, totalInFile: total }
}

/** Searches one in-memory text (an open card's current content). */
export function searchText(
  path: string,
  text: string,
  query: string,
  opts: SearchOptions,
  maxLines = 5,
): FileResult | null {
  return searchIterableLines(path, text.split('\n'), query, opts, maxLines)
}

/** Searches a CodeMirror `Text` document line-by-line via `iterLines()` when
 * available, avoiding whole-document `doc.toString()` copies (ADR 0001 §6). */
export function searchDoc(
  path: string,
  doc: SearchableTextDoc,
  query: string,
  opts: SearchOptions,
  maxLines = 5,
): FileResult | null {
  if (typeof doc.iterLines === 'function') {
    return searchIterableLines(path, doc.iterLines(), query, opts, maxLines)
  }
  return searchText(path, doc.toString(), query, opts, maxLines)
}

/**
 * Verifies a clicked search hit against the live CodeMirror document before
 * dispatching a selection or highlight (Issue #224):
 * - First re-matches on `match.lineNumber` (handling same-line column shifts
 *   while guaranteeing exact in-bounds coordinates).
 * - If the hit moved to another line (e.g. lines inserted/deleted above it
 *   before idle refresh), relocates to the closest live line with matching
 *   line text that still satisfies `query`/`opts`.
 * - Returns `null` when the hit no longer exists — callers must NOT clamp
 *   stale offsets to line end or select unrelated text.
 */
export function resolveMarkdownMatchInDoc(
  doc: LiveTextDoc,
  match: LineMatch,
  query: string,
  opts: SearchOptions,
): ResolvedMarkdownMatch | null {
  const re = buildSearchRegex(query, opts)
  if (!re || doc.lines <= 0) return null
  const target: MatchRange = match.ranges[0] ?? { start: 0, end: 0 }

  if (match.lineNumber >= 1 && match.lineNumber <= doc.lines) {
    const liveLine = doc.line(match.lineNumber)
    const liveRanges = findLineRanges(liveLine.text, re)
    if (liveRanges.length > 0) {
      const picked = pickClosestRange(liveRanges, target)
      const from = liveLine.from + picked.start
      const to = liveLine.from + picked.end
      if (from >= 0 && to >= from && to <= doc.length && to <= liveLine.to) {
        const exact =
          picked.start === target.start && picked.end === target.end && liveLine.text === match.line
        return { from, to, lineNumber: match.lineNumber, relocated: !exact }
      }
    }
  }

  // Relocate when lines were inserted/deleted above an unchanged matching line.
  const isClipped = Boolean(match.clippedStart || match.clippedEnd)
  let bestLine: LiveTextLine | null = null
  let bestLineNum = 0
  let bestRange: MatchRange | null = null
  let bestLineDist = Number.POSITIVE_INFINITY

  for (let n = 1; n <= doc.lines; n++) {
    const liveLine = doc.line(n)
    const sameText = isClipped ? liveLine.text.includes(match.line) : liveLine.text === match.line
    if (!sameText) continue
    const liveRanges = findLineRanges(liveLine.text, re)
    if (liveRanges.length === 0) continue
    const dist = Math.abs(n - match.lineNumber)
    if (dist < bestLineDist) {
      bestLineDist = dist
      bestLine = liveLine
      bestLineNum = n
      bestRange = pickClosestRange(liveRanges, target)
    }
  }

  if (!bestLine || !bestRange) return null
  const from = bestLine.from + bestRange.start
  const to = bestLine.from + bestRange.end
  if (from < 0 || to < from || to > doc.length || to > bestLine.to) return null
  return { from, to, lineNumber: bestLineNum, relocated: true }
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
      .map((r) => ({ start: r.start - delta, end: r.end - delta }))
      .filter((r) => r.end > 0 && r.start < clipped.length),
    clippedStart: start > 0,
  }
}
