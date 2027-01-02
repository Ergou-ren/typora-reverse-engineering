// Codex Native Sidebar Panel — Scheme 1 (Swiss Editorial Chat Stream + Empty State C)
// (ADR 0024, Issue #324). Zero dark solid primary buttons; all actions use soft C1 tint
// or paper outline tokens across all 4 themes.

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { t } from '../i18n'
import { platform } from '../platform'
import type {
  CodexApprovalPolicy,
  CodexChangedFile,
  CodexContextFile,
  CodexInstallMethod,
  Platform,
} from '../platform/types'
import {
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  Download,
  GitBranch,
  Icon,
  Plus,
  RotateCw,
  Square,
  Terminal,
  X,
} from '../ui/Icon'
import { AgentApprovalCard } from './agent/AgentApprovalCard'
import { AgentAtPicker } from './agent/AgentAtPicker'
import { AgentBackgroundApprovalBanner } from './agent/AgentBackgroundApprovalBanner'
import { AgentContextChips, type AgentContextChipItem } from './agent/AgentContextChips'
import { AgentThinkingBlock } from './agent/AgentThinkingBlock'
import { AgentToolCallGroup } from './agent/AgentToolCallBlock'
import { useAgentAtPicker } from './agent/useAgentAtPicker'
import type { CardManager } from './cardManager'
import { isMarkdownCard } from './markdownGuard'
import { extractCommitMessageCandidate } from './gitAgentHandoff'
import { fillGitCommitMessage, getGitState, subscribeGit } from './gitStore'
import { getUi, notifyWarning, subscribeUi } from './uiStore'
import { CodexMarkdown } from './codexMarkdown'
import type { AgentBackflowHandlers } from './agentMarkdown'
import { useAgentBackflowHandlers } from './useAgentBackflow'
import {
  CODEX_APPROVAL_POLICIES,
  CODEX_INSTALL_COMMANDS,
  autoConnectCodex,
  cancelCodexInstall,
  connectCodex,
  createCodexThread,
  disconnectCodex,
  ensureCodexEventsSubscribed,
  getCodexState,
  installCodexCli,
  interruptCodexTurn,
  onCodexWorkspaceChange,
  probeCodex,
  respondCodexApproval,
  selectCodexThread,
  sendCodexTurn,
  setCodexApprovalPolicy,
  setCodexComposerContexts,
  setCodexComposerDraft,
  setCodexModel,
  subscribeCodex,
  type CodexApprovalEntry,
  type CodexTurnEntry,
} from './codexStore'

function toWorkspaceRelPath(absPath: string, workspaceRoot: string | null): string {
  const normFile = absPath.replace(/\\/g, '/')
  if (!workspaceRoot) return normFile.split('/').pop() || normFile
  const normRoot = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '')
  if (normFile.startsWith(`${normRoot}/`)) {
    return normFile.slice(normRoot.length + 1)
  }
  return normFile
}

function fileBasename(path: string): string {
  const norm = path.replace(/\\/g, '/')
  const idx = norm.lastIndexOf('/')
  return idx >= 0 ? norm.slice(idx + 1) : norm
}

function formatContextChipLabel(file: CodexContextFile): string {
  const base = fileBasename(file.path)
  if (file.startLine && file.endLine && file.endLine >= file.startLine) {
    return file.startLine === file.endLine
      ? t('codex.chipLine', { file: base, start: file.startLine })
      : t('codex.chipLines', { file: base, start: file.startLine, end: file.endLine })
  }
  if (file.startLine) {
    return t('codex.chipLine', { file: base, start: file.startLine })
  }
  return `@ ${base}`
}

function extractCurrentDocContext(
  manager: CardManager,
  workspaceRoot: string | null,
): CodexContextFile | null {
  const focused = manager.focused
  const card =
    focused && isMarkdownCard(focused)
      ? focused
      : manager.lastMarkdownCard && isMarkdownCard(manager.lastMarkdownCard)
        ? manager.lastMarkdownCard
        : focused
  if (!card) return null
  const rawPath = card.path()
  if (!rawPath) return null
  const rel = toWorkspaceRelPath(rawPath, workspaceRoot)

  if (isMarkdownCard(card)) {
    const sel = card.view.state.selection.main
    if (sel.from !== sel.to) {
      const startLine = card.view.state.doc.lineAt(sel.from).number
      const endLine = card.view.state.doc.lineAt(sel.to).number
      const excerpt = card.view.state.sliceDoc(sel.from, Math.min(sel.to, sel.from + 4000))
      return { path: rel, startLine, endLine, excerpt }
    }
  }
  return { path: rel, startLine: null, endLine: null, excerpt: null }
}

