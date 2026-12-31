// @vitest-environment jsdom
// Unit & shell-integration tests for TerminalCard:
// mount/fit/resize, PTY I/O, 2A key handler, 4-theme live update, WebLinks
// security, exit banner restart/close, active foreground process close guard,
// shelf session never-suspend guarantee, and session save/restore non-resurrection
// (ADR 0004 §2.4, ADR 0010, Issue #162).
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ITheme } from '@xterm/xterm'
import {
  TerminalCard,
  TERMINAL_MINIMUM_CONTRAST_RATIO,
  defaultCreateTerminal,
  handleTerminalWebLink,
  type FitAddonLike,
  type TerminalLike,
} from './card'
import type {
  TerminalBackend,
  TerminalForegroundStatus,
  TerminalOutputEvent,
  TerminalOutputListener,
} from './backend'
import { terminalModuleDefinition } from './module'
import { terminalCommands } from './commands'
import { browserPlatform } from '../../platform/browser'
import type { Platform } from '../../platform/types'
import { resetAgentHandoffForTest } from '../../shell/agentHandoff'
import { getAntigravityState, resetAntigravityStoreForTest } from '../../shell/antigravityStore'
import { getCodexState, resetCodexStoreForTest } from '../../shell/codexStore'
import { CardManager } from '../../shell/cardManager'
import { registerModule, resetModulesForTests } from '../../shell/modules'
import { captureSession } from '../../shell/session/save'
import { parseSession } from '../../shell/session/model'
import { __setSettingsForTest } from '../../settings/store'
import type { CardContext } from '../../shell/types'
import { getUi, setUi, type ConfirmDialogOptions } from '../../shell/uiStore'

const tokensCss = readFileSync(resolve(__dirname, '../../tokens.css'), 'utf8')

interface FakeXtermHarness {
  term: TerminalLike
  fitAddon: FitAddonLike
  writes: (string | Uint8Array)[]
  bufferLines: string[]
  clearedCount: number
  focusedCount: number
  disposed: boolean
  selection: string
  setSize: (cols: number, rows: number) => void
  emitInput: (data: string) => void
  emitTitle: (title: string) => void
  dispatchCustomKey: (ev: KeyboardEvent) => boolean
  triggerWebLink: (ev: MouseEvent, uri: string) => void
}

function createFakeTerminalFactory(): {
  factory: NonNullable<ConstructorParameters<typeof TerminalCard>[2]>['createTerminal']
  instances: FakeXtermHarness[]
} {
  const instances: FakeXtermHarness[] = []
  const factory: NonNullable<ConstructorParameters<typeof TerminalCard>[2]>['createTerminal'] = ({
    theme,
    fontFamily,
    onWebLink,
  }) => {
    let cols = 80
    let rows = 24
    let dataListener: ((data: string) => void) | null = null
    let titleListener: ((title: string) => void) | null = null
    let customKeyHandler: ((ev: KeyboardEvent) => boolean) | null = null

    const harness: FakeXtermHarness = {
      writes: [],
      bufferLines: [],
      clearedCount: 0,
      focusedCount: 0,
      disposed: false,
      selection: '',
      setSize: (c, r) => {
        cols = c
        rows = r
      },
      emitInput: (data) => dataListener?.(data),
      emitTitle: (title) => titleListener?.(title),
      dispatchCustomKey: (ev) => (customKeyHandler ? customKeyHandler(ev) : true),
      triggerWebLink: (ev, uri) => onWebLink(ev, uri),
      term: null as unknown as TerminalLike,
      fitAddon: {
        activate: () => {},
        dispose: () => {},
        fit: () => {},
      },
    }

    const term: TerminalLike = {
      get cols() {
        return cols
      },
      get rows() {
        return rows
      },
      buffer: {
        active: {
          get length() {
            return harness.bufferLines.length
          },
          getLine(y: number) {
            const text = harness.bufferLines[y]
            if (text === undefined) return undefined
            return {
              isWrapped: false,
              translateToString(trimRight?: boolean) {
                return trimRight ? text.replace(/[ \t]+$/g, '') : text
              },
            }
          },
        },
      },
      options: { theme, fontFamily },
      unicode: { activeVersion: '11' },
      open(parent) {
        const el = document.createElement('div')
        el.className = 'xterm'
        parent.appendChild(el)
      },
      focus() {
        harness.focusedCount++
      },
      write(data) {
        harness.writes.push(data)
      },
      clear() {
        harness.clearedCount++
      },
      hasSelection() {
        return harness.selection.length > 0
      },
      getSelection() {
        return harness.selection
      },
      clearSelection() {
        harness.selection = ''
      },
      loadAddon() {},
      onData(listener) {
        dataListener = listener
        return { dispose: () => (dataListener = null) }
      },
      onTitleChange(listener) {
        titleListener = listener
        return { dispose: () => (titleListener = null) }
      },
      attachCustomKeyEventHandler(handler) {
        customKeyHandler = handler
      },
      dispose() {
        harness.disposed = true
      },
    }
    harness.term = term
    instances.push(harness)
    return { term, fitAddon: harness.fitAddon }
  }
  return { factory, instances }
}

