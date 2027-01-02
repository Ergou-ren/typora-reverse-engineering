// Git Sidebar Panel — Scheme 3 v2 (Tree/List toggle + Icon Branch Pill +
// Style 1 Soft C1 Commit Bar + Empty State C) (ADR 0023, Issue #318).

import '../modules/git/styles.css'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { t } from '../i18n'
import { platform } from '../platform'
import type {
  GitBranchInfo,
  GitCommitFileEntry,
  GitFileStatus,
  GitLogEntry,
  GitStashEntry,
  Platform,
} from '../platform/types'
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
  Sparkles,
  Table,
  TriangleAlert,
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
  requestRevealInFileTree,
  setUi,
  subscribeUi,
} from './uiStore'
import {
  getGitState,
  refreshGitStatus,
  setGitBusyAction,
  setGitCommitDraft,
  setGitCommitDraftRequestActive,
  setGitPanelTab,
  setGitViewMode,
  subscribeGit,
  type GitPanelTab,
} from './gitStore'
import { requestAgentCommitMessage, requestAgentReviewFileDiff } from './gitAgentHandoff'
import {
  ancestorDirsForRelPath,
  buildGitFileTree,
  collectAllFolderPaths,
  collectFolderFiles,
  formatRelativeCommitTime,
  joinRepoPath,
  partitionWorkingFiles,
  splitGitRelPath,
  type GitTreeNode,
} from './gitTreeModel'
import { GitContextMenu, type GitContextAction, type GitContextTarget } from './GitContextMenu'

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

  const commitMsg = git.commitDraft
  const [amend, setAmend] = useState(false)
  const [generatingCommit, setGeneratingCommit] = useState(false)
  const [branchMenuOpen, setBranchMenuOpen] = useState(false)
  const [branches, setBranches] = useState<GitBranchInfo[]>([])
  const [creatingBranch, setCreatingBranch] = useState(false)
  const [newBranchName, setNewBranchName] = useState('')
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({})
  const [selectedRowKey, setSelectedRowKey] = useState<string | null>(null)
  // Phase 2: History & Stashes state
  const [historyCommits, setHistoryCommits] = useState<GitLogEntry[]>([])
  const [historyHasMore, setHistoryHasMore] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [expandedCommitSha, setExpandedCommitSha] = useState<string | null>(null)
  const [commitFilesMap, setCommitFilesMap] = useState<Record<string, GitCommitFileEntry[]>>({})
  const [loadingCommitSha, setLoadingCommitSha] = useState<string | null>(null)
  const [stashes, setStashes] = useState<GitStashEntry[]>([])
  const [stashesLoading, setStashesLoading] = useState(false)
  const [stashMsg, setStashMsg] = useState('')
  const [stashIncludeUntracked, setStashIncludeUntracked] = useState(false)
  const stashComposingRef = useRef(false)
  const [contextMenu, setContextMenu] = useState<{
    seq: number
    x: number
    y: number
    target: GitContextTarget
  } | null>(null)
  const contextMenuSeqRef = useRef(0)
  const openMenuAt = (x: number, y: number, target: GitContextTarget) => {
    contextMenuSeqRef.current += 1
    setContextMenu({ seq: contextMenuSeqRef.current, x, y, target })
  }
  const composingRef = useRef(false)
  const branchComposingRef = useRef(false)
  const commitInputRef = useRef<HTMLInputElement | null>(null)
  const lastHandledFocusSeqRef = useRef(0)
  const popoverRef = useRef<HTMLDivElement | null>(null)

  // Focus & select the Commit input whenever Agent fills a generated commit message.
  useEffect(() => {
    if (git.commitFocusSeq > lastHandledFocusSeqRef.current) {
      lastHandledFocusSeqRef.current = git.commitFocusSeq
      commitInputRef.current?.focus()
      commitInputRef.current?.select()
    }
  }, [git.commitFocusSeq])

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
  const conflictedFiles = useMemo<GitFileStatus[]>(() => status?.conflicted ?? [], [status])
  const workingFiles = useMemo<GitFileStatus[]>(
    () => (status ? [...status.unstaged, ...status.untracked] : []),
    [status],
  )
  const stagedTree = useMemo(() => (status ? buildGitFileTree(status.staged) : []), [status])
  const workingTree = useMemo(() => buildGitFileTree(workingFiles), [workingFiles])

  const busy = git.busyAction !== null

  const HISTORY_PAGE_SIZE = 30

  const loadHistoryPage = useCallback(
    async (skip: number, append: boolean) => {
      if (!root) return
      setHistoryLoading(true)
      try {
        const res = await plat.gitLog(root, skip, HISTORY_PAGE_SIZE)
        setHistoryCommits((prev) => (append ? [...prev, ...res.commits] : res.commits))
        setHistoryHasMore(res.hasMore)
      } catch (err) {
        notifyError(err instanceof Error ? err.message : String(err))
      } finally {
        setHistoryLoading(false)
      }
    },
    [root, plat],
  )

  const loadStashes = useCallback(async () => {
    if (!root) return
    setStashesLoading(true)
    try {
      const list = await plat.gitStashList(root)
      setStashes(list)
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    } finally {
      setStashesLoading(false)
    }
  }, [root, plat])

  useEffect(() => {
    if (!root || !status?.isRepo) return
    if (git.activeTab === 'history') {
      let cancelled = false
      void plat
        .gitLog(root, 0, HISTORY_PAGE_SIZE)
        .then((res) => {
          if (cancelled) return
          setHistoryCommits(res.commits)
          setHistoryHasMore(res.hasMore)
          setHistoryLoading(false)
        })
        .catch((err) => {
          if (cancelled) return
          setHistoryLoading(false)
          notifyError(err instanceof Error ? err.message : String(err))
        })
      return () => {
        cancelled = true
      }
    }
    if (git.activeTab === 'stashes') {
      let cancelled = false
      void plat
        .gitStashList(root)
        .then((list) => {
          if (cancelled) return
          setStashes(list)
          setStashesLoading(false)
        })
        .catch((err) => {
          if (cancelled) return
          setStashesLoading(false)
          notifyError(err instanceof Error ? err.message : String(err))
        })
      return () => {
        cancelled = true
      }
    }
  }, [root, status?.isRepo, git.activeTab, git.revision, plat])

  const openDiff = (relPath: string, staged: boolean) => {
    if (!root) return
    setSelectedRowKey(`${staged ? 'staged' : 'working'}:${relPath}`)
    void manager.openKind('git-diff', {
      path: null,
      gitDiffTarget: { workspaceRoot: root, relPath, staged },
    })
  }

  const openCommitFileDiff = (commit: GitLogEntry, relPath: string) => {
    if (!root) return
    void manager.openKind('git-diff', {
      path: null,
      gitDiffTarget: {
        workspaceRoot: root,
        relPath,
        staged: false,
        commitSha: commit.sha,
        commitTitle: commit.title,
      },
    })
  }

  const handleToggleHistoryCommit = async (commit: GitLogEntry) => {
    if (!root) return
    if (expandedCommitSha === commit.sha) {
      setExpandedCommitSha(null)
      return
    }
    setExpandedCommitSha(commit.sha)
    if (commitFilesMap[commit.sha]) return
    setLoadingCommitSha(commit.sha)
    try {
      const res = await plat.gitCommitDiff(root, commit.sha)
      setCommitFilesMap((prev) => ({ ...prev, [commit.sha]: res.files }))
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoadingCommitSha((cur) => (cur === commit.sha ? null : cur))
    }
  }

  const handleStashSave = async () => {
    if (!root || busy) return
    setGitBusyAction('stash-save')
    try {
      const entry = await plat.gitStashSave(root, stashMsg.trim() || null, stashIncludeUntracked)
      setStashMsg('')
      await refreshGitStatus(root, plat)
      await controller.refreshTree()
      await loadStashes()
      notifySuccess(t('git.toast.stashSaved', { sha: entry.shortSha }))
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    } finally {
      setGitBusyAction(null)
    }
  }

  const handleStashApply = async (entry: GitStashEntry) => {
    if (!root || busy) return
    setGitBusyAction('stash-apply')
    try {
      await plat.gitStashApply(root, entry.index)
      await refreshGitStatus(root, plat)
      await controller.refreshTree()
      notifySuccess(t('git.toast.stashApplied', { index: entry.index }))
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    } finally {
      setGitBusyAction(null)
    }
  }

  const handleStashPop = async (entry: GitStashEntry) => {
    if (!root || busy) return
    setGitBusyAction('stash-pop')
    try {
      await plat.gitStashPop(root, entry.index)
      await refreshGitStatus(root, plat)
      await controller.refreshTree()
      await loadStashes()
      notifySuccess(t('git.toast.stashPopped', { index: entry.index }))
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    } finally {
      setGitBusyAction(null)
    }
  }

  const handleStashDrop = async (entry: GitStashEntry) => {
    if (!root || busy) return
    const confirmed = await openConfirmDialog({
      title: t('git.stash.dropConfirmTitle'),
      message: t('git.stash.dropConfirmMessage', {
        index: entry.index,
        message: entry.message,
      }),
      confirmLabel: t('git.stash.dropConfirmAction'),
      cancelLabel: t('dialog.cancel'),
      tone: 'danger',
    })
    if (!confirmed) return
    setGitBusyAction('stash-drop')
    try {
      await plat.gitStashDrop(root, entry.index)
      await loadStashes()
      notifyInfo(t('git.toast.stashDropped', { index: entry.index }))
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    } finally {
      setGitBusyAction(null)
    }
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
    if (isAll) {
      await handleDiscardBulk(workingFiles, null)
      return
    }
    const confirmed = await openConfirmDialog({
      title: t('git.discard.confirmTitle'),
      message: t('git.discard.confirmFileMessage', { path: paths[0] }),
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

  const handleDiscardBulk = async (files: GitFileStatus[], folderLabel: string | null) => {
    if (!root || busy) return
    const { tracked, untracked } = partitionWorkingFiles(files)
    if (tracked.length === 0) return
    const message = folderLabel
      ? untracked.length > 0
        ? t('git.discard.confirmFolderWithUntracked', {
            folder: folderLabel,
            count: tracked.length,
            untrackedCount: untracked.length,
          })
        : t('git.discard.confirmFolderMessage', {
            folder: folderLabel,
            count: tracked.length,
          })
      : untracked.length > 0
        ? t('git.discard.confirmAllWithUntracked', {
            count: tracked.length,
            untrackedCount: untracked.length,
          })
        : t('git.discard.confirmAllMessage', { count: tracked.length })

    const confirmed = await openConfirmDialog({
      title: t('git.discard.confirmTitle'),
      message,
      confirmLabel: t('git.discard.confirmAction'),
      tone: 'danger',
    })
    if (!confirmed) return
    setGitBusyAction('discard')
    try {
      await plat.gitDiscard(
        root,
        tracked.map((f) => f.path),
      )
      await refreshGitStatus(root, plat)
      await controller.refreshTree()
      notifyInfo(t('git.toast.discarded'))
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    } finally {
      setGitBusyAction(null)
    }
  }

  const handleTrashUntracked = async (file: GitFileStatus) => {
    if (!root || busy) return
    const absPath = joinRepoPath(root, file.path, plat.os)
    const { name } = splitGitRelPath(file.path)
    const affected = manager.findCardsAffectedByPath?.(absPath, false) ?? []
    const dirtyCount = affected.filter((c) => c.dirty()).length
    const message =
      dirtyCount > 0
        ? t('fileTree.trashConfirm.messageDirty', { name, count: dirtyCount })
        : t('fileTree.trashConfirm.messageFile', { name })

    const confirmed = await openConfirmDialog({
      title: t('fileTree.trashConfirm.title'),
      message,
      confirmLabel: t('fileTree.menu.moveToTrash'),
      cancelLabel: t('dialog.cancel'),
      tone: 'danger',
    })
    if (!confirmed) return
    setGitBusyAction('trash')
    try {
      await plat.trashEntry(absPath)
      manager.closeCardsForTrashedPath?.(absPath, false)
      await refreshGitStatus(root, plat)
      await controller.refreshTree()
      notifySuccess(t('fileTree.toast.trashed', { name }))
    } catch (err) {
      notifyError(
        t('fileTree.error.trashFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      )
    } finally {
      setGitBusyAction(null)
    }
  }

  const handleGitignoreAppend = async (pattern: string) => {
    if (!root || busy) return
    setGitBusyAction('gitignore')
    try {
      const res = await plat.gitIgnoreAppend(root, pattern)
      await refreshGitStatus(root, plat)
      await controller.refreshTree()
      if (res.added) {
        notifySuccess(t('git.toast.gitignoreAdded', { pattern: res.pattern }))
      } else {
        notifyInfo(t('git.toast.gitignoreAlreadyExists', { pattern: res.pattern }))
      }
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    } finally {
      setGitBusyAction(null)
    }
  }

  const handleUndoLastCommit = async (shortSha: string, message: string) => {
    if (!root || busy) return
    const confirmed = await openConfirmDialog({
      title: t('git.undoCommit.confirmTitle'),
      message: t('git.undoCommit.confirmMessage', { sha: shortSha, message }),
      confirmLabel: t('git.undoCommit.confirmAction'),
      cancelLabel: t('dialog.cancel'),
      tone: 'danger',
    })
    if (!confirmed) return
    setGitBusyAction('undo-commit')
    try {
      const res = await plat.gitUndoLastCommit(root)
      await refreshGitStatus(root, plat)
      notifySuccess(t('git.toast.commitUndone', { sha: res.undoneShortSha }))
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    } finally {
      setGitBusyAction(null)
    }
  }

  const copyToClipboard = async (text: string, successToast: string) => {
    let ok = false
    try {
      ok = await plat.writeClipboardText(text)
    } catch {
      ok = false
    }
    if (ok) notifyInfo(successToast)
    else notifyError(t('fileTree.copyPathFailed'))
  }

  const handleRevealInFileTree = async (relPath: string) => {
    if (!root) return
    const absPath = joinRepoPath(root, relPath, plat.os)
    if (controller.tree.rows().length === 0) {
      await controller.tree.refreshDir(root)
    }
    const ancestors = ancestorDirsForRelPath(root, relPath, plat.os)
    for (const dir of ancestors) {
      await controller.tree.expand(dir)
    }
    setUi({ treeVersion: getUi().treeVersion + 1 })
    requestRevealInFileTree(absPath)
  }

  const handleRevealInOs = async (absPath: string) => {
    try {
      await plat.revealInFileManager(absPath)
    } catch (err) {
      notifyError(
        t('fileTree.error.revealFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      )
    }
  }

  const setSectionDirsCollapsed = (staged: boolean, collapsed: boolean) => {
    const section = staged ? 'staged' : 'working'
    const paths = collectAllFolderPaths(staged ? stagedTree : workingTree)
    if (paths.length === 0) return
    setCollapsedDirs((prev) => {
      const next = { ...prev }
      for (const p of paths) next[`${section}:${p}`] = collapsed
      return next
    })
  }

  const handleContextMenuAction = async (action: GitContextAction) => {
    const current = contextMenu
    setContextMenu(null)
    if (!current || !root) return
    const { target } = current

    switch (action.type) {
      case 'open-diff': {
        if (target.kind === 'file') openDiff(target.file.path, target.staged)
        return
      }
      case 'open-file': {
        if (target.kind === 'file' && target.file.code !== 'D') {
          void manager.open(joinRepoPath(root, target.file.path, plat.os))
        }
        return
      }
      case 'open-split': {
        if (target.kind === 'file' && target.file.code !== 'D') {
          void manager.open(joinRepoPath(root, target.file.path, plat.os), { mode: 'split' })
        }
        return
      }
      case 'review-diff-agent': {
        if (target.kind === 'file') {
          await requestAgentReviewFileDiff({
            workspaceRoot: root,
            relPath: target.file.path,
            staged: target.staged,
            plat,
          })
        }
        return
      }
      case 'stage': {
        if (target.kind === 'file') await handleStage([target.file.path])
        return
      }
      case 'unstage': {
        if (target.kind === 'file') await handleUnstage([target.file.path])
        return
      }
      case 'discard': {
        if (target.kind === 'file') await handleDiscard([target.file.path])
        return
      }
      case 'trash': {
        if (target.kind === 'file') await handleTrashUntracked(target.file)
        return
      }
      case 'gitignore': {
        if (target.kind === 'file') await handleGitignoreAppend(target.file.path)
        return
      }
      case 'reveal-tree': {
        if (target.kind === 'file' && target.file.code !== 'D') {
          await handleRevealInFileTree(target.file.path)
        }
        return
      }
      case 'reveal-os': {
        if (target.kind === 'file' && target.file.code !== 'D') {
          await handleRevealInOs(joinRepoPath(root, target.file.path, plat.os))
        } else if (target.kind === 'folder') {
          await handleRevealInOs(joinRepoPath(root, target.node.path, plat.os))
        }
        return
      }
      case 'copy-rel': {
        if (target.kind === 'file') {
          await copyToClipboard(target.file.path, t('fileTree.copiedRelativePath'))
        } else if (target.kind === 'folder') {
          await copyToClipboard(target.node.path, t('fileTree.copiedRelativePath'))
        }
        return
      }
      case 'copy-abs': {
        if (target.kind === 'file') {
          await copyToClipboard(
            joinRepoPath(root, target.file.path, plat.os),
            t('fileTree.copiedPath'),
          )
        } else if (target.kind === 'folder') {
          await copyToClipboard(
            joinRepoPath(root, target.node.path, plat.os),
            t('fileTree.copiedPath'),
          )
        }
        return
      }
      case 'stage-folder': {
        if (target.kind === 'folder') {
          await handleStage(target.files.map((f) => f.path))
        }
        return
      }
      case 'unstage-folder': {
        if (target.kind === 'folder') {
          await handleUnstage(target.files.map((f) => f.path))
        }
        return
      }
      case 'discard-folder': {
        if (target.kind === 'folder') {
          await handleDiscardBulk(target.files, target.node.path)
        }
        return
      }
      case 'gitignore-folder': {
        if (target.kind === 'folder') {
          await handleGitignoreAppend(`${target.node.path}/`)
        }
        return
      }
      case 'stage-all': {
        await handleStage([])
        return
      }
      case 'unstage-all': {
        await handleUnstage([])
        return
      }
      case 'discard-all': {
        await handleDiscardBulk(workingFiles, null)
        return
      }
      case 'collapse-all': {
        if (target.kind === 'section') setSectionDirsCollapsed(target.staged, true)
        return
      }
      case 'expand-all': {
        if (target.kind === 'section') setSectionDirsCollapsed(target.staged, false)
        return
      }
      case 'copy-short-sha': {
        if (target.kind === 'commit') {
          await copyToClipboard(target.commit.shortSha, t('git.toast.copiedShortSha'))
        }
        return
      }
      case 'copy-full-sha': {
        if (target.kind === 'commit') {
          await copyToClipboard(target.commit.sha, t('git.toast.copiedFullSha'))
        }
        return
      }
      case 'copy-commit-msg': {
        if (target.kind === 'commit') {
          await copyToClipboard(target.commit.message, t('git.toast.copiedCommitMessage'))
        }
        return
      }
      case 'undo-last-commit': {
        if (target.kind === 'commit' && target.canUndo) {
          await handleUndoLastCommit(target.commit.shortSha, target.commit.message)
        }
        return
      }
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
      setGitCommitDraft('')
      setGitCommitDraftRequestActive(false)
      setAmend(false)
      await refreshGitStatus(root, plat)
      notifySuccess(t('git.toast.committed', { sha: created.shortSha }))
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    } finally {
      setGitBusyAction(null)
    }
  }

  const handleGenerateCommitMessage = async () => {
    if (!root || busy || generatingCommit || !status || isClean) return
    setGeneratingCommit(true)
    try {
      await requestAgentCommitMessage({
        workspaceRoot: root,
        status,
        plat,
      })
    } catch (err) {
      notifyError(err instanceof Error ? err.message : String(err))
    } finally {
      setGeneratingCommit(false)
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
    const isContextTarget =
      contextMenu?.target.kind === 'file' &&
      contextMenu.target.staged === staged &&
      contextMenu.target.file.path === file.path
    return (
      <div
        key={rowKey}
        className={`wb-git-row${isSelected ? ' is-selected' : ''}${isContextTarget ? ' is-context-target' : ''}`}
        data-git-row={file.path}
        data-git-section={staged ? 'staged' : 'working'}
        data-git-code={file.code}
        style={{ paddingLeft: `${10 + depth * 14}px` }}
        title={file.path}
        onClick={() => openDiff(file.path, staged)}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          openMenuAt(e.clientX, e.clientY, { kind: 'file', file, staged })
        }}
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
      const isContextTarget =
        contextMenu?.target.kind === 'folder' &&
        contextMenu.target.staged === staged &&
        contextMenu.target.node.path === node.path
      return (
        <div key={`${section}:dir:${node.path}`} className="wb-git-folder-group">
          <div
            className={`wb-git-folder-row${isContextTarget ? ' is-context-target' : ''}`}
            data-git-folder={node.label}
            data-git-folder-path={node.path}
            data-git-section={section}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            onClick={() => toggleDir(section, node.path)}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              openMenuAt(e.clientX, e.clientY, {
                kind: 'folder',
                node,
                staged,
                files: collectFolderFiles(node),
              })
            }}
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
  const isClean = Boolean(
    status &&
    conflictedFiles.length === 0 &&
    status.staged.length === 0 &&
    workingFiles.length === 0,
  )
  const canCommit =
    !busy &&
    commitMsg.trim().length > 0 &&
    Boolean(status && (amend ? status.recentCommits.length > 0 : status.staged.length > 0))
  const activeTab: GitPanelTab = git.activeTab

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
            onClick={() => {
              void refreshGitStatus(root, plat)
              if (activeTab === 'history') void loadHistoryPage(0, false)
              else if (activeTab === 'stashes') void loadStashes()
            }}
          >
            <Icon icon={RotateCw} size={13} />
          </button>
        </div>
      </div>

      {/* Compact Pure-Paper 3-View Switcher (Changes / History / Stashes, Issue #359) */}
      <div
        className="wb-git-tabs"
        role="tablist"
        aria-label={t('git.tabs.aria')}
        data-testid="git-panel-tabs"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'changes'}
          className={`wb-git-tab${activeTab === 'changes' ? ' is-active' : ''}`}
          data-git-tab="changes"
          onClick={() => setGitPanelTab('changes')}
        >
          <span>{t('git.tabs.changes')}</span>
          {git.totalChanges > 0 && <span className="wb-git-tab-count">{git.totalChanges}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'history'}
          className={`wb-git-tab${activeTab === 'history' ? ' is-active' : ''}`}
          data-git-tab="history"
          onClick={() => setGitPanelTab('history')}
        >
          <span>{t('git.tabs.history')}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'stashes'}
          className={`wb-git-tab${activeTab === 'stashes' ? ' is-active' : ''}`}
          data-git-tab="stashes"
          onClick={() => setGitPanelTab('stashes')}
        >
          <span>{t('git.tabs.stashes')}</span>
          {stashes.length > 0 && <span className="wb-git-tab-count">{stashes.length}</span>}
        </button>
      </div>

      {activeTab === 'changes' && (
        <>
          {/* Style 1 Commit Bar: input + Soft C1 "✦ 生成提交信息" + Soft C1 "✓ 提交" + hairline Amend */}
          <div className="wb-git-commitbar" data-testid="git-commit-bar">
            <input
              ref={commitInputRef}
              type="text"
              className="wb-git-commit-input"
              data-testid="git-commit-input"
              placeholder={amend ? t('git.commit.amendPlaceholder') : t('git.commit.placeholder')}
              aria-label={t('git.commit.aria')}
              value={commitMsg}
              onChange={(e) => setGitCommitDraft(e.target.value)}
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
            <div className="wb-git-commit-actions">
              <button
                type="button"
                className="wb-git-gen-btn"
                data-action="git-generate-commit-msg"
                disabled={busy || generatingCommit || !status || isClean}
                title={
                  !status || isClean
                    ? t('git.agent.generateCommitEmptyTooltip')
                    : t('git.agent.generateCommitTooltip')
                }
                onClick={() => void handleGenerateCommitMessage()}
              >
                <Icon icon={Sparkles} size={11} />
                <span>{t('git.agent.generateCommitBtn')}</span>
              </button>
              <div className="wb-git-commit-submit-group">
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
                        setGitCommitDraft(status.recentCommits[0].message)
                      }
                      return next
                    })
                  }}
                >
                  <Icon icon={Pencil} size={12} />
                </button>
              </div>
            </div>
          </div>

          {/* Changes Scroll Area */}
          <div className="wb-git-scroll">
            {git.error && (
              <div className="wb-git-error-banner" role="alert">
                {git.error}
              </div>
            )}

            {conflictedFiles.length > 0 && (
              <div className="wb-git-section is-conflict" data-testid="git-conflicted-section">
                <div className="wb-git-sec-head is-conflict" data-git-section-head="conflicted">
                  <span className="wb-git-sec-title wb-git-conflict-title">
                    <Icon icon={TriangleAlert} size={12} />
                    <span>{t('git.section.conflicted', { count: conflictedFiles.length })}</span>
                  </span>
                </div>
                <div className="wb-git-sec-body">
                  {conflictedFiles.map((file) => {
                    const { name, dirHint } = splitGitRelPath(file.path)
                    return (
                      <div
                        key={`conflict:${file.path}`}
                        className="wb-git-row"
                        data-git-row={file.path}
                        data-git-section="conflicted"
                        data-git-code="C"
                        title={`${file.path} — ${t('git.conflict.openHint')}`}
                        onClick={() => {
                          void manager.open(joinRepoPath(root, file.path, plat.os))
                        }}
                      >
                        <GitFileIcon name={name} />
                        <span className="wb-git-row-name">{name}</span>
                        {dirHint && <span className="wb-git-row-dir">{dirHint}</span>}
                        <span className="wb-git-row-actions">
                          <button
                            type="button"
                            className="wb-git-iconbtn"
                            data-git-action="mark-resolved"
                            title={t('git.conflict.markResolved')}
                            aria-label={t('git.conflict.markResolved')}
                            disabled={busy}
                            onClick={(e) => {
                              e.stopPropagation()
                              void handleStage([file.path])
                            }}
                          >
                            <Icon icon={Check} size={12} />
                          </button>
                        </span>
                        <span className="wb-git-code is-c">C</span>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {status && status.staged.length > 0 && (
              <div className="wb-git-section" data-testid="git-staged-section">
                <div
                  className={`wb-git-sec-head${
                    contextMenu?.target.kind === 'section' && contextMenu.target.staged
                      ? ' is-context-target'
                      : ''
                  }`}
                  data-git-section-head="staged"
                  onContextMenu={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    openMenuAt(e.clientX, e.clientY, {
                      kind: 'section',
                      staged: true,
                      viewMode: git.viewMode,
                      hasFolders: collectAllFolderPaths(stagedTree).length > 0,
                      trackedCount: status.staged.length,
                    })
                  }}
                >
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
                <div
                  className={`wb-git-sec-head${
                    contextMenu?.target.kind === 'section' && !contextMenu.target.staged
                      ? ' is-context-target'
                      : ''
                  }`}
                  data-git-section-head="working"
                  onContextMenu={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    openMenuAt(e.clientX, e.clientY, {
                      kind: 'section',
                      staged: false,
                      viewMode: git.viewMode,
                      hasFolders: collectAllFolderPaths(workingTree).length > 0,
                      trackedCount: status?.unstaged.length ?? 0,
                    })
                  }}
                >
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
                {status.recentCommits.map((c, idx) => {
                  const isContextTarget =
                    contextMenu?.target.kind === 'commit' && contextMenu.target.commit.sha === c.sha
                  return (
                    <div
                      key={c.sha}
                      className={`wb-git-commit-row${isContextTarget ? ' is-context-target' : ''}`}
                      data-git-commit-sha={c.sha}
                      data-git-commit-index={idx}
                      title={`${c.shortSha} ${c.message}`}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        openMenuAt(e.clientX, e.clientY, {
                          kind: 'commit',
                          commit: c,
                          index: idx,
                          canUndo: idx === 0 && !status.detached,
                        })
                      }}
                    >
                      <span className="wb-git-commit-sha">{c.shortSha}</span>
                      <span className="wb-git-commit-msg">{c.message}</span>
                      <span className="wb-git-commit-time">
                        {formatRelativeCommitTime(c.timestamp)}
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </>
      )}

      {activeTab === 'history' && (
        <div className="wb-git-scroll" data-testid="git-history-view">
          {historyLoading && historyCommits.length === 0 ? (
            <div className="wb-git-subview-state">{t('git.history.loading')}</div>
          ) : historyCommits.length === 0 ? (
            <div className="wb-git-subview-state" data-testid="git-history-empty">
              {t('git.history.empty')}
            </div>
          ) : (
            <div className="wb-git-history-list">
              {historyCommits.map((commit) => {
                const expanded = expandedCommitSha === commit.sha
                const files = commitFilesMap[commit.sha]
                const isLoadingFiles = loadingCommitSha === commit.sha
                return (
                  <div
                    key={commit.sha}
                    className="wb-git-history-item"
                    data-git-history-sha={commit.sha}
                  >
                    <button
                      type="button"
                      className={`wb-git-history-head${expanded ? ' is-expanded' : ''}`}
                      aria-expanded={expanded}
                      onClick={() => void handleToggleHistoryCommit(commit)}
                    >
                      <span className="wb-git-history-top">
                        <Icon
                          icon={expanded ? ChevronDown : ChevronRight}
                          size={12}
                          className="wb-git-chev"
                        />
                        <span className="wb-git-history-title">{commit.title}</span>
                      </span>
                      <span className="wb-git-history-meta">
                        <span className="wb-git-history-sha">{commit.shortSha}</span>
                        <span>{commit.author}</span>
                        <span>{formatRelativeCommitTime(commit.timestamp)}</span>
                        <span>{t('git.history.filesChanged', { count: commit.filesChanged })}</span>
                      </span>
                    </button>
                    {expanded && (
                      <div className="wb-git-history-files">
                        {isLoadingFiles && !files ? (
                          <div className="wb-git-subview-state">
                            {t('git.history.loadingFiles')}
                          </div>
                        ) : !files || files.length === 0 ? (
                          <div className="wb-git-subview-state">{t('git.history.noFiles')}</div>
                        ) : (
                          files.map((file) => (
                            <button
                              key={file.path}
                              type="button"
                              className="wb-git-history-file"
                              data-git-history-file={file.path}
                              title={file.path}
                              onClick={() => openCommitFileDiff(commit, file.path)}
                            >
                              <span className={`wb-git-code is-${file.code.toLowerCase()}`}>
                                {file.code}
                              </span>
                              <span className="wb-git-history-file-path">{file.path}</span>
                              <span className="wb-git-history-file-stats">
                                <span className="wb-gitdiff-stat-add">+{file.added}</span>
                                <span className="wb-gitdiff-stat-del">−{file.deleted}</span>
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                )
              })}

              {historyHasMore && (
                <button
                  type="button"
                  className="wb-git-history-more"
                  data-action="git-history-load-more"
                  disabled={historyLoading}
                  onClick={() => void loadHistoryPage(historyCommits.length, true)}
                >
                  {t('git.history.loadMore')}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {activeTab === 'stashes' && (
        <>
          <div className="wb-git-stash-bar" data-testid="git-stash-bar">
            <input
              type="text"
              className="wb-git-commit-input"
              data-testid="git-stash-input"
              placeholder={t('git.stash.placeholder')}
              value={stashMsg}
              onChange={(e) => setStashMsg(e.target.value)}
              onCompositionStart={() => {
                stashComposingRef.current = true
              }}
              onCompositionEnd={() => {
                stashComposingRef.current = false
              }}
              onKeyDown={(e) => {
                if (stashComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
                  return
                }
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void handleStashSave()
                }
              }}
            />
            <div className="wb-git-stash-bar-row">
              <label className="wb-git-stash-check">
                <input
                  type="checkbox"
                  data-testid="git-stash-untracked"
                  checked={stashIncludeUntracked}
                  onChange={(e) => setStashIncludeUntracked(e.target.checked)}
                />
                <span>{t('git.stash.includeUntracked')}</span>
              </label>
              <button
                type="button"
                className="wb-git-commit-btn"
                data-action="git-stash-save"
                disabled={busy}
                onClick={() => void handleStashSave()}
              >
                <Icon icon={Plus} size={12} />
                <span>{t('git.stash.save')}</span>
              </button>
            </div>
          </div>

          <div className="wb-git-scroll" data-testid="git-stashes-view">
            {stashesLoading && stashes.length === 0 ? (
              <div className="wb-git-subview-state">{t('git.stash.loading')}</div>
            ) : stashes.length === 0 ? (
              <div className="wb-git-subview-state" data-testid="git-stashes-empty">
                <div>{t('git.stash.empty')}</div>
                <div className="wb-git-subview-sub">{t('git.stash.emptySub')}</div>
              </div>
            ) : (
              <div className="wb-git-stash-list" data-testid="git-stash-list">
                {stashes.map((entry) => (
                  <div
                    key={`${entry.index}:${entry.sha}`}
                    className="wb-git-stash-card"
                    data-git-stash-index={entry.index}
                  >
                    <div className="wb-git-stash-head">
                      <span className="wb-git-stash-ref">{`stash@{${entry.index}}`}</span>
                      <span className="wb-git-stash-sha">{entry.shortSha}</span>
                    </div>
                    <div className="wb-git-stash-msg">{entry.message}</div>
                    <div className="wb-git-stash-actions">
                      <button
                        type="button"
                        className="wb-gitdiff-hunk-btn is-soft"
                        data-action="git-stash-apply"
                        data-stash-index={entry.index}
                        disabled={busy}
                        onClick={() => void handleStashApply(entry)}
                      >
                        {t('git.stash.apply')}
                      </button>
                      <button
                        type="button"
                        className="wb-gitdiff-hunk-btn"
                        data-action="git-stash-pop"
                        data-stash-index={entry.index}
                        disabled={busy}
                        onClick={() => void handleStashPop(entry)}
                      >
                        {t('git.stash.pop')}
                      </button>
                      <button
                        type="button"
                        className="wb-gitdiff-hunk-btn is-danger"
                        data-action="git-stash-drop"
                        data-stash-index={entry.index}
                        disabled={busy}
                        onClick={() => void handleStashDrop(entry)}
                      >
                        {t('git.stash.drop')}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {contextMenu && (
        <GitContextMenu
          key={contextMenu.seq}
          x={contextMenu.x}
          y={contextMenu.y}
          os={plat.os}
          target={contextMenu.target}
          busy={busy}
          onAction={(a) => void handleContextMenuAction(a)}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  )
}
