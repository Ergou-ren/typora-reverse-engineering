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
import { __setSettingsForTest } from '../settings/store'
import { resetAgentHandoffForTest } from './agentHandoff'
import { getAntigravityState, resetAntigravityStoreForTest } from './antigravityStore'
import {
  fillGitCommitMessage,
  getGitState,
  refreshGitStatus,
  resetGitStoreForTests,
} from './gitStore'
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

function openContextMenu(el: Element, x = 80, y = 90) {
  const ev = new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
  })
  el.dispatchEvent(ev)
  return ev
}

describe('GitPanel Scheme 1 pure-paper context menus (Issue #330)', () => {
  let container: HTMLDivElement
  let root: Root
  let manager: CardManager
  let controller: WorkspaceController

  beforeEach(() => {
    clearBrowserMockGitRepos()
    clearBrowserMockFs()
    resetGitStoreForTests()
    setUi({
      workspaceRoot: '/ws',
      sidebarPanel: 'git',
      homeTab: 'outline',
      sidebarOpen: true,
      confirmDialog: null,
      notifications: [],
      revealTreeRequest: null,
    })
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
    vi.restoreAllMocks()
    clearBrowserMockGitRepos()
    clearBrowserMockFs()
    resetGitStoreForTests()
  })

  it('handles File row context menu (working tracked, untracked trash, staged, deleted disabled, open/split/diff, gitignore, paths, Finder, Reveal in File Tree)', async () => {
    seedBrowserMockFs({
      dirs: ['/ws', '/ws/notes', '/ws/notes/2026', '/ws/docs'],
      files: {
        '/ws/docs/arch.md': '# Arch',
        '/ws/notes/2026/plan.md': '# Plan',
        '/ws/notes/2026/draft.md': '# Draft',
      },
    })
    seedBrowserMockGitRepo('/ws', {
      branch: 'main',
      headShort: 'aaaa111',
      staged: [{ path: 'docs/arch.md', code: 'M' }],
      unstaged: [
        { path: 'notes/2026/plan.md', code: 'M' },
        { path: 'notes/2026/removed.md', code: 'D' },
      ],
      untracked: [{ path: 'notes/2026/draft.md', code: 'U' }],
      recentCommits: [],
    })
    await controller.setRoot('/ws')
    await refreshGitStatus('/ws', browserPlatform)

    const openSpy = vi.spyOn(manager, 'open').mockResolvedValue(null)
    const openKindSpy = vi.spyOn(manager, 'openKind').mockResolvedValue(null as never)
    const clipSpy = vi.spyOn(browserPlatform, 'writeClipboardText').mockResolvedValue(true)
    const revealOsSpy = vi
      .spyOn(browserPlatform, 'revealInFileManager')
      .mockResolvedValue(undefined)
    const trashSpy = vi.spyOn(browserPlatform, 'trashEntry')
    const ignoreSpy = vi.spyOn(browserPlatform, 'gitIgnoreAppend')

    await act(async () => {
      root.render(<GitPanel controller={controller} manager={manager} plat={browserPlatform} />)
      await Promise.resolve()
    })

    // 1. Working tracked file (`notes/2026/plan.md`): open-file, open-split, open-diff, copy paths, Finder, Reveal in File Tree
    const trackedRow = container.querySelector('[data-git-row="notes/2026/plan.md"]')!
    act(() => {
      const ev = openContextMenu(trackedRow)
      expect(ev.defaultPrevented).toBe(true)
    })
    const menu = document.body.querySelector<HTMLElement>('[data-testid="git-context-menu"]')!
    expect(menu).not.toBeNull()
    expect(menu.dataset.contextKind).toBe('file')
    expect(menu.classList.contains('wb-ftmenu')).toBe(true)
    expect(menu.querySelector('[data-menu-action="stage"]')).not.toBeNull()
    expect(menu.querySelector('[data-menu-action="discard"]')).not.toBeNull()
    expect(menu.querySelector('[data-menu-action="trash"]')).toBeNull()

    // Open File
    act(() => {
      menu.querySelector<HTMLButtonElement>('[data-menu-action="open-file"]')!.click()
    })
    expect(openSpy).toHaveBeenCalledWith('/ws/notes/2026/plan.md')

    // Open in Split
    act(() => {
      openContextMenu(trackedRow)
    })
    act(() => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="open-split"]')!.click()
    })
    expect(openSpy).toHaveBeenCalledWith('/ws/notes/2026/plan.md', { mode: 'split' })

    // Open Diff
    act(() => {
      openContextMenu(trackedRow)
    })
    act(() => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="open-diff"]')!.click()
    })
    expect(openKindSpy).toHaveBeenCalledWith('git-diff', {
      path: null,
      gitDiffTarget: { workspaceRoot: '/ws', relPath: 'notes/2026/plan.md', staged: false },
    })

    // Copy Relative Path & Copy Absolute Path
    act(() => {
      openContextMenu(trackedRow)
    })
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="copy-rel"]')!.click()
      await Promise.resolve()
    })
    expect(clipSpy).toHaveBeenLastCalledWith('notes/2026/plan.md')

    act(() => {
      openContextMenu(trackedRow)
    })
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="copy-abs"]')!.click()
      await Promise.resolve()
    })
    expect(clipSpy).toHaveBeenLastCalledWith('/ws/notes/2026/plan.md')

    // Reveal in Finder
    act(() => {
      openContextMenu(trackedRow)
    })
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="reveal-os"]')!.click()
      await Promise.resolve()
    })
    expect(revealOsSpy).toHaveBeenCalledWith('/ws/notes/2026/plan.md')

    // Reveal in File Tree -> switches to home/files, expands ancestors, sets revealTreeRequest
    act(() => {
      openContextMenu(trackedRow)
    })
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="reveal-tree"]')!.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(getUi().sidebarPanel).toBe('home')
    expect(getUi().homeTab).toBe('files')
    expect(getUi().revealTreeRequest?.path).toBe('/ws/notes/2026/plan.md')
    expect(controller.tree.isExpanded('/ws/notes')).toBe(true)
    expect(controller.tree.isExpanded('/ws/notes/2026')).toBe(true)

    // Dual-sidebar compatibility: when `home` is docked on the right rail, Reveal opens the right sidebar
    setUi({
      sidebarRailOrder: ['search', 'sessions', 'git'],
      rightRailOrder: ['home'],
      rightSidebarOpen: false,
      rightSidebarPanel: null,
      homeTab: 'outline',
    })
    act(() => {
      openContextMenu(trackedRow)
    })
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="reveal-tree"]')!.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(getUi().rightSidebarOpen).toBe(true)
    expect(getUi().rightSidebarPanel).toBe('home')
    expect(getUi().homeTab).toBe('files')
    // Restore default rail order for subsequent tests
    setUi({
      sidebarRailOrder: ['home', 'search', 'sessions', 'git'],
      rightRailOrder: [],
      sidebarPanel: 'git',
    })

    // 2. Deleted (`D`) file disables open-file, open-split, reveal-tree, reveal-os
    const deletedRow = container.querySelector('[data-git-row="notes/2026/removed.md"]')!
    act(() => {
      openContextMenu(deletedRow)
    })
    expect(
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="open-file"]')?.disabled,
    ).toBe(true)
    expect(
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="open-split"]')?.disabled,
    ).toBe(true)
    expect(
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="reveal-tree"]')?.disabled,
    ).toBe(true)
    expect(
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="reveal-os"]')?.disabled,
    ).toBe(true)
    expect(
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="open-diff"]')?.disabled,
    ).toBe(false)

    // 3. Staged file shows Unstage + Add to .gitignore (not Stage/Discard)
    const stagedRow = container.querySelector('[data-git-row="docs/arch.md"]')!
    act(() => {
      openContextMenu(stagedRow)
    })
    expect(document.body.querySelector('[data-menu-action="unstage"]')).not.toBeNull()
    expect(document.body.querySelector('[data-menu-action="stage"]')).toBeNull()
    expect(document.body.querySelector('[data-menu-action="discard"]')).toBeNull()
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="gitignore"]')!.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(ignoreSpy).toHaveBeenCalledWith('/ws', 'docs/arch.md')

    // 4. Untracked (`U`) file shows Move to Trash (danger) with confirmation dialog -> calls trashEntry
    const untrackedRow = container.querySelector('[data-git-row="notes/2026/draft.md"]')!
    act(() => {
      openContextMenu(untrackedRow)
    })
    expect(document.body.querySelector('[data-menu-action="trash"]')).not.toBeNull()
    expect(document.body.querySelector('[data-menu-action="discard"]')).toBeNull()
    act(() => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="trash"]')!.click()
    })
    expect(getUi().confirmDialog?.tone).toBe('danger')
    await act(async () => {
      resolveConfirmDialog(true)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(trashSpy).toHaveBeenCalledWith('/ws/notes/2026/draft.md')
  })

  it('handles Folder row, Section header (tree collapse/expand + safe discard), Recent Commit row (HEAD-only soft undo), and keyboard/outside dismiss', async () => {
    seedBrowserMockGitRepo('/ws', {
      branch: 'main',
      headShort: 'bbbb222',
      staged: [{ path: 'docs/a.md', code: 'M' }],
      unstaged: [{ path: 'notes/2026/plan.md', code: 'M' }],
      untracked: [
        { path: 'notes/2026/draft.md', code: 'U' },
        { path: 'scratch/only-new.md', code: 'U' },
      ],
      recentCommits: [
        {
          sha: 'bbbb222000000000000000000000000000000000',
          shortSha: 'bbbb222',
          message: 'feat: latest head commit',
          author: 'Pica',
          timestamp: Math.floor(Date.now() / 1000) - 120,
        },
        {
          sha: 'aaaa111000000000000000000000000000000000',
          shortSha: 'aaaa111',
          message: 'chore: initial commit',
          author: 'Pica',
          timestamp: Math.floor(Date.now() / 1000) - 3600,
        },
      ],
    })
    await refreshGitStatus('/ws', browserPlatform)

    const clipSpy = vi.spyOn(browserPlatform, 'writeClipboardText').mockResolvedValue(true)
    const discardSpy = vi.spyOn(browserPlatform, 'gitDiscard')
    const ignoreSpy = vi.spyOn(browserPlatform, 'gitIgnoreAppend')
    const stageSpy = vi.spyOn(browserPlatform, 'gitStage')
    const undoSpy = vi.spyOn(browserPlatform, 'gitUndoLastCommit')

    await act(async () => {
      root.render(<GitPanel controller={controller} manager={manager} plat={browserPlatform} />)
      await Promise.resolve()
    })

    // 1. Folder row with ONLY untracked files (`scratch`) disables `discard-folder`
    const scratchFolder = container.querySelector('[data-git-folder-path="scratch"]')!
    act(() => {
      openContextMenu(scratchFolder)
    })
    expect(
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="discard-folder"]')
        ?.disabled,
    ).toBe(true)

    // Keyboard Escape closes the menu
    const openMenu = document.body.querySelector<HTMLElement>('[data-testid="git-context-menu"]')!
    act(() => {
      openMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.body.querySelector('[data-testid="git-context-menu"]')).toBeNull()

    // 2. Folder row with mixed tracked + untracked (`notes/2026`):
    //    - Add to .gitignore appends trailing `/` (`notes/2026/`)
    //    - Discard folder only discards tracked files & mentions untracked protection in confirm dialog
    const notesFolder = container.querySelector('[data-git-folder-path="notes/2026"]')!
    act(() => {
      openContextMenu(notesFolder)
    })
    act(() => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="discard-folder"]')!.click()
    })
    expect(getUi().confirmDialog?.tone).toBe('danger')
    expect(getUi().confirmDialog?.message).toContain('1')
    await act(async () => {
      resolveConfirmDialog(true)
      await Promise.resolve()
      await Promise.resolve()
    })
    // Only tracked path passed to gitDiscard; untracked `notes/2026/draft.md` is protected!
    expect(discardSpy).toHaveBeenCalledWith('/ws', ['notes/2026/plan.md'])
    expect(container.querySelector('[data-git-row="notes/2026/draft.md"]')).not.toBeNull()

    // Add folder to .gitignore -> passes `notes/2026/`
    const notesFolderAfter = container.querySelector('[data-git-folder-path="notes/2026"]')!
    act(() => {
      openContextMenu(notesFolderAfter)
    })
    await act(async () => {
      document.body
        .querySelector<HTMLButtonElement>('[data-menu-action="gitignore-folder"]')!
        .click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(ignoreSpy).toHaveBeenCalledWith('/ws', 'notes/2026/')

    // Batch stage folder (`scratch`)
    const scratchFolder2 = container.querySelector('[data-git-folder-path="scratch"]')!
    act(() => {
      openContextMenu(scratchFolder2)
    })
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="stage-folder"]')!.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(stageSpy).toHaveBeenCalledWith('/ws', ['scratch/only-new.md'])

    // 3. Section header in Tree mode: Collapse All / Expand All Folders
    const stagedHead = container.querySelector('[data-git-section-head="staged"]')!
    act(() => {
      openContextMenu(stagedHead)
    })
    expect(document.body.querySelector('[data-menu-action="unstage-all"]')).not.toBeNull()
    expect(document.body.querySelector('[data-menu-action="collapse-all"]')).not.toBeNull()
    expect(document.body.querySelector('[data-menu-action="expand-all"]')).not.toBeNull()
    act(() => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="collapse-all"]')!.click()
    })
    // Folders collapsed -> child file rows hidden
    expect(container.querySelector('[data-git-row="docs/a.md"]')).toBeNull()

    // Expand all restores them
    act(() => {
      openContextMenu(stagedHead)
    })
    act(() => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="expand-all"]')!.click()
    })
    expect(container.querySelector('[data-git-row="docs/a.md"]')).not.toBeNull()

    // 4. Recent Commit rows:
    //    - Older commit (index 1) has copy actions ONLY — NO undo-last-commit
    const olderCommit = container.querySelector('[data-git-commit-index="1"]')!
    act(() => {
      openContextMenu(olderCommit, 80, 760)
    })
    expect(document.body.querySelector('[data-menu-action="copy-short-sha"]')).not.toBeNull()
    expect(document.body.querySelector('[data-menu-action="copy-full-sha"]')).not.toBeNull()
    expect(document.body.querySelector('[data-menu-action="copy-commit-msg"]')).not.toBeNull()
    expect(document.body.querySelector('[data-menu-action="undo-last-commit"]')).toBeNull()

    // Keyboard ArrowDown -> Enter copies full SHA (index 1 item)
    const commitMenu = document.body.querySelector<HTMLElement>('[data-testid="git-context-menu"]')!
    await act(async () => {
      commitMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      commitMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await Promise.resolve()
    })
    expect(clipSpy).toHaveBeenLastCalledWith('aaaa111000000000000000000000000000000000')

    //    - Latest HEAD commit (index 0) shows undo-last-commit (Soft Reset) with confirm dialog
    const headCommit = container.querySelector('[data-git-commit-index="0"]')!
    act(() => {
      openContextMenu(headCommit, 80, 740)
    })
    expect(document.body.querySelector('[data-menu-action="undo-last-commit"]')).not.toBeNull()

    // Click outside closes menu cleanly
    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    expect(document.body.querySelector('[data-testid="git-context-menu"]')).toBeNull()

    // Reopen and trigger soft undo
    act(() => {
      openContextMenu(headCommit, 80, 740)
    })
    act(() => {
      document.body
        .querySelector<HTMLButtonElement>('[data-menu-action="undo-last-commit"]')!
        .click()
    })
    expect(getUi().confirmDialog?.tone).toBe('danger')
    await act(async () => {
      resolveConfirmDialog(true)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(undoSpy).toHaveBeenCalledWith('/ws')
    expect(container.querySelectorAll('[data-git-commit-sha]').length).toBe(1)
  })

  it('supports "✦ Generate Commit" disabled/trigger/fill-back without auto-commit and file context menu "Ask Agent to Review Changes" (Issue #338)', async () => {
    resetAntigravityStoreForTest()
    resetAgentHandoffForTest()
    __setSettingsForTest({ 'agent.defaultTarget': 'antigravity' })

    // 1. Clean repo -> Generate Commit button is disabled with explanatory tooltip
    seedBrowserMockGitRepo('/ws', {
      branch: 'main',
      headShort: 'abc1234',
      staged: [],
      unstaged: [],
      untracked: [],
    })
    await refreshGitStatus('/ws', browserPlatform)

    await act(async () => {
      root.render(<GitPanel controller={controller} manager={manager} plat={browserPlatform} />)
      await Promise.resolve()
    })
    const genBtnClean = container.querySelector<HTMLButtonElement>(
      '[data-action="git-generate-commit-msg"]',
    )!
    expect(genBtnClean).not.toBeNull()
    expect(genBtnClean.disabled).toBe(true)

    // 2. Repo with staged + working changes -> Generate Commit sends bounded staged digest via agentHandoff
    seedBrowserMockGitRepo('/ws', {
      branch: 'feat/338',
      headShort: 'abc1234',
      staged: [{ path: 'docs/guide.md', code: 'M' }],
      unstaged: [{ path: 'src/app.ts', code: 'M' }],
      diffs: {
        'staged:docs/guide.md': {
          path: 'docs/guide.md',
          staged: true,
          status: 'M',
          isBinary: false,
          isTooLarge: false,
          added: 1,
          deleted: 0,
          headShort: 'abc1234',
          oldLabel: 'HEAD',
          newLabel: 'Staged',
          hunks: [
            {
              header: '@@ -1,1 +1,2 @@',
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 2,
              lines: [
                { kind: 'context', oldLine: 1, newLine: 1, content: '# Guide' },
                { kind: 'add', oldLine: null, newLine: 2, content: 'Added agent commit helper.' },
              ],
            },
          ],
        },
        'working:src/app.ts': {
          path: 'src/app.ts',
          staged: false,
          status: 'M',
          isBinary: false,
          isTooLarge: false,
          added: 1,
          deleted: 1,
          headShort: 'abc1234',
          oldLabel: 'Index',
          newLabel: 'Working Tree',
          hunks: [
            {
              header: '@@ -5,1 +5,1 @@',
              oldStart: 5,
              oldLines: 1,
              newStart: 5,
              newLines: 1,
              lines: [
                { kind: 'del', oldLine: 5, newLine: null, content: 'const v = 1' },
                { kind: 'add', oldLine: null, newLine: 5, content: 'const v = 2' },
              ],
            },
          ],
        },
      },
    })
    await refreshGitStatus('/ws', browserPlatform)

    const genBtn = container.querySelector<HTMLButtonElement>(
      '[data-action="git-generate-commit-msg"]',
    )!
    expect(genBtn.disabled).toBe(false)

    await act(async () => {
      genBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(getUi().sidebarPanel).toBe('agent')
    expect(getUi().activeAgentEngine).toBe('antigravity')
    expect(getGitState().commitDraftRequestActive).toBe(true)
    expect(getAntigravityState().composerDraft).toContain('docs/guide.md')
    expect(getAntigravityState().composerDraft).toContain('Added agent commit helper.')

    // 3. One-click fill-back populates & focuses Commit input WITHOUT calling gitCommit
    const commitSpy = vi.spyOn(browserPlatform, 'gitCommit')
    act(() => {
      fillGitCommitMessage('docs(guide): document agent commit helper')
    })
    const commitInput = container.querySelector<HTMLInputElement>(
      '[data-testid="git-commit-input"]',
    )!
    expect(commitInput.value).toBe('docs(guide): document agent commit helper')
    expect(document.activeElement).toBe(commitInput)
    expect(commitSpy).not.toHaveBeenCalled()

    // 4. Git file context menu -> "Ask Agent to Review Changes" sends relPath + bounded diff
    resetAntigravityStoreForTest()
    const workingRow = container.querySelector<HTMLElement>('[data-git-row="src/app.ts"]')!
    act(() => {
      workingRow.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 60,
          clientY: 160,
        }),
      )
    })
    const reviewItem = document.body.querySelector<HTMLButtonElement>(
      '[data-menu-action="review-diff-agent"]',
    )!
    expect(reviewItem).not.toBeNull()
    await act(async () => {
      reviewItem.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(getAntigravityState().composerAttachments).toEqual([{ relPath: 'src/app.ts' }])
    expect(getAntigravityState().composerDraft).toContain('# src/app.ts (working')
    expect(getAntigravityState().composerDraft).toContain('+const v = 2')

    resetAntigravityStoreForTest()
    resetAgentHandoffForTest()
  })

  it('shows pinned merge conflicts, switches 3 views (Changes / History / Stashes), paginates history, and manages stashes with confirmed drop (Issue #359)', async () => {
    const nowSec = Math.floor(Date.now() / 1000)
    const manyCommits = Array.from({ length: 32 }, (_, idx) => ({
      sha: `c${String(idx + 1).padStart(39, '0')}`,
      shortSha: `c${String(idx + 1).padStart(6, '0')}`,
      title: `commit message #${idx + 1}`,
      body: '',
      author: 'Pica Dev',
      timestamp: nowSec - idx * 60,
      filesChanged: 1,
    }))

    seedBrowserMockGitRepo('/ws', {
      branch: 'main',
      headShort: 'c000001',
      conflicted: [{ path: 'docs/merge-conflict.md', code: 'C' }],
      staged: [],
      unstaged: [{ path: 'notes/wip.md', code: 'M' }],
      untracked: [],
      recentCommits: [],
      logCommits: manyCommits,
      commitDiffs: {
        [manyCommits[0].sha]: {
          sha: manyCommits[0].sha,
          shortSha: manyCommits[0].shortSha,
          title: manyCommits[0].title,
          body: '',
          author: 'Pica Dev',
          timestamp: manyCommits[0].timestamp,
          files: [{ path: 'docs/changelog.md', code: 'M', added: 4, deleted: 1 }],
          selectedFile: null,
        },
      },
      stashes: [
        {
          index: 0,
          sha: 'a000000000000000000000000000000000000001',
          shortSha: 'a000000',
          message: 'On main: initial stash',
        },
      ],
    })
    await refreshGitStatus('/ws', browserPlatform)

    const openSpy = vi.fn(async () => {})
    const openKindSpy = vi.fn(async () => {})
    const refreshTreeSpy = vi.fn(async () => {})
    const controller = {
      openFolder: vi.fn(),
      refreshTree: refreshTreeSpy,
    } as unknown as WorkspaceController
    const manager = { open: openSpy, openKind: openKindSpy } as unknown as CardManager

    await act(async () => {
      root.render(<GitPanel controller={controller} manager={manager} plat={browserPlatform} />)
      await Promise.resolve()
    })

    // 1. Pinned Merge Conflicts section appears above working changes
    const conflictSection = container.querySelector('[data-testid="git-conflicted-section"]')
    expect(conflictSection).not.toBeNull()
    const conflictRow = conflictSection!.querySelector<HTMLElement>(
      '[data-git-row="docs/merge-conflict.md"]',
    )!
    expect(conflictRow.getAttribute('data-git-code')).toBe('C')

    // Clicking conflicted row opens the file directly in editor to resolve markers
    act(() => {
      conflictRow.click()
    })
    expect(openSpy).toHaveBeenCalledWith('/ws/docs/merge-conflict.md')

    // 2. Switch to History tab -> loads page 1 (30 commits) + "Load More" -> loads remaining 2
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-git-tab="history"]')!.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelectorAll('[data-git-history-sha]').length).toBe(30)
    const loadMoreBtn = container.querySelector<HTMLButtonElement>(
      '[data-action="git-history-load-more"]',
    )!
    expect(loadMoreBtn).not.toBeNull()

    await act(async () => {
      loadMoreBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelectorAll('[data-git-history-sha]').length).toBe(32)
    expect(container.querySelector('[data-action="git-history-load-more"]')).toBeNull()

    // Expand first commit -> fetches commit files -> click file opens read-only historical git-diff card
    const firstCommitBtn = container.querySelector<HTMLButtonElement>(
      `[data-git-history-sha="${manyCommits[0].sha}"] button`,
    )!
    await act(async () => {
      firstCommitBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    const histFileBtn = container.querySelector<HTMLButtonElement>(
      '[data-git-history-file="docs/changelog.md"]',
    )!
    expect(histFileBtn).not.toBeNull()
    act(() => {
      histFileBtn.click()
    })
    expect(openKindSpy).toHaveBeenCalledWith('git-diff', {
      path: null,
      gitDiffTarget: {
        workspaceRoot: '/ws',
        relPath: 'docs/changelog.md',
        staged: false,
        commitSha: manyCommits[0].sha,
        commitTitle: manyCommits[0].title,
      },
    })

    // 3. Switch to Stashes tab -> sees initial stash, saves new stash, applies, pops, and drops with confirmation
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-git-tab="stashes"]')!.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelectorAll('[data-git-stash-index]').length).toBe(1)

    // Save a new stash with custom note
    const stashInput = container.querySelector<HTMLInputElement>('[data-testid="git-stash-input"]')!
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(stashInput, 'before refactor')
      stashInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-action="git-stash-save"]')!.click()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelectorAll('[data-git-stash-index]').length).toBe(2)

    // Apply stash@{0} (count remains 2)
    const applySpy = vi.spyOn(browserPlatform, 'gitStashApply')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-action="git-stash-apply"]')!.click()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(applySpy).toHaveBeenCalledWith('/ws', 0)
    expect(container.querySelectorAll('[data-git-stash-index]').length).toBe(2)

    // Pop stash@{0} (count drops to 1)
    const popSpy = vi.spyOn(browserPlatform, 'gitStashPop')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-action="git-stash-pop"]')!.click()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(popSpy).toHaveBeenCalledWith('/ws', 0)
    expect(container.querySelectorAll('[data-git-stash-index]').length).toBe(1)

    // Drop remaining stash@{0} requires danger confirmation
    const dropSpy = vi.spyOn(browserPlatform, 'gitStashDrop')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-action="git-stash-drop"]')!.click()
      await Promise.resolve()
    })
    expect(getUi().confirmDialog?.tone).toBe('danger')
    await act(async () => {
      resolveConfirmDialog(true)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(dropSpy).toHaveBeenCalledWith('/ws', 0)
    expect(container.querySelector('[data-testid="git-stashes-empty"]')).not.toBeNull()

    applySpy.mockRestore()
    popSpy.mockRestore()
    dropSpy.mockRestore()
  })
})
