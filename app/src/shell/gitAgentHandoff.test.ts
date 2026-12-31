// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  browserPlatform,
  clearBrowserMockGitRepos,
  seedBrowserMockGitRepo,
} from '../platform/browser'
import type { GitFileDiffResult, GitStatusResult } from '../platform/types'
import { __setSettingsForTest } from '../settings/store'
import { resetAgentHandoffForTest } from './agentHandoff'
import { getAntigravityState, resetAntigravityStoreForTest } from './antigravityStore'
import { getCodexState, resetCodexStoreForTest } from './codexStore'
import {
  buildCommitChangesDigest,
  extractCommitMessageCandidate,
  formatFileDiffForAgent,
  hasConventionalCommitLine,
  requestAgentCommitMessage,
  requestAgentReviewFileDiff,
} from './gitAgentHandoff'
import { fillGitCommitMessage, getGitState, resetGitStoreForTests } from './gitStore'
import { getUi, setUi } from './uiStore'
import { gitCommands } from '../modules/git/commands'

function makeDiff(overrides: Partial<GitFileDiffResult> = {}): GitFileDiffResult {
  return {
    path: 'src/shell/GitPanel.tsx',
    staged: true,
    status: 'M',
    isBinary: false,
    isTooLarge: false,
    added: 2,
    deleted: 1,
    headShort: 'abc1234',
    oldLabel: 'HEAD',
    newLabel: 'Staged',
    hunks: [
      {
        header: '@@ -10,3 +10,4 @@',
        oldStart: 10,
        oldLines: 3,
        newStart: 10,
        newLines: 4,
        lines: [
          { kind: 'context', oldLine: 10, newLine: 10, content: 'const a = 1' },
          { kind: 'del', oldLine: 11, newLine: null, content: 'const b = 2' },
          { kind: 'add', oldLine: null, newLine: 11, content: 'const b = 3' },
          { kind: 'add', oldLine: null, newLine: 12, content: 'const c = 4' },
        ],
      },
    ],
    ...overrides,
  }
}

