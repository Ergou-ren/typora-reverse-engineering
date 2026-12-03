import { describe, expect, it } from 'vitest'
import { validateWorkspaceModulePlugins, workspaceModulePluginRegistry } from '../modules/workspaceModulePlugins'
import { workspaceModules } from '../lib/workspaceModules'

describe('workspace module plugin registry', () => {
  it('registers valid built-in plugins', () => {
    expect(workspaceModulePluginRegistry.byId.markdown?.definition.id).toBe('markdown')
    expect(workspaceModulePluginRegistry.byId.todo?.runtime.lifecycle).toBe('lazy')
  })

  it('rejects duplicate plugin ids', () => {
    const plugin = workspaceModulePluginRegistry.byId.markdown!
    expect(validateWorkspaceModulePlugins([plugin, plugin]).some((error) => error.includes('duplicate module plugin id'))).toBe(true)
  })

  it('rejects mismatched plugin definitions', () => {
    const plugin = workspaceModulePluginRegistry.byId.markdown!
    const mismatched = { ...plugin, definition: workspaceModules.find((module) => module.id === 'todo')! }
    expect(validateWorkspaceModulePlugins([mismatched]).some((error) => error.includes('mismatched definition'))).toBe(true)
  })
})
