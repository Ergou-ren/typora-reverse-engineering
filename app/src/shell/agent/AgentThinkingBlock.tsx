// Shared collapsible Thinking / Reasoning block for Antigravity & Codex (Issue #358).
// Collapsed by default into a lightweight single-row pure-paper capsule; expands on click
// without causing stream jitter. Pure React rendering (zero innerHTML).

import { memo, useState } from 'react'
import { t } from '../../i18n'
import { ChevronDown, ChevronRight, Icon } from '../../ui/Icon'
import './styles.css'

export interface AgentThinkingBlockProps {
  text: string
  streaming?: boolean
  durationMs?: number | null
}

function formatDurationSec(durationMs: number | null | undefined): string | null {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 100) {
    return null
  }
  const sec = durationMs / 1000
  return sec >= 10 ? `${Math.round(sec)}s` : `${sec.toFixed(1)}s`
}

export const AgentThinkingBlock = memo(function AgentThinkingBlock({
  text,
  streaming = false,
  durationMs = null,
}: AgentThinkingBlockProps) {
  const [expanded, setExpanded] = useState(false)
  const trimmed = text.trim()
  if (!trimmed && !streaming) return null

  const durationLabel = !streaming ? formatDurationSec(durationMs) : null
  const label = streaming
    ? t('agent.thinking.streaming')
    : durationLabel
      ? t('agent.thinking.doneWithDuration', { duration: durationLabel })
      : t('agent.thinking.done')

  return (
    <div
      className={`wb-agent-thinking${streaming ? ' is-streaming' : ''}${expanded ? ' is-expanded' : ''}`}
      data-testid="agent-thinking-block"
      data-streaming={streaming ? 'true' : 'false'}
    >
      <button
        type="button"
        className="wb-agent-thinking-toggle"
        data-testid="agent-thinking-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <span
          className={`wb-agent-thinking-dot${streaming ? ' is-streaming' : ''}`}
          aria-hidden="true"
        />
        <span className="wb-agent-thinking-label">{label}</span>
        <Icon
          icon={expanded ? ChevronDown : ChevronRight}
          size={12}
          className="wb-agent-thinking-chev"
        />
      </button>
      {expanded && trimmed && (
        <div className="wb-agent-thinking-body" data-testid="agent-thinking-body">
          <pre className="wb-agent-thinking-pre">{trimmed}</pre>
        </div>
      )}
    </div>
  )
})
