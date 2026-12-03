import type { WorkspaceCapability, WorkspaceModuleDefinition, WorkspaceModuleId } from './workspaceModules'
import type { WorkspaceServices } from './workspaceServices'

export type WorkspaceAdapterKind = 'terminal' | 'remote' | 'indexing' | 'search'
export type WorkspaceAdapterStatus = 'planned' | 'available' | 'unavailable'
export type WorkspacePlatformService = 'processes' | 'network' | 'credentials' | 'filesystem' | 'search-index'

export interface WorkspaceAdapterContext {
  moduleId?: WorkspaceModuleId
  services: WorkspaceServices
}

export interface WorkspaceServiceAdapterDefinition {
  kind: WorkspaceAdapterKind
  title: string
  status: WorkspaceAdapterStatus
  ownerModule?: WorkspaceModuleId
  providesCapabilities: WorkspaceCapability[]
  requiredPlatformServices: WorkspacePlatformService[]
}

export type WorkspaceAdapterFactory<T = unknown> = (context: WorkspaceAdapterContext) => T

export interface WorkspaceAdapterRegistration<T = unknown> {
  definition: WorkspaceServiceAdapterDefinition
  factory?: WorkspaceAdapterFactory<T>
}

export const workspaceAdapterDefinitions: WorkspaceServiceAdapterDefinition[] = [
  {
    kind: 'terminal',
    title: 'Local terminal process adapter',
    status: 'planned',
    ownerModule: 'terminal',
    providesCapabilities: ['shell', 'workspace-context', 'commands'],
    requiredPlatformServices: ['processes', 'filesystem', 'credentials'],
  },
  {
    kind: 'remote',
    title: 'Remote connection adapter',
    status: 'planned',
    ownerModule: 'remote',
    providesCapabilities: ['ssh', 'remote-files', 'terminal-bridge'],
    requiredPlatformServices: ['network', 'credentials', 'processes'],
  },
  {
    kind: 'indexing',
    title: 'Workspace content indexing adapter',
    status: 'planned',
    providesCapabilities: ['workspace-context', 'document-links'],
    requiredPlatformServices: ['filesystem', 'search-index'],
  },
  {
    kind: 'search',
    title: 'Workspace search adapter',
    status: 'planned',
    providesCapabilities: ['workspace-context', 'commands'],
    requiredPlatformServices: ['search-index'],
  },
]

export function validateWorkspaceAdapterDefinitions(
  definitions: WorkspaceServiceAdapterDefinition[],
  modules: WorkspaceModuleDefinition[],
) {
  const errors: string[] = []
  const kinds = new Set<string>()
  for (const definition of definitions) {
    if (kinds.has(definition.kind)) errors.push(`duplicate adapter kind: ${definition.kind}`)
    kinds.add(definition.kind)
    if (!definition.providesCapabilities.length) errors.push(`${definition.kind} provides no capabilities`)
    if (!definition.requiredPlatformServices.length) errors.push(`${definition.kind} requires no platform services`)
    if (definition.ownerModule) {
      const owner = modules.find((module) => module.id === definition.ownerModule)
      if (!owner) {
        errors.push(`${definition.kind} owner module is not registered: ${definition.ownerModule}`)
      } else {
        for (const capability of definition.providesCapabilities) {
          if (!owner.capabilities.includes(capability)) errors.push(`${definition.kind} capability ${capability} is not declared by ${owner.id}`)
        }
      }
    }
  }
  return errors
}

export function validateWorkspaceAdapterRegistrations(
  registrations: WorkspaceAdapterRegistration[],
  modules: WorkspaceModuleDefinition[],
) {
  const errors = validateWorkspaceAdapterDefinitions(registrations.map((registration) => registration.definition), modules)
  for (const registration of registrations) {
    if (registration.definition.status === 'available' && !registration.factory) errors.push(`${registration.definition.kind} is available but has no factory`)
    if (registration.definition.status === 'planned' && registration.factory) errors.push(`${registration.definition.kind} has a factory but is still marked planned`)
  }
  return errors
}

export function createWorkspaceAdapterRegistry(
  registrations: WorkspaceAdapterRegistration[],
  modules: WorkspaceModuleDefinition[],
) {
  const errors = validateWorkspaceAdapterRegistrations(registrations, modules)
  if (errors.length) throw new Error(`invalid workspace adapter registry: ${errors.join('; ')}`)
  const byKind = new Map(registrations.map((registration) => [registration.definition.kind, registration]))
  return {
    list: () => registrations.map((registration) => registration.definition),
    getDefinition: (kind: WorkspaceAdapterKind) => byKind.get(kind)?.definition ?? null,
    create: <T>(kind: WorkspaceAdapterKind, context: WorkspaceAdapterContext): T => {
      const registration = byKind.get(kind)
      if (!registration) throw new Error(`workspace adapter is not registered: ${kind}`)
      if (!registration.factory) throw new Error(`workspace adapter is planned but not implemented: ${kind}`)
      return registration.factory(context) as T
    },
  }
}
