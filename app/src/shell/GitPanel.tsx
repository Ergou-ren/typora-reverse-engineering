// Git Sidebar Panel — Scheme 3 v2 (Tree/List toggle + Icon Branch Pill +
// Style 1 Soft C1 Commit Bar + Empty State C) (ADR 0023, Issue #318).

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { t } from '../i18n'
import { platform } from '../platform'
import type { GitBranchInfo, GitFileStatus, Platform } from '../platform/types'
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  Icon,
  List,
  ListTree,
  MarkdownBadgeIcon,
  Minus,
  Network,
  Pencil,
  PenTool,
  Plus,
  RotateCw,
  Table,
  Undo2,
} from '../ui/Icon'
import { classifyFileIcon } from './fileTree'
import type { CardManager } from './cardManager'
import type { WorkspaceController } from './workspaceController'
import {
  getUi,
  notifyError,
  notifyInfo,
  notifySuccess,
  openConfirmDialog,
  subscribeUi,
} from './uiStore'
import {
  getGitState,
  refreshGitStatus,
  setGitBusyAction,
  setGitViewMode,
  subscribeGit,
} from './gitStore'
import {
  buildGitFileTree,
  formatRelativeCommitTime,
  splitGitRelPath,
  type GitTreeNode,
} from './gitTreeModel'

function GitFileIcon({ name }: { name: string }) {
  const kind = classifyFileIcon(name)
  switch (kind) {
    case 'markdown':
      return (
        <span className="wb-treeicon wb-treeicon-md" aria-hidden="true">
          <MarkdownBadgeIcon size={13} />
        </span>
      )
    case 'table':
      return (
        <span className="wb-treeicon wb-treeicon-table" aria-hidden="true">
          <Icon icon={Table} size={13} />
        </span>
      )
    case 'drawing':
      return (
        <span className="wb-treeicon wb-treeicon-drawing" aria-hidden="true">
          <Icon icon={PenTool} size={13} />
        </span>
      )
    case 'mindmap':
      return (
        <span className="wb-treeicon wb-treeicon-mindmap" aria-hidden="true">
          <Icon icon={Network} size={13} />
        </span>
      )
    case 'reader':
      return (
        <span className="wb-treeicon wb-treeicon-pdf" aria-hidden="true">
          <Icon icon={BookOpen} size={13} />
        </span>
      )
    default:
      return (
        <span className="wb-treeicon wb-treeicon-file" aria-hidden="true">
          <Icon icon={FileText} size={13} />
        </span>
      )
  }
}

export interface GitPanelProps {
  controller: WorkspaceController
  manager: CardManager
  plat?: Platform
}

