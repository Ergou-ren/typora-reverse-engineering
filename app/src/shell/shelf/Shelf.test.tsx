// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from '@codemirror/state'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { Shelf } from './Shelf'
import { DEFAULT_SHELF_DOCK_STATE } from './shelfModel'
import { shelfSwitcherApi } from './switcherApi'
import { installDispatcher } from '../../commands/dispatcher'
import { platform } from '../../platform'
import { __setSettingsForTest } from '../../settings/store'
import { getUi, setUi } from '../uiStore'
import { t, setLocale, resetLocaleForTests } from '../../i18n'
import { CardManager } from '../cardManager'
import { registerModule, resetModulesForTests } from '../modules'
import { markdownModuleDefinition } from '../../modules/markdown/module'
import type { Platform } from '../../platform/types'

function makeRestorePlatform(files: Record<string, string>): Platform {
  const map = new Map(Object.entries(files))
  return {
    kind: 'browser',
    os: 'mac',
    canonicalizePath: async (p: string) => p,
    isPathGranted: async () => true,
    openExternalUrl: async () => {},
    snapshotRect: async () => {
      throw new Error('no snapshots in tests')
    },
    listDir: async () => [],
    watchWorkspace: async () => {},
    watchFile: async () => {},
    unwatchFile: async () => {},
    checkDiskChange: async () => 'unchanged',
    openFolderDialog: async () => null,
    onFsChanged: () => () => {},
    readTextFile: async (p: string) => {
      const text = map.get(p)
      if (text === undefined) throw new Error(`missing: ${p}`)
      return text
    },
    writeTextFile: async (p: string, text: string) => {
      map.set(p, text)
    },
    openMarkdownDialog: async () => null,
    saveMarkdownDialog: async () => null,
    saveExportDialog: async () => null,
    startupElapsedMs: async () => 0,
    devConfig: async () => ({}),
    readKeybindings: async () => ({ path: '/kb.json', text: null }),
    openKeybindingsFile: async () => '/kb.json',
    setMenu: async () => {},
    setMenuItemChecked: async () => {},
    onMenuCommand: () => () => {},
    localImageUrl: () => null,
    setDocumentState: async () => {},
    confirmUnsaved: async () => 'discard',
    finishLeave: async () => {},
    onCloseRequested: () => () => {},
    beginRecoverySession: async () => 'sess-1',
    endRecoverySession: async () => {},
    writeRecovery: async () => {},
    importImage: async () => 'assets/x.png',
    deleteRecovery: async () => {},
    listOrphanedRecovery: async () => [],
    readRecovery: async () => ({ text: '', path: null }),
    confirmRecovery: async () => 'later',
    onWindowBlur: () => () => {},
  } as unknown as Platform
}

function makeManager(shelf: string[] = ['c1']) {
  const card = {
    kind: 'markdown' as const,
    title: () => 'notes.md',
    path: () => '/ws/notes.md',
  }
  return {
    shelf,
    byId: () => card,
    snapshots: new Map<string, { url: string }>(),
    focused: null,
    onChange: () => () => {},
    closeShelfCard: vi.fn(),
    reorderShelf: vi.fn(() => true),
    cardId: () => 'stage',
    hostFor: () => null,
    captureSnapshot: vi.fn(async () => {}),
    swapIn: vi.fn(async () => {}),
  } as unknown as CardManager & {
    swapIn: ReturnType<typeof vi.fn>
    reorderShelf: ReturnType<typeof vi.fn>
  }
}

function makePointerEvent(
  type: string,
  opts: { clientX?: number; clientY?: number; pointerId?: number; button?: number } = {},
): Event {
  const ev = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: opts.clientX ?? 0,
    clientY: opts.clientY ?? 0,
    button: opts.button ?? 0,
  })
  Object.defineProperty(ev, 'pointerId', { value: opts.pointerId ?? 1 })
  return ev
}

