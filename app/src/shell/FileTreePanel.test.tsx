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
import { clearTreeClipboard } from './fileTreeActions'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { getUi, requestRevealInFileTree, setUi } from './uiStore'
import * as agentHandoff from './agentHandoff'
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
    clearTreeClipboard()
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

  it('opens Scheme 1 cascading context menu on file tree rows while preserving native contextmenu on workspace footer (Issue #316)', async () => {
    const controller = await makeController('/ws')
    const manager = makeManager()

    await act(async () => {
      root.render(<Sidebar controller={controller} manager={manager} />)
    })

    const fileRow = Array.from(host.querySelectorAll<HTMLElement>('.wb-treerow'))[1]
    const treeCtxEvent = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 120,
      clientY: 140,
    })
    act(() => {
      fileRow.dispatchEvent(treeCtxEvent)
    })
    expect(treeCtxEvent.defaultPrevented).toBe(true)
    const menu = document.body.querySelector<HTMLElement>('[data-testid="filetree-context-menu"]')
    expect(menu).not.toBeNull()
    expect(menu!.dataset.contextKind).toBe('file')

    // Dismiss menu via Escape
    act(() => {
      menu!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.body.querySelector('[data-testid="filetree-context-menu"]')).toBeNull()

    // Workspace footer keeps native contextmenu completely untouched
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

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('FileTreePanel Scheme 1 cascading context menu & inline create/rename (Issue #316)', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    resetLocaleForTests()
    setLocale('zh')
    flushToasts()
    clearTreeClipboard()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    host.remove()
    clearTreeClipboard()
    vi.restoreAllMocks()
    resetLocaleForTests()
  })

  it('supports Folder context: New -> Mind Map inline create with stem selection, starter write & open, and Open in Terminal with exact cwd', async () => {
    const createFileSpy = vi.spyOn(platform, 'createTextFileIfAbsent').mockResolvedValue(true)
    const terminalDirSpy = vi.fn()
    const controller = await makeController('/ws')
    const manager = makeManager()

    await act(async () => {
      root.render(
        <FileTreePanel
          controller={controller}
          manager={manager}
          onOpenTerminalInDir={terminalDirSpy}
        />,
      )
    })

    // Right-click folder `/ws/docs`
    const folderRow = host.querySelector<HTMLElement>('[data-tree-path="/ws/docs"]')!
    act(() => {
      folderRow.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 80,
          clientY: 60,
        }),
      )
    })
    const menu = document.body.querySelector<HTMLElement>('[data-testid="filetree-context-menu"]')!
    expect(menu.dataset.contextKind).toBe('folder')
    expect(menu.querySelector('[data-menu-action="open-terminal"]')).not.toBeNull()
    expect(menu.querySelector<HTMLButtonElement>('[data-menu-action="paste"]')?.disabled).toBe(true)

    // Click Open in Terminal -> invokes callback with exact folder path `/ws/docs`
    act(() => {
      menu.querySelector<HTMLButtonElement>('[data-menu-action="open-terminal"]')!.click()
    })
    expect(terminalDirSpy).toHaveBeenCalledWith('/ws/docs')

    // Reopen folder context menu -> open `New ▸` cascading submenu via ArrowRight
    act(() => {
      folderRow.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 80,
          clientY: 60,
        }),
      )
    })
    const menu2 = document.body.querySelector<HTMLElement>('[data-testid="filetree-context-menu"]')!
    act(() => {
      menu2.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    const submenu = document.body.querySelector<HTMLElement>(
      '[data-testid="filetree-context-submenu"]',
    )!
    expect(submenu).not.toBeNull()
    expect(
      Array.from(submenu.querySelectorAll<HTMLElement>('[data-menu-action]')).map(
        (b) => b.dataset.menuAction,
      ),
    ).toEqual(['new-markdown', 'new-mindmap', 'new-excalidraw', 'new-csv', 'new-folder'])

    // Click Mind Map -> renders inline create input with stem selected (excluding `.mindmap`)
    await act(async () => {
      submenu.querySelector<HTMLButtonElement>('[data-menu-action="new-mindmap"]')!.click()
      await Promise.resolve()
    })
    const inlineInput = host.querySelector<HTMLInputElement>(
      '[data-testid="filetree-inline-input"]',
    )!
    expect(inlineInput).not.toBeNull()
    expect(inlineInput.value).toBe(`${t('fileTree.inline.defaultFileBase')}.mindmap`)
    expect(inlineInput.selectionStart).toBe(0)
    expect(inlineInput.selectionEnd).toBe(t('fileTree.inline.defaultFileBase').length)

    // Type custom name without extension -> commits with `.mindmap`, writes valid JSON, opens in split
    await act(async () => {
      setInputValue(inlineInput, 'roadmap')
      inlineInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(createFileSpy).toHaveBeenCalledTimes(1)
    expect(createFileSpy.mock.calls[0][0]).toBe('/ws/docs/roadmap.mindmap')
    expect(JSON.parse(createFileSpy.mock.calls[0][1])).toMatchObject({
      version: 1,
      root: { text: 'roadmap' },
    })
    expect(manager.openSpy).toHaveBeenCalledWith('/ws/docs/roadmap.mindmap', { mode: 'split' })
  })

  it('supports File context: inline Rename with IME guard & validation + rebindCardsForRename, Copy/Paste, Duplicate, and Trash confirm closing dirty cards', async () => {
    const renameSpy = vi.spyOn(platform, 'renameEntry').mockResolvedValue('/ws/docs/guide-v2.md')
    const copySpy = vi.spyOn(platform, 'copyEntry').mockResolvedValue('/ws/docs/guide copy.md')
    const trashSpy = vi.spyOn(platform, 'trashEntry').mockResolvedValue(undefined)
    const revealSpy = vi.spyOn(platform, 'revealInFileManager').mockResolvedValue(undefined)

    const rebindSpy = vi.fn(async () => {})
    const closeTrashedSpy = vi.fn()
    const fakeDirtyCard = { path: () => '/ws/docs/guide.md', dirty: () => true }

    const controller = await makeController('/ws')
    const manager = {
      ...makeManager(),
      rebindCardsForRename: rebindSpy,
      findCardsAffectedByPath: () => [fakeDirtyCard],
      closeCardsForTrashedPath: closeTrashedSpy,
    } as unknown as CardManager & { openSpy: ReturnType<typeof vi.fn> }

    await act(async () => {
      root.render(
        <>
          <FileTreePanel controller={controller} manager={manager} />
          <ConfirmDialog />
        </>,
      )
    })

    const fileRow = host.querySelector<HTMLElement>('[data-tree-path="/ws/docs/guide.md"]')!

    // 1. Open in Split & Reveal
    act(() => {
      fileRow.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 90,
          clientY: 90,
        }),
      )
    })
    act(() => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="open-split"]')!.click()
    })
    expect(manager.openSpy).toHaveBeenCalledWith('/ws/docs/guide.md', { mode: 'split' })

    act(() => {
      fileRow.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 90,
          clientY: 90,
        }),
      )
    })
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="reveal"]')!.click()
      await Promise.resolve()
    })
    expect(revealSpy).toHaveBeenCalledWith('/ws/docs/guide.md')

    // 2. Rename with IME guard, illegal `/` rejection, and valid commit
    act(() => {
      fileRow.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 90,
          clientY: 90,
        }),
      )
    })
    act(() => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="rename"]')!.click()
    })
    const renameInput = host.querySelector<HTMLInputElement>(
      '[data-testid="filetree-inline-input"]',
    )!
    expect(renameInput.value).toBe('guide.md')
    expect(renameInput.selectionStart).toBe(0)
    expect(renameInput.selectionEnd).toBe(5)

    // IME composing Enter must NOT submit
    act(() => {
      renameInput.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      setInputValue(renameInput, 'guide-v2.md')
      renameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(renameSpy).not.toHaveBeenCalled()

    // Illegal `/` name shows inline validation error and blocks renameEntry
    await act(async () => {
      renameInput.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      setInputValue(renameInput, 'bad/name.md')
      renameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await Promise.resolve()
    })
    expect(host.querySelector('[data-testid="filetree-inline-error"]')).not.toBeNull()
    expect(renameSpy).not.toHaveBeenCalled()

    // Valid name commits and rebinds open cards
    await act(async () => {
      setInputValue(renameInput, 'guide-v2.md')
      renameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(renameSpy).toHaveBeenCalledWith('/ws/docs/guide.md', '/ws/docs/guide-v2.md')
    expect(rebindSpy).toHaveBeenCalledWith('/ws/docs/guide.md', '/ws/docs/guide-v2.md', false)

    // 3. Copy -> Paste & Duplicate
    act(() => {
      fileRow.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 90,
          clientY: 90,
        }),
      )
    })
    act(() => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="copy"]')!.click()
    })
    // Now Paste into workspace root via Empty Area context menu
    const treeRoot = host.querySelector<HTMLElement>('[data-testid="filetree-root"]')!
    act(() => {
      treeRoot.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 40,
          clientY: 220,
        }),
      )
    })
    const rootMenu = document.body.querySelector<HTMLElement>(
      '[data-testid="filetree-context-menu"]',
    )!
    expect(rootMenu.dataset.contextKind).toBe('root')
    const pasteBtn = rootMenu.querySelector<HTMLButtonElement>('[data-menu-action="paste"]')!
    expect(pasteBtn.disabled).toBe(false)
    await act(async () => {
      pasteBtn.click()
      await Promise.resolve()
    })
    expect(copySpy).toHaveBeenCalledWith('/ws/docs/guide.md', '/ws', null)

    // 4. Move to Trash -> shows danger confirmation mentioning dirty card -> confirms & closes
    act(() => {
      fileRow.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 90,
          clientY: 90,
        }),
      )
    })
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-menu-action="trash"]')!.click()
      await Promise.resolve()
    })
    const dialog = host.querySelector('[role="dialog"][data-dialog-tone="danger"]')
    expect(dialog).not.toBeNull()
    expect(dialog!.textContent).toContain('未保存')
    const confirmBtn = dialog!.querySelector<HTMLButtonElement>('[data-dialog-action="confirm"]')!
    await act(async () => {
      confirmBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(trashSpy).toHaveBeenCalledWith('/ws/docs/guide.md')
    expect(closeTrashedSpy).toHaveBeenCalledWith('/ws/docs/guide.md', false)
  })

  it('expands collapsed ancestor folders, highlights, and scrolls when requestRevealInFileTree is triggered (Issue #330)', async () => {
    const tree = createTreeModel(async (p) => FIXTURE_TREE[p] ?? [], '/ws')
    await tree.refreshDir('/ws')
    // `/ws/docs` starts collapsed
    expect(tree.isExpanded('/ws/docs')).toBe(false)
    const controller = {
      tree,
      openWorkspace: vi.fn(async () => {}),
      closeWorkspace: vi.fn(),
      dispose: vi.fn(),
    } as unknown as WorkspaceController
    const manager = makeManager()

    await act(async () => {
      root.render(<FileTreePanel controller={controller} manager={manager} />)
    })
    expect(host.querySelector('[data-tree-path="/ws/docs/guide.md"]')).toBeNull()

    await act(async () => {
      requestRevealInFileTree('/ws/docs/guide.md')
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(tree.isExpanded('/ws/docs')).toBe(true)
    const revealedRow = host.querySelector<HTMLElement>('[data-tree-path="/ws/docs/guide.md"]')
    expect(revealedRow).not.toBeNull()
    expect(revealedRow!.classList.contains('is-revealed')).toBe(true)
    expect(revealedRow!.dataset.treeRevealed).toBe('true')
  })

  it('supports Scheme 1 "Send to Agent ▸" cascading submenu on file & folder rows with keyboard nav and sendToAgent payloads (Issue #337)', async () => {
    const sendSpy = vi
      .spyOn(agentHandoff, 'sendToAgent')
      .mockResolvedValue({ target: 'antigravity', sent: false })
    const controller = await makeController('/ws')
    const manager = makeManager()

    await act(async () => {
      root.render(<FileTreePanel controller={controller} manager={manager} />)
    })

    const fileRow = host.querySelector<HTMLElement>('[data-tree-path="/ws/docs/guide.md"]')!
    const folderRow = host.querySelector<HTMLElement>('[data-tree-path="/ws/docs"]')!

    const openFileAgentSubmenu = () => {
      act(() => {
        fileRow.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX: 120,
            clientY: 140,
          }),
        )
      })
      const trigger = document.body.querySelector<HTMLButtonElement>(
        '[data-menu-action="send-agent-submenu"]',
      )!
      expect(trigger).not.toBeNull()
      act(() => {
        trigger.click()
      })
      const submenu = document.body.querySelector<HTMLElement>(
        '[data-testid="filetree-context-submenu"]',
      )!
      expect(submenu).not.toBeNull()
      expect(submenu.dataset.submenuKind).toBe('send-agent')
      return submenu
    }

    // 1. File row: Attach to Composer
    const sub1 = openFileAgentSubmenu()
    expect(
      Array.from(sub1.querySelectorAll<HTMLElement>('[data-menu-action]')).map(
        (el) => el.dataset.menuAction,
      ),
    ).toEqual([
      'agent-attach',
      'agent-summarize',
      'agent-proofread',
      'agent-target-antigravity',
      'agent-target-codex',
    ])
    await act(async () => {
      sub1.querySelector<HTMLButtonElement>('[data-menu-action="agent-attach"]')!.click()
      await Promise.resolve()
    })
    expect(sendSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        target: undefined,
        autoSend: false,
        contexts: [
          expect.objectContaining({
            kind: 'file',
            relPath: 'docs/guide.md',
            absPath: '/ws/docs/guide.md',
            label: 'guide.md',
          }),
        ],
      }),
      platform,
    )

    // 2. File row: Summarize Key Points (autoSend: true)
    const sub2 = openFileAgentSubmenu()
    await act(async () => {
      sub2.querySelector<HTMLButtonElement>('[data-menu-action="agent-summarize"]')!.click()
      await Promise.resolve()
    })
    expect(sendSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        autoSend: true,
        prompt: t('agent.prompt.summarizeFile'),
        contexts: [expect.objectContaining({ kind: 'file', relPath: 'docs/guide.md' })],
      }),
      platform,
    )

    // 3. File row: Proofread Terms & Links (autoSend: true)
    const sub3 = openFileAgentSubmenu()
    await act(async () => {
      sub3.querySelector<HTMLButtonElement>('[data-menu-action="agent-proofread"]')!.click()
      await Promise.resolve()
    })
    expect(sendSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        autoSend: true,
        prompt: t('agent.prompt.proofreadFile'),
        contexts: [expect.objectContaining({ kind: 'file', relPath: 'docs/guide.md' })],
      }),
      platform,
    )

    // 4. File row: Explicit Target Codex & Antigravity
    const sub4 = openFileAgentSubmenu()
    await act(async () => {
      sub4.querySelector<HTMLButtonElement>('[data-menu-action="agent-target-codex"]')!.click()
      await Promise.resolve()
    })
    expect(sendSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        target: 'codex',
        autoSend: false,
        contexts: [expect.objectContaining({ kind: 'file', relPath: 'docs/guide.md' })],
      }),
      platform,
    )

    // 5. Folder row: Keyboard navigation (ArrowDown -> ArrowRight -> ArrowLeft -> ArrowRight -> Enter)
    //    attaches directory context with kind: 'directory'.
    act(() => {
      folderRow.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 100,
          clientY: 110,
        }),
      )
    })
    const layer = document.body.querySelector<HTMLDivElement>(
      '[data-testid="filetree-context-menu-layer"]',
    )!
    // Primary items for folder: 0=new, 1=open-terminal, 2=send-agent
    act(() => {
      layer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    act(() => {
      layer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    act(() => {
      layer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    const dirSub = document.body.querySelector<HTMLElement>(
      '[data-testid="filetree-context-submenu"]',
    )!
    expect(dirSub).not.toBeNull()
    expect(dirSub.dataset.submenuKind).toBe('send-agent')
    expect(
      Array.from(dirSub.querySelectorAll<HTMLElement>('[data-menu-action]')).map(
        (el) => el.dataset.menuAction,
      ),
    ).toEqual(['agent-attach-dir', 'agent-target-antigravity', 'agent-target-codex'])

    // ArrowLeft collapses submenu back to primary menu; ArrowRight re-opens; Enter runs Attach Folder Context.
    act(() => {
      layer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    })
    expect(document.body.querySelector('[data-testid="filetree-context-submenu"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="filetree-context-menu"]')).not.toBeNull()

    act(() => {
      layer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    await act(async () => {
      layer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await Promise.resolve()
    })
    expect(sendSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        target: undefined,
        autoSend: false,
        contexts: [
          expect.objectContaining({
            kind: 'directory',
            relPath: 'docs',
            absPath: '/ws/docs',
            label: 'docs',
          }),
        ],
      }),
      platform,
    )

    // 6. Folder row: Explicit Target Antigravity
    act(() => {
      folderRow.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 100,
          clientY: 110,
        }),
      )
    })
    act(() => {
      document.body
        .querySelector<HTMLButtonElement>('[data-menu-action="send-agent-submenu"]')!
        .click()
    })
    await act(async () => {
      document.body
        .querySelector<HTMLButtonElement>('[data-menu-action="agent-target-antigravity"]')!
        .click()
      await Promise.resolve()
    })
    expect(sendSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        target: 'antigravity',
        autoSend: false,
        contexts: [expect.objectContaining({ kind: 'directory', relPath: 'docs' })],
      }),
      platform,
    )
  })
})
