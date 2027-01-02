// Antigravity CLI (`agy acp`) Sidebar Panel — Plan B Native Arch-A Badge +
// Scheme 1 Swiss Editorial + Empty State C (ADR 0025, Issue #332).

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { t } from '../i18n'
import { platform } from '../platform'
import type { AntigravityFileRef, Platform } from '../platform/types'
import {
  AntigravityBadgeIcon,
  Check,
  ChevronDown,
  Copy,
  FolderOpen,
  GitBranch,
  Icon,
  Plus,
  RotateCw,
  Terminal,
  TriangleAlert,
  X,
} from '../ui/Icon'
import { AgentApprovalCard } from './agent/AgentApprovalCard'
import { AgentBackgroundApprovalBanner } from './agent/AgentBackgroundApprovalBanner'
import { AgentComposer } from './agent/AgentComposer'
import type { AgentContextChipItem } from './agent/AgentContextChips'
import {
  AgentChangedFiles,
  AgentErrorBanner,
  AgentStreamEmpty,
  AgentStreamingIndicator,
  AgentUserCard,
} from './agent/AgentConversationParts'
import { AgentEmptyState, type AgentEmptyActionRow } from './agent/AgentEmptyState'
import { formatAgentFileRefLabel } from './agent/formatFileRef'
import { AgentThinkingBlock } from './agent/AgentThinkingBlock'
import { AgentToolCallGroup } from './agent/AgentToolCallBlock'
import { useAgentAtPicker } from './agent/useAgentAtPicker'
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
  setAntigravityMode,
  setAntigravityModel,
  subscribeAntigravity,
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
  return formatAgentFileRefLabel(ref.relPath, ref.startLine, ref.endLine)
}

