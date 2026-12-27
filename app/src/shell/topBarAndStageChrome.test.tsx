// @vitest-environment jsdom
// Unit & integration tests for Issue #276: top window bar (Toggle Sidebar,
// concise workspace title, dynamic formatKey Command Palette pill, Focus Mode
// toggle) and main stage card chrome (focused/unfocused hierarchy, C1 focus
// bar, M2·C1 Markdown icon, C1 SSH icon+badge, drag grip visibility, bottom
// bar mode underline and status dots).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import { initCommandsSync, normalizeKey, runCommand, currentTable } from '../commands'
import { resetLocaleForTests, setLocale } from '../i18n'
import { browserPlatform } from '../platform/browser'
import type { Platform } from '../platform/types'
import { MarkdownCard } from '../modules/markdown/card'
import { setUi } from './uiStore'
import { registerShellCommands } from './shellCommands'
import { Stage } from './stage/Stage'
import type { CardManager } from './cardManager'
import type { CardInstance } from './types'
import type { StageNode } from './stage/splitTree'
import { formatTopbarTooltip, resolveTopbarShortcut, resolveTopbarWorkspaceTitle } from './topBar'
import App from '../App'

function makeFakeCard(
  _id: string,
  title: string,
  opts?: { kind?: CardInstance['kind']; dirty?: boolean; ssh?: boolean },
): { card: CardInstance; host: HTMLDivElement } {
  const host = document.createElement('div')
  host.className = 'wb-cardhost'
  const card = {
    kind: opts?.kind ?? 'markdown',
    mount: () => {},
    unmount: () => {},
    focus: () => {},
    path: () => (opts?.kind === 'terminal' ? null : `/ws/${title}`),
    title: () => title,
    dirty: () => Boolean(opts?.dirty),
    onChange: () => () => {},
    dispose: () => {},
    ...(opts?.ssh
      ? {
          sessionKind: () => 'ssh' as const,
          sshTargetLabel: () => 'prod-web-01',
        }
      : {}),
  } as unknown as CardInstance
  return { card, host }
}

function makeFakeStageManager(entries: { id: string; card: CardInstance; host: HTMLDivElement }[]) {
  const cards = entries.map((e) => e.card)
  const idMap = new Map(entries.map((e) => [e.card, e.id]))
  const hostMap = new Map(entries.map((e) => [e.card, e.host]))
  const byIdMap = new Map(entries.map((e) => [e.id, e.card]))
  const tree: StageNode =
    entries.length === 1
      ? { type: 'leaf', cardId: entries[0].id }
      : {
          type: 'split',
          id: 's1',
          dir: 'row',
          ratio: 0.5,
          a: { type: 'leaf', cardId: entries[0].id },
          b: { type: 'leaf', cardId: entries[1].id },
        }
  const listeners = new Set<() => void>()
  const manager = {
    cards,
    tree,
    stageTree: tree,
    shelf: [] as string[],
    focused: entries[0]?.card ?? null,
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
  } as unknown as CardManager
  return manager
}

