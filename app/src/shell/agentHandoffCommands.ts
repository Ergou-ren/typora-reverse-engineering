// ADR 0002 command registrations for Workbench -> Agent Handoff (Issue #336).
// Registers `Mod-Shift-l` (⌘⇧L) and palette presets without any bare window keydown listeners.

import type { Binding, Command } from '../commands/types'
import { t } from '../i18n'
import { platform as defaultPlatform } from '../platform'
import type { Platform } from '../platform/types'
import {
  promptForSelectionPreset,
  sendToAgent,
  type AgentContextAttachment,
  type AgentHandoffTarget,
  type AgentSelectionPreset,
} from './agentHandoff'
import type { CardManager } from './cardManager'
import { isMarkdownCard } from './markdownGuard'
import type { CardInstance } from './types'
import { getUi, notifyInfo } from './uiStore'

const MAX_SELECTION_EXCERPT = 4000
const MAX_UNSAVED_CARD_EXCERPT = 2000

const AGENT_FILE_HANDOFF_KINDS = new Set(['markdown', 'pdf', 'epub', 'table', 'drawing', 'mindmap'])

/**
 * Returns true for document / reader / data cards eligible for the card titlebar
 * "Send to Agent ▸" handoff entry (Issue #337). Excludes Terminal / Git Diff cards
 * which have dedicated touchpoints (#338 / #339).
 */
export function isCardAgentHandoffEligible(card: CardInstance | null | undefined): boolean {
  if (!card) return false
  if (AGENT_FILE_HANDOFF_KINDS.has(card.kind)) return true
  if (card.kind === 'terminal' || card.kind === 'git-diff') return false
  return Boolean(card.path())
}

/**
 * Builds a safe Agent context attachment from a stage card without ever touching disk.
 * Saved workspace files attach their relative/absolute path; unsaved Markdown drafts
 * attach only their title and a bounded in-memory excerpt (O(slice), never doc.toString()).
 */
export function extractCardFileAttachment(
  card: CardInstance,
  workspaceRoot: string | null,
): AgentContextAttachment {
  const absPath = card.path()
  const label = card.title() || 'untitled.md'

  let relPath: string | null = null
  if (absPath && workspaceRoot) {
    const normRoot = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '')
    const normFile = absPath.replace(/\\/g, '/')
    if (normRoot && normFile.startsWith(`${normRoot}/`)) {
      relPath = normFile.slice(normRoot.length + 1)
    }
  }

  let excerpt: string | null = null
  if (!absPath && isMarkdownCard(card)) {
    const editor = card.activeEditor?.() ?? card.view
    const docLen = editor.state.doc.length
    if (docLen > 0) {
      const sliced = editor.state.sliceDoc(0, Math.min(docLen, MAX_UNSAVED_CARD_EXCERPT))
      if (sliced.trim().length > 0) excerpt = sliced
    }
  }

  return {
    kind: 'file',
    relPath,
    absPath,
    startLine: null,
    endLine: null,
    excerpt,
    label,
  }
}

export type CardFileAgentAction = 'attach' | 'summarize' | 'proofread'

export async function dispatchCardFileToAgent(opts: {
  card: CardInstance | null | undefined
  action: CardFileAgentAction
  target?: AgentHandoffTarget
  source?: string
  platform?: Platform
}): Promise<boolean> {
  if (!opts.card || !isCardAgentHandoffEligible(opts.card)) {
    notifyInfo(t('agent.handoff.noActiveFile'))
    return false
  }
  const attachment = extractCardFileAttachment(opts.card, getUi().workspaceRoot)
  if (opts.action === 'attach') {
    await sendToAgent(
      {
        target: opts.target,
        contexts: [attachment],
        autoSend: false,
        source: opts.source ?? 'card:attach',
      },
      opts.platform ?? defaultPlatform,
    )
    return true
  }
  const prompt =
    opts.action === 'summarize' ? t('agent.prompt.summarizeFile') : t('agent.prompt.proofreadFile')
  await sendToAgent(
    {
      target: opts.target,
      contexts: [attachment],
      prompt,
      autoSend: true,
      source: opts.source ?? `card:${opts.action}`,
    },
    opts.platform ?? defaultPlatform,
  )
  return true
}

/**
 * Extracts a safe context attachment from the focused (or last focused) Markdown card.
 * When text is selected, returns a `'selection'` attachment with exact 1-based line range
 * and excerpt; when selection is empty, returns a `'file'` attachment for the document.
 */
export function extractMarkdownSelectionAttachment(
  manager: CardManager | null | undefined,
  workspaceRoot: string | null,
): { attachment: AgentContextAttachment; hasSelection: boolean } | null {
  if (!manager) return null
  const focused = manager.focused
  const card =
    focused && isMarkdownCard(focused)
      ? focused
      : manager.lastMarkdownCard && isMarkdownCard(manager.lastMarkdownCard)
        ? manager.lastMarkdownCard
        : null
  if (!card) return null

  const editor = card.activeEditor?.() ?? card.view
  const doc = editor.state.doc
  const sel = editor.state.selection.main
  const absPath = card.path()
  const label = card.title() || 'untitled.md'

  let relPath: string | null = null
  if (absPath && workspaceRoot) {
    const normRoot = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '')
    const normFile = absPath.replace(/\\/g, '/')
    if (normRoot && normFile.startsWith(`${normRoot}/`)) {
      relPath = normFile.slice(normRoot.length + 1)
    }
  }

  if (sel.from !== sel.to) {
    const startLine = doc.lineAt(sel.from).number
    const endPos = sel.to > sel.from ? sel.to - 1 : sel.to
    const endLine = Math.max(startLine, doc.lineAt(endPos).number)
    const excerpt = editor.state.sliceDoc(
      sel.from,
      Math.min(sel.to, sel.from + MAX_SELECTION_EXCERPT),
    )
    if (excerpt.trim().length > 0) {
      return {
        hasSelection: true,
        attachment: {
          kind: 'selection',
          relPath,
          absPath,
          startLine,
          endLine,
          excerpt,
          label,
        },
      }
    }
  }

  return {
    hasSelection: false,
    attachment: {
      kind: 'file',
      relPath,
      absPath,
      startLine: null,
      endLine: null,
      excerpt: null,
      label,
    },
  }
}

