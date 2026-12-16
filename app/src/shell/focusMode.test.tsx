// @vitest-environment jsdom
// Tests for Issue #63: Focus Mode (workbench-ui-design §8, ADR 0002) —
// transient state toggle, default Mod-. binding & View menu entry, zero-unmount
// split preservation, shelf/⌃Tab blocking, Escape priority chain, and session
// non-persistence.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import {
  initCommandsSync,
  normalizeKey,
  toAccelerator,
  runCommand,
  currentTable,
} from '../commands'
import { registerKeyInterceptor } from '../commands/dispatcher'
import { buildMenuSpec, syncFocusModeMenuChecked } from '../menu'
import { platform } from '../platform'
import { setLocale, resetLocaleForTests } from '../i18n'
import { getUi, setUi } from './uiStore'
import {
  toggleFocusMode,
  exitFocusMode,
  isFocusMode,
  containsCard,
  focusModeBannerText,
  createFocusModeEscapeInterceptor,
} from './focusMode'
import { registerShellCommands } from './shellCommands'
import { captureSession } from './session/save'
import { Stage } from './stage/Stage'
import { Shelf } from './shelf/Shelf'
import { shelfSwitcherApi } from './shelf/switcherApi'
import type { CardManager } from './cardManager'
import type { CardInstance } from './types'
import type { StageNode } from './stage/splitTree'

function makeFakeCard(
  id: string,
  title: string,
): {
  card: CardInstance
  host: HTMLDivElement
  scroller: HTMLDivElement
  focusSpy: ReturnType<typeof vi.fn>
} {
  const host = document.createElement('div')
  host.className = 'wb-cardhost'
  const scroller = document.createElement('div')
  scroller.className = 'wb-editor-scroll'
  scroller.scrollTop = id === 'c1' ? 120 : 240
  host.appendChild(scroller)
  const focusSpy = vi.fn()
  const card = {
    kind: 'markdown',
    mode: 'hybrid',
    splitRatio: 0.5,
    splitLayout: 'left-right',
    view: {
      dom: scroller,
      state: { selection: { main: { head: 0 } } },
    },
    mount: () => {},
    unmount: () => {},
    focus: focusSpy,
    path: () => `/ws/${title}`,
    title: () => title,
    dirty: () => false,
    onChange: () => () => {},
    dispose: () => {},
  } as unknown as CardInstance
  return { card, host, scroller, focusSpy }
}

function makeFakeManager(opts?: { shelf?: string[] }) {
  const f1 = makeFakeCard('c1', 'a.md')
  const f2 = makeFakeCard('c2', 'b.md')
  const cards = [f1.card, f2.card]
  const idMap = new Map<CardInstance, string>([
    [f1.card, 'c1'],
    [f2.card, 'c2'],
  ])
  const hostMap = new Map<CardInstance, HTMLDivElement>([
    [f1.card, f1.host],
    [f2.card, f2.host],
  ])
  const byIdMap = new Map<string, CardInstance>([
    ['c1', f1.card],
    ['c2', f2.card],
  ])
  const tree: StageNode = {
    type: 'split',
    id: 's1',
    dir: 'row',
    ratio: 0.45,
    a: { type: 'leaf', cardId: 'c1' },
    b: { type: 'leaf', cardId: 'c2' },
  }
  const listeners = new Set<() => void>()
  const manager = {
    cards,
    tree,
    stageTree: tree,
    shelf: opts?.shelf ?? [],
    focused: f2.card as CardInstance | null,
    snapshots: new Map(),
    byId: (id: string) => byIdMap.get(id) ?? null,
    cardId: (c: CardInstance) => idMap.get(c) ?? '',
    hostFor: (c: CardInstance) => hostMap.get(c) ?? null,
    focusCard: vi.fn((c: CardInstance) => {
      manager.focused = c
      for (const l of listeners) l()
    }),
    setSplitRatio: vi.fn(),
    collapse: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    closeShelfCard: vi.fn(),
    captureSnapshot: vi.fn(async () => {}),
    swapIn: vi.fn(async () => {}),
    onChange: (l: () => void) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
  } as unknown as CardManager & {
    collapse: ReturnType<typeof vi.fn>
    focused: CardInstance | null
  }
  return { manager, f1, f2, tree }
}

