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
import { Palette } from './palette/Palette'
import { CardManager } from './cardManager'
import { registerModule, resetModulesForTests } from './modules'
import { browserPlatform } from '../platform/browser'
import type { CardEvent, CardInstance } from './types'

// Enable React act() environment in jsdom tests.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

interface FakeTerminalCard extends CardInstance {
  isExited(): boolean
  setExited(v: boolean): void
  setTitle(t: string): void
  focusCount: number
  confirmCloseMock: ReturnType<typeof vi.fn<() => Promise<boolean>>>
}

function createFakeTerminalCard(opts: { title: string; exited?: boolean }): FakeTerminalCard {
  let title = opts.title
  let exited = opts.exited ?? false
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
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    host.remove()
    resetModulesForTests()
    vi.restoreAllMocks()
  })

  it('renders unified empty state with New Local Terminal CTA and zero SSH UI when no terminals exist', () => {
    const manager = new CardManager({ platform: browserPlatform, notify: vi.fn() })
    const onNewTerminal = vi.fn()

    act(() => {
      root.render(<SessionsPanel manager={manager} onNewTerminal={onNewTerminal} />)
    })

    expect(host.querySelector('.wb-emptystate')).not.toBeNull()
    expect(host.textContent?.toLowerCase()).not.toContain('ssh')

    const headerNewBtn = host.querySelector('.wb-sessions-newbtn') as HTMLButtonElement
    expect(headerNewBtn).not.toBeNull()
    act(() => {
      headerNewBtn.click()
    })
    expect(onNewTerminal).toHaveBeenCalledTimes(1)

    const emptyCta = host.querySelector('.wb-emptystate-actions button') as HTMLButtonElement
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
            create: async () => {
              const card = createFakeTerminalCard({ title: `zsh #${created.length + 1}` })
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
    const t2 = (await manager.openKind('terminal')) as FakeTerminalCard
    await manager.collapse(t1)

    act(() => {
      root.render(<SessionsPanel manager={manager} onNewTerminal={vi.fn()} />)
    })

    expect(countRunningTerminals(manager)).toBe(2)
    const rows = Array.from(host.querySelectorAll<HTMLElement>('.wb-session-row'))
    expect(rows).toHaveLength(2)
    expect(rows[0].dataset.sessionLocation).toBe('shelf')
    expect(rows[0].dataset.sessionState).toBe('running')
    expect(rows[1].dataset.sessionLocation).toBe('stage')
    expect(rows[1].classList.contains('active')).toBe(true)

    // Exited state flips dot live via onCardEvent
    act(() => {
      t2.setExited(true)
    })
    expect(countRunningTerminals(manager)).toBe(1)
    expect(host.querySelectorAll<HTMLElement>('.wb-session-row')[1].dataset.sessionState).toBe(
      'exited',
    )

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

  it('matches terminal / zhongduan / huihua and runs split or replace newTerminal and sessions panel', () => {
    const manager = new CardManager({ platform: browserPlatform, notify: vi.fn() })
    const onClose = vi.fn()
    const newTerminal = vi.fn()
    const openPanel = vi.fn()

    act(() => {
      root.render(
        <Palette
          manager={manager}
          onClose={onClose}
          runCommand={vi.fn()}
          shortcutFor={() => null}
          actions={{
            newDocument: vi.fn(),
            newTerminal,
            openPanel,
          }}
        />,
      )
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
})
