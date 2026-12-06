// Global search model (§6.3): pure logic for querying open documents'
// unsaved text and merging with streamed Rust disk results. The Rust side
// scans files with grep crates; the frontend owns open documents (their
// in-memory text may be ahead of disk) and excludes them from the Rust scan.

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
  lineNumber: number // 1-based
  ranges: MatchRange[]
  /** True when the line text was clipped at the start (leading ellipsis). */
  clippedStart?: boolean
}

export interface FileResult {
  path: string
  /** 'open' = from an open card's in-memory text; 'disk' = from Rust scan. */
  source: 'open' | 'disk'
  matches: LineMatch[]
  totalInFile: number
}

/** Builds a RegExp from user options; null when the regex is invalid. */
export function buildSearchRegex(query: string, opts: SearchOptions): RegExp | null {
  if (!query) return null
  try {
    let pattern = opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (opts.wholeWord) pattern = `\\b(?:${pattern})\\b`
    return new RegExp(pattern, opts.caseSensitive ? 'g' : 'gi')
  } catch {
    return null
  }
}

/** Searches one in-memory text (an open card's current content). */
export function searchText(
  path: string,
  text: string,
  query: string,
  opts: SearchOptions,
  maxLines = 5,
): FileResult | null {
  const re = buildSearchRegex(query, opts)
  if (!re) return null
  const lines = text.split('\n')
  const matches: LineMatch[] = []
  let total = 0
  for (let i = 0; i < lines.length; i++) {
    re.lastIndex = 0
    const ranges: MatchRange[] = []
    let m: RegExpExecArray | null
    let guard = 0
    while ((m = re.exec(lines[i])) !== null && guard++ < 256) {
      ranges.push({ start: m.index, end: m.index + m[0].length })
      if (m[0].length === 0) re.lastIndex++
    }
    if (ranges.length) {
      total += ranges.length
      if (matches.length < maxLines) matches.push({ line: lines[i], lineNumber: i + 1, ranges })
    }
  }
  if (!total) return null
  return { path, source: 'open', matches, totalInFile: total }
}

/** Merges open-document results with disk results: open-doc first (fresher),
 * then disk results sorted by path. Disk entries duplicating an open path
 * never occur (they're excluded in Rust), but the merge is defensive. */
export function mergeResults(openResults: FileResult[], diskResults: FileResult[]): FileResult[] {
  const seen = new Set(openResults.map((r) => r.path))
  const disk = diskResults
    .filter((r) => !seen.has(r.path))
    .sort((a, b) => a.path.localeCompare(b.path))
  return [...openResults, ...disk]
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
