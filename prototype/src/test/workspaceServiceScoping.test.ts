import { describe, expect, it } from 'vitest'
import { createWorkspaceCommandService, scopeWorkspaceServices, type WorkspaceServices, type WorkspaceStorage } from '../lib/workspaceServices'
import { createWorkspaceFileService } from '../lib/workspaceFileService'

function memoryStorage(): WorkspaceStorage {
  const values = new Map<string, string>()
  return {
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => { values.set(key, value) },
    removeItem: async (key) => { values.delete(key) },
  }
}

function services(storage: WorkspaceStorage): WorkspaceServices {
  return {
    storage,
    commands: createWorkspaceCommandService(),
    files: createWorkspaceFileService(),
  }
}

describe('module-scoped workspace services', () => {
  it('rejects command registration outside the module namespace', () => {
    const scoped = scopeWorkspaceServices(services(memoryStorage()), 'todo', {
      lifecycle: 'lazy',
      requiredServices: ['commands'],
    })
    expect(() => scoped.commands.register('markdown.save', () => {})).toThrow('outside module namespace')
  })

  it('executes commands inside the module namespace', async () => {
    const scoped = scopeWorkspaceServices(services(memoryStorage()), 'todo', {
      lifecycle: 'lazy',
      requiredServices: ['commands'],
    })
    let called = false
    scoped.commands.register('todo.add', () => { called = true })
    await expect(scoped.commands.execute('todo.add')).resolves.toBe(true)
    expect(called).toBe(true)
  })

  it('namespaces storage writes while preserving legacy reads', async () => {
    const backing = memoryStorage()
    await backing.setItem('legacy-key', 'legacy')
    const scoped = scopeWorkspaceServices(services(backing), 'todo', {
      lifecycle: 'lazy',
      requiredServices: ['storage'],
    })

    await expect(scoped.storage.getItem('legacy-key')).resolves.toBe('legacy')
    await scoped.storage.setItem('new-key', 'new')
    await expect(backing.getItem('workspace.module.todo.new-key')).resolves.toBe('new')
    await expect(backing.getItem('new-key')).resolves.toBeNull()
  })

  it('omits services that are not required by the module contract', () => {
    const scoped = scopeWorkspaceServices(services(memoryStorage()), 'todo', {
      lifecycle: 'lazy',
      requiredServices: ['storage'],
    }) as Partial<WorkspaceServices>
    expect(scoped.storage).toBeDefined()
    expect(scoped.commands).toBeUndefined()
    expect(scoped.files).toBeUndefined()
  })
})
