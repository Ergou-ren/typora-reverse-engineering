import { describe, expect, it } from 'vitest'
import { createWorkspaceCommandService } from '../lib/workspaceServices'

describe('workspace command service', () => {
  it('registers, executes, and unregisters module commands', async () => {
    const commands = createWorkspaceCommandService()
    let payload: unknown = null
    const unregister = commands.register('todo.add', (value) => { payload = value })

    await expect(commands.execute('todo.add', 'write tests')).resolves.toBe(true)
    expect(payload).toBe('write tests')

    unregister()
    await expect(commands.execute('todo.add', 'write tests')).resolves.toBe(false)
  })
})
