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

export type WorkspaceModuleLifecycle = 'persistent' | 'lazy' | 'sticky'
export type WorkspaceServiceKey = 'storage' | 'commands' | 'files' | 'terminal'

export interface WorkspaceModuleRuntimeContract {
  lifecycle: WorkspaceModuleLifecycle
  requiredServices: WorkspaceServiceKey[]
}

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
    status: 'active',
    description: 'Calendar and scheduling workspace module',
    capabilities: ['events', 'reminders', 'document-links'],
    commands: [
      { id: 'calendar.newEvent', title: 'New calendar event', status: 'implemented', kind: 'action' },
      { id: 'calendar.openToday', title: 'Open today', status: 'implemented', kind: 'navigation' },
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
    status: 'active',
    description: 'Integrated local shell terminal module',
    capabilities: ['shell', 'workspace-context', 'commands'],
    commands: [
      { id: 'terminal.start', title: 'Start terminal session', status: 'implemented', kind: 'service' },
      { id: 'terminal.runCommand', title: 'Run terminal command', status: 'implemented', kind: 'action' },
    ],
  },
  {
    id: 'remote',
    title: 'Remote',
    status: 'active',
    description: 'Remote connection and server access module',
    capabilities: ['ssh', 'remote-files', 'terminal-bridge'],
    commands: [
      { id: 'remote.connect', title: 'Connect to remote host', status: 'implemented', kind: 'service' },
      { id: 'remote.disconnect', title: 'Disconnect remote host', status: 'implemented', kind: 'action' },
      { id: 'remote.openFiles', title: 'Open remote files', status: 'planned', kind: 'navigation' },
    ],
  },
]

export function validateWorkspaceModuleRegistry(
  modules: WorkspaceModuleDefinition[],
  renderers: Partial<Record<WorkspaceModuleId, WorkspaceModuleRuntimeContract>> = {},
) {
  const errors: string[] = []
  const moduleIds = new Set<string>()
  const commandIds = new Set<string>()
  const validServices = new Set<WorkspaceServiceKey>(['storage', 'commands', 'files', 'terminal'])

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

  for (const [rendererId, contract] of Object.entries(renderers) as Array<[WorkspaceModuleId, WorkspaceModuleRuntimeContract]>) {
    const module = modules.find((candidate) => candidate.id === rendererId)
    if (!module) {
      errors.push(`renderer has no module definition: ${rendererId}`)
      continue
    }
    if (contract.lifecycle !== 'persistent' && contract.lifecycle !== 'lazy' && contract.lifecycle !== 'sticky') {
      errors.push(`${rendererId} has invalid lifecycle: ${String(contract.lifecycle)}`)
    }
    for (const service of contract.requiredServices) {
      if (!validServices.has(service)) errors.push(`${rendererId} requires unknown service: ${String(service)}`)
    }
    if (module.commands.some((command) => command.status === 'implemented') && !contract.requiredServices.includes('commands')) {
      errors.push(`${rendererId} implements commands without requiring the commands service`)
    }
    if ((module.capabilities.includes('local-files') || module.capabilities.includes('assets')) && !contract.requiredServices.includes('files')) {
      errors.push(`${rendererId} uses file capabilities without requiring the files service`)
    }
    if ((module.capabilities.includes('shell') || module.capabilities.includes('terminal-bridge')) && !contract.requiredServices.includes('terminal')) {
      errors.push(`${rendererId} uses shell capabilities without requiring the terminal service`)
    }
  }
  for (const module of modules) {
    if (module.status === 'active' && !renderers[module.id]) errors.push(`active module has no renderer contract: ${module.id}`)
  }

  return errors
}
