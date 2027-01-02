// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EditorState } from '@codemirror/state'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import {
  browserPlatform,
  clearBrowserMockCodex,
  clearBrowserMockGitRepos,
  emitBrowserMockCodexEvent,
  getBrowserMockCodexCalls,
  seedBrowserMockCodex,
  seedBrowserMockGitRepo,
} from '../platform/browser'
import type { CodexConnectionInfo, Platform } from '../platform/types'
import type { CardManager } from './cardManager'
import { CodexPanel } from './CodexPanel'
import { getCodexState, resetCodexStoreForTest } from './codexStore'
import { refreshGitStatus } from './gitStore'
import { setUi } from './uiStore'

describe('CodexPanel UI — Scheme 1 Swiss Editorial + Empty State C (ADR 0024, Issue #324)', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    clearBrowserMockCodex()
    clearBrowserMockGitRepos()
    resetCodexStoreForTest()
    setUi({ workspaceRoot: '/ws' })
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    host.remove()
    resetCodexStoreForTest()
    clearBrowserMockCodex()
    clearBrowserMockGitRepos()
  })

  function makeFakeManager(opts?: {
    docPath?: string
    docText?: string
    selFrom?: number
    selTo?: number
  }) {
    const openKind = vi.fn(async () => {})
    const open = vi.fn(async () => {})
    const docText = opts?.docText ?? '# 架构设计\n第二行\n第三行\n第四行'
    const state = EditorState.create({
      doc: docText,
      selection:
        opts?.selFrom !== undefined && opts?.selTo !== undefined
          ? { anchor: opts.selFrom, head: opts.selTo }
          : undefined,
    })
    const mdCard = {
      kind: 'markdown',
      path: () => opts?.docPath ?? '/ws/docs/架构设计.md',
      title: () => '架构设计.md',
      view: { state },
    }
    const manager = {
      focused: mdCard,
      lastMarkdownCard: mdCard,
      openKind,
      open,
    } as unknown as CardManager
    return { manager, openKind, open }
  }

  it('renders Empty State C with allowlisted one-click installer, method toggle, live logs, cancel, and fallback when CLI is missing', async () => {
    seedBrowserMockCodex({
      available: false,
      availableInstallers: ['npm', 'brew'],
      onInstall: (method) => {
        emitBrowserMockCodexEvent({
          type: 'installOutput',
          method,
          line: 'Installing @openai/codex...',
          stream: 'stdout',
        })
      },
    })
    const onNewTerminal = vi.fn()
    const { manager } = makeFakeManager()

    root = createRoot(host)
    await act(async () => {
      root!.render(
        <CodexPanel manager={manager} onNewTerminal={onNewTerminal} platform={browserPlatform} />,
      )
      await Promise.resolve()
    })

    expect(host.querySelector('[data-testid="codex-panel-empty"]')).not.toBeNull()
    expect(host.querySelector('.wb-agent-empty')).not.toBeNull()
    expect(host.querySelector('.wb-agent-empty-badge')).not.toBeNull()
    expect(host.querySelector('.wb-agent-action-row')).not.toBeNull()
    // Should NOT dump raw English PATH error; renders clean bilingual install card instead.
    expect(host.querySelector('.wb-codex-empty-error')).toBeNull()
    expect(host.querySelector('[data-testid="codex-install-card"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="codex-install-cmd"]')?.textContent).toBe(
      'npm install -g @openai/codex',
    )

    // Toggle to Homebrew updates exact allowlisted command preview.
    act(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="codex-method-brew"]')!.click()
    })
    expect(host.querySelector('[data-testid="codex-install-cmd"]')?.textContent).toBe(
      'brew install --cask codex',
    )

    // Click one-click auto-install -> starts install, streams logs, shows cancel button.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="codex-auto-install-btn"]')!.click()
      await Promise.resolve()
    })
    expect(getBrowserMockCodexCalls().installCalls).toEqual(['brew'])
    expect(host.querySelector('[data-testid="codex-install-log"]')?.textContent).toContain(
      'Installing @openai/codex...',
    )

    // Cancel install cleanly delegates to backend.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="codex-cancel-install-btn"]')!.click()
      await Promise.resolve()
    })
    expect(getBrowserMockCodexCalls().cancelInstallCount).toBe(1)

    // Terminal fallback button opens Pica local terminal.
    const terminalBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="codex-terminal-login-btn"]',
    )!
    act(() => terminalBtn.click())
    expect(onNewTerminal).toHaveBeenCalledTimes(1)

    // When neither npm nor brew is available, falls back to copy-command + terminal guidance.
    seedBrowserMockCodex({
      available: false,
      availableInstallers: [],
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="codex-connect-btn"]')!.click()
      await Promise.resolve()
    })
    expect(host.querySelector('[data-testid="codex-auto-install-btn"]')).toBeNull()
    expect(host.querySelector('[data-testid="codex-no-pkg-mgr-hint"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="codex-copy-cmd-btn"]')).not.toBeNull()
  })

  it('supports @Current Doc selection lines, IME guard, safe XSS-free Markdown, collapsible tools, approval card, and Git Split Diff link', async () => {
    seedBrowserMockCodex({
      available: true,
      binaryPath: '/opt/homebrew/bin/codex',
      version: '0.180.0',
      threads: [
        {
          id: 'thr-1',
          title: '润色架构文档 §2',
          createdAt: '2026-12-31T10:00:00Z',
          updatedAt: null,
          cwd: '/ws',
        },
      ],
    })
    seedBrowserMockGitRepo('/ws', {
      branch: 'main',
      unstaged: [{ path: 'docs/架构设计.md', code: 'M' }],
    })
    await refreshGitStatus('/ws', browserPlatform)

    // Select lines 2–3 in the focused Markdown card.
    const docText = '# 架构设计\n第二行内容\n第三行内容\n第四行'
    const line2Start = docText.indexOf('第二行')
    const line3End = docText.indexOf('第三行内容') + '第三行内容'.length
    const { manager, openKind, open } = makeFakeManager({
      docPath: '/ws/docs/架构设计.md',
      docText,
      selFrom: line2Start,
      selTo: line3End,
    })

    root = createRoot(host)
    // Auto-probe -> auto-connect enters Scheme 1 connected stream directly on mount (Issue #347).
    await act(async () => {
      root!.render(<CodexPanel manager={manager} platform={browserPlatform} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(host.querySelector('[data-testid="codex-panel-connected"]')).not.toBeNull()
    expect(host.querySelector('.wb-agent-stream')).not.toBeNull()
    expect(host.querySelector('.wb-agent-stream-empty')).not.toBeNull()
    expect(host.querySelector('.wb-agent-composer-card')).not.toBeNull()
    expect(host.querySelector('.wb-agent-select')).not.toBeNull()
    expect(host.querySelector('.wb-agent-send-btn')).not.toBeNull()

    // Click "@ 当前文档" -> attaches chip with unified @file · L2-L3 format (Issue #358).
    act(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="codex-attach-doc-btn"]')!.click()
    })
    const chip = host.querySelector('[data-testid="codex-attached-chip"]')
    expect(chip?.textContent).toContain('@架构设计.md · L2-L3')

    // Type prompt and verify IME composition guards Mod+Enter against premature send.
    const textarea = host.querySelector<HTMLTextAreaElement>(
      '[data-testid="codex-composer-input"]',
    )!
    const nativeSetter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      'value',
    )!.set!
    act(() => {
      nativeSetter.call(textarea, '把渲染管线一节改写得更精炼')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })

    act(() => {
      textarea.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }),
      )
    })
    expect(host.querySelectorAll('[data-testid="codex-turn"]')).toHaveLength(0)

    // End composition and send via button.
    await act(async () => {
      textarea.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      host.querySelector<HTMLButtonElement>('[data-testid="codex-send-btn"]')!.click()
      await Promise.resolve()
    })
    expect(host.querySelectorAll('[data-testid="codex-turn"]')).toHaveLength(1)

    // Stream tool activity, malicious-HTML-containing Markdown, file change, and approval card.
    act(() => {
      emitBrowserMockCodexEvent({
        type: 'toolActivity',
        threadId: 'thr-1',
        turnId: 'turn-1',
        itemId: 'tool-1',
        kind: 'fileRead',
        title: '修改 架构设计.md',
        detail: 'Applied edit to section 2',
        status: 'completed',
      })
      emitBrowserMockCodexEvent({
        type: 'assistantDelta',
        threadId: 'thr-1',
        turnId: 'turn-1',
        itemId: 'msg-1',
        delta:
          '已完成精炼。<script>window.__xss=1</script> [bad](javascript:alert(1)) **重点保留**',
      })
      emitBrowserMockCodexEvent({
        type: 'fileChanges',
        threadId: 'thr-1',
        turnId: 'turn-1',
        files: [{ path: 'docs/架构设计.md', added: 14, deleted: 6, kind: 'modified' }],
      })
      emitBrowserMockCodexEvent({
        type: 'approvalRequest',
        requestId: 'req-42',
        threadId: 'thr-1',
        turnId: 'turn-1',
        kind: 'commandExecution',
        title: 'Run lint',
        command: 'npm run lint -- docs/',
        patch: null,
        paths: [],
      })
    })

    // Unified conversation stream structure matches AntigravityPanel (Issue #358).
    expect(host.querySelector('.wb-agent-turn')).not.toBeNull()
    expect(host.querySelector('.wb-agent-user-card')).not.toBeNull()
    expect(host.querySelector('.wb-agent-assistant-block')).not.toBeNull()
    expect(host.querySelector('.wb-agent-tool-group')).not.toBeNull()
    expect(host.querySelector('.wb-agent-changed-files')).not.toBeNull()

    // Collapsible tool details start collapsed and expand on click.
    expect(host.querySelector('[data-testid="codex-tool-details"]')).toBeNull()
    act(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="codex-tool-toggle"]')!.click()
    })
    expect(host.querySelector('[data-testid="codex-tool-details"]')?.textContent).toContain(
      'Applied edit to section 2',
    )

    // Verify XSS safety: zero <script> tags and zero javascript: anchors in assistant body.
    const assistant = host.querySelector('[data-testid="codex-assistant-body"]')!
    expect(assistant.querySelectorAll('script')).toHaveLength(0)
    expect(assistant.querySelectorAll('a[href^="javascript:"]')).toHaveLength(0)
    expect(assistant.querySelector('strong')?.textContent).toBe('重点保留')

    // Click "查看 Diff →" opens Pica's Git Split Diff card when inside a Git repo.
    act(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="codex-open-diff-btn"]')!.click()
    })
    expect(openKind).toHaveBeenCalledWith('git-diff', {
      path: null,
      gitDiffTarget: {
        workspaceRoot: '/ws',
        relPath: 'docs/架构设计.md',
        staged: false,
      },
    })
    expect(open).not.toHaveBeenCalled()

    // Inline approval card accepts explicit user approval via Soft C1 button.
    const allowBtn = host.querySelector<HTMLButtonElement>('[data-approval-action="allow_once"]')!
    await act(async () => {
      allowBtn.click()
      await Promise.resolve()
    })
    expect(getBrowserMockCodexCalls().approvalDecisions).toEqual([
      { requestId: 'req-42', decision: 'allow_once' },
    ])
  })

  it('keeps codex-event subscription alive across panel unmount so background deltas, completions, and approval badges are never lost', async () => {
    seedBrowserMockCodex({
      available: true,
      binaryPath: '/opt/homebrew/bin/codex',
      version: '0.180.0',
      threads: [
        {
          id: 'thr-bg',
          title: 'Background stream',
          createdAt: '2026-12-31T10:00:00Z',
          updatedAt: null,
          cwd: '/ws',
        },
      ],
    })
    const { manager } = makeFakeManager()

    root = createRoot(host)
    // Auto-connect on mount and start a streaming turn.
    await act(async () => {
      root!.render(<CodexPanel manager={manager} platform={browserPlatform} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    const textarea = host.querySelector<HTMLTextAreaElement>(
      '[data-testid="codex-composer-input"]',
    )!
    const nativeSetter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      'value',
    )!.set!
    act(() => {
      nativeSetter.call(textarea, 'Run background check')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="codex-send-btn"]')!.click()
      await Promise.resolve()
    })

    // Unmount CodexPanel (simulating switching left rail tab to Files / Git).
    act(() => {
      root!.unmount()
      root = null
    })

    // While unmounted, Rust streams deltas, an approval request, and turn completion.
    emitBrowserMockCodexEvent({
      type: 'assistantDelta',
      threadId: 'thr-bg',
      turnId: 'turn-1',
      itemId: 'msg-bg',
      delta: 'Background result ready.',
    })
    emitBrowserMockCodexEvent({
      type: 'approvalRequest',
      requestId: 'req-bg-1',
      threadId: 'thr-bg',
      turnId: 'turn-1',
      kind: 'commandExecution',
      title: 'Run tests',
      command: 'npm test',
      patch: null,
      paths: [],
    })
    emitBrowserMockCodexEvent({
      type: 'turnCompleted',
      threadId: 'thr-bg',
      turnId: 'turn-1',
      status: 'completed',
      finalText: null,
    })

    // Remount CodexPanel (user clicks back to Codex tab): full reply & approval card appear, not stuck streaming!
    root = createRoot(host)
    act(() => {
      root!.render(<CodexPanel manager={manager} platform={browserPlatform} />)
    })

    expect(host.querySelector('[data-testid="codex-assistant-body"]')?.textContent).toContain(
      'Background result ready.',
    )
    expect(host.querySelector('[data-testid="codex-approval-card"]')?.textContent).toContain(
      'npm test',
    )
    expect(host.querySelector('[data-testid="codex-stop-btn"]')).toBeNull()
    expect(host.querySelector('[data-testid="codex-send-btn"]')).not.toBeNull()
  })

  it('renders dynamic server-provided models with isDefault selected and clean fallback when empty', async () => {
    seedBrowserMockCodex({
      available: true,
      binaryPath: '/opt/homebrew/bin/codex',
      version: '0.181.0',
      models: [
        { id: 'o4-mini', displayName: 'o4-mini', description: null, isDefault: false },
        {
          id: 'gpt-5.3-codex',
          displayName: 'GPT-5.3 Codex',
          description: 'Recommended coding model',
          isDefault: true,
        },
      ],
      threads: [],
    })
    const { manager } = makeFakeManager()

    root = createRoot(host)
    await act(async () => {
      root!.render(<CodexPanel manager={manager} platform={browserPlatform} />)
      await Promise.resolve()
      await Promise.resolve()
    })

    const select = host.querySelector<HTMLSelectElement>('[data-testid="codex-model-select"]')!
    expect(select).not.toBeNull()
    expect(select.value).toBe('gpt-5.3-codex')
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      'o4-mini',
      'GPT-5.3 Codex',
    ])

    // Disconnect and reconnect against a server returning no models -> shows default config option.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="codex-disconnect-btn"]')!.click()
      await Promise.resolve()
    })
    seedBrowserMockCodex({
      available: true,
      binaryPath: '/opt/homebrew/bin/codex',
      version: '0.170.0',
      models: [],
      threads: [],
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="codex-connect-btn"]')!.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    const fallbackSelect = host.querySelector<HTMLSelectElement>(
      '[data-testid="codex-model-select"]',
    )!
    expect(fallbackSelect.value).toBe('')
    expect(fallbackSelect.options).toHaveLength(1)
    expect(fallbackSelect.options[0].textContent).toContain('Codex')
  })

  it('displays gentle auto-connecting state, avoids error retry loops, and respects manual disconnect vs workspace switch (Issue #347)', async () => {
    let resolveConnect!: () => void
    const codexProbe = vi.fn(async () => ({
      available: true,
      binaryPath: '/opt/homebrew/bin/codex',
      version: '0.181.0',
      error: null,
      availableInstallers: ['npm' as const],
    }))
    const codexConnect = vi.fn(
      (workspaceRoot: string) =>
        new Promise<CodexConnectionInfo>((resolve) => {
          resolveConnect = () =>
            resolve({
              connected: true,
              workspaceRoot,
              binaryPath: '/opt/homebrew/bin/codex',
              serverName: 'codex-app-server',
              serverVersion: '0.181.0',
            })
        }),
    )
    const mockPlat: Platform = {
      ...browserPlatform,
      codexProbe,
      codexConnect,
      codexDisconnect: vi.fn(async () => {}),
      codexThreadList: vi.fn(async () => []),
      codexModelList: vi.fn(async () => []),
    }
    const { manager } = makeFakeManager()

    root = createRoot(host)
    await act(async () => {
      root!.render(<CodexPanel manager={manager} platform={mockPlat} />)
      await Promise.resolve()
    })
    expect(host.querySelector('[data-testid="codex-auto-connecting"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="codex-connect-btn"]')).toBeNull()

    await act(async () => {
      resolveConnect()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(host.querySelector('[data-testid="codex-panel-connected"]')).not.toBeNull()
    expect(codexConnect).toHaveBeenCalledTimes(1)

    // Manual disconnect sets manualDisconnect = true; unmount + remount stays in Empty State C.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="codex-disconnect-btn"]')!.click()
      await Promise.resolve()
    })
    expect(getCodexState().manualDisconnect).toBe(true)
    expect(host.querySelector('[data-testid="codex-panel-empty"]')).not.toBeNull()

    await act(async () => {
      root!.unmount()
      root = createRoot(host)
      root.render(<CodexPanel manager={manager} platform={mockPlat} />)
      await Promise.resolve()
    })
    expect(codexConnect).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-testid="codex-panel-empty"]')).not.toBeNull()

    // Switching workspace resets flags and auto-connects the new workspace.
    codexConnect.mockImplementation(async (workspaceRoot: string) => ({
      connected: true,
      workspaceRoot,
      binaryPath: '/opt/homebrew/bin/codex',
      serverName: 'codex-app-server',
      serverVersion: '0.181.0',
    }))
    await act(async () => {
      setUi({ workspaceRoot: '/ws-b' })
      await Promise.resolve()
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(codexConnect).toHaveBeenCalledTimes(2)
    expect(codexConnect).toHaveBeenLastCalledWith('/ws-b')
    expect(host.querySelector('[data-testid="codex-panel-connected"]')).not.toBeNull()

    // Connection failure attempts only once; unmount + remount does not loop.
    resetCodexStoreForTest()
    setUi({ workspaceRoot: '/ws-err' })
    const errConnect = vi.fn(async () => {
      throw new Error('Authentication required — run codex login')
    })
    const errPlat: Platform = { ...mockPlat, codexConnect: errConnect }
    await act(async () => {
      root!.unmount()
      root = createRoot(host)
      root.render(<CodexPanel manager={manager} platform={errPlat} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(errConnect).toHaveBeenCalledTimes(1)
    expect(host.querySelector('.wb-codex-empty-error')?.textContent).toContain('codex login')

    await act(async () => {
      root!.unmount()
      root = createRoot(host)
      root.render(<CodexPanel manager={manager} platform={errPlat} />)
      await Promise.resolve()
    })
    expect(errConnect).toHaveBeenCalledTimes(1)
  })

  it('renders Codex reasoning as default-collapsed AgentThinkingBlock and supports @ workspace fuzzy picker (Issue #358)', async () => {
    const { setWorkspaceFilesForTest } = await import('./workspaceFiles')
    setWorkspaceFilesForTest([
      {
        path: '/ws/docs/adr/0024-codex.md',
        relPath: 'docs/adr/0024-codex.md',
        name: '0024-codex.md',
      },
      { path: '/ws/src/App.tsx', relPath: 'src/App.tsx', name: 'App.tsx' },
    ])
    setUi({ workspaceFilesVersion: 42 })

    seedBrowserMockCodex({
      available: true,
      binaryPath: '/opt/homebrew/bin/codex',
      version: '0.181.0',
      threads: [
        {
          id: 'thr-think',
          title: 'Thinking Thread',
          createdAt: '2027-01-02T00:00:00Z',
          updatedAt: null,
          cwd: '/ws',
        },
      ],
    })
    const { manager } = makeFakeManager()

    root = createRoot(host)
    await act(async () => {
      root!.render(<CodexPanel manager={manager} platform={browserPlatform} />)
      await Promise.resolve()
      await Promise.resolve()
    })

    // Emit reasoning + assistant text -> renders collapsed AgentThinkingBlock
    act(() => {
      emitBrowserMockCodexEvent({
        type: 'turnStarted',
        threadId: 'thr-think',
        turnId: 'turn-think-1',
      })
      emitBrowserMockCodexEvent({
        type: 'toolActivity',
        threadId: 'thr-think',
        turnId: 'turn-think-1',
        itemId: 'reason-1',
        kind: 'reasoning',
        title: 'Reasoning',
        detail: 'Step 1: inspect ADR 0024',
        status: 'completed',
      })
      emitBrowserMockCodexEvent({
        type: 'assistantDelta',
        threadId: 'thr-think',
        turnId: 'turn-think-1',
        itemId: 'msg-1',
        delta: 'Done reviewing.',
      })
    })
    expect(host.querySelector('[data-testid="agent-thinking-block"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="agent-thinking-body"]')).toBeNull()
    act(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="agent-thinking-toggle"]')!.click()
    })
    expect(host.querySelector('[data-testid="agent-thinking-body"]')?.textContent).toContain(
      'Step 1: inspect ADR 0024',
    )

    // Type `@0024` in Codex composer -> opens @ picker -> Enter attaches file chip
    const input = host.querySelector<HTMLTextAreaElement>('[data-testid="codex-composer-input"]')!
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      setter?.call(input, 'Check @0024')
      input.setSelectionRange(11, 11)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(host.querySelector('[data-testid="agent-at-picker"]')).not.toBeNull()
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    expect(host.querySelector('[data-testid="agent-at-picker"]')).toBeNull()
    expect(host.querySelectorAll('[data-testid="codex-attached-chip"]')).toHaveLength(1)
    expect(host.querySelector('[data-testid="codex-attached-chip"]')?.textContent).toContain(
      '0024-codex.md',
    )
    setWorkspaceFilesForTest([])
  })
})