function fileRefKey(ref: AntigravityFileRef): string {
  return `${ref.relPath}:${ref.startLine ?? ''}:${ref.endLine ?? ''}`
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

  const handlePickAtCandidate = useCallback((candidate: { relPath: string }) => {
    const cur = getAntigravityState().composerAttachments
    const ref: AntigravityFileRef = { relPath: candidate.relPath }
    const key = fileRefKey(ref)
    if (!cur.some((item) => fileRefKey(item) === key)) {
      setAntigravityComposerAttachments([...cur, ref])
    }
  }, [])

  const atPicker = useAgentAtPicker({
    value: promptText,
    onChangeValue: setAntigravityComposerDraft,
    onPickCandidate: handlePickAtCandidate,
    textareaRef: composerInputRef,
    composingRef,
    workspaceFilesVersion: ui.workspaceFilesVersion,
  })

  const attachmentChipItems = useMemo<AgentContextChipItem[]>(
    () =>
      attachments.map((ref) => ({
        key: fileRefKey(ref),
        label: formatFileRefLabel(ref),
        title: ref.relPath,
      })),
    [attachments],
  )

  const handleRemoveAttachment = useCallback((key: string) => {
    const cur = getAntigravityState().composerAttachments
    setAntigravityComposerAttachments(cur.filter((item) => fileRefKey(item) !== key))
  }, [])

  const coldStartActions: AgentEmptyActionRow[] = root
    ? [
        ...(agy.probe?.available
          ? [
              {
                key: 'connect',
                icon: <AntigravityBadgeIcon size={15} />,
                title: isConnecting
                  ? t('antigravity.empty.connecting')
                  : t('antigravity.empty.connectAction'),
                subtitle: t('antigravity.empty.connectSub'),
                accent: true,
                disabled: isConnecting,
                showArrow: true,
                testId: 'agy-connect-btn',
                onClick: () => void connectAntigravity(root, plat),
              },
              {
                key: 'login',
                icon: <Icon icon={Terminal} size={15} />,
                title: t('antigravity.empty.loginAction'),
                subtitle: t('antigravity.empty.loginSub'),
                showArrow: true,
                testId: 'agy-login-terminal-btn',
                onClick: () => void handleOpenLoginTerminal(),
              },
            ]
          : [
              {
                key: 'copy-install',
                icon: <Icon icon={installCopied ? Check : Copy} size={15} />,
                title: installCopied
                  ? t('antigravity.empty.copiedInstall')
                  : t('antigravity.empty.copyInstallAction'),
                subtitle:
                  agy.probe?.installHint ??
                  'npm install -g @google/antigravity-cli || brew install antigravity-cli',
                accent: true,
                testId: 'agy-copy-install-btn',
                onClick: () => void handleCopyInstallCmd(),
              },
              {
                key: 'install-terminal',
                icon: <Icon icon={Terminal} size={15} />,
                title: t('antigravity.empty.openTerminalAction'),
                subtitle: t('antigravity.empty.openTerminalSub'),
                showArrow: true,
                testId: 'agy-install-terminal-btn',
                onClick: () => void handleOpenLoginTerminal(),
              },
            ]),
        {
          key: 'reprobe',
          icon: <Icon icon={RotateCw} size={14} />,
          title: agy.probing ? t('antigravity.empty.probing') : t('antigravity.empty.reprobe'),
          disabled: agy.probing,
          testId: 'agy-reprobe-btn',
          onClick: () => void probeAntigravity(plat),
        },
      ]
    : []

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
                        selectAntigravitySession(sess.sessionId, root, plat)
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

      {/* Body: Unified Cold-Start Empty State OR Connected Chat Stream */}
      {!root ? (
        <AgentEmptyState
          testId="agy-empty-no-workspace"
          badge={<AntigravityBadgeIcon size={20} />}
          title={t('antigravity.empty.noWorkspaceTitle')}
          description={t('antigravity.empty.noWorkspaceDesc')}
          actions={[
            {
              key: 'open-folder',
              icon: <Icon icon={FolderOpen} size={15} />,
              title: t('antigravity.empty.openFolder'),
              accent: true,
              showArrow: true,
              onClick: () => void controller.openFolder(),
            },
          ]}
          footer={
            embedded && active ? <AgentBackgroundApprovalBanner activeEngine="antigravity" /> : null
          }
        />
      ) : !isConnected ? (
        <AgentEmptyState
          testId="agy-empty-cold-start"
          badge={<AntigravityBadgeIcon size={20} />}
          title={
            isAutoConnecting
              ? t('antigravity.empty.autoConnectingTitle')
              : agy.probe && !agy.probe.available
                ? t('antigravity.empty.notInstalledTitle')
                : t('antigravity.empty.readyTitle')
          }
          description={
            isAutoConnecting
              ? t('antigravity.empty.autoConnectingDesc')
              : agy.probe && !agy.probe.available
                ? t('antigravity.empty.notInstalledDesc')
                : agy.authRequired && !agy.connectionError
                  ? t('antigravity.empty.authRequiredDesc')
                  : t('antigravity.empty.readyDesc')
          }
          meta={
            !isAutoConnecting && agy.probe?.available ? (
              <>
                <span>{agy.probe.version ?? 'agy'}</span>
                <span>·</span>
                <span>{t('antigravity.sandboxOn')}</span>
              </>
            ) : null
          }
          error={agy.connectionError}
          errorTestId="agy-connection-error"
          autoConnectingLabel={isAutoConnecting ? t('antigravity.empty.autoConnecting') : null}
          autoConnectingTestId="agy-auto-connecting"
          actions={coldStartActions}
          footer={
            embedded && active ? <AgentBackgroundApprovalBanner activeEngine="antigravity" /> : null
          }
        />
      ) : (
        <>
          {/* Unified Chat Stream */}
          <div className="wb-agent-stream" data-testid="agy-message-stream">
            {agy.loadingSessionId === agy.activeSessionId && agy.activeSessionId && (
              <div className="wb-agent-session-loading" data-testid="agy-session-loading">
                {t('agent.session.loading')}
              </div>
            )}
            {otherSessionPermissions.length > 0 && (
              <div className="wb-agy-other-perm-banner">
                <Icon icon={TriangleAlert} size={13} />
                <span>
                  {t('antigravity.perm.otherSession', { count: otherSessionPermissions.length })}
                </span>
                <button
                  type="button"
                  className="wb-agy-link-btn"
                  onClick={() =>
                    selectAntigravitySession(otherSessionPermissions[0].sessionId, root, plat)
                  }
                >
                  {t('antigravity.perm.jumpToSession')}
                </button>
              </div>
            )}

            {messages.length === 0 && activePermissions.length === 0 && (
              <AgentStreamEmpty
                testId="agy-session-welcome"
                title={t('antigravity.title')}
                subtitle={t('antigravity.stream.welcomeHint')}
              />
            )}

            {messages.map((msg) =>
              msg.role === 'user' ? (
                <AgentUserCard
                  key={msg.id}
                  testId="agy-msg-user"
                  text={msg.text}
                  chips={(msg.fileRefs ?? []).map((ref) => ({
                    key: fileRefKey(ref),
                    label: formatFileRefLabel(ref),
                    title: ref.relPath,
                  }))}
                />
              ) : (
                <div
                  key={msg.id}
                  className="wb-agent-assistant-block"
                  data-testid="agy-msg-assistant"
                >
                  {msg.thinking && (
                    <AgentThinkingBlock
                      text={msg.thinking}
                      streaming={Boolean(msg.streaming) && !msg.text}
                      durationMs={msg.thinkingDurationMs}
                    />
                  )}

                  {msg.toolCalls && msg.toolCalls.length > 0 && (
                    <AgentToolCallGroup
                      items={msg.toolCalls.map((tc) => ({
                        id: tc.toolCallId,
                        title: tc.title,
                        status:
                          tc.status === 'completed'
                            ? 'completed'
                            : tc.status === 'failed'
                              ? 'failed'
                              : 'running',
                        statusLabel: tc.status,
                        input: tc.input,
                        output: tc.output,
                        locations: tc.locations,
                      }))}
                      summaryText={t('codex.toolSummary', {
                        count: msg.toolCalls.length,
                        latest: msg.toolCalls[msg.toolCalls.length - 1]?.title ?? '',
                      })}
                      wrapperTestId="agy-tool-strip"
                      toggleTestId="agy-tool-toggle"
                      detailsTestId="agy-tool-details"
                    />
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
                    <AgentStreamingIndicator
                      testId="agy-streaming"
                      label={t('antigravity.stream.thinking')}
                    />
                  )}

                  {msg.changedFiles && msg.changedFiles.length > 0 && (
                    <AgentChangedFiles
                      listTestId="agy-changed-files"
                      diffBtnTestId="agy-file-diff-pill"
                      viewDiffLabel={t('antigravity.stream.viewDiff')}
                      files={msg.changedFiles.map((file) => ({
                        key: file.relPath,
                        displayName: file.relPath,
                        title: file.relPath,
                        statusBadge: file.status,
                      }))}
                      onOpenDiff={handleOpenDiff}
                    />
                  )}

                  {msg.error && (
                    <AgentErrorBanner
                      message={msg.error}
                      actionLabel={
                        msg.authRequired ? t('antigravity.empty.loginAction') : undefined
                      }
                      onAction={msg.authRequired ? () => void handleOpenLoginTerminal() : undefined}
                    />
                  )}
                </div>
              ),
            )}

            {/* Inline Warm Amber Permission Approval Cards (shared AgentApprovalCard) */}
            {activePermissions.map((perm) => (
              <AgentApprovalCard
                key={perm.requestId}
                testId="agy-permission-card"
                requestId={perm.requestId}
                eyebrow={t('antigravity.perm.title')}
                badgeText={perm.kind}
                title={perm.title}
                detail={perm.detail}
                locations={perm.locations}
                allowOnceLabel={t('antigravity.perm.allowOnce')}
                allowSessionLabel={t('antigravity.perm.allowSession')}
                rejectLabel={t('antigravity.perm.reject')}
                allowOnceTestId="agy-perm-allow-once"
                allowSessionTestId="agy-perm-allow-session"
                rejectTestId="agy-perm-reject"
                onAllowOnce={() =>
                  void respondAntigravityPermission(perm.requestId, 'allow_once', plat)
                }
                onAllowSession={() =>
                  void respondAntigravityPermission(perm.requestId, 'allow_session', plat)
                }
                onReject={() => void respondAntigravityPermission(perm.requestId, 'reject', plat)}
              />
            ))}

            <div ref={streamEndRef} />
          </div>

          {embedded && active && <AgentBackgroundApprovalBanner activeEngine="antigravity" />}

          {/* Unified 3-Row Pure-Paper Composer */}
          <AgentComposer
            value={promptText}
            placeholder={t('antigravity.composer.placeholder')}
            onChange={setAntigravityComposerDraft}
            onSend={() => void handleSend()}
            onStop={() => void cancelAntigravityPrompt(plat)}
            isStreaming={isStreaming}
            canSend={Boolean(promptText.trim() || attachments.length > 0)}
            sendLabel={t('antigravity.composer.send')}
            stopLabel={t('antigravity.composer.stop')}
            shortcutLabel={sendShortcutLabel}
            attachDocLabel={t('antigravity.composer.attachCurrentDoc')}
            removeChipLabel={t('antigravity.composer.removeRef')}
            chips={attachmentChipItems}
            onAttachCurrentDoc={handleAttachCurrentDoc}
            onRemoveChip={handleRemoveAttachment}
            atPicker={atPicker}
            textareaRef={composerInputRef}
            composingRef={composingRef}
            inputTestId="agy-prompt-input"
            attachBtnTestId="agy-attach-doc-btn"
            chipTestId="agy-attachment-chip"
            sendBtnTestId="agy-send-btn"
            stopBtnTestId="agy-stop-btn"
            controls={
              <>
                {agy.availableModels.length > 0 ? (
                  <select
                    className="wb-agent-select"
                    data-testid="agy-model-select"
                    aria-label={t('antigravity.modelSelectLabel')}
                    value={agy.currentModelId ?? agy.availableModels[0].id}
                    onChange={(e) => {
                      if (root) void setAntigravityModel(root, e.target.value, plat)
                    }}
                  >
                    {agy.availableModels.map((m) => (
                      <option key={m.id} value={m.id} title={m.description ?? undefined}>
                        {m.name || m.id}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="wb-agent-model-pill" data-testid="agy-model-pill">
                    {activeModelLabel}
                  </span>
                )}
                {agy.availableModes.length > 0 && (
                  <select
                    className="wb-agent-select"
                    data-testid="agy-mode-select"
                    aria-label={t('antigravity.modeSelectLabel')}
                    value={agy.currentModeId ?? agy.availableModes[0].id}
                    onChange={(e) => {
                      if (root) void setAntigravityMode(root, e.target.value, plat)
                    }}
                  >
                    {agy.availableModes.map((mode) => (
                      <option key={mode.id} value={mode.id} title={mode.description ?? undefined}>
                        {mode.name || mode.id}
                      </option>
                    ))}
                  </select>
                )}
              </>
            }
          />
        </>
      )}
    </div>
  )
}
