import { describe, expect, it } from 'vitest'
import {
  activateModuleInLayout,
  closeLeafInLayout,
  collectLeaves,
  defaultWorkspaceLayout,
  firstLeaf,
  parseWorkspaceLayout,
  setWorkspaceLayoutMode,
  splitLeafInLayout,
} from '../lib/workspaceLayout'

const modules = ['markdown', 'calendar', 'todo', 'terminal', 'remote'] as const

describe('recursive workspace layout tree', () => {
  it('round-trips a valid split tree', () => {
    const layout = splitLeafInLayout(defaultWorkspaceLayout, 'leaf-1', 'columns', modules)
    expect(parseWorkspaceLayout(JSON.stringify(layout), modules)).toEqual(layout)
  })

  it('splits recursively and closes non-root leaves', () => {
    let layout = splitLeafInLayout(defaultWorkspaceLayout, 'leaf-1', 'columns', modules)
    layout = splitLeafInLayout(layout, layout.focusedLeafId, 'rows', modules)
    expect(collectLeaves(layout.root)).toHaveLength(3)
    const removable = collectLeaves(layout.root).find((leaf) => leaf.id !== firstLeaf(layout.root).id)!
    layout = closeLeafInLayout(layout, removable.id)
    expect(collectLeaves(layout.root).some((leaf) => leaf.id === removable.id)).toBe(false)
  })

  it('does not close the first persistent-host leaf', () => {
    const layout = splitLeafInLayout(defaultWorkspaceLayout, 'leaf-1', 'columns', modules)
    expect(closeLeafInLayout(layout, firstLeaf(layout.root).id)).toEqual(layout)
  })

  it('swaps duplicate lazy modules', () => {
    let layout = splitLeafInLayout(defaultWorkspaceLayout, 'leaf-1', 'columns', modules)
    layout = { ...layout, focusedLeafId: collectLeaves(layout.root)[1].id }
    layout = activateModuleInLayout(layout, 'markdown', ['markdown'])
    expect(firstLeaf(layout.root).activeModule).toBe('markdown')
  })

  it('pins persistent modules to the first leaf', () => {
    let layout = splitLeafInLayout(defaultWorkspaceLayout, 'leaf-1', 'columns', modules)
    layout = { ...layout, focusedLeafId: collectLeaves(layout.root)[1].id }
    layout = activateModuleInLayout(layout, 'markdown', ['markdown'])
    expect(firstLeaf(layout.root).activeModule).toBe('markdown')
  })

  it('rejects invalid trees', () => {
    expect(parseWorkspaceLayout('{"root":{"type":"leaf","id":"x","activeModule":"bad"},"focusedLeafId":"x"}', modules)).toBeNull()
  })

  it('single mode keeps the focused module in one root leaf', () => {
    let layout = splitLeafInLayout(defaultWorkspaceLayout, 'leaf-1', 'columns', modules)
    layout = setWorkspaceLayoutMode(layout, 'single', 'columns', modules)
    expect(collectLeaves(layout.root)).toHaveLength(1)
  })
})