function ApprovalCard(props: { approval: CodexApprovalEntry; platform: Platform }) {
  const { approval } = props
  const resolved = approval.decision !== null
  const previewText =
    approval.command ??
    approval.patch ??
    (approval.paths.length > 0 ? approval.paths.join('\n') : approval.title)

  const headerTitle =
    approval.kind === 'fileChange' ? t('codex.approvalFileTitle') : t('codex.approvalCommandTitle')
  const statusLabel =
    approval.decision === 'decline'
      ? t('codex.approvalDeclined')
      : approval.decision === 'allow_session'
        ? t('codex.approvalAllowedSession')
        : approval.decision === 'allow_once'
          ? t('codex.approvalAllowed')
          : t('codex.approvalPending')

  return (
    <AgentApprovalCard
      testId="codex-approval-card"
      requestId={approval.requestId}
      eyebrow={headerTitle}
      badgeText={statusLabel}
      detail={previewText}
      resolved={resolved}
      disabled={approval.submitting}
      allowOnceLabel={t('codex.allowOnce')}
      allowSessionLabel={t('codex.allowSession')}
      rejectLabel={t('codex.decline')}
      onAllowOnce={() =>
        void respondCodexApproval(approval.requestId, 'allow_once', props.platform)
      }
      onAllowSession={() =>
        void respondCodexApproval(approval.requestId, 'allow_session', props.platform)
      }
      onReject={() => void respondCodexApproval(approval.requestId, 'decline', props.platform)}
    />
  )
}

const TurnView = memo(function TurnView(props: {
  turn: CodexTurnEntry
  onOpenChangedFile: (file: CodexChangedFile) => void
  onOpenExternalUrl: (url: string) => void
  backflow: AgentBackflowHandlers
  platform: Platform
  isGitRepo: boolean
  commitDraftRequestActive: boolean
}) {
  const { turn } = props
  const reasoningTools = turn.tools.filter((item) => item.kind === 'reasoning')
  const nonReasoningTools = turn.tools.filter((item) => item.kind !== 'reasoning')
  const reasoningText = reasoningTools
    .map((item) => item.detail ?? item.title)
    .filter(Boolean)
    .join('\n')
  const reasoningStreaming =
    turn.status === 'streaming' &&
    !turn.assistantText &&
    reasoningTools.some((item) => item.status === 'running')
  const latestTool =
    nonReasoningTools.length > 0 ? nonReasoningTools[nonReasoningTools.length - 1] : null
  const commitCandidate =
    props.isGitRepo && turn.status !== 'streaming' && turn.assistantText
      ? extractCommitMessageCandidate(turn.assistantText, {
          allowFallback: props.commitDraftRequestActive,
        })
      : null

  return (
    <div className="wb-codex-turn" data-testid="codex-turn" data-turn-status={turn.status}>
      {(turn.userText || turn.contextFiles.length > 0) && (
        <div className="wb-codex-user-card">
          {turn.contextFiles.length > 0 && (
            <div className="wb-codex-chip-row">
              {turn.contextFiles.map((file, idx) => (
                <span key={`${file.path}-${idx}`} className="wb-codex-context-chip">
                  {formatContextChipLabel(file)}
                </span>
              ))}
            </div>
          )}
          {turn.userText && <div className="wb-codex-user-text">{turn.userText}</div>}
        </div>
      )}

      {reasoningText && <AgentThinkingBlock text={reasoningText} streaming={reasoningStreaming} />}

      {nonReasoningTools.length > 0 && (
        <AgentToolCallGroup
          items={nonReasoningTools.map((tool) => ({
            id: tool.id,
            title: tool.title,
            status:
              tool.status === 'completed'
                ? 'completed'
                : tool.status === 'error'
                  ? 'failed'
                  : 'running',
            input: tool.detail,
          }))}
          summaryText={t('codex.toolSummary', {
            count: nonReasoningTools.length,
            latest: latestTool?.title ?? '',
          })}
          toggleTestId="codex-tool-toggle"
          detailsTestId="codex-tool-details"
        />
      )}

      {turn.assistantText && (
        <div className="wb-codex-assistant-body" data-testid="codex-assistant-body">
          <CodexMarkdown
            text={turn.assistantText}
            streaming={turn.status === 'streaming'}
            onOpenExternalUrl={props.onOpenExternalUrl}
            backflow={props.backflow}
          />
        </div>
      )}

      {commitCandidate && (
        <div className="wb-agent-reply-actions">
          <button
            type="button"
            className="wb-agent-fill-commit-btn"
            data-testid="agent-fill-commit-btn"
            title={commitCandidate}
            onClick={() => fillGitCommitMessage(commitCandidate)}
          >
            <Icon icon={GitBranch} size={11} />
            <span>{t('git.agent.fillCommitBtn')}</span>
          </button>
        </div>
      )}

      {turn.status === 'streaming' && !turn.assistantText && turn.approvals.length === 0 && (
        <div className="wb-codex-thinking">{t('codex.thinking')}</div>
      )}

      {turn.changedFiles.length > 0 && (
        <div className="wb-codex-files-list">
          {turn.changedFiles.map((file) => (
            <div key={file.path} className="wb-codex-file-strip" data-testid="codex-changed-file">
              <span className="wb-codex-file-name" title={file.path}>
                {fileBasename(file.path)}
              </span>
              <span className="wb-codex-file-stats">
                {file.added > 0 && <span className="wb-codex-stat-add">+{file.added}</span>}
                {file.deleted > 0 && <span className="wb-codex-stat-del">-{file.deleted}</span>}
              </span>
              <button
                type="button"
                className="wb-codex-file-diff-btn"
                data-testid="codex-open-diff-btn"
                onClick={() => props.onOpenChangedFile(file)}
              >
                {t('codex.viewDiff')}
              </button>
            </div>
          ))}
        </div>
      )}

      {turn.approvals.map((approval) => (
        <ApprovalCard key={approval.requestId} approval={approval} platform={props.platform} />
      ))}

      {turn.error && (
        <div className="wb-codex-error-banner" role="alert">
          {turn.error}
        </div>
      )}
    </div>
  )
})

