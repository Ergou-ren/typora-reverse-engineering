import { describe, expect, it } from 'vitest'
import {
  activateModuleInLayout,
  defaultWorkspaceLayout,
  normalizeWorkspaceLayout,
  parseWorkspaceLayout,
  setWorkspaceLayoutMode,
} from '../lib/workspaceLayout'

const modules = ['markdown', 'calendar', 'todo', 'terminal', 'remote'] as const

describe('workspace layout state', () => {
  it('round-trips a valid split layout', () => {
    const layout = setWorkspaceLayoutMode(defaultWorkspaceLayout, 'split', 'rows')
    const parsed = parseWorkspaceLayout(JSON.stringify(layout), modules)
    expect(parsed).toEqual(layout)
  })

  it('rejects invalid module ids', () => {
    expect(normalizeWorkspaceLayout({
      mode: 'single',
      orientation: 'columns',
      focusedPane: 0,
      panes: [{ activeModule: 'bad' }, { activeModule: 'todo' }],
    }, modules)).toBeNull()
  })

  it('deduplicates split panes', () => {
    const parsed = normalizeWorkspaceLayout({
      mode: 'split',
      orientation: 'columns',
      focusedPane: 1,
      panes: [{ activeModule: 'markdown' }, { activeModule: 'markdown' }],
    }, modules)
    expect(parsed?.panes[1].activeModule).not.toBe('markdown')
  })

  it('swaps duplicate lazy modules instead of duplicating them', () => {
    const layout = {
      ...setWorkspaceLayoutMode(defaultWorkspaceLayout, 'split', 'columns'),
      focusedPane: 1 as const,
      panes: [{ activeModule: 'todo' as const }, { activeModule: 'terminal' as const }] as [{ activeModule: 'todo' }, { activeModule: 'terminal' }],
    }
    const next = activateModuleInLayout(layout, 'todo', ['markdown'])
    expect(next.panes[0].activeModule).toBe('terminal')
    expect(next.panes[1].activeModule).toBe('todo')
  })

  it('pins persistent modules to the first pane', () => {
    const layout = {
      ...setWorkspaceLayoutMode(defaultWorkspaceLayout, 'split', 'columns'),
      focusedPane: 1 as const,
      panes: [{ activeModule: 'todo' as const }, { activeModule: 'terminal' as const }] as [{ activeModule: 'todo' }, { activeModule: 'terminal' }],
    }
    const next = activateModuleInLayout(layout, 'markdown', ['markdown'])
    expect(next.panes[0].activeModule).toBe('markdown')
    expect(next.panes[1].activeModule).toBe('todo')
  })
})
