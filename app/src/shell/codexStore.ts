// External state store for the native Codex sidebar panel (ADR 0024, Issue #324).
// All backend calls go strictly through `Platform` (never `@tauri-apps/*`).

import { platform as defaultPlatform } from '../platform'
import type {
  CodexApprovalDecision,
  CodexApprovalPolicy,
  CodexChangedFile,
  CodexContextFile,
  CodexEvent,
  CodexInstallMethod,
  CodexModelInfo,
  CodexProbeResult,
  CodexThreadSummary,
  Platform,
} from '../platform/types'

export type CodexConnectionStatus =
  'idle' | 'probing' | 'connecting' | 'connected' | 'disconnected' | 'error'

export interface CodexToolEntry {
  id: string
  kind: string
  title: string
  detail: string | null
  status: 'running' | 'completed' | 'error'
}

export interface CodexApprovalEntry {
  requestId: string
  kind: string
  title: string
  command: string | null
  patch: string | null
  paths: string[]
  decision: CodexApprovalDecision | null
  submitting: boolean
}

export interface CodexTurnEntry {
  id: string
  turnId: string | null
  userText: string
  contextFiles: CodexContextFile[]
  assistantText: string
  tools: CodexToolEntry[]
  changedFiles: CodexChangedFile[]
  approvals: CodexApprovalEntry[]
  status: 'streaming' | 'completed' | 'interrupted' | 'error'
  error: string | null
}

export interface CodexState {
  status: CodexConnectionStatus
  probe: CodexProbeResult | null
  workspaceRoot: string | null
  binaryPath: string | null
  serverVersion: string | null
  error: string | null
  threads: CodexThreadSummary[]
  activeThreadId: string | null
  turnsByThread: Record<string, CodexTurnEntry[]>
  activeTurnId: string | null
  models: CodexModelInfo[]
  model: string
  approvalPolicy: CodexApprovalPolicy
  pendingApprovalCount: number
  installing: boolean
  installMethod: CodexInstallMethod | null
  installCommand: string | null
  installLogs: string[]
  installError: string | null
  installSucceeded: boolean
  composerDraft: string
  composerContexts: CodexContextFile[]
  composerFocusSeq: number
  autoConnectAttemptedRoot: string | null
  manualDisconnect: boolean
  autoConnecting: boolean
}

export const CODEX_APPROVAL_POLICIES: readonly CodexApprovalPolicy[] = [
  'on-request',
  'untrusted',
  'on-failure',
] as const

export const CODEX_INSTALL_COMMANDS: Record<CodexInstallMethod, string> = {
  npm: 'npm install -g @openai/codex',
  brew: 'brew install --cask codex',
}

const MAX_TOOL_DETAIL_CHARS = 4000
const MAX_INSTALL_LOG_LINES = 200

let localTurnSeq = 1

function initialState(): CodexState {
  return {
    status: 'idle',
    probe: null,
    workspaceRoot: null,
    binaryPath: null,
    serverVersion: null,
    error: null,
    threads: [],
    activeThreadId: null,
    turnsByThread: {},
    activeTurnId: null,
    models: [],
    model: '',
    approvalPolicy: 'on-request',
    pendingApprovalCount: 0,
    installing: false,
    installMethod: null,
    installCommand: null,
    installLogs: [],
    installError: null,
    installSucceeded: false,
    composerDraft: '',
    composerContexts: [],
    composerFocusSeq: 0,
    autoConnectAttemptedRoot: null,
    manualDisconnect: false,
    autoConnecting: false,
  }
}

const DELTA_BATCH_MS = 32

let state: CodexState = initialState()
const listeners = new Set<() => void>()
let activeEventUnsub: (() => void) | null = null
let activeEventPlatform: Platform | null = null
let pendingInstallContext: { workspaceRoot: string | null; platform: Platform } | null = null
const pendingDeltas = new Map<string, { threadId: string; turnId: string | null; delta: string }>()
let deltaFlushTimer: ReturnType<typeof setTimeout> | null = null

function clearDeltaTimer(): void {
  if (deltaFlushTimer !== null) {
    clearTimeout(deltaFlushTimer)
    deltaFlushTimer = null
  }
}

