// Icon rail + side panel per workbench-ui-design §3/§6.1–6.2. Only the Home
// panel exists in v0.3 step 2 — search/sessions/bookmarks land later.
import { useSyncExternalStore } from 'react'
import { getUi, setUi, subscribeUi } from './uiStore'
import type { WorkspaceController } from './workspaceController'
import type { CardManager } from './cardManager'
import { FileTreePanel } from './FileTreePanel'
import { OutlinePanel } from './OutlinePanel'
import { SearchPanel } from './search/SearchPanel'

export function Sidebar(props: { controller: WorkspaceController; manager: CardManager }) {
  const ui = useSyncExternalStore(subscribeUi, getUi)
  const rootName = ui.workspaceRoot ? (ui.workspaceRoot.split('/').pop() ?? ui.workspaceRoot) : null

  return (
    <>
      <div className="wb-iconrail">
        <button
          className={`wb-railbtn ${ui.sidebarOpen && ui.sidebarPanel === 'home' ? 'active' : ''}`}
          title="Home"
          onClick={() =>
            ui.sidebarPanel === 'home'
              ? setUi({ sidebarOpen: !ui.sidebarOpen })
              : setUi({ sidebarPanel: 'home', sidebarOpen: true })
          }
        >
          ⌂
        </button>
        <button
          className={`wb-railbtn ${ui.sidebarOpen && ui.sidebarPanel === 'search' ? 'active' : ''}`}
          title="Search"
          onClick={() =>
            ui.sidebarPanel === 'search'
              ? setUi({ sidebarOpen: !ui.sidebarOpen })
              : setUi({ sidebarPanel: 'search', sidebarOpen: true })
          }
        >
          ⌕
        </button>
      </div>
      <div className={`wb-sidebar ${ui.sidebarOpen ? '' : 'collapsed'}`}>
        <div className="wb-sidebar-inner">
          {ui.sidebarPanel === 'search' ? (
            <div className="wb-panelbody">
              <SearchPanel manager={props.manager} />
            </div>
          ) : (
            <>
              <div className="wb-hometabs">
                <button
                  className={ui.homeTab === 'files' ? 'active' : ''}
                  onClick={() => setUi({ homeTab: 'files' })}
                >
                  文件
                </button>
                <button
                  className={ui.homeTab === 'outline' ? 'active' : ''}
                  onClick={() => setUi({ homeTab: 'outline' })}
                >
                  大纲
                </button>
              </div>
              <div className="wb-panelbody">
                {ui.homeTab === 'files' ? (
                  <FileTreePanel controller={props.controller} manager={props.manager} />
                ) : (
                  <OutlinePanel manager={props.manager} />
                )}
              </div>
              <div className="wb-panelbottom">
                <span className="wb-wsname" title={ui.workspaceRoot ?? undefined}>
                  {rootName ?? 'No folder'}
                </span>
                <button
                  className="wb-newdoc"
                  title="New Markdown Document"
                  onClick={() => void props.manager.openUntitled('', { prompt: true })}
                >
                  +
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  )
}
