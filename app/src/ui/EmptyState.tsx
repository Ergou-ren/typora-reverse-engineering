// Shared empty-state presentation (Issue #69, UI design §4.3 & §10.5).
// Reuses `ui/Icon.tsx` (`lucide-react`) and `tokens.css` variables so every
// empty surface (stage, file tree, search, outline, annotations) shares a
// calm, consistent visual hierarchy in both light and dark themes.
import type { LucideIcon } from 'lucide-react'
import { Icon } from './Icon'

export interface EmptyStateAction {
  label: string
  onClick: () => void
  variant?: 'primary' | 'secondary'
}

export interface EmptyStateProps {
  icon: LucideIcon
  title?: string
  description: string
  action?: EmptyStateAction
  secondaryAction?: EmptyStateAction
  /** `'stage'` centers generously in the main canvas; `'panel'` fits the 256px sidebar. */
  variant?: 'stage' | 'panel'
  className?: string
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  secondaryAction,
  variant = 'panel',
  className,
}: EmptyStateProps) {
  const iconSize = variant === 'stage' ? 22 : 18
  const strokeWidth = variant === 'stage' ? 1.5 : 1.6
  const rootClass = ['wb-emptystate', `wb-emptystate-${variant}`, className]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={rootClass}>
      <div className="wb-emptystate-icon" aria-hidden="true">
        <Icon icon={icon} size={iconSize} strokeWidth={strokeWidth} />
      </div>
      {title && <p className="wb-emptystate-title">{title}</p>}
      <p className="wb-emptystate-desc">{description}</p>
      {(action || secondaryAction) && (
        <div className="wb-emptystate-actions">
          {action && (
            <button
              type="button"
              className={`wb-emptystate-btn ${
                action.variant === 'primary' ? 'wb-emptystate-btn-primary' : ''
              }`.trim()}
              onClick={action.onClick}
            >
              {action.label}
            </button>
          )}
          {secondaryAction && (
            <button
              type="button"
              className={`wb-emptystate-btn ${
                secondaryAction.variant === 'primary' ? 'wb-emptystate-btn-primary' : ''
              }`.trim()}
              onClick={secondaryAction.onClick}
            >
              {secondaryAction.label}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
