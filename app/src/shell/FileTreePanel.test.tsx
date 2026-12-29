// @vitest-environment jsdom
// Component tests for FileTreePanel & Sidebar copy-path UX (Issue #305):
// hover quick-copy (with stopPropagation + 1.2s Check feedback), right-click
// context menu (absolute & relative path, keyboard nav, Escape/outside close),
// workspace root footer right-click copy, and clipboard success/error toasts.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { FileTreePanel } from './FileTreePanel'
import { Sidebar } from './Sidebar'
import { createTreeModel } from './fileTree'
import { getUi, setUi } from './uiStore'
import { platform } from '../platform'
import type { FsDirEntry } from '../platform/types'
import type { WorkspaceController } from './workspaceController'
import type { CardManager } from './cardManager'
import { resetLocaleForTests, setLocale, t } from '../i18n'

const FIXTURE_TREE: Record<string, FsDirEntry[]> = {
  '/ws': [
    { name: 'docs', path: '/ws/docs', isDir: true },
    { name: 'readme.md', path: '/ws/readme.md', isDir: false },
  ],
  '/ws/docs': [{ name: 'guide.md', path: '/ws/docs/guide.md', isDir: false }],
}

async function makeController(root: string | null = '/ws'): Promise<WorkspaceController> {
  const tree = createTreeModel(async (p) => FIXTURE_TREE[p] ?? [], root)
  if (root) {
    await tree.refreshDir(root)
    await tree.expand('/ws/docs')
  }
  return {
    tree,
    openWorkspace: vi.fn(async () => {}),
    closeWorkspace: vi.fn(),
    dispose: vi.fn(),
  } as unknown as WorkspaceController
}

function makeManager(): CardManager & { openSpy: ReturnType<typeof vi.fn> } {
  const openSpy = vi.fn(async () => null)
  return {
    cards: [],
    focused: null,
    open: openSpy,
    openSpy,
    onChange: () => () => {},
    onCardEvent: () => () => {},
    onSessionsChange: () => () => {},
    cardId: () => 'c1',
  } as unknown as CardManager & { openSpy: ReturnType<typeof vi.fn> }
}

function flushToasts(): void {
  setUi({
    notifications: [],
    workspaceRoot: '/ws',
    sidebarOpen: true,
    sidebarPanel: 'home',
    homeTab: 'files',
  })
}

