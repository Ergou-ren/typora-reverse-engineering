// Shared pure-React collapsible Tool Call blocks for Antigravity & Codex (Issue #358).
// Supports both single-item tool strips (Antigravity) and grouped tool summaries (Codex)
// with zero innerHTML and React.memo streaming performance isolation.

import { memo, useState } from 'react'
import { ChevronDown, ChevronRight, Icon } from '../../ui/Icon'
import './styles.css'

export interface SharedToolCallItem {
  id: string
  title: string
  status: 'running' | 'completed' | 'failed'
  statusLabel?: string
  input?: string | null
  output?: string | null
  locations?: readonly string[]
}

export const AgentToolCallStrip = memo(function AgentToolCallStrip({
  item,
  testId = 'agy-tool-strip',
}: {
  item: SharedToolCallItem
  testId?: string
}) {
  const [expanded, setExpanded] = useState(false)
  const hasDetail = Boolean(
    item.input || item.output || (item.locations && item.locations.length > 0),
  )
  const statusClass =
    item.status === 'completed' ? 'is-done' : item.status === 'failed' ? 'is-error' : 'is-running'

  return (
    <div className={`wb-agent-tool-strip ${statusClass}`} data-testid={testId}>
      <button
        type="button"
        className="wb-agent-tool-header"
        aria-expanded={expanded}
        onClick={() => hasDetail && setExpanded((prev) => !prev)}
        disabled={!hasDetail}
      >
        <span className={`wb-agent-tool-dot ${statusClass}`} aria-hidden="true" />
        <span className="wb-agent-tool-title">{item.title}</span>
        {item.statusLabel && <span className="wb-agent-tool-status">{item.statusLabel}</span>}
        {hasDetail && (
          <Icon
            icon={expanded ? ChevronDown : ChevronRight}
            size={12}
            className="wb-agent-tool-chev"
          />
        )}
      </button>
      {expanded && hasDetail && (
        <div className="wb-agent-tool-body">
          {item.locations && item.locations.length > 0 && (
            <div className="wb-agent-tool-locs">{item.locations.join(', ')}</div>
          )}
          {item.input && <pre className="wb-agent-tool-pre">{item.input}</pre>}
          {item.output && <pre className="wb-agent-tool-pre wb-agent-tool-out">{item.output}</pre>}
        </div>
      )}
    </div>
  )
})

export const AgentToolCallGroup = memo(function AgentToolCallGroup({
  items,
  summaryText,
  wrapperTestId,
  toggleTestId = 'codex-tool-toggle',
  detailsTestId = 'codex-tool-details',
}: {
  items: readonly SharedToolCallItem[]
  summaryText: string
  wrapperTestId?: string
  toggleTestId?: string
  detailsTestId?: string
}) {
  const [expanded, setExpanded] = useState(false)
  if (items.length === 0) return null
  const hasRunning = items.some((i) => i.status === 'running')

  return (
    <div className="wb-agent-tool-group" data-testid={wrapperTestId}>
      <button
        type="button"
        className="wb-agent-tool-group-toggle"
        data-testid={toggleTestId}
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <span
          className={`wb-agent-tool-dot ${hasRunning ? 'is-running' : 'is-done'}`}
          aria-hidden="true"
        />
        <span className="wb-agent-tool-group-summary">{summaryText}</span>
        <Icon
          icon={expanded ? ChevronDown : ChevronRight}
          size={12}
          className="wb-agent-tool-chev"
        />
      </button>
      {expanded && (
        <div className="wb-agent-tool-group-details" data-testid={detailsTestId}>
          {items.map((tool) => (
            <div key={tool.id} className="wb-agent-tool-group-row">
              <div className="wb-agent-tool-group-row-head">
                <span className="wb-agent-tool-group-row-title">{tool.title}</span>
                {tool.statusLabel && (
                  <span className="wb-agent-tool-status">{tool.statusLabel}</span>
                )}
              </div>
              {tool.locations && tool.locations.length > 0 && (
                <div className="wb-agent-tool-locs">{tool.locations.join(', ')}</div>
              )}
              {tool.input && <pre className="wb-agent-tool-pre">{tool.input}</pre>}
              {tool.output && (
                <pre className="wb-agent-tool-pre wb-agent-tool-out">{tool.output}</pre>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
})
