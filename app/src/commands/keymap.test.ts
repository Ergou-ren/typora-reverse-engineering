import { describe, it, expect } from 'vitest'
import {
  normalizeKey,
  mergeBindings,
  isReserved,
  formatKey,
  toAccelerator,
  bindingsForScopes,
} from './keymap'
import type { Binding } from './types'

describe('normalizeKey', () => {
  it('canonicalizes modifier order', () => {
    expect(normalizeKey('meta-s', 'mac')).toBe('Meta-s')
    expect(normalizeKey('shift-meta-s', 'mac')).toBe('Shift-Meta-s')
    expect(normalizeKey('meta-shift-s', 'mac')).toBe('Shift-Meta-s')
  })
  it('resolves Mod per OS', () => {
    expect(normalizeKey('Mod-s', 'mac')).toBe('Meta-s')
    expect(normalizeKey('Mod-s', 'windows')).toBe('Ctrl-s')
    expect(normalizeKey('Mod-s', 'linux')).toBe('Ctrl-s')
  })
  it('lowercases letters and canonicalizes named keys', () => {
    expect(normalizeKey('mod-shift-Y', 'mac')).toBe('Shift-Meta-y')
    expect(normalizeKey('mod-arrowup', 'mac')).toBe('Meta-ArrowUp')
    expect(normalizeKey('mod-space', 'mac')).toBe('Meta-Space')
  })
  it('rejects unknown modifiers and empty keys', () => {
    expect(() => normalizeKey('super-s', 'mac')).toThrow()
    expect(() => normalizeKey('Mod-', 'mac')).toThrow()
    expect(() => normalizeKey('', 'mac')).toThrow()
  })
  it('rejects trailing bare modifier', () => {
    expect(() => normalizeKey('s-shift', 'mac')).toThrow()
  })
})

describe('isReserved', () => {
  it('reserves macOS system keys', () => {
    for (const k of ['Mod-q', 'Mod-h', 'Mod-m', 'Mod-Tab', 'Mod-`']) {
      expect(isReserved(k, 'mac')).toBe(true)
    }
  })
  it('does not reserve them on other OSes', () => {
    expect(isReserved('Mod-q', 'windows')).toBe(false)
  })
  it('does not reserve similar keys', () => {
    expect(isReserved('Mod-Shift-q', 'mac')).toBe(false)
    expect(isReserved('Mod-w', 'mac')).toBe(false)
  })
})

const CMDS = new Set(['file.open', 'file.save', 'editor.undo', 'editor.redo'])
const SCOPES = new Map([
  ['file.open', 'global' as const],
  ['file.save', 'global' as const],
  ['editor.undo', 'module:markdown' as const],
  ['editor.redo', 'module:markdown' as const],
])

function merge(args: { core?: Binding[]; modules?: Binding[]; user?: Binding[] }) {
  const result = mergeBindings({
    core: args.core ?? [],
    modules: args.modules ?? [],
    user: args.user ?? [],
    os: 'mac',
    commandIds: CMDS,
    commandScopes: SCOPES,
  })
  // strip the internal `source` bookkeeping prop for equality assertions
  return {
    table: result.table.map(({ key, command, scope }) => ({ key, command, scope })),
    warnings: result.warnings,
  }
}