interface FakeBackendHarness {
  backend: TerminalBackend
  spawnCalls: { cwd?: string; cols: number; rows: number; colorScheme?: 'light' | 'dark' }[]
  spawnSshCalls: {
    target: {
      kind: string
      alias?: string
      host?: string
      user?: string | null
      port?: number | null
    }
    cols: number
    rows: number
    colorScheme?: 'light' | 'dark'
  }[]
  writeCalls: { sessionId: string; data: string }[]
  resizeCalls: { sessionId: string; cols: number; rows: number }[]
  killCalls: string[]
  attachCalls: string[]
  foregroundStatus: TerminalForegroundStatus
  replayBuffer: Uint8Array | string
  emit: (sessionId: string, ev: TerminalOutputEvent) => void
}

function createFakeBackend(): FakeBackendHarness {
  let seq = 0
  const listeners = new Map<string, TerminalOutputListener>()
  const h: FakeBackendHarness = {
    spawnCalls: [],
    spawnSshCalls: [],
    writeCalls: [],
    resizeCalls: [],
    killCalls: [],
    attachCalls: [],
    foregroundStatus: { hasForegroundProcess: false },
    replayBuffer: '',
    emit(sessionId, ev) {
      listeners.get(sessionId)?.(ev)
    },
    backend: {
      async spawn(opts, onEvent) {
        const sessionId = `pty-${++seq}`
        h.spawnCalls.push(opts)
        listeners.set(sessionId, onEvent)
        return {
          sessionId,
          sessionKind: 'local',
          title: `zsh #${seq}`,
          cwd: opts.cwd ?? '/Users/tester',
          shell: '/bin/zsh',
        }
      },
      async spawnSsh(opts, onEvent) {
        const sessionId = `ssh-${++seq}`
        h.spawnSshCalls.push(opts)
        listeners.set(sessionId, onEvent)
        const label =
          opts.target.kind === 'alias'
            ? opts.target.alias
            : `${opts.target.user ? `${opts.target.user}@` : ''}${opts.target.host}${opts.target.port ? `:${opts.target.port}` : ''}`
        return {
          sessionId,
          sessionKind: 'ssh',
          sshTarget: label,
          title: opts.target.kind === 'direct' && opts.target.label ? opts.target.label : label,
          cwd: '/tmp',
          shell: '/usr/bin/ssh',
        }
      },
      async attach(sessionId, onEvent) {
        h.attachCalls.push(sessionId)
        listeners.set(sessionId, onEvent)
        return { buffer: h.replayBuffer, exited: false, exitCode: null }
      },
      async write(sessionId, data) {
        h.writeCalls.push({ sessionId, data })
      },
      async resize(sessionId, cols, rows) {
        h.resizeCalls.push({ sessionId, cols, rows })
      },
      async hasForegroundProcess() {
        return h.foregroundStatus
      },
      async kill(sessionId) {
        h.killCalls.push(sessionId)
        listeners.delete(sessionId)
      },
    },
  }
  return h
}