export function CodexPanel(props: {
  manager: CardManager
  onNewTerminal?: () => void
  platform?: Platform
  /** When embedded inside unified AgentPanel, hides the standalone header bar (Issue #352). */
  embedded?: boolean
  /** Whether this engine pane is currently active inside AgentPanel (strict lazy connect). */
  active?: boolean
}) {
  const plat = props.platform ?? platform
  const embedded = props.embedded ?? false
  const active = props.active ?? true
  const ui = useSyncExternalStore(subscribeUi, getUi)
  const codex = useSyncExternalStore(subscribeCodex, getCodexState)
  const isGitRepo = useSyncExternalStore(subscribeGit, () => Boolean(getGitState().status?.isRepo))
  const commitDraftRequestActive = useSyncExternalStore(
    subscribeGit,
    () => getGitState().commitDraftRequestActive,
  )

  const prompt = codex.composerDraft
  const attachedFiles = codex.composerContexts
  const [threadMenuOpen, setThreadMenuOpen] = useState(false)
  const [selectedInstaller, setSelectedInstaller] = useState<CodexInstallMethod>('npm')
  const [copiedCmd, setCopiedCmd] = useState(false)
  const composingRef = useRef(false)
  const composerInputRef = useRef<HTMLTextAreaElement>(null)
  const lastFocusedSeqRef = useRef(0)
  const streamEndRef = useRef<HTMLDivElement>(null)
  const installLogEndRef = useRef<HTMLDivElement>(null)
  const threadPopoverRef = useRef<HTMLDivElement>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    // Keep the store's global codex-event subscription alive across panel switches
    // so background streaming deltas, approvals, install logs, and completions are never dropped.
    ensureCodexEventsSubscribed(plat)
  }, [plat])

  const root = ui.workspaceRoot
  const needsWorkspaceSync =
    (codex.workspaceRoot !== null && codex.workspaceRoot !== root) ||
    (codex.autoConnectAttemptedRoot !== null && codex.autoConnectAttemptedRoot !== root)

  useEffect(() => {
    // Keep workspace boundary synchronized even if uiStore.workspaceRoot changes directly.
    if (needsWorkspaceSync) {
      void onCodexWorkspaceChange(root, plat)
    }
  }, [needsWorkspaceSync, root, plat])

  useEffect(() => {
    // Auto-probe & auto-connect once per workspace root when mounted and active (Issues #347 & #352).
    if (!active || needsWorkspaceSync) return
    if (root) {
      if (
        codex.status !== 'connected' &&
        codex.status !== 'probing' &&
        codex.status !== 'connecting' &&
        !codex.installing &&
        !codex.autoConnecting &&
        !codex.manualDisconnect &&
        codex.autoConnectAttemptedRoot !== root
      ) {
        void autoConnectCodex(root, plat)
        return
      }
    }
    if (codex.status === 'idle' && codex.probe === null && !codex.autoConnecting) {
      void probeCodex(plat)
    }
  }, [
    active,
    needsWorkspaceSync,
    root,
    codex.status,
    codex.installing,
    codex.autoConnecting,
    codex.manualDisconnect,
    codex.autoConnectAttemptedRoot,
    codex.probe,
    plat,
  ])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    installLogEndRef.current?.scrollIntoView?.({ block: 'end' })
  }, [codex.installLogs.length])

  useEffect(() => {
    if (codex.status === 'connected' && codex.composerFocusSeq > lastFocusedSeqRef.current) {
      lastFocusedSeqRef.current = codex.composerFocusSeq
      composerInputRef.current?.focus()
    }
  }, [codex.status, codex.composerFocusSeq])

  useEffect(() => {
    if (!threadMenuOpen) return
    const onPointerDown = (e: PointerEvent) => {
      if (threadPopoverRef.current && !threadPopoverRef.current.contains(e.target as Node)) {
        setThreadMenuOpen(false)
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [threadMenuOpen])

  const activeThread = useMemo(
    () => codex.threads.find((th) => th.id === codex.activeThreadId) ?? null,
    [codex.threads, codex.activeThreadId],
  )

  const turns = useMemo(
    () => (codex.activeThreadId ? (codex.turnsByThread[codex.activeThreadId] ?? []) : []),
    [codex.turnsByThread, codex.activeThreadId],
  )

  const isStreaming =
    codex.activeTurnId !== null || turns.some((entry) => entry.status === 'streaming')

  const lastAssistantLen = turns[turns.length - 1]?.assistantText.length ?? 0

  useEffect(() => {
    streamEndRef.current?.scrollIntoView?.({ block: 'end' })
  }, [turns.length, lastAssistantLen])

  const handleConnect = async () => {
    const root = ui.workspaceRoot
    if (!root) {
      notifyWarning(t('codex.needWorkspace'))
      return
    }
    await connectCodex(root, plat)
  }

  const handleRedetect = async () => {
    const probe = await probeCodex(plat)
    if (probe.available && ui.workspaceRoot) {
      await connectCodex(ui.workspaceRoot, plat)
    }
  }

  const handleAutoInstall = async (method: CodexInstallMethod) => {
    await installCodexCli(method, ui.workspaceRoot, plat)
  }

  const handleCancelInstall = async () => {
    await cancelCodexInstall(plat)
  }

  const handleCopyInstallCmd = async (cmd: string) => {
    await plat.writeClipboardText(cmd)
    setCopiedCmd(true)
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => setCopiedCmd(false), 1800)
  }

  const handleOpenTerminalLogin = () => {
    if (props.onNewTerminal) {
      props.onNewTerminal()
    } else {
      void props.manager.openKind('terminal', { cwd: ui.workspaceRoot ?? undefined })
    }
  }

  const handleNewThread = async () => {
    const root = ui.workspaceRoot
    if (!root) return
    setThreadMenuOpen(false)
    await createCodexThread(root, plat)
  }

  const handleAttachCurrentDoc = () => {
    const ctx = extractCurrentDocContext(props.manager, ui.workspaceRoot)
    if (!ctx) {
      notifyWarning(t('codex.noActiveDocument'))
      return
    }
    const prev = codex.composerContexts
    const idx = prev.findIndex((item) => item.path === ctx.path)
    if (idx >= 0) {
      const next = [...prev]
      next[idx] = ctx
      setCodexComposerContexts(next)
    } else {
      setCodexComposerContexts([...prev, ctx])
    }
  }

  const composerAnchorRef = useRef<HTMLDivElement>(null)
  const handlePickAtCandidate = useCallback((candidate: { relPath: string }) => {
    const prev = getCodexState().composerContexts
    if (!prev.some((item) => item.path === candidate.relPath)) {
      setCodexComposerContexts([
        ...prev,
        { path: candidate.relPath, startLine: null, endLine: null, excerpt: null },
      ])
    }
  }, [])

  const atPicker = useAgentAtPicker({
    value: prompt,
    onChangeValue: setCodexComposerDraft,
    onPickCandidate: handlePickAtCandidate,
    textareaRef: composerInputRef,
    composingRef,
    workspaceFilesVersion: ui.workspaceFilesVersion,
  })

  const codexChipItems = useMemo<AgentContextChipItem[]>(
    () =>
      attachedFiles.map((file, idx) => ({
        key: `${file.path}:${idx}`,
        label: formatContextChipLabel(file),
        title: file.path,
      })),
    [attachedFiles],
  )

  const handleRemoveContextByKey = useCallback((key: string) => {
    const idx = Number(key.slice(key.lastIndexOf(':') + 1))
    if (Number.isInteger(idx) && idx >= 0) {
      setCodexComposerContexts(getCodexState().composerContexts.filter((_, i) => i !== idx))
    }
  }, [])

  const handleSend = async () => {
    const root = ui.workspaceRoot
    if (!root || !prompt.trim() || isStreaming) return
    const textToSend = prompt
    const ctxToSend = attachedFiles
    setCodexComposerDraft('')
    setCodexComposerContexts([])
    const ok = await sendCodexTurn(root, textToSend, ctxToSend, plat)
    if (!ok) {
      // Restore draft if sending failed before dispatch.
      setCodexComposerDraft(textToSend)
      setCodexComposerContexts(ctxToSend)
    }
  }

  const handleComposerKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (atPicker.handleKeyDown(e)) return
    if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
      return
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault()
      void handleSend()
    }
  }

  const handleOpenChangedFile = useCallback(
    (file: CodexChangedFile) => {
      const root = ui.workspaceRoot
      if (!root) return
      const relPath = toWorkspaceRelPath(file.path, root)
      const git = getGitState()
      if (git.status?.isRepo && git.workspaceRoot === root) {
        void props.manager.openKind('git-diff', {
          path: null,
          gitDiffTarget: {
            workspaceRoot: root,
            relPath,
            staged: false,
          },
        })
      } else {
        const sep = root.endsWith('/') ? '' : '/'
        const fullPath = file.path.startsWith('/') ? file.path : `${root}${sep}${relPath}`
        void props.manager.open(fullPath)
      }
    },
    [props.manager, ui.workspaceRoot],
  )

  const handleOpenExternalUrl = useCallback(
    (url: string) => {
      void plat.openExternalUrl(url).catch(() => {})
    },
    [plat],
  )

  const backflowHandlers = useAgentBackflowHandlers(props.manager, ui.workspaceRoot, plat)

  // Empty State C — matches Git Empty State C & Sessions Scheme 6 quiet action rows.
  if (codex.status !== 'connected') {
    const isAutoConnecting = codex.autoConnecting
    const busy = codex.status === 'connecting' || isAutoConnecting
    const cliMissing = codex.probe !== null && !codex.probe.available
    const availableInstallers = codex.probe?.availableInstallers ?? []
    const effectiveMethod: CodexInstallMethod = availableInstallers.includes(selectedInstaller)
      ? selectedInstaller
      : (availableInstallers[0] ?? 'npm')
    const installCmd = codex.installing
      ? (codex.installCommand ?? CODEX_INSTALL_COMMANDS[effectiveMethod])
      : CODEX_INSTALL_COMMANDS[effectiveMethod]

    return (
      <div className="wb-codex-panel wb-codex-empty-wrap" data-testid="codex-panel-empty">
        {!embedded && (
          <div className="wb-codex-empty-header">
            <span className="wb-codex-empty-brand">Codex</span>
            <span className="wb-codex-empty-tag">App Server</span>
          </div>
        )}
        <div className="wb-codex-empty-body">
          <div className="wb-codex-empty-title">
            {isAutoConnecting
              ? t('codex.autoConnectingTitle')
              : cliMissing
                ? t('codex.notInstalledTitle')
                : t('codex.emptyTitle')}
          </div>
          <p className="wb-codex-empty-desc">
            {isAutoConnecting
              ? t('codex.autoConnectingDesc')
              : cliMissing
                ? t('codex.notInstalledDesc')
                : t('codex.emptyDesc')}
          </p>

          {isAutoConnecting ? (
            <div
              className="wb-codex-autoconnect-card"
              role="status"
              aria-live="polite"
              data-testid="codex-auto-connecting"
            >
              <span className="wb-codex-autoconnect-dot" aria-hidden="true" />
              <span className="wb-codex-autoconnect-text">{t('codex.autoConnecting')}</span>
            </div>
          ) : (
            <>
              {cliMissing && (
                <div className="wb-codex-install-card" data-testid="codex-install-card">
                  {availableInstallers.length > 1 && (
                    <div
                      className="wb-codex-method-pills"
                      role="group"
                      aria-label={t('codex.installMethodLabel')}
                    >
                      {availableInstallers.map((method) => (
                        <button
                          key={method}
                          type="button"
                          className={`wb-codex-method-pill${
                            effectiveMethod === method ? ' is-active' : ''
                          }`}
                          data-testid={`codex-method-${method}`}
                          disabled={codex.installing}
                          onClick={() => setSelectedInstaller(method)}
                        >
                          {method === 'brew' ? t('codex.methodBrew') : t('codex.methodNpm')}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="wb-codex-cmd-preview">
                    <code className="wb-codex-cmd-text" data-testid="codex-install-cmd">
                      {installCmd}
                    </code>
                    <button
                      type="button"
                      className="wb-codex-cmd-copy-btn"
                      data-testid="codex-copy-cmd-btn"
                      title={copiedCmd ? t('codex.copiedInstallCmd') : t('codex.copyInstallCmd')}
                      aria-label={
                        copiedCmd ? t('codex.copiedInstallCmd') : t('codex.copyInstallCmd')
                      }
                      onClick={() => void handleCopyInstallCmd(installCmd)}
                    >
                      <Icon icon={copiedCmd ? Check : Copy} size={12} />
                      <span>
                        {copiedCmd ? t('codex.copiedInstallCmd') : t('codex.copyInstallCmd')}
                      </span>
                    </button>
                  </div>

                  {availableInstallers.length > 0 ? (
                    <div className="wb-codex-install-actions">
                      {codex.installing ? (
                        <button
                          type="button"
                          className="wb-codex-btn-outline wb-codex-install-btn"
                          data-testid="codex-cancel-install-btn"
                          onClick={() => void handleCancelInstall()}
                        >
                          <Icon icon={X} size={13} />
                          <span>{t('codex.cancelInstall')}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="wb-codex-btn-c1 wb-codex-install-btn"
                          data-testid="codex-auto-install-btn"
                          disabled={busy}
                          onClick={() => void handleAutoInstall(effectiveMethod)}
                        >
                          <Icon icon={Download} size={13} />
                          <span>{t('codex.autoInstallBtn')}</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <p className="wb-codex-install-hint" data-testid="codex-no-pkg-mgr-hint">
                      {t('codex.noPackageManagerHint')}
                    </p>
                  )}

                  {(codex.installing || codex.installLogs.length > 0) && (
                    <div className="wb-codex-install-log-wrap">
                      {codex.installing && (
                        <div className="wb-codex-install-progress-label">
                          {t('codex.installing')}
                        </div>
                      )}
                      <pre className="wb-codex-install-log" data-testid="codex-install-log">
                        <code>{codex.installLogs.join('\n')}</code>
                        <div ref={installLogEndRef} />
                      </pre>
                    </div>
                  )}

                  {codex.installError && (
                    <div className="wb-codex-empty-error" role="alert">
                      {codex.installError}
                    </div>
                  )}
                </div>
              )}

              {!cliMissing && codex.installSucceeded && (
                <div className="wb-codex-install-ok-note" data-testid="codex-install-success-note">
                  {t('codex.installSuccessNote')}
                </div>
              )}

              {!cliMissing && codex.error && (
                <div className="wb-codex-empty-error" role="alert">
                  {codex.error}
                </div>
              )}

              <div className="wb-codex-empty-actions">
                {cliMissing ? (
                  <>
                    <button
                      type="button"
                      className="wb-codex-action-row"
                      data-testid="codex-terminal-login-btn"
                      onClick={handleOpenTerminalLogin}
                    >
                      <span className="wb-codex-action-icon">
                        <Icon icon={Terminal} size={14} />
                      </span>
                      <span className="wb-codex-action-text">
                        <span className="wb-codex-action-label">{t('codex.loginInTerminal')}</span>
                        <span className="wb-codex-action-sub">{t('codex.loginInTerminalSub')}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="wb-codex-action-row"
                      data-testid="codex-connect-btn"
                      disabled={busy || codex.installing}
                      onClick={() => void handleRedetect()}
                    >
                      <span className="wb-codex-action-icon">
                        <Icon icon={RotateCw} size={14} />
                      </span>
                      <span className="wb-codex-action-text">
                        <span className="wb-codex-action-label">
                          {busy ? t('codex.connecting') : t('codex.redetect')}
                        </span>
                        <span className="wb-codex-action-sub">{t('codex.redetectSub')}</span>
                      </span>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="wb-codex-action-row"
                      data-testid="codex-connect-btn"
                      disabled={busy}
                      onClick={() => void handleConnect()}
                    >
                      <span className="wb-codex-action-icon">
                        <Icon icon={busy ? RotateCw : ArrowRight} size={14} />
                      </span>
                      <span className="wb-codex-action-text">
                        <span className="wb-codex-action-label">
                          {busy ? t('codex.connecting') : t('codex.detectAndConnect')}
                        </span>
                        <span className="wb-codex-action-sub">
                          {ui.workspaceRoot ? t('codex.detectSub') : t('codex.needWorkspace')}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="wb-codex-action-row"
                      data-testid="codex-terminal-login-btn"
                      onClick={handleOpenTerminalLogin}
                    >
                      <span className="wb-codex-action-icon">
                        <Icon icon={Terminal} size={14} />
                      </span>
                      <span className="wb-codex-action-text">
                        <span className="wb-codex-action-label">{t('codex.loginInTerminal')}</span>
                        <span className="wb-codex-action-sub">{t('codex.loginInTerminalSub')}</span>
                      </span>
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </div>
        {embedded && active && <AgentBackgroundApprovalBanner activeEngine="codex" />}
      </div>
    )
  }

  return (
    <div className="wb-codex-panel" data-testid="codex-panel-connected">
      {!embedded && (
        <div className="wb-codex-topbar">
          <div className="wb-codex-thread-picker" ref={threadPopoverRef}>
            <button
              type="button"
              className="wb-codex-thread-pill"
              data-testid="codex-thread-pill"
              aria-expanded={threadMenuOpen}
              onClick={() => setThreadMenuOpen((v) => !v)}
            >
              <span
                className={`wb-codex-status-dot${isStreaming ? ' is-streaming' : ''}`}
                aria-hidden="true"
              />
              <span className="wb-codex-thread-pill-label">
                {activeThread?.title ?? t('codex.newThreadTitle')}
              </span>
              <Icon icon={ChevronDown} size={12} />
            </button>
            {threadMenuOpen && (
              <div className="wb-codex-thread-popover" role="menu">
                {codex.threads.length === 0 ? (
                  <div className="wb-codex-thread-empty">{t('codex.noThreads')}</div>
                ) : (
                  codex.threads.map((thread) => (
                    <button
                      key={thread.id}
                      type="button"
                      role="menuitem"
                      className={`wb-codex-thread-option${
                        thread.id === codex.activeThreadId ? ' is-active' : ''
                      }`}
                      onClick={() => {
                        selectCodexThread(thread.id)
                        setThreadMenuOpen(false)
                      }}
                    >
                      <span className="wb-codex-thread-option-title">{thread.title}</span>
                      {thread.id === codex.activeThreadId && <Icon icon={Check} size={12} />}
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
          <div className="wb-codex-topbar-actions">
            <button
              type="button"
              className="wb-codex-icon-btn"
              data-testid="codex-new-thread-btn"
              title={t('codex.newThread')}
              aria-label={t('codex.newThread')}
              onClick={() => void handleNewThread()}
            >
              <Icon icon={Plus} size={14} />
            </button>
            <button
              type="button"
              className="wb-codex-icon-btn"
              data-testid="codex-disconnect-btn"
              title={t('codex.disconnect')}
              aria-label={t('codex.disconnect')}
              onClick={() => void disconnectCodex(plat)}
            >
              <Icon icon={X} size={13} />
            </button>
          </div>
        </div>
      )}

      <div className="wb-codex-stream" data-testid="codex-stream">
        {turns.length === 0 ? (
          <div className="wb-codex-stream-empty">
            <div className="wb-codex-stream-empty-title">{t('codex.readyTitle')}</div>
            <p className="wb-codex-stream-empty-sub">{t('codex.readySub')}</p>
          </div>
        ) : (
          turns.map((turn) => (
            <TurnView
              key={turn.id}
              turn={turn}
              onOpenChangedFile={handleOpenChangedFile}
              onOpenExternalUrl={handleOpenExternalUrl}
              backflow={backflowHandlers}
              platform={plat}
              isGitRepo={isGitRepo}
              commitDraftRequestActive={commitDraftRequestActive}
            />
          ))
        )}
        <div ref={streamEndRef} />
      </div>

      {embedded && active && <AgentBackgroundApprovalBanner activeEngine="codex" />}

      <div className="wb-codex-composer-wrap">
        <div className="wb-codex-composer wb-agent-composer-anchor" ref={composerAnchorRef}>
          <AgentAtPicker
            open={atPicker.open}
            query={atPicker.query}
            candidates={atPicker.candidates}
            activeIndex={atPicker.activeIndex}
            onSelect={atPicker.selectCandidate}
            onHoverIndex={atPicker.setActiveIndex}
            onClose={atPicker.close}
            anchorRef={composerAnchorRef}
          />
          <div className="wb-codex-composer-chips">
            <button
              type="button"
              className="wb-codex-attach-btn"
              data-testid="codex-attach-doc-btn"
              onClick={handleAttachCurrentDoc}
            >
              {t('codex.attachCurrentDoc')}
            </button>
          </div>
          <AgentContextChips
            items={codexChipItems}
            removeLabel={t('codex.removeChip')}
            chipTestId="codex-attached-chip"
            onRemove={handleRemoveContextByKey}
          />

          <textarea
            ref={composerInputRef}
            className="wb-codex-input"
            data-testid="codex-composer-input"
            rows={2}
            value={prompt}
            placeholder={t('codex.placeholder')}
            onChange={(e) => {
              const next = e.target.value
              setCodexComposerDraft(next)
              atPicker.syncFromInput(next, e.target.selectionStart)
            }}
            onClick={(e) =>
              atPicker.syncFromInput(e.currentTarget.value, e.currentTarget.selectionStart)
            }
            onCompositionStart={() => {
              composingRef.current = true
              atPicker.close()
            }}
            onCompositionEnd={(e) => {
              composingRef.current = false
              atPicker.syncFromInput(e.currentTarget.value, e.currentTarget.selectionStart)
            }}
            onKeyDown={handleComposerKeyDown}
          />

          <div className="wb-codex-composer-footer">
            <div className="wb-codex-composer-controls">
              <select
                className="wb-codex-select"
                data-testid="codex-model-select"
                aria-label={t('codex.modelLabel')}
                value={codex.model}
                onChange={(e) => setCodexModel(e.target.value)}
              >
                {codex.models.length > 0 ? (
                  codex.models.map((m) => (
                    <option key={m.id} value={m.id} title={m.description ?? undefined}>
                      {m.displayName || m.id}
                    </option>
                  ))
                ) : (
                  <option value="">{t('codex.modelDefault')}</option>
                )}
              </select>
              <select
                className="wb-codex-select"
                aria-label={t('codex.policyLabel')}
                value={codex.approvalPolicy}
                onChange={(e) => setCodexApprovalPolicy(e.target.value as CodexApprovalPolicy)}
              >
                {CODEX_APPROVAL_POLICIES.map((pol) => (
                  <option key={pol} value={pol}>
                    {pol === 'on-request'
                      ? t('codex.policyOnRequest')
                      : pol === 'untrusted'
                        ? t('codex.policyUntrusted')
                        : t('codex.policyOnFailure')}
                  </option>
                ))}
              </select>
            </div>
            {isStreaming ? (
              <button
                type="button"
                className="wb-codex-btn-outline wb-codex-stop-btn"
                data-testid="codex-stop-btn"
                onClick={() => void interruptCodexTurn(plat)}
              >
                <Icon icon={Square} size={11} />
                <span>{t('codex.stop')}</span>
              </button>
            ) : (
              <button
                type="button"
                className="wb-codex-send-btn"
                data-testid="codex-send-btn"
                disabled={!prompt.trim() || !ui.workspaceRoot}
                onClick={() => void handleSend()}
              >
                {t('codex.send')}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
