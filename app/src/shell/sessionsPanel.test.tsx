// @vitest-environment jsdom
// Unit & component tests for Issue #163:
// - resolveTerminalCwd (focused doc dir -> workspace root -> undefined/$HOME, POSIX & Windows)
// - SessionsPanel (empty state, running/exited dots, stage/shelf badges, click focus/swapIn, close guard, zero SSH)
// - Palette integration (`terminal` / `zhongduan` / `huihua` matching New Terminal & Sessions Panel, Enter split / Cmd+Enter replace)
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { dirnamePath, resolveTerminalCwd } from './terminalCwd'
import { SessionsPanel } from './SessionsPanel'
import { countRunningTerminals } from './sessionsModel'
import { registerShellCommands } from './shellCommands'
import { Palette } from './palette/Palette'
import { CardManager } from './cardManager'
import { registerModule, resetModulesForTests } from './modules'
import {
  browserPlatform,
  clearBrowserMockSsh,
  seedBrowserMockSshConfigHosts,
} from '../platform/browser'
import { resetSshHostsStore } from './sshHostsStore'
import type { CardEvent, CardInstance } from './types'

// Enable React act() environment in jsdom tests.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

interface FakeTerminalCard extends CardInstance {
  isExited(): boolean
  sessionKind(): 'local' | 'ssh'
  sshTargetLabel(): string | null
  setExited(v: boolean): void
  setTitle(t: string): void
  focusCount: number
  confirmCloseMock: ReturnType<typeof vi.fn<() => Promise<boolean>>>
}

function createFakeTerminalCard(opts: {
  title: string
  exited?: boolean
  sessionKind?: 'local' | 'ssh'
  sshTarget?: string | null
}): FakeTerminalCard {
  let title = opts.title
  let exited = opts.exited ?? false
  const sessionKind = opts.sessionKind ?? 'local'
  const sshTarget = opts.sshTarget ?? null
  const listeners = new Set<(e: CardEvent) => void>()
  const confirmCloseMock = vi.fn<() => Promise<boolean>>(async () => true)
  const card: FakeTerminalCard = {
    kind: 'terminal',
    focusCount: 0,
    confirmCloseMock,
    mount(el) {
      el.textContent = title
    },
    unmount() {},
    focus() {
      card.focusCount++
    },
    path: () => null,
    title: () => title,
    dirty: () => false,
    isExited: () => exited,
    sessionKind: () => sessionKind,
    sshTargetLabel: () => sshTarget,
    setExited(v) {
      exited = v
      for (const l of listeners) l({ type: 'mode' })
    },
    setTitle(next) {
      title = next
      for (const l of listeners) l({ type: 'title' })
    },
    confirmClose: () => confirmCloseMock(),
    dispose() {
      listeners.clear()
    },
    onChange(l) {
      listeners.add(l)
      return () => listeners.delete(l)
    },
  }
  return card
}

describe('resolveTerminalCwd & dirnamePath (ADR 0010 §2.3, Issue #163)', () => {
  it('resolves POSIX document directories, root files, workspace fallback, and $HOME fallback', () => {
    expect(dirnamePath('/Users/alice/notes/sub/guide.md', 'mac')).toBe('/Users/alice/notes/sub')
    expect(dirnamePath('/top.md', 'linux')).toBe('/')
    expect(dirnamePath('relative.md', 'mac')).toBeNull()

    // Priority 1: focused file-backed card dir beats workspaceRoot
    expect(
      resolveTerminalCwd({
        focusedCardPath: '/Users/alice/ws/chapters/ch1.epub',
        workspaceRoot: '/Users/alice/ws',
        os: 'mac',
      }),
    ).toBe('/Users/alice/ws/chapters')

    // Priority 2: untitled / null focused card falls back to workspaceRoot
    expect(
      resolveTerminalCwd({
        focusedCardPath: null,
        workspaceRoot: '/Users/alice/ws',
        os: 'mac',
      }),
    ).toBe('/Users/alice/ws')

    // Priority 3: neither focused path nor workspaceRoot -> undefined (Rust uses $HOME)
    expect(
      resolveTerminalCwd({
        focusedCardPath: null,
        workspaceRoot: null,
        os: 'mac',
      }),
    ).toBeUndefined()
  })

  it('handles Windows drive paths, verbatim prefixes, and UNC shares', () => {
    expect(dirnamePath('C:\\Users\\alice\\docs\\spec.pdf', 'windows')).toBe('C:/Users/alice/docs')
    expect(dirnamePath('C:\\readme.md', 'windows')).toBe('C:/')
    expect(dirnamePath('\\\\?\\D:\\repo\\sub\\a.md', 'windows')).toBe('D:/repo/sub')
    expect(dirnamePath('\\\\?\\UNC\\filesrv\\share\\docs\\b.md', 'windows')).toBe(
      '//filesrv/share/docs',
    )
    expect(dirnamePath('\\\\filesrv\\share\\b.md', 'windows')).toBe('//filesrv/share')

    expect(
      resolveTerminalCwd({
        focusedCardPath: '\\\\?\\C:\\proj\\docs\\a.md',
        workspaceRoot: 'C:\\proj',
        os: 'windows',
      }),
    ).toBe('C:/proj/docs')

    expect(
      resolveTerminalCwd({
        focusedCardPath: null,
        workspaceRoot: '\\\\?\\C:\\proj',
        os: 'windows',
      }),
    ).toBe('C:/proj')
  })
})

