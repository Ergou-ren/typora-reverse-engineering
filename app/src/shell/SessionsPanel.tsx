// Sidebar "Sessions" panel (workbench-ui-design §6.4, ADR 0010, ADR 0018, Issues #163 & #195).
// Top section: active/exited local terminals & SSH sessions (clearly distinguished
// with Server icon + SSH badge). Bottom section: collapsible "SSH Hosts" listing
// saved password-free bookmarks (connect/edit/delete), read-only `~/.ssh/config`
// hosts (click to connect + refresh button), and "New SSH Connection…" action.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { t } from '../i18n'
import type { Platform, SshConfigHost, SshSavedHost, SshTargetInput } from '../platform/types'
import { formatSshTargetSubtitle } from '../modules/terminal/sshTarget'
import type { CardManager } from './cardManager'
import type { CardInstance } from './types'
import { EmptyState } from '../ui/EmptyState'
import {
  ChevronDown,
  ChevronRight,
  Icon,
  Pencil,
  Plus,
  RotateCw,
  Server,
  Terminal,
  Trash2,
  X,
} from '../ui/Icon'
import { isSshTerminalCard, isTerminalSessionExited, listTerminalCards } from './sessionsModel'
import {
  deleteSshBookmark,
  getSshHostsState,
  refreshSshHosts,
  subscribeSshHosts,
} from './sshHostsStore'
import { openSshDialog } from './uiStore'

