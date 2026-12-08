// Icon rail + side panel per workbench-ui-design §3/§6.1–6.2. Only the Home
// panel exists in v0.3 step 2 — search/sessions/bookmarks land later.
import { t } from '../i18n'
import { useSyncExternalStore } from 'react'
import { getUi, setUi, subscribeUi } from './uiStore'
import type { WorkspaceController } from './workspaceController'
import type { CardManager } from './cardManager'
import { FileTreePanel } from './FileTreePanel'
import { OutlinePanel } from './OutlinePanel'
import { AnnotationsPanel } from './AnnotationsPanel'
import { SearchPanel } from './search/SearchPanel'

export function Sidebar(props: { controller: WorkspaceController; manager: CardManager }) {
  const ui = useSyncExternalStore(subscribeUi, getUi)
  const rootName = ui.workspaceRoot ? (ui.workspaceRoot.split('/').pop() ?? ui.workspaceRoot) : null

  return (
    <>
      <div className="wb-iconrail">
        <button
          className={`wb-railbtn ${ui.sidebarOpen && ui.sidebarPanel === 'home' ? 'active' : ''}`}
          title={t('sidebar.home')}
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
          title={t('sidebar.search')}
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
                  {t('sidebar.files')}
                </button>
                <button
                  className={ui.homeTab === 'outline' ? 'active' : ''}
                  onClick={() => setUi({ homeTab: 'outline' })}
                >
                  {t('sidebar.outline')}
                </button>
                <button
                  className={ui.homeTab === 'annotations' ? 'active' : ''}
                  onClick={() => setUi({ homeTab: 'annotations' })}
                >
                  {t('sidebar.annotations')}
                </button>
              </div>
              <div className="wb-panelbody">
                {ui.homeTab === 'files' ? (
                  <FileTreePanel controller={props.controller} manager={props.manager} />
                ) : ui.homeTab === 'outline' ? (
                  <OutlinePanel manager={props.manager} />
                ) : (
                  <AnnotationsPanel manager={props.manager} />
                )}
              </div>
              <div className="wb-panelbottom">
                <span className="wb-wsname" title={ui.workspaceRoot ?? undefined}>
                  {rootName ?? t('sidebar.noFolder')}
                </span>
                <button
                  className="wb-newdoc"
                  title={t('sidebar.newDocument')}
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
