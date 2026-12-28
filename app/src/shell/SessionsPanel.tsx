// Sidebar "Sessions" panel — Scheme 4 compact ops flow (workbench-ui-design §6.4,
// ADR 0010, ADR 0018, Issues #163, #195 & #274).
// Top section: compact 30px single-row running/exited local & SSH sessions with
// 2.2px left status bar (sage green running / muted gray exited) and pure floating
// active card. Bottom section: inset divider + collapsible SSH Hosts with header
// refresh + C1 `+SSH` quick action and compact 29px single-row saved/config hosts.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { t } from '../i18n'
import type { Platform, SshConfigHost, SshSavedHost, SshTargetInput } from '../platform/types'
import { formatSshTargetSubtitle } from '../modules/terminal/sshTarget'
import type { CardManager } from './cardManager'
import type { CardInstance } from './types'
import {
  ArrowUpRight,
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
  const runningCount = terminals.filter((card) => !isTerminalSessionExited(card)).length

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
          <Icon icon={Plus} size={13} />
        </button>
      </div>

      <div className="wb-sessions-scroll">
        <div className="wb-sessions-section" data-sessions-section="running">
          <div className="wb-sessions-subhead">
            <span className="wb-sessions-subhead-l">
              <span>{t('sessions.runningTitle')}</span>
              {runningCount > 0 && <span className="wb-sessions-count">{runningCount}</span>}
            </span>
          </div>
          {terminals.length === 0 ? (
            <div className="wb-sessions-empty-flow" data-sessions-empty="running">
              <div className="wb-sessions-empty-hint">{t('sessions.emptyRunning')}</div>
              <button
                type="button"
                className="wb-sessions-empty-action"
                data-sessions-action="new-local-terminal"
                onClick={onNewTerminal}
              >
                <span className="wb-sessions-empty-plus" aria-hidden="true">
                  <Icon icon={Plus} size={12} />
                </span>
                <span>{t('sessions.newLocalTerminal')}</span>
              </button>
            </div>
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
                const locLabel = exited
                  ? t('sessions.statusExited')
                  : stashed
                    ? t('sessions.shelf')
                    : ''
                return (
                  <div
                    key={id}
                    role="listitem"
                    className={`wb-session-row${focused ? ' active' : ''}${exited ? ' exited' : ' live'}${isSsh ? ' is-ssh' : ''}`}
                    data-session-card-id={id}
                    data-session-kind={isSsh ? 'ssh' : 'local'}
                    data-session-state={exited ? 'exited' : 'running'}
                    data-session-location={stashed ? 'shelf' : 'stage'}
                    title={`${title} · ${statusLabel}`}
                    onClick={() => activateSession(card)}
                  >
                    <span
                      className={`wb-session-icon ${isSsh ? 'is-ssh-icon' : ''}`.trim()}
                      aria-hidden="true"
                    >
                      <Icon icon={isSsh ? Server : Terminal} size={13} />
                    </span>
                    <span className="wb-session-name" title={title}>
                      {title}
                    </span>
                    <span className="wb-session-right">
                      <span className="wb-session-meta">
                        {isSsh && <span className="wb-ssh-badge">SSH</span>}
                        {locLabel && <span className="wb-session-loc">{locLabel}</span>}
                      </span>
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

        <div className="wb-sessions-divider" />

        <div className="wb-sessions-section wb-ssh-section" data-sessions-section="ssh">
          <div className="wb-sessions-subhead wb-ssh-subhead">
            <button
              type="button"
              className="wb-ssh-collapse-btn"
              aria-expanded={!sshCollapsed}
              onClick={() => setSshCollapsed((c) => !c)}
            >
              <Icon icon={sshCollapsed ? ChevronRight : ChevronDown} size={11} />
              <span>{t('sessions.sshSectionTitle')}</span>
              {totalSshHosts > 0 && <span className="wb-sessions-count">{totalSshHosts}</span>}
            </button>
            <div className="wb-ssh-head-actions">
              <button
                type="button"
                className="wb-ssh-iconbtn"
                title={t('sessions.sshRefresh')}
                aria-label={t('sessions.sshRefresh')}
                disabled={sshState.loading}
                onClick={() => void refreshSshHosts(activePlatform)}
              >
                <Icon icon={RotateCw} size={11} />
              </button>
              <button
                type="button"
                className="wb-ssh-addchip"
                data-ssh-action="new-connection"
                title={t('sessions.newSsh')}
                aria-label={t('sessions.newSsh')}
                onClick={openNewSshModal}
              >
                <Icon icon={Plus} size={10} />
                <span>SSH</span>
              </button>
            </div>
          </div>

          {!sshCollapsed && (
            <div className="wb-ssh-body">
              {sshState.savedHosts.length > 0 && (
                <div className="wb-ssh-group" data-ssh-group="saved">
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
                          title={sub ? `${h.name} (${sub})` : h.name}
                          onClick={() => connectSavedHost(h)}
                        >
                          <span className="wb-session-icon is-ssh-icon" aria-hidden="true">
                            <Icon icon={Server} size={12} />
                          </span>
                          <span className="wb-ssh-host-name">{h.name}</span>
                          <span className="wb-ssh-host-ip">{h.host}</span>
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
                              <Icon icon={Pencil} size={11} />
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
                              <Icon icon={Trash2} size={11} />
                            </button>
                            <span className="wb-ssh-connect-arrow" aria-hidden="true">
                              <Icon icon={ArrowUpRight} size={11} />
                            </span>
                          </span>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {sshState.configHosts.length > 0 && (
                <div className="wb-ssh-group" data-ssh-group="config">
                  <div
                    className="wb-sessions-list"
                    role="list"
                    aria-label={t('sessions.sshConfigGroupAria')}
                  >
                    {sshState.configHosts.map((h) => {
                      const sub = formatSshTargetSubtitle(h)
                      const tip = sub
                        ? `${h.alias} (${sub}) · ~/.ssh/config (${t('sessions.sshReadOnly')})`
                        : `${h.alias} · ~/.ssh/config (${t('sessions.sshReadOnly')})`
                      return (
                        <div
                          key={h.alias}
                          role="listitem"
                          className="wb-ssh-host-row is-config"
                          data-ssh-config-alias={h.alias}
                          title={tip}
                          onClick={() => connectConfigHost(h)}
                        >
                          <span className="wb-session-icon is-ssh-icon" aria-hidden="true">
                            <Icon icon={Server} size={12} />
                          </span>
                          <span className="wb-ssh-host-name">{h.alias}</span>
                          <span className="wb-ssh-host-ip" data-ssh-readonly="true">
                            {t('sessions.configTag')}
                          </span>
                          <span
                            className="wb-ssh-host-actions wb-ssh-connect-hint"
                            aria-hidden="true"
                          >
                            <span>{t('sessions.connectShort')}</span>
                            <Icon icon={ArrowUpRight} size={11} />
                          </span>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {totalSshHosts === 0 && sshState.loaded && (
                <div className="wb-sessions-empty-flow wb-ssh-empty-flow" data-sessions-empty="ssh">
                  <div className="wb-sessions-empty-hint">{t('sessions.emptySshTitle')}</div>
                  <button
                    type="button"
                    className="wb-sessions-empty-action"
                    data-sessions-action="new-ssh-empty"
                    onClick={openNewSshModal}
                  >
                    <span className="wb-sessions-empty-plus" aria-hidden="true">
                      <Icon icon={Plus} size={12} />
                    </span>
                    <span>{t('sessions.newSshConnect')}</span>
                  </button>
                  <div className="wb-sessions-empty-note">{t('sessions.emptySshNote')}</div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
