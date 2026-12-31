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
import { getUi, notifyInfo } from './uiStore'

const MAX_SELECTION_EXCERPT = 4000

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
  ]

  const bindings: Binding[] = [{ key: 'Mod-Shift-l', command: 'agent.askSelection' }]

  return { commands, bindings }
}
