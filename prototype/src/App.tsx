import { useState } from 'react'
import { workspaceModules, type WorkspaceModuleId } from './lib/workspaceModules'
import { moduleRenderers } from './modules/moduleRenderers'
import { WorkspaceServicesProvider } from './lib/workspaceServices'
import './App.css'

export default function App() {
  const [activeModule, setActiveModule] = useState<WorkspaceModuleId>('markdown')
  const activeModuleDefinition = workspaceModules.find((module) => module.id === activeModule) ?? workspaceModules[0]
  const activeRenderer = moduleRenderers[activeModule]
  const persistentRenderers = Object.entries(moduleRenderers).filter(([, renderer]) => renderer?.persistent)

  return (
    <WorkspaceServicesProvider>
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
            <Component />
          </div>
        )
      })}

      {!activeRenderer?.persistent ? (
        <main className="workspace inspector-hidden">
          {activeRenderer && !activeRenderer.persistent ? <activeRenderer.component /> : null}
          {!activeRenderer ? (
            <section className="module-placeholder">
              <h2>{activeModuleDefinition.title}</h2>
              <p>{activeModuleDefinition.description}</p>
              <p className="muted">Planned capabilities: {activeModuleDefinition.capabilities.join(', ')}</p>
            </section>
          ) : null}
        </main>
      ) : null}
      </div>
    </WorkspaceServicesProvider>
  )
}