function applyCodexDeltaBatch(
  entries: Iterable<{ threadId: string; turnId: string | null; delta: string }>,
): boolean {
  let nextTurnsByThread: Record<string, CodexTurnEntry[]> | null = null
  for (const entry of entries) {
    if (!entry.delta) continue
    const baseMap: Record<string, CodexTurnEntry[]> = nextTurnsByThread ?? state.turnsByThread
    const { nextMap, list, idx } = ensureTargetTurn(baseMap, entry.threadId, entry.turnId)
    const cur = list[idx]
    list[idx] = {
      ...cur,
      turnId: cur.turnId ?? entry.turnId,
      assistantText: cur.assistantText + entry.delta,
      status: cur.status === 'completed' ? 'completed' : 'streaming',
    }
    nextTurnsByThread = nextMap
  }
  if (!nextTurnsByThread) return false
  state = {
    ...state,
    turnsByThread: nextTurnsByThread,
  }
  return true
}

/**
 * Synchronously flushes any buffered streaming `assistantDelta` chunks into store
 * state and notifies subscribers (safe no-op when buffer is empty).
 */
export function flushCodexDeltas(notify = true): void {
  clearDeltaTimer()
  if (pendingDeltas.size === 0) return
  const batch = Array.from(pendingDeltas.values())
  pendingDeltas.clear()
  if (applyCodexDeltaBatch(batch) && notify) {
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
    if (applyCodexDeltaBatch(batch)) {
      emit()
      scheduleDeltaCooldown()
    }
  }, DELTA_BATCH_MS)
}

function emit(): void {
  for (const l of listeners) l()
}

function countPendingApprovals(turnsByThread: Record<string, CodexTurnEntry[]>): number {
  let count = 0
  for (const turns of Object.values(turnsByThread)) {
    for (const turn of turns) {
      for (const a of turn.approvals) {
        if (a.decision === null) count++
      }
    }
  }
  return count
}

function setState(next: CodexState): void {
  state = {
    ...next,
    pendingApprovalCount: countPendingApprovals(next.turnsByThread),
  }
  emit()
}

export function getCodexState(): CodexState {
  return state
}

export function subscribeCodex(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function ensureTargetTurn(
  turnsByThread: Record<string, CodexTurnEntry[]>,
  threadId: string,
  turnId: string | null,
): { nextMap: Record<string, CodexTurnEntry[]>; list: CodexTurnEntry[]; idx: number } {
  const existing = turnsByThread[threadId] ?? []
  const list = [...existing]
  let idx = -1
  if (turnId) {
    idx = list.findIndex((t) => t.turnId === turnId)
  }
  if (idx === -1) {
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].status === 'streaming') {
        idx = i
        break
      }
    }
  }
  if (idx === -1 && list.length > 0) {
    idx = list.length - 1
  }
  if (idx === -1) {
    const synthetic: CodexTurnEntry = {
      id: `turn-local-${localTurnSeq++}`,
      turnId,
      userText: '',
      contextFiles: [],
      assistantText: '',
      tools: [],
      changedFiles: [],
      approvals: [],
      status: 'streaming',
      error: null,
    }
    list.push(synthetic)
    idx = list.length - 1
  }
  return {
    nextMap: { ...turnsByThread, [threadId]: list },
    list,
    idx,
  }
}

function mergeChangedFiles(
  existing: CodexChangedFile[],
  incoming: CodexChangedFile[],
): CodexChangedFile[] {
  const byPath = new Map<string, CodexChangedFile>()
  for (const f of existing) byPath.set(f.path, f)
  for (const f of incoming) byPath.set(f.path, f)
  return Array.from(byPath.values())
}

