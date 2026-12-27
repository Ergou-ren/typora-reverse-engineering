// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from '@codemirror/state'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { Shelf } from './Shelf'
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
    cardId: () => 'stage',
    hostFor: () => null,
    captureSnapshot: vi.fn(async () => {}),
    swapIn: vi.fn(async () => {}),
  } as unknown as CardManager & { swapIn: ReturnType<typeof vi.fn> }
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
    setUi({ toast: null })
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
