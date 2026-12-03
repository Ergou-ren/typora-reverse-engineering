import { Suspense, useCallback, useEffect, useState, type ReactNode } from 'react'
import { workspaceModules, type WorkspaceModuleId } from './lib/workspaceModules'
import { moduleRenderers, type WorkspaceModuleRenderer } from './modules/moduleRenderers'
import { WorkspaceModuleServicesProvider, WorkspaceServicesProvider, useWorkspaceServices } from './lib/workspaceServices'
import { getDesktopShell } from './lib/platformFileSystem'
import {
  activateModuleInLayout,
  closeLeafInLayout,
  collectLeaves,
  defaultWorkspaceLayout,
  findLeaf,
  firstLeaf,
  focusWorkspacePane,
  parseWorkspaceLayout,
  setWorkspaceLayoutMode,
  splitLeafInLayout,
  type WorkspaceLayoutNode,
} from './lib/workspaceLayout'
import './App.css'

const workspaceModuleIds = workspaceModules.map((module) => module.id)
const persistentRendererEntries = Object.entries(moduleRenderers).filter(([, renderer]) => renderer?.runtime.lifecycle === 'persistent') as Array<[WorkspaceModuleId, WorkspaceModuleRenderer]>
const persistentModuleIds = persistentRendererEntries.map(([moduleId]) => moduleId)
const stickyRendererEntries = Object.entries(moduleRenderers).filter(([, renderer]) => renderer?.runtime.lifecycle === 'sticky') as Array<[WorkspaceModuleId, WorkspaceModuleRenderer]>
const stickyModuleIds = stickyRendererEntries.map(([moduleId]) => moduleId)
const LAYOUT_STORAGE_KEY = 'workspace.shell.layout.v2'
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
  const [stickyOwners, setStickyOwners] = useState<Partial<Record<WorkspaceModuleId, string>>>({})
  const focusedLeaf = findLeaf(layout.root, layout.focusedLeafId) ?? firstLeaf(layout.root)
  const activeModule = focusedLeaf.activeModule
  const rootFirstLeafId = firstLeaf(layout.root).id

  const activateModule = useCallback((moduleId: WorkspaceModuleId) => {
    setLayout((current) => {
      const stickyOwner = stickyOwners[moduleId]
      const targetLeafId = stickyModuleIds.includes(moduleId) && stickyOwner && findLeaf(current.root, stickyOwner) ? stickyOwner : undefined
      return activateModuleInLayout(current, moduleId, persistentModuleIds, targetLeafId)
    })
  }, [stickyOwners])

  const focusPane = useCallback((leafId: string) => {
    setLayout((current) => focusWorkspacePane(current, leafId))
  }, [])

  const splitPane = useCallback((leafId: string, direction: 'columns' | 'rows') => {
    setLayout((current) => splitLeafInLayout(current, leafId, direction, workspaceModuleIds))
  }, [])

  const closePane = useCallback((leafId: string) => {
    setLayout((current) => closeLeafInLayout(current, leafId))
  }, [])

  useEffect(() => {
    const leaves = collectLeaves(layout.root)
    setStickyOwners((current) => {
      let changed = false
      const next = { ...current }
      for (const moduleId of stickyModuleIds) {
        const activeLeaf = leaves.find((leaf) => leaf.activeModule === moduleId)
        if (activeLeaf && next[moduleId] !== activeLeaf.id) {
          next[moduleId] = activeLeaf.id
          changed = true
        }
        if (next[moduleId] && !leaves.some((leaf) => leaf.id === next[moduleId])) {
          delete next[moduleId]
          changed = true
        }
      }
      return changed ? next : current
    })
  }, [layout])

  useEffect(() => getDesktopShell()?.onMenuCommand?.((commandId) => {
    if (commandId.startsWith('markdown.')) activateModule('markdown')
    void commands.execute(commandId as Parameters<typeof commands.execute>[0])
  }) ?? undefined, [activateModule, commands])

  useEffect(() => {
    let cancelled = false
    void Promise.all([storage.getItem(LAYOUT_STORAGE_KEY), storage.getItem(LEGACY_ACTIVE_MODULE_KEY)]).then(([serializedLayout, legacyActiveModule]) => {
      if (cancelled) return
      const storedLayout = parseWorkspaceLayout(serializedLayout, workspaceModuleIds)
      if (storedLayout) setLayout(storedLayout)
      else if (workspaceModuleIds.includes(legacyActiveModule as WorkspaceModuleId)) {
        setLayout({ root: { type: 'leaf', id: 'leaf-1', activeModule: legacyActiveModule as WorkspaceModuleId }, focusedLeafId: 'leaf-1' })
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

  const renderLeaf = (leaf: { id: string; activeModule: WorkspaceModuleId }) => {
    const moduleDefinition = workspaceModules.find((module) => module.id === leaf.activeModule) ?? workspaceModules[0]
    const renderer = moduleRenderers[leaf.activeModule]
    const focused = layout.focusedLeafId === leaf.id
    const isRootFirstLeaf = leaf.id === rootFirstLeafId
    return (
      <section key={leaf.id} className={focused ? 'workspace-pane focused' : 'workspace-pane'} onMouseDown={() => focusPane(leaf.id)}>
        <header className="workspace-pane-header">
          <strong>{moduleDefinition.title}</strong>
          <span>{focused ? 'Focused' : 'Pane'}</span>
          <button type="button" title="Split left/right" onClick={(event) => { event.stopPropagation(); splitPane(leaf.id, 'columns') }}>↔</button>
          <button type="button" title="Split top/bottom" onClick={(event) => { event.stopPropagation(); splitPane(leaf.id, 'rows') }}>↕</button>
          {isRootFirstLeaf ? null : <button type="button" title="Close pane" onClick={(event) => { event.stopPropagation(); closePane(leaf.id) }}>×</button>}
        </header>
        <div className="workspace-pane-content">
          {isRootFirstLeaf ? persistentRendererEntries.map(([moduleId, persistentRenderer]) => {
            const Component = persistentRenderer.component
            const visible = leaf.activeModule === moduleId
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

          {stickyRendererEntries.map(([moduleId, stickyRenderer]) => {
            const ownerLeafId = stickyOwners[moduleId] ?? (leaf.activeModule === moduleId ? leaf.id : null)
            if (ownerLeafId !== leaf.id) return null
            const Component = stickyRenderer.component
            const visible = leaf.activeModule === moduleId
            return (
              <div key={moduleId} className={visible ? 'persistent-module-surface sticky-module-surface' : 'persistent-module-surface sticky-module-surface module-inactive'}>
                <WorkspaceModuleServicesProvider moduleId={moduleId} contract={stickyRenderer.runtime}>
                  <Suspense fallback={<div className="module-loading">Loading module…</div>}>
                    <Component />
                  </Suspense>
                </WorkspaceModuleServicesProvider>
              </div>
            )
          })}

          {renderer && renderer.runtime.lifecycle === 'lazy' ? (
            <WorkspaceModuleServicesProvider moduleId={leaf.activeModule} contract={renderer.runtime}>
              <Suspense fallback={<div className="module-loading">Loading module…</div>}>
                <renderer.component />
              </Suspense>
            </WorkspaceModuleServicesProvider>
          ) : null}

          {!renderer || (renderer.runtime.lifecycle === 'persistent' && !isRootFirstLeaf) ? (
            <div className="module-placeholder pane-placeholder">
              <h2>{moduleDefinition.title}</h2>
              <p>{moduleDefinition.description}</p>
              <p className="muted">Planned capabilities: {moduleDefinition.capabilities.join(', ')}</p>
            </div>
          ) : null}
        </div>
      </section>
    )
  }

  const renderNode = (node: WorkspaceLayoutNode): ReactNode => {
    if (node.type === 'leaf') return renderLeaf(node)
    return (
      <div key={node.id} className={`tiling-node ${node.direction}`}>
        {renderNode(node.children[0])}
        {renderNode(node.children[1])}
      </div>
    )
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
        <span className="layout-focus-label">Focused pane</span>
        <div className="layout-controls" aria-label="Workspace layout controls">
          <button type="button" className="layout-control" onClick={() => setLayout((current) => setWorkspaceLayoutMode(current, 'single', 'columns', workspaceModuleIds))}>Single</button>
          <button type="button" className="layout-control" onClick={() => splitPane(layout.focusedLeafId, 'columns')}>Split ↔</button>
          <button type="button" className="layout-control" onClick={() => splitPane(layout.focusedLeafId, 'rows')}>Split ↕</button>
        </div>
      </nav>

      <div className="workspace-pane-grid">
        {renderNode(layout.root)}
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
