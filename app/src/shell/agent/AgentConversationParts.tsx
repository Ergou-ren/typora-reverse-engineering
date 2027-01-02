// Shared conversation stream building blocks for AntigravityPanel & CodexPanel (Issue #358):
// - AgentUserCard
// - AgentChangedFiles
// - AgentStreamingIndicator
// - AgentErrorBanner
// - AgentStreamEmpty

import { memo } from 'react'
import { FileText, Icon, TriangleAlert } from '../../ui/Icon'
import './styles.css'

export interface AgentUserChip {
  key: string
  label: string
  title?: string
}

export const AgentUserCard = memo(function AgentUserCard({
  text,
  chips = [],
  testId,
}: {
  text: string
  chips?: readonly AgentUserChip[]
  testId?: string
}) {
  if (!text && chips.length === 0) return null
  return (
    <div className="wb-agent-user-card" data-testid={testId}>
      {chips.length > 0 && (
        <div className="wb-agent-user-chips">
          {chips.map((chip) => (
            <span key={chip.key} className="wb-agent-user-chip" title={chip.title ?? chip.label}>
              <Icon icon={FileText} size={11} />
              <span>{chip.label}</span>
            </span>
          ))}
        </div>
      )}
      {text && <div className="wb-agent-user-text">{text}</div>}
    </div>
  )
})

export interface AgentChangedFileItem {
  key: string
  displayName: string
  title: string
  statusBadge?: string
  added?: number
  deleted?: number
}

export const AgentChangedFiles = memo(function AgentChangedFiles({
  files,
  viewDiffLabel,
  onOpenDiff,
  listTestId,
  itemTestId,
  diffBtnTestId,
}: {
  files: readonly AgentChangedFileItem[]
  viewDiffLabel: string
  onOpenDiff: (key: string) => void
  listTestId?: string
  itemTestId?: string
  diffBtnTestId?: string
}) {
  if (files.length === 0) return null
  return (
    <div className="wb-agent-changed-files" data-testid={listTestId}>
      {files.map((file) => (
        <div key={file.key} className="wb-agent-changed-file-row" data-testid={itemTestId}>
          {file.statusBadge && (
            <span className={`wb-agent-file-badge is-${file.statusBadge.toLowerCase()}`}>
              {file.statusBadge}
            </span>
          )}
          <span className="wb-agent-file-name" title={file.title}>
            {file.displayName}
          </span>
          {((file.added ?? 0) > 0 || (file.deleted ?? 0) > 0) && (
            <span className="wb-agent-file-stats">
              {(file.added ?? 0) > 0 && <span className="wb-agent-stat-add">+{file.added}</span>}
              {(file.deleted ?? 0) > 0 && (
                <span className="wb-agent-stat-del">-{file.deleted}</span>
              )}
            </span>
          )}
          <button
            type="button"
            className="wb-agent-diff-btn"
            data-testid={diffBtnTestId}
            onClick={() => onOpenDiff(file.key)}
          >
            {viewDiffLabel}
          </button>
        </div>
      ))}
    </div>
  )
})

export const AgentStreamingIndicator = memo(function AgentStreamingIndicator({
  label,
  testId,
}: {
  label: string
  testId?: string
}) {
  return (
    <div className="wb-agent-streaming-indicator" data-testid={testId}>
      <span className="wb-agent-streaming-dot" aria-hidden="true" />
      <span>{label}</span>
    </div>
  )
})

export const AgentErrorBanner = memo(function AgentErrorBanner({
  message,
  actionLabel,
  onAction,
  testId,
  className,
}: {
  message: string
  actionLabel?: string
  onAction?: () => void
  testId?: string
  className?: string
}) {
  return (
    <div
      className={className ? `wb-agent-error-banner ${className}` : 'wb-agent-error-banner'}
      role="alert"
      data-testid={testId}
    >
      <Icon icon={TriangleAlert} size={13} className="wb-agent-error-icon" />
      <span className="wb-agent-error-text">{message}</span>
      {actionLabel && onAction && (
        <button type="button" className="wb-agent-error-action" onClick={onAction}>
          {actionLabel}
        </button>
      )}
    </div>
  )
})

export const AgentStreamEmpty = memo(function AgentStreamEmpty({
  title,
  subtitle,
  testId,
}: {
  title: string
  subtitle: string
  testId?: string
}) {
  return (
    <div className="wb-agent-stream-empty" data-testid={testId}>
      <div className="wb-agent-stream-empty-title">{title}</div>
      <p className="wb-agent-stream-empty-sub">{subtitle}</p>
    </div>
  )
})
