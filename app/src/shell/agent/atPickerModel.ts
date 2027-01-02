// Pure fuzzy matching & path sanitization model for unified Agent `@` picker (Issue #358).
// Reuses cached workspace file list to index both files and parent directories while
// strictly rejecting path traversal (`..`), absolute paths, control chars, and `.git/`.

import type { WorkspaceFile } from '../workspaceFiles'

export interface AtQueryMatch {
  /** Index of the leading `@` character in the composer text. */
  start: number
  /** Cursor end offset (exclusive). */
  end: number
  /** Substring after `@` up to cursor. */
  query: string
}

export interface AtCandidate {
  kind: 'file' | 'dir'
  /** Normalized workspace-relative path (forward slashes, no leading slash, no trailing slash). */
  relPath: string
  /** Display name (basename for files, folder name for directories). */
  name: string
  /** Parent directory path, empty string for root-level entries. */
  parentDir: string
}

export interface RankedAtCandidate extends AtCandidate {
  score: number
  /** Character indices inside `relPath` that matched the fuzzy query (for subtle highlight). */
  matchIndices: number[]
}

const DEFAULT_MAX_RESULTS = 18

/**
 * Strictly validates a workspace-relative path for `@` attachment:
 * - Rejects empty strings, NUL/CR/LF control characters
 * - Rejects absolute paths (`/foo`, `C:\foo`) and drive prefixes
 * - Rejects any `..` traversal segment
 * - Rejects `.git` internal metadata directory and any file inside `.git/`
 */
export function sanitizeAtCandidatePath(rawPath: string): string | null {
  const trimmed = rawPath.trim()
  if (!trimmed) return null
  if (/[\0\r\n]/.test(trimmed)) return null

  const normalized = trimmed.replace(/\\/g, '/')
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return null

  const rawParts = normalized.split('/')
  const cleanParts: string[] = []
  for (const seg of rawParts) {
    if (!seg || seg === '.') continue
    if (seg === '..') return null
    if (seg === '.git') return null
    cleanParts.push(seg)
  }
  if (cleanParts.length === 0) return null
  return cleanParts.join('/')
}

/**
 * Extracts an active `@query` token ending at `cursorPos`.
 * Triggers ONLY when `@` is at index 0 or immediately preceded by whitespace,
 * and contains no whitespace or additional `@` between `@` and `cursorPos`.
 */
export function extractAtQuery(text: string, cursorPos: number): AtQueryMatch | null {
  const clamped = Math.max(0, Math.min(cursorPos, text.length))
  const before = text.slice(0, clamped)
  const atIdx = before.lastIndexOf('@')
  if (atIdx < 0) return null
  if (atIdx > 0 && !/\s/.test(before[atIdx - 1])) return null
  const query = before.slice(atIdx + 1)
  if (/[\s@]/.test(query)) return null
  return { start: atIdx, end: clamped, query }
}

/**
 * Builds a deduplicated, sanitized list of workspace files AND derived directories.
 */
export function buildAtCandidates(
  files: readonly Pick<WorkspaceFile, 'relPath'>[],
  extraDirs: readonly string[] = [],
): AtCandidate[] {
  const seenFiles = new Set<string>()
  const seenDirs = new Set<string>()
  const out: AtCandidate[] = []

  const registerDir = (dirPath: string) => {
    const clean = sanitizeAtCandidatePath(dirPath)
    if (!clean || seenDirs.has(clean)) return
    seenDirs.add(clean)
    const slash = clean.lastIndexOf('/')
    out.push({
      kind: 'dir',
      relPath: clean,
      name: slash >= 0 ? clean.slice(slash + 1) : clean,
      parentDir: slash >= 0 ? clean.slice(0, slash) : '',
    })
  }

  for (const rawDir of extraDirs) {
    registerDir(rawDir)
  }

  for (const f of files) {
    const clean = sanitizeAtCandidatePath(f.relPath)
    if (!clean || seenFiles.has(clean)) continue
    seenFiles.add(clean)
    const slash = clean.lastIndexOf('/')
    out.push({
      kind: 'file',
      relPath: clean,
      name: slash >= 0 ? clean.slice(slash + 1) : clean,
      parentDir: slash >= 0 ? clean.slice(0, slash) : '',
    })

    // Register every ancestor directory so users can attach folders too.
    let cursor = slash
    while (cursor > 0) {
      registerDir(clean.slice(0, cursor))
      cursor = clean.lastIndexOf('/', cursor - 1)
    }
  }

  return out
}

function fuzzyScore(
  relPath: string,
  nameStart: number,
  query: string,
): {
  score: number
  indices: number[]
} | null {
  if (!query) return { score: 0, indices: [] }
  const target = relPath.toLowerCase()
  const needle = query.toLowerCase()

  // Fast subsequence scan collecting indices
  const indices: number[] = []
  let qi = 0
  for (let ti = 0; ti < target.length && qi < needle.length; ti++) {
    if (target[ti] === needle[qi]) {
      indices.push(ti)
      qi += 1
    }
  }
  if (qi !== needle.length) return null

  let score = 0
  const nameLower = target.slice(nameStart)
  if (nameLower === needle) score += 200
  else if (nameLower.startsWith(needle)) score += 120
  else if (target.startsWith(needle)) score += 90
  else if (nameLower.includes(needle)) score += 60

  // Reward contiguous runs & word/segment boundaries
  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i]
    if (idx >= nameStart) score += 8
    if (
      idx === 0 ||
      target[idx - 1] === '/' ||
      target[idx - 1] === '-' ||
      target[idx - 1] === '_' ||
      target[idx - 1] === '.'
    ) {
      score += 12
    }
    if (i > 0 && indices[i] === indices[i - 1] + 1) {
      score += 10
    }
  }

  // Prefer shorter paths slightly on ties
  score -= Math.min(40, target.length * 0.2)
  return { score, indices }
}

/**
 * Ranks workspace files & directories against the current `@query`.
 */
export function rankAtCandidates(
  candidates: readonly AtCandidate[],
  query: string,
  limit = DEFAULT_MAX_RESULTS,
): RankedAtCandidate[] {
  const trimmed = query.trim()
  if (!trimmed) {
    return candidates
      .slice()
      .sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'file' ? -1 : 1
        return a.relPath.localeCompare(b.relPath)
      })
      .slice(0, limit)
      .map((c) => ({ ...c, score: 0, matchIndices: [] }))
  }

  const ranked: RankedAtCandidate[] = []
  for (const c of candidates) {
    const nameStart = c.parentDir ? c.parentDir.length + 1 : 0
    const res = fuzzyScore(c.relPath, nameStart, trimmed)
    if (!res) continue
    ranked.push({
      ...c,
      score: res.score + (c.kind === 'file' ? 2 : 0),
      matchIndices: res.indices,
    })
  }

  ranked.sort((a, b) => b.score - a.score || a.relPath.localeCompare(b.relPath))
  return ranked.slice(0, limit)
}

/**
 * Removes the matched `@query` slice cleanly from the composer text and returns
 * the updated text + cursor offset (attachment is represented as a removable chip).
 */
export function replaceAtQuery(
  text: string,
  match: Pick<AtQueryMatch, 'start' | 'end'>,
): { text: string; cursor: number } {
  const before = text.slice(0, match.start)
  const after = text.slice(match.end)
  // Avoid leaving double spaces when removing `@query` between two words.
  if (before.endsWith(' ') && after.startsWith(' ')) {
    return {
      text: before + after.slice(1),
      cursor: before.length,
    }
  }
  return {
    text: before + after,
    cursor: before.length,
  }
}
