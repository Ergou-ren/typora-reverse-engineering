// Unified Agent Sidebar Panel — Plan 2 Single-Row 40px Engine Dropdown Pill (Issue #352).
// Merges Antigravity (`agy acp`) and Codex (`codex app-server`) under one sidebar slot
// with strict lazy connection on first activation and 100% background keep-alive when
// switching engines.

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { registerKeyInterceptor } from '../commands/dispatcher'
import { t } from '../i18n'
import { platform } from '../platform'
import type { Platform } from '../platform/types'
import {
  AntigravityBadgeIcon,
  Check,
  ChevronDown,
  Icon,
  Plus,
  RotateCw,
  Sparkles,
  X,
} from '../ui/Icon'
import { recordLastActiveAgent } from './agentHandoff'
import { AntigravityPanel } from './AntigravityPanel'
import {
  connectAntigravity,
  createAntigravitySession,
  disconnectAntigravity,
  getAntigravityState,
  selectAntigravitySession,
  subscribeAntigravity,
} from './antigravityStore'
import type { CardManager } from './cardManager'
import { CodexPanel } from './CodexPanel'
import {
  connectCodex,
  createCodexThread,
  disconnectCodex,
  getCodexState,
  selectCodexThread,
  subscribeCodex,
} from './codexStore'
import type { AgentEngineId } from './iconRailOrder'
import { getUi, setActiveAgentEngine, subscribeUi } from './uiStore'
import type { WorkspaceController } from './workspaceController'

export interface AgentPanelProps {
  controller: WorkspaceController
  manager: CardManager
  onNewTerminal?: () => void
  onOpenTerminalInDir?: (dir: string) => void
  plat?: Platform
}

type EngineVisualStatus = 'connected' | 'connecting' | 'error' | 'disconnected'

function agyVisualStatus(connectionStatus: string, autoConnecting: boolean): EngineVisualStatus {
  if (connectionStatus === 'connected') return 'connected'
  if (connectionStatus === 'connecting' || autoConnecting) return 'connecting'
  if (connectionStatus === 'error') return 'error'
  return 'disconnected'
}

function codexVisualStatus(status: string, autoConnecting: boolean): EngineVisualStatus {
  if (status === 'connected') return 'connected'
  if (status === 'connecting' || autoConnecting) return 'connecting'
  if (status === 'error') return 'error'
  return 'disconnected'
}

function statusLabel(status: EngineVisualStatus): string {
  switch (status) {
    case 'connected':
      return t('agent.panel.statusConnected')
    case 'connecting':
      return t('agent.panel.statusConnecting')
    case 'error':
      return t('agent.panel.statusError')
    default:
      return t('agent.panel.statusDisconnected')
  }
}

function moveMenuFocus(container: HTMLElement | null, e: ReactKeyboardEvent<HTMLElement>): boolean {
  if (!container) return false
  const items = Array.from(
    container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'),
  )
  if (items.length === 0) return false
  const curIdx = items.findIndex((el) => el === document.activeElement)
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    items[(curIdx + 1) % items.length]?.focus({ preventScroll: true })
    return true
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault()
    items[(curIdx - 1 + items.length) % items.length]?.focus({ preventScroll: true })
    return true
  }
  if (e.key === 'Home') {
    e.preventDefault()
    items[0]?.focus({ preventScroll: true })
    return true
  }
  if (e.key === 'End') {
    e.preventDefault()
    items[items.length - 1]?.focus({ preventScroll: true })
    return true
  }
  return false
}