describe('gitAgentHandoff pure diff formatting, truncation & commit extraction (Issue #338)', () => {
  beforeEach(() => {
    clearBrowserMockGitRepos()
    resetGitStoreForTests()
    resetAntigravityStoreForTest()
    resetCodexStoreForTest()
    resetAgentHandoffForTest()
    __setSettingsForTest({ 'agent.defaultTarget': 'antigravity' })
    setUi({ workspaceRoot: '/ws', sidebarPanel: 'git', sidebarOpen: true, toast: null })
  })

  afterEach(() => {
    clearBrowserMockGitRepos()
    resetGitStoreForTests()
    resetAntigravityStoreForTest()
    resetCodexStoreForTest()
    resetAgentHandoffForTest()
    vi.restoreAllMocks()
  })

  it('formats standard text diffs and safely truncates huge diffs within maxChars', () => {
    const normal = formatFileDiffForAgent(makeDiff())
    expect(normal).toContain('# src/shell/GitPanel.tsx (staged, status=M, +2/-1)')
    expect(normal).toContain('@@ -10,3 +10,4 @@')
    expect(normal).toContain('-const b = 2')
    expect(normal).toContain('+const b = 3')

    const hugeLines = Array.from({ length: 300 }, (_, i) => ({
      kind: 'add' as const,
      oldLine: null,
      newLine: i + 1,
      content: `const generatedLine${i} = "${'x'.repeat(60)}"`,
    }))
    const huge = makeDiff({
      added: 300,
      deleted: 0,
      hunks: [
        {
          header: '@@ -1,0 +1,300 @@',
          oldStart: 1,
          oldLines: 0,
          newStart: 1,
          newLines: 300,
          lines: hugeLines,
        },
      ],
    })
    const bounded = formatFileDiffForAgent(huge, 420)
    expect(bounded.length).toBeLessThanOrEqual(420)
    expect(bounded.endsWith('... [truncated]')).toBe(true)
  })

  it('safely degrades binary, oversized, and empty-hunk diffs to metadata summaries', () => {
    const bin = formatFileDiffForAgent(
      makeDiff({ path: 'assets/logo.png', isBinary: true, hunks: [] }),
    )
    expect(bin).toContain('# assets/logo.png')
    expect(bin).toContain('[binary file')

    const large = formatFileDiffForAgent(
      makeDiff({ path: 'data/dump.csv', isTooLarge: true, hunks: [] }),
    )
    expect(large).toContain('# data/dump.csv')
    expect(large).toContain('[file diff too large')

    const empty = formatFileDiffForAgent(makeDiff({ path: 'empty.txt', hunks: [] }))
    expect(empty).toContain('[no text hunks]')
  })

  it('builds bounded commit digests and returns null on empty change sets', () => {
    expect(buildCommitChangesDigest({ scope: 'staged', files: [] })).toBeNull()

    const diffMap = new Map<string, GitFileDiffResult | null>([
      ['src/a.ts', makeDiff({ path: 'src/a.ts' })],
      ['img/pic.png', makeDiff({ path: 'img/pic.png', isBinary: true, hunks: [] })],
    ])
    const digest = buildCommitChangesDigest({
      branch: 'feat/338',
      scope: 'staged',
      files: [
        { path: 'src/a.ts', code: 'M' },
        { path: 'img/pic.png', code: 'A' },
      ],
      diffs: diffMap,
      maxTotalChars: 800,
    })
    expect(digest).not.toBeNull()
    expect(digest!).toContain('Scope: staged (2 files) · Branch: feat/338')
    expect(digest!).toContain('- [M] src/a.ts')
    expect(digest!).toContain('[binary file')
    expect(digest!.length).toBeLessThanOrEqual(800)
  })

  it('extracts Conventional Commit subjects from fenced blocks, inline code, and plain text', () => {
    expect(
      extractCommitMessageCandidate(
        '建议提交信息：\n```text\nfeat(git): add agent commit message generator\n\n- bounded diff digest\n```',
      ),
    ).toBe('feat(git): add agent commit message generator')

    expect(
      extractCommitMessageCandidate(
        '可以使用 `fix(diff): guard binary files during review` 提交。',
      ),
    ).toBe('fix(diff): guard binary files during review')

    expect(extractCommitMessageCandidate('docs(manual): append CF test cases')).toBe(
      'docs(manual): append CF test cases',
    )

    expect(hasConventionalCommitLine('Just a normal explanation without commit syntax.')).toBe(
      false,
    )
    expect(
      extractCommitMessageCandidate('Just a normal explanation without commit syntax.', {
        allowFallback: false,
      }),
    ).toBeNull()
    expect(
      extractCommitMessageCandidate('```\nUpdate git sidebar buttons\n```', {
        allowFallback: true,
      }),
    ).toBe('Update git sidebar buttons')
  })

  it('requestAgentCommitMessage prioritizes staged files, falls back to working changes, and marks draft request active', async () => {
    seedBrowserMockGitRepo('/ws', {
      branch: 'main',
      staged: [{ path: 'src/staged.ts', code: 'M' }],
      unstaged: [{ path: 'src/working.ts', code: 'M' }],
      diffs: {
        'staged:src/staged.ts': makeDiff({ path: 'src/staged.ts', staged: true }),
      },
    })
    const status = (await browserPlatform.gitStatus('/ws')) as GitStatusResult

    const res = await requestAgentCommitMessage({
      workspaceRoot: '/ws',
      status,
      plat: browserPlatform,
    })
    expect(res?.target).toBe('antigravity')
    expect(getGitState().commitDraftRequestActive).toBe(true)
    const agyDraft = getAntigravityState().composerDraft
    expect(agyDraft).toContain('Scope: staged (1 files)')
    expect(agyDraft).toContain('src/staged.ts')
    expect(agyDraft).not.toContain('src/working.ts')

    // Clean repo returns null cleanly without activating commit draft request
    resetGitStoreForTests()
    const cleanStatus: GitStatusResult = {
      ...status,
      staged: [],
      unstaged: [],
      untracked: [],
    }
    const cleanRes = await requestAgentCommitMessage({
      workspaceRoot: '/ws',
      status: cleanStatus,
      plat: browserPlatform,
    })
    expect(cleanRes).toBeNull()
    expect(getGitState().commitDraftRequestActive).toBe(false)
  })

  it('requestAgentReviewFileDiff routes bounded diff + relPath to preferred Agent (Codex or Antigravity)', async () => {
    __setSettingsForTest({ 'agent.defaultTarget': 'codex' })
    const res = await requestAgentReviewFileDiff({
      workspaceRoot: '/ws',
      relPath: 'docs/guide.md',
      staged: false,
      diff: makeDiff({ path: 'docs/guide.md', staged: false }),
      plat: browserPlatform,
    })
    expect(res.target).toBe('codex')
    const codex = getCodexState()
    expect(codex.composerContexts).toHaveLength(1)
    expect(codex.composerContexts[0].path).toBe('docs/guide.md')
    expect(codex.composerContexts[0].excerpt).toContain('# docs/guide.md (working')
    expect(codex.composerDraft).toContain('docs/guide.md')
  })

  it('fillGitCommitMessage fills draft, bumps focus sequence, wakes Git panel, and registers ADR 0002 commands', () => {
    setUi({ sidebarPanel: 'agent', activeAgentEngine: 'antigravity', sidebarOpen: true })
    fillGitCommitMessage('feat(git): wire agent commit helper')
    expect(getGitState().commitDraft).toBe('feat(git): wire agent commit helper')
    expect(getGitState().commitFocusSeq).toBe(1)
    expect(getGitState().commitDraftRequestActive).toBe(false)
    expect(getUi().sidebarPanel).toBe('git')

    const genHook = vi.fn()
    const reviewHook = vi.fn()
    const { commands } = gitCommands({
      generateCommitMessage: genHook,
      reviewActiveDiff: reviewHook,
    })
    const genCmd = commands.find((c) => c.id === 'agent.generateCommitMessage')
    const reviewCmd = commands.find((c) => c.id === 'agent.reviewActiveDiff')
    expect(genCmd?.palette).toBe(true)
    expect(reviewCmd?.palette).toBe(true)
    genCmd!.run({ editor: null, card: null })
    reviewCmd!.run({ editor: null, card: null })
    expect(genHook).toHaveBeenCalledTimes(1)
    expect(reviewHook).toHaveBeenCalledTimes(1)
  })
})
