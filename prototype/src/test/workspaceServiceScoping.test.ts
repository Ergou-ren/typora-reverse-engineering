import { describe, expect, it } from 'vitest'
import { createWorkspaceCommandService, scopeWorkspaceServices, type WorkspaceServices, type WorkspaceStorage } from '../lib/workspaceServices'
import { createWorkspaceFileService } from '../lib/workspaceFileService'
import { createWorkspaceTerminalService } from '../lib/workspaceTerminalService'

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
    terminal: createWorkspaceTerminalService(),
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


  it('injects the module id into scoped file service operations', async () => {
    const contexts: unknown[] = []
    const base = services(memoryStorage())
    base.files = {
      openMarkdown: async (context) => { contexts.push(context); return { kind: 'cancelled' } },
      writeMarkdown: async (_handle, _content, context) => { contexts.push(context); return { name: 'x.md', modifiedAt: null } },
      saveMarkdownAs: async (_name, _content, context) => { contexts.push(context); return { kind: 'cancelled' } },
      chooseAssetsDirectory: async (context) => { contexts.push(context); return { kind: 'cancelled' } },
      openDroppedMarkdown: async (_file, context) => { contexts.push(context); return { kind: 'cancelled' } },
      subscribeOpenMarkdownFile: (_listener, context) => { contexts.push(context); return () => {} },
    }
    const scoped = scopeWorkspaceServices(base, 'markdown', {
      lifecycle: 'persistent',
      requiredServices: ['files'],
    })

    await scoped.files.openMarkdown()
    await scoped.files.chooseAssetsDirectory()
    expect(contexts).toEqual([{ moduleId: 'markdown' }, { moduleId: 'markdown' }])
  })

  it('omits services that are not required by the module contract', () => {
    const scoped = scopeWorkspaceServices(services(memoryStorage()), 'todo', {
      lifecycle: 'lazy',
      requiredServices: ['storage'],
    }) as Partial<WorkspaceServices>
    expect(scoped.storage).toBeDefined()
    expect(scoped.commands).toBeUndefined()
    expect(scoped.files).toBeUndefined()
    expect(scoped.terminal).toBeUndefined()
  })

  it('injects the terminal service only when required by the module contract', () => {
    const scoped = scopeWorkspaceServices(services(memoryStorage()), 'terminal', {
      lifecycle: 'lazy',
      requiredServices: ['terminal'],
    }) as Partial<WorkspaceServices>
    expect(scoped.terminal).toBeDefined()
    expect(scoped.storage).toBeUndefined()
    expect(scoped.commands).toBeUndefined()
  })
})
