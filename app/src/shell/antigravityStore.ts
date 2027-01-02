// External reactive store for Antigravity CLI (`agy acp`) panel (ADR 0025, Issue #332).
//
// Event subscriptions are bound to the store/connection lifecycle — NEVER torn
// down on panel unmount — so switching sidebar tabs keeps streaming deltas,
// turn completion, and the icon-rail amber permission badge live.

import { platform } from '../platform'
import type {
  AntigravityEvent,
  AntigravityFileRef,
  AntigravityModeInfo,
  AntigravityModelInfo,
  AntigravityPermissionDecision,
  AntigravityPermissionOption,
  AntigravityProbeResult,
  AntigravitySessionSummary,
  Platform,
} from '../platform/types'

export type AntigravityConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error'

export interface AntigravityToolCallItem {
  toolCallId: string
  title: string
  kind: string
  status: string
  input: string | null
  output: string | null
  locations: string[]
}

export interface AntigravityChangedFile {
  relPath: string
  status: string
}

export interface AntigravityMessage {
  id: string
  role: 'user' | 'assistant'
  turnId?: string
  text: string
  thinking?: string
  thinkingStartedAt?: number
  thinkingDurationMs?: number | null
  fileRefs?: AntigravityFileRef[]
  streaming?: boolean
  toolCalls?: AntigravityToolCallItem[]
  changedFiles?: AntigravityChangedFile[]
  error?: string | null
  authRequired?: boolean
  createdAt: number
}

export interface AntigravityPendingPermission {
  requestId: string
  sessionId: string
  turnId: string | null
  toolCallId: string
  title: string
  kind: string
  detail: string | null
  locations: string[]
  options: AntigravityPermissionOption[]
}

export interface AntigravityStoreState {
  workspaceRoot: string | null
  probe: AntigravityProbeResult | null
  probing: boolean
  connectionStatus: AntigravityConnectionStatus
  connectionError: string | null
  authRequired: boolean
  agentName: string | null
  agentVersion: string | null
  sandboxEnabled: boolean
  availableModels: AntigravityModelInfo[]
  currentModelId: string | null
  availableModes: AntigravityModeInfo[]
  currentModeId: string | null
  sessions: AntigravitySessionSummary[]
  activeSessionId: string | null
  loadingSessionId: string | null
  loadedSessionIds: Record<string, true>
  messagesBySession: Record<string, AntigravityMessage[]>
  activeTurnId: string | null
  activeTurnSessionId: string | null
  pendingPermissions: AntigravityPendingPermission[]
  busyAction: string | null
  composerDraft: string
  composerAttachments: AntigravityFileRef[]
  composerFocusSeq: number
  autoConnectAttemptedRoot: string | null
  manualDisconnect: boolean
  autoConnecting: boolean
}

function createInitialState(): AntigravityStoreState {
  return {
    workspaceRoot: null,
    probe: null,
    probing: false,
    connectionStatus: 'disconnected',
    connectionError: null,
    authRequired: false,
    agentName: null,
    agentVersion: null,
    sandboxEnabled: true,
    availableModels: [],
    currentModelId: null,
    availableModes: [],
    currentModeId: null,
    sessions: [],
    activeSessionId: null,
    loadingSessionId: null,
    loadedSessionIds: {},
    messagesBySession: {},
    activeTurnId: null,
    activeTurnSessionId: null,
    pendingPermissions: [],
    busyAction: null,
    composerDraft: '',
    composerAttachments: [],
    composerFocusSeq: 0,
    autoConnectAttemptedRoot: null,
    manualDisconnect: false,
    autoConnecting: false,
  }
}

const DELTA_BATCH_MS = 32

let state: AntigravityStoreState = createInitialState()
const listeners = new Set<() => void>()
const completedTurnIds = new Set<string>()
let msgSeq = 0
let subscribedPlatform: Platform | null = null
let unsubscribePlatformEvents: (() => void) | null = null
const pendingDeltas = new Map<
  string,
  { sessionId: string; turnId: string; delta: string; thinkingDelta: string }
>()
let deltaFlushTimer: ReturnType<typeof setTimeout> | null = null

function clearDeltaTimer(): void {
  if (deltaFlushTimer !== null) {
    clearTimeout(deltaFlushTimer)
    deltaFlushTimer = null
  }
}

