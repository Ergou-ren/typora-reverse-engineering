import { describe, expect, it } from 'vitest'
import { validateWorkspaceModuleRegistry, workspaceModules } from '../lib/workspaceModules'
import { moduleRuntimeContracts } from '../modules/moduleRuntimeContracts'

describe('workspace module contract', () => {
  it('defines valid module and command metadata', () => {
    expect(validateWorkspaceModuleRegistry(workspaceModules, moduleRuntimeContracts)).toEqual([])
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
    ], { todo: { lifecycle: 'lazy', requiredServices: ['commands'] } }).some((error) => error.includes('does not belong'))).toBe(true)
  })
})


describe('workspace module lifecycle contract', () => {
  it('rejects implemented commands without the commands service', () => {
    expect(validateWorkspaceModuleRegistry(workspaceModules, {
      markdown: { lifecycle: 'persistent', requiredServices: ['files'] },
      todo: { lifecycle: 'lazy', requiredServices: ['storage', 'commands'] },
    }).some((error) => error.includes('without requiring the commands service'))).toBe(true)
  })

  it('rejects shell-capable modules without the terminal service', () => {
    expect(validateWorkspaceModuleRegistry(workspaceModules, {
      ...moduleRuntimeContracts,
      terminal: { lifecycle: 'lazy', requiredServices: ['commands'] },
    }).some((error) => error.includes('without requiring the terminal service'))).toBe(true)
  })

  it('rejects file-capable modules without the files service', () => {
    expect(validateWorkspaceModuleRegistry(workspaceModules, {
      markdown: { lifecycle: 'persistent', requiredServices: ['commands'] },
      todo: { lifecycle: 'lazy', requiredServices: ['storage', 'commands'] },
    }).some((error) => error.includes('without requiring the files service'))).toBe(true)
  })
})
