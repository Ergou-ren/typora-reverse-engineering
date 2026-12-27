// @vitest-environment jsdom
// Batch 6 Pure White UI redesign tests (Issue #286):
// 1. PreferencesApp (Scheme 1): 4 icon-nav sections, grouped cards, segmented controls,
//    C1 role="switch" toggles, pill selects, and keybindings search + <kbd> keycaps.
// 2. Palette (Scheme 4v2): frosted island, top count, 7-group color icons & status dots,
//    pure-React C1 fuzzy match highlights, and 31px footer bar (normal vs empty Esc mode).
// 3. Stage Empty Welcome (Scheme 2): frameless centered canvas with 3 adaptive scenarios
//    (no-workspace / workspace / shelf recall) and dynamic ADR 0002 formatKey badges.
// 4. SessionsPanel Empty Welcome (Scheme 6): left-aligned plain-text independent flows
//    for running terminals and SSH hosts (zero badges/heavy cards).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import PreferencesApp from '../preferences/PreferencesApp'
import { Palette } from './palette/Palette'
import { highlightPaletteTitle, inferPaletteFileIconKind } from './palette/paletteModel'
import { Stage } from './stage/Stage'
import { SessionsPanel } from './SessionsPanel'
import { __setSettingsForTest, getSettings } from '../settings/store'
import { setLocale, resetLocaleForTests } from '../i18n'
import { setUi } from './uiStore'
import { setWorkspaceFilesForTest } from './workspaceFiles'
import { registerShellCommands } from './shellCommands'
import { registerCommand } from '../commands/registry'
import { browserPlatform, clearBrowserMockSsh } from '../platform/browser'
import { resetSshHostsStore } from './sshHostsStore'
import { CardManager } from './cardManager'
import type { CardInstance } from './types'