describe('focus mode (Issue #63)', () => {
  let root: Root | null = null
  let container: HTMLDivElement

  beforeEach(() => {
    resetLocaleForTests()
    setUi({ focusMode: false, sidebarOpen: true, toast: null })
    shelfSwitcherApi.isActive = () => false
    shelfSwitcherApi.next = vi.fn()
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    container.remove()
    document.body.innerHTML = ''
    setUi({ focusMode: false, toast: null })
    vi.restoreAllMocks()
  })

  it('registers view.focusMode with default Mod-. binding and View menu item in both locales', () => {
    const { manager } = makeFakeManager()
    registerShellCommands({
      manager: () => manager,
      showError: () => {},
      toggleFocusMode: () => {
        toggleFocusMode(manager)
      },
    })
    const uninstall = initCommandsSync(() => ({ editor: null, card: manager.focused }))
    try {
      const table = currentTable()
      const expectedKey = normalizeKey('Mod-.', platform.os)
      const entry = table.find((e) => e.command === 'view.focusMode')
      expect(entry?.key).toBe(expectedKey)

      setLocale('zh')
      const zhSpec = buildMenuSpec(['global'])
      const zhView = zhSpec.submenus.find((s) => s.title === '显示')
      const zhItem = zhView?.items.find((i) => i.kind === 'command' && i.id === 'view.focusMode')
      expect(zhItem && 'title' in zhItem ? zhItem.title : null).toBe('专注模式')
      expect(zhItem && 'accelerator' in zhItem ? zhItem.accelerator : null).toBe(
        toAccelerator(expectedKey),
      )
      expect(zhItem && 'checked' in zhItem ? zhItem.checked : null).toBe(false)

      setLocale('en')
      const enSpec = buildMenuSpec(['global'])
      const enView = enSpec.submenus.find((s) => s.title === 'View')
      const enItem = enView?.items.find((i) => i.kind === 'command' && i.id === 'view.focusMode')
      expect(enItem && 'title' in enItem ? enItem.title : null).toBe('Focus Mode')
      expect(enItem && 'checked' in enItem ? enItem.checked : null).toBe(false)

      // Running the command toggles uiStore.focusMode and syncs menu checked state.
      const setMenuItemChecked = vi.fn(async () => {})
      const unsubMenu = syncFocusModeMenuChecked({ setMenuItemChecked })
      try {
        expect(isFocusMode()).toBe(false)
        expect(
          runCommand('view.focusMode', { editor: null, card: manager.focused }, ['global']),
        ).toBe(true)
        expect(isFocusMode()).toBe(true)
        expect(setMenuItemChecked).toHaveBeenNthCalledWith(1, 'view.focusMode', true)

        const activeSpec = buildMenuSpec(['global'])
        const activeView = activeSpec.submenus.find((s) => s.title === 'View')
        const activeItem = activeView?.items.find(
          (i) => i.kind === 'command' && i.id === 'view.focusMode',
        )
        expect(activeItem && 'checked' in activeItem ? activeItem.checked : null).toBe(true)

        expect(
          runCommand('view.focusMode', { editor: null, card: manager.focused }, ['global']),
        ).toBe(true)
        expect(isFocusMode()).toBe(false)
        expect(setMenuItemChecked).toHaveBeenNthCalledWith(2, 'view.focusMode', false)
      } finally {
        unsubMenu()
      }
    } finally {
      uninstall()
    }
  })

  it('formats titlebar focus banner for macOS, non-macOS, and unbound shortcut', () => {
    setLocale('zh')
    expect(
      focusModeBannerText(
        [{ key: 'Meta-.', command: 'view.focusMode', scope: 'global', source: 'core' }],
        'mac',
      ),
    ).toBe('专注模式 · 按 Esc 或 ⌘. 退出')
    expect(
      focusModeBannerText(
        [{ key: 'Ctrl-.', command: 'view.focusMode', scope: 'global', source: 'core' }],
        'windows',
      ),
    ).toBe('专注模式 · 按 Esc 或 Ctrl+. 退出')
    expect(focusModeBannerText([], 'mac')).toBe('专注模式 · 按 Esc 退出')

    setLocale('en')
    expect(
      focusModeBannerText(
        [{ key: 'Meta-.', command: 'view.focusMode', scope: 'global', source: 'core' }],
        'mac',
      ),
    ).toBe('Focus Mode · Press Esc or ⌘. to exit')
  })

  it('does not persist focusMode in session.json (captureSession stays clean)', () => {
    const { manager } = makeFakeManager()
    setUi({ focusMode: true, sidebarOpen: true })
    const session = captureSession(manager, { x: 0, y: 0, w: 1200, h: 800 })
    const json = JSON.stringify(session)
    expect(json).not.toContain('focusMode')
    expect(session.sidebar.open).toBe(true)
  })

  it('preserves split tree, DOM hosts, focus, and scroll positions across enter and exit', () => {
    const { manager, f1, f2, tree } = makeFakeManager()
    act(() => {
      root = createRoot(container)
      root.render(<Stage manager={manager} />)
    })

    // Both cards mounted; check initial scrollTop and tree identity.
    expect(container.querySelectorAll('[data-card-id]')).toHaveLength(2)
    expect(f1.host.isConnected).toBe(true)
    expect(f2.host.isConnected).toBe(true)
    expect(f1.scroller.scrollTop).toBe(120)
    expect(f2.scroller.scrollTop).toBe(240)

    // Enter focus mode: non-focused branch gets wb-focus-hidden, focused gets wb-focus-keep;
    // neither card is unmounted and manager.tree is untouched.
    act(() => {
      toggleFocusMode(manager)
    })
    expect(getUi().focusMode).toBe(true)
    expect(manager.stageTree).toBe(tree)
    expect(manager.focused).toBe(f2.card)
    expect(f1.host.isConnected).toBe(true)
    expect(f2.host.isConnected).toBe(true)
    expect(container.querySelector('.wb-split-a')?.classList.contains('wb-focus-hidden')).toBe(true)
    expect(container.querySelector('.wb-gutter')?.classList.contains('wb-focus-hidden')).toBe(true)
    expect(container.querySelector('.wb-split-b')?.classList.contains('wb-focus-keep')).toBe(true)
    expect(container.querySelector('[data-card-id="c2"]')?.getAttribute('data-card-kind')).toBe(
      'markdown',
    )

    // Exit focus mode: classes cleared, split tree/focus/scrollTop preserved verbatim.
    act(() => {
      exitFocusMode()
    })
    expect(getUi().focusMode).toBe(false)
    expect(manager.stageTree).toBe(tree)
    expect(manager.focused).toBe(f2.card)
    expect(container.querySelector('.wb-focus-hidden')).toBeNull()
    expect(container.querySelector('.wb-focus-keep')).toBeNull()
    expect(f1.scroller.scrollTop).toBe(120)
    expect(f2.scroller.scrollTop).toBe(240)
  })

  it('hides Shelf UI and blocks shelf.next / shelf.previous with a toast in focus mode', () => {
    const { manager } = makeFakeManager({ shelf: ['c1'] })
    const nextSpy = vi.fn()
    shelfSwitcherApi.next = nextSpy

    registerShellCommands({
      manager: () => manager,
      showError: () => {},
      toggleFocusMode: () => {
        toggleFocusMode(manager)
      },
    })

    const stage = document.createElement('div')
    Object.defineProperty(stage, 'clientHeight', { value: 600 })
    act(() => {
      root = createRoot(container)
      root.render(<Shelf manager={manager} stageRef={{ current: stage }} />)
    })
    expect(container.querySelector('.wb-shelf')).not.toBeNull()

    // Enter focus mode: Shelf renders null (no shelf or edge hint).
    act(() => {
      setUi({ focusMode: true })
    })
    expect(container.querySelector('.wb-shelf')).toBeNull()
    expect(container.querySelector('.wb-shelfedge')).toBeNull()

    // ⌃Tab / ⇧⌃Tab commands are blocked and show localized toast.
    setLocale('zh')
    expect(runCommand('shelf.next', { editor: null, card: manager.focused }, ['global'])).toBe(true)
    expect(nextSpy).not.toHaveBeenCalled()
    expect(getUi().toast).toBe('专注模式下不显示调度区')

    setLocale('en')
    expect(runCommand('shelf.previous', { editor: null, card: manager.focused }, ['global'])).toBe(
      true,
    )
    expect(nextSpy).not.toHaveBeenCalled()
    expect(getUi().toast).toBe('Shelf is hidden in Focus Mode')

    // Exiting focus mode restores Shelf rendering.
    act(() => {
      setUi({ focusMode: false })
    })
    expect(container.querySelector('.wb-shelf')).not.toBeNull()
  })

  it('respects Escape priority: Palette > Shelf > Find/Popover > Focus Mode (via dispatcher)', () => {
    let paletteOpen = true
    const uninstallDispatcher = initCommandsSync(() => ({ editor: null, card: null }))
    const unregister = registerKeyInterceptor(
      createFocusModeEscapeInterceptor({ isPaletteOpen: () => paletteOpen }),
    )
    try {
      setUi({ focusMode: true })

      // 1. Palette open -> Escape does not exit focus mode.
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      expect(getUi().focusMode).toBe(true)
      paletteOpen = false

      // 2. Shelf switcher active -> Escape does not exit focus mode.
      shelfSwitcherApi.isActive = () => true
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      expect(getUi().focusMode).toBe(true)
      shelfSwitcherApi.isActive = () => false

      // 3. Open Find bar inside focused card -> Escape closes Find bar, stays in focus mode.
      const cardEl = document.createElement('div')
      cardEl.className = 'wb-card focused'
      const panel = document.createElement('div')
      panel.className = 'wb-search-panel'
      const closeBtn = document.createElement('button')
      closeBtn.className = 'wb-search-close'
      const closeSpy = vi.fn(() => panel.remove())
      closeBtn.addEventListener('click', closeSpy)
      panel.appendChild(closeBtn)
      cardEl.appendChild(panel)
      document.body.appendChild(cardEl)

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      expect(closeSpy).toHaveBeenCalledTimes(1)
      expect(getUi().focusMode).toBe(true)

      // 4. Already-prevented Escape (e.g. CM multi-selection or table cell) -> stays in focus mode.
      const prevented = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
      prevented.preventDefault()
      window.dispatchEvent(prevented)
      expect(getUi().focusMode).toBe(true)

      // 5. Modified Escape (Shift+Escape) -> ignored.
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', shiftKey: true, cancelable: true }),
      )
      expect(getUi().focusMode).toBe(true)

      // 6. Plain Escape with no active overlay -> exits focus mode and prevents default.
      const exitEv = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
      window.dispatchEvent(exitEv)
      expect(getUi().focusMode).toBe(false)
      expect(exitEv.defaultPrevented).toBe(true)
    } finally {
      unregister()
      uninstallDispatcher()
    }
  })

  it('containsCard locates leaves in nested split trees', () => {
    const nested: StageNode = {
      type: 'split',
      id: 'root',
      dir: 'row',
      ratio: 0.5,
      a: { type: 'leaf', cardId: 'a' },
      b: {
        type: 'split',
        id: 'right',
        dir: 'column',
        ratio: 0.6,
        a: { type: 'leaf', cardId: 'b' },
        b: { type: 'leaf', cardId: 'c' },
      },
    }
    expect(containsCard(nested, 'a')).toBe(true)
    expect(containsCard(nested, 'c')).toBe(true)
    expect(containsCard(nested, 'missing')).toBe(false)
    expect(containsCard(nested, null)).toBe(false)
  })
})
