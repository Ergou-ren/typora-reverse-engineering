// Unified zero-dependency frontend Agent handoff bus (Issue #336).
// Routes structured workbench contexts (Markdown selections, files, directories,
// Git diffs, terminal diagnostics, diagrams) to Antigravity or Codex, wakes the
// target Agent's left or right sidebar drawer, and either fills the composer or
// auto-sends with safe degradation when disconnected or busy streaming.

import { t } from '../i18n'
import { platform as defaultPlatform } from '../platform'
import type { AntigravityFileRef, CodexContextFile, Platform } from '../platform/types'
import { getSettings } from '../settings/store'
import {
  getAntigravityState,
  receiveAntigravityHandoff,
  sendAntigravityPrompt,
} from './antigravityStore'
import { getCodexState, receiveCodexHandoff, sendCodexTurn } from './codexStore'
import { activateSidebarPanel, getUi, notifyInfo, notifyWarning, subscribeUi } from './uiStore'

export type AgentTarget = 'antigravity' | 'codex'
export type AgentHandoffTarget = AgentTarget | 'lastActive'

export type AgentContextKind = 'file' | 'selection' | 'directory' | 'diff' | 'terminal' | 'diagram'

export interface AgentContextAttachment {
  kind: AgentContextKind
  relPath?: string | null
  absPath?: string | null
  startLine?: number | null
  endLine?: number | null
  excerpt?: string | null
  snippet?: string | null
  label?: string | null
}

export interface AgentHandoffRequest {
  target?: AgentHandoffTarget
  contexts?: AgentContextAttachment[]
  prompt?: string
  autoSend?: boolean
  source?: string
}

export interface AgentHandoffResult {
  target: AgentTarget
  sent: boolean
  deferredReason?: 'disconnected' | 'streaming' | 'no-workspace' | 'empty-prompt' | 'send-failed'
}

export type AgentSelectionPreset = 'ask' | 'polish' | 'verify' | 'explain'

export interface SelectionBarCoords {
  top: number
  left: number
  placement: 'above' | 'below'
}

const SELECTION_BAR_ESTIMATED_WIDTH = 344
const SELECTION_BAR_ESTIMATED_HEIGHT = 36
const SELECTION_BAR_VIEWPORT_MARGIN = 12
const SELECTION_BAR_GAP = 8

/**
 * Computes viewport-clamped `{ top, left, placement }` for the Markdown selection
 * floating action bar from start/end rects returned by CM6 `view.coordsAtPos`.
 */
export function computeSelectionBarPosition(
  startRect: { left: number; right: number; top: number; bottom: number },
  endRect: { left: number; right: number; top: number; bottom: number },
  viewport: { width: number; height: number },
): SelectionBarCoords {
  const topEdge = Math.min(startRect.top, endRect.top)
  const bottomEdge = Math.max(startRect.bottom, endRect.bottom)
  const anchorCenterX = (startRect.left + endRect.right) / 2

  const aboveTop = topEdge - SELECTION_BAR_ESTIMATED_HEIGHT - SELECTION_BAR_GAP
  const belowTop = bottomEdge + SELECTION_BAR_GAP

  let placement: 'above' | 'below' = 'above'
  let top = aboveTop
  if (
    aboveTop < SELECTION_BAR_VIEWPORT_MARGIN &&
    belowTop + SELECTION_BAR_ESTIMATED_HEIGHT <= viewport.height - SELECTION_BAR_VIEWPORT_MARGIN
  ) {
    placement = 'below'
    top = belowTop
  } else {
    top = Math.max(
      SELECTION_BAR_VIEWPORT_MARGIN,
      Math.min(
        aboveTop,
        viewport.height - SELECTION_BAR_ESTIMATED_HEIGHT - SELECTION_BAR_VIEWPORT_MARGIN,
      ),
    )
  }

  const maxLeft = Math.max(
    SELECTION_BAR_VIEWPORT_MARGIN,
    viewport.width - SELECTION_BAR_ESTIMATED_WIDTH - SELECTION_BAR_VIEWPORT_MARGIN,
  )
  const left = Math.max(
    SELECTION_BAR_VIEWPORT_MARGIN,
    Math.min(anchorCenterX - SELECTION_BAR_ESTIMATED_WIDTH / 2, maxLeft),
  )
  return { top: Math.round(top), left: Math.round(left), placement }
}

const MAX_EXCERPT_CHARS = 4000

let lastActiveAgent: AgentTarget | null = null
let uiTrackingBound = false
const busListeners = new Set<() => void>()

function emitBus(): void {
  for (const l of busListeners) l()
}

