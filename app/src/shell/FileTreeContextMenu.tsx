// Scheme 1 Classic Cascading File Tree Context Menu (Issue #316).
// Supports File / Folder / Empty Workspace Area contexts, cascading `New ▸`
// submenu (Markdown, Mind Map, Excalidraw, CSV, Folder), smart viewport edge
// clamping & horizontal flipping, and element-scoped keyboard navigation
// (zero global `window` `keydown` listeners).
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { registerKeyInterceptor } from '../commands/dispatcher'
import { t } from '../i18n'
import type { PlatformOS } from '../platform/types'
import {
  AntigravityBadgeIcon,
  ArrowUpRight,
  BookOpen,
  ChevronRight,
  ClipboardPaste,
  Columns2,
  Copy,
  CopyPlus,
  ExternalLink,
  FileSearch,
  Folder,
  FolderPlus,
  Icon,
  Link2,
  MarkdownBadgeIcon,
  Network,
  PenTool,
  Pencil,
  Plus,
  RotateCw,
  Sparkles,
  Table,
  Terminal,
  Trash2,
} from '../ui/Icon'
import type { AgentTarget } from './agentHandoff'
import {
  computeMenuPosition,
  computeSubmenuPosition,
  type NewEntryKind,
  type TreeClipboardEntry,
} from './fileTreeActions'

export type FileTreeContextTarget =
  | { kind: 'file'; path: string; name: string; parentDir: string; depth: number }
  | { kind: 'folder'; path: string; name: string; parentDir: string; depth: number }
  | { kind: 'root'; rootPath: string }

export type FileTreeMenuAction =
  | { type: 'new'; entryKind: NewEntryKind }
  | { type: 'open-split' }
  | { type: 'open-terminal' }
  | { type: 'rename' }
  | { type: 'copy' }
  | { type: 'duplicate' }
  | { type: 'paste' }
  | { type: 'trash' }
  | { type: 'refresh' }
  | { type: 'copy-path' }
  | { type: 'copy-relative-path' }
  | { type: 'reveal' }
  | { type: 'agent-attach'; target?: AgentTarget }
  | { type: 'agent-summarize' }
  | { type: 'agent-proofread' }

export interface FileTreeContextMenuProps {
  x: number
  y: number
  os: PlatformOS
  target: FileTreeContextTarget
  clipboard: TreeClipboardEntry | null
  onAction: (action: FileTreeMenuAction) => void
  onClose: () => void
}

type SubmenuId = 'new' | 'send-agent'

type PrimaryEntry =
  | { kind: 'separator'; id: string }
  | {
      kind: 'submenu'
      id: SubmenuId
      label: string
      icon: ReactNode
    }
  | {
      kind: 'item'
      id: string
      label: string
      icon: ReactNode
      danger?: boolean
      disabled?: boolean
      action: FileTreeMenuAction
    }

interface SubmenuEntry {
  kind: 'item' | 'separator'
  id: string
  label?: string
  ext?: string
  icon?: ReactNode
  action?: FileTreeMenuAction
}

function revealLabelForOs(os: PlatformOS): string {
  if (os === 'mac') return t('fileTree.menu.revealMac')
  if (os === 'windows') return t('fileTree.menu.revealWindows')
  return t('fileTree.menu.revealLinux')
}