describe('topBar pure helpers (Issue #276)', () => {
  it('resolves concise workspace folder name and falls back cleanly without full paths', () => {
    expect(
      resolveTopbarWorkspaceTitle({
        workspaceRoot: '/Users/ergou/docs/pica-notes/',
        focusedTitle: 'README.md',
        appName: 'Pica',
      }),
    ).toBe('pica-notes')
    expect(
      resolveTopbarWorkspaceTitle({
        workspaceRoot: 'C:\\Users\\dev\\my-vault\\',
        focusedTitle: 'index.md',
        appName: 'Pica',
      }),
    ).toBe('my-vault')
    expect(
      resolveTopbarWorkspaceTitle({
        workspaceRoot: null,
        focusedTitle: 'scratch.md',
        appName: 'Pica',
      }),
    ).toBe('scratch.md')
    expect(
      resolveTopbarWorkspaceTitle({
        workspaceRoot: null,
        focusedTitle: null,
        appName: 'Pica',
      }),
    ).toBe('Pica')
  })

  it('formats command shortcuts dynamically per platform and handles unbound commands', () => {
    const macTable = [
      {
        key: normalizeKey('Mod-k', 'mac'),
        command: 'palette.toggle',
        scope: 'global' as const,
        source: 'core' as const,
      },
      {
        key: normalizeKey('Mod-.', 'mac'),
        command: 'view.focusMode',
        scope: 'global' as const,
        source: 'core' as const,
      },
    ]
    expect(resolveTopbarShortcut(macTable, 'palette.toggle', 'mac')).toBe('⌘K')
    expect(resolveTopbarShortcut(macTable, 'view.focusMode', 'mac')).toBe('⌘.')
    expect(resolveTopbarShortcut(macTable, 'view.toggleSidebar', 'mac')).toBeNull()

    const winTable = [
      {
        key: normalizeKey('Mod-k', 'windows'),
        command: 'palette.toggle',
        scope: 'global' as const,
        source: 'core' as const,
      },
    ]
    expect(resolveTopbarShortcut(winTable, 'palette.toggle', 'windows')).toBe('Ctrl+K')
    expect(formatTopbarTooltip('Command Palette', 'Ctrl+K')).toBe('Command Palette (Ctrl+K)')
    expect(formatTopbarTooltip('Command Palette', null)).toBe('Command Palette')
  })
})

