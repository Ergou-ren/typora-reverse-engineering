// Shared React hook wiring `AgentBackflowHandlers` for both `AntigravityPanel`
// and `CodexPanel` (Issue #341). Kept in a dedicated non-component module for
// clean Fast Refresh and zero per-keystroke re-render overhead.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { t } from '../i18n'
import type { Platform } from '../platform/types'
import type { CardManager } from './cardManager'
import {
  createUntitledDocFromAgent,
  insertAtCursorInFocusedMarkdown,
  inspectFocusedMarkdownTarget,
  openWorkspaceFileRef,
  replaceSelectionInFocusedMarkdown,
  type FocusedMarkdownTargetState,
} from './agentBackflow'
import type { AgentBackflowHandlers } from './agentMarkdown'
import { notifySuccess } from './uiStore'

function sameTargetState(a: FocusedMarkdownTargetState, b: FocusedMarkdownTargetState): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'markdown-selection' && b.kind === 'markdown-selection') {
    return a.from === b.from && a.to === b.to
  }
  return true
}

export function useAgentBackflowHandlers(
  manager: CardManager,
  workspaceRoot: string | null,
  plat: Platform,
): AgentBackflowHandlers {
  const [targetState, setTargetState] = useState<FocusedMarkdownTargetState>(() =>
    inspectFocusedMarkdownTarget(manager),
  )

  const refreshTargetState = useCallback(() => {
    const next = inspectFocusedMarkdownTarget(manager)
    setTargetState((prev) => (sameTargetState(prev, next) ? prev : next))
  }, [manager])

  useEffect(() => {
    if (typeof manager.onChange !== 'function') return
    return manager.onChange(() => {
      refreshTargetState()
    })
  }, [manager, refreshTargetState])

  return useMemo<AgentBackflowHandlers>(
    () => ({
      targetState,
      onRefreshTargetState: refreshTargetState,
      onOpenFileRef: (ref) => {
        void openWorkspaceFileRef(ref, workspaceRoot, manager, plat)
      },
      onReplaceSelection: (text) => {
        replaceSelectionInFocusedMarkdown(manager, text)
        refreshTargetState()
      },
      onInsertAtCursor: (text) => {
        insertAtCursorInFocusedMarkdown(manager, text)
        refreshTargetState()
      },
      onNewDocument: (text) => {
        void createUntitledDocFromAgent(manager, text).then(() => refreshTargetState())
      },
      onCopyText: async (text) => {
        try {
          const ok = await plat.writeClipboardText(text)
          if (ok) notifySuccess(t('agentBackflow.toast.copied'))
          return ok
        } catch {
          return false
        }
      },
    }),
    [manager, plat, refreshTargetState, targetState, workspaceRoot],
  )
}