function applyDeltaBatchToState(
  entries: Iterable<{
    sessionId: string
    turnId: string
    delta: string
    thinkingDelta: string
  }>,
): boolean {
  let nextMessagesBySession: Record<string, AntigravityMessage[]> | null = null
  const now = Date.now()
  for (const entry of entries) {
    if (!entry.delta && !entry.thinkingDelta) continue
    const baseMap: Record<string, AntigravityMessage[]> =
      nextMessagesBySession ?? state.messagesBySession
    const { list, index } = ensureAssistantMessage(baseMap, entry.sessionId, entry.turnId)
    const target = list[index]
    const nextThinking = entry.thinkingDelta
      ? (target.thinking ?? '') + entry.thinkingDelta
      : target.thinking
    const thinkingStartedAt =
      entry.thinkingDelta && target.thinkingStartedAt === undefined ? now : target.thinkingStartedAt
    // Finalize thinking duration once visible answer text starts arriving.
    const thinkingDurationMs =
      entry.delta && target.thinking && target.thinkingDurationMs == null && thinkingStartedAt
        ? Math.max(0, now - thinkingStartedAt)
        : target.thinkingDurationMs
    list[index] = {
      ...target,
      text: target.text + entry.delta,
      ...(nextThinking !== undefined ? { thinking: nextThinking } : {}),
      ...(thinkingStartedAt !== undefined ? { thinkingStartedAt } : {}),
      ...(thinkingDurationMs !== undefined ? { thinkingDurationMs } : {}),
      streaming: !completedTurnIds.has(entry.turnId),
    }
    nextMessagesBySession = {
      ...baseMap,
      [entry.sessionId]: list,
    }
  }
  if (!nextMessagesBySession) return false
  state = {
    ...state,
    messagesBySession: nextMessagesBySession,
  }
  return true
}

/**
 * Synchronously flushes any buffered streaming `assistantDelta` chunks into store
 * state and notifies subscribers (safe no-op when buffer is empty).
 */
export function flushAntigravityDeltas(notify = true): void {
  clearDeltaTimer()
  if (pendingDeltas.size === 0) return
  const batch = Array.from(pendingDeltas.values())
  pendingDeltas.clear()
  if (applyDeltaBatchToState(batch) && notify) {
    emit()
  }
}

function scheduleDeltaCooldown(): void {
  if (deltaFlushTimer !== null) return
  deltaFlushTimer = setTimeout(() => {
    deltaFlushTimer = null
    if (pendingDeltas.size === 0) return
    const batch = Array.from(pendingDeltas.values())
    pendingDeltas.clear()
    if (applyDeltaBatchToState(batch)) {
      emit()
      scheduleDeltaCooldown()
    }
  }, DELTA_BATCH_MS)
}

function emit(): void {
  for (const listener of listeners) listener()
}

function nextMessageId(prefix: string): string {
  msgSeq += 1
  return `${prefix}-${msgSeq}`
}

export function getAntigravityState(): AntigravityStoreState {
  return state
}

