export type WorkspaceModuleId = 'markdown' | 'calendar' | 'todo' | 'terminal' | 'remote'

export interface WorkspaceModuleDefinition {
  id: WorkspaceModuleId
  title: string
  status: 'active' | 'planned'
  description: string
  capabilities: string[]
}

export const workspaceModules: WorkspaceModuleDefinition[] = [
  {
    id: 'markdown',
    title: 'Markdown',
    status: 'active',
    description: 'Token-authoritative structured Markdown editor',
    capabilities: ['documents', 'hybrid-editing', 'source-editing', 'local-files', 'assets'],
  },
  {
    id: 'calendar',
    title: 'Calendar',
    status: 'planned',
    description: 'Calendar and scheduling workspace module',
    capabilities: ['events', 'reminders', 'document-links'],
  },
  {
    id: 'todo',
    title: 'Todo',
    status: 'planned',
    description: 'Task and todo list workspace module',
    capabilities: ['tasks', 'projects', 'document-links'],
  },
  {
    id: 'terminal',
    title: 'Terminal',
    status: 'planned',
    description: 'Integrated local shell terminal module',
    capabilities: ['shell', 'workspace-context', 'commands'],
  },
  {
    id: 'remote',
    title: 'Remote',
    status: 'planned',
    description: 'Remote connection and server access module',
    capabilities: ['ssh', 'remote-files', 'terminal-bridge'],
  },
]
