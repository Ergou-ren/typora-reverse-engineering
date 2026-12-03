import { lazy, type ComponentType } from 'react'
import type { WorkspaceModuleId, WorkspaceModuleRuntimeContract } from '../lib/workspaceModules'
import { workspaceModulePluginRegistry } from './workspaceModulePlugins'

export interface WorkspaceModuleRenderer {
  component: ComponentType
  runtime: WorkspaceModuleRuntimeContract
}

export const moduleRenderers: Partial<Record<WorkspaceModuleId, WorkspaceModuleRenderer>> = Object.fromEntries(
  workspaceModulePluginRegistry.plugins.map((plugin) => [
    plugin.id,
    {
      component: lazy(plugin.loadRenderer),
      runtime: plugin.runtime,
    },
  ]),
) as Partial<Record<WorkspaceModuleId, WorkspaceModuleRenderer>>
