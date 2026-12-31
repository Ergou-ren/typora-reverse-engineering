// Scheme 1 Pure-Paper Git Sidebar Context Menu (Issue #330).
// Aligns 100% with PR #317 FileTreeContextMenu `.wb-ftmenu` visual tokens,
// Portal mounting, viewport auto-flipping & clamping, and element-scoped
// keyboard navigation (zero global `window` `keydown` listeners).
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { t } from '../i18n'
import type { GitCommitSummary, GitFileStatus, PlatformOS } from '../platform/types'
import {
  ChevronsDownUp,
  ChevronsUpDown,
  Columns2,
  Copy,
  ExternalLink,
  EyeOff,
  FileDiff,
  FileText,
  FolderSearch,
  Icon,
  Link2,
  MessageSquare,
  Minus,
  Plus,
  Sparkles,
  Terminal,
  Trash2,
  Undo2,
} from '../ui/Icon'
import type { GitViewMode } from './gitStore'
import {
  computeGitMenuPosition,
  partitionWorkingFiles,
  type GitTreeFolderNode,
} from './gitTreeModel'

export type GitContextTarget =
  | { kind: 'file'; file: GitFileStatus; staged: boolean }
  | { kind: 'folder'; node: GitTreeFolderNode; staged: boolean; files: GitFileStatus[] }
  | {
      kind: 'section'
      staged: boolean
      viewMode: GitViewMode
      hasFolders: boolean
      trackedCount: number
    }
  | { kind: 'commit'; commit: GitCommitSummary; index: number; canUndo: boolean }

export type GitContextAction =
  | { type: 'open-diff' }
  | { type: 'open-file' }
  | { type: 'open-split' }
  | { type: 'review-diff-agent' }
  | { type: 'stage' }
  | { type: 'unstage' }
  | { type: 'discard' }
  | { type: 'trash' }
  | { type: 'gitignore' }
  | { type: 'reveal-tree' }
  | { type: 'reveal-os' }
  | { type: 'copy-rel' }
  | { type: 'copy-abs' }
  | { type: 'stage-folder' }
  | { type: 'unstage-folder' }
  | { type: 'discard-folder' }
  | { type: 'gitignore-folder' }
  | { type: 'stage-all' }
  | { type: 'unstage-all' }
  | { type: 'discard-all' }
  | { type: 'collapse-all' }
  | { type: 'expand-all' }
  | { type: 'copy-short-sha' }
  | { type: 'copy-full-sha' }
  | { type: 'copy-commit-msg' }
  | { type: 'undo-last-commit' }

export interface GitContextMenuProps {
  x: number
  y: number
  os: PlatformOS
  target: GitContextTarget
  busy?: boolean
  onAction: (action: GitContextAction) => void
  onClose: () => void
}

type MenuEntry =
  | { kind: 'separator'; id: string }
  | {
      kind: 'item'
      id: string
      label: string
      icon: ReactNode
      danger?: boolean
      disabled?: boolean
      title?: string
      action: GitContextAction
    }

function revealLabelForOs(os: PlatformOS): string {
  if (os === 'mac') return t('fileTree.menu.revealMac')
  if (os === 'windows') return t('fileTree.menu.revealWindows')
  return t('fileTree.menu.revealLinux')
}