/** Pure event reducer applied to incoming Rust `codex-event` payloads. */
export function applyCodexEvent(event: CodexEvent): void {
  if (event.type === 'assistantDelta') {
    const tid = event.threadId ?? state.activeThreadId
    if (!tid || !event.delta) return
    if (deltaFlushTimer === null && pendingDeltas.size === 0) {
      if (applyCodexDeltaBatch([{ threadId: tid, turnId: event.turnId, delta: event.delta }])) {
        emit()
      }
      scheduleDeltaCooldown()
      return
    }
    const key = `${tid}\0${event.turnId ?? ''}`
    const prev = pendingDeltas.get(key)
    if (prev) {
      prev.delta += event.delta
    } else {
      pendingDeltas.set(key, { threadId: tid, turnId: event.turnId, delta: event.delta })
    }
    scheduleDeltaCooldown()
    return
  }

  flushCodexDeltas(false)

  switch (event.type) {
    case 'connectionState': {
      setState({
        ...state,
        status: event.connected ? 'connected' : 'disconnected',
        workspaceRoot: event.workspaceRoot ?? state.workspaceRoot,
        serverVersion: event.connected ? (event.serverVersion ?? state.serverVersion) : null,
        activeTurnId: event.connected ? state.activeTurnId : null,
        error: event.connected ? null : event.reason === 'disconnected' ? null : event.reason,
      })
      return
    }
    case 'threadUpdated': {
      const exists = state.threads.some((t) => t.id === event.thread.id)
      const threads = exists
        ? state.threads.map((t) => (t.id === event.thread.id ? { ...t, ...event.thread } : t))
        : [event.thread, ...state.threads]
      setState({
        ...state,
        threads,
        activeThreadId: state.activeThreadId ?? event.thread.id,
      })
      return
    }
    case 'turnStarted': {
      const tid = event.threadId || state.activeThreadId
      if (!tid) return
      const { nextMap, list, idx } = ensureTargetTurn(state.turnsByThread, tid, event.turnId)
      list[idx] = {
        ...list[idx],
        turnId: event.turnId || list[idx].turnId,
        status: 'streaming',
      }
      setState({
        ...state,
        turnsByThread: nextMap,
        activeTurnId: event.turnId || state.activeTurnId,
      })
      return
    }
    case 'toolActivity': {
      const tid = event.threadId ?? state.activeThreadId
      if (!tid) return
      const { nextMap, list, idx } = ensureTargetTurn(state.turnsByThread, tid, event.turnId)
      const cur = list[idx]
      const tools = [...cur.tools]
      const existingIdx = tools.findIndex((t) => t.id === event.itemId)
      const normalizedStatus: CodexToolEntry['status'] =
        event.status === 'completed' ? 'completed' : event.status === 'error' ? 'error' : 'running'
      if (existingIdx >= 0) {
        const prev = tools[existingIdx]
        const nextDetail =
          event.detail && prev.detail && event.kind === 'reasoning'
            ? (prev.detail + event.detail).slice(0, MAX_TOOL_DETAIL_CHARS)
            : (event.detail ?? prev.detail)
        tools[existingIdx] = {
          ...prev,
          title: event.title || prev.title,
          detail: nextDetail,
          status: normalizedStatus,
        }
      } else {
        tools.push({
          id: event.itemId,
          kind: event.kind,
          title: event.title,
          detail: event.detail,
          status: normalizedStatus,
        })
      }
      list[idx] = { ...cur, tools }
      setState({ ...state, turnsByThread: nextMap })
      return
    }
    case 'fileChanges': {
      const tid = event.threadId ?? state.activeThreadId
      if (!tid || event.files.length === 0) return
      const { nextMap, list, idx } = ensureTargetTurn(state.turnsByThread, tid, event.turnId)
      const cur = list[idx]
      list[idx] = {
        ...cur,
        changedFiles: mergeChangedFiles(cur.changedFiles, event.files),
      }
      setState({ ...state, turnsByThread: nextMap })
      return
    }
    case 'approvalRequest': {
      const tid = event.threadId ?? state.activeThreadId
      if (!tid) return
      const { nextMap, list, idx } = ensureTargetTurn(state.turnsByThread, tid, event.turnId)
      const cur = list[idx]
      if (cur.approvals.some((a) => a.requestId === event.requestId)) return
      const entry: CodexApprovalEntry = {
        requestId: event.requestId,
        kind: event.kind,
        title: event.title,
        command: event.command,
        patch: event.patch,
        paths: [...event.paths],
        decision: null,
        submitting: false,
      }
      list[idx] = {
        ...cur,
        approvals: [...cur.approvals, entry],
      }
      setState({ ...state, turnsByThread: nextMap })
      return
    }
    case 'approvalResolved': {
      const decision = event.decision as CodexApprovalDecision
      const nextMap: Record<string, CodexTurnEntry[]> = {}
      let changed = false
      for (const [tid, turns] of Object.entries(state.turnsByThread)) {
        nextMap[tid] = turns.map((turn) => {
          if (!turn.approvals.some((a) => a.requestId === event.requestId)) return turn
          changed = true
          return {
            ...turn,
            approvals: turn.approvals.map((a) =>
              a.requestId === event.requestId ? { ...a, decision, submitting: false } : a,
            ),
          }
        })
      }
      if (changed) {
        setState({ ...state, turnsByThread: nextMap })
      }
      return
    }
    case 'turnCompleted': {
      const tid = event.threadId ?? state.activeThreadId
      if (!tid) {
        setState({ ...state, activeTurnId: null })
        return
      }
      const { nextMap, list, idx } = ensureTargetTurn(state.turnsByThread, tid, event.turnId)
      const cur = list[idx]
      const finalStatus: CodexTurnEntry['status'] =
        event.status === 'interrupted' || event.status === 'cancelled'
          ? 'interrupted'
          : event.status === 'error' || event.status === 'failed'
            ? 'error'
            : 'completed'
      list[idx] = {
        ...cur,
        assistantText: cur.assistantText || event.finalText || '',
        tools: cur.tools.map((tool) =>
          tool.status === 'running' ? { ...tool, status: 'completed' } : tool,
        ),
        status: finalStatus,
      }
      setState({
        ...state,
        turnsByThread: nextMap,
        activeTurnId: null,
      })
      return
    }
    case 'error': {
      const tid = event.threadId ?? state.activeThreadId
      if (!tid) {
        setState({ ...state, error: event.message, activeTurnId: null })
        return
      }
      const { nextMap, list, idx } = ensureTargetTurn(state.turnsByThread, tid, event.turnId)
      list[idx] = {
        ...list[idx],
        status: 'error',
        error: event.message,
      }
      setState({
        ...state,
        turnsByThread: nextMap,
        activeTurnId: null,
        error: event.message,
      })
      return
    }
    case 'installOutput': {
      const nextLogs = [...state.installLogs, event.line]
      const trimmed =
        nextLogs.length > MAX_INSTALL_LOG_LINES
          ? nextLogs.slice(nextLogs.length - MAX_INSTALL_LOG_LINES)
          : nextLogs
      setState({
        ...state,
        installLogs: trimmed,
      })
      return
    }
    case 'installFinished': {
      const ctx = pendingInstallContext
      pendingInstallContext = null
      const installError =
        event.success || event.cancelled
          ? null
          : (event.error ??
            (event.exitCode !== null ? `Exit code ${event.exitCode}` : 'Installation failed'))
      setState({
        ...state,
        installing: false,
        installSucceeded: event.success,
        installError,
      })
      if (event.success) {
        const targetPlatform = ctx?.platform ?? activeEventPlatform ?? defaultPlatform
        const targetRoot = ctx?.workspaceRoot ?? state.workspaceRoot
        void finalizeCodexInstall(targetRoot, targetPlatform)
      }
      return
    }
  }
}

