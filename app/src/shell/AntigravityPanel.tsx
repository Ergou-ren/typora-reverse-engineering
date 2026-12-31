// Antigravity CLI (`agy acp`) Sidebar Panel — Plan B Native Arch-A Badge +
// Scheme 1 Swiss Editorial + Empty State C (ADR 0025, Issue #332).

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { t } from '../i18n'
import { platform } from '../platform'
import type { AntigravityFileRef, Platform } from '../platform/types'
import {
  AntigravityBadgeIcon,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  FolderOpen,
  GitBranch,
  Icon,
  Plus,
  RotateCw,
  Terminal,
  TriangleAlert,
  X,
} from '../ui/Icon'
import type { CardManager } from './cardManager'
import type { WorkspaceController } from './workspaceController'
import { isMarkdownCard } from './markdownGuard'
import {
  autoConnectAntigravity,
  cancelAntigravityPrompt,
  connectAntigravity,
  createAntigravitySession,
  disconnectAntigravity,
  ensureAntigravityEventsSubscribed,
  getAntigravityState,
  onAntigravityWorkspaceChange,
  probeAntigravity,
  respondAntigravityPermission,
  selectAntigravitySession,
  sendAntigravityPrompt,
  setAntigravityComposerAttachments,
  setAntigravityComposerDraft,
  subscribeAntigravity,
  type AntigravityToolCallItem,
} from './antigravityStore'
import { AntigravityMarkdown } from './antigravityMarkdown'
import { extractCommitMessageCandidate } from './gitAgentHandoff'
import { fillGitCommitMessage, getGitState, subscribeGit } from './gitStore'
import { useAgentBackflowHandlers } from './useAgentBackflow'
import { getUi, notifyInfo, notifySuccess, notifyWarning, subscribeUi } from './uiStore'

export interface AntigravityPanelProps {
  controller: WorkspaceController
  manager: CardManager
  onNewTerminal?: () => void
  onOpenTerminalInDir?: (dir: string) => void
  plat?: Platform
  /** When embedded inside unified AgentPanel, hides the standalone header bar (Issue #352). */
  embedded?: boolean
  /** Whether this engine pane is currently active inside AgentPanel (strict lazy connect). */
  active?: boolean
}

function toWorkspaceRelPath(absPath: string, workspaceRoot: string): string | null {
  const normRoot = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '')
  const normFile = absPath.replace(/\\/g, '/')
  if (!normRoot || !normFile.startsWith(`${normRoot}/`)) return null
  const rel = normFile.slice(normRoot.length + 1)
  if (!rel || rel.startsWith('/') || rel.split('/').includes('..')) return null
  return rel
}

function formatFileRefLabel(ref: AntigravityFileRef): string {
  const base = ref.relPath.split('/').pop() ?? ref.relPath
  if (ref.startLine && ref.endLine && ref.endLine > ref.startLine) {
    return `@${base} · L${ref.startLine}-L${ref.endLine}`
  }
  if (ref.startLine) {
    return `@${base} · L${ref.startLine}`
  }
  return `@${base}`
}

function fileRefKey(ref: AntigravityFileRef): string {
  return `${ref.relPath}:${ref.startLine ?? ''}:${ref.endLine ?? ''}`
}

function ToolCallStrip({ item }: { item: AntigravityToolCallItem }) {
  const [expanded, setExpanded] = useState(false)
  const hasDetail = Boolean(item.input || item.output || item.locations.length > 0)
  const statusClass =
    item.status === 'completed' ? 'is-done' : item.status === 'failed' ? 'is-error' : 'is-running'

  return (
    <div className={`wb-agy-tool ${statusClass}`} data-testid="agy-tool-strip">
      <button
        type="button"
        className="wb-agy-tool-header"
        aria-expanded={expanded}
        onClick={() => hasDetail && setExpanded((prev) => !prev)}
        disabled={!hasDetail}
      >
        <span className={`wb-agy-tool-dot ${statusClass}`} aria-hidden="true" />
        <span className="wb-agy-tool-title">{item.title}</span>
        <span className="wb-agy-tool-status">{item.status}</span>
        {hasDetail && (
          <Icon
            icon={expanded ? ChevronDown : ChevronRight}
            size={12}
            className="wb-agy-tool-chev"
          />
        )}
      </button>
      {expanded && hasDetail && (
        <div className="wb-agy-tool-body">
          {item.locations.length > 0 && (
            <div className="wb-agy-tool-locs">{item.locations.join(', ')}</div>
          )}
          {item.input && <pre className="wb-agy-tool-pre">{item.input}</pre>}
          {item.output && <pre className="wb-agy-tool-pre wb-agy-tool-out">{item.output}</pre>}
        </div>
      )}
    </div>
  )
}