export function GitPanel({ controller, manager, plat = platform }: GitPanelProps) {
  const ui = useSyncExternalStore(subscribeUi, getUi)
  const git = useSyncExternalStore(subscribeGit, getGitState)
  const root = ui.workspaceRoot

  const [commitMsg, setCommitMsg] = useState('')
  const [amend, setAmend] = useState(false)
  const [branchMenuOpen, setBranchMenuOpen] = useState(false)
  const [branches, setBranches] = useState<GitBranchInfo[]>([])
  const [creatingBranch, setCreatingBranch] = useState(false)
  const [newBranchName, setNewBranchName] = useState('')
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({})
  const [selectedRowKey, setSelectedRowKey] = useState<string | null>(null)
  const composingRef = useRef(false)
  const branchComposingRef = useRef(false)
  const popoverRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (root && git.workspaceRoot !== root) {
      void refreshGitStatus(root, plat)
    }
  }, [root, git.workspaceRoot, plat])

  // Dismiss branch switcher on click-outside
  useEffect(() => {
    if (!branchMenuOpen) return
    const onPointerDown = (e: PointerEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setBranchMenuOpen(false)
        setCreatingBranch(false)
        setNewBranchName('')
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [branchMenuOpen])

  const status = git.status
  const workingFiles = useMemo<GitFileStatus[]>(
    () => (status ? [...status.unstaged, ...status.untracked] : []),
    [status],
  )
  const stagedTree = useMemo(() => (status ? buildGitFileTree(status.staged) : []), [status])
  const workingTree = useMemo(() => buildGitFileTree(workingFiles), [workingFiles])

  const busy = git.busyAction !== null

  const openDiff = (relPath: string, staged: boolean) => {
    if (!root) return
    setSelectedRowKey(`${staged ? 'staged' : 'working'}:${relPath}`)
    void manager.openKind('git-diff', {
      path: null,
      gitDiffTarget: { workspaceRoot: root, relPath, staged },
    })
  }

  const handleInitRepo = async () => {
    if (!root || busy) return
    setGitBusyAction('init')
    try {
      await plat.gitInit(root)
      await refreshGitStatus(root, plat)
      notifySuccess(t('git.toast.initialized'))
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    } finally {
      setGitBusyAction(null)
    }
  }

  const handleStage = async (paths: string[]) => {
    if (!root || busy) return
    setGitBusyAction('stage')
    try {
      await plat.gitStage(root, paths)
      await refreshGitStatus(root, plat)
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    } finally {
      setGitBusyAction(null)
    }
  }

  const handleUnstage = async (paths: string[]) => {
    if (!root || busy) return
    setGitBusyAction('unstage')
    try {
      await plat.gitUnstage(root, paths)
      await refreshGitStatus(root, plat)
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    } finally {
      setGitBusyAction(null)
    }
  }

  const handleDiscard = async (paths: string[]) => {
    if (!root || busy) return
    const isAll = paths.length === 0
    const confirmed = await openConfirmDialog({
      title: t('git.discard.confirmTitle'),
      message: isAll
        ? t('git.discard.confirmAllMessage', { count: workingFiles.length })
        : t('git.discard.confirmFileMessage', { path: paths[0] }),
      confirmLabel: t('git.discard.confirmAction'),
      tone: 'danger',
    })
    if (!confirmed) return
    setGitBusyAction('discard')
    try {
      await plat.gitDiscard(root, paths)
      await refreshGitStatus(root, plat)
      await controller.refreshTree()
      notifyInfo(t('git.toast.discarded'))
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    } finally {
      setGitBusyAction(null)
    }
  }

  const handleCommit = async () => {
    if (!root || busy) return
    const trimmed = commitMsg.trim()
    if (!trimmed) {
      notifyError(t('git.error.emptyCommitMessage'))
      return
    }
    setGitBusyAction('commit')
    try {
      const created = await plat.gitCommit(root, trimmed, amend)
      setCommitMsg('')
      setAmend(false)
      await refreshGitStatus(root, plat)
      notifySuccess(t('git.toast.committed', { sha: created.shortSha }))
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    } finally {
      setGitBusyAction(null)
    }
  }

  const handleToggleBranchMenu = async () => {
    if (!root) return
    if (branchMenuOpen) {
      setBranchMenuOpen(false)
      setCreatingBranch(false)
      return
    }
    setBranchMenuOpen(true)
    try {
      const list = await plat.gitBranches(root)
      setBranches(list)
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleCheckoutBranch = async (name: string) => {
    if (!root || busy) return
    setBranchMenuOpen(false)
    setGitBusyAction('checkout')
    try {
      await plat.gitCheckoutBranch(root, name)
      await refreshGitStatus(root, plat)
      await controller.refreshTree()
      notifySuccess(t('git.toast.checkedOut', { branch: name }))
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    } finally {
      setGitBusyAction(null)
    }
  }

  const handleCreateBranch = async () => {
    if (!root || busy) return
    const trimmed = newBranchName.trim()
    if (!trimmed) return
    setGitBusyAction('branch')
    try {
      await plat.gitCreateBranch(root, trimmed, true)
      setNewBranchName('')
      setCreatingBranch(false)
      setBranchMenuOpen(false)
      await refreshGitStatus(root, plat)
      notifySuccess(t('git.toast.branchCreated', { branch: trimmed }))
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    } finally {
      setGitBusyAction(null)
    }
  }

  const handleSync = async (kind: 'fetch' | 'pull' | 'push') => {
    if (!root || busy) return
    setGitBusyAction(kind)
    try {
      const res =
        kind === 'fetch'
          ? await plat.gitFetch(root)
          : kind === 'pull'
            ? await plat.gitPull(root)
            : await plat.gitPush(root)
      await refreshGitStatus(root, plat)
      if (kind === 'pull' && res.updated) {
        await controller.refreshTree()
      }
      notifySuccess(res.summary)
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    } finally {
      setGitBusyAction(null)
    }
  }

  const toggleDir = (section: string, dirPath: string) => {
    const key = `${section}:${dirPath}`
    setCollapsedDirs((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const renderFileRow = (file: GitFileStatus, staged: boolean, depth: number) => {
    const { name, dirHint } = splitGitRelPath(file.path)
    const rowKey = `${staged ? 'staged' : 'working'}:${file.path}`
    const isSelected = selectedRowKey === rowKey
    return (
      <div
        key={rowKey}
        className={`wb-git-row${isSelected ? ' is-selected' : ''}`}
        data-git-row={file.path}
        data-git-section={staged ? 'staged' : 'working'}
        data-git-code={file.code}
        style={{ paddingLeft: `${10 + depth * 14}px` }}
        title={file.path}
        onClick={() => openDiff(file.path, staged)}
      >
        <GitFileIcon name={name} />
        <span className="wb-git-row-name">{name}</span>
        {git.viewMode === 'list' && dirHint && <span className="wb-git-row-dir">{dirHint}</span>}
        <span className="wb-git-row-actions">
          {staged ? (
            <button
              type="button"
              className="wb-git-iconbtn"
              data-git-action="unstage"
              title={t('git.action.unstage')}
              aria-label={t('git.action.unstage')}
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation()
                void handleUnstage([file.path])
              }}
            >
              <Icon icon={Minus} size={12} />
            </button>
          ) : (
            <>
              <button
                type="button"
                className="wb-git-iconbtn"
                data-git-action="discard"
                title={t('git.action.discard')}
                aria-label={t('git.action.discard')}
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation()
                  void handleDiscard([file.path])
                }}
              >
                <Icon icon={Undo2} size={12} />
              </button>
              <button
                type="button"
                className="wb-git-iconbtn"
                data-git-action="stage"
                title={t('git.action.stage')}
                aria-label={t('git.action.stage')}
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation()
                  void handleStage([file.path])
                }}
              >
                <Icon icon={Plus} size={12} />
              </button>
            </>
          )}
        </span>
        <span className={`wb-git-code is-${file.code.toLowerCase()}`}>{file.code}</span>
      </div>
    )
  }

  const renderTreeNodes = (nodes: GitTreeNode[], staged: boolean, depth = 0): React.ReactNode =>
    nodes.map((node) => {
      if (node.kind === 'file') {
        return renderFileRow(node.file, staged, depth)
      }
      const section = staged ? 'staged' : 'working'
      const collapsed = Boolean(collapsedDirs[`${section}:${node.path}`])
      return (
        <div key={`${section}:dir:${node.path}`} className="wb-git-folder-group">
          <div
            className="wb-git-folder-row"
            data-git-folder={node.label}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            onClick={() => toggleDir(section, node.path)}
          >
            <Icon icon={collapsed ? ChevronRight : ChevronDown} size={12} className="wb-git-chev" />
            <Icon icon={collapsed ? Folder : FolderOpen} size={13} className="wb-git-diricon" />
            <span className="wb-git-folder-label">{node.label}</span>
          </div>
          {!collapsed && renderTreeNodes(node.children, staged, depth + 1)}
        </div>
      )
    })

  // No workspace open or workspace is not a Git repository -> Empty State C (Quiet Action Row Cards)
  if (!root || (status && !status.isRepo)) {
    return (
      <div className="wb-git-panel" data-testid="git-panel">
        <div className="wb-git-empty-head">
          <span className="wb-git-empty-head-title">{t('git.panelTitle')}</span>
          <span className="wb-git-empty-head-tag">Git</span>
        </div>
        <div className="wb-git-empty-c" data-testid="git-empty-nonrepo">
          <div className="wb-git-empty-title">
            <Icon icon={GitBranch} size={15} className="wb-git-empty-icon" />
            <span>{root ? t('git.empty.noRepoTitle') : t('git.empty.noWorkspaceTitle')}</span>
          </div>
          <p className="wb-git-empty-desc">
            {root ? t('git.empty.noRepoDesc') : t('git.empty.noWorkspaceDesc')}
          </p>
          <div className="wb-git-empty-actions">
            {root && (
              <button
                type="button"
                className="wb-git-action-card"
                data-action="git-init-repo"
                disabled={busy}
                onClick={() => void handleInitRepo()}
              >
                <span className="wb-git-action-card-icon">
                  <Icon icon={Plus} size={14} />
                </span>
                <span className="wb-git-action-card-body">
                  <span className="wb-git-action-card-title">{t('git.empty.initAction')}</span>
                  <span className="wb-git-action-card-sub">{t('git.empty.initSub')}</span>
                </span>
                <Icon icon={ArrowRight} size={13} className="wb-git-action-card-arrow" />
              </button>
            )}
            <button
              type="button"
              className="wb-git-action-card"
              data-action="git-open-workspace"
              onClick={() => void controller.openFolder()}
            >
              <span className="wb-git-action-card-icon">
                <Icon icon={Folder} size={14} />
              </span>
              <span className="wb-git-action-card-body">
                <span className="wb-git-action-card-title">
                  {t('git.empty.openWorkspaceAction')}
                </span>
                <span className="wb-git-action-card-sub">{t('git.empty.openWorkspaceSub')}</span>
              </span>
              <Icon icon={ArrowRight} size={13} className="wb-git-action-card-arrow" />
            </button>
          </div>
        </div>
      </div>
    )
  }

  const branchDisplay = status?.detached
    ? status.headShort
      ? `@${status.headShort}`
      : 'HEAD'
    : (status?.branch ?? 'main')
  const isClean = Boolean(status && status.staged.length === 0 && workingFiles.length === 0)
  const canCommit =
    !busy &&
    commitMsg.trim().length > 0 &&
    Boolean(status && (amend ? status.recentCommits.length > 0 : status.staged.length > 0))

  return (
    <div className="wb-git-panel" data-testid="git-panel">
      {/* Top Bar: Branch Pill + Sync + Tree/List toggle + Refresh */}
      <div className="wb-git-topbar">
        <div className="wb-git-branch-wrap" ref={popoverRef}>
          <button
            type="button"
            className={`wb-git-branch-pill${branchMenuOpen ? ' is-open' : ''}`}
            data-testid="git-branch-pill"
            aria-expanded={branchMenuOpen}
            onClick={() => void handleToggleBranchMenu()}
          >
            <Icon icon={GitBranch} size={13} className="wb-git-branch-icon" />
            <span className="wb-git-branch-name">{branchDisplay}</span>
            <Icon icon={ChevronDown} size={12} className="wb-git-branch-caret" />
          </button>

          {branchMenuOpen && (
            <div className="wb-git-branch-popover" data-testid="git-branch-popover">
              <div className="wb-git-branch-list">
                {branches.map((br) => (
                  <button
                    key={br.name}
                    type="button"
                    className={`wb-git-branch-item${br.isCurrent ? ' is-current' : ''}`}
                    data-git-branch-option={br.name}
                    onClick={() => {
                      if (!br.isCurrent) void handleCheckoutBranch(br.name)
                      else setBranchMenuOpen(false)
                    }}
                  >
                    <Icon icon={GitBranch} size={13} />
                    <span className="wb-git-branch-item-name">{br.name}</span>
                    {br.isCurrent && (
                      <Icon icon={Check} size={13} className="wb-git-branch-check" />
                    )}
                  </button>
                ))}
              </div>
              <div className="wb-git-branch-sep" />
              {creatingBranch ? (
                <div className="wb-git-branch-create-form">
                  <input
                    type="text"
                    className="wb-git-branch-input"
                    data-testid="git-new-branch-input"
                    placeholder={t('git.branch.newPlaceholder')}
                    value={newBranchName}
                    autoFocus
                    onChange={(e) => setNewBranchName(e.target.value)}
                    onCompositionStart={() => {
                      branchComposingRef.current = true
                    }}
                    onCompositionEnd={() => {
                      branchComposingRef.current = false
                    }}
                    onKeyDown={(e) => {
                      if (
                        branchComposingRef.current ||
                        e.nativeEvent.isComposing ||
                        e.keyCode === 229
                      ) {
                        return
                      }
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        void handleCreateBranch()
                      } else if (e.key === 'Escape') {
                        e.preventDefault()
                        setCreatingBranch(false)
                        setNewBranchName('')
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="wb-git-commit-btn"
                    data-action="git-create-branch-confirm"
                    disabled={!newBranchName.trim() || busy}
                    onClick={() => void handleCreateBranch()}
                  >
                    {t('git.branch.createConfirm')}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="wb-git-branch-newbtn"
                  data-action="git-new-branch"
                  onClick={() => setCreatingBranch(true)}
                >
                  <Icon icon={Plus} size={13} />
                  <span>{t('git.branch.createFromCurrent')}</span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="wb-git-top-tools">
          <div className="wb-git-sync-pill">
            <button
              type="button"
              className="wb-git-sync-btn"
              data-action="git-pull"
              title={t('git.action.pull')}
              aria-label={t('git.action.pull')}
              disabled={busy}
              onClick={() => void handleSync('pull')}
            >
              <Icon icon={ArrowDown} size={11} />
              <span>{status?.behind ?? 0}</span>
            </button>
            <button
              type="button"
              className="wb-git-sync-btn"
              data-action="git-push"
              title={t('git.action.push')}
              aria-label={t('git.action.push')}
              disabled={busy}
              onClick={() => void handleSync('push')}
            >
              <Icon icon={ArrowUp} size={11} />
              <span>{status?.ahead ?? 0}</span>
            </button>
          </div>

          <button
            type="button"
            className={`wb-git-toolbtn${git.viewMode === 'tree' ? ' is-active' : ''}`}
            data-action="git-toggle-view-mode"
            title={
              git.viewMode === 'tree' ? t('git.view.switchToList') : t('git.view.switchToTree')
            }
            aria-label={
              git.viewMode === 'tree' ? t('git.view.switchToList') : t('git.view.switchToTree')
            }
            onClick={() => setGitViewMode(git.viewMode === 'tree' ? 'list' : 'tree')}
          >
            <Icon icon={git.viewMode === 'tree' ? ListTree : List} size={13} />
          </button>

          <button
            type="button"
            className="wb-git-toolbtn"
            data-action="git-refresh"
            title={t('git.action.refresh')}
            aria-label={t('git.action.refresh')}
            disabled={busy || git.loading}
            onClick={() => void refreshGitStatus(root, plat)}
          >
            <Icon icon={RotateCw} size={13} />
          </button>
        </div>
      </div>

      {/* Style 1 Commit Bar: single-line input + Soft C1 Tint "✓ 提交" + hairline Amend */}
      <div className="wb-git-commitbar" data-testid="git-commit-bar">
        <input
          type="text"
          className="wb-git-commit-input"
          data-testid="git-commit-input"
          placeholder={amend ? t('git.commit.amendPlaceholder') : t('git.commit.placeholder')}
          aria-label={t('git.commit.aria')}
          value={commitMsg}
          onChange={(e) => setCommitMsg(e.target.value)}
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
              if (canCommit) void handleCommit()
            }
          }}
        />
        <button
          type="button"
          className="wb-git-commit-btn"
          data-action="git-commit"
          disabled={!canCommit}
          onClick={() => void handleCommit()}
        >
          <Icon icon={Check} size={12} />
          <span>{t('git.commit.submit')}</span>
        </button>
        <button
          type="button"
          className={`wb-git-amend-btn${amend ? ' is-active' : ''}`}
          data-action="git-toggle-amend"
          aria-pressed={amend}
          title={t('git.commit.amendTooltip')}
          aria-label={t('git.commit.amendTooltip')}
          onClick={() => {
            setAmend((prev) => {
              const next = !prev
              if (next && !commitMsg.trim() && status?.recentCommits[0]?.message) {
                setCommitMsg(status.recentCommits[0].message)
              }
              return next
            })
          }}
        >
          <Icon icon={Pencil} size={12} />
        </button>
      </div>

      {/* Changes Scroll Area */}
      <div className="wb-git-scroll">
        {git.error && (
          <div className="wb-git-error-banner" role="alert">
            {git.error}
          </div>
        )}

        {status && status.staged.length > 0 && (
          <div className="wb-git-section" data-testid="git-staged-section">
            <div className="wb-git-sec-head">
              <span className="wb-git-sec-title">
                {t('git.section.staged', { count: status.staged.length })}
              </span>
              <button
                type="button"
                className="wb-git-sec-action"
                data-action="git-unstage-all"
                disabled={busy}
                onClick={() => void handleUnstage([])}
              >
                {t('git.action.unstageAll')}
              </button>
            </div>
            <div className="wb-git-sec-body">
              {git.viewMode === 'tree'
                ? renderTreeNodes(stagedTree, true)
                : status.staged.map((f) => renderFileRow(f, true, 0))}
            </div>
          </div>
        )}

        {workingFiles.length > 0 && (
          <div className="wb-git-section" data-testid="git-working-section">
            <div className="wb-git-sec-head">
              <span className="wb-git-sec-title">
                {t('git.section.working', { count: workingFiles.length })}
              </span>
              <span className="wb-git-sec-actions">
                <button
                  type="button"
                  className="wb-git-iconbtn"
                  data-action="git-discard-all"
                  title={t('git.action.discardAll')}
                  aria-label={t('git.action.discardAll')}
                  disabled={busy}
                  onClick={() => void handleDiscard([])}
                >
                  <Icon icon={Undo2} size={12} />
                </button>
                <button
                  type="button"
                  className="wb-git-sec-action"
                  data-action="git-stage-all"
                  disabled={busy}
                  onClick={() => void handleStage([])}
                >
                  {t('git.action.stageAll')}
                </button>
              </span>
            </div>
            <div className="wb-git-sec-body">
              {git.viewMode === 'tree'
                ? renderTreeNodes(workingTree, false)
                : workingFiles.map((f) => renderFileRow(f, false, 0))}
            </div>
          </div>
        )}

        {isClean && (
          <div className="wb-git-clean" data-testid="git-clean-state">
            <span className="wb-git-clean-icon">
              <Icon icon={CircleCheck} size={16} />
            </span>
            <div className="wb-git-clean-body">
              <div className="wb-git-clean-title">{t('git.clean.title')}</div>
              <div className="wb-git-clean-sub">{t('git.clean.sub')}</div>
            </div>
          </div>
        )}
      </div>

      {/* Compact Recent Commits Footer */}
      {status && status.recentCommits.length > 0 && (
        <div className="wb-git-commits" data-testid="git-recent-commits">
          <div className="wb-git-commits-head">
            <span>{t('git.commits.title')}</span>
            <span className="wb-git-commits-head-ref">HEAD · {branchDisplay}</span>
          </div>
          <div className="wb-git-commits-list">
            {status.recentCommits.map((c) => (
              <div key={c.sha} className="wb-git-commit-row" title={`${c.shortSha} ${c.message}`}>
                <span className="wb-git-commit-sha">{c.shortSha}</span>
                <span className="wb-git-commit-msg">{c.message}</span>
                <span className="wb-git-commit-time">{formatRelativeCommitTime(c.timestamp)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
