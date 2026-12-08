import { describe, it, expect } from 'vitest'
import {
  buildRows,
  conflictFor,
  recordKeyEvent,
  bindKey,
  unbindAll,
  resetCommand,
  parseUserBindings,
  serializeBindings,
  fileHasComments,
  unrelatedEntries,
} from './keybindingsModel'
import { pdfCommands } from '../modules/pdf/commands'
import { mergeBindings } from '../commands/keymap'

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
    expect(recordKeyEvent(ev('s', { metaKey: true }), 'mac')).toEqual({ kind: 'ok', key: 'Mod-s' })
    expect(recordKeyEvent(ev('S', { metaKey: true, shiftKey: true }), 'mac')).toEqual({
      kind: 'ok',
      key: 'Mod-Shift-s',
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
  it('bindKey appends an entry', () => {
    const out = bindKey([], 'file.save', 'Mod-Shift-s')
    expect(out).toEqual([{ key: 'Mod-Shift-s', command: 'file.save' }])
  })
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

describe('file parsing and serialization', () => {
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