export function FileTreeContextMenu({
  x,
  y,
  os,
  target,
  clipboard,
  onAction,
  onClose,
}: FileTreeContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const submenuRef = useRef<HTMLDivElement | null>(null)
  const triggerRefs = useRef<Record<SubmenuId, HTMLButtonElement | null>>({
    new: null,
    'send-agent': null,
  })

  const [openSubmenu, setOpenSubmenuState] = useState<SubmenuId | null>(null)
  const openSubmenuRef = useRef<SubmenuId | null>(null)
  const setOpenSubmenu = useCallback((next: SubmenuId | null) => {
    openSubmenuRef.current = next
    setOpenSubmenuState(next)
  }, [])
  const [activeIndex, setActiveIndex] = useState(0)
  const [subActiveIndex, setSubActiveIndex] = useState(0)

  const viewport = () => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  })

  const [menuPos, setMenuPos] = useState<{ left: number; top: number }>(() =>
    computeMenuPosition({ x, y }, { width: 214, height: 320 }, viewport()),
  )
  const [subPos, setSubPos] = useState<{ left: number; top: number }>({
    left: x + 206,
    top: y,
  })

  const primaryEntries = useMemo<PrimaryEntry[]>(() => {
    const canPaste = clipboard !== null
    const revealLabel = revealLabelForOs(os)
    if (target.kind === 'file') {
      return [
        {
          kind: 'submenu',
          id: 'new',
          label: t('fileTree.menu.new'),
          icon: <Icon icon={Plus} size={14} />,
        },
        {
          kind: 'item',
          id: 'open-split',
          label: t('fileTree.menu.openInSplit'),
          icon: <Icon icon={Columns2} size={14} />,
          action: { type: 'open-split' },
        },
        {
          kind: 'submenu',
          id: 'send-agent',
          label: t('fileTree.menu.sendToAgent'),
          icon: <Icon icon={Sparkles} size={14} />,
        },
        { kind: 'separator', id: 'sep-1' },
        {
          kind: 'item',
          id: 'rename',
          label: t('fileTree.menu.rename'),
          icon: <Icon icon={Pencil} size={14} />,
          action: { type: 'rename' },
        },
        {
          kind: 'item',
          id: 'copy',
          label: t('fileTree.menu.copy'),
          icon: <Icon icon={Copy} size={14} />,
          action: { type: 'copy' },
        },
        {
          kind: 'item',
          id: 'duplicate',
          label: t('fileTree.menu.duplicate'),
          icon: <Icon icon={CopyPlus} size={14} />,
          action: { type: 'duplicate' },
        },
        {
          kind: 'item',
          id: 'paste',
          label: t('fileTree.menu.paste'),
          icon: <Icon icon={ClipboardPaste} size={14} />,
          disabled: !canPaste,
          action: { type: 'paste' },
        },
        {
          kind: 'item',
          id: 'trash',
          label: t('fileTree.menu.moveToTrash'),
          icon: <Icon icon={Trash2} size={14} />,
          danger: true,
          action: { type: 'trash' },
        },
        { kind: 'separator', id: 'sep-2' },
        {
          kind: 'item',
          id: 'copy-path',
          label: t('fileTree.menu.copyPath'),
          icon: <Icon icon={Link2} size={14} />,
          action: { type: 'copy-path' },
        },
        {
          kind: 'item',
          id: 'copy-relative-path',
          label: t('fileTree.menu.copyRelativePath'),
          icon: <Icon icon={Terminal} size={14} />,
          action: { type: 'copy-relative-path' },
        },
        {
          kind: 'item',
          id: 'reveal',
          label: revealLabel,
          icon: <Icon icon={ExternalLink} size={14} />,
          action: { type: 'reveal' },
        },
      ]
    }
    if (target.kind === 'folder') {
      return [
        {
          kind: 'submenu',
          id: 'new',
          label: t('fileTree.menu.new'),
          icon: <Icon icon={Plus} size={14} />,
        },
        {
          kind: 'item',
          id: 'open-terminal',
          label: t('fileTree.menu.openInTerminal'),
          icon: <Icon icon={Terminal} size={14} />,
          action: { type: 'open-terminal' },
        },
        {
          kind: 'submenu',
          id: 'send-agent',
          label: t('fileTree.menu.sendToAgent'),
          icon: <Icon icon={Sparkles} size={14} />,
        },
        { kind: 'separator', id: 'sep-1' },
        {
          kind: 'item',
          id: 'rename',
          label: t('fileTree.menu.rename'),
          icon: <Icon icon={Pencil} size={14} />,
          action: { type: 'rename' },
        },
        {
          kind: 'item',
          id: 'copy',
          label: t('fileTree.menu.copy'),
          icon: <Icon icon={Copy} size={14} />,
          action: { type: 'copy' },
        },
        {
          kind: 'item',
          id: 'duplicate',
          label: t('fileTree.menu.duplicate'),
          icon: <Icon icon={CopyPlus} size={14} />,
          action: { type: 'duplicate' },
        },
        {
          kind: 'item',
          id: 'paste',
          label: t('fileTree.menu.pasteIntoFolder'),
          icon: <Icon icon={ClipboardPaste} size={14} />,
          disabled: !canPaste,
          action: { type: 'paste' },
        },
        {
          kind: 'item',
          id: 'trash',
          label: t('fileTree.menu.moveToTrash'),
          icon: <Icon icon={Trash2} size={14} />,
          danger: true,
          action: { type: 'trash' },
        },
        { kind: 'separator', id: 'sep-2' },
        {
          kind: 'item',
          id: 'copy-path',
          label: t('fileTree.menu.copyPath'),
          icon: <Icon icon={Link2} size={14} />,
          action: { type: 'copy-path' },
        },
        {
          kind: 'item',
          id: 'copy-relative-path',
          label: t('fileTree.menu.copyRelativePath'),
          icon: <Icon icon={Terminal} size={14} />,
          action: { type: 'copy-relative-path' },
        },
        {
          kind: 'item',
          id: 'reveal',
          label: revealLabel,
          icon: <Icon icon={ExternalLink} size={14} />,
          action: { type: 'reveal' },
        },
      ]
    }
    return [
      {
        kind: 'submenu',
        id: 'new',
        label: t('fileTree.menu.new'),
        icon: <Icon icon={Plus} size={14} />,
      },
      {
        kind: 'item',
        id: 'paste',
        label: t('fileTree.menu.pasteIntoRoot'),
        icon: <Icon icon={ClipboardPaste} size={14} />,
        disabled: !canPaste,
        action: { type: 'paste' },
      },
      { kind: 'separator', id: 'sep-1' },
      {
        kind: 'item',
        id: 'refresh',
        label: t('fileTree.menu.refreshTree'),
        icon: <Icon icon={RotateCw} size={14} />,
        action: { type: 'refresh' },
      },
      {
        kind: 'item',
        id: 'open-terminal',
        label: t('fileTree.menu.openTerminalInRoot'),
        icon: <Icon icon={Terminal} size={14} />,
        action: { type: 'open-terminal' },
      },
      { kind: 'separator', id: 'sep-2' },
      {
        kind: 'item',
        id: 'copy-path',
        label: t('fileTree.menu.copyRootPath'),
        icon: <Icon icon={Link2} size={14} />,
        action: { type: 'copy-path' },
      },
      {
        kind: 'item',
        id: 'reveal',
        label: revealLabel,
        icon: <Icon icon={ExternalLink} size={14} />,
        action: { type: 'reveal' },
      },
    ]
  }, [clipboard, os, target.kind])

  const newSubmenuEntries = useMemo<SubmenuEntry[]>(
    () => [
      {
        kind: 'item',
        id: 'new-markdown',
        label: t('fileTree.menu.newMarkdown'),
        ext: '.md',
        icon: (
          <span className="wb-ftmenu-typeicon wb-treeicon-md" aria-hidden="true">
            <MarkdownBadgeIcon size={14} />
          </span>
        ),
        action: { type: 'new', entryKind: 'markdown' },
      },
      {
        kind: 'item',
        id: 'new-mindmap',
        label: t('fileTree.menu.newMindmap'),
        ext: '.mindmap',
        icon: (
          <span className="wb-ftmenu-typeicon wb-treeicon-mindmap" aria-hidden="true">
            <Icon icon={Network} size={14} />
          </span>
        ),
        action: { type: 'new', entryKind: 'mindmap' },
      },
      {
        kind: 'item',
        id: 'new-excalidraw',
        label: t('fileTree.menu.newExcalidraw'),
        ext: '.excalidraw',
        icon: (
          <span className="wb-ftmenu-typeicon wb-treeicon-drawing" aria-hidden="true">
            <Icon icon={PenTool} size={14} />
          </span>
        ),
        action: { type: 'new', entryKind: 'excalidraw' },
      },
      {
        kind: 'item',
        id: 'new-csv',
        label: t('fileTree.menu.newCsv'),
        ext: '.csv',
        icon: (
          <span className="wb-ftmenu-typeicon wb-treeicon-table" aria-hidden="true">
            <Icon icon={Table} size={14} />
          </span>
        ),
        action: { type: 'new', entryKind: 'csv' },
      },
      { kind: 'separator', id: 'sub-sep-1' },
      {
        kind: 'item',
        id: 'new-folder',
        label: t('fileTree.menu.newFolder'),
        icon: (
          <span className="wb-ftmenu-typeicon wb-treeicon-folder" aria-hidden="true">
            <Icon icon={FolderPlus} size={14} />
          </span>
        ),
        action: { type: 'new', entryKind: 'folder' },
      },
    ],
    [],
  )

  const agentSubmenuEntries = useMemo<SubmenuEntry[]>(() => {
    if (target.kind === 'folder') {
      return [
        {
          kind: 'item',
          id: 'agent-attach-dir',
          label: t('fileTree.menu.agentAttachDir'),
          icon: <Icon icon={Folder} size={14} />,
          action: { type: 'agent-attach' },
        },
        { kind: 'separator', id: 'agent-sub-sep' },
        {
          kind: 'item',
          id: 'agent-target-antigravity',
          label: t('agent.menu.targetAntigravity'),
          icon: <AntigravityBadgeIcon size={14} />,
          action: { type: 'agent-attach', target: 'antigravity' },
        },
        {
          kind: 'item',
          id: 'agent-target-codex',
          label: t('agent.menu.targetCodex'),
          icon: <Icon icon={Sparkles} size={14} />,
          action: { type: 'agent-attach', target: 'codex' },
        },
      ]
    }
    return [
      {
        kind: 'item',
        id: 'agent-attach',
        label: t('agent.menu.attachToComposer'),
        icon: <Icon icon={ArrowUpRight} size={14} />,
        action: { type: 'agent-attach' },
      },
      {
        kind: 'item',
        id: 'agent-summarize',
        label: t('agent.menu.summarizeFile'),
        icon: <Icon icon={BookOpen} size={14} />,
        action: { type: 'agent-summarize' },
      },
      {
        kind: 'item',
        id: 'agent-proofread',
        label: t('agent.menu.proofreadFile'),
        icon: <Icon icon={FileSearch} size={14} />,
        action: { type: 'agent-proofread' },
      },
      { kind: 'separator', id: 'agent-sub-sep' },
      {
        kind: 'item',
        id: 'agent-target-antigravity',
        label: t('agent.menu.targetAntigravity'),
        icon: <AntigravityBadgeIcon size={14} />,
        action: { type: 'agent-attach', target: 'antigravity' },
      },
      {
        kind: 'item',
        id: 'agent-target-codex',
        label: t('agent.menu.targetCodex'),
        icon: <Icon icon={Sparkles} size={14} />,
        action: { type: 'agent-attach', target: 'codex' },
      },
    ]
  }, [target.kind])

  const submenuEntries = openSubmenu === 'send-agent' ? agentSubmenuEntries : newSubmenuEntries

  const actionablePrimary = useMemo(
    () =>
      primaryEntries
        .map((entry, idx) => ({ entry, idx }))
        .filter(
          ({ entry }) => entry.kind !== 'separator' && !(entry.kind === 'item' && entry.disabled),
        ),
    [primaryEntries],
  )
  const actionableSub = useMemo(
    () =>
      submenuEntries
        .map((entry, idx) => ({ entry, idx }))
        .filter(({ entry }) => entry.kind === 'item'),
    [submenuEntries],
  )

  // Focus menu on mount & refine clamped position from measured rect.
  useEffect(() => {
    menuRef.current?.focus({ preventScroll: true })
    const raf = requestAnimationFrame(() => {
      const rect = menuRef.current?.getBoundingClientRect()
      if (!rect || rect.width === 0 || rect.height === 0) return
      setMenuPos(
        computeMenuPosition({ x, y }, { width: rect.width, height: rect.height }, viewport()),
      )
    })
    return () => cancelAnimationFrame(raf)
  }, [x, y])

  // Position cascading submenu beside the active submenu trigger (flipping left near right edge).
  useEffect(() => {
    if (!openSubmenu) return
    const raf = requestAnimationFrame(() => {
      const triggerRect = triggerRefs.current[openSubmenu]?.getBoundingClientRect()
      const subRect = submenuRef.current?.getBoundingClientRect()
      if (!triggerRect) return
      const size =
        subRect && subRect.width > 0 && subRect.height > 0
          ? { width: subRect.width, height: subRect.height }
          : { width: 220, height: 196 }
      const next = computeSubmenuPosition(triggerRect, size, viewport())
      setSubPos({ left: next.left, top: next.top })
    })
    return () => cancelAnimationFrame(raf)
  }, [openSubmenu, menuPos])

  // Dismiss on outside pointerdown, window blur, sidebar scroll, or ADR 0002 Escape.
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const node = e.target as Node | null
      if (node && (menuRef.current?.contains(node) || submenuRef.current?.contains(node))) {
        return
      }
      onClose()
    }
    const onWindowBlur = () => onClose()
    const onScroll = (e: Event) => {
      const node = e.target as Node | null
      if (node && (menuRef.current?.contains(node) || submenuRef.current?.contains(node))) {
        return
      }
      onClose()
    }
    const unregEsc = registerKeyInterceptor((ev) => {
      if (ev.key !== 'Escape') return false
      if (openSubmenuRef.current) {
        setOpenSubmenu(null)
        menuRef.current?.focus({ preventScroll: true })
      } else {
        onClose()
      }
      return true
    })
    document.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('blur', onWindowBlur)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      unregEsc()
      document.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('blur', onWindowBlur)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [onClose, setOpenSubmenu])

  const openSubmenuAndPosition = (id: SubmenuId) => {
    const triggerRect = triggerRefs.current[id]?.getBoundingClientRect()
    if (triggerRect) {
      const next = computeSubmenuPosition(triggerRect, { width: 220, height: 196 }, viewport())
      setSubPos({ left: next.left, top: next.top })
    }
    setSubActiveIndex(0)
    setOpenSubmenu(id)
  }

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (openSubmenu) {
        setOpenSubmenu(null)
        menuRef.current?.focus({ preventScroll: true })
      } else {
        onClose()
      }
      return
    }

    if (openSubmenu) {
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        e.stopPropagation()
        setOpenSubmenu(null)
        menuRef.current?.focus({ preventScroll: true })
        return
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        e.stopPropagation()
        const delta = e.key === 'ArrowDown' ? 1 : -1
        setSubActiveIndex((prev) => (prev + delta + actionableSub.length) % actionableSub.length)
        return
      }
      if (e.key === 'Home') {
        e.preventDefault()
        e.stopPropagation()
        setSubActiveIndex(0)
        return
      }
      if (e.key === 'End') {
        e.preventDefault()
        e.stopPropagation()
        setSubActiveIndex(Math.max(0, actionableSub.length - 1))
        return
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        e.stopPropagation()
        const chosen = actionableSub[subActiveIndex]?.entry
        if (chosen?.action) {
          onAction(chosen.action)
        }
        return
      }
      return
    }

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      const delta = e.key === 'ArrowDown' ? 1 : -1
      setActiveIndex((prev) => (prev + delta + actionablePrimary.length) % actionablePrimary.length)
      return
    }
    if (e.key === 'Home') {
      e.preventDefault()
      e.stopPropagation()
      setActiveIndex(0)
      return
    }
    if (e.key === 'End') {
      e.preventDefault()
      e.stopPropagation()
      setActiveIndex(Math.max(0, actionablePrimary.length - 1))
      return
    }

    const current = actionablePrimary[activeIndex]?.entry
    if (!current) return

    if (e.key === 'ArrowRight' && current.kind === 'submenu') {
      e.preventDefault()
      e.stopPropagation()
      openSubmenuAndPosition(current.id)
      return
    }

    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      if (current.kind === 'submenu') {
        openSubmenuAndPosition(current.id)
      } else if (current.kind === 'item' && !current.disabled) {
        onAction(current.action)
      }
    }
  }

  const portalTarget = typeof document !== 'undefined' ? document.body : null
  if (!portalTarget) return null

  const activePrimaryEntry = actionablePrimary[activeIndex]?.entry ?? null

  return createPortal(
    <div
      className="wb-ftmenu-layer"
      data-testid="filetree-context-menu-layer"
      onKeyDown={handleKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        ref={menuRef}
        className="wb-ftmenu"
        role="menu"
        aria-label={t('fileTree.menu.ariaLabel')}
        data-testid="filetree-context-menu"
        data-context-kind={target.kind}
        tabIndex={-1}
        style={{ left: `${menuPos.left}px`, top: `${menuPos.top}px` }}
      >
        {primaryEntries.map((entry) => {
          if (entry.kind === 'separator') {
            return <div key={entry.id} className="wb-ftmenu-sep" role="separator" />
          }
          if (entry.kind === 'submenu') {
            const isThisOpen = openSubmenu === entry.id
            const isActive = (activePrimaryEntry?.id === entry.id && !openSubmenu) || isThisOpen
            const actionablePos = actionablePrimary.findIndex((a) => a.entry.id === entry.id)
            return (
              <button
                key={entry.id}
                ref={(el) => {
                  triggerRefs.current[entry.id] = el
                }}
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={isThisOpen}
                data-menu-action={`${entry.id}-submenu`}
                className={`wb-ftmenu-item wb-ftmenu-item-sub${isActive ? ' is-active' : ''}`}
                onMouseEnter={() => {
                  if (actionablePos >= 0) setActiveIndex(actionablePos)
                  openSubmenuAndPosition(entry.id)
                }}
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  if (isThisOpen) setOpenSubmenu(null)
                  else openSubmenuAndPosition(entry.id)
                }}
              >
                <span className="wb-ftmenu-icon" aria-hidden="true">
                  {entry.icon}
                </span>
                <span className="wb-ftmenu-label">{entry.label}</span>
                <span className="wb-ftmenu-caret" aria-hidden="true">
                  <Icon icon={ChevronRight} size={12} />
                </span>
              </button>
            )
          }
          const isActive = !entry.disabled && activePrimaryEntry?.id === entry.id && !openSubmenu
          const actionablePos = actionablePrimary.findIndex((a) => a.entry.id === entry.id)
          return (
            <button
              key={entry.id}
              type="button"
              role="menuitem"
              disabled={entry.disabled}
              data-menu-action={entry.id}
              className={[
                'wb-ftmenu-item',
                isActive ? ' is-active' : '',
                entry.danger ? ' is-danger' : '',
                entry.disabled ? ' is-disabled' : '',
              ].join('')}
              onMouseEnter={() => {
                setOpenSubmenu(null)
                if (actionablePos >= 0) setActiveIndex(actionablePos)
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

      {openSubmenu && (
        <div
          ref={submenuRef}
          className="wb-ftmenu wb-ftmenu-sub"
          role="menu"
          aria-label={
            openSubmenu === 'send-agent' ? t('fileTree.menu.sendToAgent') : t('fileTree.menu.new')
          }
          data-testid="filetree-context-submenu"
          data-submenu-kind={openSubmenu}
          style={{ left: `${subPos.left}px`, top: `${subPos.top}px` }}
        >
          {submenuEntries.map((sub) => {
            if (sub.kind === 'separator') {
              return <div key={sub.id} className="wb-ftmenu-sep" role="separator" />
            }
            const subPosIdx = actionableSub.findIndex((a) => a.entry.id === sub.id)
            const isSubActive = subPosIdx === subActiveIndex
            return (
              <button
                key={sub.id}
                type="button"
                role="menuitem"
                data-menu-action={sub.id}
                className={`wb-ftmenu-item${isSubActive ? ' is-active' : ''}`}
                onMouseEnter={() => {
                  if (subPosIdx >= 0) setSubActiveIndex(subPosIdx)
                }}
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  if (sub.action) onAction(sub.action)
                }}
              >
                <span className="wb-ftmenu-icon" aria-hidden="true">
                  {sub.icon}
                </span>
                <span className="wb-ftmenu-label">{sub.label}</span>
                {sub.ext && <span className="wb-ftmenu-ext">{sub.ext}</span>}
              </button>
            )
          })}
        </div>
      )}
    </div>,
    portalTarget,
  )
}
