// Sidebar "Sessions" panel (workbench-ui-design §6.4, ADR 0010 §2.3, Issue #163).
// Lists active and exited local terminal cards only (SSH deferred past v1.0):
// status dot, terminal icon, title, stage/shelf location badge swapping to a
// close button on hover/focus, click to focus or swap in from shelf, and a
// unified EmptyState when no local terminal is open.
import { useEffect, useState } from 'react'
import { t } from '../i18n'
import type { CardManager } from './cardManager'
import type { CardInstance } from './types'
import { EmptyState } from '../ui/EmptyState'
import { Icon, Plus, Terminal, X } from '../ui/Icon'
import { isTerminalSessionExited, listTerminalCards } from './sessionsModel'

export function SessionsPanel(props: { manager: CardManager; onNewTerminal: () => void }) {
  const { manager, onNewTerminal } = props
  const [, force] = useState(0)

  useEffect(() => {
    const bump = () => force((n) => n + 1)
    const unsubChange = manager.onChange(bump)
    const unsubCard = manager.onCardEvent(bump)
    return () => {
      unsubChange()
      unsubCard()
    }
  }, [manager])

  const terminals = listTerminalCards(manager)

  const activateSession = (card: CardInstance) => {
    if (manager.isStashed(card)) {
      void manager.swapIn(manager.cardId(card))
      return
    }
    manager.focusCard(card)
    card.focus()
  }

  return (
    <div className="wb-sessions-panel" data-panel="sessions">
      <div className="wb-sessions-header">
        <span className="wb-sessions-title">{t('sessions.title')}</span>
        <button
          type="button"
          className="wb-sessions-newbtn"
          title={t('sessions.newTerminal')}
          aria-label={t('sessions.newTerminal')}
          onClick={onNewTerminal}
        >
          <Icon icon={Plus} size={14} />
        </button>
      </div>
      {terminals.length === 0 ? (
        <EmptyState
          variant="panel"
          icon={Terminal}
          title={t('empty.sessions.title')}
          description={t('empty.sessions.desc')}
          action={{
            label: t('sessions.newTerminal'),
            variant: 'primary',
            onClick: onNewTerminal,
          }}
        />
      ) : (
        <div className="wb-sessions-list" role="list" aria-label={t('sessions.title')}>
          {terminals.map((card) => {
            const id = manager.cardId(card)
            const stashed = manager.isStashed(card)
            const exited = isTerminalSessionExited(card)
            const focused = manager.focused === card && !stashed
            const title = card.title()
            const statusLabel = exited ? t('sessions.statusExited') : t('sessions.statusRunning')
            const locLabel = stashed ? t('sessions.shelf') : t('sessions.stage')
            return (
              <div
                key={id}
                role="listitem"
                className={`wb-session-row${focused ? ' active' : ''}${exited ? ' exited' : ''}`}
                data-session-card-id={id}
                data-session-state={exited ? 'exited' : 'running'}
                data-session-location={stashed ? 'shelf' : 'stage'}
                onClick={() => activateSession(card)}
              >
                <span
                  className={`wb-session-dot ${exited ? 'exited' : 'running'}`}
                  title={statusLabel}
                  aria-label={statusLabel}
                />
                <span className="wb-session-icon">
                  <Icon icon={Terminal} size={14} />
                </span>
                <span className="wb-session-name" title={title}>
                  {title}
                </span>
                <span className="wb-session-right">
                  <span className="wb-session-loc">{locLabel}</span>
                  <button
                    type="button"
                    className="wb-session-close"
                    title={t('sessions.closeSession')}
                    aria-label={t('sessions.closeSession')}
                    onClick={(e) => {
                      e.stopPropagation()
                      void manager.close(card)
                    }}
                  >
                    <Icon icon={X} size={12} />
                  </button>
                </span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
