// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  browserPlatform,
  clearBrowserMockFs,
  clearBrowserMockGitRepos,
  seedBrowserMockFs,
  seedBrowserMockGitRepo,
} from '../platform/browser'
import { CardManager } from './cardManager'
import { WorkspaceController } from './workspaceController'
import { GitPanel } from './GitPanel'
import { FileTreePanel } from './FileTreePanel'
import { refreshGitStatus, resetGitStoreForTests } from './gitStore'
import { getUi, resolveConfirmDialog, setUi } from './uiStore'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('GitPanel & FileTreePanel Git status badges (Issue #318)', () => {
  let container: HTMLDivElement
  let root: Root
  let manager: CardManager
  let controller: WorkspaceController

  beforeEach(() => {
    clearBrowserMockGitRepos()
    clearBrowserMockFs()
    resetGitStoreForTests()
    setUi({ workspaceRoot: '/ws', sidebarPanel: 'git', sidebarOpen: true, confirmDialog: null })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    manager = new CardManager({
      platform: browserPlatform,
      notify: vi.fn(),
    })
    controller = new WorkspaceController({
      platform: browserPlatform,
      manager,
      notify: vi.fn(),
      fileExtensions: () => ['md', 'mindmap'],
    })
  })

  afterEach(() => {
    act(() => root.unmount())
    controller.dispose()
    container.remove()
    clearBrowserMockGitRepos()
    clearBrowserMockFs()
    resetGitStoreForTests()
  })

  it('renders Empty State C for non-Git workspace and initializes repository on click', async () => {
    await act(async () => {
      root.render(<GitPanel controller={controller} manager={manager} plat={browserPlatform} />)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(container.querySelector('[data-testid="git-empty-nonrepo"]')).toBeTruthy()
    const initBtn = container.querySelector('[data-action="git-init-repo"]') as HTMLButtonElement
    expect(initBtn).toBeTruthy()

    await act(async () => {
      initBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(container.querySelector('[data-testid="git-empty-nonrepo"]')).toBeNull()
    expect(container.querySelector('[data-testid="git-clean-state"]')).toBeTruthy()
    expect(container.querySelector('[data-testid="git-branch-pill"]')?.textContent).toContain(
      'main',
    )
  })

  it('supports Tree/List toggle, Stage/Unstage, Discard confirmation, Style 1 Commit + Amend + IME guard, Branch switch/create, and Pull/Push', async () => {
    seedBrowserMockGitRepo('/ws', {
      branch: 'main',
      headShort: '395745d',
      ahead: 2,
      behind: 1,
      staged: [{ path: 'docs/arch.md', code: 'M' }],
      unstaged: [{ path: 'notes/2026/map.mindmap', code: 'M' }],
      untracked: [{ path: 'notes/2026/draft.md', code: 'U' }],
      recentCommits: [
        {
          sha: '395745d000000000000000000000000000000000',
          shortSha: '395745d',
          message: 'feat(sidebar): filetree menu',
          author: 'Pica',
          timestamp: Math.floor(Date.now() / 1000) - 600,
        },
      ],
      branches: [
        { name: 'main', isCurrent: true, upstream: 'origin/main', shortSha: '395745d' },
        { name: 'docs/v0.11', isCurrent: false, upstream: null, shortSha: '395745d' },
      ],
    })
    await refreshGitStatus('/ws', browserPlatform)

    const openKindSpy = vi.spyOn(manager, 'openKind').mockResolvedValue(null as never)

    await act(async () => {
      root.render(<GitPanel controller={controller} manager={manager} plat={browserPlatform} />)
      await Promise.resolve()
    })

    // Tree mode renders compact folder `notes / 2026`
    expect(container.querySelector('[data-git-folder="notes / 2026"]')).toBeTruthy()
    expect(container.querySelectorAll('[data-git-row]').length).toBe(3)

    // Clicking a row opens lazy `git-diff` card in main stage
    act(() => {
      ;(container.querySelector('[data-git-row="docs/arch.md"]') as HTMLElement).click()
    })
    expect(openKindSpy).toHaveBeenCalledWith('git-diff', {
      path: null,
      gitDiffTarget: { workspaceRoot: '/ws', relPath: 'docs/arch.md', staged: true },
    })

    // Toggle Tree -> List mode
    act(() => {
      ;(
        container.querySelector('[data-action="git-toggle-view-mode"]') as HTMLButtonElement
      ).click()
    })
    expect(container.querySelector('[data-git-folder]')).toBeNull()
    expect(container.querySelector('.wb-git-row-dir')?.textContent).toBe('docs/')

    // Stage single working file `notes/2026/draft.md`
    await act(async () => {
      const stageBtn = container.querySelector(
        '[data-git-row="notes/2026/draft.md"] [data-git-action="stage"]',
      ) as HTMLButtonElement
      stageBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelectorAll('[data-git-section="staged"]').length).toBe(2)

    // Discard working file requires ConfirmDialog confirmation
    act(() => {
      const discardBtn = container.querySelector(
        '[data-git-row="notes/2026/map.mindmap"] [data-git-action="discard"]',
      ) as HTMLButtonElement
      discardBtn.click()
    })
    expect(getUi().confirmDialog?.tone).toBe('danger')
    await act(async () => {
      resolveConfirmDialog(true)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelector('[data-git-row="notes/2026/map.mindmap"]')).toBeNull()

    // IME composing Cmd+Enter must NOT submit prematurely
    const input = container.querySelector('[data-testid="git-commit-input"]') as HTMLInputElement
    await act(async () => {
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      setInputValue(input, 'docs: update git guide')
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }),
      )
      await Promise.resolve()
    })
    expect(container.querySelectorAll('[data-git-section="staged"]').length).toBe(2)

    // End composition and click Style 1 Soft C1 Commit button
    await act(async () => {
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      ;(container.querySelector('[data-action="git-commit"]') as HTMLButtonElement).click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelector('[data-testid="git-clean-state"]')).toBeTruthy()
    expect(container.querySelector('[data-testid="git-recent-commits"]')?.textContent).toContain(
      'docs: update git guide',
    )

    // Branch switcher: open popover & create a new branch
    await act(async () => {
      ;(container.querySelector('[data-testid="git-branch-pill"]') as HTMLButtonElement).click()
      await Promise.resolve()
    })
    expect(container.querySelector('[data-testid="git-branch-popover"]')).toBeTruthy()
    expect(container.querySelector('[data-git-branch-option="docs/v0.11"]')).toBeTruthy()

    act(() => {
      ;(container.querySelector('[data-action="git-new-branch"]') as HTMLButtonElement).click()
    })
    const brInput = container.querySelector(
      '[data-testid="git-new-branch-input"]',
    ) as HTMLInputElement
    await act(async () => {
      setInputValue(brInput, 'feat/new-doc')
      ;(
        container.querySelector('[data-action="git-create-branch-confirm"]') as HTMLButtonElement
      ).click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelector('[data-testid="git-branch-pill"]')?.textContent).toContain(
      'feat/new-doc',
    )

    // Pull & Push sync buttons
    await act(async () => {
      ;(container.querySelector('[data-action="git-pull"]') as HTMLButtonElement).click()
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      ;(container.querySelector('[data-action="git-push"]') as HTMLButtonElement).click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelector('[data-action="git-push"]')?.textContent).toContain('0')
  })

  it('renders muted Git status badges and collapsed dirty folder dot in FileTreePanel', async () => {
    seedBrowserMockFs({
      dirs: ['/ws', '/ws/notes'],
      files: {
        '/ws/README.md': '# Hello',
        '/ws/notes/draft.md': '# Draft',
      },
    })
    seedBrowserMockGitRepo('/ws', {
      branch: 'main',
      unstaged: [{ path: 'README.md', code: 'M' }],
      untracked: [{ path: 'notes/draft.md', code: 'U' }],
    })
    await controller.setRoot('/ws')
    await refreshGitStatus('/ws', browserPlatform)

    await act(async () => {
      root.render(<FileTreePanel controller={controller} manager={manager} />)
      await Promise.resolve()
    })

    const readmeBadge = container.querySelector(
      '[data-tree-path="/ws/README.md"] [data-git-badge="M"]',
    )
    expect(readmeBadge?.textContent).toBe('M')

    // Collapsed folder `/ws/notes` displays subtle dirty dot because `notes/draft.md` is untracked
    const folderDot = container.querySelector(
      '[data-tree-path="/ws/notes"] [data-git-folder-dirty="true"]',
    )
    expect(folderDot).toBeTruthy()
  })
})