function syncLastActiveFromUi(): void {
  const ui = getUi()
  if (
    ui.rightSidebarOpen &&
    (ui.rightSidebarPanel === 'antigravity' || ui.rightSidebarPanel === 'codex')
  ) {
    if (lastActiveAgent !== ui.rightSidebarPanel) {
      lastActiveAgent = ui.rightSidebarPanel
      emitBus()
    }
    return
  }
  if (ui.sidebarOpen && (ui.sidebarPanel === 'antigravity' || ui.sidebarPanel === 'codex')) {
    if (lastActiveAgent !== ui.sidebarPanel) {
      lastActiveAgent = ui.sidebarPanel
      emitBus()
    }
  }
}

/** Lazily subscribes to uiStore sidebar switches so `lastActive` reflects manual clicks too. */
export function ensureAgentTargetTracking(): void {
  if (uiTrackingBound) return
  uiTrackingBound = true
  subscribeUi(syncLastActiveFromUi)
}

export function subscribeAgentHandoff(listener: () => void): () => void {
  ensureAgentTargetTracking()
  busListeners.add(listener)
  return () => {
    busListeners.delete(listener)
  }
}

export function getLastActiveAgent(): AgentTarget | null {
  return lastActiveAgent
}

export function recordLastActiveAgent(target: AgentTarget): void {
  if (lastActiveAgent === target) return
  lastActiveAgent = target
  emitBus()
}

/**
 * Deterministic target resolution:
 * 1. Explicit `'antigravity' | 'codex'` wins immediately.
 * 2. Otherwise checks Preferences `agent.defaultTarget`:
 *    - Explicit `'antigravity' | 'codex'` in settings wins.
 *    - `'lastActive'` uses recorded `lastActiveAgent`, then currently visible agent panel,
 *      then falls back to `'antigravity'`.
 */
export function resolveAgentTarget(requested?: AgentHandoffTarget): AgentTarget {
  if (requested === 'antigravity' || requested === 'codex') {
    return requested
  }
  const pref = getSettings()['agent.defaultTarget']
  if (pref === 'antigravity' || pref === 'codex') {
    return pref
  }
  if (lastActiveAgent) return lastActiveAgent
  const ui = getUi()
  if (
    ui.rightSidebarOpen &&
    (ui.rightSidebarPanel === 'antigravity' || ui.rightSidebarPanel === 'codex')
  ) {
    return ui.rightSidebarPanel
  }
  if (ui.sidebarOpen && (ui.sidebarPanel === 'antigravity' || ui.sidebarPanel === 'codex')) {
    return ui.sidebarPanel
  }
  return 'antigravity'
}

function safeBasename(raw: string): string {
  const norm = raw.replace(/\\/g, '/').replace(/\/+$/, '')
  const seg = norm
    .split('/')
    .filter((s) => s && s !== '.' && s !== '..')
    .pop()
  return seg ?? 'document.md'
}

/**
 * Sanitizes an attachment path against traversal (`..`, drive letters, absolute escapes).
 * Returns `{ workspaceRelPath, displayPath }`:
 * - `workspaceRelPath` is non-null ONLY when strictly safe and inside `workspaceRoot`.
 * - `displayPath` is always a safe relative path or basename (never raw `..`).
 */
export function sanitizeAttachmentPath(
  att: Pick<AgentContextAttachment, 'relPath' | 'absPath' | 'label'>,
  workspaceRoot: string | null,
): { workspaceRelPath: string | null; displayPath: string } {
  const validateRel = (raw: string): string | null => {
    const norm = raw.replace(/\\/g, '/').trim()
    if (!norm) return null
    if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) return null
    let rest = norm
    while (rest.startsWith('./')) rest = rest.slice(2)
    const parts = rest.split('/').filter(Boolean)
    if (parts.length === 0) return null
    for (const seg of parts) {
      if (seg === '.' || seg === '..') return null
    }
    return parts.join('/')
  }

  if (att.relPath) {
    const valid = validateRel(att.relPath)
    if (valid) return { workspaceRelPath: valid, displayPath: valid }
  }

  if (att.absPath) {
    const normFile = att.absPath.replace(/\\/g, '/')
    if (workspaceRoot) {
      const normRoot = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '')
      if (normRoot && normFile.startsWith(`${normRoot}/`)) {
        const rel = validateRel(normFile.slice(normRoot.length + 1))
        if (rel) return { workspaceRelPath: rel, displayPath: rel }
      }
    }
    const base = safeBasename(normFile)
    return { workspaceRelPath: null, displayPath: base }
  }

  if (att.label) {
    const safeLabel = att.label.replace(/[\r\n]+/g, ' ').trim()
    if (safeLabel) return { workspaceRelPath: null, displayPath: safeLabel }
  }

  return { workspaceRelPath: null, displayPath: 'untitled.md' }
}

