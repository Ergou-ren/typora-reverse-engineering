import type { ComponentType } from 'react'
import type { WorkspaceModuleId } from '../lib/workspaceModules'
import { MarkdownModule } from './MarkdownModule'
import { TodoModule } from './TodoModule'

export interface WorkspaceModuleRenderer {
  component: ComponentType
  persistent: boolean
}

export const moduleRenderers: Partial<Record<WorkspaceModuleId, WorkspaceModuleRenderer>> = {
  markdown: {
    component: MarkdownModule,
    persistent: true,
  },
  todo: {
    component: TodoModule,
    persistent: false,
  },
}