describe('Stage card chrome & Markdown bottom bar (Issue #276)', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    resetLocaleForTests()
    setLocale('zh')
    setUi({ focusMode: false, sidebarOpen: true, workspaceRoot: null })
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    host.remove()
    setUi({ focusMode: false, sidebarOpen: true, workspaceRoot: null })
    vi.restoreAllMocks()
  })

  it('renders M2·C1 icon on Markdown card, C1 SSH icon+badge on SSH card, and drag grip only when split', () => {
    const md = makeFakeCard('c1', 'architecture.md', { kind: 'markdown', dirty: true })
    const ssh = makeFakeCard('c2', 'prod-web-01', { kind: 'terminal', ssh: true })
    const splitManager = makeFakeStageManager([
      { id: 'c1', card: md.card, host: md.host },
      { id: 'c2', card: ssh.card, host: ssh.host },
    ])

    act(() => {
      root = createRoot(host)
      root.render(<Stage manager={splitManager} />)
    })

    const mdCard = host.querySelector<HTMLElement>('.wb-card[data-card-id="c1"]')!
    const sshCard = host.querySelector<HTMLElement>('.wb-card[data-card-id="c2"]')!
    expect(mdCard.classList.contains('focused')).toBe(true)
    expect(sshCard.classList.contains('focused')).toBe(false)

    // M2·C1 Markdown badge icon & dirty dot on Markdown card
    expect(mdCard.querySelector('.wb-card-icon .wb-md-badge-icon')).not.toBeNull()
    expect(mdCard.querySelector('.wb-card-dirtydot')).not.toBeNull()

    // C1 SSH icon + SSH badge on SSH terminal card
    expect(sshCard.querySelector('.wb-card-icon')?.getAttribute('data-card-icon-kind')).toBe('ssh')
    expect(sshCard.querySelector('.wb-ssh-badge')?.textContent).toBe('SSH')

    // Drag grip shown on multi-card split, hidden in Focus Mode
    expect(mdCard.querySelector('.wb-card-drag-grip')).not.toBeNull()
    expect(sshCard.querySelector('.wb-card-drag-grip')).not.toBeNull()

    act(() => {
      setUi({ focusMode: true })
    })
    expect(mdCard.querySelector('.wb-card-drag-grip')).toBeNull()

    // Single-card stage hides drag grip too
    act(() => {
      setUi({ focusMode: false })
      const singleManager = makeFakeStageManager([{ id: 'c1', card: md.card, host: md.host }])
      root!.render(<Stage manager={singleManager} />)
    })
    expect(host.querySelector('.wb-card-drag-grip')).toBeNull()
  })

  it('renders Markdown bottom bar with right-aligned words + save status dots and exact textContent', async () => {
    const platform: Platform = {
      ...browserPlatform,
      saveMarkdownDialog: vi.fn(async () => '/ws/notes.md'),
      writeTextFile: vi.fn(async () => {}),
    }
    const card = new MarkdownCard({ platform, notify: () => {} }, { path: null })
    const bar = document.createElement('div')
    const unmount = card.mountBottomBar(bar)
    try {
      const children = Array.from(bar.children)
      const spacerIdx = children.findIndex((el) => el.classList.contains('wb-card-titlespace'))
      const wordsIdx = children.findIndex((el) => el.classList.contains('wb-card-words'))
      const saveIdx = children.findIndex((el) => el.classList.contains('wb-card-savestate'))
      expect(spacerIdx).toBeGreaterThan(2)
      expect(wordsIdx).toBeGreaterThan(spacerIdx)
      expect(saveIdx).toBeGreaterThan(wordsIdx)

      const saveEl = bar.querySelector<HTMLElement>('.wb-card-savestate')!
      expect(saveEl.dataset.saveState).toBe('draft')
      expect(saveEl.textContent).toBe('尚未创建文件')

      card.view.dispatch({ changes: { from: 0, insert: '# Title\n\nhello world' } })
      expect(saveEl.dataset.saveState).toBe('dirty')
      expect(saveEl.textContent).toBe('未保存')

      expect(await card.save()).toBe(true)
      expect(saveEl.dataset.saveState).toBe('saved')
      expect(saveEl.textContent).toBe('已保存')
    } finally {
      unmount()
      card.dispose()
    }
  })

  it('wires topbar buttons in App through ADR 0002 commands (sidebar, palette pill, focus mode)', () => {
    const toggleSidebarSpy = vi.fn()
    const togglePaletteSpy = vi.fn()
    const toggleFocusSpy = vi.fn()
    const md = makeFakeCard('c1', 'demo.md')
    const fakeManager = makeFakeStageManager([{ id: 'c1', card: md.card, host: md.host }])

    setUi({ workspaceRoot: '/tmp/pica-notes', sidebarOpen: true, focusMode: false })
    act(() => {
      root = createRoot(host)
      root.render(<App />)
    })

    // Re-register command spies after App mounts so we verify ADR 0002 command dispatch
    registerShellCommands({
      manager: () => fakeManager,
      notify: () => {},
      toggleSidebar: toggleSidebarSpy,
      togglePalette: togglePaletteSpy,
      toggleFocusMode: toggleFocusSpy,
    })
    const uninstall = initCommandsSync(() => ({ editor: null, card: fakeManager.focused }))
    try {
      const strip = host.querySelector<HTMLElement>('.wb-titlestrip')!
      expect(strip).not.toBeNull()
      expect(strip.hasAttribute('data-tauri-drag-region')).toBe(true)
      expect(strip.querySelector('.wb-titlestrip-name')?.textContent).toBe('pica-notes')

      const sidebarBtn = strip.querySelector<HTMLButtonElement>(
        '[data-topbar-action="toggle-sidebar"]',
      )!
      const paletteBtn = strip.querySelector<HTMLButtonElement>(
        '[data-topbar-action="command-palette"]',
      )!
      const focusBtn = strip.querySelector<HTMLButtonElement>('[data-topbar-action="focus-mode"]')!

      expect(paletteBtn.querySelector('.wb-topbar-kbd')?.textContent).toBe(
        resolveTopbarShortcut(currentTable(), 'palette.toggle', browserPlatform.os),
      )

      act(() => {
        sidebarBtn.click()
        paletteBtn.click()
        focusBtn.click()
      })
      expect(toggleSidebarSpy).toHaveBeenCalledTimes(1)
      expect(togglePaletteSpy).toHaveBeenCalledTimes(1)
      expect(toggleFocusSpy).toHaveBeenCalledTimes(1)

      // Active focus mode updates button aria-pressed, active class, and centered banner
      act(() => {
        setUi({ focusMode: true })
      })
      expect(focusBtn.classList.contains('active')).toBe(true)
      expect(focusBtn.getAttribute('aria-pressed')).toBe('true')
      expect(strip.querySelector('.wb-titlestrip-focus')).not.toBeNull()

      // Direct runCommand sanity check
      expect(runCommand('palette.toggle', { editor: null, card: null }, ['global'])).toBe(true)
      expect(togglePaletteSpy).toHaveBeenCalledTimes(2)
    } finally {
      uninstall()
    }
  })
})
