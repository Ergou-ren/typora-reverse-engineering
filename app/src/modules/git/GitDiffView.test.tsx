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
import { setUi } from '../../shell/uiStore'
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
})
