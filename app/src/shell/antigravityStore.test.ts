// Unit tests for Antigravity reactive store (ADR 0025, Issue #332):
// - Store-bound event subscription survives unmount
// - Fast-finish race guard prevents stuck streaming when turnCompleted arrives before promptStart resolves
// - Streaming deltas, tool calls, changed files, permission requests & rollback on IPC error

import { afterEach, describe, expect, it, vi } from 'vitest'
import { browserPlatform } from '../platform/browser'
import type { AntigravityEvent, AntigravityProbeResult, Platform } from '../platform/types'
import {
  applyAntigravityEvent,
  autoConnectAntigravity,
  cancelAntigravityPrompt,
  connectAntigravity,
  createAntigravitySession,
  disconnectAntigravity,
  flushAntigravityDeltas,
  getAntigravityState,
  loadAntigravitySession,
  onAntigravityWorkspaceChange,
  probeAntigravity,
  resetAntigravityStoreForTest,
  respondAntigravityPermission,
  selectAntigravitySession,
  sendAntigravityPrompt,
  setAntigravityMode,
  setAntigravityModel,
} from './antigravityStore'

function createMockPlatform() {
  const listeners = new Set<(ev: AntigravityEvent) => void>()
  const emit = (ev: AntigravityEvent) => {
    for (const l of listeners) l(ev)
  }

  const antigravityProbe = vi.fn(async (): Promise<AntigravityProbeResult> => ({
    available: true,
    binaryPath: '/Users/dev/.local/bin/agy',
    version: '1.6.1',
    authenticated: true,
    installHint: 'npm install -g @google/antigravity-cli',
  }))
  const antigravityConnect = vi.fn(async (workspaceRoot: string) => ({
    connected: true,
    workspaceRoot,
    protocolVersion: 1,
    agentName: 'Antigravity ACP Server',
    agentVersion: '1.6.1',
    sandboxEnabled: true,
    sessionId: 'sess-1',
    sessions: [
      { sessionId: 'sess-1', title: 'Initial Session', cwd: workspaceRoot, updatedAt: null },
    ],
    availableModels: [{ id: 'gemini-3-pro', name: 'Gemini 3 Pro', description: null }],
    currentModelId: 'gemini-3-pro',
  }))
  const antigravityDisconnect = vi.fn(async () => {})
  const antigravitySessionNew = vi.fn(async (workspaceRoot: string) => ({
    sessionId: 'sess-2',
    title: 'Second Session',
    cwd: workspaceRoot,
    updatedAt: null,
  }))
  const antigravityPromptStart = vi.fn(async (_ws: string, sessionId: string) => ({
    turnId: 'turn-1',
    sessionId,
  }))
  const antigravityPromptCancel = vi.fn(async () => {})
  const antigravityRespondPermission = vi.fn(async () => {})
  const onAntigravityEvent = vi.fn((cb: (ev: AntigravityEvent) => void) => {
    listeners.add(cb)
    return () => {
      listeners.delete(cb)
    }
  })

  const plat: Platform = {
    ...browserPlatform,
    antigravityProbe,
    antigravityConnect,
    antigravityDisconnect,
    antigravitySessionNew,
    antigravityPromptStart,
    antigravityPromptCancel,
    antigravityRespondPermission,
    onAntigravityEvent,
  }

  return {
    plat,
    emit,
    listeners,
    mocks: {
      antigravityProbe,
      antigravityConnect,
      antigravityDisconnect,
      antigravitySessionNew,
      antigravityPromptStart,
      antigravityPromptCancel,
      antigravityRespondPermission,
      onAntigravityEvent,
    },
  }
}