describe('Shelf preference demos', () => {
  let handler: ((payload: unknown) => void) | null = null
  let root: Root | null = null
  let container: HTMLDivElement

  function mount(manager: CardManager) {
    const stage = document.createElement('div')
    Object.defineProperty(stage, 'clientHeight', { value: 600 })
    act(() => {
      root = createRoot(container)
      root.render(<Shelf manager={manager} stageRef={{ current: stage }} />)
    })
  }

  beforeEach(() => {
    __setSettingsForTest({})
    setLocale('en')
    setUi({ toast: null, focusMode: false, shelfDock: DEFAULT_SHELF_DOCK_STATE })
    handler = null
    vi.spyOn(platform, 'onAppEvent').mockImplementation((name, cb) => {
      if (name === 'prefs-preview') handler = cb
      return () => {}
    })
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    if (root) act(() => root!.unmount())
    root = null
    container.remove()
    vi.useRealTimers()
    vi.restoreAllMocks()
    resetLocaleForTests()
  })

  it('reveals the shelf and walks the highlight for kind=thumbs', () => {
    vi.useFakeTimers()
    mount(makeManager())
    // Startup peek reveals the shelf for 1.4s (+380ms retract grace).
    act(() => vi.advanceTimersByTime(2000))
    expect(container.querySelector('.wb-shelfedge')).toBeTruthy()
    expect(container.querySelector('.wb-shelf')?.classList.contains('revealed')).toBe(false)

    act(() => handler!({ kind: 'thumbs' }))
    expect(container.querySelector('.wb-shelf')?.classList.contains('revealed')).toBe(true)
    expect(container.querySelector('.wb-shelfedge')).toBeNull()

    act(() => vi.advanceTimersByTime(420))
    expect(container.querySelector('.wb-shelfthumb')?.classList.contains('selected')).toBe(true)
    act(() => vi.advanceTimersByTime(420))
    expect(container.querySelector('.wb-shelfthumb')?.classList.contains('selected')).toBe(false)
  })

  it('keeps a demo-pressed shelf revealed while the startup peek retract is pending', () => {
    vi.useFakeTimers()
    mount(makeManager())
    // Startup peek is still running (1.4s reveal + 380ms retract grace).
    act(() => vi.advanceTimersByTime(200))
    act(() => handler!({ kind: 'thumbs' }))
    act(() => vi.advanceTimersByTime(2000))
    expect(container.querySelector('.wb-shelf')?.classList.contains('revealed')).toBe(true)
  })

  it('restarts the highlight walk when the demo is pressed again', () => {
    vi.useFakeTimers()
    mount(makeManager(['c1', 'c2']))
    act(() => vi.advanceTimersByTime(2000))
    act(() => handler!({ kind: 'thumbs' }))
    act(() => vi.advanceTimersByTime(420))
    const thumbs = container.querySelectorAll('.wb-shelfthumb')
    expect(thumbs[0].classList.contains('selected')).toBe(true)

    act(() => handler!({ kind: 'thumbs' }))
    act(() => vi.advanceTimersByTime(420))
    // The old walk was stopped, so the second slot is not selected yet.
    expect(container.querySelectorAll('.wb-shelfthumb')[1].classList.contains('selected')).toBe(
      false,
    )
    act(() => vi.advanceTimersByTime(420))
    expect(container.querySelectorAll('.wb-shelfthumb')[1].classList.contains('selected')).toBe(
      true,
    )
  })

  it('swaps the first shelved card in for kind=swap', async () => {
    const manager = makeManager()
    mount(manager)
    await act(async () => {
      handler!({ kind: 'swap' })
    })
    expect(manager.swapIn).toHaveBeenCalledWith('c1')
  })

  it('shows a hint instead of staying silent when the shelf is empty', () => {
    vi.useFakeTimers()
    mount(makeManager([]))
    act(() => handler!({ kind: 'thumbs' }))
    expect(getUi().toast).toBe(t('shelf.empty'))
    act(() => handler!({ kind: 'swap' }))
    expect(getUi().toast).toBe(t('shelf.empty'))
  })

  it('hovering a thumbnail never triggers captureSnapshot, and clicking clears hover preview and skips duplicate swapIn recapture (Issue #79)', async () => {
    const focused = {
      kind: 'markdown' as const,
      title: () => 'active.md',
      path: () => '/ws/active.md',
    }
    const manager = makeManager(['c1'])
    ;(manager as unknown as { focused: unknown }).focused = focused
    const stage = document.createElement('div')
    Object.defineProperty(stage, 'clientHeight', { value: 600 })
    stage.classList.add('wb-swapping')

    let swappingClearedBeforeCapture = false
    manager.captureSnapshot = vi.fn(async () => {
      swappingClearedBeforeCapture = !stage.classList.contains('wb-swapping')
    })

    act(() => {
      root = createRoot(container)
      root.render(<Shelf manager={manager} stageRef={{ current: stage }} />)
    })

    // Hover thumbnail slot -> preview popup appears, captureSnapshot is NOT called.
    const slot = container.querySelector('.wb-shelfslot') as HTMLElement
    expect(slot).toBeTruthy()
    act(() => {
      slot.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(container.querySelector('.wb-shelfpreview')).toBeTruthy()
    expect(manager.captureSnapshot).not.toHaveBeenCalled()

    // Click thumbnail -> preview clears, wb-swapping is cleared before capture,
    // captureSnapshot runs once, and swapIn receives skipOutgoingSnapshot: true.
    await act(async () => {
      slot.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(container.querySelector('.wb-shelfpreview')).toBeNull()
    expect(swappingClearedBeforeCapture).toBe(true)
    expect(manager.captureSnapshot).toHaveBeenCalledTimes(1)
    expect(manager.captureSnapshot).toHaveBeenCalledWith(focused)
    expect(manager.swapIn).toHaveBeenCalledWith('c1', { skipOutgoingSnapshot: true })
  })

  it('renders compact layered edge tabs without count pill, pulls out only the hovered middle tab, and shows Pure White preview card (Issue #278)', () => {
    vi.useFakeTimers()
    setUi({ workspaceRoot: '/ws' })
    const cards: Record<string, unknown> = {
      c1: {
        kind: 'markdown',
        title: () => '写作规范.md',
        path: () => '/ws/docs/写作规范.md',
        dirty: () => true,
      },
      c2: {
        kind: 'terminal',
        title: () => 'prod-sg-01',
        path: () => null,
        dirty: () => false,
        sessionKind: () => 'ssh',
        sshTargetLabel: () => '10.24.0.18',
        isExited: () => false,
      },
      c3: {
        kind: 'epub',
        title: () => '深入浅出 Rust.epub',
        path: () => '/ws/books/深入浅出 Rust.epub',
        dirty: () => false,
      },
    }
    const manager = {
      ...makeManager(['c1', 'c2', 'c3']),
      byId: (id: string) => cards[id] ?? null,
    } as unknown as CardManager & { closeShelfCard: ReturnType<typeof vi.fn> }

    mount(manager)
    act(() => vi.advanceTimersByTime(2000))

    // Unhovered edge renders 3 compact bottom-over-top tabs with status dots and no count badge.
    const edgeTabs = container.querySelectorAll<HTMLElement>('.wb-shelfedge-tab')
    expect(edgeTabs).toHaveLength(3)
    expect(edgeTabs[0].querySelector('.wb-shelfspine-dot.dirty')).not.toBeNull()
    expect(edgeTabs[1].querySelector('.wb-shelfspine-dot.running')).not.toBeNull()
    expect(edgeTabs[2].querySelector('.wb-shelfspine-dot')).toBeNull()
    expect(container.querySelector('.wb-shelfedge')?.textContent).toBe('')

    // Reveal and hover the middle item (c2): ONLY c2 expands, c1 & c3 stay compact.
    act(() => handler!({ kind: 'thumbs' }))
    const slots = container.querySelectorAll<HTMLElement>('.wb-shelfslot')
    act(() => {
      slots[1].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    const thumbs = container.querySelectorAll<HTMLElement>('.wb-shelfthumb')
    expect(thumbs[0].dataset.spineState).toBe('compact')
    expect(thumbs[1].dataset.spineState).toBe('expanded')
    expect(thumbs[2].dataset.spineState).toBe('compact')
    expect(thumbs[0].querySelector('.wb-shelfspine-title')).toBeNull()
    expect(thumbs[1].querySelector('.wb-shelfspine-title')?.textContent).toBe('prod-sg-01')
    expect(thumbs[2].querySelector('.wb-shelfspine-title')).toBeNull()

    // Middle expansion leaves breathing room before the item below it.
    const midBottom = parseFloat(slots[1].style.top) + parseFloat(slots[1].style.height)
    expect(parseFloat(slots[2].style.top)).toBeGreaterThanOrEqual(midBottom + 4)

    // Preview card renders SSH badge, index pill, SSH target subtitle, and swap hint.
    const preview = container.querySelector<HTMLElement>('.wb-shelfpreview')!
    expect(preview).not.toBeNull()
    expect(preview.querySelector('.wb-ssh-badge')?.textContent).toBe('SSH')
    expect(preview.querySelector('.wb-shelfpreview-index')?.textContent).toBe('2 / 3')
    expect(preview.querySelector('.wb-shelfpreview-meta')?.textContent).toBe('SSH · 10.24.0.18')
    expect(preview.querySelector('.wb-shelfpreview-hint')?.textContent).toBe(t('shelf.clickToSwap'))

    // Close button on the expanded spine calls closeShelfCard without triggering swapIn.
    const closeBtn = thumbs[1].querySelector<HTMLButtonElement>('.wb-shelfclose')!
    expect(closeBtn).not.toBeNull()
    act(() => {
      closeBtn.click()
    })
    expect(manager.closeShelfCard).toHaveBeenCalledWith('c2')
    expect(manager.swapIn).not.toHaveBeenCalled()
    setUi({ workspaceRoot: null })
  })

  it('renders live miniature Markdown preview for unsnapshotted Markdown cards, prioritizes real img snapshots, and falls back for empty/mock/non-MD cards (Issue #282)', () => {
    const richDoc = Text.of([
      '---',
      'title: Spec',
      '---',
      '# Shelf Restore Spec',
      'Uses `Text.line(n)` in **O(1)** time.',
      '> Restored cards render crisp miniature prose.',
      '```ts',
      'const preview = true',
      '```',
    ])
    const emptyDoc = Text.of(['---', 'title: Only Frontmatter', '---', ''])
    const cards: Record<string, unknown> = {
      mdRich: {
        kind: 'markdown',
        title: () => 'spec.md',
        path: () => '/ws/spec.md',
        dirty: () => false,
        view: { state: { doc: richDoc } },
      },
      mdSnap: {
        kind: 'markdown',
        title: () => 'captured.md',
        path: () => '/ws/captured.md',
        dirty: () => false,
        view: { state: { doc: richDoc } },
      },
      mdEmpty: {
        kind: 'markdown',
        title: () => 'empty.md',
        path: () => '/ws/empty.md',
        dirty: () => false,
        view: { state: { doc: emptyDoc } },
      },
      epubCard: {
        kind: 'epub',
        title: () => 'book.epub',
        path: () => '/ws/book.epub',
        dirty: () => false,
      },
    }
    const snapshots = new Map<string, { url: string; width: number; height: number }>([
      ['mdSnap', { url: 'blob:snapshot-1', width: 320, height: 200 }],
    ])
    const manager = {
      ...makeManager(['mdRich', 'mdSnap', 'mdEmpty', 'epubCard']),
      byId: (id: string) => cards[id] ?? null,
      snapshots,
    } as unknown as CardManager

    mount(manager)
    const slots = container.querySelectorAll<HTMLElement>('.wb-shelfslot')

    // 1. Unsnapshotted rich Markdown card -> renders .wb-shelfpreview-md miniature page
    act(() => {
      slots[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    const mdPreview = container.querySelector<HTMLElement>('.wb-shelfpreview-md')
    expect(mdPreview).not.toBeNull()
    expect(container.querySelector('.wb-shelfpreview-tile')).toBeNull()
    expect(mdPreview?.querySelector('.wb-shelfpreview-md-h1')?.textContent).toBe(
      'Shelf Restore Spec',
    )
    expect(mdPreview?.querySelector('.wb-shelfpreview-md-inline-code')?.textContent).toBe(
      'Text.line(n)',
    )
    expect(mdPreview?.querySelector('.wb-shelfpreview-md-quote')?.textContent).toContain(
      'Restored cards render crisp miniature prose.',
    )
    expect(mdPreview?.querySelector('.wb-shelfpreview-md-code-head')?.textContent).toBe('ts')
    expect(mdPreview?.querySelector('.wb-shelfpreview-md-code-body')?.textContent).toBe(
      'const preview = true',
    )

    // 2. Card with a captured real snapshot -> prioritizes <img> over miniature preview
    act(() => {
      slots[1].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    const img = container.querySelector<HTMLImageElement>('img.wb-shelfpreview-img')
    expect(img).not.toBeNull()
    expect(img?.getAttribute('src')).toBe('blob:snapshot-1')
    expect(container.querySelector('.wb-shelfpreview-md')).toBeNull()

    // 3. Frontmatter-only / empty Markdown card -> gracefully falls back to .wb-shelfpreview-tile
    act(() => {
      slots[2].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(container.querySelector('.wb-shelfpreview-md')).toBeNull()
    expect(container.querySelector('.wb-shelfpreview-tile-title')?.textContent).toBe('empty.md')

    // 4. Non-Markdown card without snapshot -> gracefully falls back to .wb-shelfpreview-tile
    act(() => {
      slots[3].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(container.querySelector('.wb-shelfpreview-md')).toBeNull()
    expect(container.querySelector('.wb-shelfpreview-tile-title')?.textContent).toBe('book.epub')
  })

  it('links restored scrollTopLine from CardManager.restoreSession() to Shelf preview and clears it on swapIn (Issue #282)', async () => {
    resetModulesForTests()
    registerModule({
      id: 'markdown',
      fileExtensions: ['md', 'markdown'],
      definition: markdownModuleDefinition(),
    })
    const longLines = ['# Top Heading']
    for (let i = 2; i <= 25; i++) longLines.push(`Intro line ${i}`)
    longLines.push('## Mid Section At Line 26')
    longLines.push('Restored viewport paragraph.')

    const fakePlatform = makeRestorePlatform({
      '/ws/stage.md': '# Stage Active\nOn stage.',
      '/ws/shelved.md': longLines.join('\n'),
    })
    const manager = new CardManager({
      platform: fakePlatform,
      notify: () => {},
    })

    await manager.restoreSession({
      version: 1,
      workspaceRoot: '/ws',
      sidebar: { open: true, panel: 'home', homeTab: 'files' },
      stage: { type: 'leaf', cardId: 'r1' },
      shelf: ['r2'],
      focused: 'r1',
      cards: {
        r1: { kind: 'markdown', path: '/ws/stage.md', mode: 'hybrid', scrollTopLine: 1 },
        r2: { kind: 'markdown', path: '/ws/shelved.md', mode: 'hybrid', scrollTopLine: 26 },
      },
    })

    // Background shelf restore settles on the next microtasks
    for (let i = 0; i < 20 && manager.shelf.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 10))
    }
    expect(manager.shelf).toHaveLength(1)
    const shelvedId = manager.shelf[0]
    const shelvedCard = manager.byId(shelvedId)!
    expect(manager.restoredScrollTopLine(shelvedCard)).toBe(26)

    mount(manager)
    const slot = container.querySelector<HTMLElement>('.wb-shelfslot')!
    act(() => {
      slot.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })

    const preview = container.querySelector<HTMLElement>('.wb-shelfpreview-md')
    expect(preview).not.toBeNull()
    expect(preview?.querySelector('.wb-shelfpreview-md-h2')?.textContent).toBe(
      'Mid Section At Line 26',
    )
    expect(preview?.textContent).not.toContain('Top Heading')

    // Once swapped onto the stage, the temporary restoredScrollTopLine record is cleared
    await act(async () => {
      await manager.swapIn(shelvedId)
    })
    expect(manager.restoredScrollTopLine(shelvedCard)).toBeNull()
  })
})

describe('Shelf dual-gesture Pointer Events reorder, 4-edge docking & floating island (Issue #326)', () => {
  let root: Root | null = null
  let container: HTMLDivElement
  let stage: HTMLDivElement

  function makeLiveManager(initialShelf: string[]) {
    const listeners = new Set<() => void>()
    const cards: Record<string, unknown> = {}
    for (const id of initialShelf) {
      cards[id] = {
        kind: 'markdown',
        title: () => `${id}.md`,
        path: () => `/ws/${id}.md`,
        dirty: () => false,
      }
    }
    const mgr = {
      shelf: [...initialShelf],
      byId: (id: string) => cards[id] ?? null,
      snapshots: new Map<string, { url: string }>(),
      focused: null,
      onChange: (cb: () => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
      closeShelfCard: vi.fn(),
      reorderShelf: vi.fn((fromIdx: number, toIdx: number) => {
        if (fromIdx === toIdx || fromIdx < 0 || fromIdx >= mgr.shelf.length) return false
        const next = [...mgr.shelf]
        const [moved] = next.splice(fromIdx, 1)
        next.splice(Math.max(0, Math.min(next.length, toIdx)), 0, moved)
        mgr.shelf = next
        for (const l of listeners) l()
        return true
      }),
      cardId: () => 'stage',
      hostFor: () => null,
      captureSnapshot: vi.fn(async () => {}),
      swapIn: vi.fn(async () => {}),
    }
    return mgr as unknown as CardManager & {
      shelf: string[]
      reorderShelf: ReturnType<typeof vi.fn>
      swapIn: ReturnType<typeof vi.fn>
    }
  }

  function mountWithStage(manager: CardManager, width = 1000, height = 600) {
    stage = document.createElement('div')
    Object.defineProperty(stage, 'clientWidth', { value: width, configurable: true })
    Object.defineProperty(stage, 'clientHeight', { value: height, configurable: true })
    stage.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        right: width,
        bottom: height,
        width,
        height,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect
    act(() => {
      root = createRoot(container)
      root.render(<Shelf manager={manager} stageRef={{ current: stage }} />)
    })
  }

  beforeEach(() => {
    __setSettingsForTest({ 'shelf.displayMode': 'float' })
    setLocale('en')
    setUi({ toast: null, focusMode: false, shelfDock: DEFAULT_SHELF_DOCK_STATE })
    vi.spyOn(platform, 'onAppEvent').mockImplementation(() => () => {})
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    if (root) act(() => root!.unmount())
    root = null
    container.remove()
    vi.useRealTimers()
    vi.restoreAllMocks()
    resetLocaleForTests()
    setUi({ focusMode: false, shelfDock: DEFAULT_SHELF_DOCK_STATE })
  })

  it('reorders spines when dragging >= 6px along main axis, hides preview, shows 2px insertion line, and suppresses synthetic click; < 6px still swaps', async () => {
    const manager = makeLiveManager(['c1', 'c2', 'c3', 'c4'])
    mountWithStage(manager)

    // Hover slot 0 -> preview visible
    const slots = container.querySelectorAll<HTMLElement>('.wb-shelfslot')
    act(() => {
      slots[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(container.querySelector('.wb-shelfpreview')).not.toBeNull()

    // Drag < 6px along Y + click -> still swaps card cleanly
    act(() => {
      slots[0].dispatchEvent(makePointerEvent('pointerdown', { clientX: 988, clientY: 260 }))
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 988, clientY: 264 }))
      window.dispatchEvent(makePointerEvent('pointerup', { clientX: 988, clientY: 264 }))
    })
    await act(async () => {
      slots[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(manager.swapIn).toHaveBeenCalledTimes(1)
    expect(manager.reorderShelf).not.toHaveBeenCalled()

    // Drag >= 6px along Y (downward past slot 2) -> locks reorder, hides preview, shows insertion line
    // Moving the pointer clears post-swap hover suppression before re-hovering
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 988, clientY: 260 }))
    })
    act(() => {
      slots[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(container.querySelector('.wb-shelfpreview')).not.toBeNull()

    act(() => {
      slots[0].dispatchEvent(makePointerEvent('pointerdown', { clientX: 988, clientY: 260 }))
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 988, clientY: 315 }))
    })
    expect(container.querySelector('.wb-shelfpreview')).toBeNull()
    expect(container.querySelector('.wb-shelf')?.getAttribute('data-dragging')).toBe('reorder')
    const insertLine = container.querySelector<HTMLElement>('.wb-shelf-insert-line')
    expect(insertLine).not.toBeNull()
    expect(insertLine?.dataset.orientation).toBe('vertical')

    // Pointerup commits reorder; trailing synthetic click is suppressed (no extra swapIn)
    act(() => {
      window.dispatchEvent(makePointerEvent('pointerup', { clientX: 988, clientY: 315 }))
      slots[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(manager.reorderShelf).toHaveBeenCalledWith(0, 2)
    expect(manager.shelf).toEqual(['c2', 'c3', 'c1', 'c4'])
    expect(manager.swapIn).toHaveBeenCalledTimes(1)
    expect(container.querySelector('.wb-shelf-insert-line')).toBeNull()

    // Horizontal reorder when docked on top edge (main axis is X >= 6px)
    act(() => {
      setUi({
        shelfDock: { dock: 'top', edgeOffsetRatio: 0.5, floatingPos: { xRatio: 0.5, yRatio: 0.5 } },
      })
    })
    const topSlots = container.querySelectorAll<HTMLElement>('.wb-shelfslot')
    act(() => {
      topSlots[0].dispatchEvent(makePointerEvent('pointerdown', { clientX: 460, clientY: 12 }))
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 525, clientY: 12 }))
    })
    const hInsertLine = container.querySelector<HTMLElement>('.wb-shelf-insert-line')
    expect(hInsertLine).not.toBeNull()
    expect(hInsertLine?.dataset.orientation).toBe('horizontal')
    act(() => {
      window.dispatchEvent(makePointerEvent('pointerup', { clientX: 525, clientY: 12 }))
    })
    expect(manager.shelf[0]).not.toBe('c2')
  })

  it('lifts whole shelf on cross-axis drag >= 26px, previews & snaps to all 4 edges (<= 48px), and switches orientation', () => {
    const manager = makeLiveManager(['c1', 'c2', 'c3', 'c4'])
    mountWithStage(manager)

    // 1. Detach from right edge (>= 26px left) and snap to LEFT edge (<= 48px)
    const firstSlot = () => container.querySelectorAll<HTMLElement>('.wb-shelfslot')[0]
    act(() => {
      firstSlot().dispatchEvent(makePointerEvent('pointerdown', { clientX: 988, clientY: 280 }))
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 30, clientY: 300 }))
    })
    const leftSnap = container.querySelector<HTMLElement>('.wb-shelf-snap-preview')
    expect(leftSnap?.dataset.snapEdge).toBe('left')
    act(() => {
      window.dispatchEvent(makePointerEvent('pointerup', { clientX: 30, clientY: 300 }))
      firstSlot().dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(getUi().shelfDock.dock).toBe('left')
    expect(container.querySelector('.wb-shelf')?.getAttribute('data-dock')).toBe('left')
    expect(container.querySelector('.wb-shelf')?.getAttribute('data-orientation')).toBe('vertical')
    expect(manager.swapIn).not.toHaveBeenCalled()

    // 2. Detach from left edge and snap to TOP edge -> switches to horizontal orientation
    act(() => {
      firstSlot().dispatchEvent(makePointerEvent('pointerdown', { clientX: 12, clientY: 300 }))
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 500, clientY: 20 }))
    })
    expect(container.querySelector<HTMLElement>('.wb-shelf-snap-preview')?.dataset.snapEdge).toBe(
      'top',
    )
    act(() => {
      window.dispatchEvent(makePointerEvent('pointerup', { clientX: 500, clientY: 20 }))
    })
    expect(getUi().shelfDock.dock).toBe('top')
    expect(container.querySelector('.wb-shelf')?.getAttribute('data-orientation')).toBe(
      'horizontal',
    )

    // 3. Detach from top edge (cross-axis is Y >= 26px) and snap to BOTTOM edge
    act(() => {
      firstSlot().dispatchEvent(makePointerEvent('pointerdown', { clientX: 500, clientY: 12 }))
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 500, clientY: 580 }))
    })
    expect(container.querySelector<HTMLElement>('.wb-shelf-snap-preview')?.dataset.snapEdge).toBe(
      'bottom',
    )
    act(() => {
      window.dispatchEvent(makePointerEvent('pointerup', { clientX: 500, clientY: 580 }))
    })
    expect(getUi().shelfDock.dock).toBe('bottom')
    expect(container.querySelector('.wb-shelf')?.getAttribute('data-orientation')).toBe(
      'horizontal',
    )

    // 4. Detach from bottom edge and snap back to RIGHT edge
    act(() => {
      firstSlot().dispatchEvent(makePointerEvent('pointerdown', { clientX: 500, clientY: 588 }))
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 980, clientY: 300 }))
    })
    expect(container.querySelector<HTMLElement>('.wb-shelf-snap-preview')?.dataset.snapEdge).toBe(
      'right',
    )
    act(() => {
      window.dispatchEvent(makePointerEvent('pointerup', { clientX: 980, clientY: 300 }))
    })
    expect(getUi().shelfDock.dock).toBe('right')
    expect(container.querySelector('.wb-shelf')?.getAttribute('data-orientation')).toBe('vertical')
  })

  it('parks in-place as compact floating island when released > 48px from all edges, and relocates via the 3-dot grip handle', () => {
    const manager = makeLiveManager(['c1', 'c2', 'c3', 'c4'])
    mountWithStage(manager)

    const slot0 = container.querySelectorAll<HTMLElement>('.wb-shelfslot')[0]
    act(() => {
      slot0.dispatchEvent(makePointerEvent('pointerdown', { clientX: 988, clientY: 280 }))
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 460, clientY: 260 }))
    })
    // In center area (> 48px from all edges) -> no edge snap preview
    expect(container.querySelector('.wb-shelf-snap-preview')).toBeNull()

    act(() => {
      window.dispatchEvent(makePointerEvent('pointerup', { clientX: 460, clientY: 260 }))
    })
    expect(getUi().shelfDock.dock).toBe('floating')
    const shelfEl = container.querySelector<HTMLElement>('.wb-shelf')!
    expect(shelfEl.dataset.dock).toBe('floating')
    const handle = container.querySelector<HTMLElement>('.wb-shelf-handle')!
    expect(handle).not.toBeNull()
    expect(handle.querySelectorAll('.wb-shelf-handle-dot')).toHaveLength(3)

    // Drag the 3-dot handle to relocate the floating island to another center spot
    const prevXRatio = getUi().shelfDock.floatingPos.xRatio
    act(() => {
      handle.dispatchEvent(makePointerEvent('pointerdown', { clientX: 460, clientY: 240 }))
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 240, clientY: 320 }))
      window.dispatchEvent(makePointerEvent('pointerup', { clientX: 240, clientY: 320 }))
    })
    expect(getUi().shelfDock.dock).toBe('floating')
    expect(getUi().shelfDock.floatingPos.xRatio).toBeLessThan(prevXRatio)
  })

  it('cancels drag losslessly on Escape via ADR 0002 registerKeyInterceptor and suppresses trailing synthetic click', () => {
    const uninstall = installDispatcher({
      getTable: () => [],
      getActiveScopes: () => ['global'],
      getContext: () => ({ editor: null, card: null }),
    })
    try {
      const manager = makeLiveManager(['c1', 'c2', 'c3', 'c4'])
      mountWithStage(manager)

      const slots = container.querySelectorAll<HTMLElement>('.wb-shelfslot')
      // Start a whole-shelf drag toward left edge
      act(() => {
        slots[0].dispatchEvent(makePointerEvent('pointerdown', { clientX: 988, clientY: 280 }))
        window.dispatchEvent(makePointerEvent('pointermove', { clientX: 25, clientY: 280 }))
      })
      expect(container.querySelector('.wb-shelf-snap-preview')).not.toBeNull()

      // Press Escape -> ADR 0002 interceptor cancels drag and restores original dock
      const escEv = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
      act(() => {
        window.dispatchEvent(escEv)
      })
      expect(escEv.defaultPrevented).toBe(true)
      expect(container.querySelector('.wb-shelf-snap-preview')).toBeNull()
      expect(container.querySelector('.wb-shelf')?.getAttribute('data-dragging')).toBeNull()
      expect(getUi().shelfDock.dock).toBe('right')

      // Trailing synthetic click is suppressed
      act(() => {
        slots[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      expect(manager.swapIn).not.toHaveBeenCalled()
      expect(manager.reorderShelf).not.toHaveBeenCalled()
    } finally {
      uninstall()
    }
  })

  it('opens Pure White preview card inward for all 5 dock modes', () => {
    const manager = makeLiveManager(['c1', 'c2'])
    mountWithStage(manager)

    const cases: readonly {
      dockState: typeof DEFAULT_SHELF_DOCK_STATE
      expectedPlacement: 'left' | 'right' | 'bottom' | 'top'
    }[] = [
      {
        dockState: {
          dock: 'right',
          edgeOffsetRatio: 0.5,
          floatingPos: { xRatio: 0.5, yRatio: 0.5 },
        },
        expectedPlacement: 'left',
      },
      {
        dockState: {
          dock: 'left',
          edgeOffsetRatio: 0.5,
          floatingPos: { xRatio: 0.5, yRatio: 0.5 },
        },
        expectedPlacement: 'right',
      },
      {
        dockState: { dock: 'top', edgeOffsetRatio: 0.5, floatingPos: { xRatio: 0.5, yRatio: 0.5 } },
        expectedPlacement: 'bottom',
      },
      {
        dockState: {
          dock: 'bottom',
          edgeOffsetRatio: 0.5,
          floatingPos: { xRatio: 0.5, yRatio: 0.5 },
        },
        expectedPlacement: 'top',
      },
      {
        dockState: {
          dock: 'floating',
          edgeOffsetRatio: 0.5,
          floatingPos: { xRatio: 0.2, yRatio: 0.5 },
        },
        expectedPlacement: 'right',
      },
      {
        dockState: {
          dock: 'floating',
          edgeOffsetRatio: 0.5,
          floatingPos: { xRatio: 0.8, yRatio: 0.5 },
        },
        expectedPlacement: 'left',
      },
    ]

    for (const c of cases) {
      act(() => {
        setUi({ shelfDock: c.dockState })
      })
      const slot = container.querySelector<HTMLElement>('.wb-shelfslot')!
      act(() => {
        slot.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      })
      const preview = container.querySelector<HTMLElement>('.wb-shelfpreview')!
      expect(preview).not.toBeNull()
      expect(preview.dataset.placement).toBe(c.expectedPlacement)
    }
  })

  it('stays compatible with autoHide (4-edge reveal & floating stays visible), floatAvoid, focusMode & ⌃Tab switcher', () => {
    vi.useFakeTimers()
    __setSettingsForTest({ 'shelf.displayMode': 'autoHide' })
    setUi({
      shelfDock: { dock: 'left', edgeOffsetRatio: 0.5, floatingPos: { xRatio: 0.5, yRatio: 0.5 } },
    })
    const manager = makeLiveManager(['c1', 'c2'])
    mountWithStage(manager)

    // After startup peek retracts, left-docked edge strip is shown
    act(() => vi.advanceTimersByTime(2000))
    const edge = container.querySelector<HTMLElement>('.wb-shelfedge')
    expect(edge?.dataset.dock).toBe('left')

    // Moving mouse within 14px of left edge reveals shelf
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 8, clientY: 300 }))
    })
    expect(container.querySelector('.wb-shelf')?.classList.contains('revealed')).toBe(true)

    // Floating mode has no edge to hide against -> stays revealed even in autoHide
    act(() => {
      setUi({
        shelfDock: {
          dock: 'floating',
          edgeOffsetRatio: 0.5,
          floatingPos: { xRatio: 0.5, yRatio: 0.5 },
        },
      })
      vi.advanceTimersByTime(2000)
    })
    expect(container.querySelector('.wb-shelfedge')).toBeNull()
    expect(container.querySelector('.wb-shelf')?.classList.contains('revealed')).toBe(true)

    // floatAvoid dodges on stage mousedown and restores near docked edge (<= 24px)
    act(() => {
      __setSettingsForTest({ 'shelf.displayMode': 'floatAvoid' })
      setUi({
        shelfDock: { dock: 'top', edgeOffsetRatio: 0.5, floatingPos: { xRatio: 0.5, yRatio: 0.5 } },
      })
    })
    act(() => {
      stage.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    expect(container.querySelector('.wb-shelf')?.classList.contains('dodged')).toBe(true)
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 500, clientY: 16 }))
    })
    expect(container.querySelector('.wb-shelf')?.classList.contains('dodged')).toBe(false)

    // ⌃Tab switcher highlights cards cleanly when docked on top
    act(() => {
      shelfSwitcherApi.next(false)
    })
    expect(shelfSwitcherApi.isActive()).toBe(true)
    expect(container.querySelectorAll('.wb-shelfthumb')[0].classList.contains('selected')).toBe(
      true,
    )

    // focusMode hides shelf and cancels switcher
    act(() => {
      setUi({ focusMode: true })
    })
    expect(container.querySelector('.wb-shelf')).toBeNull()
    expect(shelfSwitcherApi.isActive()).toBe(false)
  })

  it('shrinks and clamps preview card width when right sidebar narrows stage to 380px so it never overlaps the right-edge spine stack', () => {
    const manager = makeLiveManager(['c1', 'c2', 'c3', 'c4'])
    // Simulate dual sidebars open narrowing `.wb-stage-inner` to 380px
    mountWithStage(manager, 380, 600)

    const slot0 = container.querySelectorAll<HTMLElement>('.wb-shelfslot')[0]
    act(() => {
      slot0.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    const preview = container.querySelector<HTMLElement>('.wb-shelfpreview')!
    expect(preview).not.toBeNull()
    expect(preview.dataset.placement).toBe('left')
    const left = parseFloat(preview.style.left)
    const width = parseFloat(preview.style.width)
    expect(left).toBeGreaterThanOrEqual(12)
    expect(width).toBeLessThan(344)
    expect(width).toBe(317)
    // Right edge of preview stays strictly left of the 41px expanded spine (380 - 41 = 339) with 10px gap
    expect(left + width).toBeLessThanOrEqual(380 - 41 - 10)

    // Dynamically expanding stage width (closing right sidebar) updates preview back to full 344px via sidebar layout sync
    stage.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        right: 900,
        bottom: 600,
        width: 900,
        height: 600,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect
    act(() => {
      setUi({ rightSidebarOpen: false, rightSidebarWidth: 256, sidebarWidth: 240 })
    })
    const widePreview = container.querySelector<HTMLElement>('.wb-shelfpreview')!
    expect(parseFloat(widePreview.style.width)).toBe(344)
    expect(parseFloat(widePreview.style.left) + 344).toBeLessThanOrEqual(900 - 41 - 10)
  })

  it('reveals the pure-paper 3-dot drag handle on hover across all 5 dock states, hides when unhovered, clears preview on handle hover, and drags immediately from handle', () => {
    vi.useFakeTimers()
    const manager = makeLiveManager(['c1', 'c2', 'c3', 'c4'])
    mountWithStage(manager, 1000, 600)

    const shelfEl = () => container.querySelector<HTMLElement>('.wb-shelf')!
    const handleEl = () => container.querySelector<HTMLElement>('.wb-shelf-handle')!

    // 1. Unhovered right-docked shelf: handle is hidden
    expect(handleEl().dataset.visible).toBe('false')
    expect(handleEl().classList.contains('visible')).toBe(false)
    expect(handleEl().dataset.dock).toBe('right')
    const initialRightTop = parseFloat(shelfEl().style.top)

    // 2. Hovering right-docked shelf & spine 0/1 reveals handle and preview card with 0px top jump
    act(() => {
      shelfEl().dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      container
        .querySelectorAll<HTMLElement>('.wb-shelfslot')[0]
        .dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(handleEl().dataset.visible).toBe('true')
    expect(handleEl().classList.contains('visible')).toBe(true)
    expect(container.querySelector('.wb-shelfpreview')).not.toBeNull()
    expect(parseFloat(shelfEl().style.top)).toBe(initialRightTop)

    act(() => {
      container
        .querySelectorAll<HTMLElement>('.wb-shelfslot')[1]
        .dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(parseFloat(shelfEl().style.top)).toBe(initialRightTop)

    // Moving pointer onto the handle clears the expanded preview card while keeping top stationary (0px jump)
    act(() => {
      handleEl().dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(container.querySelector('.wb-shelfpreview')).toBeNull()
    expect(handleEl().dataset.visible).toBe('true')
    expect(parseFloat(shelfEl().style.top)).toBe(initialRightTop)

    // Dragging the handle on right-docked shelf immediately enters `dock` mode (without 26px cross-axis threshold!)
    act(() => {
      handleEl().dispatchEvent(makePointerEvent('pointerdown', { clientX: 988, clientY: 245 }))
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 980, clientY: 245 }))
    })
    expect(shelfEl().dataset.dragging).toBe('dock')
    // Move to top edge and release -> docks to top
    act(() => {
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 500, clientY: 20 }))
      window.dispatchEvent(makePointerEvent('pointerup', { clientX: 500, clientY: 20 }))
    })
    expect(getUi().shelfDock.dock).toBe('top')
    expect(handleEl().dataset.dock).toBe('top')
    expect(handleEl().dataset.orientation).toBe('horizontal')

    // Leaving shelf hides the handle after the 180ms leave grace
    act(() => {
      shelfEl().dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
      vi.advanceTimersByTime(200)
    })
    expect(handleEl().dataset.visible).toBe('false')

    // 3. Hovering top-docked shelf reveals horizontal handle with 0px left jump and dragging it parks in center floating
    const initialTopLeft = parseFloat(shelfEl().style.left)
    act(() => {
      shelfEl().dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      container
        .querySelectorAll<HTMLElement>('.wb-shelfslot')[0]
        .dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(handleEl().dataset.visible).toBe('true')
    expect(parseFloat(shelfEl().style.left)).toBe(initialTopLeft)
    act(() => {
      handleEl().dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(parseFloat(shelfEl().style.left)).toBe(initialTopLeft)
    act(() => {
      handleEl().dispatchEvent(makePointerEvent('pointerdown', { clientX: 445, clientY: 12 }))
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 445, clientY: 18 }))
    })
    expect(shelfEl().dataset.dragging).toBe('dock')
    act(() => {
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 460, clientY: 280 }))
      window.dispatchEvent(makePointerEvent('pointerup', { clientX: 460, clientY: 280 }))
    })
    expect(getUi().shelfDock.dock).toBe('floating')
  })

  it('keeps preview card alive when moving pointer from spine into preview and opens document on preview click across docked & floating states', async () => {
    vi.useFakeTimers()
    const manager = makeLiveManager(['c1', 'c2', 'c3'])
    mountWithStage(manager, 1000, 600)

    const shelfEl = () => container.querySelector<HTMLElement>('.wb-shelf')!
    const handleEl = () => container.querySelector<HTMLElement>('.wb-shelf-handle')!

    // 1. Right-docked: hover spine 1 -> preview opens -> leave shelf & enter preview -> stays open past grace timer
    const slots = container.querySelectorAll<HTMLElement>('.wb-shelfslot')
    act(() => {
      shelfEl().dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      slots[1].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    const preview = container.querySelector<HTMLElement>('.wb-shelfpreview')!
    expect(preview).not.toBeNull()
    expect(preview.getAttribute('role')).toBe('button')
    expect(preview.getAttribute('aria-label')).toBe(t('shelf.swapHint', { title: 'c2.md' }))
    expect(preview.dataset.interactive).toBe('true')

    act(() => {
      shelfEl().dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
      vi.advanceTimersByTime(80)
      preview.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      vi.advanceTimersByTime(250)
    })
    expect(container.querySelector('.wb-shelfpreview')).not.toBeNull()
    expect(handleEl().dataset.visible).toBe('true')

    // Clicking preview swaps in c2, closes preview, and clears shelfHovered
    await act(async () => {
      preview.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(manager.swapIn).toHaveBeenCalledTimes(1)
    expect(manager.swapIn).toHaveBeenCalledWith('c2')
    expect(container.querySelector('.wb-shelfpreview')).toBeNull()
    expect(handleEl().dataset.visible).toBe('false')

    // 2. Floating dock state: clicking a spine opens document AND clicking preview card opens document
    act(() => {
      setUi({
        shelfDock: {
          dock: 'floating',
          edgeOffsetRatio: 0.5,
          floatingPos: { xRatio: 0.5, yRatio: 0.5 },
        },
      })
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 500, clientY: 300 }))
    })
    expect(shelfEl().dataset.dock).toBe('floating')

    // 2a. Clicking a spine directly in floating mode opens c1
    const floatSlots = container.querySelectorAll<HTMLElement>('.wb-shelfslot')
    act(() => {
      floatSlots[0].dispatchEvent(makePointerEvent('pointerdown', { clientX: 500, clientY: 260 }))
      window.dispatchEvent(makePointerEvent('pointerup', { clientX: 500, clientY: 260 }))
    })
    await act(async () => {
      floatSlots[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(manager.swapIn).toHaveBeenCalledTimes(2)
    expect(manager.swapIn).toHaveBeenLastCalledWith('c1')

    // 2b. Hovering spine 2 in floating mode -> moving onto preview -> clicking preview opens c3
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 500, clientY: 300 }))
    })
    act(() => {
      shelfEl().dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      floatSlots[2].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    const floatPreview = container.querySelector<HTMLElement>('.wb-shelfpreview')!
    expect(floatPreview).not.toBeNull()
    expect(floatPreview.dataset.dock).toBe('floating')

    act(() => {
      shelfEl().dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
      vi.advanceTimersByTime(100)
      floatPreview.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      vi.advanceTimersByTime(250)
    })
    expect(container.querySelector('.wb-shelfpreview')).not.toBeNull()

    await act(async () => {
      floatPreview.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(manager.swapIn).toHaveBeenCalledTimes(3)
    expect(manager.swapIn).toHaveBeenLastCalledWith('c3')
    expect(container.querySelector('.wb-shelfpreview')).toBeNull()

    // 3. Leaving preview completely collapses it after the 180ms grace timer
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 500, clientY: 300 }))
    })
    act(() => {
      shelfEl().dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      floatSlots[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    const previewToLeave = container.querySelector<HTMLElement>('.wb-shelfpreview')!
    act(() => {
      shelfEl().dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
      previewToLeave.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      previewToLeave.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
      vi.advanceTimersByTime(200)
    })
    expect(container.querySelector('.wb-shelfpreview')).toBeNull()

    // 4. During ⌃Tab keyboard switcher, preview is marked non-interactive and ignores clicks
    act(() => {
      shelfSwitcherApi.next(false)
    })
    const switcherPreview = container.querySelector<HTMLElement>('.wb-shelfpreview')!
    expect(switcherPreview).not.toBeNull()
    expect(switcherPreview.dataset.interactive).toBe('false')
    expect(switcherPreview.getAttribute('role')).toBeNull()
    await act(async () => {
      switcherPreview.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(manager.swapIn).toHaveBeenCalledTimes(3)
  })
})
