import { describe, it, expect } from 'vitest'
import {
  buildRows,
  conflictEntry,
  conflictFor,
  recordKeyEvent,
  recordBinding,
  resolveRecordConflict,
  userConflicts,
  unbindAll,
  resetCommand,
  parseUserBindings,
  serializeBindings,
  fileHasComments,
  unrelatedEntries,
} from './keybindingsModel'
import { pdfCommands } from '../modules/pdf/commands'
import { mergeBindings, normalizeKey, type TableEntry } from '../commands/keymap'
import type { Scope } from '../commands/types'

const rows = (keys: string[], defaults: string[]) =>
  buildRows(
    [{ id: 'file.save', title: 'Save', scope: 'global' as const }],
    keys.map((key) => ({
      key,
      command: 'file.save',
      scope: 'global' as const,
      source: 'user' as const,
    })),
    defaults.map((key) => ({
      key,
      command: 'file.save',
      scope: 'global' as const,
      source: 'core' as const,
    })),
  )

describe('buildRows', () => {
  it('lists effective keys and flags modifications', () => {
    expect(rows(['Mod-s'], ['Mod-s'])[0].modified).toBe(false)
    expect(rows(['Mod-Shift-s'], ['Mod-s'])[0].modified).toBe(true)
    expect(rows([], ['Mod-s'])[0].keys).toEqual([])
  })
  it('skips commands without titles', () => {
    const r = buildRows([{ id: 'x', title: '', scope: 'global' as const }], [], [])
    expect(r).toEqual([])
  })
})

describe('conflictFor', () => {
  const table = [
    { key: 'Mod-s', command: 'file.save', scope: 'global' as const, source: 'core' as const },
    { key: 'Mod-s', command: 'file.saveAs', scope: 'global' as const, source: 'user' as const },
    {
      key: 'Mod-b',
      command: 'editor.bold',
      scope: 'module:markdown' as const,
      source: 'module' as const,
    },
  ]
  it('finds the holder of a conflicting key', () => {
    expect(conflictFor(table, 'Mod-s', 'global', 'file.save')).toBe('file.saveAs')
    expect(conflictFor(table, 'Mod-s', 'global', 'file.saveAs')).toBe('file.save')
  })
  it('no conflict with self or different keys', () => {
    expect(conflictFor(table, 'Mod-s', 'global', 'file.save')).not.toBe('file.save')
    expect(conflictFor(table, 'Mod-x', 'global', 'file.save')).toBeNull()
  })
  it('global keys conflict into module scopes but not vice versa', () => {
    expect(conflictFor(table, 'Mod-s', 'module:markdown', 'other')).toBe('file.save')
    expect(conflictFor(table, 'Mod-b', 'global', 'other')).toBe('editor.bold')
    // two different module scopes don't conflict — same scope does
    expect(conflictFor(table, 'Mod-b', 'module:markdown', 'other')).toBe('editor.bold')
  })
})

const scopedCommands = new Map<string, Scope>([
  ['file.save', 'global'],
  ['file.saveAs', 'global'],
  ['file.open', 'global'],
  ['editor.undo', 'module:markdown'],
  ['pdf.zoomFit', 'card:pdf'],
])

describe('conflictEntry', () => {
  const table: TableEntry[] = [
    { key: 'Meta-z', command: 'editor.undo', scope: 'module:markdown', source: 'module' },
    { key: 'Meta-0', command: 'pdf.zoomFit', scope: 'card:pdf', source: 'module' },
  ]
  it('returns the holder entry with its source', () => {
    expect(conflictEntry(table, 'Meta-z', 'module:markdown', 'file.save')).toMatchObject({
      command: 'editor.undo',
      source: 'module',
    })
  })
  it('ignores scopes that cannot be active together', () => {
    expect(conflictEntry(table, 'Meta-z', 'module:other', 'file.save')).toBeNull()
    expect(conflictEntry(table, 'Meta-0', 'module:markdown', 'file.save')).toBeNull()
  })
  it('globals conflict with scoped keys in both directions', () => {
    expect(conflictEntry(table, 'Meta-z', 'global', 'file.save')?.command).toBe('editor.undo')
    const globals: TableEntry[] = [
      { key: 'Meta-k', command: 'palette.toggle', scope: 'global', source: 'core' },
    ]
    expect(conflictEntry(globals, 'Meta-k', 'card:pdf', 'other')?.command).toBe('palette.toggle')
  })
})

