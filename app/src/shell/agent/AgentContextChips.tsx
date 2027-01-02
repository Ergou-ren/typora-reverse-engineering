// Shared removable multi-file / directory context chips for Agent composers (Issue #358).

import { memo } from 'react'
import { FileText, Folder, Icon, X } from '../../ui/Icon'
import './styles.css'

export interface AgentContextChipItem {
  key: string
  label: string
  title?: string
  kind?: 'file' | 'dir'
}

export interface AgentContextChipsProps {
  items: readonly AgentContextChipItem[]
  removeLabel: string
  chipTestId?: string
  onRemove: (key: string) => void
}

export const AgentContextChips = memo(function AgentContextChips({
  items,
  removeLabel,
  chipTestId = 'agent-context-chip',
  onRemove,
}: AgentContextChipsProps) {
  if (items.length === 0) return null
  return (
    <div className="wb-agent-chips" data-testid="agent-composer-chips">
      {items.map((item) => (
        <span
          key={item.key}
          className="wb-agent-chip"
          title={item.title ?? item.label}
          data-testid={chipTestId}
        >
          <Icon icon={item.kind === 'dir' ? Folder : FileText} size={11} />
          <span className="wb-agent-chip-label">{item.label}</span>
          <button
            type="button"
            className="wb-agent-chip-remove"
            aria-label={removeLabel}
            onClick={() => onRemove(item.key)}
          >
            <Icon icon={X} size={10} />
          </button>
        </span>
      ))}
    </div>
  )
})
