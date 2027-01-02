// @vitest-environment jsdom
// Component & integration tests for AntigravityPanel & Sidebar rail badge
// (ADR 0025, Issue #332).

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { browserPlatform } from '../platform/browser'
import type { AntigravityEvent, Platform } from '../platform/types'
import { AntigravityPanel } from './AntigravityPanel'
import { getAntigravityState, resetAntigravityStoreForTest } from './antigravityStore'
import { Sidebar } from './Sidebar'
import { createTreeModel } from './fileTree'
import { getUi, setUi } from './uiStore'
import type { CardManager } from './cardManager'
import type { WorkspaceController } from './workspaceController'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function createHarness(opts: { available?: boolean } = {}) {
  const listeners = new Set<(ev: AntigravityEvent) => void>()
  const emit = (ev: AntigravityEvent) => {
    for (const l of listeners) l(ev)
  }

  const openKind = vi.fn(async () => null)
  const writeClipboardText = vi.fn(async () => true)
  const antigravityProbe = vi.fn(async () => ({
    available: opts.available ?? true,
    binaryPath: opts.available === false ? null : '/Users/dev/.local/bin/agy',
    version: opts.available === false ? null : '1.6.1',
    authenticated: opts.available ?? true,
    installHint: 'npm install -g @google/antigravity-cli || brew install antigravity-cli',
  }))
  const antigravityConnect = vi.fn(
    async (
      workspaceRoot: string,
    ): Promise<import('../platform/types').AntigravityConnectResult> => ({
      connected: true,
      workspaceRoot,
      protocolVersion: 1,
      agentName: 'Antigravity ACP Server',
      agentVersion: '1.6.1',
      sandboxEnabled: true,
      sessionId: 'sess-1',
      sessions: [
        { sessionId: 'sess-1', title: 'Drafting ADR 0025', cwd: workspaceRoot, updatedAt: null },
      ],
      availableModels: [{ id: 'gemini-3-pro', name: 'Gemini 3 Pro', description: null }],
      currentModelId: 'gemini-3-pro',
    }),
  )
  const antigravitySessionNew = vi.fn(async (workspaceRoot: string) => ({
    sessionId: 'sess-2',
    title: 'Fresh Session',
    cwd: workspaceRoot,
    updatedAt: null,
  }))
  const antigravityPromptStart = vi.fn(async (_ws: string, sessionId: string) => ({
    turnId: 'turn-1',
    sessionId,
  }))
  const antigravityRespondPermission = vi.fn(async () => {})
  const antigravityDisconnect = vi.fn(async () => {})

  const plat: Platform = {
    ...browserPlatform,
    writeClipboardText,
    antigravityProbe,
    antigravityConnect,
    antigravityDisconnect,
    antigravitySessionNew,
    antigravityPromptStart,
    antigravityRespondPermission,
    onAntigravityEvent: (cb) => {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    },
  }

  const fakeMarkdownCard = {
    kind: 'markdown',
    path: () => '/ws/docs/spec.md',
    title: () => 'spec.md',
    dirty: () => false,
    activeEditor: () => ({
      state: {
        selection: { main: { from: 10, to: 42 } },
        doc: {
          lineAt: (pos: number) => ({ number: pos === 10 ? 3 : 8 }),
        },
      },
    }),
  }

  const manager = {
    focused: fakeMarkdownCard,
    lastMarkdownCard: fakeMarkdownCard,
    cards: [fakeMarkdownCard],
    openKind,
    onChange: () => () => {},
    onCardEvent: () => () => {},
  } as unknown as CardManager

  const controller = {
    tree: createTreeModel(async () => [], '/ws'),
    openFolder: vi.fn(async () => {}),
  } as unknown as WorkspaceController

  return {
    plat,
    emit,
    manager,
    controller,
    openKind,
    writeClipboardText,
    antigravityProbe,
    antigravityConnect,
    antigravitySessionNew,
    antigravityPromptStart,
    antigravityRespondPermission,
  }
}