describe('FileTreePanel & Sidebar copy-path UX (Issue #305)', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    resetLocaleForTests()
    setLocale('zh')
    flushToasts()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    host.remove()
    vi.restoreAllMocks()
    vi.useRealTimers()
    resetLocaleForTests()
  })

  it('hover quick-copy copies absolute path for files and folders with stopPropagation and 1.2s Check feedback', async () => {
    vi.useFakeTimers()
    const writeSpy = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue(true)
    const controller = await makeController('/ws')
    const toggleSpy = vi.spyOn(controller.tree, 'toggle')
    const manager = makeManager()

    await act(async () => {
      root.render(<FileTreePanel controller={controller} manager={manager} />)
    })

    const rows = Array.from(host.querySelectorAll<HTMLElement>('.wb-treerow'))
    expect(rows.map((r) => r.querySelector('.wb-treename')?.textContent)).toEqual([
      'docs',
      'guide.md',
      'readme.md',
    ])

    // Click inline copy on a folder -> copies absolute path, does NOT toggle folder.
    const folderCopyBtn = rows[0].querySelector<HTMLButtonElement>(
      '[data-tree-action="copy-path"]',
    )!
    await act(async () => {
      folderCopyBtn.click()
      await Promise.resolve()
    })
    expect(writeSpy).toHaveBeenCalledWith('/ws/docs')
    expect(toggleSpy).not.toHaveBeenCalled()
    expect(manager.openSpy).not.toHaveBeenCalled()
    expect(folderCopyBtn.classList.contains('is-copied')).toBe(true)
    expect(getUi().notifications.at(-1)).toMatchObject({
      level: 'info',
      message: t('fileTree.copiedPath'),
    })

    // After 1.2s, Check feedback resets cleanly.
    act(() => {
      vi.advanceTimersByTime(1250)
    })
    expect(folderCopyBtn.classList.contains('is-copied')).toBe(false)

    // Click inline copy on a file -> copies absolute path, does NOT open the file.
    const fileCopyBtn = rows[1].querySelector<HTMLButtonElement>('[data-tree-action="copy-path"]')!
    await act(async () => {
      fileCopyBtn.click()
      await Promise.resolve()
    })
    expect(writeSpy).toHaveBeenCalledWith('/ws/docs/guide.md')
    expect(manager.openSpy).not.toHaveBeenCalled()
    expect(fileCopyBtn.classList.contains('is-copied')).toBe(true)
  })

  it('right-click context menu copies absolute and relative paths, supports keyboard navigation, and closes on Escape / outside click', async () => {
    const writeSpy = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue(true)
    const controller = await makeController('/ws')
    const manager = makeManager()

    await act(async () => {
      root.render(<FileTreePanel controller={controller} manager={manager} />)
    })

    const fileRow = Array.from(host.querySelectorAll<HTMLElement>('.wb-treerow'))[1] // /ws/docs/guide.md

    // Open context menu via right-click
    act(() => {
      fileRow.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 90,
          clientY: 120,
        }),
      )
    })

    const menu = document.body.querySelector<HTMLElement>('[role="menu"]')
    expect(menu).not.toBeNull()
    const items = Array.from(menu!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    expect(items.map((el) => el.dataset.menuAction)).toEqual(['copy-path', 'copy-relative-path'])
    expect(document.activeElement).toBe(items[0])

    // Keyboard ArrowDown + Enter invokes "Copy Relative Path" and closes menu.
    await act(async () => {
      menu!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    expect(document.activeElement).toBe(items[1])

    await act(async () => {
      menu!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await Promise.resolve()
    })
    expect(writeSpy).toHaveBeenLastCalledWith('docs/guide.md')
    expect(document.body.querySelector('[role="menu"]')).toBeNull()
    expect(getUi().notifications.at(-1)).toMatchObject({
      level: 'info',
      message: t('fileTree.copiedRelativePath'),
    })

    // Re-open on folder, click "Copy Path"
    const folderRow = Array.from(host.querySelectorAll<HTMLElement>('.wb-treerow'))[0]
    act(() => {
      folderRow.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 60,
          clientY: 80,
        }),
      )
    })
    const copyAbsBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-menu-action="copy-path"]',
    )!
    await act(async () => {
      copyAbsBtn.click()
      await Promise.resolve()
    })
    expect(writeSpy).toHaveBeenLastCalledWith('/ws/docs')
    expect(document.body.querySelector('[role="menu"]')).toBeNull()

    // Escape dismisses menu and restores previously focused element.
    const priorBtn = host.querySelector<HTMLButtonElement>('[data-tree-action="copy-path"]')!
    priorBtn.focus()
    expect(document.activeElement).toBe(priorBtn)
    act(() => {
      fileRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    })
    const menuEsc = document.body.querySelector<HTMLElement>('[role="menu"]')!
    expect(document.activeElement).not.toBe(priorBtn)
    act(() => {
      menuEsc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.body.querySelector('[role="menu"]')).toBeNull()
    expect(document.activeElement).toBe(priorBtn)

    // Outside mousedown dismisses menu
    act(() => {
      fileRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('[role="menu"]')).not.toBeNull()
    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    expect(document.body.querySelector('[role="menu"]')).toBeNull()
  })

  it('shows error toast and never fakes success when clipboard write fails or throws', async () => {
    const writeSpy = vi.spyOn(platform, 'writeClipboardText').mockResolvedValueOnce(false)
    const controller = await makeController('/ws')
    const manager = makeManager()

    await act(async () => {
      root.render(<FileTreePanel controller={controller} manager={manager} />)
    })

    const copyBtn = host.querySelector<HTMLButtonElement>('[data-tree-action="copy-path"]')!
    await act(async () => {
      copyBtn.click()
      await Promise.resolve()
    })
    expect(copyBtn.classList.contains('is-copied')).toBe(false)
    expect(getUi().notifications.at(-1)).toMatchObject({
      level: 'error',
      message: t('fileTree.copyPathFailed'),
    })

    // Throwing rejection also shows error toast without unhandled rejection.
    writeSpy.mockRejectedValueOnce(new Error('clipboard unavailable'))
    act(() => {
      setUi({ notifications: [] })
    })
    await act(async () => {
      copyBtn.click()
      await Promise.resolve()
    })
    expect(copyBtn.classList.contains('is-copied')).toBe(false)
    expect(getUi().notifications.at(-1)).toMatchObject({
      level: 'error',
      message: t('fileTree.copyPathFailed'),
    })
  })

  it('Sidebar workspace footer supports right-click copy of workspace root path when a workspace is open', async () => {
    const writeSpy = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue(true)
    const controller = await makeController('/ws')
    const manager = makeManager()

    await act(async () => {
      root.render(<Sidebar controller={controller} manager={manager} />)
    })

    const wsInfo = host.querySelector<HTMLElement>('.wb-panelbottom .wb-wsinfo')!
    act(() => {
      wsInfo.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 50,
          clientY: 600,
        }),
      )
    })

    const items = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]'),
    )
    expect(items.map((el) => el.dataset.menuAction)).toEqual(['copy-path'])

    await act(async () => {
      items[0].click()
      await Promise.resolve()
    })
    expect(writeSpy).toHaveBeenCalledWith('/ws')
    expect(getUi().notifications.at(-1)).toMatchObject({
      level: 'info',
      message: t('fileTree.copiedPath'),
    })

    // When no workspace is open, right-click on footer does NOT open a menu.
    await act(async () => {
      setUi({ workspaceRoot: null })
    })
    act(() => {
      wsInfo.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('[role="menu"]')).toBeNull()
  })
})
