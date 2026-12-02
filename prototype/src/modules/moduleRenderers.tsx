import type { ComponentType } from 'react'
import type { WorkspaceModuleId, WorkspaceModuleRuntimeContract } from '../lib/workspaceModules'
import { moduleRuntimeContracts } from './moduleRuntimeContracts'
import { MarkdownModule } from './MarkdownModule'
import { TodoModule } from './TodoModule'

export interface WorkspaceModuleRenderer {
  component: ComponentType
  runtime: WorkspaceModuleRuntimeContract
}

export const moduleRenderers: Partial<Record<WorkspaceModuleId, WorkspaceModuleRenderer>> = {
  markdown: {
    component: MarkdownModule,
    runtime: moduleRuntimeContracts.markdown!,
  },
  todo: {
    component: TodoModule,
    runtime: moduleRuntimeContracts.todo!,
  },
}