function clampLine(n: number | null | undefined): number | null {
  if (typeof n !== 'number' || !Number.isFinite(n)) return null
  const floored = Math.floor(n)
  return floored >= 1 ? floored : null
}

function extractExcerpt(att: AgentContextAttachment): string | null {
  const raw = att.excerpt ?? att.snippet ?? null
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  return trimmed.length > MAX_EXCERPT_CHARS ? trimmed.slice(0, MAX_EXCERPT_CHARS) : trimmed
}

function formatInlineContextBlock(
  label: string,
  startLine: number | null,
  endLine: number | null,
  excerpt: string,
): string {
  const loc =
    startLine && endLine && endLine > startLine
      ? `${label} (L${startLine}-L${endLine})`
      : startLine
        ? `${label} (L${startLine})`
        : label
  return `> ${loc}\n\`\`\`\n${excerpt}\n\`\`\``
}

/**
 * Formats a compact user-facing `@path · Lstart-Lend` label for selection attachments.
 */
export function formatAttachmentLocationLabel(
  att: AgentContextAttachment,
  workspaceRoot: string | null,
): string {
  const { displayPath } = sanitizeAttachmentPath(att, workspaceRoot)
  const start = clampLine(att.startLine)
  const end = clampLine(att.endLine)
  if (start && end && end > start) return `@${displayPath} · L${start}-L${end}`
  if (start) return `@${displayPath} · L${start}`
  return `@${displayPath}`
}

/**
 * Builds the localized prompt string for a Markdown selection preset action.
 */
export function promptForSelectionPreset(preset: AgentSelectionPreset): string {
  switch (preset) {
    case 'polish':
      return t('agent.prompt.polish')
    case 'verify':
      return t('agent.prompt.verify')
    case 'explain':
      return t('agent.prompt.explain')
    case 'ask':
    default:
      return ''
  }
}

function targetDisplayName(target: AgentTarget): string {
  return target === 'codex' ? 'Codex' : 'Antigravity'
}

/**
 * Unified entry point for workbench -> Agent handoff (Issue #336).
 * Reusable by Markdown selection bar, File Tree, Git, Terminal, and MindMap/Mermaid touchpoints.
 */