export function subscribeAntigravity(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Idempotently binds the `antigravity-event` listener to the store lifecycle
 * (never unsubscribed on panel unmount). Safe to call repeatedly.
 */
export function ensureAntigravityEventsSubscribed(plat: Platform = platform): void {
  if (subscribedPlatform === plat && unsubscribePlatformEvents) return
  if (unsubscribePlatformEvents) {
    unsubscribePlatformEvents()
    unsubscribePlatformEvents = null
  }
  subscribedPlatform = plat
  unsubscribePlatformEvents = plat.onAntigravityEvent((event) => {
    applyAntigravityEvent(event)
  })
}

function teardownEventSubscription(): void {
  if (unsubscribePlatformEvents) {
    unsubscribePlatformEvents()
    unsubscribePlatformEvents = null
  }
  subscribedPlatform = null
}

function ensureAssistantMessage(
  messagesBySession: Record<string, AntigravityMessage[]>,
  sessionId: string,
  turnId: string,
): { list: AntigravityMessage[]; index: number } {
  const existing = messagesBySession[sessionId] ? [...messagesBySession[sessionId]] : []
  const idx = existing.findIndex((m) => m.role === 'assistant' && m.turnId === turnId)
  if (idx >= 0) {
    return { list: existing, index: idx }
  }
  const created: AntigravityMessage = {
    id: nextMessageId('agy-asst'),
    role: 'assistant',
    turnId,
    text: '',
    streaming: true,
    toolCalls: [],
    changedFiles: [],
    error: null,
    createdAt: Date.now(),
  }
  existing.push(created)
  return { list: existing, index: existing.length - 1 }
}

/** Pure-ish reducer entrypoint also exposed for deterministic unit tests. */
export function applyAntigravityEvent(event: AntigravityEvent): void {
  if (event.type === 'assistantDelta' || event.type === 'thinkingDelta') {
    if (!event.delta) return
    const textDelta = event.type === 'assistantDelta' ? event.delta : ''
    const thinkDelta = event.type === 'thinkingDelta' ? event.delta : ''
    // Leading-edge + 32ms trailing-edge batching: first token paints immediately
    // with zero latency, while high-frequency streaming bursts coalesce into <=30fps updates.
    if (deltaFlushTimer === null && pendingDeltas.size === 0) {
      if (
        applyDeltaBatchToState([
          {
            sessionId: event.sessionId,
            turnId: event.turnId,
            delta: textDelta,
            thinkingDelta: thinkDelta,
          },
        ])
      ) {
        emit()
      }
      scheduleDeltaCooldown()
      return
    }
    const key = `${event.sessionId}\0${event.turnId}`
    const prev = pendingDeltas.get(key)
    if (prev) {
      prev.delta += textDelta
      prev.thinkingDelta += thinkDelta
    } else {
      pendingDeltas.set(key, {
        sessionId: event.sessionId,
        turnId: event.turnId,
        delta: textDelta,
        thinkingDelta: thinkDelta,
      })
    }
    scheduleDeltaCooldown()
    return
  }

  // Flush any buffered text deltas synchronously BEFORE applying non-delta events
  // so ordering with toolCall / fileChanged / permissionRequest / turnCompleted is exact.
  flushAntigravityDeltas(false)

  switch (event.type) {
    case 'userMessageReplay': {
      if (!event.text) return
      const existing = state.messagesBySession[event.sessionId]
        ? [...state.messagesBySession[event.sessionId]]
        : []
      const last = existing[existing.length - 1]
      if (last && last.role === 'user' && last.turnId === 'replay') {
        existing[existing.length - 1] = { ...last, text: last.text + event.text }
      } else {
        existing.push({
          id: nextMessageId('agy-user-replay'),
          role: 'user',
          turnId: 'replay',
          text: event.text,
          createdAt: Date.now(),
        })
      }
      state = {
        ...state,
        messagesBySession: {
          ...state.messagesBySession,
          [event.sessionId]: existing,
        },
      }
      emit()
      return
    }
    case 'configUpdated': {
      state = {
        ...state,
        ...(event.availableModels ? { availableModels: event.availableModels } : {}),
        ...(event.currentModelId !== null ? { currentModelId: event.currentModelId } : {}),
        ...(event.availableModes ? { availableModes: event.availableModes } : {}),
        ...(event.currentModeId !== null ? { currentModeId: event.currentModeId } : {}),
      }
      emit()
      return
    }
    case 'statusChanged': {
      const disconnected = event.status === 'disconnected'
      state = {
        ...state,
        connectionStatus: event.status,
        connectionError: event.message,
        ...(disconnected
          ? {
              activeTurnId: null,
              activeTurnSessionId: null,
              pendingPermissions: [],
            }
          : {}),
      }
      emit()
      return
    }
    case 'sessionUpdated': {
      if (!event.title) return
      const nextSessions = state.sessions.map((s) =>
        s.sessionId === event.sessionId ? { ...s, title: event.title! } : s,
      )
      state = { ...state, sessions: nextSessions }
      emit()
      return
    }
    case 'toolCall': {
      const { list, index } = ensureAssistantMessage(
        state.messagesBySession,
        event.sessionId,
        event.turnId,
      )
      const target = list[index]
      const tools = [...(target.toolCalls ?? [])]
      const existingIdx = tools.findIndex((tc) => tc.toolCallId === event.toolCallId)
      const nextItem: AntigravityToolCallItem = {
        toolCallId: event.toolCallId,
        title: event.title,
        kind: event.kind,
        status: event.status,
        input: event.input ?? (existingIdx >= 0 ? tools[existingIdx].input : null),
        output: event.output ?? (existingIdx >= 0 ? tools[existingIdx].output : null),
        locations:
          event.locations.length > 0
            ? event.locations
            : existingIdx >= 0
              ? tools[existingIdx].locations
              : [],
      }
      if (existingIdx >= 0) tools[existingIdx] = nextItem
      else tools.push(nextItem)

      list[index] = { ...target, toolCalls: tools }
      state = {
        ...state,
        messagesBySession: {
          ...state.messagesBySession,
          [event.sessionId]: list,
        },
      }
      emit()
      return
    }
    case 'fileChanged': {
      const { list, index } = ensureAssistantMessage(
        state.messagesBySession,
        event.sessionId,
        event.turnId,
      )
      const target = list[index]
      const files = [...(target.changedFiles ?? [])]
      const existingIdx = files.findIndex((f) => f.relPath === event.relPath)
      if (existingIdx >= 0) {
        files[existingIdx] = { relPath: event.relPath, status: event.status }
      } else {
        files.push({ relPath: event.relPath, status: event.status })
      }
      list[index] = { ...target, changedFiles: files }
      state = {
        ...state,
        messagesBySession: {
          ...state.messagesBySession,
          [event.sessionId]: list,
        },
      }
      emit()
      return
    }
    case 'permissionRequest': {
      const exists = state.pendingPermissions.some((p) => p.requestId === event.requestId)
      if (exists) return
      const nextPerms: AntigravityPendingPermission[] = [
        ...state.pendingPermissions,
        {
          requestId: event.requestId,
          sessionId: event.sessionId,
          turnId: event.turnId,
          toolCallId: event.toolCallId,
          title: event.title,
          kind: event.kind,
          detail: event.detail,
          locations: event.locations,
          options: event.options,
        },
      ]
      state = { ...state, pendingPermissions: nextPerms }
      emit()
      return
    }
    case 'turnCompleted': {
      completedTurnIds.add(event.turnId)
      const existing = state.messagesBySession[event.sessionId]
      const now = Date.now()
      const nextMessagesBySession = existing
        ? {
            ...state.messagesBySession,
            [event.sessionId]: existing.map((m) =>
              m.role === 'assistant' && m.turnId === event.turnId
                ? {
                    ...m,
                    streaming: false,
                    ...(m.thinking && m.thinkingDurationMs == null && m.thinkingStartedAt
                      ? { thinkingDurationMs: Math.max(0, now - m.thinkingStartedAt) }
                      : {}),
                  }
                : m,
            ),
          }
        : state.messagesBySession
      const clearingActive = state.activeTurnId === event.turnId
      state = {
        ...state,
        messagesBySession: nextMessagesBySession,
        activeTurnId: clearingActive ? null : state.activeTurnId,
        activeTurnSessionId: clearingActive ? null : state.activeTurnSessionId,
        pendingPermissions: state.pendingPermissions.filter((p) => p.turnId !== event.turnId),
      }
      emit()
      return
    }
    case 'turnError': {
      if (event.turnId) completedTurnIds.add(event.turnId)
      const targetTurnId = event.turnId ?? state.activeTurnId ?? nextMessageId('err')
      const { list, index } = ensureAssistantMessage(
        state.messagesBySession,
        event.sessionId,
        targetTurnId,
      )
      list[index] = {
        ...list[index],
        streaming: false,
        error: event.message,
        authRequired: event.authRequired,
      }
      const clearingActive = !event.turnId || state.activeTurnId === event.turnId
      state = {
        ...state,
        authRequired: state.authRequired || event.authRequired,
        messagesBySession: {
          ...state.messagesBySession,
          [event.sessionId]: list,
        },
        activeTurnId: clearingActive ? null : state.activeTurnId,
        activeTurnSessionId: clearingActive ? null : state.activeTurnSessionId,
        pendingPermissions: state.pendingPermissions.filter((p) => p.sessionId !== event.sessionId),
      }
      emit()
    }
  }
}

export async function probeAntigravity(plat: Platform = platform): Promise<AntigravityProbeResult> {
  state = { ...state, probing: true }
  emit()
  try {
    const result = await plat.antigravityProbe()
    state = {
      ...state,
      probe: result,
      probing: false,
      authRequired: result.available ? !result.authenticated && state.authRequired : false,
    }
    emit()
    return result
  } catch (err) {
    const fallback: AntigravityProbeResult = {
      available: false,
      binaryPath: null,
      version: null,
      authenticated: false,
      installHint: 'npm install -g @google/antigravity-cli || brew install antigravity-cli',
    }
    state = {
      ...state,
      probe: fallback,
      probing: false,
      connectionError: err instanceof Error ? err.message : String(err),
    }
    emit()
    return fallback
  }
}

export async function connectAntigravity(
  workspaceRoot: string,
  plat: Platform = platform,
): Promise<boolean> {
  ensureAntigravityEventsSubscribed(plat)
  const switchingWorkspace = state.workspaceRoot !== null && state.workspaceRoot !== workspaceRoot
  state = {
    ...state,
    workspaceRoot,
    connectionStatus: 'connecting',
    connectionError: null,
    authRequired: false,
    busyAction: 'connect',
    manualDisconnect: false,
    autoConnectAttemptedRoot: workspaceRoot,
    ...(switchingWorkspace
      ? {
          sessions: [],
          activeSessionId: null,
          messagesBySession: {},
          activeTurnId: null,
          activeTurnSessionId: null,
          pendingPermissions: [],
        }
      : {}),
  }
  emit()

  try {
    const res = await plat.antigravityConnect(workspaceRoot)
    const sessions =
      res.sessions.length > 0
        ? res.sessions
        : [
            {
              sessionId: res.sessionId,
              title: `Session ${res.sessionId.slice(0, 8)}`,
              cwd: workspaceRoot,
              updatedAt: null,
            },
          ]
    state = {
      ...state,
      workspaceRoot: res.workspaceRoot,
      connectionStatus: 'connected',
      connectionError: null,
      authRequired: false,
      agentName: res.agentName,
      agentVersion: res.agentVersion,
      sandboxEnabled: res.sandboxEnabled,
      availableModels: res.availableModels ?? [],
      currentModelId: res.currentModelId ?? null,
      availableModes: res.availableModes ?? [],
      currentModeId: res.currentModeId ?? null,
      sessions,
      activeSessionId: res.sessionId,
      loadingSessionId: null,
      loadedSessionIds: { ...state.loadedSessionIds, [res.sessionId]: true },
      busyAction: null,
      autoConnecting: false,
    }
    emit()
    return true
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const lower = msg.toLowerCase()
    const authRequired =
      lower.includes('auth') ||
      lower.includes('login') ||
      lower.includes('unauthenticated') ||
      lower.includes('credential')
    state = {
      ...state,
      connectionStatus: 'error',
      connectionError: msg,
      authRequired,
      busyAction: null,
      autoConnecting: false,
    }
    emit()
    return false
  }
}

/**
 * Automatically probes (if needed) and connects Antigravity CLI for `workspaceRoot`
 * at most once per workspace root, respecting manual disconnect and avoiding loops
 * on missing CLI, unauthenticated state, or connection failure (Issue #347).
 */
export async function autoConnectAntigravity(
  workspaceRoot: string,
  plat: Platform = platform,
): Promise<boolean> {
  if (!workspaceRoot) return false
  if (state.connectionStatus === 'connected') return true
  if (
    state.probing ||
    state.connectionStatus === 'connecting' ||
    state.busyAction !== null ||
    state.autoConnecting
  ) {
    return false
  }
  if (state.manualDisconnect) return false
  if (state.autoConnectAttemptedRoot === workspaceRoot) return false

  state = {
    ...state,
    autoConnectAttemptedRoot: workspaceRoot,
    autoConnecting: true,
  }
  emit()

  try {
    let probe = state.probe
    if (probe === null) {
      probe = await probeAntigravity(plat)
    }
    const fresh = getAntigravityState()
    if (fresh.manualDisconnect || fresh.autoConnectAttemptedRoot !== workspaceRoot) {
      return false
    }
    if (fresh.connectionStatus === 'connected') return true
    if (!probe.available) {
      return false
    }
    if (probe.authenticated === false) {
      state = {
        ...state,
        authRequired: true,
        autoConnecting: false,
      }
      emit()
      return false
    }
    return await connectAntigravity(workspaceRoot, plat)
  } finally {
    if (state.autoConnecting) {
      state = { ...state, autoConnecting: false }
      emit()
    }
  }
}

export async function disconnectAntigravity(plat: Platform = platform): Promise<void> {
  flushAntigravityDeltas(false)
  state = { ...state, busyAction: 'disconnect', manualDisconnect: true, autoConnecting: false }
  emit()
  try {
    if (typeof plat.antigravityDisconnect === 'function') {
      await plat.antigravityDisconnect()
    }
  } finally {
    teardownEventSubscription()
    state = {
      ...state,
      connectionStatus: 'disconnected',
      connectionError: null,
      activeTurnId: null,
      activeTurnSessionId: null,
      pendingPermissions: [],
      busyAction: null,
      manualDisconnect: true,
      autoConnecting: false,
    }
    emit()
  }
}

/**
 * Tears down any active Antigravity ACP subprocess and resets workspace-bound
 * sessions/messages/permissions whenever the workspace root changes or closes
 * (`nextRoot === null`), even while `AntigravityPanel` is unmounted.
 */
export async function onAntigravityWorkspaceChange(
  nextRoot: string | null,
  plat: Platform = platform,
): Promise<void> {
  const sameRoot = state.workspaceRoot === nextRoot
  const attemptedChanged =
    state.autoConnectAttemptedRoot !== null && state.autoConnectAttemptedRoot !== nextRoot
  const closingWithFlags =
    nextRoot === null && (state.autoConnectAttemptedRoot !== null || state.manualDisconnect)
  if (sameRoot && !attemptedChanged && !closingWithFlags) return

  const hadLiveConnection =
    state.connectionStatus === 'connected' ||
    state.connectionStatus === 'connecting' ||
    state.workspaceRoot !== null
  const willDisconnect = hadLiveConnection && typeof plat.antigravityDisconnect === 'function'

  teardownEventSubscription()
  state = {
    ...state,
    workspaceRoot: nextRoot,
    connectionStatus: 'disconnected',
    connectionError: null,
    authRequired: false,
    agentName: null,
    agentVersion: null,
    availableModels: [],
    currentModelId: null,
    availableModes: [],
    currentModeId: null,
    sessions: [],
    activeSessionId: null,
    loadingSessionId: null,
    loadedSessionIds: {},
    messagesBySession: {},
    activeTurnId: null,
    activeTurnSessionId: null,
    pendingPermissions: [],
    busyAction: willDisconnect ? 'disconnect' : null,
    autoConnectAttemptedRoot: null,
    manualDisconnect: false,
    autoConnecting: false,
  }
  emit()

  if (willDisconnect) {
    try {
      await plat.antigravityDisconnect()
    } catch {
      /* best-effort subprocess cleanup on workspace switch/close */
    } finally {
      if (state.busyAction === 'disconnect') {
        state = { ...state, busyAction: null }
        emit()
      }
    }
  }
}

export async function createAntigravitySession(
  workspaceRoot: string,
  plat: Platform = platform,
): Promise<AntigravitySessionSummary | null> {
  if (state.connectionStatus !== 'connected') {
    const ok = await connectAntigravity(workspaceRoot, plat)
    if (!ok) return null
    return state.sessions.find((s) => s.sessionId === state.activeSessionId) ?? null
  }
  state = { ...state, busyAction: 'sessionNew' }
  emit()
  try {
    const summary = await plat.antigravitySessionNew(workspaceRoot)
    const deduped = [summary, ...state.sessions.filter((s) => s.sessionId !== summary.sessionId)]
    state = {
      ...state,
      sessions: deduped,
      activeSessionId: summary.sessionId,
      availableModels:
        summary.availableModels && summary.availableModels.length > 0
          ? summary.availableModels
          : state.availableModels,
      currentModelId:
        summary.currentModelId !== undefined ? summary.currentModelId : state.currentModelId,
      availableModes:
        summary.availableModes && summary.availableModes.length > 0
          ? summary.availableModes
          : state.availableModes,
      currentModeId:
        summary.currentModeId !== undefined ? summary.currentModeId : state.currentModeId,
      loadedSessionIds: { ...state.loadedSessionIds, [summary.sessionId]: true },
      busyAction: null,
    }
    emit()
    return summary
  } catch (err) {
    state = {
      ...state,
      connectionError: err instanceof Error ? err.message : String(err),
      busyAction: null,
    }
    emit()
    return null
  }
}

export async function loadAntigravitySession(
  workspaceRoot: string,
  sessionId: string,
  plat: Platform = platform,
): Promise<boolean> {
  if (!workspaceRoot || !sessionId) return false
  ensureAntigravityEventsSubscribed(plat)

  if (state.connectionStatus !== 'connected') {
    const ok = await connectAntigravity(workspaceRoot, plat)
    if (!ok) return false
  }

  state = {
    ...state,
    activeSessionId: sessionId,
    loadingSessionId: sessionId,
    connectionError: null,
  }
  emit()

  try {
    const res = await plat.antigravitySessionLoad(workspaceRoot, sessionId)
    flushAntigravityDeltas(false)

    // Convert any inline history messages returned by session/load (or session/resume)
    // when replay events did not already populate the session message list.
    const existingList = (state.messagesBySession[res.sessionId] ?? []).map((m) =>
      m.streaming ? { ...m, streaming: false } : m,
    )
    let mergedMessages = existingList
    if (existingList.length === 0 && res.messages.length > 0) {
      const now = Date.now()
      mergedMessages = res.messages.map((item, idx) => ({
        id: nextMessageId(item.role === 'user' ? 'agy-hist-u' : 'agy-hist-a'),
        role: item.role === 'user' ? 'user' : 'assistant',
        text: item.text,
        ...(item.thinking ? { thinking: item.thinking } : {}),
        streaming: false,
        createdAt: now + idx,
      }))
    }

    const updatedSessions = state.sessions.some((s) => s.sessionId === res.sessionId)
      ? state.sessions.map((s) =>
          s.sessionId === res.sessionId
            ? {
                ...s,
                title: res.title || s.title,
                availableModels:
                  res.availableModels.length > 0 ? res.availableModels : s.availableModels,
                currentModelId: res.currentModelId ?? s.currentModelId,
                availableModes:
                  res.availableModes.length > 0 ? res.availableModes : s.availableModes,
                currentModeId: res.currentModeId ?? s.currentModeId,
              }
            : s,
        )
      : [
          {
            sessionId: res.sessionId,
            title: res.title,
            cwd: res.cwd,
            updatedAt: null,
            availableModels: res.availableModels,
            currentModelId: res.currentModelId,
            availableModes: res.availableModes,
            currentModeId: res.currentModeId,
          },
          ...state.sessions,
        ]

    state = {
      ...state,
      sessions: updatedSessions,
      activeSessionId: res.sessionId,
      loadingSessionId: state.loadingSessionId === sessionId ? null : state.loadingSessionId,
      loadedSessionIds: { ...state.loadedSessionIds, [res.sessionId]: true },
      availableModels: res.availableModels.length > 0 ? res.availableModels : state.availableModels,
      currentModelId: res.currentModelId ?? state.currentModelId,
      availableModes: res.availableModes.length > 0 ? res.availableModes : state.availableModes,
      currentModeId: res.currentModeId ?? state.currentModeId,
      messagesBySession: {
        ...state.messagesBySession,
        [res.sessionId]: mergedMessages,
      },
    }
    emit()
    return true
  } catch (err) {
    state = {
      ...state,
      loadingSessionId: state.loadingSessionId === sessionId ? null : state.loadingSessionId,
      connectionError: err instanceof Error ? err.message : String(err),
    }
    emit()
    return false
  }
}

export function selectAntigravitySession(
  sessionId: string,
  workspaceRoot?: string | null,
  plat: Platform = platform,
): void {
  if (!state.sessions.some((s) => s.sessionId === sessionId)) return
  const alreadyLoaded = Boolean(state.loadedSessionIds[sessionId])
  const hasLocalMessages = (state.messagesBySession[sessionId]?.length ?? 0) > 0
  if (state.activeSessionId !== sessionId) {
    state = { ...state, activeSessionId: sessionId }
    emit()
  }
  const root = workspaceRoot ?? state.workspaceRoot
  if (
    state.connectionStatus === 'connected' &&
    root &&
    !alreadyLoaded &&
    !hasLocalMessages &&
    typeof plat.antigravitySessionLoad === 'function'
  ) {
    void loadAntigravitySession(root, sessionId, plat)
  }
}

export async function setAntigravityModel(
  workspaceRoot: string,
  modelId: string,
  plat: Platform = platform,
): Promise<void> {
  const sessionId = state.activeSessionId
  state = { ...state, currentModelId: modelId }
  emit()
  if (
    state.connectionStatus === 'connected' &&
    sessionId &&
    typeof plat.antigravitySetConfig === 'function'
  ) {
    try {
      await plat.antigravitySetConfig(workspaceRoot, sessionId, { modelId })
    } catch (err) {
      state = {
        ...state,
        connectionError: err instanceof Error ? err.message : String(err),
      }
      emit()
    }
  }
}

export async function setAntigravityMode(
  workspaceRoot: string,
  modeId: string,
  plat: Platform = platform,
): Promise<void> {
  const sessionId = state.activeSessionId
  state = { ...state, currentModeId: modeId }
  emit()
  if (
    state.connectionStatus === 'connected' &&
    sessionId &&
    typeof plat.antigravitySetConfig === 'function'
  ) {
    try {
      await plat.antigravitySetConfig(workspaceRoot, sessionId, { modeId })
    } catch (err) {
      state = {
        ...state,
        connectionError: err instanceof Error ? err.message : String(err),
      }
      emit()
    }
  }
}

function antigravityRefKey(ref: AntigravityFileRef): string {
  return `${ref.relPath}:${ref.startLine ?? ''}:${ref.endLine ?? ''}`
}

export function setAntigravityComposerDraft(draft: string): void {
  if (state.composerDraft === draft) return
  state = { ...state, composerDraft: draft }
  emit()
}

export function setAntigravityComposerAttachments(attachments: AntigravityFileRef[]): void {
  state = { ...state, composerAttachments: attachments.map((a) => ({ ...a })) }
  emit()
}

/**
 * Receives a unified workbench handoff (Issue #336) into the Antigravity composer:
 * merges file references idempotently, fills draft text when provided, and bumps
 * `composerFocusSeq` so AntigravityPanel focuses the textarea on mount/update.
 */
export function receiveAntigravityHandoff(payload: {
  prompt?: string
  fileRefs?: AntigravityFileRef[]
  focusComposer?: boolean
}): void {
  const merged = [...state.composerAttachments]
  for (const ref of payload.fileRefs ?? []) {
    const key = antigravityRefKey(ref)
    if (!merged.some((item) => antigravityRefKey(item) === key)) {
      merged.push({ ...ref })
    }
  }
  const incomingPrompt = payload.prompt?.trim() ?? ''
  const nextDraft = incomingPrompt
    ? state.composerDraft.trim() && state.composerDraft.trim() !== incomingPrompt
      ? `${state.composerDraft.trim()}\n\n${incomingPrompt}`
      : incomingPrompt
    : state.composerDraft
  state = {
    ...state,
    composerDraft: nextDraft,
    composerAttachments: merged,
    composerFocusSeq:
      payload.focusComposer === false ? state.composerFocusSeq : state.composerFocusSeq + 1,
  }
  emit()
}

export async function sendAntigravityPrompt(
  workspaceRoot: string,
  prompt: string,
  fileRefs: AntigravityFileRef[] = [],
  plat: Platform = platform,
): Promise<boolean> {
  const trimmed = prompt.trim()
  if (!trimmed && fileRefs.length === 0) return false
  ensureAntigravityEventsSubscribed(plat)

  if (state.connectionStatus !== 'connected' || !state.activeSessionId) {
    const ok = await connectAntigravity(workspaceRoot, plat)
    if (!ok || !state.activeSessionId) return false
  }

  const sessionId = state.activeSessionId!
  const userMsg: AntigravityMessage = {
    id: nextMessageId('agy-user'),
    role: 'user',
    text: trimmed,
    fileRefs: fileRefs.length > 0 ? [...fileRefs] : undefined,
    createdAt: Date.now(),
  }

  const prevList = state.messagesBySession[sessionId] ?? []
  state = {
    ...state,
    messagesBySession: {
      ...state.messagesBySession,
      [sessionId]: [...prevList, userMsg],
    },
    connectionError: null,
  }
  emit()

  try {
    const res = await plat.antigravityPromptStart(workspaceRoot, sessionId, trimmed, fileRefs)
    // Fast-finish race guard: only mark `activeTurnId` if this turn has NOT already completed!
    const alreadyDone = completedTurnIds.has(res.turnId)
    const { list, index } = ensureAssistantMessage(state.messagesBySession, sessionId, res.turnId)
    list[index] = {
      ...list[index],
      streaming: !alreadyDone,
    }
    state = {
      ...state,
      messagesBySession: {
        ...state.messagesBySession,
        [sessionId]: list,
      },
      activeTurnId: alreadyDone ? state.activeTurnId : res.turnId,
      activeTurnSessionId: alreadyDone ? state.activeTurnSessionId : sessionId,
    }
    emit()
    return true
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const errTurnId = nextMessageId('agy-err')
    const { list, index } = ensureAssistantMessage(state.messagesBySession, sessionId, errTurnId)
    list[index] = {
      ...list[index],
      streaming: false,
      error: msg,
    }
    state = {
      ...state,
      messagesBySession: {
        ...state.messagesBySession,
        [sessionId]: list,
      },
      activeTurnId: null,
      activeTurnSessionId: null,
    }
    emit()
    return false
  }
}

export async function cancelAntigravityPrompt(plat: Platform = platform): Promise<void> {
  const sessionId = state.activeTurnSessionId ?? state.activeSessionId
  if (!sessionId) return
  try {
    await plat.antigravityPromptCancel(sessionId)
  } finally {
    flushAntigravityDeltas(false)
    const tid = state.activeTurnId
    if (tid) completedTurnIds.add(tid)
    const existing = state.messagesBySession[sessionId]
    state = {
      ...state,
      messagesBySession: existing
        ? {
            ...state.messagesBySession,
            [sessionId]: existing.map((m) =>
              m.role === 'assistant' && m.turnId === tid ? { ...m, streaming: false } : m,
            ),
          }
        : state.messagesBySession,
      activeTurnId: null,
      activeTurnSessionId: null,
      pendingPermissions: state.pendingPermissions.filter((p) => p.sessionId !== sessionId),
    }
    emit()
  }
}

export async function respondAntigravityPermission(
  requestId: string,
  decision: AntigravityPermissionDecision,
  plat: Platform = platform,
): Promise<void> {
  const prevPerms = state.pendingPermissions
  state = {
    ...state,
    pendingPermissions: prevPerms.filter((p) => p.requestId !== requestId),
  }
  emit()
  try {
    await plat.antigravityRespondPermission(requestId, decision)
  } catch (err) {
    // Restore permission card if IPC failed so user can retry.
    state = {
      ...state,
      pendingPermissions: prevPerms,
      connectionError: err instanceof Error ? err.message : String(err),
    }
    emit()
  }
}

export function resetAntigravityStoreForTest(): void {
  clearDeltaTimer()
  pendingDeltas.clear()
  teardownEventSubscription()
  completedTurnIds.clear()
  msgSeq = 0
  state = createInitialState()
  emit()
}
