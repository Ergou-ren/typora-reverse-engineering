// Files tab of the home panel: lazy workspace tree. Single click opens via
// the card manager (step-1 replace semantics incl. the dirty prompt);
// folders expand/collapse. Open files carry a neutral gray dot; unsaved dirty
// files carry an amber dot; the focused file renders as a pure floating card.
import { t } from '../i18n'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { getUi, setUi, subscribeUi } from './uiStore'
import { classifyFileIcon, computeRelativePath } from './fileTree'
import type { WorkspaceController } from './workspaceController'
import type { CardManager } from './cardManager'
import { normalizePath } from './cardManager'
import { platform } from '../platform'
import { runCommand, activeScopes } from '../commands'
import { FileContextMenu } from './FileContextMenu'
import { copyPathToClipboard } from './copyPath'
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  Folder,
  FolderOpen,
  Icon,
  MarkdownBadgeIcon,
  Network,
  PenTool,
  Table,
} from '../ui/Icon'
import { EmptyState } from '../ui/EmptyState'

function FileTypeIcon({ name }: { name: string }) {
  const kind = classifyFileIcon(name)
  switch (kind) {
    case 'markdown':
      return (
        <span className="wb-treeicon wb-treeicon-md" data-filetype="markdown" aria-hidden="true">
          <MarkdownBadgeIcon size={14} />
        </span>
      )
    case 'table':
      return (
        <span className="wb-treeicon wb-treeicon-table" data-filetype="table" aria-hidden="true">
          <Icon icon={Table} size={14} />
        </span>
      )
    case 'drawing':
      return (
        <span
          className="wb-treeicon wb-treeicon-drawing"
          data-filetype="drawing"
          aria-hidden="true"
        >
          <Icon icon={PenTool} size={14} />
        </span>
      )
    case 'mindmap':
      return (
        <span
          className="wb-treeicon wb-treeicon-mindmap"
          data-filetype="mindmap"
          aria-hidden="true"
        >
          <Icon icon={Network} size={14} />
        </span>
      )
    case 'reader':
      return (
        <span className="wb-treeicon wb-treeicon-pdf" data-filetype="reader" aria-hidden="true">
          <Icon icon={BookOpen} size={14} />
        </span>
      )
    default:
      return (
        <span className="wb-treeicon wb-treeicon-file" data-filetype="other" aria-hidden="true">
          <Icon icon={FileText} size={14} />
        </span>
      )
  }
}

