export type WorkspaceModuleId = 'markdown' | 'calendar' | 'todo' | 'terminal' | 'remote'

export type WorkspaceCapability =
  | 'documents'
  | 'hybrid-editing'
  | 'source-editing'
  | 'local-files'
  | 'assets'
  | 'events'
  | 'reminders'
  | 'tasks'
  | 'projects'
  | 'document-links'
  | 'shell'
  | 'workspace-context'
  | 'commands'
  | 'ssh'
  | 'remote-files'
  | 'terminal-bridge'

export type WorkspaceCommandId = `${WorkspaceModuleId}.${string}`

export interface WorkspaceCommandDefinition {
  id: WorkspaceCommandId
  title: string
  status: 'implemented' | 'planned'
  kind: 'action' | 'navigation' | 'service'
}

export interface WorkspaceModuleDefinition {
  id: WorkspaceModuleId
  title: string
  status: 'active' | 'planned'
  description: string
  capabilities: WorkspaceCapability[]
  commands: WorkspaceCommandDefinition[]
}

export const workspaceModules: WorkspaceModuleDefinition[] = [
  {
    id: 'markdown',
    title: 'Markdown',
    status: 'active',
    description: 'Token-authoritative structured Markdown editor',
    capabilities: ['documents', 'hybrid-editing', 'source-editing', 'local-files', 'assets'],
    commands: [
      { id: 'markdown.new', title: 'New Markdown document', status: 'implemented', kind: 'action' },
      { id: 'markdown.open', title: 'Open Markdown document', status: 'implemented', kind: 'action' },
      { id: 'markdown.save', title: 'Save Markdown document', status: 'implemented', kind: 'action' },
      { id: 'markdown.saveAs', title: 'Save Markdown document as', status: 'implemented', kind: 'action' },
      { id: 'markdown.chooseAssets', title: 'Choose Markdown assets folder', status: 'implemented', kind: 'service' },
      { id: 'markdown.switchProjection', title: 'Switch editor projection', status: 'implemented', kind: 'navigation' },
    ],
  },
  {
    id: 'calendar',
    title: 'Calendar',
    status: 'planned',
    description: 'Calendar and scheduling workspace module',
    capabilities: ['events', 'reminders', 'document-links'],
    commands: [
      { id: 'calendar.newEvent', title: 'New calendar event', status: 'planned', kind: 'action' },
      { id: 'calendar.openToday', title: 'Open today', status: 'planned', kind: 'navigation' },
    ],
  },
  {
    id: 'todo',
    title: 'Todo',
    status: 'active',
    description: 'Task and todo list workspace module',
    capabilities: ['tasks', 'projects', 'document-links'],
    commands: [
      { id: 'todo.add', title: 'Add todo item', status: 'implemented', kind: 'action' },
      { id: 'todo.toggle', title: 'Toggle todo item', status: 'implemented', kind: 'action' },
      { id: 'todo.delete', title: 'Delete todo item', status: 'implemented', kind: 'action' },
    ],
  },
  {
    id: 'terminal',
    title: 'Terminal',
    status: 'planned',
    description: 'Integrated local shell terminal module',
    capabilities: ['shell', 'workspace-context', 'commands'],
    commands: [
      { id: 'terminal.start', title: 'Start terminal session', status: 'planned', kind: 'service' },
      { id: 'terminal.runCommand', title: 'Run terminal command', status: 'planned', kind: 'action' },
    ],
  },
  {
    id: 'remote',
    title: 'Remote',
    status: 'planned',
    description: 'Remote connection and server access module',
    capabilities: ['ssh', 'remote-files', 'terminal-bridge'],
    commands: [
      { id: 'remote.connect', title: 'Connect to remote host', status: 'planned', kind: 'service' },
      { id: 'remote.openFiles', title: 'Open remote files', status: 'planned', kind: 'navigation' },
    ],
  },
]

export function validateWorkspaceModuleRegistry(modules: WorkspaceModuleDefinition[], rendererIds: string[] = []) {
  const errors: string[] = []
  const moduleIds = new Set<string>()
  const commandIds = new Set<string>()

  for (const module of modules) {
    if (moduleIds.has(module.id)) errors.push(`duplicate module id: ${module.id}`)
    moduleIds.add(module.id)
    if (!module.capabilities.length) errors.push(`${module.id} declares no capabilities`)
    for (const command of module.commands) {
      if (commandIds.has(command.id)) errors.push(`duplicate command id: ${command.id}`)
      commandIds.add(command.id)
      if (!command.id.startsWith(`${module.id}.`)) errors.push(`command ${command.id} does not belong to module ${module.id}`)
    }
  }

  for (const rendererId of rendererIds) {
    if (!moduleIds.has(rendererId as WorkspaceModuleId)) errors.push(`renderer has no module definition: ${rendererId}`)
  }
  for (const module of modules) {
    if (module.status === 'active' && !rendererIds.includes(module.id)) errors.push(`active module has no renderer: ${module.id}`)
  }

  return errors
}
