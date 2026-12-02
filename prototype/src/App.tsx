import { useState } from 'react'
import { workspaceModules, type WorkspaceModuleId } from './lib/workspaceModules'
import { MarkdownModule } from './modules/MarkdownModule'
import { TodoModule } from './modules/TodoModule'
import './App.css'

export default function App() {
  const [activeModule, setActiveModule] = useState<WorkspaceModuleId>('markdown')
  const activeModuleDefinition = workspaceModules.find((module) => module.id === activeModule) ?? workspaceModules[0]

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

      <div className={activeModule === 'markdown' ? 'workspace-module-instance' : 'workspace-module-instance module-inactive'}>
        <MarkdownModule />
      </div>

      {activeModule !== 'markdown' ? (
        <main className="workspace inspector-hidden">
          {activeModule === 'todo' ? <TodoModule /> : (
            <section className="module-placeholder">
              <h2>{activeModuleDefinition.title}</h2>
              <p>{activeModuleDefinition.description}</p>
              <p className="muted">Planned capabilities: {activeModuleDefinition.capabilities.join(', ')}</p>
            </section>
          )}
        </main>
      ) : null}
    </div>
  )
}
