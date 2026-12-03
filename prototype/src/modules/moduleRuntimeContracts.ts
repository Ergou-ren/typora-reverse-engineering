import type { WorkspaceModuleId, WorkspaceModuleRuntimeContract } from '../lib/workspaceModules'

export const moduleRuntimeContracts: Partial<Record<WorkspaceModuleId, WorkspaceModuleRuntimeContract>> = {
  markdown: {
    lifecycle: 'persistent',
    requiredServices: ['commands', 'files'],
  },
  todo: {
    lifecycle: 'lazy',
    requiredServices: ['storage', 'commands'],
  },
  calendar: {
    lifecycle: 'lazy',
    requiredServices: ['storage', 'commands'],
  },
  terminal: {
    lifecycle: 'sticky',
    requiredServices: ['commands', 'terminal'],
  },
  remote: {
    lifecycle: 'sticky',
    requiredServices: ['storage', 'commands', 'terminal'],
  },
}
