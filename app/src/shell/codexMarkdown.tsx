// Safe, zero-HTML-injection React Markdown renderer for Codex assistant responses
// (ADR 0024, Issue #324, Issue #341). Delegates to the shared `AgentMarkdown`
// renderer so Codex and Antigravity share identical XSS-free rendering,
// workspace `file:line` jump links, and pure-paper backflow controls.

import { memo } from 'react'
import { AgentMarkdown, type AgentBackflowHandlers } from './agentMarkdown'

export interface CodexMarkdownProps {
  text: string
  streaming?: boolean
  onOpenExternalUrl?: (url: string) => void
  backflow?: AgentBackflowHandlers
}

export const CodexMarkdown = memo(function CodexMarkdown({
  text,
  streaming,
  onOpenExternalUrl,
  backflow,
}: CodexMarkdownProps) {
  return (
    <AgentMarkdown
      text={text}
      variant="codex"
      streaming={streaming}
      onOpenExternalUrl={onOpenExternalUrl}
      backflow={backflow}
    />
  )
})