describe('recordKeyEvent', () => {
  const ev = (
    key: string,
    mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {},
  ) => ({
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...mods,
  })
  it('translates combinations into CM notation', () => {
    expect(recordKeyEvent(ev('s', { metaKey: true }), 'mac')).toEqual({
      kind: 'ok',
      key: 'Mod-s',
      normalized: 'Meta-s',
    })
    expect(recordKeyEvent(ev('S', { metaKey: true, shiftKey: true }), 'mac')).toEqual({
      kind: 'ok',
      key: 'Mod-Shift-s',
      normalized: 'Shift-Meta-s',
    })
  })
  it('rejects bare modifiers as invalid', () => {
    expect(recordKeyEvent(ev('Meta', { metaKey: true }), 'mac')).toEqual({ kind: 'invalid' })
  })
  it('rejects reserved system keys', () => {
    const r = recordKeyEvent(ev('q', { metaKey: true }), 'mac')
    expect(r.kind).toBe('reserved')
  })
})

describe('editing operations', () => {
  it('unbindAll writes unbind entries for every effective key', () => {
    const out = unbindAll([], 'file.save', ['Mod-s'])
    expect(out).toEqual([{ key: 'Mod-s', command: 'file.save', unbind: true }])
  })
  it('resetCommand drops all entries for the command', () => {
    const bindings = [
      { key: 'Mod-a', command: 'file.save' },
      { key: 'Mod-b', command: 'file.open' },
    ]
    expect(resetCommand(bindings, 'file.save')).toEqual([{ key: 'Mod-b', command: 'file.open' }])
  })
})

