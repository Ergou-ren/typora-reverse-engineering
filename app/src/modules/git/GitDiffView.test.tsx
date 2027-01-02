// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  browserPlatform,
  clearBrowserMockGitRepos,
  seedBrowserMockGitRepo,
} from '../../platform/browser'
import { __setSettingsForTest } from '../../settings/store'
import { resetAgentHandoffForTest } from '../../shell/agentHandoff'
import { getAntigravityState, resetAntigravityStoreForTest } from '../../shell/antigravityStore'
import { resetGitStoreForTests } from '../../shell/gitStore'
import { getUi, resolveConfirmDialog, setUi } from '../../shell/uiStore'
import { GitDiffView } from './GitDiffView'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('GitDiffView (ADR 0023, Issue #318)', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    clearBrowserMockGitRepos()
    resetGitStoreForTests()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    clearBrowserMockGitRepos()
    resetGitStoreForTests()
  })

  it('defaults to Split Diff with word-level inline highlights, toggles Unified mode, stages, and opens original file', async () => {
    seedBrowserMockGitRepo('/ws', {
      branch: 'main',
      headShort: '395745d',
      unstaged: [{ path: 'docs/arch.md', code: 'M' }],
      diffs: {
        'working:docs/arch.md': {
          path: 'docs/arch.md',
          staged: false,
          status: 'M',
          isBinary: false,
          isTooLarge: false,
          added: 2,
          deleted: 1,
          headShort: '395745d',
          oldLabel: 'Index',
          newLabel: 'Working Tree',
          hunks: [
            {
              header: '@@ -10,2 +10,3 @@',
              oldStart: 10,
              oldLines: 2,
              newStart: 10,
              newLines: 3,
              lines: [
                { kind: 'context', oldLine: 10, newLine: 10, content: 'Header' },
                { kind: 'del', oldLine: 11, newLine: null, content: 'Use external git CLI' },
                { kind: 'add', oldLine: null, newLine: 11, content: 'Use embedded git2 library' },
                { kind: 'add', oldLine: null, newLine: 12, content: 'Zero system git dependency' },
              ],
            },
          ],
        },
      },
    })

    const onStagedChange = vi.fn()
    const onOpenOriginal = vi.fn()

    await act(async () => {
      root.render(
        <GitDiffView
          platform={browserPlatform}
          workspaceRoot="/ws"
          relPath="docs/arch.md"
          staged={false}
          onStagedChange={onStagedChange}
          onOpenOriginal={onOpenOriginal}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    // Defaults to Split Diff mode with +2 -1 stats and inline <mark> highlights
    expect(
      container.querySelector('[data-testid="git-diff-view"]')?.getAttribute('data-diff-mode'),
    ).toBe('split')
    expect(container.querySelector('[data-testid="git-diff-split-body"]')).toBeTruthy()
    expect(container.querySelector('[data-testid="git-diff-stats"]')?.textContent).toContain('+2')
    expect(container.querySelectorAll('mark.wb-gitdiff-mark-del').length).toBeGreaterThan(0)
    expect(container.querySelectorAll('mark.wb-gitdiff-mark-add').length).toBeGreaterThan(0)

    // Switch to Unified mode
    act(() => {
      ;(container.querySelector('[data-diff-mode-btn="unified"]') as HTMLButtonElement).click()
    })
    expect(container.querySelector('[data-testid="git-diff-unified-body"]')).toBeTruthy()

    // Click Open Original File
    act(() => {
      ;(container.querySelector('[data-action="git-diff-open-file"]') as HTMLButtonElement).click()
    })
    expect(onOpenOriginal).toHaveBeenCalledWith('/ws/docs/arch.md')

    // Click Stage button
    await act(async () => {
      ;(
        container.querySelector('[data-action="git-diff-toggle-stage"]') as HTMLButtonElement
      ).click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(onStagedChange).toHaveBeenCalledWith(true)
  })

  it('renders safe fallback states for binary and oversized files', async () => {
    seedBrowserMockGitRepo('/ws', {
      branch: 'main',
      diffs: {
        'working:img.png': {
          path: 'img.png',
          staged: false,
          status: 'U',
          isBinary: true,
          isTooLarge: false,
          added: 0,
          deleted: 0,
          headShort: '395745d',
          oldLabel: 'HEAD',
          newLabel: 'Working Tree',
          hunks: [],
        },
        'working:huge.csv': {
          path: 'huge.csv',
          staged: false,
          status: 'M',
          isBinary: false,
          isTooLarge: true,
          added: 0,
          deleted: 0,
          headShort: '395745d',
          oldLabel: 'Index',
          newLabel: 'Working Tree',
          hunks: [],
        },
      },
    })

    await act(async () => {
      root.render(
        <GitDiffView
          platform={browserPlatform}
          workspaceRoot="/ws"
          relPath="img.png"
          staged={false}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelector('[data-testid="git-diff-binary"]')).toBeTruthy()

    await act(async () => {
      root.render(
        <GitDiffView
          platform={browserPlatform}
          workspaceRoot="/ws"
          relPath="huge.csv"
          staged={false}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelector('[data-testid="git-diff-large"]')).toBeTruthy()
  })

  it('sends relPath, staged state, and bounded diff summary to preferred Agent from header "Review Diff with Agent" button (Issue #338)', async () => {
    resetAntigravityStoreForTest()
    resetAgentHandoffForTest()
    __setSettingsForTest({ 'agent.defaultTarget': 'antigravity' })
    setUi({ workspaceRoot: '/ws', sidebarPanel: 'git', sidebarOpen: true })

    seedBrowserMockGitRepo('/ws', {
      branch: 'main',
      staged: [{ path: 'docs/arch.md', code: 'M' }],
      diffs: {
        'staged:docs/arch.md': {
          path: 'docs/arch.md',
          staged: true,
          status: 'M',
          isBinary: false,
          isTooLarge: false,
          added: 1,
          deleted: 1,
          headShort: '395745d',
          oldLabel: 'HEAD',
          newLabel: 'Staged',
          hunks: [
            {
              header: '@@ -2,2 +2,2 @@',
              oldStart: 2,
              oldLines: 2,
              newStart: 2,
              newLines: 2,
              lines: [
                { kind: 'del', oldLine: 2, newLine: null, content: 'old wording' },
                { kind: 'add', oldLine: null, newLine: 2, content: 'new wording' },
              ],
            },
          ],
        },
        'working:img.png': {
          path: 'img.png',
          staged: false,
          status: 'U',
          isBinary: true,
          isTooLarge: false,
          added: 0,
          deleted: 0,
          headShort: '395745d',
          oldLabel: 'HEAD',
          newLabel: 'Working Tree',
          hunks: [],
        },
      },
    })

    await act(async () => {
      root.render(
        <GitDiffView
          platform={browserPlatform}
          workspaceRoot="/ws"
          relPath="docs/arch.md"
          staged={true}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    const reviewBtn = container.querySelector<HTMLButtonElement>(
      '[data-action="git-diff-review-agent"]',
    )!
    expect(reviewBtn).not.toBeNull()
    expect(reviewBtn.disabled).toBe(false)

    await act(async () => {
      reviewBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(getAntigravityState().composerAttachments).toEqual([{ relPath: 'docs/arch.md' }])
    expect(getAntigravityState().composerDraft).toContain(
      '# docs/arch.md (staged, status=M, +1/-1)',
    )
    expect(getAntigravityState().composerDraft).toContain('+new wording')

    // Binary file safely degrades to metadata summary
    resetAntigravityStoreForTest()
    await act(async () => {
      root.render(
        <GitDiffView
          platform={browserPlatform}
          workspaceRoot="/ws"
          relPath="img.png"
          staged={false}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-action="git-diff-review-agent"]')!.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(getAntigravityState().composerAttachments).toEqual([{ relPath: 'img.png' }])
    expect(getAntigravityState().composerDraft).toContain('[binary file')

    resetAntigravityStoreForTest()
    resetAgentHandoffForTest()
  })

  it('supports hunk-level stage, unstage, and confirmed discard actions with automatic refresh (Issue #359)', async () => {
    setUi({ workspaceRoot: '/ws', confirmDialog: null })
    seedBrowserMockGitRepo('/ws', {
      branch: 'main',
      headShort: '395745d',
      staged: [{ path: 'docs/guide.md', code: 'M' }],
      unstaged: [{ path: 'docs/guide.md', code: 'M' }],
      untracked: [],
      recentCommits: [],
      diffs: {
        'working:docs/guide.md': {
          path: 'docs/guide.md',
          staged: false,
          status: 'M',
          isBinary: false,
          isTooLarge: false,
          added: 2,
          deleted: 2,
          headShort: '395745d',
          oldLabel: 'Index',
          newLabel: 'Working Tree',
          hunks: [
            {
              header: '@@ -1,1 +1,1 @@',
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 1,
              lines: [
                { kind: 'del', oldLine: 1, newLine: null, content: 'old 1' },
                { kind: 'add', oldLine: null, newLine: 1, content: 'new 1' },
              ],
            },
            {
              header: '@@ -20,1 +20,1 @@',
              oldStart: 20,
              oldLines: 1,
              newStart: 20,
              newLines: 1,
              lines: [
                { kind: 'del', oldLine: 20, newLine: null, content: 'old 20' },
                { kind: 'add', oldLine: null, newLine: 20, content: 'new 20' },
              ],
            },
          ],
        },
        'staged:docs/guide.md': {
          path: 'docs/guide.md',
          staged: true,
          status: 'M',
          isBinary: false,
          isTooLarge: false,
          added: 1,
          deleted: 1,
          headShort: '395745d',
          oldLabel: 'HEAD',
          newLabel: 'Staged',
          hunks: [
            {
              header: '@@ -5,1 +5,1 @@',
              oldStart: 5,
              oldLines: 1,
              newStart: 5,
              newLines: 1,
              lines: [
                { kind: 'del', oldLine: 5, newLine: null, content: 'old 5' },
                { kind: 'add', oldLine: null, newLine: 5, content: 'new 5' },
              ],
            },
          ],
        },
      },
    })

    const stageHunkSpy = vi.spyOn(browserPlatform, 'gitStageHunk')
    const discardHunkSpy = vi.spyOn(browserPlatform, 'gitDiscardHunk')
    const unstageHunkSpy = vi.spyOn(browserPlatform, 'gitUnstageHunk')

    await act(async () => {
      root.render(
        <GitDiffView
          platform={browserPlatform}
          workspaceRoot="/ws"
          relPath="docs/guide.md"
          staged={false}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    // Working diff shows 2 hunks, each with Stage Hunk & Discard Hunk buttons
    const stageBtns = container.querySelectorAll<HTMLButtonElement>(
      '[data-action="git-hunk-stage"]',
    )
    const discardBtns = container.querySelectorAll<HTMLButtonElement>(
      '[data-action="git-hunk-discard"]',
    )
    expect(stageBtns.length).toBe(2)
    expect(discardBtns.length).toBe(2)

    // Stage hunk 0 -> removes hunk 0 and leaves 1 hunk
    await act(async () => {
      stageBtns[0].click()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(stageHunkSpy).toHaveBeenCalledWith('/ws', 'docs/guide.md', 0)
    expect(container.querySelectorAll('[data-action="git-hunk-stage"]').length).toBe(1)

    // Discard remaining hunk 0 -> opens danger confirm dialog; cancelling does not call discard
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-action="git-hunk-discard"]')!.click()
      await Promise.resolve()
    })
    expect(getUi().confirmDialog?.tone).toBe('danger')
    await act(async () => {
      resolveConfirmDialog(false)
      await Promise.resolve()
    })
    expect(discardHunkSpy).not.toHaveBeenCalled()

    // Confirming discard removes the last hunk and transitions cleanly to empty state
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-action="git-hunk-discard"]')!.click()
      await Promise.resolve()
    })
    await act(async () => {
      resolveConfirmDialog(true)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(discardHunkSpy).toHaveBeenCalledWith('/ws', 'docs/guide.md', 0)
    expect(container.querySelector('[data-testid="git-diff-empty"]')).not.toBeNull()

    // Staged diff shows Unstage Hunk button and calls gitUnstageHunk
    await act(async () => {
      root.render(
        <GitDiffView
          platform={browserPlatform}
          workspaceRoot="/ws"
          relPath="docs/guide.md"
          staged={true}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })
    const unstageBtn = container.querySelector<HTMLButtonElement>(
      '[data-action="git-hunk-unstage"]',
    )!
    expect(unstageBtn).not.toBeNull()
    expect(container.querySelector('[data-action="git-hunk-discard"]')).toBeNull()

    await act(async () => {
      unstageBtn.click()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(unstageHunkSpy).toHaveBeenCalledWith('/ws', 'docs/guide.md', 0)

    stageHunkSpy.mockRestore()
    discardHunkSpy.mockRestore()
    unstageHunkSpy.mockRestore()
  })

  it('renders historical commit diff in read-only mode without stage/hunk write actions (Issue #359)', async () => {
    seedBrowserMockGitRepo('/ws', {
      branch: 'main',
      headShort: 'abcdef1',
      staged: [],
      unstaged: [],
      untracked: [],
      recentCommits: [],
      commitDiffs: {
        abcdef1234567890: {
          sha: 'abcdef1234567890',
          shortSha: 'abcdef1',
          title: 'feat: historical change',
          body: '',
          author: 'Alice',
          timestamp: 1_700_000_000,
          files: [{ path: 'docs/history.md', code: 'M', added: 1, deleted: 1 }],
          selectedFile: {
            path: 'docs/history.md',
            staged: false,
            status: 'M',
            isBinary: false,
            isTooLarge: false,
            added: 1,
            deleted: 1,
            headShort: 'abcdef1',
            oldLabel: '1111111',
            newLabel: 'abcdef1',
            hunks: [
              {
                header: '@@ -1,1 +1,1 @@',
                oldStart: 1,
                oldLines: 1,
                newStart: 1,
                newLines: 1,
                lines: [
                  { kind: 'del', oldLine: 1, newLine: null, content: 'before' },
                  { kind: 'add', oldLine: null, newLine: 1, content: 'after' },
                ],
              },
            ],
          },
        },
      },
    })

    await act(async () => {
      root.render(
        <GitDiffView
          platform={browserPlatform}
          workspaceRoot="/ws"
          relPath="docs/history.md"
          staged={false}
          commitSha="abcdef1234567890"
          commitTitle="feat: historical change"
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(
      container.querySelector('[data-testid="git-diff-view"]')?.getAttribute('data-diff-history'),
    ).toBe('true')
    expect(container.querySelector('[data-testid="git-diff-commit-sha"]')?.textContent).toBe(
      'abcdef1',
    )
    expect(container.textContent).toContain('feat: historical change')
    // All write actions hidden in historical read-only mode
    expect(container.querySelector('[data-action="git-diff-toggle-stage"]')).toBeNull()
    expect(container.querySelector('[data-action="git-diff-review-agent"]')).toBeNull()
    expect(container.querySelector('[data-action="git-hunk-stage"]')).toBeNull()
    expect(container.querySelector('[data-action="git-hunk-unstage"]')).toBeNull()
    expect(container.querySelector('[data-action="git-hunk-discard"]')).toBeNull()
  })
})
