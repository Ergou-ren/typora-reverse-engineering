import { describe, expect, it } from 'vitest'
import { validateWorkspaceModuleRegistry, workspaceModules } from '../lib/workspaceModules'

describe('workspace module contract', () => {
  it('defines valid module and command metadata', () => {
    expect(validateWorkspaceModuleRegistry(workspaceModules, ['markdown', 'todo'])).toEqual([])
  })

  it('rejects commands outside their owning module namespace', () => {
    expect(validateWorkspaceModuleRegistry([
      {
        id: 'todo',
        title: 'Todo',
        status: 'active',
        description: 'test',
        capabilities: ['tasks'],
        commands: [{ id: 'markdown.save', title: 'wrong', status: 'implemented', kind: 'action' }],
      },
    ], ['todo']).some((error) => error.includes('does not belong'))).toBe(true)
  })
})