async function finalizeCodexInstall(workspaceRoot: string | null, p: Platform): Promise<void> {
  const probe = await probeCodex(p)
  if (probe.available && workspaceRoot) {
    await connectCodex(workspaceRoot, p)
  }
}

/**
 * Idempotently subscribes the store to Rust `codex-event` notifications.
 * Lifetime is bound to the active store/connection (NOT panel mount), so switching
 * sidebar tabs away from Codex never drops background deltas, completions, or
 * approval requests (and the left icon rail amber badge stays accurate).
 */
export function ensureCodexEventsSubscribed(p: Platform = defaultPlatform): void {
  if (activeEventUnsub && activeEventPlatform === p) return
  activeEventUnsub?.()
  activeEventPlatform = p
  activeEventUnsub = p.onCodexEvent(applyCodexEvent)
}

export function startCodexEvents(p: Platform = defaultPlatform): () => void {
  activeEventUnsub?.()
  activeEventPlatform = p
  activeEventUnsub = p.onCodexEvent(applyCodexEvent)
  return () => {
    if (activeEventPlatform === p) {
      activeEventUnsub?.()
      activeEventUnsub = null
      activeEventPlatform = null
    }
  }
}

export async function probeCodex(p: Platform = defaultPlatform): Promise<CodexProbeResult> {
  setState({
    ...state,
    status:
      state.status === 'connected' || state.status === 'connecting' ? state.status : 'probing',
    error: null,
  })
  try {
    const probe = await p.codexProbe()
    setState({
      ...state,
      probe,
      binaryPath: probe.binaryPath,
      status:
        state.status === 'connected' || state.status === 'connecting'
          ? state.status
          : 'disconnected',
      error: null,
    })
    return probe
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const fallback: CodexProbeResult = {
      available: false,
      binaryPath: null,
      version: null,
      error: msg,
      availableInstallers: [],
    }
    setState({
      ...state,
      probe: fallback,
      status: 'error',
      error: msg,
    })
    return fallback
  }
}