describe('antigravityStore (ADR 0025, Issue #332)', () => {
  afterEach(() => {
    resetAntigravityStoreForTest()
  })

  it('probes, connects, creates/switches sessions, streams deltas, tools, changed files, and permissions', async () => {
    const { plat, emit, mocks } = createMockPlatform()

    const probe = await probeAntigravity(plat)
    expect(probe.available).toBe(true)
    expect(getAntigravityState().probe?.version).toBe('1.6.1')

    expect(await connectAntigravity('/ws', plat)).toBe(true)
    expect(getAntigravityState().connectionStatus).toBe('connected')
    expect(getAntigravityState().activeSessionId).toBe('sess-1')
    expect(mocks.onAntigravityEvent).toHaveBeenCalledTimes(1)

    await sendAntigravityPrompt(
      '/ws',
      'Refactor heading',
      [{ relPath: 'docs/a.md', startLine: 2, endLine: 5 }],
      plat,
    )
    expect(getAntigravityState().activeTurnId).toBe('turn-1')

    emit({
      type: 'toolCall',
      sessionId: 'sess-1',
      turnId: 'turn-1',
      toolCallId: 'tc-1',
      title: 'Edit docs/a.md',
      kind: 'edit',
      status: 'in_progress',
      input: 'docs/a.md',
      output: null,
      locations: ['docs/a.md'],
    })
    emit({
      type: 'permissionRequest',
      requestId: 'perm-1',
      sessionId: 'sess-1',
      turnId: 'turn-1',
      toolCallId: 'tc-1',
      title: 'Allow editing docs/a.md',
      kind: 'edit',
      detail: 'write docs/a.md',
      locations: ['docs/a.md'],
      options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }],
    })

    expect(getAntigravityState().pendingPermissions).toHaveLength(1)
    await respondAntigravityPermission('perm-1', 'allow_once', plat)
    expect(mocks.antigravityRespondPermission).toHaveBeenCalledWith('perm-1', 'allow_once')
    expect(getAntigravityState().pendingPermissions).toHaveLength(0)

    emit({
      type: 'fileChanged',
      sessionId: 'sess-1',
      turnId: 'turn-1',
      relPath: 'docs/a.md',
      status: 'M',
    })
    emit({
      type: 'assistantDelta',
      sessionId: 'sess-1',
      turnId: 'turn-1',
      delta: 'Updated ',
    })
    emit({
      type: 'assistantDelta',
      sessionId: 'sess-1',
      turnId: 'turn-1',
      delta: 'successfully.',
    })
    emit({
      type: 'turnCompleted',
      sessionId: 'sess-1',
      turnId: 'turn-1',
      stopReason: 'end_turn',
    })

    const state = getAntigravityState()
    expect(state.activeTurnId).toBeNull()
    const msgs = state.messagesBySession['sess-1']
    expect(msgs).toHaveLength(2)
    expect(msgs[1].text).toBe('Updated successfully.')
    expect(msgs[1].streaming).toBe(false)
    expect(msgs[1].toolCalls).toHaveLength(1)
    expect(msgs[1].changedFiles).toEqual([{ relPath: 'docs/a.md', status: 'M' }])

    // Create & switch sessions
    const created = await createAntigravitySession('/ws', plat)
    expect(created?.sessionId).toBe('sess-2')
    expect(getAntigravityState().activeSessionId).toBe('sess-2')
    selectAntigravitySession('sess-1')
    expect(getAntigravityState().activeSessionId).toBe('sess-1')

    await disconnectAntigravity(plat)
    expect(getAntigravityState().connectionStatus).toBe('disconnected')
  })

  it('guards against fast-finish race when turnCompleted arrives before promptStart resolves', async () => {
    const { plat, emit, mocks } = createMockPlatform()
    await connectAntigravity('/ws', plat)

    mocks.antigravityPromptStart.mockImplementationOnce(async (_ws, sessionId) => {
      emit({
        type: 'assistantDelta',
        sessionId,
        turnId: 'turn-fast',
        delta: 'Instant reply',
      })
      emit({
        type: 'turnCompleted',
        sessionId,
        turnId: 'turn-fast',
        stopReason: 'end_turn',
      })
      return { turnId: 'turn-fast', sessionId }
    })

    await sendAntigravityPrompt('/ws', 'Ping', [], plat)
    const state = getAntigravityState()
    expect(state.activeTurnId).toBeNull()
    const assistant = state.messagesBySession['sess-1'].find((m) => m.role === 'assistant')
    expect(assistant?.text).toBe('Instant reply')
    expect(assistant?.streaming).toBe(false)
  })

  it('restores permission card if respond IPC fails and clears activeTurnId on cancel', async () => {
    const { plat, emit, mocks } = createMockPlatform()
    await connectAntigravity('/ws', plat)
    await sendAntigravityPrompt('/ws', 'Run command', [], plat)

    emit({
      type: 'permissionRequest',
      requestId: 'perm-err',
      sessionId: 'sess-1',
      turnId: 'turn-1',
      toolCallId: 'tc-2',
      title: 'Run shell',
      kind: 'execute',
      detail: 'echo hi',
      locations: [],
      options: [],
    })
    mocks.antigravityRespondPermission.mockRejectedValueOnce(new Error('IPC lost'))
    await respondAntigravityPermission('perm-err', 'allow_once', plat)
    expect(getAntigravityState().pendingPermissions).toHaveLength(1)

    await cancelAntigravityPrompt(plat)
    expect(mocks.antigravityPromptCancel).toHaveBeenCalledWith('sess-1')
    expect(getAntigravityState().activeTurnId).toBeNull()
    expect(getAntigravityState().pendingPermissions).toHaveLength(0)
  })

  it('disconnects old subprocess and resets state on workspace switch and workspace close (null)', async () => {
    const { plat, emit, mocks } = createMockPlatform()
    await connectAntigravity('/ws-a', plat)
    await sendAntigravityPrompt('/ws-a', 'Hello A', [], plat)
    emit({
      type: 'permissionRequest',
      requestId: 'perm-a',
      sessionId: 'sess-1',
      turnId: 'turn-1',
      toolCallId: 'tc-a',
      title: 'Edit in ws-a',
      kind: 'edit',
      detail: null,
      locations: ['a.md'],
      options: [],
    })
    expect(getAntigravityState().connectionStatus).toBe('connected')
    expect(getAntigravityState().pendingPermissions).toHaveLength(1)

    // Switch to another workspace (even with panel unmounted)
    await onAntigravityWorkspaceChange('/ws-b', plat)
    expect(mocks.antigravityDisconnect).toHaveBeenCalledTimes(1)
    let st = getAntigravityState()
    expect(st.workspaceRoot).toBe('/ws-b')
    expect(st.connectionStatus).toBe('disconnected')
    expect(st.sessions).toEqual([])
    expect(st.activeSessionId).toBeNull()
    expect(st.messagesBySession).toEqual({})
    expect(st.pendingPermissions).toEqual([])

    // Reconnect in ws-b, then close workspace (null)
    await connectAntigravity('/ws-b', plat)
    expect(getAntigravityState().connectionStatus).toBe('connected')
    await onAntigravityWorkspaceChange(null, plat)
    expect(mocks.antigravityDisconnect).toHaveBeenCalledTimes(2)
    st = getAntigravityState()
    expect(st.workspaceRoot).toBeNull()
    expect(st.connectionStatus).toBe('disconnected')
    expect(st.sessions).toEqual([])
    expect(st.availableModels).toEqual([])

    // Defensive check when a lightweight test platform omits antigravityDisconnect
    const partialPlat = { ...plat, antigravityDisconnect: undefined } as unknown as Platform
    await expect(onAntigravityWorkspaceChange('/ws-c', partialPlat)).resolves.toBeUndefined()
    expect(getAntigravityState().workspaceRoot).toBe('/ws-c')
  })

  it('auto-connects once per workspace root, avoids loops on error/authRequired/missing CLI, respects manualDisconnect, and resets on workspace switch (Issue #347)', async () => {
    // 1. Happy path: probe -> connect once per workspace root.
    const { plat, mocks } = createMockPlatform()
    expect(await autoConnectAntigravity('/ws-1', plat)).toBe(true)
    expect(mocks.antigravityProbe).toHaveBeenCalledTimes(1)
    expect(mocks.antigravityConnect).toHaveBeenCalledTimes(1)
    expect(getAntigravityState().connectionStatus).toBe('connected')
    expect(getAntigravityState().autoConnectAttemptedRoot).toBe('/ws-1')
    expect(getAntigravityState().autoConnecting).toBe(false)

    // Manual disconnect sets manualDisconnect = true and blocks auto-reconnect.
    await disconnectAntigravity(plat)
    expect(getAntigravityState().manualDisconnect).toBe(true)
    expect(await autoConnectAntigravity('/ws-1', plat)).toBe(false)
    expect(mocks.antigravityConnect).toHaveBeenCalledTimes(1)

    // Switching workspace resets flags and restores auto-connect for the new workspace.
    await onAntigravityWorkspaceChange('/ws-2', plat)
    expect(getAntigravityState().manualDisconnect).toBe(false)
    expect(getAntigravityState().autoConnectAttemptedRoot).toBeNull()
    expect(await autoConnectAntigravity('/ws-2', plat)).toBe(true)
    expect(mocks.antigravityConnect).toHaveBeenCalledTimes(2)
    expect(mocks.antigravityConnect).toHaveBeenLastCalledWith('/ws-2')

    // 2. Auth failure / general error -> attempts at most 1 time for same workspace root.
    resetAntigravityStoreForTest()
    const failHarness = createMockPlatform()
    failHarness.mocks.antigravityConnect.mockRejectedValueOnce(
      new Error('unauthenticated: please run agy login'),
    )
    expect(await autoConnectAntigravity('/ws-err', failHarness.plat)).toBe(false)
    expect(getAntigravityState().connectionStatus).toBe('error')
    expect(getAntigravityState().authRequired).toBe(true)
    expect(getAntigravityState().autoConnectAttemptedRoot).toBe('/ws-err')
    // Second call on same root MUST NOT retry.
    expect(await autoConnectAntigravity('/ws-err', failHarness.plat)).toBe(false)
    expect(failHarness.mocks.antigravityConnect).toHaveBeenCalledTimes(1)

    // Manual connect clears manualDisconnect / succeeds cleanly when user retries.
    expect(await connectAntigravity('/ws-err', failHarness.plat)).toBe(true)
    expect(getAntigravityState().connectionStatus).toBe('connected')

    // 3. Probe reports installed but not authenticated -> stays in Empty State C without spawning connect.
    resetAntigravityStoreForTest()
    const unauthHarness = createMockPlatform()
    unauthHarness.mocks.antigravityProbe.mockResolvedValueOnce({
      available: true,
      binaryPath: '/usr/local/bin/agy',
      version: '1.6.1',
      authenticated: false,
      installHint: 'npm install -g @google/antigravity-cli',
    })
    expect(await autoConnectAntigravity('/ws-unauth', unauthHarness.plat)).toBe(false)
    expect(unauthHarness.mocks.antigravityConnect).not.toHaveBeenCalled()
    expect(getAntigravityState().authRequired).toBe(true)
    expect(getAntigravityState().autoConnectAttemptedRoot).toBe('/ws-unauth')

    // 4. CLI not installed -> never calls connect.
    resetAntigravityStoreForTest()
    const missingHarness = createMockPlatform()
    missingHarness.mocks.antigravityProbe.mockResolvedValueOnce({
      available: false,
      binaryPath: null,
      version: null,
      authenticated: false,
      installHint: 'npm install -g @google/antigravity-cli',
    })
    expect(await autoConnectAntigravity('/ws-missing', missingHarness.plat)).toBe(false)
    expect(missingHarness.mocks.antigravityConnect).not.toHaveBeenCalled()
    expect(getAntigravityState().connectionStatus).toBe('disconnected')
    expect(getAntigravityState().autoConnectAttemptedRoot).toBe('/ws-missing')
  })

  it('loads historical sessions with replay/inline messages, batches thinking deltas, and updates dynamic models & modes (Issue #358)', async () => {
    const { plat, emit } = createMockPlatform()
    const antigravitySessionLoad = vi.fn(async (workspaceRoot: string, sessionId: string) => {
      if (sessionId === 'sess-replay') {
        emit({ type: 'userMessageReplay', sessionId, text: 'Replayed user msg' })
        emit({ type: 'thinkingDelta', sessionId, turnId: 'replay-t1', delta: 'Replayed thought' })
        emit({ type: 'assistantDelta', sessionId, turnId: 'replay-t1', delta: 'Replayed reply' })
        return {
          sessionId,
          title: 'Replay Session',
          cwd: workspaceRoot,
          availableModels: [{ id: 'm-1', name: 'Model 1', description: null }],
          currentModelId: 'm-1',
          availableModes: [{ id: 'plan', name: 'Plan', description: null }],
          currentModeId: 'plan',
          messages: [],
        }
      }
      return {
        sessionId,
        title: 'Inline Session',
        cwd: workspaceRoot,
        availableModels: [],
        currentModelId: null,
        availableModes: [],
        currentModeId: null,
        messages: [
          { role: 'user', text: 'Inline user' },
          { role: 'assistant', text: 'Inline assistant', thinking: 'Inline thought' },
        ],
      }
    })
    const antigravitySetConfig = vi.fn(async () => {})
    const fullPlat: Platform = { ...plat, antigravitySessionLoad, antigravitySetConfig }

    await connectAntigravity('/ws', fullPlat)

    // 1. Replay-based session/load
    expect(await loadAntigravitySession('/ws', 'sess-replay', fullPlat)).toBe(true)
    const afterReplay = getAntigravityState()
    expect(afterReplay.activeSessionId).toBe('sess-replay')
    expect(afterReplay.currentModelId).toBe('m-1')
    expect(afterReplay.currentModeId).toBe('plan')
    const replayMsgs = afterReplay.messagesBySession['sess-replay']
    expect(replayMsgs).toHaveLength(2)
    expect(replayMsgs[0].text).toBe('Replayed user msg')
    expect(replayMsgs[1].thinking).toBe('Replayed thought')
    expect(replayMsgs[1].text).toBe('Replayed reply')
    expect(replayMsgs[1].streaming).toBe(false)

    // 2. Inline-messages session/load (e.g. session/resume fallback)
    expect(await loadAntigravitySession('/ws', 'sess-inline', fullPlat)).toBe(true)
    const inlineMsgs = getAntigravityState().messagesBySession['sess-inline']
    expect(inlineMsgs).toHaveLength(2)
    expect(inlineMsgs[1].thinking).toBe('Inline thought')

    // 3. Live thinkingDelta + configUpdated + model/mode setters
    applyAntigravityEvent({
      type: 'thinkingDelta',
      sessionId: 'sess-inline',
      turnId: 'turn-live',
      delta: 'Live reasoning...',
    })
    flushAntigravityDeltas()
    expect(
      getAntigravityState().messagesBySession['sess-inline'].find((m) => m.turnId === 'turn-live')
        ?.thinking,
    ).toBe('Live reasoning...')

    applyAntigravityEvent({
      type: 'configUpdated',
      sessionId: 'sess-inline',
      currentModelId: 'm-2',
      currentModeId: 'code',
      availableModels: [{ id: 'm-2', name: 'Model 2', description: null }],
      availableModes: [{ id: 'code', name: 'Code', description: null }],
    })
    expect(getAntigravityState().currentModelId).toBe('m-2')
    expect(getAntigravityState().currentModeId).toBe('code')

    await setAntigravityModel('/ws', 'm-2', fullPlat)
    await setAntigravityMode('/ws', 'code', fullPlat)
    expect(antigravitySetConfig).toHaveBeenCalledWith('/ws', 'sess-inline', { modelId: 'm-2' })
    expect(antigravitySetConfig).toHaveBeenCalledWith('/ws', 'sess-inline', { modeId: 'code' })
  })
})