describe('AntigravityPanel (ADR 0025, Issue #332)', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    resetAntigravityStoreForTest()
    host = document.createElement('div')
    document.body.appendChild(host)
    setUi({
      workspaceRoot: '/ws',
      sidebarOpen: true,
      sidebarPanel: 'agent',
      activeAgentEngine: 'antigravity',
      sidebarRailOrder: ['home', 'search', 'sessions', 'git', 'agent'],
      rightRailOrder: [],
    })
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    host.remove()
    resetAntigravityStoreForTest()
  })

  it('renders Empty State C install guide when agy is not detected and copies command', async () => {
    const h = createHarness({ available: false })
    const onNewTerminal = vi.fn()
    root = createRoot(host)

    await act(async () => {
      root!.render(
        <AntigravityPanel
          controller={h.controller}
          manager={h.manager}
          onNewTerminal={onNewTerminal}
          plat={h.plat}
        />,
      )
    })

    expect(host.querySelector('[data-testid="agy-empty-cold-start"]')).not.toBeNull()
    expect(host.querySelector('.wb-agent-empty')).not.toBeNull()
    expect(host.querySelector('.wb-agent-empty-badge')).not.toBeNull()
    expect(host.querySelector('.wb-agent-action-row')).not.toBeNull()
    const copyBtn = host.querySelector<HTMLButtonElement>('[data-testid="agy-copy-install-btn"]')
    expect(copyBtn).not.toBeNull()

    await act(async () => {
      copyBtn!.click()
    })
    expect(h.writeClipboardText).toHaveBeenCalledWith(
      'npm install -g @google/antigravity-cli || brew install antigravity-cli',
    )

    const termBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="agy-install-terminal-btn"]',
    )
    await act(async () => {
      termBtn!.click()
    })
    expect(onNewTerminal).toHaveBeenCalledTimes(1)
  })

  it('connects, attaches @ Current Doc with line range, guards IME, renders safe Markdown, opens Git Diff, and resolves permissions', async () => {
    const h = createHarness({ available: true })
    root = createRoot(host)

    await act(async () => {
      root!.render(<AntigravityPanel controller={h.controller} manager={h.manager} plat={h.plat} />)
    })

    // Auto-probe -> auto-connect enters connected stream directly without manual click (Issue #347).
    expect(h.antigravityConnect).toHaveBeenCalledWith('/ws')
    expect(host.querySelector('.wb-agent-stream')).not.toBeNull()
    expect(host.querySelector('.wb-agent-stream-empty')).not.toBeNull()
    expect(host.querySelector('.wb-agent-composer-card')).not.toBeNull()
    expect(host.querySelector('.wb-agent-select')).not.toBeNull()
    expect(host.querySelector('.wb-agent-send-btn')).not.toBeNull()
    expect(host.querySelector('[data-testid="agy-model-select"]')?.textContent).toContain(
      'Gemini 3 Pro',
    )
    // Redundant bottom static sandbox pill is removed in unified composer (Issue #358).
    expect(host.querySelector('[data-testid="agy-sandbox-pill"]')).toBeNull()

    // Attach @ Current Doc -> should pick up relative path + CM6 selection lines L3-L8
    const attachBtn = host.querySelector<HTMLButtonElement>('[data-testid="agy-attach-doc-btn"]')!
    await act(async () => {
      attachBtn.click()
    })
    const chip = host.querySelector('[data-testid="agy-attachment-chip"]')
    expect(chip?.textContent).toContain('@spec.md · L3-L8')

    // Type prompt and verify IME composition blocks Cmd+Enter send
    const input = host.querySelector<HTMLTextAreaElement>('[data-testid="agy-prompt-input"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      setter?.call(input, 'Polish this section')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      input.dispatchEvent(new Event('compositionstart', { bubbles: true }))
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }),
      )
    })
    expect(h.antigravityPromptStart).not.toHaveBeenCalled()

    // End IME composition and click Send
    await act(async () => {
      input.dispatchEvent(new Event('compositionend', { bubbles: true }))
    })
    const sendBtn = host.querySelector<HTMLButtonElement>('[data-testid="agy-send-btn"]')!
    await act(async () => {
      sendBtn.click()
    })
    expect(h.antigravityPromptStart).toHaveBeenCalledWith('/ws', 'sess-1', 'Polish this section', [
      { relPath: 'docs/spec.md', startLine: 3, endLine: 8 },
    ])

    // Stream tool call, XSS-containing Markdown, changed file, and permission card
    await act(async () => {
      h.emit({
        type: 'toolCall',
        sessionId: 'sess-1',
        turnId: 'turn-1',
        toolCallId: 'tc-1',
        title: 'Edit docs/spec.md',
        kind: 'edit',
        status: 'completed',
        input: 'patch L3-L8',
        output: 'ok',
        locations: ['docs/spec.md'],
      })
      h.emit({
        type: 'assistantDelta',
        sessionId: 'sess-1',
        turnId: 'turn-1',
        delta:
          '## Summary\n\nUpdated `docs/spec.md` with <script>alert(1)</script> and [evil](javascript:alert(1)) plus [docs](https://example.com).',
      })
      h.emit({
        type: 'fileChanged',
        sessionId: 'sess-1',
        turnId: 'turn-1',
        relPath: 'docs/spec.md',
        status: 'M',
      })
      h.emit({
        type: 'permissionRequest',
        requestId: 'perm-1',
        sessionId: 'sess-1',
        turnId: 'turn-1',
        toolCallId: 'tc-2',
        title: 'Run npm test',
        kind: 'execute',
        detail: 'npm test',
        locations: [],
        options: [
          { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'allow_always', name: 'Allow always', kind: 'allow_always' },
          { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
        ],
      })
    })

    // Unified conversation stream structure & zero redundant uppercase Antigravity eyebrow
    expect(host.querySelector('.wb-agent-user-card')).not.toBeNull()
    expect(host.querySelector('.wb-agent-assistant-block')).not.toBeNull()
    expect(host.querySelector('.wb-agent-tool-group')).not.toBeNull()
    expect(host.querySelector('.wb-agent-changed-files')).not.toBeNull()
    expect(host.querySelector('.wb-agy-eyebrow')).toBeNull()

    // XSS safety: zero <script> elements and zero javascript: hrefs
    expect(host.querySelectorAll('script')).toHaveLength(0)
    const anchors = Array.from(host.querySelectorAll<HTMLAnchorElement>('a'))
    expect(anchors.every((a) => a.href.startsWith('https://'))).toBe(true)

    // Tool strip collapses/expands cleanly
    const toolHeader = host.querySelector<HTMLButtonElement>(
      '[data-testid="agy-tool-strip"] button',
    )!
    expect(toolHeader.getAttribute('aria-expanded')).toBe('false')
    await act(async () => {
      toolHeader.click()
    })
    expect(toolHeader.getAttribute('aria-expanded')).toBe('true')
    expect(host.textContent).toContain('patch L3-L8')

    // Changed file pill opens Git Split Diff card
    const diffPill = host.querySelector<HTMLButtonElement>('[data-testid="agy-file-diff-pill"]')!
    await act(async () => {
      diffPill.click()
    })
    expect(h.openKind).toHaveBeenCalledWith('git-diff', {
      path: null,
      gitDiffTarget: { workspaceRoot: '/ws', relPath: 'docs/spec.md', staged: false },
    })

    // Permission approval card resolves cleanly
    const allowOnceBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="agy-perm-allow-once"]',
    )!
    await act(async () => {
      allowOnceBtn.click()
    })
    expect(h.antigravityRespondPermission).toHaveBeenCalledWith('perm-1', 'allow_once')
    expect(host.querySelector('[data-testid="agy-permission-card"]')).toBeNull()
  })

  it('keeps background streaming and Sidebar amber badge alive while panel is unmounted (tab switched away)', async () => {
    const h = createHarness({ available: true })
    root = createRoot(host)

    // Mount AntigravityPanel directly with mock platform -> auto-connects, then start a prompt
    await act(async () => {
      root!.render(<AntigravityPanel controller={h.controller} manager={h.manager} plat={h.plat} />)
    })
    const input = host.querySelector<HTMLTextAreaElement>('[data-testid="agy-prompt-input"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      setter?.call(input, 'Background task')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="agy-send-btn"]')!.click()
    })

    // Switch sidebar to 'home' so AntigravityPanel unmounts, mount Sidebar instead
    await act(async () => {
      setUi({ sidebarPanel: 'home' })
      root!.render(<Sidebar controller={h.controller} manager={h.manager} />)
    })
    expect(host.querySelector('[data-testid="antigravity-panel"]')).toBeNull()

    // While unmounted, stream delta + permissionRequest -> Sidebar amber rail badge MUST appear!
    await act(async () => {
      h.emit({
        type: 'assistantDelta',
        sessionId: 'sess-1',
        turnId: 'turn-1',
        delta: 'Streamed in background',
      })
      h.emit({
        type: 'permissionRequest',
        requestId: 'perm-bg',
        sessionId: 'sess-1',
        turnId: 'turn-1',
        toolCallId: 'tc-bg',
        title: 'Background edit approval',
        kind: 'edit',
        detail: null,
        locations: ['docs/spec.md'],
        options: [],
      })
    })
    const railBadge = host.querySelector('[data-testid="agent-rail-badge"]')
    expect(railBadge).not.toBeNull()
    expect(railBadge?.getAttribute('data-count')).toBe('1')

    // Complete turn while unmounted, then re-mount panel -> full text & NOT stuck streaming
    await act(async () => {
      h.emit({
        type: 'turnCompleted',
        sessionId: 'sess-1',
        turnId: 'turn-1',
        stopReason: 'end_turn',
      })
    })
    await act(async () => {
      setUi({ sidebarPanel: 'agent', activeAgentEngine: 'antigravity' })
      root!.render(<AntigravityPanel controller={h.controller} manager={h.manager} plat={h.plat} />)
    })
    expect(getUi().sidebarPanel).toBe('agent')
    expect(host.textContent).toContain('Streamed in background')
    expect(host.querySelector('[data-testid="agy-streaming"]')).toBeNull()
  })

  it('shows gentle auto-connecting state, enters stream on mount, stops after single failure, and honors manual disconnect vs workspace switch (Issue #347)', async () => {
    // 1. In-flight auto-connect displays gentle status card, then transitions straight to connected stream.
    let resolveConnect!: () => void
    const h = createHarness({ available: true })
    h.antigravityConnect.mockImplementationOnce(
      (ws: string) =>
        new Promise((resolve) => {
          resolveConnect = () =>
            resolve({
              connected: true,
              workspaceRoot: ws,
              protocolVersion: 1,
              agentName: 'Antigravity ACP Server',
              agentVersion: '1.6.1',
              sandboxEnabled: true,
              sessionId: 'sess-auto',
              sessions: [
                { sessionId: 'sess-auto', title: 'Auto Session', cwd: ws, updatedAt: null },
              ],
              availableModels: [{ id: 'gemini-3-pro', name: 'Gemini 3 Pro', description: null }],
              currentModelId: 'gemini-3-pro',
            })
        }),
    )

    root = createRoot(host)
    await act(async () => {
      root!.render(<AntigravityPanel controller={h.controller} manager={h.manager} plat={h.plat} />)
      await Promise.resolve()
    })
    expect(host.querySelector('[data-testid="agy-auto-connecting"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="agy-connect-btn"]')).toBeNull()

    await act(async () => {
      resolveConnect()
      await Promise.resolve()
    })
    expect(host.querySelector('[data-testid="agy-message-stream"]')).not.toBeNull()
    expect(h.antigravityConnect).toHaveBeenCalledTimes(1)

    // 2. Manual disconnect sets manualDisconnect = true; unmount + remount MUST NOT auto-reconnect.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="agy-disconnect-btn"]')!.click()
    })
    expect(getAntigravityState().manualDisconnect).toBe(true)
    expect(host.querySelector('[data-testid="agy-connect-btn"]')).not.toBeNull()

    await act(async () => {
      root!.unmount()
      root = createRoot(host)
      root.render(<AntigravityPanel controller={h.controller} manager={h.manager} plat={h.plat} />)
    })
    expect(h.antigravityConnect).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-testid="agy-empty-cold-start"]')).not.toBeNull()

    // 3. Switching workspace resets flags and auto-connects the new workspace.
    await act(async () => {
      setUi({ workspaceRoot: '/ws-next' })
      await Promise.resolve()
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(h.antigravityConnect).toHaveBeenCalledTimes(2)
    expect(h.antigravityConnect).toHaveBeenLastCalledWith('/ws-next')
    expect(host.querySelector('[data-testid="agy-message-stream"]')).not.toBeNull()

    // 4. Connection failure attempts only once; unmount + remount MUST NOT loop.
    resetAntigravityStoreForTest()
    setUi({ workspaceRoot: '/ws-fail' })
    const failH = createHarness({ available: true })
    failH.antigravityConnect.mockRejectedValue(new Error('auth required: agy login'))
    await act(async () => {
      root!.unmount()
      root = createRoot(host)
      root.render(
        <AntigravityPanel
          controller={failH.controller}
          manager={failH.manager}
          plat={failH.plat}
        />,
      )
    })
    expect(failH.antigravityConnect).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-testid="agy-connection-error"]')).not.toBeNull()

    await act(async () => {
      root!.unmount()
      root = createRoot(host)
      root.render(
        <AntigravityPanel
          controller={failH.controller}
          manager={failH.manager}
          plat={failH.plat}
        />,
      )
    })
    expect(failH.antigravityConnect).toHaveBeenCalledTimes(1)
  })

  it('supports Thinking default-collapsed/expand, dynamic model & mode selectors with empty fallback, and session load recovery (Issue #358)', async () => {
    const h = createHarness({ available: true })
    const antigravitySessionLoad = vi.fn(async (workspaceRoot: string, sessionId: string) => ({
      sessionId,
      title: 'Restored History',
      cwd: workspaceRoot,
      availableModels: [
        { id: 'gemini-3-pro', name: 'Gemini 3 Pro', description: null },
        { id: 'gemini-3-flash', name: 'Gemini 3 Flash', description: null },
      ],
      currentModelId: 'gemini-3-flash',
      availableModes: [
        { id: 'code', name: 'Code', description: null },
        { id: 'plan', name: 'Plan', description: null },
      ],
      currentModeId: 'plan',
      messages: [
        { role: 'user', text: 'Previous question' },
        { role: 'assistant', text: 'Previous answer', thinking: 'Analyzed spec first' },
      ],
    }))
    const antigravitySetConfig = vi.fn(async () => {})
    h.antigravityConnect.mockResolvedValueOnce({
      connected: true,
      workspaceRoot: '/ws',
      protocolVersion: 1,
      agentName: 'Antigravity ACP Server',
      agentVersion: '2.0.0',
      sandboxEnabled: true,
      sessionId: 'sess-1',
      sessions: [
        { sessionId: 'sess-1', title: 'Fresh Session', cwd: '/ws', updatedAt: null },
        { sessionId: 'sess-old', title: 'Restored History', cwd: '/ws', updatedAt: null },
      ],
      availableModels: [],
      currentModelId: null,
      availableModes: [],
      currentModeId: null,
    })
    const plat: Platform = {
      ...h.plat,
      antigravitySessionLoad,
      antigravitySetConfig,
    }

    root = createRoot(host)
    await act(async () => {
      root!.render(<AntigravityPanel controller={h.controller} manager={h.manager} plat={plat} />)
    })

    // 1. Empty models/modes degrades gracefully: read-only default pill & hidden mode select (zero hardcoded models!)
    expect(host.querySelector('[data-testid="agy-model-select"]')).toBeNull()
    expect(host.querySelector('[data-testid="agy-model-pill"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="agy-mode-select"]')).toBeNull()

    // 2. Switching to historical session triggers antigravitySessionLoad and restores messages + models + modes
    act(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="agy-session-selector"]')!.click()
    })
    const oldSessionBtn = Array.from(
      host.querySelectorAll<HTMLButtonElement>('[data-testid="agy-session-menu"] button'),
    ).find((b) => b.textContent?.includes('Restored History'))
    expect(oldSessionBtn).toBeTruthy()
    await act(async () => {
      oldSessionBtn!.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(antigravitySessionLoad).toHaveBeenCalledWith('/ws', 'sess-old')
    expect(host.textContent).toContain('Previous question')
    expect(host.textContent).toContain('Previous answer')

    // 3. Thinking block starts collapsed by default and expands on click
    expect(host.querySelector('[data-testid="agent-thinking-block"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="agent-thinking-body"]')).toBeNull()
    act(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="agent-thinking-toggle"]')!.click()
    })
    expect(host.querySelector('[data-testid="agent-thinking-body"]')?.textContent).toContain(
      'Analyzed spec first',
    )

    // 4. Dynamic model & mode selectors appear from session/load response and persist via setConfig
    const modelSelect = host.querySelector<HTMLSelectElement>('[data-testid="agy-model-select"]')!
    const modeSelect = host.querySelector<HTMLSelectElement>('[data-testid="agy-mode-select"]')!
    expect(modelSelect.value).toBe('gemini-3-flash')
    expect(modeSelect.value).toBe('plan')

    await act(async () => {
      modelSelect.value = 'gemini-3-pro'
      modelSelect.dispatchEvent(new Event('change', { bubbles: true }))
      modeSelect.value = 'code'
      modeSelect.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
    })
    expect(antigravitySetConfig).toHaveBeenCalledWith('/ws', 'sess-old', {
      modelId: 'gemini-3-pro',
    })
    expect(antigravitySetConfig).toHaveBeenCalledWith('/ws', 'sess-old', {
      modeId: 'code',
    })
  })
})