export async function installCodexCli(
  method: CodexInstallMethod,
  workspaceRoot: string | null,
  p: Platform = defaultPlatform,
): Promise<boolean> {
  if (state.installing) return false
  ensureCodexEventsSubscribed(p)
  pendingInstallContext = { workspaceRoot, platform: p }
  setState({
    ...state,
    installing: true,
    installMethod: method,
    installCommand: CODEX_INSTALL_COMMANDS[method],
    installLogs: [],
    installError: null,
    installSucceeded: false,
    error: null,
  })
  try {
    const started = await p.codexInstall(method)
    if (state.installing) {
      setState({
        ...state,
        installMethod: started.method,
        installCommand: started.commandPreview,
      })
    }
    return true
  } catch (err) {
    pendingInstallContext = null
    const msg = err instanceof Error ? err.message : String(err)
    setState({
      ...state,
      installing: false,
      installError: msg,
    })
    return false
  }
}

export async function cancelCodexInstall(p: Platform = defaultPlatform): Promise<void> {
  pendingInstallContext = null
  try {
    await p.codexCancelInstall()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    setState({
      ...state,
      installing: false,
      installError: msg,
    })
    return
  }
  setState({
    ...state,
    installing: false,
  })
}

async function connectCodexInternal(
  workspaceRoot: string,
  p: Platform,
  preProbed?: CodexProbeResult,
): Promise<boolean> {
  ensureCodexEventsSubscribed(p)
  setState({
    ...state,
    status: 'connecting',
    error: null,
    manualDisconnect: false,
    autoConnectAttemptedRoot: workspaceRoot,
  })
  try {
    const probe = preProbed ?? (await p.codexProbe())
    if (!probe.available) {
      setState({
        ...state,
        probe,
        status: 'disconnected',
        error: null,
        autoConnecting: false,
      })
      return false
    }
    const info = await p.codexConnect(workspaceRoot)
    const [threads, models] = await Promise.all([
      p.codexThreadList(workspaceRoot).catch(() => [] as CodexThreadSummary[]),
      p.codexModelList().catch(() => [] as CodexModelInfo[]),
    ])
    const activeThreadId =
      state.activeThreadId && threads.some((t) => t.id === state.activeThreadId)
        ? state.activeThreadId
        : (threads[0]?.id ?? null)
    const selectedModel =
      state.model && models.some((m) => m.id === state.model)
        ? state.model
        : (models.find((m) => m.isDefault)?.id ?? models[0]?.id ?? '')

    setState({
      ...state,
      status: 'connected',
      probe,
      workspaceRoot: info.workspaceRoot,
      binaryPath: info.binaryPath,
      serverVersion: info.serverVersion ?? probe.version,
      error: null,
      threads,
      activeThreadId,
      models,
      model: selectedModel,
      autoConnecting: false,
    })
    return true
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    setState({
      ...state,
      status: 'error',
      error: msg,
      autoConnecting: false,
    })
    return false
  }
}

