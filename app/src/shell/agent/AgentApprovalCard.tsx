// Shared warm-amber pure-paper inline Approval Card for Antigravity & Codex (Issue #358).
// Uses soft C1 primary tint + paper outline buttons (zero dark solid primary buttons).

import { memo } from 'react'
import { Check, Icon, TriangleAlert } from '../../ui/Icon'
import './styles.css'

export interface AgentApprovalCardProps {
  testId: string
  requestId?: string
  eyebrow: string
  badgeText?: string
  title?: string
  detail?: string | null
  locations?: readonly string[]
  resolved?: boolean
  disabled?: boolean
  allowOnceLabel: string
  allowSessionLabel: string
  rejectLabel: string
  allowOnceTestId?: string
  allowSessionTestId?: string
  rejectTestId?: string
  onAllowOnce: () => void
  onAllowSession: () => void
  onReject: () => void
}

export const AgentApprovalCard = memo(function AgentApprovalCard({
  testId,
  requestId,
  eyebrow,
  badgeText,
  title,
  detail,
  locations,
  resolved = false,
  disabled = false,
  allowOnceLabel,
  allowSessionLabel,
  rejectLabel,
  allowOnceTestId,
  allowSessionTestId,
  rejectTestId,
  onAllowOnce,
  onAllowSession,
  onReject,
}: AgentApprovalCardProps) {
  return (
    <div
      className={`wb-agent-approval-card${resolved ? ' is-resolved' : ''}`}
      role="region"
      aria-label={eyebrow}
      data-testid={testId}
      data-request-id={requestId}
    >
      <div className="wb-agent-approval-head">
        <Icon icon={TriangleAlert} size={13} className="wb-agent-approval-icon" />
        <span className="wb-agent-approval-eyebrow">{eyebrow}</span>
        {badgeText && <span className="wb-agent-approval-badge">{badgeText}</span>}
      </div>
      {title && <div className="wb-agent-approval-title">{title}</div>}
      {detail && (
        <pre className="wb-agent-approval-detail">
          <code>{detail}</code>
        </pre>
      )}
      {locations && locations.length > 0 && (
        <div className="wb-agent-approval-locs">{locations.join(' · ')}</div>
      )}
      {!resolved && (
        <div className="wb-agent-approval-actions">
          <button
            type="button"
            className="wb-agent-approval-btn wb-agent-approval-btn-c1"
            data-testid={allowOnceTestId}
            data-approval-action="allow_once"
            disabled={disabled}
            onClick={onAllowOnce}
          >
            <Icon icon={Check} size={12} />
            <span>{allowOnceLabel}</span>
          </button>
          <button
            type="button"
            className="wb-agent-approval-btn"
            data-testid={allowSessionTestId}
            data-approval-action="allow_session"
            disabled={disabled}
            onClick={onAllowSession}
          >
            {allowSessionLabel}
          </button>
          <button
            type="button"
            className="wb-agent-approval-btn"
            data-testid={rejectTestId}
            data-approval-action="decline"
            disabled={disabled}
            onClick={onReject}
          >
            {rejectLabel}
          </button>
        </div>
      )}
    </div>
  )
})