describe('SessionsPanel (Issue #163)', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    document.body.innerHTML = ''
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    resetModulesForTests()
    clearBrowserMockSsh()
    resetSshHostsStore()
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    host.remove()
    resetModulesForTests()
    clearBrowserMockSsh()
    resetSshHostsStore()
    vi.restoreAllMocks()
  })

  it('renders unified empty state with New Local Terminal CTA and collapsible SSH Hosts section (ADR 0018)', async () => {
    const manager = new CardManager({ platform: browserPlatform, notify: vi.fn() })
    const onNewTerminal = vi.fn()
    const onConnectSsh = vi.fn()
    const onNewSsh = vi.fn()

    seedBrowserMockSshConfigHosts([
      { alias: 'prod-web', hostName: '10.0.0.5', user: 'deploy', port: 2222 },
    ])
    const saved = await browserPlatform.sshSavedHostUpsert({
      name: 'Staging Box',
      host: '10.0.0.8',
      user: 'ops',
    })

    await act(async () => {
      root.render(
        <SessionsPanel
          manager={manager}
          onNewTerminal={onNewTerminal}
          onConnectSsh={onConnectSsh}
          onNewSsh={onNewSsh}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(host.querySelector('[data-sessions-empty="running"]')).not.toBeNull()
    expect(host.querySelector('[data-ssh-config-alias="prod-web"]')).not.toBeNull()
    expect(host.querySelector(`[data-ssh-saved-id="${saved.id}"]`)).not.toBeNull()

    // Click ~/.ssh/config entry -> connects via alias.
    act(() => {
      ;(host.querySelector('[data-ssh-config-alias="prod-web"]') as HTMLElement).click()
    })
    expect(onConnectSsh).toHaveBeenCalledWith({ kind: 'alias', alias: 'prod-web' })

    // Click saved bookmark -> connects via direct target.
    act(() => {
      ;(host.querySelector(`[data-ssh-saved-id="${saved.id}"]`) as HTMLElement).click()
    })
    expect(onConnectSsh).toHaveBeenCalledWith({
      kind: 'direct',
      host: '10.0.0.8',
      user: 'ops',
      label: 'Staging Box',
    })

    // Click delete button on saved bookmark -> removes it without triggering connect.
    await act(async () => {
      ;(
        host.querySelector(
          `[data-ssh-saved-id="${saved.id}"] [data-ssh-action="delete"]`,
        ) as HTMLButtonElement
      ).click()
      await Promise.resolve()
    })
    expect(host.querySelector(`[data-ssh-saved-id="${saved.id}"]`)).toBeNull()
    expect(await browserPlatform.sshSavedHostsList()).toHaveLength(0)

    // Click New SSH Connection button in SSH section header (no dashed bottom button) -> invokes onNewSsh.
    expect(host.querySelector('.wb-ssh-newbtn')).toBeNull()
    const addSshChip = host.querySelector<HTMLButtonElement>(
      '.wb-ssh-subhead [data-ssh-action="new-connection"]',
    )!
    expect(addSshChip).not.toBeNull()
    act(() => {
      addSshChip.click()
    })
    expect(onNewSsh).toHaveBeenCalledTimes(1)

    // Read-only ~/.ssh/config row displays config tag without edit/delete actions
    const configRow = host.querySelector('[data-ssh-config-alias="prod-web"]')!
    expect(configRow.querySelector('[data-ssh-readonly="true"]')?.textContent).toBe('config')
    expect(configRow.querySelector('[data-ssh-action="edit"]')).toBeNull()
    expect(configRow.querySelector('[data-ssh-action="delete"]')).toBeNull()

    const headerNewBtn = host.querySelector('.wb-sessions-newbtn') as HTMLButtonElement
    expect(headerNewBtn).not.toBeNull()
    act(() => {
      headerNewBtn.click()
    })
    expect(onNewTerminal).toHaveBeenCalledTimes(1)

    const emptyCta = host.querySelector(
      '[data-sessions-action="new-local-terminal"]',
    ) as HTMLButtonElement
    expect(emptyCta).not.toBeNull()
    act(() => {
      emptyCta.click()
    })
    expect(onNewTerminal).toHaveBeenCalledTimes(2)
  })

  it('lists running/exited terminals, reflects stage/shelf badges, swaps from shelf on click, and honors close guard', async () => {
    const created: FakeTerminalCard[] = []
    registerModule({
      id: 'terminal',
      definition: {
        id: 'terminal',
        cardKinds: [
          {
            kind: 'terminal',
            category: 'session',
            create: async (_ctx, input) => {
              const isSsh = Boolean(input.sshTarget)
              const card = createFakeTerminalCard({
                title: isSsh ? 'prod-web' : `zsh #${created.length + 1}`,
                sessionKind: isSsh ? 'ssh' : 'local',
                sshTarget: isSsh ? 'prod-web' : null,
              })
              created.push(card)
              return card
            },
          },
        ],
      },
    })

    const manager = new CardManager({
      platform: { ...browserPlatform, snapshotRect: vi.fn(async () => new Uint8Array(0)) },
      notify: vi.fn(),
    })

    const t1 = (await manager.openKind('terminal')) as FakeTerminalCard
    const t2 = (await manager.openKind('terminal', {
      sshTarget: { kind: 'alias', alias: 'prod-web' },
    })) as FakeTerminalCard
    await manager.collapse(t1)

    await act(async () => {
      root.render(<SessionsPanel manager={manager} onNewTerminal={vi.fn()} />)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(countRunningTerminals(manager)).toBe(2)
    const rows = Array.from(host.querySelectorAll<HTMLElement>('.wb-session-row'))
    expect(rows).toHaveLength(2)
    expect(rows[0].dataset.sessionLocation).toBe('shelf')
    expect(rows[0].dataset.sessionState).toBe('running')
    expect(rows[0].classList.contains('live')).toBe(true)
    expect(rows[0].dataset.sessionKind).toBe('local')
    expect(rows[1].dataset.sessionLocation).toBe('stage')
    expect(rows[1].dataset.sessionKind).toBe('ssh')
    expect(rows[1].querySelector('.wb-ssh-badge')).not.toBeNull()
    expect(rows[1].classList.contains('active')).toBe(true)

    // Exited state flips left status bar class live via onCardEvent
    act(() => {
      t2.setExited(true)
    })
    expect(countRunningTerminals(manager)).toBe(1)
    const exitedRow = host.querySelectorAll<HTMLElement>('.wb-session-row')[1]
    expect(exitedRow.dataset.sessionState).toBe('exited')
    expect(exitedRow.classList.contains('exited')).toBe(true)
    expect(exitedRow.classList.contains('live')).toBe(false)

    // Click stashed row -> swaps t1 back onto stage and focuses it
    await act(async () => {
      host.querySelectorAll<HTMLElement>('.wb-session-row')[0].click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(manager.isStashed(t1)).toBe(false)
    expect(manager.focused).toBe(t1)

    // Click close on t1 while busy (confirmClose returns false) -> stays open
    t1.confirmCloseMock.mockResolvedValueOnce(false)
    await act(async () => {
      host.querySelectorAll<HTMLButtonElement>('.wb-session-close')[0].click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(t1.confirmCloseMock).toHaveBeenCalledTimes(1)
    expect(manager.cards).toContain(t1)

    // Confirm close -> closes card and removes row
    t1.confirmCloseMock.mockResolvedValueOnce(true)
    await act(async () => {
      host.querySelectorAll<HTMLButtonElement>('.wb-session-close')[0].click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(manager.cards).not.toContain(t1)
    expect(host.querySelectorAll('.wb-session-row')).toHaveLength(1)
  })
})

describe('Palette terminal & sessions panel entries (Issue #163)', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    document.body.innerHTML = ''
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    HTMLElement.prototype.scrollIntoView = vi.fn()
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    host.remove()
  })

  function setInput(input: HTMLInputElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }

  it('shows one remapped Markdown command for xinjian and dispatches it once', async () => {
    const manager = new CardManager({ platform: browserPlatform, notify: vi.fn() })
    registerShellCommands({ manager: () => manager, notify: vi.fn() })
    const run = vi.fn()
    await act(async () => {
      root.render(
        <Palette
          manager={manager}
          onClose={vi.fn()}
          runCommand={run}
          shortcutFor={(id) => (id === 'file.new' ? '⌘⇧N' : null)}
          actions={{ newTerminal: vi.fn(), openPanel: vi.fn() }}
        />,
      )
    })
    const input = host.querySelector<HTMLInputElement>('.wb-palinput')!
    act(() => setInput(input, 'xinjian'))
    const entries = Array.from(host.querySelectorAll('.wb-palitem')).filter((el) =>
      el.textContent?.includes('Markdown'),
    )
    expect(entries).toHaveLength(1)
    expect(entries[0].textContent).toContain('⌘⇧N')
    act(() => {
      entries[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    expect(run).toHaveBeenCalledExactlyOnceWith('file.new')
  })

  it('matches terminal / zhongduan / huihua and runs split or replace newTerminal and sessions panel', async () => {
    const manager = new CardManager({ platform: browserPlatform, notify: vi.fn() })
    const onClose = vi.fn()
    const newTerminal = vi.fn()
    const openPanel = vi.fn()

    await act(async () => {
      root.render(
        <Palette
          manager={manager}
          onClose={onClose}
          runCommand={vi.fn()}
          shortcutFor={() => null}
          actions={{
            newTerminal,
            openPanel,
          }}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    const input = host.querySelector('.wb-palinput') as HTMLInputElement

    // Search pinyin `zhongduan` -> hits Create: New Terminal first; Enter opens split
    act(() => {
      setInput(input, 'zhongduan')
    })
    const itemsPinyin = Array.from(host.querySelectorAll('.wb-palitem'))
    expect(itemsPinyin.length).toBeGreaterThanOrEqual(2)
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(newTerminal).toHaveBeenLastCalledWith({ mode: 'split' })

    // Search `terminal` + Cmd+Enter -> opens replace mode
    act(() => {
      setInput(input, 'terminal')
    })
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }),
      )
    })
    expect(newTerminal).toHaveBeenLastCalledWith({ mode: 'replace' })

    // Search `huihua` -> hits Panels: Sessions Panel
    act(() => {
      setInput(input, 'huihua')
    })
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(openPanel).toHaveBeenCalledWith('sessions')
  })

  it('matches ssh / yuancheng in Remote group with config hosts, running indicator, and New SSH Connection (ADR 0018, Issue #195)', async () => {
    clearBrowserMockSsh()
    resetSshHostsStore()
    seedBrowserMockSshConfigHosts([
      { alias: 'prod-web', hostName: '10.0.0.5', user: 'deploy', port: 2222 },
    ])

    const manager = new CardManager({ platform: browserPlatform, notify: vi.fn() })
    const sshCard = createFakeTerminalCard({
      title: 'prod-web',
      sessionKind: 'ssh',
      sshTarget: 'prod-web',
    })
    resetModulesForTests()
    registerModule({
      id: 'terminal',
      definition: {
        id: 'terminal',
        cardKinds: [{ kind: 'terminal', category: 'session', create: async () => sshCard }],
      },
    })
    await manager.openKind('terminal', { sshTarget: { kind: 'alias', alias: 'prod-web' } })

    const connectSsh = vi.fn()
    const newSsh = vi.fn()

    await act(async () => {
      root.render(
        <Palette
          manager={manager}
          onClose={vi.fn()}
          runCommand={vi.fn()}
          shortcutFor={() => null}
          actions={{
            newTerminal: vi.fn(),
            connectSsh,
            newSsh,
            openPanel: vi.fn(),
          }}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    const input = host.querySelector('.wb-palinput') as HTMLInputElement

    // Search `yuancheng` -> hits Remote group items (prod-web with "Open another session" + New SSH Connection)
    act(() => {
      setInput(input, 'yuancheng')
    })
    const remoteItems = Array.from(host.querySelectorAll('[data-palette-group="remote"]'))
    expect(remoteItems.length).toBeGreaterThanOrEqual(2)
    expect(remoteItems[0].textContent).toContain('prod-web')
    expect(remoteItems[0].textContent?.toLowerCase()).toContain('open another')

    // Pressing Enter connects to prod-web in split mode
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(connectSsh).toHaveBeenCalledWith({ kind: 'alias', alias: 'prod-web' }, { mode: 'split' })

    // Search `new ssh` -> hits New SSH Connection…
    act(() => {
      setInput(input, 'New SSH')
    })
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(newSsh).toHaveBeenCalledTimes(1)

    clearBrowserMockSsh()
    act(() => {
      resetSshHostsStore()
    })
    resetModulesForTests()
  })
})
