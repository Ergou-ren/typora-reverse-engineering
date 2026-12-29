// @vitest-environment jsdom
// Component tests for FileTreePanel & Sidebar hover quick-copy UX (Issue #305,
// Scheme 1): inline hover copy (absolute path on click, relative path on
// Option/Alt-click, stopPropagation, 1.2s C1 Check feedback), workspace root
// footer hover copy, native contextmenu preservation (never preventDefault),
// and clipboard success/error toasts.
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

describe('FileTreePanel & Sidebar hover quick-copy UX (Issue #305)', () => {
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

  it('copies absolute path on click and relative path on Option/Alt-click for files & folders with stopPropagation and 1.2s Check feedback', async () => {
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

    // Tooltip clearly explains both regular click & Option/Alt-click.
    const folderCopyBtn = rows[0].querySelector<HTMLButtonElement>(
      '[data-tree-action="copy-path"]',
    )!
    expect(folderCopyBtn.title).toBe(t('fileTree.copyPathHint'))

    // Regular click on folder -> copies absolute path, does NOT toggle folder.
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

    // Option/Alt-click on nested file -> copies relative path, does NOT open file.
    const fileCopyBtn = rows[1].querySelector<HTMLButtonElement>('[data-tree-action="copy-path"]')!
    await act(async () => {
      fileCopyBtn.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }),
      )
      await Promise.resolve()
    })
    expect(writeSpy).toHaveBeenLastCalledWith('docs/guide.md')
    expect(manager.openSpy).not.toHaveBeenCalled()
    expect(fileCopyBtn.classList.contains('is-copied')).toBe(true)
    expect(getUi().notifications.at(-1)).toMatchObject({
      level: 'info',
      message: t('fileTree.copiedRelativePath'),
    })

    // Option/Alt-click on folder -> copies folder relative path, does NOT toggle folder.
    await act(async () => {
      folderCopyBtn.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }),
      )
      await Promise.resolve()
    })
    expect(writeSpy).toHaveBeenLastCalledWith('docs')
    expect(toggleSpy).not.toHaveBeenCalled()
  })

  it('preserves native contextmenu on file tree rows and workspace footer without calling preventDefault', async () => {
    const controller = await makeController('/ws')
    const manager = makeManager()

    await act(async () => {
      root.render(<Sidebar controller={controller} manager={manager} />)
    })

    const fileRow = Array.from(host.querySelectorAll<HTMLElement>('.wb-treerow'))[1]
    const treeCtxEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    act(() => {
      fileRow.dispatchEvent(treeCtxEvent)
    })
    expect(treeCtxEvent.defaultPrevented).toBe(false)
    expect(document.body.querySelector('[role="menu"]')).toBeNull()

    const wsInfo = host.querySelector<HTMLElement>('.wb-panelbottom .wb-wsinfo')!
    const wsCtxEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    act(() => {
      wsInfo.dispatchEvent(wsCtxEvent)
    })
    expect(wsCtxEvent.defaultPrevented).toBe(false)
    expect(document.body.querySelector('[role="menu"]')).toBeNull()
  })

  it('Sidebar workspace footer renders hover copy button only when workspace is open and copies root path', async () => {
    vi.useFakeTimers()
    const writeSpy = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue(true)
    const controller = await makeController('/ws')
    const manager = makeManager()

    await act(async () => {
      root.render(<Sidebar controller={controller} manager={manager} />)
    })

    const wsCopyBtn = host.querySelector<HTMLButtonElement>(
      '.wb-panelbottom .wb-wsinfo [data-workspace-action="copy-path"]',
    )!
    expect(wsCopyBtn).not.toBeNull()
    expect(wsCopyBtn.title).toBe(t('fileTree.copyPath'))

    await act(async () => {
      wsCopyBtn.click()
      await Promise.resolve()
    })
    expect(writeSpy).toHaveBeenCalledWith('/ws')
    expect(wsCopyBtn.classList.contains('is-copied')).toBe(true)
    expect(getUi().notifications.at(-1)).toMatchObject({
      level: 'info',
      message: t('fileTree.copiedPath'),
    })

    act(() => {
      vi.advanceTimersByTime(1250)
    })
    expect(wsCopyBtn.classList.contains('is-copied')).toBe(false)

    // When no workspace is open, the workspace copy button is not rendered.
    await act(async () => {
      setUi({ workspaceRoot: null })
    })
    expect(
      host.querySelector('.wb-panelbottom .wb-wsinfo [data-workspace-action="copy-path"]'),
    ).toBeNull()
  })

  it('shows error toast and never fakes Check state when clipboard write fails or throws', async () => {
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
})