describe('Batch 6 Pure White UI redesign (Issue #286)', () => {
  let container: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    setLocale('zh')
    __setSettingsForTest({})
    setUi({ workspaceRoot: null, focusMode: false })
    setWorkspaceFilesForTest([])
    clearBrowserMockSsh()
    resetSshHostsStore()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    container.remove()
    setWorkspaceFilesForTest([])
    setUi({ workspaceRoot: null, focusMode: false })
    clearBrowserMockSsh()
    resetSshHostsStore()
    resetLocaleForTests()
    vi.restoreAllMocks()
  })

  it('PreferencesApp renders 4 icon-nav sections, segmented controls, C1 switches, and keybindings cards (Scheme 1)', async () => {
    await act(async () => {
      root!.render(<PreferencesApp />)
      await Promise.resolve()
      await Promise.resolve()
    })

    const navBtns = Array.from(container.querySelectorAll<HTMLButtonElement>('.prefs-navitem'))
    expect(navBtns).toHaveLength(4)
    expect(navBtns.map((b) => b.dataset.prefsSection)).toEqual([
      'appearance',
      'editor',
      'shelfMotion',
      'keybindings',
    ])
    expect(navBtns[0].getAttribute('aria-current')).toBe('page')
    expect(container.querySelectorAll('.prefs-card').length).toBeGreaterThanOrEqual(2)

    // Appearance tab uses segmented controls (role="radiogroup" / role="radio") for theme, palette, codeBlockTheme
    const codeBlockRadios = Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        '[role="radiogroup"][aria-label="代码块配色"] [role="radio"]',
      ),
    )
    expect(codeBlockRadios).toHaveLength(2)
    await act(async () => {
      codeBlockRadios[1].click()
      await Promise.resolve()
    })
    expect(getSettings()['editor.codeBlockTheme']).toBe('dark')
    expect(codeBlockRadios[1].getAttribute('aria-checked')).toBe('true')

    // Editor & Typography tab uses role="switch" toggles for focusParagraph & typewriterMode
    act(() => {
      navBtns[1].click()
    })
    const switches = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
    )
    expect(switches).toHaveLength(3)
    const initialChecked = switches[0].getAttribute('aria-checked') === 'true'
    await act(async () => {
      switches[0].click()
      await Promise.resolve()
    })
    expect(getSettings()['editor.focusParagraph']).toBe(!initialChecked)

    // Shelf & Motion tab has segmented displayMode/hoverEffect, slowMotion switch, and primary + secondary demo buttons
    act(() => {
      navBtns[2].click()
    })
    expect(container.querySelectorAll('[role="radiogroup"]')).toHaveLength(2)
    expect(container.querySelector('button[role="switch"]')).not.toBeNull()
    expect(container.querySelector('.prefs-demos .prefs-button.primary')).not.toBeNull()

    // Keybindings tab renders search input inside .prefs-kb-searchbox and <kbd> keycaps
    await act(async () => {
      navBtns[3].click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelector('.prefs-kb-searchbox .prefs-kb-search')).not.toBeNull()
    expect(container.querySelector('.prefs-kb-group .prefs-card')).not.toBeNull()
  })

  it('Palette renders Scheme 4v2 frosted header count, color icons, pure-React C1 fuzzy highlight, and 31px footer bar', async () => {
    expect(inferPaletteFileIconKind('notes.md')).toBe('markdown')
    expect(inferPaletteFileIconKind('book.epub')).toBe('epub')
    expect(inferPaletteFileIconKind('report.pdf')).toBe('pdf')
    expect(inferPaletteFileIconKind('data.xlsx')).toBe('table')
    expect(inferPaletteFileIconKind('arch.excalidraw')).toBe('drawing')
    expect(inferPaletteFileIconKind('plan.mindmap')).toBe('mindmap')

    expect(highlightPaletteTitle('写作规范.md', '写作')).toEqual([
      { text: '写作', hit: true },
      { text: '规范.md', hit: false },
    ])

    setWorkspaceFilesForTest([
      { path: '/ws/docs/写作规范.md', relPath: 'docs/写作规范.md', name: '写作规范.md' },
      {
        path: '/ws/books/深入浅出 Rust.epub',
        relPath: 'books/深入浅出 Rust.epub',
        name: '深入浅出 Rust.epub',
      },
    ])

    const shelfCard = {
      kind: 'markdown',
      title: () => '写作草稿.md',
      path: () => '/ws/docs/写作草稿.md',
      dirty: () => true,
    } as unknown as CardInstance
    const manager = {
      platform: browserPlatform,
      shelf: ['c-shelf'],
      cards: [shelfCard],
      cardId: () => 'c-shelf',
      byId: () => shelfCard,
      open: vi.fn(),
      swapIn: vi.fn(),
      openKind: vi.fn(),
    } as unknown as CardManager

    await act(async () => {
      root!.render(
        <Palette
          manager={manager}
          onClose={vi.fn()}
          runCommand={vi.fn()}
          shortcutFor={(id) => (id === 'palette.toggle' ? '⌘K' : null)}
          actions={{ newTerminal: vi.fn(), openPanel: vi.fn() }}
        />,
      )
      await Promise.resolve()
    })

    // Normal state: count displayed, dirty dot on shelf card, book icon on epub, 31px footer with ↑↓/↵/⌘↵
    expect(Number(container.querySelector('.wb-palcount')?.textContent)).toBeGreaterThan(0)
    expect(container.querySelector('.wb-paldot.dirty')).not.toBeNull()
    expect(container.querySelector('.wb-palicon[data-card-icon-kind="epub"]')).not.toBeNull()
    expect(container.querySelector('.wb-palfoot')?.textContent).toContain('选择')
    expect(container.querySelector('.wb-palfoot')?.textContent).toContain('打开')
    expect(container.querySelector('.wb-palfoot')?.textContent).toContain('替换')
    expect(container.querySelector('.wb-palfoot-brand')?.textContent).toContain('⌘K')

    // Type query "写作": renders pure-React <mark class="wb-palmark"> highlights
    const input = container.querySelector<HTMLInputElement>('.wb-palinput')!
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, '写作')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const marks = Array.from(container.querySelectorAll('mark.wb-palmark'))
    expect(marks.length).toBeGreaterThan(0)
    expect(marks[0].textContent).toBe('写作')

    // Type non-matching query: empty state + footer simplifies to Esc 关闭
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'zzzz-nonexistent-9999')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(container.querySelector('.wb-palcount')?.textContent).toBe('0')
    expect(container.querySelector('.wb-palempty')?.textContent).toContain('未找到匹配')
    expect(container.querySelector('.wb-palfoot')?.textContent).toContain('Esc')
    expect(container.querySelector('.wb-palfoot')?.textContent).toContain('关闭')
  })

  it('Stage empty welcome adapts across no-workspace, workspace, and shelf-recall scenarios via ADR 0002 commands (Scheme 2)', () => {
    const openWorkspaceSpy = vi.fn(() => true)
    const newFileSpy = vi.fn(() => true)
    const swapInSpy = vi.fn(async () => {})
    const shelfCard = {
      kind: 'markdown',
      title: () => '架构演进.md',
      path: () => '/ws/docs/架构演进.md',
      dirty: () => false,
    } as unknown as CardInstance

    const manager = {
      platform: browserPlatform,
      stageTree: null,
      focused: null,
      shelf: [] as string[],
      snapshots: new Map(),
      byId: (id: string) => (id === 's1' ? shelfCard : null),
      cardId: () => 's1',
      onChange: () => () => {},
      onCardEvent: () => () => {},
      swapIn: swapInSpy,
      hostFor: () => null,
      setSplitRatio: vi.fn(),
    } as unknown as CardManager

    registerShellCommands({ manager: () => manager, notify: vi.fn() })
    registerCommand({
      id: 'workspace.openFolder',
      title: 'Open Folder',
      titleKey: 'cmd.workspace.openFolder',
      scope: 'global',
      run: openWorkspaceSpy,
    })
    registerCommand({
      id: 'file.new',
      title: 'New Document',
      scope: 'global',
      run: newFileSpy,
    })

    // Scenario B: no workspace & empty shelf -> highlights Open Workspace Folder
    setUi({ workspaceRoot: null })
    act(() => {
      root!.render(<Stage manager={manager} />)
    })
    expect(container.querySelector('[data-welcome-state="no-workspace"]')).not.toBeNull()
    const openWsBtn = container.querySelector<HTMLButtonElement>(
      '[data-welcome-action="open-workspace"]',
    )!
    expect(openWsBtn.classList.contains('is-primary')).toBe(true)
    act(() => openWsBtn.click())
    expect(openWorkspaceSpy).toHaveBeenCalledTimes(1)

    // Scenario C: workspace open & empty shelf -> highlights New Markdown + includes Daily Note & Terminal
    act(() => {
      setUi({ workspaceRoot: '/ws' })
    })
    expect(container.querySelector('[data-welcome-state="workspace"]')).not.toBeNull()
    const newMdBtn = container.querySelector<HTMLButtonElement>(
      '[data-welcome-action="new-markdown"]',
    )!
    expect(newMdBtn.classList.contains('is-primary')).toBe(true)
    expect(container.querySelector('[data-welcome-action="daily-note"]')).not.toBeNull()
    expect(container.querySelector('[data-welcome-action="new-terminal"]')).not.toBeNull()
    act(() => newMdBtn.click())
    expect(newFileSpy).toHaveBeenCalledTimes(1)

    // Scenario A: shelf has stashed card -> highlights Recall card and calls manager.swapIn
    manager.shelf = ['s1']
    act(() => {
      root!.render(<Stage manager={manager} />)
    })
    expect(container.querySelector('[data-welcome-state="shelf"]')).not.toBeNull()
    const recallBtn = container.querySelector<HTMLButtonElement>(
      '[data-welcome-action="recall-shelf"]',
    )!
    expect(recallBtn.textContent).toContain('架构演进.md')
    act(() => recallBtn.click())
    expect(swapInSpy).toHaveBeenCalledWith('s1')
  })

  it('SessionsPanel renders Scheme 6 left-aligned minimal empty flows for both running terminals and SSH hosts', async () => {
    const manager = new CardManager({ platform: browserPlatform, notify: vi.fn() })
    const onNewTerminal = vi.fn()
    const onNewSsh = vi.fn()

    await act(async () => {
      root!.render(
        <SessionsPanel manager={manager} onNewTerminal={onNewTerminal} onNewSsh={onNewSsh} />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    // Zero legacy EmptyState icon badges in SessionsPanel
    expect(container.querySelector('.wb-emptystate')).toBeNull()

    const runningEmpty = container.querySelector('[data-sessions-empty="running"]')
    expect(runningEmpty?.textContent).toContain('暂无运行中的终端')
    const newTermBtn = container.querySelector<HTMLButtonElement>(
      '[data-sessions-action="new-local-terminal"]',
    )!
    expect(newTermBtn.textContent).toContain('新建本地终端')
    act(() => newTermBtn.click())
    expect(onNewTerminal).toHaveBeenCalledTimes(1)

    const sshEmpty = container.querySelector('[data-sessions-empty="ssh"]')
    expect(sshEmpty?.textContent).toContain('暂未配置远程主机')
    expect(sshEmpty?.textContent).toContain('~/.ssh/config')
    const newSshBtn = container.querySelector<HTMLButtonElement>(
      '[data-sessions-action="new-ssh-empty"]',
    )!
    expect(newSshBtn.textContent).toContain('新建 SSH 连接')
    act(() => newSshBtn.click())
    expect(onNewSsh).toHaveBeenCalledTimes(1)
  })
})
