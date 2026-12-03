import { Suspense, useCallback, useEffect, useState } from 'react'
import { workspaceModules, type WorkspaceModuleId } from './lib/workspaceModules'
import { moduleRenderers, type WorkspaceModuleRenderer } from './modules/moduleRenderers'
import { WorkspaceModuleServicesProvider, WorkspaceServicesProvider, useWorkspaceServices } from './lib/workspaceServices'
import { getDesktopShell } from './lib/platformFileSystem'
import {
  activateModuleInLayout,
  defaultWorkspaceLayout,
  focusWorkspacePane,
  parseWorkspaceLayout,
  setWorkspaceLayoutMode,
  type WorkspacePaneIndex,
} from './lib/workspaceLayout'
import './App.css'

const workspaceModuleIds = workspaceModules.map((module) => module.id)
const persistentRendererEntries = Object.entries(moduleRenderers).filter(([, renderer]) => renderer?.runtime.lifecycle === 'persistent') as Array<[WorkspaceModuleId, WorkspaceModuleRenderer]>
const persistentModuleIds = persistentRendererEntries.map(([moduleId]) => moduleId)
const LAYOUT_STORAGE_KEY = 'workspace.shell.layout.v1'
const LEGACY_ACTIVE_MODULE_KEY = 'workspace.shell.activeModule'

function CommandPalette({ activeModule, onActivateModule, open, onClose }: {
  activeModule: WorkspaceModuleId
  onActivateModule: (module: WorkspaceModuleId) => void
  open: boolean
  onClose: () => void
}) {
  const { commands } = useWorkspaceServices()
  const [query, setQuery] = useState('')
  const activeDefinition = workspaceModules.find((module) => module.id === activeModule) ?? workspaceModules[0]
  const items = [
    ...workspaceModules.map((module) => ({
      key: `module-${module.id}`,
      title: `Switch to ${module.title}`,
      detail: 'Workspace navigation',
      run: () => onActivateModule(module.id),
    })),
    ...activeDefinition.commands.filter((command) => command.status === 'implemented').map((command) => ({
      key: command.id,
      title: command.title,
      detail: `${activeDefinition.title} command`,
      run: () => void commands.execute(command.id),
    })),
  ].filter((item) => `${item.title} ${item.detail}`.toLowerCase().includes(query.trim().toLowerCase()))

  useEffect(() => {
    if (open) setQuery('')
  }, [open])

  if (!open) return null
  return (
    <div className="command-palette-backdrop" onClick={onClose}>
      <div className="command-palette" onClick={(event) => event.stopPropagation()}>
        <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Type a command…" />
        <div className="command-list">
          {items.slice(0, 9).map((item) => (
            <button key={item.key} type="button" onClick={() => { onClose(); item.run() }}>
              <span>{item.title}</span>
              <small>{item.detail}</small>
            </button>
          ))}
          {!items.length ? <p>No matching commands.</p> : null}
        </div>
      </div>
    </div>
  )
}