export function GitContextMenu({
  x,
  y,
  os,
  target,
  busy = false,
  onAction,
  onClose,
}: GitContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const activeIndexRef = useRef(0)

  const updateActiveIndex = (next: number) => {
    activeIndexRef.current = next
    setActiveIndex(next)
  }

  const viewport = () => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  })

  const [menuPos, setMenuPos] = useState<{ left: number; top: number }>(() => {
    const pos = computeGitMenuPosition({ x, y }, { width: 244, height: 280 }, viewport())
    return { left: pos.left, top: pos.top }
  })

  const entries = useMemo<MenuEntry[]>(() => {
    const revealLabel = revealLabelForOs(os)

    if (target.kind === 'file') {
      const isDeleted = target.file.code === 'D'
      const isUntracked = !target.staged && target.file.code === 'U'
      const deletedHint = isDeleted ? t('git.menu.deletedDisabledHint') : undefined

      const gitOps: MenuEntry[] = target.staged
        ? [
            {
              kind: 'item',
              id: 'unstage',
              label: t('git.menu.unstage'),
              icon: <Icon icon={Minus} size={14} />,
              disabled: busy,
              action: { type: 'unstage' },
            },
          ]
        : [
            {
              kind: 'item',
              id: 'stage',
              label: t('git.menu.stage'),
              icon: <Icon icon={Plus} size={14} />,
              disabled: busy,
              action: { type: 'stage' },
            },
            isUntracked
              ? {
                  kind: 'item',
                  id: 'trash',
                  label: t('fileTree.menu.moveToTrash'),
                  icon: <Icon icon={Trash2} size={14} />,
                  danger: true,
                  disabled: busy,
                  action: { type: 'trash' },
                }
              : {
                  kind: 'item',
                  id: 'discard',
                  label: t('git.action.discard'),
                  icon: <Icon icon={Undo2} size={14} />,
                  danger: true,
                  disabled: busy,
                  action: { type: 'discard' },
                },
          ]

      return [
        {
          kind: 'item',
          id: 'open-diff',
          label: t('git.menu.openDiff'),
          icon: <Icon icon={FileDiff} size={14} />,
          action: { type: 'open-diff' },
        },
        {
          kind: 'item',
          id: 'open-file',
          label: t('git.menu.openFile'),
          icon: <Icon icon={FileText} size={14} />,
          disabled: isDeleted,
          title: deletedHint,
          action: { type: 'open-file' },
        },
        {
          kind: 'item',
          id: 'open-split',
          label: t('git.menu.openInSplit'),
          icon: <Icon icon={Columns2} size={14} />,
          disabled: isDeleted,
          title: deletedHint,
          action: { type: 'open-split' },
        },
        {
          kind: 'item',
          id: 'review-diff-agent',
          label: t('git.menu.reviewWithAgent'),
          icon: <Icon icon={Sparkles} size={14} />,
          disabled: busy,
          action: { type: 'review-diff-agent' },
        },
        { kind: 'separator', id: 'sep-1' },
        ...gitOps,
        {
          kind: 'item',
          id: 'gitignore',
          label: t('git.menu.addToGitignore'),
          icon: <Icon icon={EyeOff} size={14} />,
          disabled: busy,
          action: { type: 'gitignore' },
        },
        { kind: 'separator', id: 'sep-2' },
        {
          kind: 'item',
          id: 'reveal-tree',
          label: t('git.menu.revealInFileTree'),
          icon: <Icon icon={FolderSearch} size={14} />,
          disabled: isDeleted,
          title: deletedHint,
          action: { type: 'reveal-tree' },
        },
        {
          kind: 'item',
          id: 'reveal-os',
          label: revealLabel,
          icon: <Icon icon={ExternalLink} size={14} />,
          disabled: isDeleted,
          title: deletedHint,
          action: { type: 'reveal-os' },
        },
        {
          kind: 'item',
          id: 'copy-rel',
          label: t('fileTree.menu.copyRelativePath'),
          icon: <Icon icon={Terminal} size={14} />,
          action: { type: 'copy-rel' },
        },
        {
          kind: 'item',
          id: 'copy-abs',
          label: t('git.menu.copyAbsolutePath'),
          icon: <Icon icon={Link2} size={14} />,
          action: { type: 'copy-abs' },
        },
      ]
    }

    if (target.kind === 'folder') {
      const { tracked } = partitionWorkingFiles(target.files)
      const noTrackedToDiscard = !target.staged && tracked.length === 0
      const ops: MenuEntry[] = target.staged
        ? [
            {
              kind: 'item',
              id: 'unstage-folder',
              label: t('git.menu.unstageFolder'),
              icon: <Icon icon={Minus} size={14} />,
              disabled: busy,
              action: { type: 'unstage-folder' },
            },
          ]
        : [
            {
              kind: 'item',
              id: 'stage-folder',
              label: t('git.menu.stageFolder'),
              icon: <Icon icon={Plus} size={14} />,
              disabled: busy,
              action: { type: 'stage-folder' },
            },
            {
              kind: 'item',
              id: 'discard-folder',
              label: t('git.menu.discardFolder'),
              icon: <Icon icon={Undo2} size={14} />,
              danger: true,
              disabled: busy || noTrackedToDiscard,
              title: noTrackedToDiscard ? t('git.menu.untrackedProtectedHint') : undefined,
              action: { type: 'discard-folder' },
            },
          ]

      return [
        ...ops,
        {
          kind: 'item',
          id: 'gitignore-folder',
          label: t('git.menu.addToGitignore'),
          icon: <Icon icon={EyeOff} size={14} />,
          disabled: busy,
          action: { type: 'gitignore-folder' },
        },
        { kind: 'separator', id: 'sep-1' },
        {
          kind: 'item',
          id: 'reveal-os',
          label: revealLabel,
          icon: <Icon icon={ExternalLink} size={14} />,
          action: { type: 'reveal-os' },
        },
        {
          kind: 'item',
          id: 'copy-rel',
          label: t('fileTree.menu.copyRelativePath'),
          icon: <Icon icon={Terminal} size={14} />,
          action: { type: 'copy-rel' },
        },
        {
          kind: 'item',
          id: 'copy-abs',
          label: t('git.menu.copyAbsolutePath'),
          icon: <Icon icon={Link2} size={14} />,
          action: { type: 'copy-abs' },
        },
      ]
    }

    if (target.kind === 'section') {
      const noTrackedToDiscard = !target.staged && target.trackedCount === 0
      const baseOps: MenuEntry[] = target.staged
        ? [
            {
              kind: 'item',
              id: 'unstage-all',
              label: t('git.menu.unstageAll'),
              icon: <Icon icon={Minus} size={14} />,
              disabled: busy,
              action: { type: 'unstage-all' },
            },
          ]
        : [
            {
              kind: 'item',
              id: 'stage-all',
              label: t('git.menu.stageAll'),
              icon: <Icon icon={Plus} size={14} />,
              disabled: busy,
              action: { type: 'stage-all' },
            },
            {
              kind: 'item',
              id: 'discard-all',
              label: t('git.action.discardAll'),
              icon: <Icon icon={Undo2} size={14} />,
              danger: true,
              disabled: busy || noTrackedToDiscard,
              title: noTrackedToDiscard ? t('git.menu.untrackedProtectedHint') : undefined,
              action: { type: 'discard-all' },
            },
          ]

      if (target.viewMode === 'tree') {
        return [
          ...baseOps,
          { kind: 'separator', id: 'sep-tree' },
          {
            kind: 'item',
            id: 'collapse-all',
            label: t('git.menu.collapseAllDirs'),
            icon: <Icon icon={ChevronsDownUp} size={14} />,
            disabled: !target.hasFolders,
            action: { type: 'collapse-all' },
          },
          {
            kind: 'item',
            id: 'expand-all',
            label: t('git.menu.expandAllDirs'),
            icon: <Icon icon={ChevronsUpDown} size={14} />,
            disabled: !target.hasFolders,
            action: { type: 'expand-all' },
          },
        ]
      }
      return baseOps
    }

    // Recent commit row
    const commitItems: MenuEntry[] = [
      {
        kind: 'item',
        id: 'copy-short-sha',
        label: t('git.menu.copyShortSha'),
        icon: <Icon icon={Copy} size={14} />,
        action: { type: 'copy-short-sha' },
      },
      {
        kind: 'item',
        id: 'copy-full-sha',
        label: t('git.menu.copyFullSha'),
        icon: <Icon icon={Copy} size={14} />,
        action: { type: 'copy-full-sha' },
      },
      {
        kind: 'item',
        id: 'copy-commit-msg',
        label: t('git.menu.copyCommitMessage'),
        icon: <Icon icon={MessageSquare} size={14} />,
        action: { type: 'copy-commit-msg' },
      },
    ]

    if (target.canUndo) {
      commitItems.push(
        { kind: 'separator', id: 'sep-undo' },
        {
          kind: 'item',
          id: 'undo-last-commit',
          label: t('git.menu.undoLastCommit'),
          icon: <Icon icon={Undo2} size={14} />,
          danger: true,
          disabled: busy,
          action: { type: 'undo-last-commit' },
        },
      )
    }
    return commitItems
  }, [busy, os, target])

  const actionable = useMemo(
    () =>
      entries
        .map((entry, idx) => ({ entry, idx }))
        .filter(({ entry }) => entry.kind === 'item' && !entry.disabled),
    [entries],
  )

  // Focus menu on mount & refine position from measured bounding rect (flip + clamp).
  useEffect(() => {
    menuRef.current?.focus({ preventScroll: true })
    const raf = requestAnimationFrame(() => {
      const rect = menuRef.current?.getBoundingClientRect()
      if (!rect || rect.width === 0 || rect.height === 0) return
      const next = computeGitMenuPosition(
        { x, y },
        { width: rect.width, height: rect.height },
        viewport(),
      )
      setMenuPos({ left: next.left, top: next.top })
    })
    return () => cancelAnimationFrame(raf)
  }, [x, y])

  // Dismiss on outside mousedown, window blur, or external scroll (zero window keydown).
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const node = e.target as Node | null
      if (node && menuRef.current?.contains(node)) return
      onClose()
    }
    const onWindowBlur = () => onClose()
    const onScroll = (e: Event) => {
      const node = e.target as Node | null
      if (node && menuRef.current?.contains(node)) return
      onClose()
    }
    document.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('blur', onWindowBlur)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('blur', onWindowBlur)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [onClose])

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
      return
    }
    if (actionable.length === 0) return

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      const delta = e.key === 'ArrowDown' ? 1 : -1
      const next = (activeIndexRef.current + delta + actionable.length) % actionable.length
      updateActiveIndex(next)
      return
    }
    if (e.key === 'Home') {
      e.preventDefault()
      e.stopPropagation()
      updateActiveIndex(0)
      return
    }
    if (e.key === 'End') {
      e.preventDefault()
      e.stopPropagation()
      updateActiveIndex(actionable.length - 1)
      return
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      const chosen = actionable[activeIndexRef.current]?.entry
      if (chosen && chosen.kind === 'item' && !chosen.disabled) {
        onAction(chosen.action)
      }
    }
  }

  const portalTarget = typeof document !== 'undefined' ? document.body : null
  if (!portalTarget) return null

  const activeEntry = actionable[activeIndex]?.entry ?? null

  return createPortal(
    <div
      className="wb-ftmenu-layer"
      data-testid="git-context-menu-layer"
      onKeyDown={handleKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        ref={menuRef}
        className="wb-ftmenu wb-ctx-menu wb-git-ctx-menu"
        role="menu"
        aria-label={t('git.menu.ariaLabel')}
        data-testid="git-context-menu"
        data-context-kind={target.kind}
        tabIndex={-1}
        style={{ left: `${menuPos.left}px`, top: `${menuPos.top}px` }}
      >
        {entries.map((entry) => {
          if (entry.kind === 'separator') {
            return <div key={entry.id} className="wb-ftmenu-sep" role="separator" />
          }
          const actionablePos = actionable.findIndex((a) => a.entry.id === entry.id)
          const isActive = !entry.disabled && activeEntry?.id === entry.id
          return (
            <button
              key={entry.id}
              type="button"
              role="menuitem"
              disabled={entry.disabled}
              title={entry.title}
              data-menu-action={entry.id}
              className={[
                'wb-ftmenu-item',
                isActive ? ' is-active' : '',
                entry.danger ? ' is-danger' : '',
                entry.disabled ? ' is-disabled' : '',
              ].join('')}
              onMouseEnter={() => {
                if (actionablePos >= 0) updateActiveIndex(actionablePos)
              }}
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                if (!entry.disabled) onAction(entry.action)
              }}
            >
              <span className="wb-ftmenu-icon" aria-hidden="true">
                {entry.icon}
              </span>
              <span className="wb-ftmenu-label">{entry.label}</span>
            </button>
          )
        })}
      </div>
    </div>,
    portalTarget,
  )
}
