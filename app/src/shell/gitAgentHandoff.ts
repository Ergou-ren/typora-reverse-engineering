// Git <-> Agent handoff helpers (Issue #338):
// - Pure bounded diff formatting & safe truncation (binary/oversized degradation, empty guards)
// - Commit-message change digest builder & Conventional Commit reply extractor
// - Thin orchestrators wired to the unified `sendToAgent` bus (`agentHandoff.ts`)

import { t } from '../i18n'
import { platform as defaultPlatform } from '../platform'
import type { GitFileDiffResult, GitFileStatus, GitStatusResult, Platform } from '../platform/types'
import {
  sendToAgent,
  type AgentContextAttachment,
  type AgentHandoffResult,
  type AgentHandoffTarget,
} from './agentHandoff'
import { setGitCommitDraftRequestActive } from './gitStore'
import { joinRepoPath } from './gitTreeModel'
import { notifyInfo } from './uiStore'

export const MAX_SINGLE_DIFF_CHARS = 3600
export const MAX_COMMIT_SUMMARY_FILES = 12
export const MAX_COMMIT_DIFF_PER_FILE_CHARS = 550
export const MAX_COMMIT_TOTAL_CHARS = 3400
export const MAX_COMMIT_LIST_FILES = 30
const MAX_COMMIT_SUBJECT_CHARS = 200

const TRUNCATION_SUFFIX = '\n... [truncated]'