function WorkbenchShell() {
  const { storage, commands } = useWorkspaceServices()
  const [layout, setLayout] = useState(defaultWorkspaceLayout)
  const [layoutLoaded, setLayoutLoaded] = useState(false)
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const activeModule = layout.panes[layout.focusedPane].activeModule

  const activateModule = useCallback((moduleId: WorkspaceModuleId) => {
    setLayout((current) => activateModuleInLayout(current, moduleId, persistentModuleIds))
  }, [])

  const focusPane = useCallback((paneIndex: WorkspacePaneIndex) => {
    setLayout((current) => focusWorkspacePane(current, paneIndex))
  }, [])

  useEffect(() => getDesktopShell()?.onMenuCommand?.((commandId) => {
    if (commandId.startsWith('markdown.')) activateModule('markdown')
    void commands.execute(commandId as Parameters<typeof commands.execute>[0])
  }) ?? undefined, [activateModule, commands])

  useEffect(() => {
    let cancelled = false
    void Promise.all([
      storage.getItem(LAYOUT_STORAGE_KEY),
      storage.getItem(LEGACY_ACTIVE_MODULE_KEY),
    ]).then(([serializedLayout, legacyActiveModule]) => {
      if (cancelled) return
      const storedLayout = parseWorkspaceLayout(serializedLayout, workspaceModuleIds)
      if (storedLayout) {
        setLayout(storedLayout)
      } else if (workspaceModuleIds.includes(legacyActiveModule as WorkspaceModuleId)) {
        const active = legacyActiveModule as WorkspaceModuleId
        setLayout({
          ...defaultWorkspaceLayout,
          panes: [
            { activeModule: active },
            { activeModule: active === 'markdown' ? 'todo' : 'markdown' },
          ],
        })
      }
    }).finally(() => {
      if (!cancelled) setLayoutLoaded(true)
    })
    return () => { cancelled = true }
  }, [storage])

  useEffect(() => {
    if (layoutLoaded) void storage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout))
  }, [layout, layoutLoaded, storage])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setCommandPaletteOpen((visible) => !visible)
      }
      if (event.key === 'Escape') setCommandPaletteOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const visiblePaneIndexes: WorkspacePaneIndex[] = layout.mode === 'split' ? [0, 1] : [0]
  const gridStyle = {
    gridTemplateAreas: layout.mode === 'single'
      ? '"pane0"'
      : layout.orientation === 'columns'
        ? '"pane0 pane1"'
        : '"pane0" "pane1"',
    gridTemplateColumns: layout.mode === 'split' && layout.orientation === 'columns' ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 1fr)',
    gridTemplateRows: layout.mode === 'split' && layout.orientation === 'rows' ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 1fr)',
  }

  return (
    <div className="app-shell">
      <nav className="module-strip workbench-strip" aria-label="Workspace modules">
        {workspaceModules.map((module) => (
          <button
            key={module.id}
            type="button"
            className={activeModule === module.id ? 'module-option active' : 'module-option'}
            title={`${module.description} — ${module.capabilities.join(', ')}`}
            onClick={() => activateModule(module.id)}
          >
            {module.title}
          </button>
        ))}
        <span className="layout-focus-label">Pane {layout.focusedPane + 1}</span>
        <div className="layout-controls" aria-label="Workspace layout controls">
          <button type="button" className={layout.mode === 'single' ? 'layout-control active' : 'layout-control'} onClick={() => setLayout((current) => setWorkspaceLayoutMode(current, 'single'))}>Single</button>
          <button type="button" className={layout.mode === 'split' && layout.orientation === 'columns' ? 'layout-control active' : 'layout-control'} onClick={() => setLayout((current) => setWorkspaceLayoutMode(current, 'split', 'columns'))}>Split ↔</button>
          <button type="button" className={layout.mode === 'split' && layout.orientation === 'rows' ? 'layout-control active' : 'layout-control'} onClick={() => setLayout((current) => setWorkspaceLayoutMode(current, 'split', 'rows'))}>Split ↕</button>
        </div>
      </nav>

      <div className={`workspace-pane-grid ${layout.mode} ${layout.orientation}`} style={gridStyle}>
        {visiblePaneIndexes.map((paneIndex) => {
          const pane = layout.panes[paneIndex]
          const moduleDefinition = workspaceModules.find((module) => module.id === pane.activeModule) ?? workspaceModules[0]
          const renderer = moduleRenderers[pane.activeModule]
          return (
            <section
              key={paneIndex}
              className={layout.focusedPane === paneIndex ? 'workspace-pane focused' : 'workspace-pane'}
              style={{ gridArea: `pane${paneIndex}` }}
              onMouseDown={() => focusPane(paneIndex)}
            >
              <header className="workspace-pane-header">
                <strong>{moduleDefinition.title}</strong>
                <span>Pane {paneIndex + 1}</span>
                {layout.mode === 'split' && paneIndex === 1 ? (
                  <button type="button" title="Close secondary pane" onClick={(event) => { event.stopPropagation(); setLayout((current) => setWorkspaceLayoutMode(current, 'single')) }}>×</button>
                ) : null}
              </header>
              <div className="workspace-pane-content">
                {paneIndex === 0 ? persistentRendererEntries.map(([moduleId, persistentRenderer]) => {
                  const Component = persistentRenderer.component
                  const visible = pane.activeModule === moduleId
                  return (
                    <div key={moduleId} className={visible ? 'persistent-module-surface' : 'persistent-module-surface module-inactive'}>
                      <WorkspaceModuleServicesProvider moduleId={moduleId} contract={persistentRenderer.runtime}>
                        <Suspense fallback={<div className="module-loading">Loading module…</div>}>
                          <Component />
                        </Suspense>
                      </WorkspaceModuleServicesProvider>
                    </div>
                  )
                }) : null}

                {renderer && renderer.runtime.lifecycle !== 'persistent' ? (
                  <WorkspaceModuleServicesProvider moduleId={pane.activeModule} contract={renderer.runtime}>
                    <Suspense fallback={<div className="module-loading">Loading module…</div>}>
                      <renderer.component />
                    </Suspense>
                  </WorkspaceModuleServicesProvider>
                ) : null}

                {!renderer || (renderer.runtime.lifecycle === 'persistent' && paneIndex !== 0) ? (
                  <div className="module-placeholder pane-placeholder">
                    <h2>{moduleDefinition.title}</h2>
                    <p>{moduleDefinition.description}</p>
                    <p className="muted">Planned capabilities: {moduleDefinition.capabilities.join(', ')}</p>
                  </div>
                ) : null}
              </div>
            </section>
          )
        })}
      </div>

      <CommandPalette activeModule={activeModule} onActivateModule={activateModule} open={commandPaletteOpen} onClose={() => setCommandPaletteOpen(false)} />
    </div>
  )
}

export default function App() {
  return (
    <WorkspaceServicesProvider>
      <WorkbenchShell />
    </WorkspaceServicesProvider>
  )
}
