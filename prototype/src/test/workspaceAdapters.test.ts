import { describe, expect, it } from 'vitest'
import {
  createWorkspaceAdapterRegistry,
  validateWorkspaceAdapterDefinitions,
  workspaceAdapterDefinitions,
} from '../lib/workspaceAdapters'
import { workspaceModules } from '../lib/workspaceModules'
import { defaultWorkspaceServices } from '../lib/workspaceServices'

describe('workspace adapter framework', () => {
  it('defines valid planned adapters aligned with module capabilities', () => {
    expect(validateWorkspaceAdapterDefinitions(workspaceAdapterDefinitions, workspaceModules)).toEqual([])
  })

  it('creates registered available adapters with module context', () => {
    const registry = createWorkspaceAdapterRegistry([
      {
        definition: {
          kind: 'terminal',
          title: 'test terminal',
          status: 'available',
          ownerModule: 'terminal',
          providesCapabilities: ['shell'],
          requiredPlatformServices: ['processes'],
        },
        factory: (context) => ({ moduleId: context.moduleId }),
      },
    ], workspaceModules)

    expect(registry.create<{ moduleId?: string }>('terminal', { moduleId: 'terminal', services: defaultWorkspaceServices }).moduleId).toBe('terminal')
  })

  it('fails clearly when a planned adapter has no implementation', () => {
    const registry = createWorkspaceAdapterRegistry([
      {
        definition: {
          kind: 'terminal',
          title: 'planned terminal',
          status: 'planned',
          ownerModule: 'terminal',
          providesCapabilities: ['shell'],
          requiredPlatformServices: ['processes'],
        },
      },
    ], workspaceModules)
    expect(() => registry.create('terminal', { services: defaultWorkspaceServices })).toThrow('planned but not implemented')
  })

  it('rejects owner capabilities that the module does not declare', () => {
    expect(validateWorkspaceAdapterDefinitions([
      {
        kind: 'terminal',
        title: 'bad terminal',
        status: 'planned',
        ownerModule: 'terminal',
        providesCapabilities: ['ssh'],
        requiredPlatformServices: ['processes'],
      },
    ], workspaceModules).some((error) => error.includes('not declared'))).toBe(true)
  })
})
