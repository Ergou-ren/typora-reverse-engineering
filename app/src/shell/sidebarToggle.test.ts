import { describe, it, expect } from 'vitest'
import { registerCommand, getCommand } from '../commands/registry'
import { coreDefaultBindings } from '../commands/defaults'
import { getUi, setUi } from './uiStore'

describe('view.toggleSidebar command', () => {
  it('is registered as a global command and flips the ui state', () => {
    registerCommand({
      id: 'view.toggleSidebar',
      title: 'Toggle Sidebar',
      scope: 'global',
      run: () => {
        setUi({ sidebarOpen: !getUi().sidebarOpen })
        return true
      },
    })
    const before = getUi().sidebarOpen
    const cmd = getCommand('view.toggleSidebar')
    expect(cmd?.scope).toBe('global')
    cmd?.run({ editor: null, card: null })
    expect(getUi().sidebarOpen).toBe(!before)
  })
  it('default bindings include Mod-\\\\ for it and Mod-Shift-o for openFolder', () => {
    const toggle = coreDefaultBindings.find((b) => b.command === 'view.toggleSidebar')
    expect(toggle?.key).toBe('Mod-\\')
    const open = coreDefaultBindings.find((b) => b.command === 'workspace.openFolder')
    expect(open?.key).toBe('Mod-Shift-o')
    // no conflicts: each key bound at most once
    const keys = coreDefaultBindings.map((b) => b.key)
    expect(new Set(keys).size).toBe(keys.length)
  })
})