export function AgentPanel({
  controller,
  manager,
  onNewTerminal,
  onOpenTerminalInDir,
  plat = platform,
}: AgentPanelProps) {
  const ui = useSyncExternalStore(subscribeUi, getUi)
  const agy = useSyncExternalStore(subscribeAntigravity, getAntigravityState)
  const codex = useSyncExternalStore(subscribeCodex, getCodexState)

  const activeEngine: AgentEngineId = ui.activeAgentEngine
  const inactiveEngine: AgentEngineId = activeEngine === 'antigravity' ? 'codex' : 'antigravity'
  const root = ui.workspaceRoot

  // Strict lazy-mount + 100% background keep-alive:
  // Only mount an engine pane once it has been activated at least once, and keep it mounted
  // (hidden via CSS) after switching so streaming, drafts, approvals, and child processes persist.
  const [mountedEngines, setMountedEngines] = useState<{
    antigravity: boolean
    codex: boolean
  }>(() => ({
    antigravity: activeEngine === 'antigravity',
    codex: activeEngine === 'codex',
  }))

  useEffect(() => {
    return subscribeUi(() => {
      const next = getUi().activeAgentEngine
      setMountedEngines((prev) => (prev[next] ? prev : { ...prev, [next]: true }))
    })
  }, [])

  const [engineMenuOpen, setEngineMenuOpen] = useState(false)
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false)

  const engineWrapRef = useRef<HTMLDivElement | null>(null)
  const engineBtnRef = useRef<HTMLButtonElement | null>(null)
  const engineMenuRef = useRef<HTMLDivElement | null>(null)

  const sessionWrapRef = useRef<HTMLDivElement | null>(null)
  const sessionBtnRef = useRef<HTMLButtonElement | null>(null)
  const sessionMenuRef = useRef<HTMLDivElement | null>(null)

  // Focus first item & dismiss open dropdowns on outside pointerdown or ADR 0002 Escape.
  useEffect(() => {
    if (!engineMenuOpen && !sessionMenuOpen) return
    const activeMenu = engineMenuOpen ? engineMenuRef.current : sessionMenuRef.current
    const activeBtn = engineMenuOpen ? engineBtnRef.current : sessionBtnRef.current
    activeMenu
      ?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
      ?.focus({ preventScroll: true })

    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node
      if (engineMenuOpen && engineWrapRef.current?.contains(target)) return
      if (sessionMenuOpen && sessionWrapRef.current?.contains(target)) return
      setEngineMenuOpen(false)
      setSessionMenuOpen(false)
    }

    const unregKey = registerKeyInterceptor((ev) => {
      if (ev.key === 'Escape') {
        setEngineMenuOpen(false)
        setSessionMenuOpen(false)
        activeBtn?.focus({ preventScroll: true })
        return true
      }
      return false
    })

    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      unregKey()
    }
  }, [engineMenuOpen, sessionMenuOpen])

  const agyStatus = agyVisualStatus(agy.connectionStatus, agy.autoConnecting)
  const codexStatus = codexVisualStatus(codex.status, codex.autoConnecting)
  const activeStatus = activeEngine === 'antigravity' ? agyStatus : codexStatus

  const agyConnected = agyStatus === 'connected'
  const codexConnected = codexStatus === 'connected'
  const activeConnected = activeEngine === 'antigravity' ? agyConnected : codexConnected

  const agyPendingCount = agy.pendingPermissions.length
  const codexPendingCount = codex.pendingApprovalCount
  const inactivePendingCount =
    inactiveEngine === 'antigravity' ? agyPendingCount : codexPendingCount

  const activeAgySession =
    agy.sessions.find((s) => s.sessionId === agy.activeSessionId) ?? agy.sessions[0] ?? null
  const activeCodexThread =
    codex.threads.find((th) => th.id === codex.activeThreadId) ?? codex.threads[0] ?? null

  const activeSessionTitle =
    activeEngine === 'antigravity'
      ? agyConnected
        ? (activeAgySession?.title ?? t('antigravity.title'))
        : statusLabel(agyStatus)
      : codexConnected
        ? (activeCodexThread?.title ?? t('codex.newThreadTitle'))
        : statusLabel(codexStatus)

  const canPickSession = activeConnected
  const canCreateNew =
    activeEngine === 'antigravity'
      ? agyConnected && Boolean(root) && agy.busyAction !== 'sessionNew'
      : codexConnected && Boolean(root)

  const handleSelectEngine = (next: AgentEngineId) => {
    setEngineMenuOpen(false)
    setSessionMenuOpen(false)
    recordLastActiveAgent(next)
    setActiveAgentEngine(next)
  }

  const handleNewSession = async () => {
    if (!root) return
    setSessionMenuOpen(false)
    if (activeEngine === 'antigravity') {
      await createAntigravitySession(root, plat)
    } else {
      await createCodexThread(root, plat)
    }
  }

  const handleDisconnectActive = async () => {
    setEngineMenuOpen(false)
    if (activeEngine === 'antigravity') {
      await disconnectAntigravity(plat)
    } else {
      await disconnectCodex(plat)
    }
  }

  const handleReconnectActive = async () => {
    setEngineMenuOpen(false)
    if (!root) return
    if (activeEngine === 'antigravity') {
      await connectAntigravity(root, plat)
    } else {
      await connectCodex(root, plat)
    }
  }

  const agySubtitle = agyConnected
    ? `agy acp · ${t('antigravity.sandboxOn')} · ${t('agent.panel.sessionCount', {
        count: agy.sessions.length,
      })}`
    : `agy acp · ${t('antigravity.sandboxOn')}`

  const codexSubtitle = codexConnected
    ? `codex app-server · ${t('agent.panel.sessionCount', {
        count: codex.threads.length,
      })}`
    : 'codex app-server'

  const mountAntigravity = mountedEngines.antigravity || activeEngine === 'antigravity'
  const mountCodex = mountedEngines.codex || activeEngine === 'codex'

  return (
    <div className="wb-agent-panel" data-testid="agent-panel" data-active-engine={activeEngine}>
      <div className="wb-agent-topbar" data-testid="agent-topbar">
        <div className="wb-agent-engine-wrap" ref={engineWrapRef}>
          <button
            ref={engineBtnRef}
            type="button"
            className={`wb-agent-engine-pill${engineMenuOpen ? ' is-open' : ''}`}
            data-testid="agent-engine-pill"
            aria-haspopup="menu"
            aria-expanded={engineMenuOpen}
            title={t('agent.panel.switchEngineTip')}
            onClick={() => {
              setSessionMenuOpen(false)
              setEngineMenuOpen((v) => !v)
            }}
          >
            <span className="wb-agent-engine-icon" aria-hidden="true">
              {activeEngine === 'antigravity' ? (
                <AntigravityBadgeIcon size={14} />
              ) : (
                <Icon icon={Sparkles} size={14} />
              )}
            </span>
            <span className="wb-agent-engine-name">
              {activeEngine === 'antigravity' ? 'Antigravity' : 'Codex'}
            </span>
            <span className={`wb-agent-status-dot is-${activeStatus}`} aria-hidden="true" />
            <Icon icon={ChevronDown} size={11} className="wb-agent-chev" />
            {inactivePendingCount > 0 && (
              <span
                className="wb-agent-inactive-amber-dot"
                data-testid="agent-inactive-pending-dot"
                data-count={inactivePendingCount}
                title={t('agent.panel.inactivePendingTip', {
                  engine: inactiveEngine === 'antigravity' ? 'Antigravity' : 'Codex',
                  count: inactivePendingCount,
                })}
                aria-label={t('agent.panel.inactivePendingTip', {
                  engine: inactiveEngine === 'antigravity' ? 'Antigravity' : 'Codex',
                  count: inactivePendingCount,
                })}
              />
            )}
          </button>

          {engineMenuOpen && (
            <div
              ref={engineMenuRef}
              className="wb-agent-engine-popover"
              role="menu"
              aria-label={t('agent.panel.engineMenuLabel')}
              data-testid="agent-engine-popover"
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  setEngineMenuOpen(false)
                  engineBtnRef.current?.focus({ preventScroll: true })
                  return
                }
                moveMenuFocus(engineMenuRef.current, e)
              }}
            >
              <div className="wb-agent-popover-heading">{t('agent.panel.chooseEngine')}</div>

              <button
                type="button"
                role="menuitem"
                className={`wb-agent-engine-row${activeEngine === 'antigravity' ? ' is-active' : ''}`}
                data-testid="agent-engine-option-antigravity"
                onClick={() => handleSelectEngine('antigravity')}
              >
                <span className="wb-agent-engine-row-icon" aria-hidden="true">
                  <AntigravityBadgeIcon size={15} />
                </span>
                <span className="wb-agent-engine-row-body">
                  <span className="wb-agent-engine-row-head">
                    <span className="wb-agent-engine-row-title">Antigravity</span>
                    <span className={`wb-agent-engine-row-status is-${agyStatus}`}>
                      <span className={`wb-agent-status-dot is-${agyStatus}`} aria-hidden="true" />
                      <span>{statusLabel(agyStatus)}</span>
                    </span>
                  </span>
                  <span className="wb-agent-engine-row-sub">{agySubtitle}</span>
                </span>
                {agyPendingCount > 0 && (
                  <span
                    className="wb-agent-pending-pill"
                    data-testid="agent-engine-pending-antigravity"
                  >
                    {t('agent.panel.pendingCount', { count: agyPendingCount })}
                  </span>
                )}
                {activeEngine === 'antigravity' && (
                  <Icon icon={Check} size={13} className="wb-agent-engine-check" />
                )}
              </button>

              <button
                type="button"
                role="menuitem"
                className={`wb-agent-engine-row${activeEngine === 'codex' ? ' is-active' : ''}`}
                data-testid="agent-engine-option-codex"
                onClick={() => handleSelectEngine('codex')}
              >
                <span className="wb-agent-engine-row-icon" aria-hidden="true">
                  <Icon icon={Sparkles} size={15} />
                </span>
                <span className="wb-agent-engine-row-body">
                  <span className="wb-agent-engine-row-head">
                    <span className="wb-agent-engine-row-title">Codex</span>
                    <span className={`wb-agent-engine-row-status is-${codexStatus}`}>
                      <span
                        className={`wb-agent-status-dot is-${codexStatus}`}
                        aria-hidden="true"
                      />
                      <span>{statusLabel(codexStatus)}</span>
                    </span>
                  </span>
                  <span className="wb-agent-engine-row-sub">{codexSubtitle}</span>
                </span>
                {codexPendingCount > 0 && (
                  <span className="wb-agent-pending-pill" data-testid="agent-engine-pending-codex">
                    {t('agent.panel.pendingCount', { count: codexPendingCount })}
                  </span>
                )}
                {activeEngine === 'codex' && (
                  <Icon icon={Check} size={13} className="wb-agent-engine-check" />
                )}
              </button>

              {(activeConnected || (Boolean(root) && activeStatus !== 'connecting')) && (
                <div className="wb-agent-popover-footer">
                  {activeConnected ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="wb-agent-popover-action"
                      data-testid="agent-disconnect-btn"
                      onClick={() => void handleDisconnectActive()}
                    >
                      <Icon icon={X} size={12} />
                      <span>
                        {activeEngine === 'antigravity'
                          ? t('antigravity.disconnect')
                          : t('codex.disconnect')}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      role="menuitem"
                      className="wb-agent-popover-action"
                      data-testid="agent-reconnect-btn"
                      onClick={() => void handleReconnectActive()}
                    >
                      <Icon icon={RotateCw} size={12} />
                      <span>{t('agent.panel.connectActive')}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="wb-agent-session-wrap" ref={sessionWrapRef}>
          <button
            ref={sessionBtnRef}
            type="button"
            className={`wb-agent-session-pill${sessionMenuOpen ? ' is-open' : ''}`}
            data-testid="agent-session-selector"
            aria-haspopup="menu"
            aria-expanded={sessionMenuOpen}
            disabled={!canPickSession}
            title={activeSessionTitle}
            onClick={() => {
              if (!canPickSession) return
              setEngineMenuOpen(false)
              setSessionMenuOpen((v) => !v)
            }}
          >
            <span className="wb-agent-session-label">{activeSessionTitle}</span>
            {canPickSession && <Icon icon={ChevronDown} size={11} className="wb-agent-chev" />}
          </button>

          {sessionMenuOpen && canPickSession && (
            <div
              ref={sessionMenuRef}
              className="wb-agent-session-popover"
              role="menu"
              aria-label={t('agent.panel.sessionMenuLabel')}
              data-testid="agent-session-popover"
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  setSessionMenuOpen(false)
                  sessionBtnRef.current?.focus({ preventScroll: true })
                  return
                }
                moveMenuFocus(sessionMenuRef.current, e)
              }}
            >
              {activeEngine === 'antigravity' ? (
                agy.sessions.length === 0 ? (
                  <div className="wb-agent-session-empty">{t('agent.panel.noSessions')}</div>
                ) : (
                  agy.sessions.map((session) => (
                    <button
                      key={session.sessionId}
                      type="button"
                      role="menuitem"
                      className={`wb-agent-session-option${
                        session.sessionId === agy.activeSessionId ? ' is-active' : ''
                      }`}
                      onClick={() => {
                        selectAntigravitySession(session.sessionId)
                        setSessionMenuOpen(false)
                      }}
                    >
                      <span className="wb-agent-session-option-title">{session.title}</span>
                      {session.sessionId === agy.activeSessionId && <Icon icon={Check} size={12} />}
                    </button>
                  ))
                )
              ) : codex.threads.length === 0 ? (
                <div className="wb-agent-session-empty">{t('codex.noThreads')}</div>
              ) : (
                codex.threads.map((thread) => (
                  <button
                    key={thread.id}
                    type="button"
                    role="menuitem"
                    className={`wb-agent-session-option${
                      thread.id === codex.activeThreadId ? ' is-active' : ''
                    }`}
                    onClick={() => {
                      selectCodexThread(thread.id)
                      setSessionMenuOpen(false)
                    }}
                  >
                    <span className="wb-agent-session-option-title">{thread.title}</span>
                    {thread.id === codex.activeThreadId && <Icon icon={Check} size={12} />}
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          className="wb-agent-new-btn"
          data-testid="agent-new-session-btn"
          title={
            activeEngine === 'antigravity' ? t('antigravity.newSession') : t('codex.newThread')
          }
          aria-label={
            activeEngine === 'antigravity' ? t('antigravity.newSession') : t('codex.newThread')
          }
          disabled={!canCreateNew}
          onClick={() => void handleNewSession()}
        >
          <Icon icon={Plus} size={14} />
        </button>
      </div>

      <div className="wb-agent-body">
        {mountAntigravity && (
          <div
            className={`wb-agent-engine-pane${activeEngine === 'antigravity' ? '' : ' is-hidden'}`}
            data-testid="agent-pane-antigravity"
            aria-hidden={activeEngine !== 'antigravity'}
          >
            <AntigravityPanel
              controller={controller}
              manager={manager}
              onNewTerminal={onNewTerminal}
              onOpenTerminalInDir={onOpenTerminalInDir}
              plat={plat}
              embedded
              active={activeEngine === 'antigravity'}
            />
          </div>
        )}
        {mountCodex && (
          <div
            className={`wb-agent-engine-pane${activeEngine === 'codex' ? '' : ' is-hidden'}`}
            data-testid="agent-pane-codex"
            aria-hidden={activeEngine !== 'codex'}
          >
            <CodexPanel
              manager={manager}
              onNewTerminal={onNewTerminal}
              platform={plat}
              embedded
              active={activeEngine === 'codex'}
            />
          </div>
        )}
      </div>
    </div>
  )
}