export async function dispatchMarkdownSelectionToAgent(opts: {
  manager: CardManager | null | undefined
  preset: AgentSelectionPreset
  target?: AgentHandoffTarget
  source?: string
  platform?: Platform
}): Promise<boolean> {
  const workspaceRoot = getUi().workspaceRoot
  const extracted = extractMarkdownSelectionAttachment(opts.manager, workspaceRoot)
  if (!extracted) {
    if (opts.preset === 'ask') {
      // Even without an active Markdown card, ⌘⇧L wakes the preferred Agent composer cleanly.
      await sendToAgent(
        {
          target: opts.target,
          contexts: [],
          autoSend: false,
          source: opts.source ?? `command:${opts.preset}`,
        },
        opts.platform ?? defaultPlatform,
      )
      return true
    }
    notifyInfo(t('agent.handoff.noSelection'))
    return false
  }

  if (opts.preset !== 'ask' && !extracted.hasSelection) {
    notifyInfo(t('agent.handoff.noSelection'))
    return false
  }

  await sendToAgent(
    {
      target: opts.target,
      contexts: [extracted.attachment],
      prompt: promptForSelectionPreset(opts.preset),
      autoSend: opts.preset !== 'ask',
      source: opts.source ?? `command:${opts.preset}`,
    },
    opts.platform ?? defaultPlatform,
  )
  return true
}

export interface AgentHandoffCommandHooks {
  getManager: () => CardManager | null
  platform?: Platform
}

export function agentHandoffCommands(hooks: AgentHandoffCommandHooks): {
  commands: Command[]
  bindings: Binding[]
} {
  const runPreset = (preset: AgentSelectionPreset) => {
    void dispatchMarkdownSelectionToAgent({
      manager: hooks.getManager(),
      preset,
      source: `command:${preset}`,
      platform: hooks.platform,
    })
    return true
  }

  const runCardFileAction = (action: CardFileAgentAction) => {
    const mgr = hooks.getManager()
    const card =
      mgr?.focused && isCardAgentHandoffEligible(mgr.focused)
        ? mgr.focused
        : mgr?.lastMarkdownCard && isCardAgentHandoffEligible(mgr.lastMarkdownCard)
          ? mgr.lastMarkdownCard
          : null
    void dispatchCardFileToAgent({
      card,
      action,
      source: `command:${action}`,
      platform: hooks.platform,
    })
    return true
  }

  const commands: Command[] = [
    {
      id: 'agent.askSelection',
      title: 'Ask Agent about Selection / Current File',
      titleKey: 'cmd.agent.askSelection',
      scope: 'global',
      palette: true,
      keywords: ['agent', 'ask', 'codex', 'antigravity', 'selection', 'ai', 'wen', 'xuanqu'],
      run: () => runPreset('ask'),
    },
    {
      id: 'agent.polishSelection',
      title: 'Agent: Polish & Condense Selection',
      titleKey: 'cmd.agent.polishSelection',
      scope: 'global',
      palette: true,
      keywords: ['agent', 'polish', 'rewrite', 'codex', 'antigravity', 'runse', 'jingjian'],
      run: () => runPreset('polish'),
    },
    {
      id: 'agent.verifySelection',
      title: 'Agent: Verify Selection Against Source Code',
      titleKey: 'cmd.agent.verifySelection',
      scope: 'global',
      palette: true,
      keywords: ['agent', 'verify', 'check', 'source', 'code', 'hedui', 'yuanma'],
      run: () => runPreset('verify'),
    },
    {
      id: 'agent.explainSelection',
      title: 'Agent: Explain Selection',
      titleKey: 'cmd.agent.explainSelection',
      scope: 'global',
      palette: true,
      keywords: ['agent', 'explain', 'codex', 'antigravity', 'jieshi'],
      run: () => runPreset('explain'),
    },
    {
      id: 'agent.attachActiveFile',
      title: 'Agent: Attach Active File to Composer',
      titleKey: 'cmd.agent.attachActiveFile',
      scope: 'global',
      palette: true,
      keywords: ['agent', 'attach', 'file', 'document', 'codex', 'antigravity', 'fujia', 'wenjian'],
      run: () => runCardFileAction('attach'),
    },
    {
      id: 'agent.summarizeActiveFile',
      title: 'Agent: Summarize Active Document',
      titleKey: 'cmd.agent.summarizeActiveFile',
      scope: 'global',
      palette: true,
      keywords: ['agent', 'summarize', 'summary', 'tldr', 'codex', 'antigravity', 'zongjie'],
      run: () => runCardFileAction('summarize'),
    },
    {
      id: 'agent.proofreadActiveFile',
      title: 'Agent: Proofread Terms & Broken Links',
      titleKey: 'cmd.agent.proofreadActiveFile',
      scope: 'global',
      palette: true,
      keywords: ['agent', 'proofread', 'terms', 'links', 'wikilink', 'jiaodui', 'silian'],
      run: () => runCardFileAction('proofread'),
    },
  ]

  const bindings: Binding[] = [{ key: 'Mod-Shift-l', command: 'agent.askSelection' }]

  return { commands, bindings }
}
