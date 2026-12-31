// Pure Split Diff row pairing and word-level inline diff highlighter for
// `GitDiffView` (ADR 0023, Issue #318). Zero external dependencies.

import type { GitDiffHunk, GitDiffLine } from '../../platform/types'

export interface DiffWordSegment {
  text: string
  changed: boolean
}

export interface SplitDiffCell {
  kind: 'context' | 'add' | 'del' | 'empty'
  lineNo: number | null
  content: string
  segments?: DiffWordSegment[]
}

export interface SplitDiffRow {
  left: SplitDiffCell
  right: SplitDiffCell
}

const MAX_INLINE_TOKENS = 180

/** Splits a line into word / whitespace / punctuation / CJK tokens for clean inline diffing. */
function tokenizeLine(line: string): string[] {
  const out: string[] = []
  const re = /(\s+|[A-Za-z0-9_]+|[\u4e00-\u9fff]|[^\sA-Za-z0-9_\u4e00-\u9fff]+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(line)) !== null) {
    out.push(m[0])
  }
  return out
}

function mergeSegments(segs: DiffWordSegment[]): DiffWordSegment[] {
  const merged: DiffWordSegment[] = []
  for (const s of segs) {
    if (!s.text) continue
    const last = merged[merged.length - 1]
    if (last && last.changed === s.changed) {
      last.text += s.text
    } else {
      merged.push({ ...s })
    }
  }
  return merged
}

/** Computes word-level inline diff segments for a paired (oldLine, newLine) modification. */
export function computeInlineWordDiff(
  oldLine: string,
  newLine: string,
): { oldSegments: DiffWordSegment[]; newSegments: DiffWordSegment[] } {
  if (oldLine === newLine) {
    return {
      oldSegments: [{ text: oldLine, changed: false }],
      newSegments: [{ text: newLine, changed: false }],
    }
  }
  const a = tokenizeLine(oldLine)
  const b = tokenizeLine(newLine)
  if (
    a.length === 0 ||
    b.length === 0 ||
    a.length > MAX_INLINE_TOKENS ||
    b.length > MAX_INLINE_TOKENS
  ) {
    return {
      oldSegments: oldLine ? [{ text: oldLine, changed: true }] : [],
      newSegments: newLine ? [{ text: newLine, changed: true }] : [],
    }
  }

  // Trim shared prefix/suffix before running LCS for O(1) fast path on localized edits.
  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++
  let suffix = 0
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++
  }

  const midA = a.slice(prefix, a.length - suffix)
  const midB = b.slice(prefix, b.length - suffix)

  const m = midA.length
  const n = midB.length
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (midA[i] === midB[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1]
      }
    }
  }

  const oldSegs: DiffWordSegment[] = []
  const newSegs: DiffWordSegment[] = []

  if (prefix > 0) {
    const pText = a.slice(0, prefix).join('')
    oldSegs.push({ text: pText, changed: false })
    newSegs.push({ text: pText, changed: false })
  }

  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (midA[i] === midB[j]) {
      oldSegs.push({ text: midA[i], changed: false })
      newSegs.push({ text: midB[j], changed: false })
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      oldSegs.push({ text: midA[i], changed: true })
      i++
    } else {
      newSegs.push({ text: midB[j], changed: true })
      j++
    }
  }
  while (i < m) oldSegs.push({ text: midA[i++], changed: true })
  while (j < n) newSegs.push({ text: midB[j++], changed: true })

  if (suffix > 0) {
    const sText = a.slice(a.length - suffix).join('')
    oldSegs.push({ text: sText, changed: false })
    newSegs.push({ text: sText, changed: false })
  }

  return {
    oldSegments: mergeSegments(oldSegs),
    newSegments: mergeSegments(newSegs),
  }
}

/** Converts a unified diff hunk into aligned Split Diff rows with inline word highlights. */
export function buildSplitDiffRows(hunk: GitDiffHunk): SplitDiffRow[] {
  const rows: SplitDiffRow[] = []
  const lines = hunk.lines
  let idx = 0

  while (idx < lines.length) {
    const line = lines[idx]
    if (line.kind === 'context') {
      rows.push({
        left: { kind: 'context', lineNo: line.oldLine, content: line.content },
        right: { kind: 'context', lineNo: line.newLine, content: line.content },
      })
      idx++
      continue
    }

    const dels: GitDiffLine[] = []
    const adds: GitDiffLine[] = []
    while (idx < lines.length && lines[idx].kind === 'del') {
      dels.push(lines[idx++])
    }
    while (idx < lines.length && lines[idx].kind === 'add') {
      adds.push(lines[idx++])
    }

    const count = Math.max(dels.length, adds.length)
    for (let k = 0; k < count; k++) {
      const d = dels[k]
      const a = adds[k]
      if (d && a) {
        const inline = computeInlineWordDiff(d.content, a.content)
        rows.push({
          left: {
            kind: 'del',
            lineNo: d.oldLine,
            content: d.content,
            segments: inline.oldSegments,
          },
          right: {
            kind: 'add',
            lineNo: a.newLine,
            content: a.content,
            segments: inline.newSegments,
          },
        })
      } else if (d) {
        rows.push({
          left: { kind: 'del', lineNo: d.oldLine, content: d.content },
          right: { kind: 'empty', lineNo: null, content: '' },
        })
      } else if (a) {
        rows.push({
          left: { kind: 'empty', lineNo: null, content: '' },
          right: { kind: 'add', lineNo: a.newLine, content: a.content },
        })
      }
    }
  }

  return rows
}