const CONVENTIONAL_COMMIT_RE =
  /^(?:feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(?:\([a-zA-Z0-9_./-]+\))?!?:\s+\S+/

function truncateBounded(text: string, maxChars: number): string {
  const limit = Math.max(32, Math.floor(maxChars))
  if (text.length <= limit) return text
  const cut = Math.max(0, limit - TRUNCATION_SUFFIX.length)
  return `${text.slice(0, cut).trimEnd()}${TRUNCATION_SUFFIX}`
}

/**
 * Formats a single `GitFileDiffResult` into a bounded, LLM-friendly diff summary.
 * Safely degrades binary files, oversized files, and empty-hunk diffs without
 * ever dumping raw binary or unbounded diff payloads into prompts.
 */
export function formatFileDiffForAgent(
  diff: GitFileDiffResult,
  maxChars = MAX_SINGLE_DIFF_CHARS,
): string {
  const scopeLabel = diff.staged ? 'staged' : 'working'
  const header = `# ${diff.path} (${scopeLabel}, status=${diff.status}, +${diff.added}/-${diff.deleted})`

  if (diff.isBinary) {
    return truncateBounded(`${header}\n[binary file — diff content omitted]`, maxChars)
  }
  if (diff.isTooLarge) {
    return truncateBounded(`${header}\n[file diff too large — summary metadata only]`, maxChars)
  }
  if (diff.hunks.length === 0) {
    return truncateBounded(`${header}\n[no text hunks]`, maxChars)
  }

  const limit = Math.max(header.length + TRUNCATION_SUFFIX.length + 1, Math.floor(maxChars))
  const parts: string[] = [header]
  let totalLen = header.length
  let truncated = false

  for (const hunk of diff.hunks) {
    const hunkHeader = hunk.header.trimEnd()
    if (totalLen + 1 + hunkHeader.length + TRUNCATION_SUFFIX.length > limit) {
      truncated = true
      break
    }
    parts.push(hunkHeader)
    totalLen += 1 + hunkHeader.length

    for (const line of hunk.lines) {
      const prefix = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '
      const formatted = `${prefix}${line.content}`
      if (totalLen + 1 + formatted.length + TRUNCATION_SUFFIX.length > limit) {
        truncated = true
        break
      }
      parts.push(formatted)
      totalLen += 1 + formatted.length
    }
    if (truncated) break
  }

  const body = parts.join('\n')
  return truncated ? `${body}${TRUNCATION_SUFFIX}` : body
}

export interface CommitChangesDigestInput {
  branch?: string | null
  scope: 'staged' | 'working'
  files: readonly GitFileStatus[]
  diffs?: ReadonlyMap<string, GitFileDiffResult | null>
  maxTotalChars?: number
  maxFilesWithDiff?: number
  maxCharsPerFile?: number
}

/**
 * Assembles a bounded change digest from staged (or fallback working) files and
 * optional per-file diffs for Agent Conventional Commit generation.
 * Returns `null` when there are no changed files.
 */
export function buildCommitChangesDigest(input: CommitChangesDigestInput): string | null {
  const { files, scope } = input
  if (files.length === 0) return null

  const maxTotalChars = Math.max(200, Math.floor(input.maxTotalChars ?? MAX_COMMIT_TOTAL_CHARS))
  const maxFilesWithDiff = Math.max(
    0,
    Math.floor(input.maxFilesWithDiff ?? MAX_COMMIT_SUMMARY_FILES),
  )
  const maxCharsPerFile = Math.max(
    120,
    Math.floor(input.maxCharsPerFile ?? MAX_COMMIT_DIFF_PER_FILE_CHARS),
  )

  const headerParts = [`Scope: ${scope} (${files.length} files)`]
  if (input.branch) headerParts.push(`Branch: ${input.branch}`)

  const lines: string[] = [headerParts.join(' · '), 'Changed files:']
  const listed = files.slice(0, MAX_COMMIT_LIST_FILES)
  for (const f of listed) {
    lines.push(`- [${f.code}] ${f.path}`)
  }
  if (files.length > listed.length) {
    lines.push(`- ... (+${files.length - listed.length} more files)`)
  }

  let output = lines.join('\n')
  if (output.length >= maxTotalChars) {
    return truncateBounded(output, maxTotalChars)
  }

  if (input.diffs && input.diffs.size > 0 && maxFilesWithDiff > 0) {
    const snippets: string[] = []
    let remaining = maxTotalChars - output.length - 16
    let included = 0

    for (const file of files) {
      if (included >= maxFilesWithDiff || remaining <= 80) break
      const diff = input.diffs.get(file.path)
      if (!diff) continue
      const budget = Math.min(maxCharsPerFile, remaining)
      const snippet = formatFileDiffForAgent(diff, budget)
      if (snippet.length > remaining) break
      snippets.push(snippet)
      remaining -= snippet.length + 2
      included += 1
    }

    if (snippets.length > 0) {
      output = `${output}\n\nDiff excerpts:\n${snippets.join('\n\n')}`
    }
  }

  return truncateBounded(output, maxTotalChars)
}

function cleanCommitLine(raw: string): string {
  return raw
    .trim()
    .replace(/^[-*•>]\s+/, '')
    .replace(/^\*\*|\*\*$/g, '')
    .replace(/^`+|`+$/g, '')
    .replace(/^["'“”]|["'“”]$/g, '')
    .trim()
}

function findConventionalLineInBlock(text: string): string | null {
  for (const rawLine of text.split(/\r?\n/)) {
    const cleaned = cleanCommitLine(rawLine)
    if (cleaned && CONVENTIONAL_COMMIT_RE.test(cleaned)) {
      return cleaned.slice(0, MAX_COMMIT_SUBJECT_CHARS)
    }
  }
  return null
}

/**
 * Returns true if the Agent reply contains an explicit Conventional Commit line.
 */
export function hasConventionalCommitLine(replyText: string): boolean {
  return extractCommitMessageCandidate(replyText, { allowFallback: false }) !== null
}

/**
 * Extracts a clean, single-line Conventional Commit subject candidate from an
 * Agent reply so the user can fill it into the Git Commit input in one click.
 *
 * Priority:
 * 1. Explicit Conventional Commit line inside a fenced code block (``` ... ```)
 * 2. Explicit Conventional Commit line anywhere in the reply (including inline backticks)
 * 3. First non-empty line inside a fenced code block (when `allowFallback` is true)
 * 4. First clean non-empty line of the reply (when `allowFallback` is true)
 */
export function extractCommitMessageCandidate(
  replyText: string,
  opts: { allowFallback?: boolean } = {},
): string | null {
  const text = replyText.trim()
  if (!text) return null

  const fencedBlocks: string[] = []
  for (const match of text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) {
    const body = match[1]?.trim()
    if (body) fencedBlocks.push(body)
  }

  // 1. Conventional Commit inside fenced code block
  for (const block of fencedBlocks) {
    const hit = findConventionalLineInBlock(block)
    if (hit) return hit
  }

  // 2. Inline backtick Conventional Commit snippet (`feat(git): ...`)
  for (const match of text.matchAll(/`([^`\r\n]{4,200})`/g)) {
    const cleaned = cleanCommitLine(match[1] ?? '')
    if (cleaned && CONVENTIONAL_COMMIT_RE.test(cleaned)) {
      return cleaned.slice(0, MAX_COMMIT_SUBJECT_CHARS)
    }
  }

  // 3. Unfenced Conventional Commit line anywhere in reply
  const directHit = findConventionalLineInBlock(text)
  if (directHit) return directHit

  if (!opts.allowFallback) return null

  // 4. First non-empty line in a fenced code block
  for (const block of fencedBlocks) {
    const first = block
      .split(/\r?\n/)
      .map(cleanCommitLine)
      .find((line) => line.length > 0)
    if (first) return first.slice(0, MAX_COMMIT_SUBJECT_CHARS)
  }

  // 5. Fallback to first clean non-empty prose line (skipping markdown headings)
  const firstLine = text
    .split(/\r?\n/)
    .map((line) => cleanCommitLine(line.replace(/^#+\s+/, '')))
    .find((line) => line.length > 0 && !line.endsWith(':') && !line.endsWith('：'))
  if (firstLine) return firstLine.slice(0, MAX_COMMIT_SUBJECT_CHARS)

  return null
}

/**
 * Collects bounded staged (or fallback working) diff summaries via `plat.gitFileDiff`
 * and sends a Conventional Commit generation request to the preferred Agent.
 */
export async function requestAgentCommitMessage(opts: {
  workspaceRoot: string
  status: GitStatusResult | null
  plat?: Platform
  target?: AgentHandoffTarget
}): Promise<AgentHandoffResult | null> {
  const plat = opts.plat ?? defaultPlatform
  const status = opts.status
  if (!status || !status.isRepo) {
    notifyInfo(t('git.agent.noChangesForCommit'))
    return null
  }

  const hasStaged = status.staged.length > 0
  const scope: 'staged' | 'working' = hasStaged ? 'staged' : 'working'
  const files: GitFileStatus[] = hasStaged
    ? status.staged
    : [...status.unstaged, ...status.untracked]

  if (files.length === 0) {
    notifyInfo(t('git.agent.noChangesForCommit'))
    return null
  }

  const diffs = new Map<string, GitFileDiffResult | null>()
  const filesToDiff = files.slice(0, MAX_COMMIT_SUMMARY_FILES)
  await Promise.all(
    filesToDiff.map(async (file) => {
      try {
        const res = await plat.gitFileDiff(opts.workspaceRoot, file.path, hasStaged)
        diffs.set(file.path, res)
      } catch {
        diffs.set(file.path, null)
      }
    }),
  )

  const digest = buildCommitChangesDigest({
    branch: status.detached ? (status.headShort ? `@${status.headShort}` : 'HEAD') : status.branch,
    scope,
    files,
    diffs,
  })
  if (!digest) {
    notifyInfo(t('git.agent.noChangesForCommit'))
    return null
  }

  setGitCommitDraftRequestActive(true)

  const context: AgentContextAttachment = {
    kind: 'diff',
    label: hasStaged ? 'git-staged-changes.diff' : 'git-working-changes.diff',
    excerpt: digest,
  }

  return sendToAgent(
    {
      target: opts.target,
      contexts: [context],
      prompt: t('git.agent.commitPrompt'),
      autoSend: true,
      source: 'git:generate-commit-message',
    },
    plat,
  )
}

/**
 * Loads (or reuses) a single file's bounded diff and sends it to the preferred
 * Agent to review for regressions, edge cases, and prose/code typos.
 */
export async function requestAgentReviewFileDiff(opts: {
  workspaceRoot: string
  relPath: string
  staged: boolean
  diff?: GitFileDiffResult | null
  plat?: Platform
  target?: AgentHandoffTarget
}): Promise<AgentHandoffResult> {
  const plat = opts.plat ?? defaultPlatform
  let diffResult = opts.diff ?? null

  if (!diffResult) {
    try {
      diffResult = await plat.gitFileDiff(opts.workspaceRoot, opts.relPath, opts.staged)
    } catch {
      diffResult = null
    }
  }

  const scopeLabel = opts.staged ? t('git.diff.badgeStaged') : t('git.diff.badgeUnstaged')
  const excerpt = diffResult
    ? formatFileDiffForAgent(diffResult, MAX_SINGLE_DIFF_CHARS)
    : `# ${opts.relPath} (${opts.staged ? 'staged' : 'working'})\n[diff preview unavailable — inspect workspace file directly]`

  const context: AgentContextAttachment = {
    kind: 'diff',
    relPath: opts.relPath,
    absPath: joinRepoPath(opts.workspaceRoot, opts.relPath, plat.os),
    excerpt,
    label: opts.relPath,
  }

  return sendToAgent(
    {
      target: opts.target,
      contexts: [context],
      prompt: t('git.agent.reviewDiffPrompt', { path: opts.relPath, scope: scopeLabel }),
      autoSend: true,
      source: 'git:review-diff',
    },
    plat,
  )
}