function makePlatform(overrides: Partial<Platform> = {}): Platform {
  return {
    ...browserPlatform,
    os: 'mac',
    openExternalUrl: vi.fn(async () => {}),
    writeClipboardText: vi.fn(async () => true),
    readClipboardText: vi.fn(async () => 'ls -la'),
    snapshotRect: vi.fn(async () => new Uint8Array(0)),
    ...overrides,
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

describe('TerminalCard', () => {
  let styleEl: HTMLStyleElement

  beforeEach(() => {
    document.body.innerHTML = ''
    styleEl = document.createElement('style')
    styleEl.textContent = tokensCss
    document.head.appendChild(styleEl)
    delete document.documentElement.dataset.theme
    delete document.documentElement.dataset.palette
    resetModulesForTests()
  })

  afterEach(() => {
    styleEl.remove()
    delete document.documentElement.dataset.theme
    delete document.documentElement.dataset.palette
    __setSettingsForTest({})
    resetModulesForTests()
    vi.restoreAllMocks()
  })

  it('mounts, spawns PTY, streams output, forwards input, syncs resize, and live-updates 4 themes', async () => {
    const fakeBackend = createFakeBackend()
    const { factory, instances } = createFakeTerminalFactory()
    const platform = makePlatform()
    const ctx: CardContext = { platform, notify: vi.fn() }

    const card = new TerminalCard(
      ctx,
      { path: null, cwd: '/tmp/project' },
      { backend: fakeBackend.backend, createTerminal: factory },
    )
    const titles: string[] = []
    card.onChange((e) => {
      if (e.type === 'title') titles.push(card.title())
    })

    const host = document.createElement('div')
    document.body.appendChild(host)
    card.mount(host)
    await flushMicrotasks()

    expect(fakeBackend.spawnCalls).toEqual([
      { cwd: '/tmp/project', cols: 80, rows: 24, colorScheme: 'light' },
    ])
    expect(card.getSessionId()).toBe('pty-1')
    expect(card.title()).toBe('zsh #1')

    const xterm = instances[0]
    // Backend output -> xterm.write
    fakeBackend.emit('pty-1', { type: 'data', data: 'hello 中文\r\n' })
    expect(xterm.writes).toEqual(['hello 中文\r\n'])

    // User input -> backend.write
    xterm.emitInput('pwd\r')
    expect(fakeBackend.writeCalls).toEqual([{ sessionId: 'pty-1', data: 'pwd\r' }])

    // OSC title update
    xterm.emitTitle('vim notes.md')
    expect(card.title()).toBe('vim notes.md')
    expect(titles).toContain('vim notes.md')

    // Visible viewport fit & resize sync
    const viewport = host.querySelector('.wb-terminal-viewport') as HTMLElement
    Object.defineProperty(viewport, 'clientWidth', { value: 960, configurable: true })
    Object.defineProperty(viewport, 'clientHeight', { value: 480, configurable: true })
    xterm.setSize(120, 36)
    card.fitNow(true)
    expect(fakeBackend.resizeCalls).toEqual([{ sessionId: 'pty-1', cols: 120, rows: 36 }])

    // 4-theme live update without restarting PTY
    document.documentElement.dataset.palette = 'pure'
    document.documentElement.dataset.theme = 'dark'
    __setSettingsForTest({ theme: 'dark', 'theme.palette': 'pure' })
    expect((xterm.term.options.theme as ITheme).background).toBe('#121215')
    expect(fakeBackend.spawnCalls.length).toBe(1)

    card.dispose()
    expect(xterm.disposed).toBe(true)
    expect(fakeBackend.killCalls).toEqual(['pty-1'])
  })

  it('enforces 2A custom key handler (smart Cmd+C/V, Cmd+K to Pica, Ctrl+C/Esc to shell)', async () => {
    const fakeBackend = createFakeBackend()
    const { factory, instances } = createFakeTerminalFactory()
    const platform = makePlatform({
      os: 'mac',
      readClipboardText: vi.fn(async () => 'echo hi'),
      writeClipboardText: vi.fn(async () => true),
    })
    const card = new TerminalCard(
      { platform, notify: vi.fn() },
      { path: null },
      { backend: fakeBackend.backend, createTerminal: factory },
    )
    const host = document.createElement('div')
    document.body.appendChild(host)
    card.mount(host)
    await flushMicrotasks()

    const xterm = instances[0]

    // Ctrl+C & Escape go to shell (handler returns true)
    expect(xterm.dispatchCustomKey(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true }))).toBe(
      true,
    )
    expect(xterm.dispatchCustomKey(new KeyboardEvent('keydown', { key: 'Escape' }))).toBe(true)

    // Cmd+K yields to Pica (handler returns false without preventing default)
    const cmdK = new KeyboardEvent('keydown', { key: 'k', metaKey: true, cancelable: true })
    expect(xterm.dispatchCustomKey(cmdK)).toBe(false)
    expect(cmdK.defaultPrevented).toBe(false)

    // Cmd+C without selection is noop (never sends SIGINT or copies)
    const cmdCEmpty = new KeyboardEvent('keydown', { key: 'c', metaKey: true, cancelable: true })
    expect(xterm.dispatchCustomKey(cmdCEmpty)).toBe(false)
    expect(cmdCEmpty.defaultPrevented).toBe(true)
    expect(platform.writeClipboardText).not.toHaveBeenCalled()
    expect(fakeBackend.writeCalls).toEqual([])

    // Cmd+C with selection copies and clears selection
    xterm.selection = 'selected output'
    const cmdCCopy = new KeyboardEvent('keydown', { key: 'c', metaKey: true, cancelable: true })
    expect(xterm.dispatchCustomKey(cmdCCopy)).toBe(false)
    await flushMicrotasks()
    expect(platform.writeClipboardText).toHaveBeenCalledWith('selected output')
    expect(xterm.selection).toBe('')

    // Cmd+V pastes via Bracketed Paste
    const cmdV = new KeyboardEvent('keydown', { key: 'v', metaKey: true, cancelable: true })
    expect(xterm.dispatchCustomKey(cmdV)).toBe(false)
    await flushMicrotasks()
    expect(fakeBackend.writeCalls).toEqual([
      { sessionId: 'pty-1', data: '\x1b[200~echo hi\x1b[201~' },
    ])

    card.dispose()
  })

  it('shows exit banner with exit code, restarts cleanly, and wires Close button', async () => {
    const fakeBackend = createFakeBackend()
    const { factory, instances } = createFakeTerminalFactory()
    const requestClose = vi.fn(async () => true)
    const card = new TerminalCard(
      { platform: makePlatform(), notify: vi.fn(), requestClose },
      { path: null },
      { backend: fakeBackend.backend, createTerminal: factory },
    )
    const host = document.createElement('div')
    document.body.appendChild(host)
    card.mount(host)
    await flushMicrotasks()

    const exitBar = host.querySelector('.wb-terminal-exitbar') as HTMLElement
    expect(exitBar.hidden).toBe(true)

    // Process exits with code 130
    fakeBackend.emit('pty-1', { type: 'exit', exitCode: 130 })
    expect(card.isExited()).toBe(true)
    expect(exitBar.hidden).toBe(false)
    expect(exitBar.textContent).toContain('130')

    // Click Restart after switching to dark theme -> clears banner, spawns pty-2 with dark colorScheme
    document.documentElement.dataset.theme = 'dark'
    const restartBtn = host.querySelector('[data-terminal-action="restart"]') as HTMLButtonElement
    restartBtn.click()
    await flushMicrotasks()
    expect(card.isExited()).toBe(false)
    expect(exitBar.hidden).toBe(true)
    expect(card.getSessionId()).toBe('pty-2')
    expect(instances[0].clearedCount).toBe(1)
    expect(fakeBackend.spawnCalls[0]?.colorScheme).toBe('light')
    expect(fakeBackend.spawnCalls[1]?.colorScheme).toBe('dark')

    // Click Close -> calls ctx.requestClose
    const closeBtn = host.querySelector('[data-terminal-action="close"]') as HTMLButtonElement
    closeBtn.click()
    expect(requestClose).toHaveBeenCalledTimes(1)

    card.dispose()
  })

  it('replays 1 MiB ring buffer via backend.attach on remount', async () => {
    const fakeBackend = createFakeBackend()
    fakeBackend.replayBuffer = 'replayed line 1\r\nreplayed line 2\r\n'
    const { factory, instances } = createFakeTerminalFactory()
    const card = new TerminalCard(
      { platform: makePlatform(), notify: vi.fn() },
      { path: null },
      { backend: fakeBackend.backend, createTerminal: factory },
    )
    const host = document.createElement('div')
    document.body.appendChild(host)
    card.mount(host)
    await flushMicrotasks()
    expect(card.getSessionId()).toBe('pty-1')

    card.unmount()
    card.mount(host)
    await flushMicrotasks()

    expect(fakeBackend.attachCalls).toEqual(['pty-1'])
    expect(instances[1].writes).toEqual(['replayed line 1\r\nreplayed line 2\r\n'])
    card.dispose()
  })

  it('enforces minimumContrastRatio: 4.5 in defaultCreateTerminal (Issue #171)', () => {
    const { term } = defaultCreateTerminal({
      theme: { background: '#fafafa', foreground: '#18181b' },
      fontFamily: 'monospace',
      onWebLink: () => {},
    })
    expect(term.options.minimumContrastRatio).toBe(TERMINAL_MINIMUM_CONTRAST_RATIO)
    expect(term.options.minimumContrastRatio).toBe(4.5)
    term.dispose()
  })

  it('enforces WebLinks strict http/https allowlist and Cmd/Ctrl+click guard', () => {
    const openExternal = vi.fn(async () => {})
    const plainClick = new MouseEvent('click')
    const metaClick = new MouseEvent('click', { metaKey: true })
    const ctrlClick = new MouseEvent('click', { ctrlKey: true })

    expect(handleTerminalWebLink(plainClick, 'https://example.com', openExternal)).toBe(false)
    expect(handleTerminalWebLink(metaClick, 'file:///etc/passwd', openExternal)).toBe(false)
    expect(handleTerminalWebLink(metaClick, 'javascript:alert(1)', openExternal)).toBe(false)
    expect(openExternal).not.toHaveBeenCalled()

    expect(handleTerminalWebLink(metaClick, 'https://example.com', openExternal)).toBe(true)
    expect(handleTerminalWebLink(ctrlClick, 'http://localhost:5173', openExternal)).toBe(true)
    expect(openExternal).toHaveBeenCalledTimes(2)
    expect(openExternal).toHaveBeenNthCalledWith(1, 'https://example.com')
    expect(openExternal).toHaveBeenNthCalledWith(2, 'http://localhost:5173')
  })

  it('protects active foreground process on close (silent when idle, confirm when busy) and never suspends in shelf', async () => {
    vi.useFakeTimers()
    try {
      const fakeBackend = createFakeBackend()
      const { factory } = createFakeTerminalFactory()
      const confirmDialog = vi.fn(async (_opts: ConfirmDialogOptions) => false)

      registerModule({
        id: 'terminal',
        definition: terminalModuleDefinition({
          backend: fakeBackend.backend,
          createTerminal: factory,
          confirmDialog,
        }),
      })

      const manager = new CardManager({
        platform: makePlatform(),
        notify: vi.fn(),
        suspendDelayMs: 50,
        maxUnsuspendedShelfCards: 0,
      })

      const card = (await manager.openKind('terminal')) as TerminalCard
      await flushMicrotasks()
      expect(card).toBeInstanceOf(TerminalCard)
      expect(card.getSessionId()).toBe('pty-1')

      // Collapse to shelf: session category must NEVER suspend even past delay & cap=0.
      await manager.collapse(card)
      vi.advanceTimersByTime(500)
      expect(manager.isStashed(card)).toBe(true)
      expect(manager.isSuspended(card)).toBe(false)
      expect(manager.suspendCard(card)).toBe(false)
      expect(fakeBackend.killCalls).toEqual([])

      // Swap back from shelf: 0ms instant restore, no re-spawn.
      await manager.swapIn(manager.cardId(card))
      expect(manager.focused).toBe(card)
      expect(fakeBackend.spawnCalls.length).toBe(1)

      // Busy foreground process -> cancel keeps card open and process alive.
      fakeBackend.foregroundStatus = { hasForegroundProcess: true, processName: 'vim' }
      confirmDialog.mockResolvedValueOnce(false)
      expect(await manager.close(card)).toBe(false)
      expect(confirmDialog).toHaveBeenCalledTimes(1)
      expect(confirmDialog.mock.calls[0][0].tone).toBe('danger')
      expect(confirmDialog.mock.calls[0][0].message).toContain('vim')
      expect(manager.cards).toContain(card)
      expect(fakeBackend.killCalls).toEqual([])

      // Busy foreground process -> confirm closes card and kills PTY.
      confirmDialog.mockResolvedValueOnce(true)
      expect(await manager.close(card)).toBe(true)
      expect(manager.cards).not.toContain(card)
      expect(fakeBackend.killCalls).toEqual(['pty-1'])

      // Idle shell prompt -> closes silently with zero confirm dialog.
      fakeBackend.foregroundStatus = { hasForegroundProcess: false }
      const idleCard = (await manager.openKind('terminal')) as TerminalCard
      await flushMicrotasks()
      confirmDialog.mockClear()
      expect(await manager.close(idleCard)).toBe(true)
      expect(confirmDialog).not.toHaveBeenCalled()
      expect(fakeBackend.killCalls).toEqual(['pty-1', 'pty-2'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('never persists terminal cards in captureSession and never resurrects them in restoreSession', async () => {
    const fakeBackend = createFakeBackend()
    const { factory } = createFakeTerminalFactory()

    registerModule({
      id: 'terminal',
      definition: terminalModuleDefinition({
        backend: fakeBackend.backend,
        createTerminal: factory,
      }),
    })

    const manager = new CardManager({
      platform: makePlatform(),
      notify: vi.fn(),
    })

    const termCard = (await manager.openKind('terminal')) as TerminalCard
    await flushMicrotasks()

    const captured = captureSession(manager, { x: 0, y: 0, w: 1200, h: 800 })
    expect(Object.keys(captured.cards)).toEqual([])
    expect(captured.stage).toBeNull()
    expect(captured.shelf).toEqual([])
    expect(captured.focused).toBeNull()

    // Even if a stale/hand-edited session.json includes a terminal entry, parseSession
    // drops it and restoreSession skips it without counting it as missing.
    const parsed = parseSession(
      JSON.stringify({
        version: 1,
        workspaceRoot: null,
        sidebar: { open: true, panel: 'home', homeTab: 'files' },
        stage: { type: 'leaf', cardId: 'card-term' },
        shelf: ['card-term'],
        focused: 'card-term',
        cards: {
          'card-term': { kind: 'terminal', path: '/tmp' },
        },
      }),
    )
    expect(parsed).not.toBeNull()
    expect(parsed!.cards).toEqual({})

    const missing = await manager.restoreSession({
      ...parsed!,
      cards: { 'card-term': { kind: 'terminal', path: '/tmp' } },
    })
    expect(missing).toBe(0)
    // Only the original manually-opened terminal exists; no extra terminal was resurrected.
    expect(fakeBackend.spawnCalls.length).toBe(1)

    termCard.dispose()
  })

  it('wires directly to Platform.terminal* via createPlatformTerminalBackend (Issue #161 bridge)', async () => {
    const { factory, instances } = createFakeTerminalFactory()
    const platform = makePlatform()
    const card = new TerminalCard(
      { platform, notify: vi.fn() },
      { path: null },
      { createTerminal: factory },
    )
    const host = document.createElement('div')
    document.body.appendChild(host)
    card.mount(host)
    await flushMicrotasks()

    const sid = card.getSessionId()
    expect(sid).toBeTruthy()
    instances[0].emitInput('echo wired\r')
    await flushMicrotasks()
    const written = instances[0].writes
      .map((chunk) => (typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)))
      .join('')
    expect(written).toContain('echo wired')

    card.dispose()
  })

  it('supports SSH session mode with badge, disconnect reconnect banner, active close confirmation, and zero restart persistence (ADR 0018, Issue #195)', async () => {
    const fakeBackend = createFakeBackend()
    fakeBackend.foregroundStatus = { hasForegroundProcess: true, processName: 'ssh' }
    const confirmDialog = vi.fn(async (_opts: { message: string }) => false)
    const { factory } = createFakeTerminalFactory()

    const card = new TerminalCard(
      { platform: makePlatform(), notify: vi.fn() },
      { path: null, sshTarget: { kind: 'alias', alias: 'prod-web' } },
      { backend: fakeBackend.backend, confirmDialog, createTerminal: factory },
    )
    expect(card.sessionKind()).toBe('ssh')
    expect(card.sshTargetLabel()).toBe('prod-web')
    expect(card.title()).toBe('prod-web')

    const host = document.createElement('div')
    document.body.appendChild(host)
    card.mount(host)
    await flushMicrotasks()

    expect(fakeBackend.spawnSshCalls).toHaveLength(1)
    expect(fakeBackend.spawnCalls).toHaveLength(0)
    expect(host.querySelector('.wb-terminal')?.getAttribute('data-session-kind')).toBe('ssh')
    // Redundant internal `.wb-terminal-sshbar` removed (Issue #301); SSH status lives in the unified bottom bar.
    expect(host.querySelector('.wb-terminal-sshbar')).toBeNull()

    const bottomBar = document.createElement('div')
    document.body.appendChild(bottomBar)
    const unmountBar = card.mountBottomBar(bottomBar)
    expect(bottomBar.querySelector('.wb-term-status-dot')?.getAttribute('data-state')).toBe(
      'running',
    )
    expect(bottomBar.querySelector('.wb-term-status-text')?.textContent).toContain('prod-web')

    // Active SSH close prompts confirmation dialog with remote target name.
    expect(await card.confirmClose()).toBe(false)
    expect(confirmDialog).toHaveBeenCalledTimes(1)
    expect(confirmDialog.mock.calls[0][0].message).toContain('prod-web')

    // Disconnect shows SSH disconnected banner + Reconnect button, updates bottom bar dot, and closes silently once exited.
    fakeBackend.emit('ssh-1', { type: 'exit', exitCode: 255 })
    expect(card.isExited()).toBe(true)
    expect(host.querySelector('.wb-terminal')?.getAttribute('data-exited')).toBe('true')
    const exitBar = host.querySelector('.wb-terminal-exitbar') as HTMLElement
    expect(exitBar.hidden).toBe(false)
    expect(exitBar.textContent).toContain('255')
    expect(bottomBar.querySelector('.wb-term-status-dot')?.getAttribute('data-state')).toBe(
      'exited',
    )
    expect(bottomBar.querySelector('.wb-term-status-text')?.textContent).toContain('255')
    expect(await card.confirmClose()).toBe(true)

    // Clicking Reconnect calls backend.spawnSsh again with the same target.
    const reconnectBtn = host.querySelector('[data-terminal-action="restart"]') as HTMLButtonElement
    reconnectBtn.click()
    await flushMicrotasks()
    expect(fakeBackend.spawnSshCalls).toHaveLength(2)
    expect(card.isExited()).toBe(false)
    expect(card.getSessionId()).toBe('ssh-2')
    expect(bottomBar.querySelector('.wb-term-status-dot')?.getAttribute('data-state')).toBe(
      'running',
    )
    unmountBar()
    bottomBar.remove()

    // Never persisted to session.json on app restart.
    resetModulesForTests()
    registerModule({
      id: 'terminal',
      definition: terminalModuleDefinition({
        backend: fakeBackend.backend,
        createTerminal: factory,
      }),
    })
    const manager = new CardManager({ platform: makePlatform(), notify: vi.fn() })
    await manager.openKind('terminal', { sshTarget: { kind: 'alias', alias: 'prod-web' } })
    const captured = captureSession(manager, { x: 0, y: 0, w: 1200, h: 800 })
    expect(Object.keys(captured.cards)).toHaveLength(0)

    card.dispose()
    for (const c of manager.cards) c.dispose()
  })

  it('mounts unified bottom bar with live status, Clear button, and 3-tone hot switcher with zero PTY rebuild (Issue #301)', async () => {
    document.documentElement.dataset.palette = 'pure'
    document.documentElement.dataset.theme = 'light'
    delete document.documentElement.dataset.termTone
    __setSettingsForTest({
      theme: 'light',
      'theme.palette': 'pure',
      'terminal.surfaceTone': 'default',
    })

    const fakeBackend = createFakeBackend()
    const { factory, instances } = createFakeTerminalFactory()
    const fitSpy = vi.fn()
    const card = new TerminalCard(
      { platform: makePlatform(), notify: vi.fn() },
      { path: null },
      {
        backend: fakeBackend.backend,
        createTerminal: (opts) => {
          const created = factory!(opts)
          created.fitAddon.fit = fitSpy
          return created
        },
      },
    )

    const host = document.createElement('div')
    document.body.appendChild(host)
    card.mount(host)
    // Simulate non-zero viewport dimensions so fitNow invokes fitAddon.fit().
    const viewport = host.querySelector('.wb-terminal-viewport') as HTMLElement
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 640 })
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 360 })

    const bottomBar = document.createElement('div')
    document.body.appendChild(bottomBar)
    const unmountBar = card.mountBottomBar(bottomBar)
    await flushMicrotasks()

    // Left status displays running dot + detected shell basename (`zsh`).
    expect(bottomBar.querySelector('.wb-term-status-dot')?.getAttribute('data-state')).toBe(
      'running',
    )
    expect(bottomBar.querySelector('.wb-term-status-text')?.textContent).toContain('zsh')
    expect(host.querySelector('.wb-terminal-sel-divider')).not.toBeNull()

    // Right Clear button clears xterm without respawning PTY.
    const clearBtn = bottomBar.querySelector('[data-terminal-action="clear"]') as HTMLButtonElement
    clearBtn.click()
    expect(instances[0].clearedCount).toBe(1)
    expect(fakeBackend.spawnCalls).toHaveLength(1)

    // 3-dot radiogroup defaults to `default` (Pure White #ffffff).
    const dots = Array.from(
      bottomBar.querySelectorAll<HTMLButtonElement>('.wb-term-tone-dot[role="radio"]'),
    )
    expect(dots.map((d) => d.dataset.tone)).toEqual(['default', 'mist', 'slate'])
    expect(dots[0].getAttribute('aria-checked')).toBe('true')
    expect(instances[0].term.options.theme?.background).toBe('#ffffff')

    // Click Deep Slate dot -> hot-swaps xterm theme to #1e212b, updates root data-term-tone,
    // triggers fitAddon.fit(), and does NOT respawn, kill, or clear the running PTY.
    fitSpy.mockClear()
    const origRaf = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0)
      return 1
    }) as typeof requestAnimationFrame
    try {
      dots[2].click()
      await flushMicrotasks()
      expect(document.documentElement.dataset.termTone).toBe('slate')
      expect(host.querySelector('.wb-terminal')?.getAttribute('data-term-tone')).toBe('slate')
      expect(dots[2].getAttribute('aria-checked')).toBe('true')
      expect(dots[0].getAttribute('aria-checked')).toBe('false')
      expect(instances[0].term.options.theme?.background).toBe('#1e212b')
      expect(instances[0].term.options.theme?.foreground).toBe('#e3e7f0')
      expect(fitSpy).toHaveBeenCalled()
      expect(fakeBackend.spawnCalls).toHaveLength(1)
      expect(fakeBackend.killCalls).toEqual([])
      expect(instances[0].clearedCount).toBe(1)

      // Keyboard ArrowRight wraps slate -> default; ArrowRight again selects mist (#f7f8fa).
      dots[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      await flushMicrotasks()
      expect(dots[0].getAttribute('aria-checked')).toBe('true')
      expect(instances[0].term.options.theme?.background).toBe('#ffffff')

      dots[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      await flushMicrotasks()
      expect(dots[1].getAttribute('aria-checked')).toBe('true')
      expect(instances[0].term.options.theme?.background).toBe('#f7f8fa')

      // ArrowLeft moves mist -> default.
      dots[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
      await flushMicrotasks()
      expect(dots[0].getAttribute('aria-checked')).toBe('true')
    } finally {
      globalThis.requestAnimationFrame = origRaf
      unmountBar()
      bottomBar.remove()
      delete document.documentElement.dataset.termTone
      card.dispose()
    }
  })

  it('wires titlebar soft C1 "Diagnose Recent Error" button, right-click context menu, SSH metadata, and agent.diagnoseTerminal command (Issue #339)', async () => {
    resetAgentHandoffForTest()
    resetCodexStoreForTest()
    resetAntigravityStoreForTest()
    __setSettingsForTest({ 'agent.defaultTarget': 'codex' })
    setUi({
      workspaceRoot: '/ws',
      sidebarOpen: false,
      sidebarPanel: 'home',
      rightSidebarOpen: false,
      rightSidebarPanel: null,
      sidebarRailOrder: ['home', 'search', 'sessions', 'git', 'agent'],
      rightRailOrder: [],
      activeAgentEngine: 'antigravity',
      notifications: [],
      toast: null,
    })

    const fakeBackend = createFakeBackend()
    const { factory, instances } = createFakeTerminalFactory()
    const notify = vi.fn()
    const insertIntoLastMarkdownCard = vi.fn(() => true)
    const platform = makePlatform({
      writeClipboardText: vi.fn(async () => true),
      readClipboardText: vi.fn(async () => 'cargo check'),
    })

    const card = new TerminalCard(
      { platform, notify, insertIntoLastMarkdownCard },
      { path: null, cwd: '/ws/app/src-tauri' },
      { backend: fakeBackend.backend, createTerminal: factory },
    )
    const host = document.createElement('div')
    const titleSlot = document.createElement('div')
    document.body.append(host, titleSlot)
    card.mount(host)
    const unmountTitle = card.mountTitleBarActions(titleSlot)
    await flushMicrotasks()

    // 1. Empty buffer guard: clicking titlebar button notifies gently and does NOT wake Agent.
    const diagnoseBtn = titleSlot.querySelector(
      '[data-terminal-action="diagnose-error"]',
    ) as HTMLButtonElement
    expect(diagnoseBtn).not.toBeNull()
    expect(diagnoseBtn.classList.contains('wb-term-diagnose-btn')).toBe(true)
    diagnoseBtn.click()
    await flushMicrotasks()
    expect(notify).toHaveBeenCalledWith('info', expect.any(String))
    expect(getUi().sidebarOpen).toBe(false)

    // 2. Populated buffer (no selection) -> titlebar button sends cleaned tail + cwd to Codex.
    instances[0].bufferLines = [
      '\x1b[31merror[E0599]\x1b[0m: no method named `foo` found',
      '  --> src/git/mod.rs:48:10',
      '',
    ]
    diagnoseBtn.click()
    await flushMicrotasks()
    expect(getUi().sidebarOpen).toBe(true)
    expect(getUi().sidebarPanel).toBe('agent')
    expect(getUi().activeAgentEngine).toBe('codex')
    expect(getCodexState().composerDraft).toContain('Terminal · zsh · app/src-tauri')
    expect(getCodexState().composerDraft).toContain('error[E0599]: no method named `foo` found')
    expect(getCodexState().composerDraft).not.toContain('\x1b[')

    // 3. Context menu with NO selection: copy / insert / diagnose-selection disabled; paste & diagnose-recent enabled.
    const viewport = host.querySelector('.wb-terminal-viewport') as HTMLElement
    viewport.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 90 }),
    )
    const menuEmpty = document.body.querySelector('.wb-ftmenu.wb-term-ctx-menu') as HTMLElement
    expect(menuEmpty).not.toBeNull()
    expect(
      (menuEmpty.querySelector('[data-terminal-menu-action="copy"]') as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(
      (
        menuEmpty.querySelector(
          '[data-terminal-menu-action="insert-markdown"]',
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true)
    expect(
      (
        menuEmpty.querySelector(
          '[data-terminal-menu-action="diagnose-selection"]',
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true)
    expect(
      (menuEmpty.querySelector('[data-terminal-menu-action="paste"]') as HTMLButtonElement)
        .disabled,
    ).toBe(false)
    expect(
      (
        menuEmpty.querySelector(
          '[data-terminal-menu-action="diagnose-recent"]',
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(false)

    // Keyboard navigation & Escape close on menu element.
    menuEmpty.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    menuEmpty.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(document.body.querySelector('.wb-term-ctx-menu')).toBeNull()

    // 4. Context menu WITH non-empty selection -> "Send to Agent to Troubleshoot" enabled and sends selected snippet.
    __setSettingsForTest({ 'agent.defaultTarget': 'antigravity' })
    instances[0].selection = '\x1b[31mpanic: index out of bounds\x1b[0m'
    viewport.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: 160,
        clientY: 140,
      }),
    )
    const menuSel = document.body.querySelector('.wb-ftmenu.wb-term-ctx-menu') as HTMLElement
    expect(menuSel).not.toBeNull()
    const sendSelBtn = menuSel.querySelector(
      '[data-terminal-menu-action="diagnose-selection"]',
    ) as HTMLButtonElement
    expect(sendSelBtn.disabled).toBe(false)
    sendSelBtn.click()
    await flushMicrotasks()
    expect(document.body.querySelector('.wb-term-ctx-menu')).toBeNull()
    expect(getUi().sidebarPanel).toBe('agent')
    expect(getUi().activeAgentEngine).toBe('antigravity')
    expect(getAntigravityState().composerDraft).toContain('Terminal · zsh · app/src-tauri')
    expect(getAntigravityState().composerDraft).toContain('panic: index out of bounds')
    expect(getAntigravityState().composerDraft).not.toContain('error[E0599]')

    // 5. Existing Copy / Insert to Markdown menu actions remain unaffected.
    viewport.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: 100,
        clientY: 100,
      }),
    )
    const insertBtn = document.body.querySelector(
      '[data-terminal-menu-action="insert-markdown"]',
    ) as HTMLButtonElement
    insertBtn.click()
    expect(insertIntoLastMarkdownCard).toHaveBeenCalledTimes(1)

    // 6. ADR 0002 command `agent.diagnoseTerminal` runs via terminalCommands() with zero xterm import.
    const commandsSrc = readFileSync(resolve(__dirname, './commands.ts'), 'utf8')
    expect(commandsSrc).not.toMatch(/from\s+['"]\.\/card['"]|from\s+['"]@xterm\/xterm['"]/)
    const { commands } = terminalCommands()
    const diagnoseCmd = commands.find((c) => c.id === 'agent.diagnoseTerminal')
    expect(diagnoseCmd).toBeDefined()
    expect(diagnoseCmd?.scope).toBe('card:terminal')
    expect(diagnoseCmd?.palette).toBe(true)
    const spy = vi.spyOn(card, 'diagnoseRecentError')
    expect(diagnoseCmd?.run({ editor: null, card })).toBe(true)
    expect(spy).toHaveBeenCalledTimes(1)

    // 7. SSH terminal attaches SSH host metadata instead of local /tmp cwd.
    const sshCard = new TerminalCard(
      { platform, notify },
      { path: null, sshTarget: { kind: 'alias', alias: 'prod-web' } },
      { backend: fakeBackend.backend, createTerminal: factory },
    )
    const sshHost = document.createElement('div')
    document.body.appendChild(sshHost)
    sshCard.mount(sshHost)
    await flushMicrotasks()
    instances[1].bufferLines = ['nginx: [emerg] bind() to 0.0.0.0:80 failed']
    expect(await sshCard.diagnoseRecentError()).toBe(true)
    expect(getAntigravityState().composerDraft).toContain('SSH · prod-web')
    expect(getAntigravityState().composerDraft).not.toContain('/tmp')

    unmountTitle()
    card.dispose()
    sshCard.dispose()
    resetAgentHandoffForTest()
    resetCodexStoreForTest()
    resetAntigravityStoreForTest()
  })
})
