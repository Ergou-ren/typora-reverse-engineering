import type { ComponentType } from 'react'
import {
  validateWorkspaceModuleRegistry,
  workspaceModules,
  type WorkspaceModuleDefinition,
  type WorkspaceModuleId,
  type WorkspaceModuleRuntimeContract,
} from '../lib/workspaceModules'
import { moduleRuntimeContracts } from './moduleRuntimeContracts'

export interface WorkspaceModulePlugin {
  id: WorkspaceModuleId
  definition: WorkspaceModuleDefinition
  runtime: WorkspaceModuleRuntimeContract
  loadRenderer: () => Promise<{ default: ComponentType }>
}

export interface WorkspaceModulePluginRegistry {
  plugins: WorkspaceModulePlugin[]
  byId: Partial<Record<WorkspaceModuleId, WorkspaceModulePlugin>>
}

function moduleDefinition(id: WorkspaceModuleId) {
  const definition = workspaceModules.find((module) => module.id === id)
  if (!definition) throw new Error(`workspace module definition missing: ${id}`)
  return definition
}

function runtimeContract(id: WorkspaceModuleId) {
  const contract = moduleRuntimeContracts[id]
  if (!contract) throw new Error(`workspace module runtime contract missing: ${id}`)
  return contract
}

export function validateWorkspaceModulePlugins(plugins: WorkspaceModulePlugin[]) {
  const errors: string[] = []
  const ids = new Set<string>()
  const runtimeContracts: Partial<Record<WorkspaceModuleId, WorkspaceModuleRuntimeContract>> = {}

  for (const plugin of plugins) {
    if (ids.has(plugin.id)) errors.push(`duplicate module plugin id: ${plugin.id}`)
    ids.add(plugin.id)
    if (plugin.definition.id !== plugin.id) errors.push(`plugin ${plugin.id} has mismatched definition ${plugin.definition.id}`)
    runtimeContracts[plugin.id] = plugin.runtime
  }

  return errors.concat(validateWorkspaceModuleRegistry(plugins.map((plugin) => plugin.definition), runtimeContracts))
}

export function createWorkspaceModulePluginRegistry(plugins: WorkspaceModulePlugin[]): WorkspaceModulePluginRegistry {
  const errors = validateWorkspaceModulePlugins(plugins)
  if (errors.length) throw new Error(`invalid workspace module plugins: ${errors.join('; ')}`)
  return {
    plugins,
    byId: Object.fromEntries(plugins.map((plugin) => [plugin.id, plugin])) as Partial<Record<WorkspaceModuleId, WorkspaceModulePlugin>>,
  }
}

export const workspaceModulePluginRegistry = createWorkspaceModulePluginRegistry([
  {
    id: 'markdown',
    definition: moduleDefinition('markdown'),
    runtime: runtimeContract('markdown'),
    loadRenderer: async () => ({ default: (await import('./MarkdownModule')).MarkdownModule }),
  },
  {
    id: 'todo',
    definition: moduleDefinition('todo'),
    runtime: runtimeContract('todo'),
    loadRenderer: async () => ({ default: (await import('./TodoModule')).TodoModule }),
  },
  {
    id: 'calendar',
    definition: moduleDefinition('calendar'),
    runtime: runtimeContract('calendar'),
    loadRenderer: async () => ({ default: (await import('./CalendarModule')).CalendarModule }),
  },
  {
    id: 'terminal',
    definition: moduleDefinition('terminal'),
    runtime: runtimeContract('terminal'),
    loadRenderer: async () => ({ default: (await import('./TerminalModule')).TerminalModule }),
  },
  {
    id: 'remote',
    definition: moduleDefinition('remote'),
    runtime: runtimeContract('remote'),
    loadRenderer: async () => ({ default: (await import('./RemoteModule')).RemoteModule }),
  },
])