describe('recording conflicts', () => {
  const defaults: TableEntry[] = [
    { key: 'Shift-Meta-s', command: 'file.save', scope: 'global', source: 'core' },
  ]
  const saveAs = {
    command: 'file.saveAs',
    key: 'Mod-Shift-s',
    scope: 'global' as const,
    os: 'mac' as const,
    commandScopes: scopedCommands,
    defaults,
  }

  it('binds a free key and replaces a duplicate in either notation', () => {
    const once = recordBinding([], { ...saveAs, key: 'Mod-u' })
    expect(once).toEqual([{ key: 'Mod-u', command: 'file.saveAs', scope: 'global' }])
    expect(recordBinding(once, { ...saveAs, key: 'Mod-u' })).toEqual(once)
    const renamed = recordBinding(once, { ...saveAs, key: 'Meta-u' })
    expect(renamed).toEqual([{ key: 'Meta-u', command: 'file.saveAs', scope: 'global' }])
    expect(parseUserBindings(serializeBindings(renamed))).toHaveLength(1)
  })

  it('cancel leaves the user bindings untouched', () => {
    const before = [{ key: 'Mod-Shift-s', command: 'file.save', scope: 'global' as const }]
    const holder = conflictEntry(defaults, 'Shift-Meta-s', 'global', 'file.saveAs')!
    expect(resolveRecordConflict(before, 'cancel', { ...saveAs, holder })).toEqual(before)
  })

  it('replace unbinds a default holder and leaves one claim after merging', () => {
    const holder = conflictEntry(defaults, 'Shift-Meta-s', 'global', 'file.saveAs')!
    const out = resolveRecordConflict([], 'replace', { ...saveAs, holder })
    expect(out).toEqual([
      { key: 'Shift-Meta-s', command: 'file.save', scope: 'global', unbind: true },
      { key: 'Mod-Shift-s', command: 'file.saveAs', scope: 'global' },
    ])
    const merged = mergeBindings({
      core: [{ key: 'Mod-Shift-s', command: 'file.save' }],
      modules: [],
      user: out,
      os: 'mac',
      commandIds: new Set(['file.save', 'file.saveAs']),
      commandScopes: scopedCommands,
    })
    expect(merged.table).toEqual([
      { key: 'Shift-Meta-s', command: 'file.saveAs', scope: 'global', source: 'user' },
    ])
    const parsed = parseUserBindings(serializeBindings(out))
    const claims = parsed
      .filter((b) => !b.unbind)
      .map((b) => `${normalizeKey(b.key, 'mac')}|${b.command}|${b.scope}`)
    expect(new Set(claims).size).toBe(claims.length)
  })

  it('replace drops the user entry of the holder', () => {
    const before = [{ key: 'Mod-t', command: 'file.save', scope: 'global' as const }]
    const table: TableEntry[] = [
      { key: 'Meta-t', command: 'file.save', scope: 'global', source: 'user' },
    ]
    const holder = conflictEntry(table, 'Meta-t', 'global', 'file.saveAs')!
    expect(resolveRecordConflict(before, 'replace', { ...saveAs, key: 'Mod-t', holder })).toEqual([
      { key: 'Mod-t', command: 'file.saveAs', scope: 'global' },
    ])
  })

  it('allows the same key in scopes that cannot be active together', () => {
    const table: TableEntry[] = [
      { key: 'Meta-0', command: 'pdf.zoomFit', scope: 'card:pdf', source: 'module' },
    ]
    expect(conflictEntry(table, 'Meta-0', 'module:markdown', 'editor.undo')).toBeNull()
    expect(
      recordBinding([{ key: 'Meta-0', command: 'pdf.zoomFit', scope: 'card:pdf' }], {
        ...saveAs,
        command: 'editor.undo',
        key: 'Mod-0',
        scope: 'module:markdown',
      }),
    ).toEqual([
      { key: 'Meta-0', command: 'pdf.zoomFit', scope: 'card:pdf' },
      { key: 'Mod-0', command: 'editor.undo', scope: 'module:markdown' },
    ])
  })
})

describe('userConflicts', () => {
  it('flags a hand-written entry that lost to an earlier entry', () => {
    const user = [
      { key: 'Mod-t', command: 'file.save' },
      { key: 'Mod-t', command: 'file.saveAs' },
    ]
    const effective: TableEntry[] = [
      { key: 'Meta-t', command: 'file.save', scope: 'global', source: 'user' },
    ]
    const out = userConflicts(user, effective, [], 'mac', scopedCommands)
    expect(out.get('file.saveAs')).toEqual([{ key: 'Meta-t', command: 'file.save' }])
    expect(out.has('file.save')).toBe(false)
  })

  it('flags an entry that shadows a default', () => {
    const user = [{ key: 'Mod-Shift-s', command: 'file.saveAs' }]
    const defaults: TableEntry[] = [
      { key: 'Shift-Meta-s', command: 'file.save', scope: 'global', source: 'core' },
    ]
    const effective: TableEntry[] = [
      { key: 'Shift-Meta-s', command: 'file.saveAs', scope: 'global', source: 'user' },
    ]
    expect(
      userConflicts(user, effective, defaults, 'mac', scopedCommands).get('file.saveAs'),
    ).toEqual([{ key: 'Shift-Meta-s', command: 'file.save' }])
  })

  it('ignores unbind entries and scopes that cannot be active together', () => {
    const user = [
      { key: 'Mod-t', command: 'file.save', unbind: true },
      { key: 'Mod-0', command: 'editor.undo', scope: 'module:markdown' as const },
    ]
    const defaults: TableEntry[] = [
      { key: 'Meta-0', command: 'pdf.zoomFit', scope: 'card:pdf', source: 'module' },
    ]
    const effective: TableEntry[] = [
      ...defaults,
      { key: 'Meta-0', command: 'editor.undo', scope: 'module:markdown', source: 'user' },
    ]
    expect(userConflicts(user, effective, defaults, 'mac', scopedCommands).size).toBe(0)
  })

  it('does not flag a default that the file explicitly unbinds', () => {
    const user = [
      { key: 'Shift-Meta-s', command: 'file.save', scope: 'global' as const, unbind: true },
      { key: 'Mod-Shift-s', command: 'file.saveAs', scope: 'global' as const },
    ]
    const defaults: TableEntry[] = [
      { key: 'Shift-Meta-s', command: 'file.save', scope: 'global', source: 'core' },
    ]
    const effective: TableEntry[] = [
      { key: 'Shift-Meta-s', command: 'file.saveAs', scope: 'global', source: 'user' },
    ]
    expect(userConflicts(user, effective, defaults, 'mac', scopedCommands).size).toBe(0)
  })
})

