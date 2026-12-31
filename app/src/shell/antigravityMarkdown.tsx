// Pure React safe Markdown renderer for Antigravity assistant responses
// (ADR 0025, Issue #332, Issue #341). Delegates to the shared `AgentMarkdown`
// renderer so Antigravity and Codex share identical XSS-free rendering,
// workspace `file:line` jump links, and pure-paper backflow controls.

import { memo } from 'react'
import { AgentMarkdown, type AgentBackflowHandlers } from './agentMarkdown'

export interface AntigravityMarkdownProps {
  text: string
  streaming?: boolean
  onOpenExternalUrl?: (url: string) => void
  backflow?: AgentBackflowHandlers
}

export const AntigravityMarkdown = memo(function AntigravityMarkdown({
  text,
  streaming,
  onOpenExternalUrl,
  backflow,
}: AntigravityMarkdownProps) {
  return (
    <AgentMarkdown
      text={text}
      variant="agy"
      streaming={streaming}
      onOpenExternalUrl={onOpenExternalUrl}
      backflow={backflow}
    />
  )
})
