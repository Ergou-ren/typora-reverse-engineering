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
import { runCommand, activeScopes } from '../commands'

export function FileTreePanel(props: { controller: WorkspaceController; manager: CardManager }) {
  const ui = useSyncExternalStore(subscribeUi, getUi)
  void ui.treeVersion // re-render trigger

  if (!ui.workspaceRoot) {
    return (
      <div className="wb-treeempty">
        <button
          className="wb-openfolder"
          onClick={() => {
            runCommand('workspace.openFolder', { editor: null, card: null }, activeScopes())
          }}
        >
          {t('cmd.workspace.openFolder')}
        </button>
      </div>
    )
  }

  const rows = props.controller.tree.rows()
  const rawFocusedPath = props.manager.focused?.path() ?? null
  const focusedPath = rawFocusedPath ? normalizePath(rawFocusedPath) : null
  const openPaths = new Set(
    props.manager.cards
      .map((c) => c.path())
      .filter((p): p is string => p !== null)
      .map((p) => normalizePath(p)),
  )

  return (
    <div className="wb-tree">
      {rows.map((row) => {
        const isFocused = !row.isDir && focusedPath === normalizePath(row.path)
        const isOpen = !row.isDir && openPaths.has(normalizePath(row.path))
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
                {props.controller.tree.isExpanded(row.path) ? '▾' : '▸'}
              </span>
            ) : (
              <span className="wb-treecaret" />
            )}
            <span className="wb-treename">{row.name}</span>
            {isOpen && <span className="wb-treedot" />}
          </div>
        )
      })}
    </div>
  )
}