export async function connectCodex(
  workspaceRoot: string,
  p: Platform = defaultPlatform,
): Promise<boolean> {
  return connectCodexInternal(workspaceRoot, p)
}

/**
 * Automatically probes (if needed) and connects Codex App Server for `workspaceRoot`
 * at most once per workspace root, respecting manual disconnect and avoiding loops
 * on missing CLI, install in progress, or connection error (Issue #347).
 */
export async function autoConnectCodex(
  workspaceRoot: string,
  p: Platform = defaultPlatform,
): Promise<boolean> {
  if (!workspaceRoot) return false
  if (state.status === 'connected') return true
  if (
    state.status === 'probing' ||
    state.status === 'connecting' ||
    state.installing ||
    state.autoConnecting
  ) {
    return false
  }
  if (state.manualDisconnect) return false
  if (state.autoConnectAttemptedRoot === workspaceRoot) return false

  setState({
    ...state,
    autoConnectAttemptedRoot: workspaceRoot,
    autoConnecting: true,
  })

  try {
    let probe = state.probe
    if (probe === null) {
      probe = await probeCodex(p)
    }
    const fresh = getCodexState()
    if (
      fresh.manualDisconnect ||
      fresh.installing ||
      fresh.autoConnectAttemptedRoot !== workspaceRoot
    ) {
      return false
    }
    if (fresh.status === 'connected') return true
    if (!probe.available) {
      return false
    }
    return await connectCodexInternal(workspaceRoot, p, probe)
  } finally {
    if (state.autoConnecting) {
      setState({ ...state, autoConnecting: false })
    }
  }
}

export async function disconnectCodex(p: Platform = defaultPlatform): Promise<void> {
  flushCodexDeltas(false)
  setState({
    ...state,
    manualDisconnect: true,
    autoConnecting: false,
  })
  try {
    await p.codexDisconnect()
  } catch {
    /* best effort */
  }
  activeEventUnsub?.()
  activeEventUnsub = null
  activeEventPlatform = null
  setState({
    ...state,
    status: 'disconnected',
    serverVersion: null,
    activeTurnId: null,
    models: [],
    model: '',
    error: null,
    manualDisconnect: true,
    autoConnecting: false,
  })
}

export async function onCodexWorkspaceChange(
  nextRoot: string | null,
  p: Platform = defaultPlatform,
): Promise<void> {
  const rootChanged = state.workspaceRoot !== nextRoot
  const attemptedChanged =
    state.autoConnectAttemptedRoot !== null && state.autoConnectAttemptedRoot !== nextRoot
  const closingWithFlags =
    nextRoot === null && (state.autoConnectAttemptedRoot !== null || state.manualDisconnect)
  if (!rootChanged && !attemptedChanged && !closingWithFlags) return

  if (
    (state.status === 'connected' || state.status === 'connecting') &&
    state.workspaceRoot !== nextRoot
  ) {
    await disconnectCodex(p)
    setState({
      ...state,
      workspaceRoot: nextRoot,
      status: 'disconnected',
      error: null,
      threads: [],
      activeThreadId: null,
      turnsByThread: {},
      activeTurnId: null,
      autoConnectAttemptedRoot: null,
      manualDisconnect: false,
      autoConnecting: false,
    })
  } else {
    setState({
      ...state,
      workspaceRoot: nextRoot,
      status: state.status === 'error' ? 'disconnected' : state.status,
      error: null,
      threads: [],
      activeThreadId: null,
      turnsByThread: {},
      activeTurnId: null,
      autoConnectAttemptedRoot: null,
      manualDisconnect: false,
      autoConnecting: false,
    })
  }
}

