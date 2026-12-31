import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  browserPlatform,
  clearBrowserMockCodex,
  emitBrowserMockCodexEvent,
  getBrowserMockCodexCalls,
  seedBrowserMockCodex,
} from '../platform/browser'
import type { Platform } from '../platform/types'
import {
  cancelCodexInstall,
  connectCodex,
  createCodexThread,
  disconnectCodex,
  getCodexState,
  installCodexCli,
  interruptCodexTurn,
  onCodexWorkspaceChange,
  probeCodex,
  resetCodexStoreForTest,
  respondCodexApproval,
  selectCodexThread,
  sendCodexTurn,
} from './codexStore'

describe('codexStore (ADR 0024, Issue #324)', () => {
  beforeEach(() => {
    clearBrowserMockCodex()
    resetCodexStoreForTest()
  })

  afterEach(() => {
    resetCodexStoreForTest()
    clearBrowserMockCodex()
  })

  it('reports unavailable probe gracefully when codex CLI is missing', async () => {
    const res = await probeCodex(browserPlatform)
    expect(res.available).toBe(false)
    expect(getCodexState().status).toBe('disconnected')
  })

  it('connects, loads threads, streams deltas/tools/files/approvals, and disconnects on workspace change', async () => {
    seedBrowserMockCodex({
      available: true,
      binaryPath: '/opt/homebrew/bin/codex',
      version: '0.180.0',
      threads: [
        {
          id: 'thr-existing',
          title: 'Architecture polish',
          createdAt: '2026-12-31T10:00:00Z',
          updatedAt: null,
          cwd: '/ws-a',
        },
      ],
    })

    const ok = await connectCodex('/ws-a', browserPlatform)
    expect(ok).toBe(true)
    expect(getCodexState().status).toBe('connected')
    expect(getCodexState().activeThreadId).toBe('thr-existing')

    const created = await createCodexThread('/ws-a', browserPlatform)
    expect(created).not.toBeNull()
    const tid = created!.id
    expect(getCodexState().activeThreadId).toBe(tid)

    const sent = await sendCodexTurn(
      '/ws-a',
      'Refine section 2',
      [{ path: 'docs/arch.md', startLine: 18, endLine: 32 }],
      browserPlatform,
    )
    expect(sent).toBe(true)
    const activeTurnId = getCodexState().activeTurnId!
    expect(activeTurnId).toBeTruthy()

    // Stream tool activity, assistant markdown delta, file diff summary, and approval request.
    emitBrowserMockCodexEvent({
      type: 'toolActivity',
      threadId: tid,
      turnId: activeTurnId,
      itemId: 'tool-1',
      kind: 'fileRead',
      title: 'Read docs/arch.md',
      detail: '32 lines',
      status: 'completed',
    })
    emitBrowserMockCodexEvent({
      type: 'assistantDelta',
      threadId: tid,
      turnId: activeTurnId,
      itemId: 'msg-1',
      delta: 'Updated **section 2**.',
    })
    emitBrowserMockCodexEvent({
      type: 'fileChanges',
      threadId: tid,
      turnId: activeTurnId,
      files: [{ path: 'docs/arch.md', added: 14, deleted: 6, kind: 'modified' }],
    })
    emitBrowserMockCodexEvent({
      type: 'approvalRequest',
      requestId: 'approval-1',
      threadId: tid,
      turnId: activeTurnId,
      kind: 'commandExecution',
      title: 'Run command',
      command: 'npm run lint -- docs/',
      patch: null,
      paths: [],
    })

    let snap = getCodexState()
    expect(snap.pendingApprovalCount).toBe(1)
    const turn = snap.turnsByThread[tid][0]
    expect(turn.assistantText).toBe('Updated **section 2**.')
    expect(turn.tools).toHaveLength(1)
    expect(turn.changedFiles).toEqual([
      { path: 'docs/arch.md', added: 14, deleted: 6, kind: 'modified' },
    ])

    await respondCodexApproval('approval-1', 'allow_once', browserPlatform)
    expect(getBrowserMockCodexCalls().approvalDecisions).toEqual([
      { requestId: 'approval-1', decision: 'allow_once' },
    ])
    expect(getCodexState().pendingApprovalCount).toBe(0)

    emitBrowserMockCodexEvent({
      type: 'turnCompleted',
      threadId: tid,
      turnId: activeTurnId,
      status: 'completed',
      finalText: null,
    })
    snap = getCodexState()
    expect(snap.activeTurnId).toBeNull()
    expect(snap.turnsByThread[tid][0].status).toBe('completed')

    // Interrupting an active turn delegates cleanly.
    await sendCodexTurn('/ws-a', 'Long running task', [], browserPlatform)
    await interruptCodexTurn(browserPlatform)
    expect(getBrowserMockCodexCalls().interruptedTurns).toHaveLength(1)
    expect(getCodexState().activeTurnId).toBeNull()

    // Switching workspace disconnects cleanly so zero stale workspace server lingers.
    await onCodexWorkspaceChange('/ws-b', browserPlatform)
    expect(getCodexState().status).toBe('disconnected')
    expect(getCodexState().workspaceRoot).toBe('/ws-b')
    expect(getCodexState().threads).toEqual([])

    await disconnectCodex(browserPlatform)
    expect(getCodexState().status).toBe('disconnected')
  })

  it('does not leave activeTurnId stuck when turnCompleted arrives before codexTurnStart resolves', async () => {
    seedBrowserMockCodex({
      available: true,
      binaryPath: '/opt/homebrew/bin/codex',
      version: '0.180.0',
      threads: [
        {
          id: 'thr-fast',
          title: 'Fast turn',
          createdAt: '2026-12-31T10:00:00Z',
          updatedAt: null,
          cwd: '/ws-fast',
        },
      ],
      onTurnStart: ({ threadId, turnId }) => {
        // Simulate fast server emitting delta + turnCompleted before RPC response resolves.
        emitBrowserMockCodexEvent({
          type: 'assistantDelta',
          threadId,
          turnId,
          itemId: 'msg-fast',
          delta: 'Done immediately.',
        })
        emitBrowserMockCodexEvent({
          type: 'turnCompleted',
          threadId,
          turnId,
          status: 'completed',
          finalText: null,
        })
      },
    })

    await connectCodex('/ws-fast', browserPlatform)
    const sent = await sendCodexTurn('/ws-fast', 'Quick check', [], browserPlatform)
    expect(sent).toBe(true)

    const snap = getCodexState()
    expect(snap.activeTurnId).toBeNull()
    expect(snap.turnsByThread['thr-fast'][0].status).toBe('completed')
    expect(snap.turnsByThread['thr-fast'][0].assistantText).toBe('Done immediately.')
  })

  it('streams allowlisted CLI install output, auto re-probes & connects on success, and supports cancel', async () => {
    seedBrowserMockCodex({
      available: false,
      availableInstallers: ['npm', 'brew'],
      onInstall: (method) => {
        emitBrowserMockCodexEvent({
          type: 'installOutput',
          method,
          line: 'added 12 packages in 2s',
          stream: 'stdout',
        })
      },
    })

    const probeBefore = await probeCodex(browserPlatform)
    expect(probeBefore.available).toBe(false)
    expect(probeBefore.availableInstallers).toEqual(['npm', 'brew'])

    const started = await installCodexCli('npm', '/ws-install', browserPlatform)
    expect(started).toBe(true)
    expect(getBrowserMockCodexCalls().installCalls).toEqual(['npm'])
    expect(getCodexState().installing).toBe(true)
    expect(getCodexState().installLogs).toEqual(['added 12 packages in 2s'])

    // Simulate CLI now present once installer finishes with exit 0 -> auto re-probe & connect.
    seedBrowserMockCodex({
      available: true,
      binaryPath: '/opt/homebrew/bin/codex',
      version: '0.180.0',
      availableInstallers: ['npm', 'brew'],
      threads: [],
    })
    emitBrowserMockCodexEvent({
      type: 'installFinished',
      method: 'npm',
      success: true,
      exitCode: 0,
      cancelled: false,
      error: null,
    })

    // Flush microtasks for auto re-probe & auto-connect.
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(getCodexState().installing).toBe(false)
    expect(getCodexState().installSucceeded).toBe(true)
    expect(getCodexState().status).toBe('connected')

    // Cancellation cleanly forwards to backend and clears installing state.
    seedBrowserMockCodex({
      available: false,
      availableInstallers: ['brew'],
    })
    await disconnectCodex(browserPlatform)
    await installCodexCli('brew', '/ws-install', browserPlatform)
    expect(getCodexState().installing).toBe(true)
    await cancelCodexInstall(browserPlatform)
    expect(getBrowserMockCodexCalls().cancelInstallCount).toBe(1)
    expect(getCodexState().installing).toBe(false)
  })

  it('fetches dynamic model/list on connect, selects isDefault model, and omits model on fallback', async () => {
    const sentModels: Array<string | undefined> = []
    seedBrowserMockCodex({
      available: true,
      binaryPath: '/opt/homebrew/bin/codex',
      version: '0.181.0',
      models: [
        { id: 'o3', displayName: 'o3', description: null, isDefault: false },
        {
          id: 'gpt-5.3-codex',
          displayName: 'GPT-5.3 Codex',
          description: 'Default coding model',
          isDefault: true,
        },
      ],
      threads: [
        {
          id: 'thr-m',
          title: 'Models test',
          createdAt: '2026-12-31T10:00:00Z',
          updatedAt: null,
          cwd: '/ws-m',
        },
      ],
      onTurnStart: ({ model }) => {
        sentModels.push(model)
      },
    })

    expect(await connectCodex('/ws-m', browserPlatform)).toBe(true)
    expect(getCodexState().models.map((m) => m.id)).toEqual(['o3', 'gpt-5.3-codex'])
    expect(getCodexState().model).toBe('gpt-5.3-codex')

    await sendCodexTurn('/ws-m', 'Use default dynamic model', [], browserPlatform)
    expect(sentModels).toEqual(['gpt-5.3-codex'])

    // Fallback: when server returns empty model list, model stays empty so Codex config default applies.
    await disconnectCodex(browserPlatform)
    seedBrowserMockCodex({
      available: true,
      binaryPath: '/opt/homebrew/bin/codex',
      version: '0.170.0',
      models: [],
      threads: [
        {
          id: 'thr-fallback',
          title: 'Fallback',
          createdAt: '2026-12-31T10:00:00Z',
          updatedAt: null,
          cwd: '/ws-m',
        },
      ],
      onTurnStart: ({ model }) => {
        sentModels.push(model)
      },
    })

    expect(await connectCodex('/ws-m', browserPlatform)).toBe(true)
    expect(getCodexState().models).toEqual([])
    expect(getCodexState().model).toBe('')

    await sendCodexTurn('/ws-m', 'Follow ~/.codex/config.toml', [], browserPlatform)
    expect(sentModels).toEqual(['gpt-5.3-codex', undefined])
  })

  it('switches historical threads cleanly and recovers without getting stuck on thread not found (Issue #350)', async () => {
    seedBrowserMockCodex({
      available: true,
      binaryPath: '/opt/homebrew/bin/codex',
      version: '0.182.0',
      threads: [
        {
          id: 'thr-valid',
          title: 'Valid history',
          createdAt: '2026-12-31T09:00:00Z',
          updatedAt: null,
          cwd: '/ws-h',
        },
        {
          id: 'thr-deleted',
          title: 'Deleted on disk',
          createdAt: '2026-12-31T08:00:00Z',
          updatedAt: null,
          cwd: '/ws-h',
        },
      ],
    })

    expect(await connectCodex('/ws-h', browserPlatform)).toBe(true)
    expect(getCodexState().activeThreadId).toBe('thr-valid')

    // 1. Switch to second historical thread and simulate backend returning `thread not found`.
    selectCodexThread('thr-deleted')
    expect(getCodexState().activeThreadId).toBe('thr-deleted')

    const failingPlat: Platform = {
      ...browserPlatform,
      codexTurnStart: vi.fn(async (threadId, input, contextFiles, model, approvalPolicy) => {
        if (threadId === 'thr-deleted') {
          throw new Error('thread not found: thr-deleted')
        }
        return browserPlatform.codexTurnStart(threadId, input, contextFiles, model, approvalPolicy)
      }),
    }

    const okFirst = await sendCodexTurn(
      '/ws-h',
      'Resume old thread',
      [{ path: 'docs/spec.md', startLine: 1, endLine: 5 }],
      failingPlat,
    )
    expect(okFirst).toBe(false)

    // Store must never remain stuck in streaming or pinned to the dead thread; draft/contexts preserved.
    const afterErr = getCodexState()
    expect(afterErr.activeTurnId).toBeNull()
    expect(afterErr.activeThreadId).toBeNull()
    expect(afterErr.threads.map((t) => t.id)).toEqual(['thr-valid'])
    expect(afterErr.turnsByThread['thr-deleted']).toBeUndefined()
    expect(afterErr.composerDraft).toBe('Resume old thread')
    expect(afterErr.composerContexts).toEqual([{ path: 'docs/spec.md', startLine: 1, endLine: 5 }])
    expect(afterErr.error).toContain('thread not found')

    // 2. Sending again seamlessly opens a fresh thread and succeeds.
    const okRetry = await sendCodexTurn(
      '/ws-h',
      afterErr.composerDraft,
      afterErr.composerContexts,
      failingPlat,
    )
    expect(okRetry).toBe(true)
    const recovered = getCodexState()
    expect(recovered.activeThreadId).toBeTruthy()
    expect(recovered.activeThreadId).not.toBe('thr-deleted')
    expect(recovered.error).toBeNull()

    // 3. Switching back to a valid historical thread clears any residual error and sends cleanly.
    selectCodexThread('thr-valid')
    expect(getCodexState().activeThreadId).toBe('thr-valid')
    expect(getCodexState().error).toBeNull()
    expect(await sendCodexTurn('/ws-h', 'Continue valid history', [], failingPlat)).toBe(true)
  })
})