export function SessionsPanel(props: {
  manager: CardManager
  platform?: Platform
  onNewTerminal: () => void
  onConnectSsh?: (target: SshTargetInput) => void
  onNewSsh?: () => void
}) {
  const { manager, onNewTerminal } = props
  const activePlatform = props.platform ?? manager.platform
  const [, force] = useState(0)
  const [sshCollapsed, setSshCollapsed] = useState(false)
  const sshState = useSyncExternalStore(subscribeSshHosts, getSshHostsState)

  useEffect(() => {
    const bump = () => force((n) => n + 1)
    const unsubChange = manager.onChange(bump)
    const unsubCard = manager.onCardEvent(bump)
    return () => {
      unsubChange()
      unsubCard()
    }
  }, [manager])

  useEffect(() => {
    void refreshSshHosts(activePlatform)
  }, [activePlatform])

  const terminals = listTerminalCards(manager)

  const connectSsh = (target: SshTargetInput) => {
    if (props.onConnectSsh) {
      props.onConnectSsh(target)
      return
    }
    void manager.openKind('terminal', { sshTarget: target })
  }

  const openNewSshModal = () => {
    if (props.onNewSsh) {
      props.onNewSsh()
      return
    }
    openSshDialog({ mode: 'connect' })
  }

  const activateSession = (card: CardInstance) => {
    if (manager.isStashed(card)) {
      void manager.swapIn(manager.cardId(card))
      return
    }
    manager.focusCard(card)
    card.focus()
  }

  const connectConfigHost = (h: SshConfigHost) => {
    connectSsh({ kind: 'alias', alias: h.alias })
  }

  const connectSavedHost = (h: SshSavedHost) => {
    connectSsh({
      kind: 'direct',
      host: h.host,
      ...(h.user ? { user: h.user } : {}),
      ...(h.port !== undefined ? { port: h.port } : {}),
      label: h.name,
    })
  }

  const totalSshHosts = sshState.savedHosts.length + sshState.configHosts.length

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

      <div className="wb-sessions-scroll">
        <div className="wb-sessions-section" data-sessions-section="running">
          <div className="wb-sessions-subhead">
            <span>{t('sessions.runningTitle')}</span>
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
            <div className="wb-sessions-list" role="list" aria-label={t('sessions.runningTitle')}>
              {terminals.map((card) => {
                const id = manager.cardId(card)
                const stashed = manager.isStashed(card)
                const exited = isTerminalSessionExited(card)
                const isSsh = isSshTerminalCard(card)
                const focused = manager.focused === card && !stashed
                const title = card.title()
                const statusLabel = exited
                  ? t('sessions.statusExited')
                  : t('sessions.statusRunning')
                const locLabel = stashed ? t('sessions.shelf') : t('sessions.stage')
                return (
                  <div
                    key={id}
                    role="listitem"
                    className={`wb-session-row${focused ? ' active' : ''}${exited ? ' exited' : ''}${isSsh ? ' is-ssh' : ''}`}
                    data-session-card-id={id}
                    data-session-kind={isSsh ? 'ssh' : 'local'}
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
                      <Icon icon={isSsh ? Server : Terminal} size={14} />
                    </span>
                    {isSsh && <span className="wb-ssh-badge">SSH</span>}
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

        <div className="wb-sessions-section wb-ssh-section" data-sessions-section="ssh">
          <div className="wb-sessions-subhead wb-ssh-subhead">
            <button
              type="button"
              className="wb-ssh-collapse-btn"
              aria-expanded={!sshCollapsed}
              onClick={() => setSshCollapsed((c) => !c)}
            >
              <Icon icon={sshCollapsed ? ChevronRight : ChevronDown} size={12} />
              <span>{t('sessions.sshSectionTitle')}</span>
            </button>
            <button
              type="button"
              className="wb-ssh-iconbtn"
              title={t('sessions.sshRefresh')}
              aria-label={t('sessions.sshRefresh')}
              disabled={sshState.loading}
              onClick={() => void refreshSshHosts(activePlatform)}
            >
              <Icon icon={RotateCw} size={12} />
            </button>
          </div>

          {!sshCollapsed && (
            <div className="wb-ssh-body">
              {sshState.savedHosts.length > 0 && (
                <div className="wb-ssh-group" data-ssh-group="saved">
                  <div className="wb-ssh-group-label">{t('sessions.sshSavedGroup')}</div>
                  <div
                    className="wb-sessions-list"
                    role="list"
                    aria-label={t('sessions.sshSavedGroup')}
                  >
                    {sshState.savedHosts.map((h) => {
                      const sub = formatSshTargetSubtitle(h)
                      return (
                        <div
                          key={h.id}
                          role="listitem"
                          className="wb-ssh-host-row"
                          data-ssh-saved-id={h.id}
                          onClick={() => connectSavedHost(h)}
                        >
                          <span className="wb-session-icon">
                            <Icon icon={Server} size={13} />
                          </span>
                          <span className="wb-ssh-host-text">
                            <span className="wb-ssh-host-name" title={h.name}>
                              {h.name}
                            </span>
                            {sub && (
                              <span className="wb-ssh-host-sub" title={sub}>
                                {sub}
                              </span>
                            )}
                          </span>
                          <span className="wb-ssh-host-actions">
                            <button
                              type="button"
                              className="wb-ssh-iconbtn"
                              title={t('sessions.sshEditBookmark')}
                              aria-label={t('sessions.sshEditBookmark')}
                              data-ssh-action="edit"
                              onClick={(e) => {
                                e.stopPropagation()
                                openSshDialog({ mode: 'edit', bookmark: h })
                              }}
                            >
                              <Icon icon={Pencil} size={12} />
                            </button>
                            <button
                              type="button"
                              className="wb-ssh-iconbtn wb-ssh-iconbtn-danger"
                              title={t('sessions.sshDeleteBookmark')}
                              aria-label={t('sessions.sshDeleteBookmark')}
                              data-ssh-action="delete"
                              onClick={(e) => {
                                e.stopPropagation()
                                void deleteSshBookmark(activePlatform, h.id)
                              }}
                            >
                              <Icon icon={Trash2} size={12} />
                            </button>
                          </span>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {sshState.configHosts.length > 0 && (
                <div className="wb-ssh-group" data-ssh-group="config">
                  <div className="wb-ssh-group-label">
                    <span>~/.ssh/config</span>
                    <span className="wb-ssh-readonly-tag">{t('sessions.sshReadOnly')}</span>
                  </div>
                  <div
                    className="wb-sessions-list"
                    role="list"
                    aria-label={t('sessions.sshConfigGroupAria')}
                  >
                    {sshState.configHosts.map((h) => {
                      const sub = formatSshTargetSubtitle(h)
                      return (
                        <div
                          key={h.alias}
                          role="listitem"
                          className="wb-ssh-host-row"
                          data-ssh-config-alias={h.alias}
                          onClick={() => connectConfigHost(h)}
                        >
                          <span className="wb-session-icon">
                            <Icon icon={Server} size={13} />
                          </span>
                          <span className="wb-ssh-host-text">
                            <span className="wb-ssh-host-name" title={h.alias}>
                              {h.alias}
                            </span>
                            {sub && (
                              <span className="wb-ssh-host-sub" title={sub}>
                                {sub}
                              </span>
                            )}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {totalSshHosts === 0 && sshState.loaded && (
                <div className="wb-ssh-empty">{t('sessions.sshEmpty')}</div>
              )}

              <button
                type="button"
                className="wb-ssh-newbtn"
                data-ssh-action="new-connection"
                onClick={openNewSshModal}
              >
                <Icon icon={Plus} size={13} />
                <span>{t('sessions.newSsh')}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