describe('file parsing and serialization', () => {
  it('resets a legacy Tab unbinding independently of whole-line indentation', () => {
    const line = { key: 'Mod-]', command: 'editor.indentMore', unbind: true }
    const tab = { ...line, key: 'Tab', scope: 'module:markdown' as const }
    const parsed = parseUserBindings(serializeBindings([line, tab]))
    expect(resetCommand(parsed, 'editor.insertTab')).toEqual([line])
    expect(resetCommand(parsed, 'editor.indentMore')).toEqual([
      { ...tab, command: 'editor.insertTab' },
    ])
  })

  it('parses JSONC with comments', () => {
    const text = '{ // hi\n "version": 1, "bindings": [{ "key": "Mod-a", "command": "x" }] }'
    expect(parseUserBindings(text)).toEqual([{ key: 'Mod-a', command: 'x' }])
  })
  it('corrupt files yield an empty list', () => {
    expect(parseUserBindings('{{{')).toEqual([])
    expect(parseUserBindings(null)).toEqual([])
  })
  it('serialize round-trips and drops comments', () => {
    const bindings = [{ key: 'Mod-a', command: 'x' }]
    const out = serializeBindings(bindings)
    expect(out).not.toContain('//')
    expect(parseUserBindings(out)).toEqual(bindings)
  })
  it('detects comments needing the one-time notice', () => {
    expect(fileHasComments('{ // c\n }')).toBe(true)
    expect(fileHasComments('{ "a": "// not a comment inside a string" }')).toBe(false)
    expect(fileHasComments(null)).toBe(false)
  })
  it('preserves entries for unknown commands', () => {
    const bindings = [
      { key: 'Mod-a', command: 'plugin.future' },
      { key: 'Mod-b', command: 'file.save' },
    ]
    const kept = unrelatedEntries(bindings, new Set(['file.save']))
    expect(kept).toEqual([{ key: 'Mod-a', command: 'plugin.future' }])
  })
})

describe('PDF shortcut metadata in Preferences', () => {
  it('lists PDF commands with default bindings without loading pdf.js', () => {
    const { commands, bindings } = pdfCommands()
    const commandIds = new Set(commands.map((c) => c.id))
    const commandScopes = new Map(commands.map((c) => [c.id, c.scope]))
    const merged = mergeBindings({
      core: [],
      modules: bindings,
      user: [],
      os: 'mac',
      commandIds,
      commandScopes,
    })
    expect(merged.warnings).toEqual([])
    const rows = buildRows(
      commands.map((c) => ({ id: c.id, title: c.title, scope: c.scope })),
      merged.table,
      merged.table,
    )
    expect(rows.map((r) => ({ id: r.commandId, scope: r.scope, keys: r.keys }))).toEqual([
      { id: 'pdf.zoomIn', scope: 'card:pdf', keys: ['Meta-='] },
      { id: 'pdf.zoomOut', scope: 'card:pdf', keys: ['Meta--'] },
      { id: 'pdf.zoomFit', scope: 'card:pdf', keys: ['Meta-0'] },
      { id: 'pdf.exportAnnotations', scope: 'card:pdf', keys: [] },
      { id: 'pdf.annotationSave', scope: 'card:pdf', keys: ['Meta-Enter'] },
    ])
  })
})
