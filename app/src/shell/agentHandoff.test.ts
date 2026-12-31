import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { browserPlatform, clearBrowserMockCodex, seedBrowserMockCodex } from '../platform/browser'
import type { Platform } from '../platform/types'
import { __setSettingsForTest } from '../settings/store'
import {
  connectAntigravity,
  disconnectAntigravity,
  getAntigravityState,
  resetAntigravityStoreForTest,
} from './antigravityStore'
import {
  connectCodex,
  disconnectCodex,
  getCodexState,
  resetCodexStoreForTest,
  sendCodexTurn,
} from './codexStore'
import {
  formatAttachmentLocationLabel,
  getLastActiveAgent,
  recordLastActiveAgent,
  resetAgentHandoffForTest,
  resolveAgentTarget,
  sanitizeAttachmentPath,
  sendToAgent,
} from './agentHandoff'
import { getUi, setUi } from './uiStore'

describe('agentHandoff unified bus (Issue #336)', () => {
  const mockPlat: Platform = {
    ...browserPlatform,
    antigravityConnect: vi.fn(async (workspaceRoot: string) => ({
      connected: true,
      workspaceRoot,
      protocolVersion: 1,
      agentName: 'Antigravity ACP Server',
      agentVersion: '1.6.1',
      sandboxEnabled: true,
      sessionId: 'sess-1',
      sessions: [{ sessionId: 'sess-1', title: 'Session 1', cwd: workspaceRoot, updatedAt: null }],
      availableModels: [{ id: 'gemini-3-pro', name: 'Gemini 3 Pro', description: null }],
      currentModelId: 'gemini-3-pro',
    })),
    antigravityPromptStart: vi.fn(async (_ws: string, sessionId: string) => ({
      turnId: 'turn-agy-1',
      sessionId,
    })),
  }

  beforeEach(() => {
    clearBrowserMockCodex()
    resetCodexStoreForTest()
    resetAntigravityStoreForTest()
    resetAgentHandoffForTest()
    __setSettingsForTest({ 'agent.defaultTarget': 'lastActive' })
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
  })

  afterEach(() => {
    resetCodexStoreForTest()
    resetAntigravityStoreForTest()
    resetAgentHandoffForTest()
    clearBrowserMockCodex()
  })

  it('resolves target deterministically across explicit, settings preference, lastActive, and fallback', () => {
    // Default when nothing active -> antigravity
    expect(resolveAgentTarget()).toBe('antigravity')
    expect(resolveAgentTarget('codex')).toBe('codex')
    expect(resolveAgentTarget('antigravity')).toBe('antigravity')

    // Preferences override `'lastActive'` and omitted target, while explicit target still wins.
    __setSettingsForTest({ 'agent.defaultTarget': 'codex' })
    expect(resolveAgentTarget()).toBe('codex')
    expect(resolveAgentTarget('lastActive')).toBe('codex')
    expect(resolveAgentTarget('antigravity')).toBe('antigravity')

    // Back to `'lastActive'`: honors recorded lastActiveAgent.
    __setSettingsForTest({ 'agent.defaultTarget': 'lastActive' })
    recordLastActiveAgent('codex')
    expect(getLastActiveAgent()).toBe('codex')
    expect(resolveAgentTarget()).toBe('codex')
    expect(resolveAgentTarget('lastActive')).toBe('codex')
  })

  it('sanitizes attachment paths against traversal and outside-workspace escapes', () => {
    expect(sanitizeAttachmentPath({ relPath: './docs/arch.md' }, '/ws')).toEqual({
      workspaceRelPath: 'docs/arch.md',
      displayPath: 'docs/arch.md',
    })

    expect(sanitizeAttachmentPath({ absPath: '/ws/notes/spec.md' }, '/ws')).toEqual({
      workspaceRelPath: 'notes/spec.md',
      displayPath: 'notes/spec.md',
    })

    // Traversal attempts must never produce a workspaceRelPath.
    expect(
      sanitizeAttachmentPath({ relPath: '../../etc/passwd', absPath: '/etc/passwd' }, '/ws'),
    ).toEqual({ workspaceRelPath: null, displayPath: 'passwd' })

    expect(
      formatAttachmentLocationLabel(
        { kind: 'selection', relPath: 'docs/arch.md', startLine: 18, endLine: 32 },
        '/ws',
      ),
    ).toBe('@docs/arch.md · L18-L32')
  })

  it('wakes the target Agent on left or right sidebar (dual-rail aware) and fills composer draft & context', async () => {
    // Dock unified Agent panel to the right sidebar to verify dual-rail activation.
    setUi({
      sidebarRailOrder: ['home', 'search', 'sessions', 'git'],
      rightRailOrder: ['agent'],
      rightSidebarOpen: false,
      rightSidebarPanel: 'agent',
      activeAgentEngine: 'antigravity',
    })
    expect(getUi().rightRailOrder).toContain('agent')
    expect(getUi().rightSidebarOpen).toBe(false)

    const res = await sendToAgent(
      {
        target: 'codex',
        contexts: [
          {
            kind: 'selection',
            absPath: '/ws/docs/design.md',
            startLine: 12,
            endLine: 20,
            excerpt: 'Systems must reap child processes.',
          },
        ],
        prompt: 'Check this requirement',
        autoSend: false,
      },
      browserPlatform,
    )

    expect(res).toEqual({ target: 'codex', sent: false })
    expect(getUi().rightSidebarOpen).toBe(true)
    expect(getUi().rightSidebarPanel).toBe('agent')
    expect(getUi().activeAgentEngine).toBe('codex')
    expect(getLastActiveAgent()).toBe('codex')

    const codex = getCodexState()
    expect(codex.composerDraft).toBe('Check this requirement')
    expect(codex.composerContexts).toEqual([
      {
        path: 'docs/design.md',
        startLine: 12,
        endLine: 20,
        excerpt: 'Systems must reap child processes.',
      },
    ])
    expect(codex.composerFocusSeq).toBe(1)

    // Handoff to Antigravity switches unified Agent panel (still docked right) to Antigravity and merges fileRefs.
    const agyRes = await sendToAgent(
      {
        target: 'antigravity',
        contexts: [{ kind: 'selection', relPath: 'docs/design.md', startLine: 5, endLine: 9 }],
        prompt: 'Summarize section 1',
        autoSend: false,
      },
      browserPlatform,
    )
    expect(agyRes).toEqual({ target: 'antigravity', sent: false })
    expect(getUi().rightSidebarOpen).toBe(true)
    expect(getUi().rightSidebarPanel).toBe('agent')
    expect(getUi().activeAgentEngine).toBe('antigravity')
    expect(getAntigravityState().composerDraft).toBe('Summarize section 1')
    expect(getAntigravityState().composerAttachments).toEqual([
      { relPath: 'docs/design.md', startLine: 5, endLine: 9 },
    ])
  })

  it('auto-sends when connected and idle, and degrades safely without losing context when disconnected or streaming', async () => {
    // 1. Disconnected autoSend -> preserves draft & attachment + gentle notice (never drops context).
    const disconnectedRes = await sendToAgent(
      {
        target: 'codex',
        contexts: [{ kind: 'selection', relPath: 'docs/design.md', startLine: 1, endLine: 4 }],
        prompt: 'Polish this',
        autoSend: true,
      },
      browserPlatform,
    )
    expect(disconnectedRes).toEqual({
      target: 'codex',
      sent: false,
      deferredReason: 'disconnected',
    })
    expect(getCodexState().composerDraft).toBe('Polish this')
    expect(getCodexState().composerContexts).toHaveLength(1)
    expect(getUi().notifications.length).toBeGreaterThan(0)

    // 2. Connected & idle -> autoSend dispatches directly to Codex.
    resetCodexStoreForTest()
    seedBrowserMockCodex({
      available: true,
      binaryPath: '/opt/homebrew/bin/codex',
      version: '0.181.0',
      threads: [
        {
          id: 'thr-1',
          title: 'Active',
          createdAt: '2026-12-31T10:00:00Z',
          updatedAt: null,
          cwd: '/ws',
        },
      ],
    })
    expect(await connectCodex('/ws', browserPlatform)).toBe(true)

    const sentRes = await sendToAgent(
      {
        target: 'codex',
        contexts: [{ kind: 'selection', relPath: 'docs/design.md', startLine: 10, endLine: 15 }],
        prompt: 'Verify against source',
        autoSend: true,
      },
      browserPlatform,
    )
    expect(sentRes).toEqual({ target: 'codex', sent: true })
    expect(getCodexState().turnsByThread['thr-1']).toHaveLength(1)
    expect(getCodexState().turnsByThread['thr-1'][0].userText).toBe('Verify against source')

    // 3. Currently streaming -> autoSend does NOT interrupt active turn; preserves in composer.
    expect(getCodexState().activeTurnId).not.toBeNull()
    const streamingRes = await sendToAgent(
      {
        target: 'codex',
        contexts: [{ kind: 'selection', relPath: 'docs/design.md', startLine: 20, endLine: 25 }],
        prompt: 'Next question while streaming',
        autoSend: true,
      },
      browserPlatform,
    )
    expect(streamingRes).toEqual({
      target: 'codex',
      sent: false,
      deferredReason: 'streaming',
    })
    expect(getCodexState().composerDraft).toBe('Next question while streaming')
    expect(getCodexState().turnsByThread['thr-1']).toHaveLength(1)

    // 4. Connected Antigravity autoSend -> dispatches directly via sendAntigravityPrompt.
    expect(await connectAntigravity('/ws', mockPlat)).toBe(true)

    const agySent = await sendToAgent(
      {
        target: 'antigravity',
        contexts: [{ kind: 'selection', relPath: 'README.md', startLine: 3, endLine: 8 }],
        prompt: 'Explain this paragraph',
        autoSend: true,
      },
      mockPlat,
    )
    expect(agySent).toEqual({ target: 'antigravity', sent: true })
    const sid = getAntigravityState().activeSessionId!
    expect(
      getAntigravityState().messagesBySession[sid].some((m) => m.text === 'Explain this paragraph'),
    ).toBe(true)

    // Sanity check unused import avoided
    expect(typeof sendCodexTurn).toBe('function')
  })

  it('auto-connects disconnected target Agents on handoff while preserving composer draft & attachments, and honors manualDisconnect (Issue #347)', async () => {
    // 1. Disconnected Codex with CLI available -> sendToAgent auto-connects & preserves draft + context.
    seedBrowserMockCodex({
      available: true,
      binaryPath: '/opt/homebrew/bin/codex',
      version: '0.181.0',
      threads: [
        {
          id: 'thr-auto',
          title: 'Auto Handoff',
          createdAt: '2026-12-31T10:00:00Z',
          updatedAt: null,
          cwd: '/ws',
        },
      ],
    })
    const codexRes = await sendToAgent(
      {
        target: 'codex',
        contexts: [
          {
            kind: 'selection',
            absPath: '/ws/docs/guide.md',
            startLine: 5,
            endLine: 12,
            excerpt: 'Keep edits concise.',
          },
        ],
        prompt: 'Tighten wording',
        autoSend: false,
      },
      browserPlatform,
    )
    expect(codexRes).toEqual({ target: 'codex', sent: false })
    expect(getCodexState().status).toBe('connected')
    expect(getCodexState().composerDraft).toBe('Tighten wording')
    expect(getCodexState().composerContexts).toEqual([
      {
        path: 'docs/guide.md',
        startLine: 5,
        endLine: 12,
        excerpt: 'Keep edits concise.',
      },
    ])

    // Manual disconnect -> subsequent handoff preserves draft/context WITHOUT forcing reconnect.
    await disconnectCodex(browserPlatform)
    expect(getCodexState().manualDisconnect).toBe(true)
    await sendToAgent(
      {
        target: 'codex',
        contexts: [{ kind: 'selection', relPath: 'docs/other.md', startLine: 1, endLine: 3 }],
        prompt: 'Keep manual disconnect',
        autoSend: false,
      },
      browserPlatform,
    )
    expect(getCodexState().status).toBe('disconnected')
    expect(getCodexState().composerDraft).toContain('Keep manual disconnect')
    expect(getCodexState().composerContexts).toHaveLength(2)

    // 2. Disconnected Antigravity with CLI available & authenticated -> sendToAgent auto-connects & preserves draft + fileRefs.
    const agyAutoPlat: Platform = {
      ...mockPlat,
      antigravityProbe: vi.fn(async () => ({
        available: true,
        binaryPath: '/Users/dev/.local/bin/agy',
        version: '1.6.1',
        authenticated: true,
        installHint: 'npm install -g @google/antigravity-cli',
      })),
    }
    const agyRes = await sendToAgent(
      {
        target: 'antigravity',
        contexts: [{ kind: 'selection', relPath: 'README.md', startLine: 10, endLine: 18 }],
        prompt: 'Review architecture notes',
        autoSend: false,
      },
      agyAutoPlat,
    )
    expect(agyRes).toEqual({ target: 'antigravity', sent: false })
    expect(getAntigravityState().connectionStatus).toBe('connected')
    expect(getAntigravityState().composerDraft).toBe('Review architecture notes')
    expect(getAntigravityState().composerAttachments).toEqual([
      { relPath: 'README.md', startLine: 10, endLine: 18 },
    ])

    // Manual disconnect -> handoff preserves draft without reconnecting.
    await disconnectAntigravity(agyAutoPlat)
    expect(getAntigravityState().manualDisconnect).toBe(true)
    await sendToAgent(
      {
        target: 'antigravity',
        contexts: [{ kind: 'selection', relPath: 'docs/plan.md', startLine: 2, endLine: 4 }],
        prompt: 'Stay disconnected',
        autoSend: false,
      },
      agyAutoPlat,
    )
    expect(getAntigravityState().connectionStatus).toBe('disconnected')
    expect(getAntigravityState().composerDraft).toContain('Stay disconnected')
    expect(getAntigravityState().composerAttachments).toHaveLength(2)
  })
})
