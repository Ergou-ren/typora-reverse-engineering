// Shared pure-paper `@` workspace file/directory fuzzy picker popover (Issue #358).
// Uses ADR 0002 registerKeyInterceptor for Escape dismissal (zero bare window keydown).

import { memo, useEffect, useRef } from 'react'
import { registerKeyInterceptor } from '../../commands/dispatcher'
import { t } from '../../i18n'
import { FileText, Folder, Icon } from '../../ui/Icon'
import type { RankedAtCandidate } from './atPickerModel'
import './styles.css'

export interface AgentAtPickerProps {
  open: boolean
  query: string
  candidates: readonly RankedAtCandidate[]
  activeIndex: number
  onSelect: (candidate: RankedAtCandidate) => void
  onHoverIndex: (index: number) => void
  onClose: () => void
  anchorRef?: React.RefObject<HTMLElement | null>
}

function HighlightedPath({
  relPath,
  matchIndices,
}: {
  relPath: string
  matchIndices: readonly number[]
}) {
  if (matchIndices.length === 0) {
    return <span className="wb-agent-at-path">{relPath}</span>
  }
  const matchSet = new Set(matchIndices)
  const nodes: React.ReactNode[] = []
  let buf = ''
  let inMatch = false
  for (let i = 0; i < relPath.length; i++) {
    const hit = matchSet.has(i)
    if (hit !== inMatch) {
      if (buf) {
        nodes.push(
          inMatch ? (
            <mark key={`m-${i}`} className="wb-agent-at-hl">
              {buf}
            </mark>
          ) : (
            <span key={`t-${i}`}>{buf}</span>
          ),
        )
      }
      buf = relPath[i]
      inMatch = hit
    } else {
      buf += relPath[i]
    }
  }
  if (buf) {
    nodes.push(
      inMatch ? (
        <mark key="m-end" className="wb-agent-at-hl">
          {buf}
        </mark>
      ) : (
        <span key="t-end">{buf}</span>
      ),
    )
  }
  return <span className="wb-agent-at-path">{nodes}</span>
}

export const AgentAtPicker = memo(function AgentAtPicker({
  open,
  query,
  candidates,
  activeIndex,
  onSelect,
  onHoverIndex,
  onClose,
  anchorRef,
}: AgentAtPickerProps) {
  const listRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node
      if (listRef.current?.contains(target)) return
      if (anchorRef?.current?.contains(target)) return
      onClose()
    }
    const unregKey = registerKeyInterceptor((ev) => {
      if (ev.key === 'Escape') {
        onClose()
        return true
      }
      return false
    })
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      unregKey()
    }
  }, [open, onClose, anchorRef])

  useEffect(() => {
    if (!open) return
    const activeEl = listRef.current?.querySelector<HTMLElement>(`[data-at-index="${activeIndex}"]`)
    activeEl?.scrollIntoView?.({ block: 'nearest' })
  }, [open, activeIndex])

  if (!open) return null

  return (
    <div
      ref={listRef}
      className="wb-agent-at-popover"
      role="listbox"
      aria-label={t('agent.atPicker.label')}
      data-testid="agent-at-picker"
    >
      <div className="wb-agent-at-header">
        <span className="wb-agent-at-title">
          {query ? t('agent.atPicker.matching', { query }) : t('agent.atPicker.heading')}
        </span>
        <span className="wb-agent-at-hint">{t('agent.atPicker.hint')}</span>
      </div>
      {candidates.length === 0 ? (
        <div className="wb-agent-at-empty" data-testid="agent-at-empty">
          {t('agent.atPicker.empty')}
        </div>
      ) : (
        <div className="wb-agent-at-list">
          {candidates.map((item, idx) => {
            const isSelected = idx === activeIndex
            return (
              <button
                key={`${item.kind}:${item.relPath}`}
                type="button"
                role="option"
                aria-selected={isSelected}
                data-at-index={idx}
                data-at-kind={item.kind}
                data-at-path={item.relPath}
                className={`wb-agent-at-option${isSelected ? ' is-active' : ''}`}
                onMouseEnter={() => onHoverIndex(idx)}
                onMouseDown={(ev) => {
                  // Prevent textarea blur before selection completes.
                  ev.preventDefault()
                }}
                onClick={() => onSelect(item)}
              >
                <span className="wb-agent-at-icon" aria-hidden="true">
                  <Icon icon={item.kind === 'dir' ? Folder : FileText} size={13} />
                </span>
                <HighlightedPath relPath={item.relPath} matchIndices={item.matchIndices} />
                {item.kind === 'dir' && (
                  <span className="wb-agent-at-tag">{t('agent.atPicker.dirTag')}</span>
                )}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
})
