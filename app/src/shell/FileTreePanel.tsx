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
                {props.controller.tree.isExpanded(row.path) ? '▾' : '▸'}
              </span>
            ) : /\.pdf$/i.test(row.name) ? (
              <span className="wb-treeicon wb-treeicon-pdf" aria-hidden="true">
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none">
                  <path
                    d="M3.5 1.75h5.75L12.5 5v9.25h-9V1.75Z"
                    stroke="currentColor"
                    strokeWidth="1.2"
                    strokeLinejoin="round"
                  />
                  <path d="M9 1.75V5.25h3.5" stroke="currentColor" strokeWidth="1.2" />
                  <path d="M5.5 9.5h5M5.5 11.75h3.25" stroke="currentColor" strokeWidth="1.2" />
                </svg>
              </span>
            ) : (
              <span className="wb-treeicon wb-treeicon-md" aria-hidden="true">
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none">
                  <path
                    d="M3.5 2h9v12h-9V2Z"
                    stroke="currentColor"
                    strokeWidth="1.15"
                    strokeLinejoin="round"
                  />
                  <path d="M5.5 6h5M5.5 8.5h5M5.5 11h3" stroke="currentColor" strokeWidth="1.15" />
                </svg>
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