export async function sendToAgent(
  req: AgentHandoffRequest,
  plat: Platform = defaultPlatform,
): Promise<AgentHandoffResult> {
  ensureAgentTargetTracking()
  const target = resolveAgentTarget(req.target)
  recordLastActiveAgent(target)

  // Always wake & expand the target Agent's left or right sidebar panel (PR #327 dual-rail aware).
  activateSidebarPanel(target)

  const workspaceRoot = getUi().workspaceRoot
  const rawContexts = req.contexts ?? []
  const basePrompt = req.prompt?.trim() ?? ''

  if (target === 'codex') {
    const codexContexts: CodexContextFile[] = []
    const inlineSnippets: string[] = []

    for (const att of rawContexts) {
      const { workspaceRelPath, displayPath } = sanitizeAttachmentPath(att, workspaceRoot)
      const startLine = clampLine(att.startLine)
      const endLine = clampLine(att.endLine)
      const excerpt = extractExcerpt(att)
      if (workspaceRelPath) {
        codexContexts.push({
          path: workspaceRelPath,
          startLine,
          endLine,
          excerpt,
        })
      } else if (excerpt) {
        inlineSnippets.push(formatInlineContextBlock(displayPath, startLine, endLine, excerpt))
      } else if (att.absPath || att.relPath || att.label) {
        codexContexts.push({
          path: displayPath,
          startLine,
          endLine,
          excerpt: null,
        })
      }
    }

    const composedPrompt =
      inlineSnippets.length > 0
        ? basePrompt
          ? `${inlineSnippets.join('\n\n')}\n\n${basePrompt}`
          : inlineSnippets.join('\n\n')
        : basePrompt

    if (!req.autoSend) {
      receiveCodexHandoff({
        prompt: composedPrompt,
        contexts: codexContexts,
        focusComposer: true,
      })
      return { target, sent: false }
    }

    const codex = getCodexState()
    const turns = codex.activeThreadId ? (codex.turnsByThread[codex.activeThreadId] ?? []) : []
    const isStreaming =
      codex.activeTurnId !== null || turns.some((entry) => entry.status === 'streaming')

    if (!workspaceRoot) {
      receiveCodexHandoff({ prompt: composedPrompt, contexts: codexContexts, focusComposer: true })
      notifyWarning(t('agent.handoff.noWorkspace', { agent: targetDisplayName(target) }))
      return { target, sent: false, deferredReason: 'no-workspace' }
    }
    if (codex.status !== 'connected') {
      receiveCodexHandoff({ prompt: composedPrompt, contexts: codexContexts, focusComposer: true })
      notifyInfo(t('agent.handoff.deferredDisconnected', { agent: targetDisplayName(target) }))
      return { target, sent: false, deferredReason: 'disconnected' }
    }
    if (isStreaming) {
      receiveCodexHandoff({ prompt: composedPrompt, contexts: codexContexts, focusComposer: true })
      notifyInfo(t('agent.handoff.deferredStreaming', { agent: targetDisplayName(target) }))
      return { target, sent: false, deferredReason: 'streaming' }
    }
    if (!composedPrompt) {
      receiveCodexHandoff({ prompt: '', contexts: codexContexts, focusComposer: true })
      return { target, sent: false, deferredReason: 'empty-prompt' }
    }

    const ok = await sendCodexTurn(workspaceRoot, composedPrompt, codexContexts, plat)
    if (!ok) {
      receiveCodexHandoff({ prompt: composedPrompt, contexts: codexContexts, focusComposer: true })
      notifyWarning(t('agent.handoff.sendFailed', { agent: targetDisplayName(target) }))
      return { target, sent: false, deferredReason: 'send-failed' }
    }
    return { target, sent: true }
  }

  // target === 'antigravity'
  const agyRefs: AntigravityFileRef[] = []
  const inlineSnippets: string[] = []

  for (const att of rawContexts) {
    const { workspaceRelPath, displayPath } = sanitizeAttachmentPath(att, workspaceRoot)
    const startLine = clampLine(att.startLine)
    const endLine = clampLine(att.endLine)
    const excerpt = extractExcerpt(att)
    if (workspaceRelPath) {
      agyRefs.push({
        relPath: workspaceRelPath,
        ...(startLine !== null ? { startLine } : {}),
        ...(endLine !== null ? { endLine } : {}),
      })
      if (excerpt && (att.kind === 'diff' || att.kind === 'terminal' || att.kind === 'diagram')) {
        inlineSnippets.push(formatInlineContextBlock(displayPath, startLine, endLine, excerpt))
      }
    } else if (excerpt) {
      inlineSnippets.push(formatInlineContextBlock(displayPath, startLine, endLine, excerpt))
    }
  }

  const composedPrompt =
    inlineSnippets.length > 0
      ? basePrompt
        ? `${inlineSnippets.join('\n\n')}\n\n${basePrompt}`
        : inlineSnippets.join('\n\n')
      : basePrompt

  if (!req.autoSend) {
    receiveAntigravityHandoff({
      prompt: composedPrompt,
      fileRefs: agyRefs,
      focusComposer: true,
    })
    return { target, sent: false }
  }

  const agy = getAntigravityState()
  const isStreaming = agy.activeTurnId !== null

  if (!workspaceRoot) {
    receiveAntigravityHandoff({ prompt: composedPrompt, fileRefs: agyRefs, focusComposer: true })
    notifyWarning(t('agent.handoff.noWorkspace', { agent: targetDisplayName(target) }))
    return { target, sent: false, deferredReason: 'no-workspace' }
  }
  if (agy.connectionStatus !== 'connected') {
    receiveAntigravityHandoff({ prompt: composedPrompt, fileRefs: agyRefs, focusComposer: true })
    notifyInfo(t('agent.handoff.deferredDisconnected', { agent: targetDisplayName(target) }))
    return { target, sent: false, deferredReason: 'disconnected' }
  }
  if (isStreaming) {
    receiveAntigravityHandoff({ prompt: composedPrompt, fileRefs: agyRefs, focusComposer: true })
    notifyInfo(t('agent.handoff.deferredStreaming', { agent: targetDisplayName(target) }))
    return { target, sent: false, deferredReason: 'streaming' }
  }
  if (!composedPrompt && agyRefs.length === 0) {
    receiveAntigravityHandoff({ prompt: '', fileRefs: agyRefs, focusComposer: true })
    return { target, sent: false, deferredReason: 'empty-prompt' }
  }

  const ok = await sendAntigravityPrompt(workspaceRoot, composedPrompt, agyRefs, plat)
  if (!ok) {
    receiveAntigravityHandoff({ prompt: composedPrompt, fileRefs: agyRefs, focusComposer: true })
    notifyWarning(t('agent.handoff.sendFailed', { agent: targetDisplayName(target) }))
    return { target, sent: false, deferredReason: 'send-failed' }
  }
  return { target, sent: true }
}

export function resetAgentHandoffForTest(): void {
  lastActiveAgent = null
  emitBus()
}
