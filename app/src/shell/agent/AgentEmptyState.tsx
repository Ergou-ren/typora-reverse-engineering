// Unified Cold-Start / Disconnected Empty State shell shared by AntigravityPanel & CodexPanel (Issue #358).
// Uses Quiet Action Row cards (soft C1 tint or paper outline, zero dark solid primary buttons).

import { memo, type ReactNode } from 'react'
import { ArrowRight, Icon } from '../../ui/Icon'
import { AgentErrorBanner } from './AgentConversationParts'
import './styles.css'

export interface AgentEmptyActionRow {
  key: string
  icon: ReactNode
  title: string
  subtitle?: string
  accent?: boolean
  disabled?: boolean
  showArrow?: boolean
  testId?: string
  onClick: () => void
}

export interface AgentEmptyStateProps {
  testId?: string
  badge: ReactNode
  title: string
  description: string
  meta?: ReactNode
  error?: string | null
  errorTestId?: string
  errorClassName?: string
  autoConnectingLabel?: string | null
  autoConnectingTestId?: string
  extra?: ReactNode
  actions?: readonly AgentEmptyActionRow[]
  footer?: ReactNode
}

export const AgentEmptyState = memo(function AgentEmptyState({
  testId,
  badge,
  title,
  description,
  meta,
  error,
  errorTestId,
  errorClassName,
  autoConnectingLabel,
  autoConnectingTestId,
  extra,
  actions = [],
  footer,
}: AgentEmptyStateProps) {
  return (
    <div className="wb-agent-empty" data-testid={testId}>
      <div className="wb-agent-empty-hero">
        <span className="wb-agent-empty-badge" aria-hidden="true">
          {badge}
        </span>
        <div className="wb-agent-empty-title">{title}</div>
        <div className="wb-agent-empty-desc">{description}</div>
        {meta && <div className="wb-agent-empty-meta">{meta}</div>}
      </div>

      {!autoConnectingLabel && error && (
        <AgentErrorBanner message={error} testId={errorTestId} className={errorClassName} />
      )}

      {autoConnectingLabel ? (
        <div
          className="wb-agent-autoconnect-card"
          role="status"
          aria-live="polite"
          data-testid={autoConnectingTestId}
        >
          <span className="wb-agent-autoconnect-dot" aria-hidden="true" />
          <span className="wb-agent-autoconnect-text">{autoConnectingLabel}</span>
        </div>
      ) : (
        <>
          {extra}
          {actions.length > 0 && (
            <div className="wb-agent-action-list">
              {actions.map((action) => (
                <button
                  key={action.key}
                  type="button"
                  className={`wb-agent-action-row${action.accent ? ' is-accent' : ''}`}
                  data-testid={action.testId}
                  disabled={action.disabled}
                  onClick={action.onClick}
                >
                  <span className="wb-agent-action-row-icon" aria-hidden="true">
                    {action.icon}
                  </span>
                  <span className="wb-agent-action-row-text">
                    <span className="wb-agent-action-row-title">{action.title}</span>
                    {action.subtitle && (
                      <span className="wb-agent-action-row-sub">{action.subtitle}</span>
                    )}
                  </span>
                  {action.showArrow && (
                    <Icon icon={ArrowRight} size={13} className="wb-agent-action-row-arrow" />
                  )}
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {footer}
    </div>
  )
})
