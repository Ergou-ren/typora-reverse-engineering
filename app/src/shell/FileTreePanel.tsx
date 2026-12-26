// Files tab of the home panel: lazy workspace tree. Single click opens via
// the card manager (step-1 replace semantics incl. the dirty prompt);
// folders expand/collapse. Open files carry a dot; the focused file is
// highlighted.
import { t } from '../i18n'
import { useSyncExternalStore } from 'react'
import { getUi, setUi, subscribeUi } from './uiStore'
import type { WorkspaceController } from './workspaceController'
import type { CardManager } from './cardManager'
import { normalizePath } from './cardManager'
import { platform } from '../platform'
import { runCommand, activeScopes } from '../commands'
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  FileText,
  FolderOpen,
  Icon,
  Network,
  PenTool,
} from '../ui/Icon'
import { EmptyState } from '../ui/EmptyState'

export function FileTreePanel(props: { controller: WorkspaceController; manager: CardManager }) {
  const ui = useSyncExternalStore(subscribeUi, getUi)
  void ui.treeVersion // re-render trigger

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
  const openPaths = new Set(
    props.manager.cards
      .map((c) => c.path())
      .filter((p): p is string => p !== null)
      .map((p) => normalizePath(p, os)),
  )

  return (
    <div className="wb-tree">
      {rows.map((row) => {
        const normRow = normalizePath(row.path, os)
        const isFocused = !row.isDir && focusedPath === normRow
        const isOpen = !row.isDir && openPaths.has(normRow)
        return (
          <div
            key={row.path}
            className={`wb-treerow ${isFocused ? 'focused' : ''}`}
            style={{ paddingLeft: 10 + row.depth * 14 }}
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
          >
            {row.isDir ? (
              <span className="wb-treecaret">
                <Icon
                  icon={props.controller.tree.isExpanded(row.path) ? ChevronDown : ChevronRight}
                  size={13}
                />
              </span>
            ) : /\.(pdf|epub)$/i.test(row.name) ? (
              <span className="wb-treeicon wb-treeicon-pdf" aria-hidden="true">
                <Icon icon={BookOpen} size={13} />
              </span>
            ) : /\.excalidraw$/i.test(row.name) ? (
              <span className="wb-treeicon wb-treeicon-drawing" aria-hidden="true">
                <Icon icon={PenTool} size={13} />
              </span>
            ) : /\.mindmap$/i.test(row.name) ? (
              <span className="wb-treeicon wb-treeicon-mindmap" aria-hidden="true">
                <Icon icon={Network} size={13} />
              </span>
            ) : (
              <span className="wb-treeicon wb-treeicon-md" aria-hidden="true">
                <Icon icon={FileText} size={13} />
              </span>
            )}
            <span className="wb-treename">{row.name}</span>
            {isOpen && <span className="wb-treedot" />}
          </div>
        )
      })}
    </div>
  )
}
