import { describe, expect, it, vi } from 'vitest'
import { coreDefaultBindings } from '../commands/defaults'
import { getCommand } from '../commands/registry'
import { registerShellCommands } from './shellCommands'
import type { CardManager } from './cardManager'

registerShellCommands({
  manager: () => ({ focused: null }) as CardManager,
  showError: vi.fn(),
})

describe('shared find commands', () => {
  it('keeps the original command metadata and shortcuts', () => {
    expect(getCommand('find.open')).toMatchObject({
      title: 'Find…',
      titleKey: 'cmd.find.open',
      scope: 'global',
      widgetSafe: true,
    })
    expect(getCommand('find.next')).toMatchObject({ title: 'Find Next', scope: 'global' })
    expect(getCommand('find.previous')).toMatchObject({ title: 'Find Previous', scope: 'global' })

    const byCommand = Object.fromEntries(coreDefaultBindings.map((b) => [b.command, b.key]))
    expect(byCommand['find.open']).toBe('Mod-f')
    expect(byCommand['find.next']).toBe('Mod-g')
    expect(byCommand['find.previous']).toBe('Mod-Shift-g')
  })

  it('dispatches to the focused card find capability', () => {
    const find = {
      open: vi.fn(() => true),
      next: vi.fn(() => true),
      previous: vi.fn(() => true),
    }
    const card = { find } as never
    expect(getCommand('find.open')?.run({ editor: null, card })).toBe(true)
    expect(getCommand('find.next')?.run({ editor: null, card })).toBe(true)
    expect(getCommand('find.previous')?.run({ editor: null, card })).toBe(true)
    expect(find.open).toHaveBeenCalledTimes(1)
    expect(find.next).toHaveBeenCalledTimes(1)
    expect(find.previous).toHaveBeenCalledTimes(1)
  })

  it('returns false when the focused card has no find capability', () => {
    const card = { kind: 'other' } as never
    expect(getCommand('find.open')?.run({ editor: null, card })).toBe(false)
    expect(getCommand('find.next')?.run({ editor: null, card })).toBe(false)
    expect(getCommand('find.previous')?.run({ editor: null, card })).toBe(false)
  })
})