export function AntigravityPanel({
  controller,
  manager,
  onNewTerminal,
  onOpenTerminalInDir,
  plat = platform,
  embedded = false,
  active = true,
}: AntigravityPanelProps) {
  const ui = useSyncExternalStore(subscribeUi, getUi)
  const agy = useSyncExternalStore(subscribeAntigravity, getAntigravityState)
  const isGitRepo = useSyncExternalStore(subscribeGit, () => Boolean(getGitState().status?.isRepo))
  const commitDraftRequestActive = useSyncExternalStore(
    subscribeGit,
    () => getGitState().commitDraftRequestActive,
  )
  const root = ui.workspaceRoot

  const promptText = agy.composerDraft
  const attachments = agy.composerAttachments
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false)
  const [installCopied, setInstallCopied] = useState(false)
  const composingRef = useRef(false)
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null)
  const lastFocusedSeqRef = useRef(0)
  const sessionPopoverRef = useRef<HTMLDivElement | null>(null)
  const streamEndRef = useRef<HTMLDivElement | null>(null)
  const copiedTimerRef = useRef<number | null>(null)

  // Keep event subscription bound to store lifecycle (never unsubscribes on panel unmount).
  useEffect(() => {
    ensureAntigravityEventsSubscribed(plat)
  }, [plat])

  const needsWorkspaceSync =
    (agy.workspaceRoot !== null && agy.workspaceRoot !== root) ||
    (agy.autoConnectAttemptedRoot !== null && agy.autoConnectAttemptedRoot !== root)

  // Keep workspace boundary synchronized even if uiStore.workspaceRoot changes directly.
  useEffect(() => {
    if (needsWorkspaceSync) {
      void onAntigravityWorkspaceChange(root, plat)
    }
  }, [needsWorkspaceSync, root, plat])

  // Auto-probe & auto-connect once per workspace root when mounted and active (Issues #347 & #352).
  useEffect(() => {
    if (!active || needsWorkspaceSync) return
    if (root) {
      if (
        agy.connectionStatus !== 'connected' &&
        agy.connectionStatus !== 'connecting' &&
        !agy.probing &&
        !agy.autoConnecting &&
        agy.busyAction === null &&
        !agy.manualDisconnect &&
        agy.autoConnectAttemptedRoot !== root
      ) {
        void autoConnectAntigravity(root, plat)
        return
      }
    }
    if (agy.probe === null && !agy.probing && !agy.autoConnecting) {
      void probeAntigravity(plat)
    }
  }, [
    active,
    needsWorkspaceSync,
    root,
    agy.connectionStatus,
    agy.probing,
    agy.autoConnecting,
    agy.busyAction,
    agy.manualDisconnect,
    agy.autoConnectAttemptedRoot,
    agy.probe,
    plat,
  ])

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
    }
  }, [])

  // Dismiss session dropdown on click outside.
  useEffect(() => {
    if (!sessionMenuOpen) return
    const onPointerDown = (ev: PointerEvent) => {
      if (sessionPopoverRef.current && !sessionPopoverRef.current.contains(ev.target as Node)) {
        setSessionMenuOpen(false)
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [sessionMenuOpen])

  const activeSession = useMemo(
    () => agy.sessions.find((s) => s.sessionId === agy.activeSessionId) ?? null,
    [agy.sessions, agy.activeSessionId],
  )

  const messages = useMemo(
    () => (agy.activeSessionId ? (agy.messagesBySession[agy.activeSessionId] ?? []) : []),
    [agy.activeSessionId, agy.messagesBySession],
  )

  const activePermissions = useMemo(
    () =>
      agy.pendingPermissions.filter(
        (p) => !agy.activeSessionId || !p.sessionId || p.sessionId === agy.activeSessionId,
      ),
    [agy.pendingPermissions, agy.activeSessionId],
  )

  const otherSessionPermissions = useMemo(
    () =>
      agy.pendingPermissions.filter((p) =>
        Boolean(agy.activeSessionId && p.sessionId && p.sessionId !== agy.activeSessionId),
      ),
    [agy.pendingPermissions, agy.activeSessionId],
  )

  const isConnected = agy.connectionStatus === 'connected'
  const isAutoConnecting = agy.autoConnecting
  const isConnecting =
    agy.connectionStatus === 'connecting' || agy.busyAction === 'connect' || isAutoConnecting
  const isStreaming = agy.activeTurnId !== null

  useEffect(() => {
    streamEndRef.current?.scrollIntoView?.({ block: 'end' })
  }, [messages.length, activePermissions.length])

  useEffect(() => {
    if (isConnected && agy.composerFocusSeq > lastFocusedSeqRef.current) {
      lastFocusedSeqRef.current = agy.composerFocusSeq
      composerInputRef.current?.focus()
    }
  }, [isConnected, agy.composerFocusSeq])

  const handleOpenLoginTerminal = async () => {
    const loginCmd = 'agy login'
    try {
      await plat.writeClipboardText(loginCmd)
    } catch {
      /* best effort clipboard copy */
    }
    if (root && onOpenTerminalInDir) {
      onOpenTerminalInDir(root)
    } else if (onNewTerminal) {
      onNewTerminal()
    } else {
      void manager.openKind('terminal', root ? { cwd: root } : undefined)
    }
    notifyInfo(t('antigravity.toast.loginTerminalHint'))
  }

  const handleCopyInstallCmd = async () => {
    const cmd =
      agy.probe?.installHint ||
      'npm install -g @google/antigravity-cli || brew install antigravity-cli'
    const ok = await plat.writeClipboardText(cmd)
    if (!ok) return
    setInstallCopied(true)
    notifySuccess(t('antigravity.toast.installCopied'))
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null
      setInstallCopied(false)
    }, 1500)
  }

  const handleAttachCurrentDoc = () => {
    if (!root) {
      notifyWarning(t('antigravity.toast.noWorkspace'))
      return
    }
    const candidate =
      (manager.focused && isMarkdownCard(manager.focused) ? manager.focused : null) ??
      (manager.lastMarkdownCard && isMarkdownCard(manager.lastMarkdownCard)
        ? manager.lastMarkdownCard
        : null)

    if (!candidate) {
      notifyInfo(t('antigravity.toast.noMarkdownDoc'))
      return
    }
    const docPath = candidate.path()
    if (!docPath) {
      notifyInfo(t('antigravity.toast.unsavedDoc'))
      return
    }
    const relPath = toWorkspaceRelPath(docPath, root)
    if (!relPath) {
      notifyWarning(t('antigravity.toast.outsideWorkspace'))
      return
    }

    let startLine: number | undefined
    let endLine: number | undefined
    try {
      const editor = candidate.activeEditor?.() ?? candidate.view
      const sel = editor?.state?.selection?.main
      if (sel && sel.from !== sel.to) {
        startLine = editor.state.doc.lineAt(sel.from).number
        endLine = editor.state.doc.lineAt(sel.to).number
      }
    } catch {
      /* selection line range is optional */
    }

    const nextRef: AntigravityFileRef = {
      relPath,
      ...(startLine !== undefined ? { startLine, endLine } : {}),
    }
    const key = fileRefKey(nextRef)
    if (!attachments.some((a) => fileRefKey(a) === key)) {
      setAntigravityComposerAttachments([...attachments, nextRef])
    }
  }

  const handleSend = async () => {
    if (!root || isStreaming) return
    const trimmed = promptText.trim()
    if (!trimmed && attachments.length === 0) return
    const refs = [...attachments]
    setAntigravityComposerDraft('')
    setAntigravityComposerAttachments([])
    const ok = await sendAntigravityPrompt(root, trimmed, refs, plat)
    if (!ok) {
      // Restore draft if sending failed before dispatch.
      setAntigravityComposerDraft(trimmed)
      setAntigravityComposerAttachments(refs)
    }
  }

  const handleOpenDiff = (relPath: string) => {
    if (!root) return
    void manager.openKind('git-diff', {
      path: null,
      gitDiffTarget: { workspaceRoot: root, relPath, staged: false },
    })
  }

  const handleOpenExternalUrl = useCallback(
    (url: string) => {
      void plat.openExternalUrl(url).catch(() => {})
    },
    [plat],
  )

  const backflowHandlers = useAgentBackflowHandlers(manager, root, plat)

  const statusDotClass = isConnected
    ? 'is-connected'
    : isConnecting
      ? 'is-connecting'
      : agy.connectionStatus === 'error'
        ? 'is-error'
        : 'is-idle'

  const activeModelLabel = useMemo(() => {
    if (agy.currentModelId) {
      const found = agy.availableModels.find((m) => m.id === agy.currentModelId)
      return found?.name || agy.currentModelId
    }
    if (agy.availableModels.length > 0) {
      return agy.availableModels[0].name || agy.availableModels[0].id
    }
    return t('antigravity.modelDefault')
  }, [agy.availableModels, agy.currentModelId])

  const sendShortcutLabel = plat.os === 'mac' ? '⌘↩' : 'Ctrl+↩'

  return (
    <div className="wb-agy-panel" data-testid="antigravity-panel">
      {/* Top Bar: Status Dot + Session Dropdown + agy · ACP Tag + New Session */}
      {!embedded && (
        <div className="wb-agy-header">
          <div className="wb-agy-session-wrap" ref={sessionPopoverRef}>
            <button
              type="button"
              className="wb-agy-session-pill"
              data-testid="agy-session-selector"
              disabled={!isConnected || agy.sessions.length === 0}
              aria-expanded={sessionMenuOpen}
              onClick={() => setSessionMenuOpen((prev) => !prev)}
              title={activeSession?.title ?? t('antigravity.title')}
            >
              <span className={`wb-agy-status-dot ${statusDotClass}`} aria-hidden="true" />
              <span className="wb-agy-session-label">
                {activeSession?.title ?? t('antigravity.title')}
              </span>
              {isConnected && agy.sessions.length > 0 && (
                <Icon icon={ChevronDown} size={12} className="wb-agy-session-chev" />
              )}
            </button>
            {sessionMenuOpen && isConnected && (
              <div className="wb-agy-session-menu" role="menu" data-testid="agy-session-menu">
                {agy.sessions.map((sess) => {
                  const isCurrent = sess.sessionId === agy.activeSessionId
                  return (
                    <button
                      key={sess.sessionId}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isCurrent}
                      className={`wb-agy-session-item${isCurrent ? ' is-active' : ''}`}
                      onClick={() => {
                        selectAntigravitySession(sess.sessionId)
                        setSessionMenuOpen(false)
                      }}
                    >
                      <span className="wb-agy-session-item-title">{sess.title}</span>
                      {isCurrent && <Icon icon={Check} size={12} />}
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          <div className="wb-agy-header-right">
            <span
              className="wb-agy-acp-tag"
              title={
                agy.agentVersion
                  ? `${agy.agentName ?? 'agy'} ${agy.agentVersion}`
                  : (agy.probe?.version ?? 'agy acp')
              }
            >
              agy · ACP
            </span>
            {isConnected && root && (
              <button
                type="button"
                className="wb-agy-icon-btn"
                data-testid="agy-new-session-btn"
                title={t('antigravity.newSession')}
                aria-label={t('antigravity.newSession')}
                disabled={agy.busyAction === 'sessionNew'}
                onClick={() => void createAntigravitySession(root, plat)}
              >
                <Icon icon={Plus} size={14} />
              </button>
            )}
            {isConnected && (
              <button
                type="button"
                className="wb-agy-icon-btn"
                data-testid="agy-disconnect-btn"
                title={t('antigravity.disconnect')}
                aria-label={t('antigravity.disconnect')}
                onClick={() => void disconnectAntigravity(plat)}
              >
                <Icon icon={X} size={13} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Body: Cold-Start Empty State C OR Connected Chat Stream */}
      {!root ? (
        <div className="wb-agy-empty" data-testid="agy-empty-no-workspace">
          <div className="wb-agy-empty-hero">
            <span className="wb-agy-empty-badge">
              <AntigravityBadgeIcon size={20} />
            </span>
            <div className="wb-agy-empty-title">{t('antigravity.empty.noWorkspaceTitle')}</div>
            <div className="wb-agy-empty-desc">{t('antigravity.empty.noWorkspaceDesc')}</div>
          </div>
          <div className="wb-agy-action-list">
            <button
              type="button"
              className="wb-agy-action-row wb-agy-action-row-accent"
              onClick={() => void controller.openFolder()}
            >
              <Icon icon={FolderOpen} size={15} />
              <span className="wb-agy-action-row-text">
                <span className="wb-agy-action-row-title">{t('antigravity.empty.openFolder')}</span>
              </span>
              <Icon icon={ArrowRight} size={13} className="wb-agy-action-row-arrow" />
            </button>
          </div>
        </div>
      ) : !isConnected ? (
        <div className="wb-agy-empty" data-testid="agy-empty-cold-start">
          <div className="wb-agy-empty-hero">
            <span className="wb-agy-empty-badge">
              <AntigravityBadgeIcon size={20} />
            </span>
            <div className="wb-agy-empty-title">
              {isAutoConnecting
                ? t('antigravity.empty.autoConnectingTitle')
                : agy.probe && !agy.probe.available
                  ? t('antigravity.empty.notInstalledTitle')
                  : t('antigravity.empty.readyTitle')}
            </div>
            <div className="wb-agy-empty-desc">
              {isAutoConnecting
                ? t('antigravity.empty.autoConnectingDesc')
                : agy.probe && !agy.probe.available
                  ? t('antigravity.empty.notInstalledDesc')
                  : agy.authRequired && !agy.connectionError
                    ? t('antigravity.empty.authRequiredDesc')
                    : t('antigravity.empty.readyDesc')}
            </div>
            {!isAutoConnecting && agy.probe?.available && (
              <div className="wb-agy-probe-meta">
                <span>{agy.probe.version ?? 'agy'}</span>
                <span>·</span>
                <span>{t('antigravity.sandboxOn')}</span>
              </div>
            )}
          </div>

          {!isAutoConnecting && agy.connectionError && (
            <div className="wb-agy-error-banner" role="alert" data-testid="agy-connection-error">
              <Icon icon={TriangleAlert} size={13} />
              <span>{agy.connectionError}</span>
            </div>
          )}

          {isAutoConnecting ? (
            <div
              className="wb-agy-autoconnect-card"
              role="status"
              aria-live="polite"
              data-testid="agy-auto-connecting"
            >
              <span className="wb-agy-autoconnect-dot" aria-hidden="true" />
              <span className="wb-agy-autoconnect-text">
                {t('antigravity.empty.autoConnecting')}
              </span>
            </div>
          ) : (
            <div className="wb-agy-action-list">
              {agy.probe?.available ? (
                <>
                  <button
                    type="button"
                    className="wb-agy-action-row wb-agy-action-row-accent"
                    data-testid="agy-connect-btn"
                    disabled={isConnecting}
                    onClick={() => void connectAntigravity(root, plat)}
                  >
                    <AntigravityBadgeIcon size={15} />
                    <span className="wb-agy-action-row-text">
                      <span className="wb-agy-action-row-title">
                        {isConnecting
                          ? t('antigravity.empty.connecting')
                          : t('antigravity.empty.connectAction')}
                      </span>
                      <span className="wb-agy-action-row-sub">
                        {t('antigravity.empty.connectSub')}
                      </span>
                    </span>
                    <Icon icon={ArrowRight} size={13} className="wb-agy-action-row-arrow" />
                  </button>

                  <button
                    type="button"
                    className="wb-agy-action-row"
                    data-testid="agy-login-terminal-btn"
                    onClick={() => void handleOpenLoginTerminal()}
                  >
                    <Icon icon={Terminal} size={15} />
                    <span className="wb-agy-action-row-text">
                      <span className="wb-agy-action-row-title">
                        {t('antigravity.empty.loginAction')}
                      </span>
                      <span className="wb-agy-action-row-sub">
                        {t('antigravity.empty.loginSub')}
                      </span>
                    </span>
                    <Icon icon={ArrowRight} size={13} className="wb-agy-action-row-arrow" />
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="wb-agy-action-row wb-agy-action-row-accent"
                    data-testid="agy-copy-install-btn"
                    onClick={() => void handleCopyInstallCmd()}
                  >
                    <Icon icon={installCopied ? Check : Copy} size={15} />
                    <span className="wb-agy-action-row-text">
                      <span className="wb-agy-action-row-title">
                        {installCopied
                          ? t('antigravity.empty.copiedInstall')
                          : t('antigravity.empty.copyInstallAction')}
                      </span>
                      <span className="wb-agy-action-row-sub">
                        {agy.probe?.installHint ??
                          'npm install -g @google/antigravity-cli || brew install antigravity-cli'}
                      </span>
                    </span>
                  </button>

                  <button
                    type="button"
                    className="wb-agy-action-row"
                    data-testid="agy-install-terminal-btn"
                    onClick={() => void handleOpenLoginTerminal()}
                  >
                    <Icon icon={Terminal} size={15} />
                    <span className="wb-agy-action-row-text">
                      <span className="wb-agy-action-row-title">
                        {t('antigravity.empty.openTerminalAction')}
                      </span>
                      <span className="wb-agy-action-row-sub">
                        {t('antigravity.empty.openTerminalSub')}
                      </span>
                    </span>
                    <Icon icon={ArrowRight} size={13} className="wb-agy-action-row-arrow" />
                  </button>
                </>
              )}

              <button
                type="button"
                className="wb-agy-action-row"
                data-testid="agy-reprobe-btn"
                disabled={agy.probing}
                onClick={() => void probeAntigravity(plat)}
              >
                <Icon icon={RotateCw} size={14} />
                <span className="wb-agy-action-row-text">
                  <span className="wb-agy-action-row-title">
                    {agy.probing ? t('antigravity.empty.probing') : t('antigravity.empty.reprobe')}
                  </span>
                </span>
              </button>
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Chat Stream */}
          <div className="wb-agy-stream" data-testid="agy-message-stream">
            {otherSessionPermissions.length > 0 && (
              <div className="wb-agy-other-perm-banner">
                <Icon icon={TriangleAlert} size={13} />
                <span>
                  {t('antigravity.perm.otherSession', { count: otherSessionPermissions.length })}
                </span>
                <button
                  type="button"
                  className="wb-agy-link-btn"
                  onClick={() => selectAntigravitySession(otherSessionPermissions[0].sessionId)}
                >
                  {t('antigravity.perm.jumpToSession')}
                </button>
              </div>
            )}

            {messages.length === 0 && activePermissions.length === 0 && (
              <div className="wb-agy-session-welcome" data-testid="agy-session-welcome">
                <div className="wb-agy-session-welcome-eyebrow">ANTIGRAVITY · AGY ACP</div>
                <p className="wb-agy-session-welcome-text">{t('antigravity.stream.welcomeHint')}</p>
              </div>
            )}

            {messages.map((msg) =>
              msg.role === 'user' ? (
                <div key={msg.id} className="wb-agy-msg-user" data-testid="agy-msg-user">
                  {msg.fileRefs && msg.fileRefs.length > 0 && (
                    <div className="wb-agy-msg-refs">
                      {msg.fileRefs.map((ref) => (
                        <span key={fileRefKey(ref)} className="wb-agy-ref-chip">
                          <Icon icon={FileText} size={11} />
                          <span>{formatFileRefLabel(ref)}</span>
                        </span>
                      ))}
                    </div>
                  )}
                  {msg.text && <div className="wb-agy-msg-user-text">{msg.text}</div>}
                </div>
              ) : (
                <div key={msg.id} className="wb-agy-msg-assistant" data-testid="agy-msg-assistant">
                  <div className="wb-agy-eyebrow">ANTIGRAVITY · AGY ACP</div>

                  {msg.toolCalls && msg.toolCalls.length > 0 && (
                    <div className="wb-agy-tools">
                      {msg.toolCalls.map((tc) => (
                        <ToolCallStrip key={tc.toolCallId} item={tc} />
                      ))}
                    </div>
                  )}

                  {msg.text && (
                    <AntigravityMarkdown
                      text={msg.text}
                      streaming={Boolean(msg.streaming)}
                      onOpenExternalUrl={handleOpenExternalUrl}
                      backflow={backflowHandlers}
                    />
                  )}

                  {!msg.streaming &&
                    msg.text &&
                    isGitRepo &&
                    (() => {
                      const candidate = extractCommitMessageCandidate(msg.text, {
                        allowFallback: commitDraftRequestActive,
                      })
                      if (!candidate) return null
                      return (
                        <div className="wb-agent-reply-actions">
                          <button
                            type="button"
                            className="wb-agent-fill-commit-btn"
                            data-testid="agent-fill-commit-btn"
                            title={candidate}
                            onClick={() => fillGitCommitMessage(candidate)}
                          >
                            <Icon icon={GitBranch} size={11} />
                            <span>{t('git.agent.fillCommitBtn')}</span>
                          </button>
                        </div>
                      )
                    })()}

                  {msg.streaming && (
                    <div className="wb-agy-streaming-indicator" data-testid="agy-streaming">
                      <span className="wb-agy-streaming-dot" aria-hidden="true" />
                      <span>{t('antigravity.stream.thinking')}</span>
                    </div>
                  )}

                  {msg.changedFiles && msg.changedFiles.length > 0 && (
                    <div className="wb-agy-changed-files" data-testid="agy-changed-files">
                      {msg.changedFiles.map((file) => (
                        <button
                          key={file.relPath}
                          type="button"
                          className="wb-agy-file-pill"
                          data-testid="agy-file-diff-pill"
                          onClick={() => handleOpenDiff(file.relPath)}
                        >
                          <span className={`wb-agy-file-badge is-${file.status.toLowerCase()}`}>
                            {file.status}
                          </span>
                          <span className="wb-agy-file-path">{file.relPath}</span>
                          <span className="wb-agy-file-diff-cta">
                            {t('antigravity.stream.viewDiff')}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {msg.error && (
                    <div className="wb-agy-error-banner" role="alert">
                      <Icon icon={TriangleAlert} size={13} />
                      <span>{msg.error}</span>
                      {msg.authRequired && (
                        <button
                          type="button"
                          className="wb-agy-link-btn"
                          onClick={() => void handleOpenLoginTerminal()}
                        >
                          {t('antigravity.empty.loginAction')}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ),
            )}

            {/* Inline Warm Amber Permission Approval Cards */}
            {activePermissions.map((perm) => (
              <div
                key={perm.requestId}
                className="wb-agy-perm-card"
                role="region"
                aria-label={t('antigravity.perm.title')}
                data-testid="agy-permission-card"
              >
                <div className="wb-agy-perm-head">
                  <Icon icon={TriangleAlert} size={14} className="wb-agy-perm-icon" />
                  <span className="wb-agy-perm-eyebrow">{t('antigravity.perm.title')}</span>
                  <span className="wb-agy-perm-kind">{perm.kind}</span>
                </div>
                <div className="wb-agy-perm-title">{perm.title}</div>
                {perm.detail && <pre className="wb-agy-perm-detail">{perm.detail}</pre>}
                {perm.locations.length > 0 && (
                  <div className="wb-agy-perm-locs">{perm.locations.join(' · ')}</div>
                )}
                <div className="wb-agy-perm-actions">
                  <button
                    type="button"
                    className="wb-agy-btn wb-agy-btn-accent"
                    data-testid="agy-perm-allow-once"
                    onClick={() =>
                      void respondAntigravityPermission(perm.requestId, 'allow_once', plat)
                    }
                  >
                    {t('antigravity.perm.allowOnce')}
                  </button>
                  <button
                    type="button"
                    className="wb-agy-btn wb-agy-btn-outline"
                    data-testid="agy-perm-allow-session"
                    onClick={() =>
                      void respondAntigravityPermission(perm.requestId, 'allow_session', plat)
                    }
                  >
                    {t('antigravity.perm.allowSession')}
                  </button>
                  <button
                    type="button"
                    className="wb-agy-btn wb-agy-btn-outline wb-agy-btn-danger-outline"
                    data-testid="agy-perm-reject"
                    onClick={() =>
                      void respondAntigravityPermission(perm.requestId, 'reject', plat)
                    }
                  >
                    {t('antigravity.perm.reject')}
                  </button>
                </div>
              </div>
            ))}

            <div ref={streamEndRef} />
          </div>

          {/* Composer */}
          <div className="wb-agy-composer">
            <div className="wb-agy-composer-chips">
              {attachments.map((ref) => {
                const key = fileRefKey(ref)
                return (
                  <span key={key} className="wb-agy-ref-chip" data-testid="agy-attachment-chip">
                    <Icon icon={FileText} size={11} />
                    <span>{formatFileRefLabel(ref)}</span>
                    <button
                      type="button"
                      className="wb-agy-ref-chip-remove"
                      aria-label={t('antigravity.composer.removeRef')}
                      onClick={() =>
                        setAntigravityComposerAttachments(
                          attachments.filter((item) => fileRefKey(item) !== key),
                        )
                      }
                    >
                      <Icon icon={X} size={10} />
                    </button>
                  </span>
                )
              })}
              <span className="wb-agy-meta-pills">
                <span
                  className="wb-agy-sandbox-pill"
                  data-testid="agy-model-pill"
                  title={
                    agy.availableModels.length > 0
                      ? agy.availableModels.map((m) => m.name).join(' · ')
                      : activeModelLabel
                  }
                >
                  {activeModelLabel}
                </span>
                <span className="wb-agy-sandbox-pill" data-testid="agy-sandbox-pill">
                  {t('antigravity.sandboxOn')}
                </span>
              </span>
            </div>

            <textarea
              ref={composerInputRef}
              className="wb-agy-input"
              data-testid="agy-prompt-input"
              rows={2}
              value={promptText}
              placeholder={t('antigravity.composer.placeholder')}
              aria-label={t('antigravity.composer.placeholder')}
              onChange={(e) => setAntigravityComposerDraft(e.target.value)}
              onCompositionStart={() => {
                composingRef.current = true
              }}
              onCompositionEnd={() => {
                composingRef.current = false
              }}
              onKeyDown={(e) => {
                if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault()
                  void handleSend()
                }
              }}
            />

            <div className="wb-agy-composer-bar">
              <button
                type="button"
                className="wb-agy-btn wb-agy-btn-outline wb-agy-btn-sm"
                data-testid="agy-attach-doc-btn"
                onClick={handleAttachCurrentDoc}
              >
                {t('antigravity.composer.attachCurrentDoc')}
              </button>

              {isStreaming ? (
                <button
                  type="button"
                  className="wb-agy-btn wb-agy-btn-outline wb-agy-btn-danger-outline wb-agy-btn-sm"
                  data-testid="agy-stop-btn"
                  onClick={() => void cancelAntigravityPrompt(plat)}
                >
                  {t('antigravity.composer.stop')}
                </button>
              ) : (
                <button
                  type="button"
                  className="wb-agy-btn wb-agy-btn-accent wb-agy-btn-sm"
                  data-testid="agy-send-btn"
                  disabled={!promptText.trim() && attachments.length === 0}
                  onClick={() => void handleSend()}
                >
                  <span>{t('antigravity.composer.send')}</span>
                  <span className="wb-agy-kbd">{sendShortcutLabel}</span>
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