export function FileTreePanel(props: { controller: WorkspaceController; manager: CardManager }) {
  const ui = useSyncExternalStore(subscribeUi, getUi)
  void ui.treeVersion // re-render trigger
  const [, setCardTick] = useState(0)
  const [copiedPath, setCopiedPath] = useState<string | null>(null)
  const copiedTimerRef = useRef<number | null>(null)
  const [contextMenu, setContextMenu] = useState<{
    x: number
    y: number
    path: string
  } | null>(null)

  const closeContextMenu = useCallback(() => setContextMenu(null), [])

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
    }
  }, [])

  // Live-sync open & dirty status dots without touching stage or whole-doc state.
  useEffect(() => {
    const bump = () => setCardTick((n) => n + 1)
    const u1 = props.manager.onChange?.(bump)
    const u2 = props.manager.onCardEvent?.(bump)
    return () => {
      u1?.()
      u2?.()
    }
  }, [props.manager])

  const triggerQuickCopy = async (path: string) => {
    const ok = await copyPathToClipboard(path, 'absolute')
    if (!ok) return
    setCopiedPath(path)
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current)
    }
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null
      setCopiedPath(null)
    }, 1200)
  }

  if (!ui.workspaceRoot) {
    return (
      <EmptyState
        variant="panel"
        className="wb-treeempty"
        icon={FolderOpen}
        title={t('empty.files.title')}
        description={t('empty.files.desc')}
        action={{
          label: t('cmd.workspace.openFolder'),
          onClick: () =>
            runCommand('workspace.openFolder', { editor: null, card: null }, activeScopes()),
        }}
      />
    )
  }

  const rows = props.controller.tree.rows()
  if (rows.length === 0) {
    return (
      <EmptyState
        variant="panel"
        className="wb-treeempty"
        icon={FileText}
        title={t('empty.files.folderEmptyTitle')}
        description={t('empty.files.folderEmptyDesc')}
        action={{
          label: t('stage.newDocument'),
          onClick: () => runCommand('file.new', { editor: null, card: null }, activeScopes()),
        }}
      />
    )
  }

  const os = platform.os
  const rawFocusedPath = props.manager.focused?.path() ?? null
  const focusedPath = rawFocusedPath ? normalizePath(rawFocusedPath, os) : null
  const openPaths = new Set<string>()
  const dirtyPaths = new Set<string>()
  for (const card of props.manager.cards) {
    const p = card.path()
    if (!p) continue
    const norm = normalizePath(p, os)
    openPaths.add(norm)
    if (card.dirty()) dirtyPaths.add(norm)
  }

  return (
    <div className="wb-tree">
      {rows.map((row) => {
        const normRow = normalizePath(row.path, os)
        const isFocused = !row.isDir && focusedPath === normRow
        const isOpen = !row.isDir && openPaths.has(normRow)
        const isDirty = !row.isDir && dirtyPaths.has(normRow)
        const guides = row.depth > 0 ? Array.from({ length: row.depth }, (_, g) => g) : null
        return (
          <div key={row.path} className="wb-treerow-wrap">
            {guides?.map((g) => (
              <span
                key={g}
                className="wb-treeguide"
                style={{ left: 14 + g * 14 }}
                aria-hidden="true"
              />
            ))}
            <div
              className={`wb-treerow ${row.isDir ? 'is-dir' : ''} ${isFocused ? 'focused' : ''}`.trim()}
              style={{ paddingLeft: 8 + row.depth * 14 }}
              onClick={(e) => {
                if (row.isDir) {
                  void props.controller.tree
                    .toggle(row.path)
                    .then(() => setUi({ treeVersion: getUi().treeVersion + 1 }))
                } else {
                  void props.manager.open(row.path, {
                    mode: e.metaKey || e.ctrlKey ? 'replace' : 'split',
                  })
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                setContextMenu({ x: e.clientX, y: e.clientY, path: row.path })
              }}
            >
              {row.isDir ? (
                <>
                  <span className="wb-treecaret">
                    <Icon
                      icon={props.controller.tree.isExpanded(row.path) ? ChevronDown : ChevronRight}
                      size={12}
                    />
                  </span>
                  <span
                    className="wb-treeicon wb-treeicon-folder"
                    data-filetype="folder"
                    aria-hidden="true"
                  >
                    <Icon icon={Folder} size={14} />
                  </span>
                </>
              ) : (
                <FileTypeIcon name={row.name} />
              )}
              <span className="wb-treename">{row.name}</span>
              {isDirty ? (
                <span
                  className="wb-treedot wb-treedot-dirty"
                  data-status="dirty"
                  title={t('fileTree.unsaved')}
                  aria-label={t('fileTree.unsaved')}
                />
              ) : isOpen ? (
                <span
                  className="wb-treedot wb-treedot-open"
                  data-status="open"
                  title={t('fileTree.openClean')}
                  aria-label={t('fileTree.openClean')}
                />
              ) : null}
              <button
                type="button"
                className={`wb-treecopy${copiedPath === row.path ? ' is-copied' : ''}`}
                data-tree-action="copy-path"
                title={t('fileTree.copyPath')}
                aria-label={t('fileTree.copyPath')}
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  void triggerQuickCopy(row.path)
                }}
              >
                <Icon icon={copiedPath === row.path ? Check : Copy} size={13} />
              </button>
            </div>
          </div>
        )
      })}
      {contextMenu && (
        <FileContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={closeContextMenu}
          items={[
            {
              id: 'copy-path',
              label: t('fileTree.copyPath'),
              onSelect: () => {
                void copyPathToClipboard(contextMenu.path, 'absolute')
              },
            },
            {
              id: 'copy-relative-path',
              label: t('fileTree.copyRelativePath'),
              onSelect: () => {
                void copyPathToClipboard(
                  computeRelativePath(ui.workspaceRoot ?? '', contextMenu.path),
                  'relative',
                )
              },
            },
          ]}
        />
      )}
    </div>
  )
}
