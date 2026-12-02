import { useEffect, useState } from 'react'
import { workspaceModules, type WorkspaceModuleId } from './lib/workspaceModules'
import { moduleRenderers } from './modules/moduleRenderers'
import { WorkspaceModuleServicesProvider, WorkspaceServicesProvider, useWorkspaceServices } from './lib/workspaceServices'
import { getDesktopShell } from './lib/platformFileSystem'
import './App.css'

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
  const [activeModule, setActiveModule] = useState<WorkspaceModuleId>('markdown')
  const [layoutLoaded, setLayoutLoaded] = useState(false)
  const activeModuleDefinition = workspaceModules.find((module) => module.id === activeModule) ?? workspaceModules[0]
  const activeRenderer = moduleRenderers[activeModule]
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)

  useEffect(() => getDesktopShell()?.onMenuCommand?.((commandId) => {
    if (commandId.startsWith('markdown.')) setActiveModule('markdown')
    void commands.execute(commandId as Parameters<typeof commands.execute>[0])
  }) ?? undefined, [commands])

  useEffect(() => {
    let cancelled = false
    void storage.getItem('workspace.shell.activeModule').then((storedModule) => {
      if (!cancelled && workspaceModules.some((module) => module.id === storedModule)) {
        setActiveModule(storedModule as WorkspaceModuleId)
      }
    }).finally(() => {
      if (!cancelled) setLayoutLoaded(true)
    })
    return () => { cancelled = true }
  }, [storage])

  useEffect(() => {
    if (layoutLoaded) void storage.setItem('workspace.shell.activeModule', activeModule)
  }, [activeModule, layoutLoaded, storage])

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
  const persistentRenderers = Object.entries(moduleRenderers).filter(([, renderer]) => renderer?.runtime.lifecycle === 'persistent')

  return (
      <div className="app-shell">
      <nav className="module-strip workbench-strip" aria-label="Workspace modules">
        {workspaceModules.map((module) => (
          <button
            key={module.id}
            type="button"
            className={activeModule === module.id ? 'module-option active' : 'module-option'}
            title={`${module.description} — ${module.capabilities.join(', ')}`}
            onClick={() => setActiveModule(module.id)}
          >
            {module.title}
          </button>
        ))}
      </nav>

      {persistentRenderers.map(([moduleId, renderer]) => {
        if (!renderer) return null
        const Component = renderer.component
        return (
          <div key={moduleId} className={activeModule === moduleId ? 'workspace-module-instance' : 'workspace-module-instance module-inactive'}>
            <WorkspaceModuleServicesProvider moduleId={moduleId as WorkspaceModuleId} contract={renderer.runtime}>
              <Component />
            </WorkspaceModuleServicesProvider>
          </div>
        )
      })}

      {activeRenderer?.runtime.lifecycle !== 'persistent' ? (
        <main className="workspace inspector-hidden">
          {activeRenderer ? (
            <WorkspaceModuleServicesProvider moduleId={activeModule} contract={activeRenderer.runtime}>
              <activeRenderer.component />
            </WorkspaceModuleServicesProvider>
          ) : null}
          {!activeRenderer ? (
            <section className="module-placeholder">
              <h2>{activeModuleDefinition.title}</h2>
              <p>{activeModuleDefinition.description}</p>
              <p className="muted">Planned capabilities: {activeModuleDefinition.capabilities.join(', ')}</p>
            </section>
          ) : null}
        </main>
      ) : null}
        <CommandPalette activeModule={activeModule} onActivateModule={setActiveModule} open={commandPaletteOpen} onClose={() => setCommandPaletteOpen(false)} />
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
