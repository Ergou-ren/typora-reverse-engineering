// Icon rail + side panel per workbench-ui-design §3/§6.1–6.2. Only the Home
// panel exists in v0.3 step 2 — search/sessions/bookmarks land later.
import { t } from '../i18n'
import { useSyncExternalStore } from 'react'
import { getUi, setUi, subscribeUi } from './uiStore'
import { getUpdaterState, subscribeUpdater, type UpdaterState } from './updaterStore'
import { summarizeReleaseNotes } from './updaterController'
import type { WorkspaceController } from './workspaceController'
import type { CardManager } from './cardManager'
import { FileTreePanel } from './FileTreePanel'
import { OutlinePanel } from './OutlinePanel'
import { AnnotationsPanel } from './AnnotationsPanel'
import { SearchPanel } from './search/SearchPanel'

function updaterTooltip(state: UpdaterState): string {
  switch (state.status) {
    case 'available': {
      const notes = summarizeReleaseNotes(state.info.body)
      return notes
        ? t('updater.btn.availableWithNotes', { version: state.info.version, notes })
        : t('updater.btn.available', { version: state.info.version })
    }
    case 'downloading':
      return state.percent !== null
        ? t('updater.btn.downloadingPct', {
            version: state.info.version,
            percent: state.percent,
          })
        : t('updater.btn.downloading', { version: state.info.version })
    case 'ready':
      return t('updater.btn.ready', { version: state.info.version })
    case 'installing':
      return t('updater.btn.installing', { version: state.info.version })
    case 'error':
      return t('updater.btn.retry', { error: state.message })
    default:
      return ''
  }
}

function DownloadIcon() {
  return (
    <svg
      className="wb-update-icon"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 2.5v7.5" />
      <path d="M4.75 7.25L8 10.5l3.25-3.25" />
      <path d="M3 13h10" />
    </svg>
  )
}

function RetryIcon() {
  return (
    <svg
      className="wb-update-icon"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M13 8a5 5 0 1 1-1.35-3.42" />
      <path d="M13 2.75v2.75h-2.75" />
    </svg>
  )
}

export function Sidebar(props: {
  controller: WorkspaceController
  manager: CardManager
  onUpdateAction?: () => void
}) {
  const ui = useSyncExternalStore(subscribeUi, getUi)
  const updater = useSyncExternalStore(subscribeUpdater, getUpdaterState)
  const rootName = ui.workspaceRoot ? (ui.workspaceRoot.split('/').pop() ?? ui.workspaceRoot) : null
  const showUpdateBtn = updater.status !== 'idle' && updater.status !== 'checking'
  const updateBusy = updater.status === 'downloading' || updater.status === 'installing'
  const updateTip = showUpdateBtn ? updaterTooltip(updater) : ''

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
        {showUpdateBtn && (
          <div className="wb-iconrail-bottom">
            <button
              className={`wb-railbtn wb-update-btn wb-update-${updater.status}`}
              title={updateTip}
              aria-label={updateTip}
              disabled={updateBusy}
              onClick={() => props.onUpdateAction?.()}
            >
              {updater.status === 'error' ? <RetryIcon /> : <DownloadIcon />}
              {(updater.status === 'available' || updater.status === 'ready') && (
                <span className="wb-update-badge" aria-hidden="true" />
              )}
              {updater.status === 'downloading' && updater.percent !== null && (
                <span className="wb-update-pct">{updater.percent}%</span>
              )}
            </button>
          </div>
        )}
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