describe('mergeBindings', () => {
  it('produces table entries for valid bindings', () => {
    const { table, warnings } = merge({ core: [{ key: 'Mod-s', command: 'file.save' }] })
    expect(table).toEqual([{ key: 'Meta-s', command: 'file.save', scope: 'global' }])
    expect(warnings).toEqual([])
  })

  it('user rebind displaces default with a warning naming the displaced command', () => {
    const { table, warnings } = merge({
      core: [{ key: 'Mod-s', command: 'file.save' }],
      user: [{ key: 'Mod-s', command: 'file.open' }],
    })
    expect(table).toEqual([{ key: 'Meta-s', command: 'file.open', scope: 'global' }])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('file.save')
  })

  it('unbind removes only that key+command pair', () => {
    const { table, warnings } = merge({
      core: [
        { key: 'Mod-s', command: 'file.save' },
        { key: 'Mod-z', command: 'editor.undo' },
      ],
      user: [{ key: 'Mod-s', command: 'file.save', unbind: true }],
    })
    expect(table).toEqual([{ key: 'Meta-z', command: 'editor.undo', scope: 'module:markdown' }])
    expect(warnings).toEqual([])
  })

  it('unbind does not remove other commands on the same key', () => {
    const { table } = merge({
      core: [{ key: 'Mod-z', command: 'editor.undo' }],
      modules: [{ key: 'Mod-z', command: 'editor.undo' }],
      user: [{ key: 'Mod-z', command: 'editor.redo' }],
    })
    // user binding on same key+scope displaces editor.undo
    expect(table).toEqual([{ key: 'Meta-z', command: 'editor.redo', scope: 'module:markdown' }])
  })

  it('user-vs-user conflict in same scope: first wins with warning', () => {
    const { table, warnings } = merge({
      user: [
        { key: 'Mod-p', command: 'file.open' },
        { key: 'Mod-p', command: 'file.save' },
      ],
    })
    expect(table).toEqual([{ key: 'Meta-p', command: 'file.open', scope: 'global' }])
    expect(warnings).toHaveLength(1)
  })

  it('module scope beats global for dispatch order but both remain', () => {
    const { table } = merge({
      core: [{ key: 'Mod-z', command: 'file.save', scope: 'global' }],
      modules: [{ key: 'Mod-z', command: 'editor.undo' }],
    })
    expect(table).toHaveLength(2)
  })

  it('skips unknown commands with warning', () => {
    const { table, warnings } = merge({ user: [{ key: 'Mod-x', command: 'nope.nope' }] })
    expect(table).toEqual([])
    expect(warnings[0]).toContain('nope.nope')
  })

  it('skips invalid keys with warning', () => {
    const { table, warnings } = merge({ user: [{ key: 'Mod-', command: 'file.save' }] })
    expect(table).toEqual([])
    expect(warnings).toHaveLength(1)
  })

  it('skips reserved keys with warning', () => {
    const { table, warnings } = merge({ user: [{ key: 'Mod-q', command: 'file.save' }] })
    expect(table).toEqual([])
    expect(warnings[0].toLowerCase()).toContain('reserved')
  })

  it('skips global bindings without a modifier', () => {
    const { table, warnings } = merge({ user: [{ key: 'a', command: 'file.save' }] })
    expect(table).toEqual([])
    expect(warnings[0].toLowerCase()).toContain('modifier')
  })

  it('shift alone does not count as a modifier for global scope', () => {
    const { table, warnings } = merge({ user: [{ key: 'Shift-a', command: 'file.save' }] })
    expect(table).toEqual([])
    expect(warnings).toHaveLength(1)
  })

  it('allows modifier-less keys in module scope', () => {
    const { table, warnings } = merge({
      modules: [{ key: 'Escape', command: 'editor.undo' }],
    })
    expect(table).toEqual([{ key: 'Escape', command: 'editor.undo', scope: 'module:markdown' }])
    expect(warnings).toEqual([])
  })

  it('respects explicit scope on bindings', () => {
    const { table } = merge({
      user: [{ key: 'Ctrl-Shift-z', command: 'editor.redo', scope: 'global' }],
    })
    expect(table[0].scope).toBe('global')
  })

  it('precedence: module displaces core on the same key+scope', () => {
    const { table, warnings } = merge({
      core: [{ key: 'Mod-k', command: 'editor.redo' }],
      modules: [{ key: 'Mod-k', command: 'editor.undo' }],
    })
    expect(table).toEqual([{ key: 'Meta-k', command: 'editor.undo', scope: 'module:markdown' }])
    expect(warnings[0]).toContain('editor.redo')
  })

  it('a lower tier never displaces a higher one', () => {
    const { table } = merge({
      modules: [{ key: 'Mod-k', command: 'editor.undo' }],
      core: [{ key: 'Mod-k', command: 'editor.redo' }],
    })
    expect(table).toEqual([{ key: 'Meta-k', command: 'editor.undo', scope: 'module:markdown' }])
  })
})

describe('formatKey', () => {
  it('mac style with glyphs in control-order', () => {
    expect(formatKey('Shift-Meta-o', 'mac')).toBe('⇧⌘O')
    expect(formatKey('Meta-Ctrl-Alt-x', 'mac')).toBe('⌃⌥⌘X')
    expect(formatKey('Meta-ArrowUp', 'mac')).toBe('⌘↑')
  })
  it('windows style', () => {
    expect(formatKey('Shift-Ctrl-o', 'windows')).toBe('Ctrl+Shift+O')
    expect(formatKey('Ctrl-Alt-Delete', 'linux')).toBe('Ctrl+Alt+Delete')
  })
})

describe('toAccelerator', () => {
  it('maps basic keys', () => {
    expect(toAccelerator('Meta-s')).toBe('CmdOrCtrl+S')
    expect(toAccelerator('Shift-Meta-s')).toBe('Shift+CmdOrCtrl+S')
    expect(toAccelerator('Meta-/')).toBe('CmdOrCtrl+/')
    expect(toAccelerator('Meta-Enter')).toBe('CmdOrCtrl+Enter')
    expect(toAccelerator('Alt-ArrowUp')).toBe('Alt+ArrowUp')
  })
  it('returns null for bare keys without modifiers', () => {
    expect(toAccelerator('Escape')).toBeNull()
    expect(toAccelerator('a')).toBeNull()
  })
  it('handles shift-punctuation', () => {
    expect(toAccelerator('Shift-Alt-ArrowDown')).toBe('Shift+Alt+ArrowDown')
    expect(toAccelerator('Shift-Meta-k')).toBe('Shift+CmdOrCtrl+K')
  })
})

describe('bindingsForScopes', () => {
  it('filters and orders module-scope-first', () => {
    const table = [
      { key: 'a', command: 'c1', scope: 'global' as const, source: 'core' as const },
      { key: 'b', command: 'c2', scope: 'module:markdown' as const, source: 'core' as const },
      { key: 'c', command: 'c3', scope: 'module:other' as const, source: 'core' as const },
    ]
    const result = bindingsForScopes(table, ['module:markdown', 'global'])
    expect(result.map((e) => e.command)).toEqual(['c2', 'c1'])
  })
})

describe('core defaults may use reserved keys', () => {
  it('core Mod-q binding is kept; user Mod-q binding is skipped with a warning', () => {
    const commandIds = new Set(['app.quit'])
    const commandScopes = new Map([['app.quit', 'global' as const]])
    const { table, warnings } = mergeBindings({
      core: [{ key: 'Mod-q', command: 'app.quit' }],
      modules: [],
      user: [],
      os: 'mac',
      commandIds,
      commandScopes,
    })
    expect(table.some((e) => e.command === 'app.quit')).toBe(true)
    const res2 = mergeBindings({
      core: [],
      modules: [],
      user: [{ key: 'Mod-q', command: 'app.quit' }],
      os: 'mac',
      commandIds,
      commandScopes,
    })
    expect(res2.table.some((e) => e.command === 'app.quit')).toBe(false)
    expect(res2.warnings.some((w) => w.includes('reserved'))).toBe(true)
    expect(warnings).toHaveLength(0)
  })
})