export async function createCodexThread(
  workspaceRoot: string,
  p: Platform = defaultPlatform,
): Promise<CodexThreadSummary | null> {
  try {
    const thread = await p.codexThreadStart(workspaceRoot)
    const threads = [thread, ...state.threads.filter((t) => t.id !== thread.id)]
    setState({
      ...state,
      threads,
      activeThreadId: thread.id,
      error: null,
    })
    return thread
  } catch (err) {
    setState({
      ...state,
      error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}

export function selectCodexThread(threadId: string): void {
  if (state.activeThreadId === threadId) return
  setState({ ...state, activeThreadId: threadId, error: null })
}

export function setCodexModel(model: string): void {
  if (state.model === model) return
  setState({ ...state, model })
}

export function setCodexApprovalPolicy(approvalPolicy: CodexApprovalPolicy): void {
  if (state.approvalPolicy === approvalPolicy) return
  setState({ ...state, approvalPolicy })
}

function codexContextKey(file: CodexContextFile): string {
  return `${file.path}:${file.startLine ?? ''}:${file.endLine ?? ''}`
}

export function setCodexComposerDraft(draft: string): void {
  if (state.composerDraft === draft) return
  setState({ ...state, composerDraft: draft })
}

export function setCodexComposerContexts(contexts: CodexContextFile[]): void {
  setState({ ...state, composerContexts: contexts.map((c) => ({ ...c })) })
}

/**
 * Receives a unified workbench handoff (Issue #336) into the Codex composer:
 * merges context chips idempotently, fills draft text when provided, and bumps
 * `composerFocusSeq` so CodexPanel focuses the textarea on mount/update.
 */
export function receiveCodexHandoff(payload: {
  prompt?: string
  contexts?: CodexContextFile[]
  focusComposer?: boolean
}): void {
  const merged = [...state.composerContexts]
  for (const ctx of payload.contexts ?? []) {
    const key = codexContextKey(ctx)
    const idx = merged.findIndex((item) => codexContextKey(item) === key)
    if (idx >= 0) {
      merged[idx] = { ...ctx }
    } else {
      merged.push({ ...ctx })
    }
  }
  const incomingPrompt = payload.prompt?.trim() ?? ''
  const nextDraft = incomingPrompt
    ? state.composerDraft.trim() && state.composerDraft.trim() !== incomingPrompt
      ? `${state.composerDraft.trim()}\n\n${incomingPrompt}`
      : incomingPrompt
    : state.composerDraft
  setState({
    ...state,
    composerDraft: nextDraft,
    composerContexts: merged,
    composerFocusSeq:
      payload.focusComposer === false ? state.composerFocusSeq : state.composerFocusSeq + 1,
  })
}

function isCodexThreadNotFoundError(msg: string): boolean {
  return /thread\s+not\s+found/i.test(msg)
}

export async function sendCodexTurn(
  workspaceRoot: string,
  input: string,
  contextFiles: CodexContextFile[],
  p: Platform = defaultPlatform,
): Promise<boolean> {
  const trimmed = input.trim()
  if (!trimmed) return false
  if (state.status !== 'connected') return false

  let threadId = state.activeThreadId
  if (!threadId) {
    const created = await createCodexThread(workspaceRoot, p)
    if (!created) return false
    threadId = created.id
  }

  const localId = `turn-local-${localTurnSeq++}`
  const optimistic: CodexTurnEntry = {
    id: localId,
    turnId: null,
    userText: trimmed,
    contextFiles: contextFiles.map((c) => ({ ...c })),
    assistantText: '',
    tools: [],
    changedFiles: [],
    approvals: [],
    status: 'streaming',
    error: null,
  }

  const existing = state.turnsByThread[threadId] ?? []
  const nextThreads = state.threads.map((t) => {
    if (t.id === threadId && (t.title === 'New thread' || t.title.trim() === '')) {
      return { ...t, title: trimmed.slice(0, 48) }
    }
    return t
  })

  setState({
    ...state,
    threads: nextThreads,
    turnsByThread: {
      ...state.turnsByThread,
      [threadId]: [...existing, optimistic],
    },
    error: null,
  })

  try {
    const res = await p.codexTurnStart(
      threadId,
      trimmed,
      contextFiles,
      state.model || undefined,
      state.approvalPolicy,
    )
    flushCodexDeltas(false)
    const turns = state.turnsByThread[threadId] ?? []
    let stillStreaming = false
    const patched = turns.map((entry) => {
      if (entry.id === localId) {
        stillStreaming = entry.status === 'streaming'
        return { ...entry, turnId: entry.turnId ?? res.turnId }
      }
      return entry
    })
    setState({
      ...state,
      turnsByThread: { ...state.turnsByThread, [threadId]: patched },
      // Guard against fast-completion races where `turnCompleted` / `error` arrived
      // before `codexTurnStart` resolved.
      activeTurnId: stillStreaming ? res.turnId : state.activeTurnId,
    })
    return true
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    flushCodexDeltas(false)
    if (isCodexThreadNotFoundError(msg)) {
      // Permanently deleted historical thread: prune stale thread, clear activeThreadId so the
      // next send creates a fresh thread automatically, restore unsent draft/contexts, and clear
      // activeTurnId so UI is never stuck in streaming or unrecoverable error state (Issue #350).
      const remainingThreads = state.threads.filter((entry) => entry.id !== threadId)
      const nextTurnsByThread = { ...state.turnsByThread }
      delete nextTurnsByThread[threadId]
      setState({
        ...state,
        threads: remainingThreads,
        activeThreadId: state.activeThreadId === threadId ? null : state.activeThreadId,
        turnsByThread: nextTurnsByThread,
        activeTurnId: null,
        composerDraft: state.composerDraft.trim() ? state.composerDraft : trimmed,
        composerContexts:
          state.composerContexts.length > 0
            ? state.composerContexts
            : contextFiles.map((c) => ({ ...c })),
        error: msg,
      })
      return false
    }
    const turns = state.turnsByThread[threadId] ?? []
    const patched = turns.map((entry) =>
      entry.id === localId ? { ...entry, status: 'error' as const, error: msg } : entry,
    )
    setState({
      ...state,
      turnsByThread: { ...state.turnsByThread, [threadId]: patched },
      activeTurnId: null,
      error: msg,
    })
    return false
  }
}

export async function interruptCodexTurn(p: Platform = defaultPlatform): Promise<void> {
  const threadId = state.activeThreadId
  const turnId = state.activeTurnId
  if (!threadId) return
  try {
    await p.codexTurnInterrupt(threadId, turnId ?? undefined)
  } catch (err) {
    setState({ ...state, error: err instanceof Error ? err.message : String(err) })
    return
  }
  flushCodexDeltas(false)
  const turns = state.turnsByThread[threadId] ?? []
  const patched = turns.map((t) =>
    t.status === 'streaming' ? { ...t, status: 'interrupted' as const } : t,
  )
  setState({
    ...state,
    turnsByThread: { ...state.turnsByThread, [threadId]: patched },
    activeTurnId: null,
  })
}

export async function respondCodexApproval(
  requestId: string,
  decision: CodexApprovalDecision,
  p: Platform = defaultPlatform,
): Promise<void> {
  const markSubmitting = (submitting: boolean) => {
    const nextMap: Record<string, CodexTurnEntry[]> = {}
    for (const [tid, turns] of Object.entries(state.turnsByThread)) {
      nextMap[tid] = turns.map((turn) => ({
        ...turn,
        approvals: turn.approvals.map((a) =>
          a.requestId === requestId ? { ...a, submitting } : a,
        ),
      }))
    }
    setState({ ...state, turnsByThread: nextMap })
  }

  markSubmitting(true)
  try {
    await p.codexRespondApproval(requestId, decision)
    // Also apply resolved state locally in case event arrives slightly later.
    applyCodexEvent({ type: 'approvalResolved', requestId, decision })
  } catch (err) {
    markSubmitting(false)
    setState({ ...state, error: err instanceof Error ? err.message : String(err) })
  }
}

export function resetCodexStoreForTest(): void {
  clearDeltaTimer()
  pendingDeltas.clear()
  activeEventUnsub?.()
  activeEventUnsub = null
  activeEventPlatform = null
  pendingInstallContext = null
  localTurnSeq = 1
  state = initialState()
  emit()
}
