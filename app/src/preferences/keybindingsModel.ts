// Keybindings editor model (pure): row state for the preferences editor,
// record/unbind/reset operations, conflict detection, and canonical
// serialization of keybindings.json (ADR 0002 format — JSONC in, canonical
// JSON out; comments are dropped on write).

import { normalizeKey, isReserved, type BindingTable } from '../commands/keymap'
import type { Binding, KeybindingsFile, PlatformOS, Scope } from '../commands/types'
import { parseJsonc } from '../commands/jsonc'

export interface KeybindRow {
  commandId: string
  title: string
  scope: Scope
  /** Effective keys after merging user bindings over defaults. */
  keys: string[]
  /** True when any effective key differs from the command defaults. */
  modified: boolean
}

export interface CommandLike {
  id: string
  title?: string
  scope: Scope
  defaults?: Binding[]
}

/** Builds rows for every command that has a title (palette/menu-visible).
 * `effectiveTable` is the live merged table; `defaultTable` is the merge
 * with no user bindings — a row is "modified" when its keys differ. */
export function buildRows(
  commands: CommandLike[],
  effectiveTable: BindingTable,
  defaultTable: BindingTable,
): KeybindRow[] {
  const rows: KeybindRow[] = []
  for (const cmd of commands) {
    if (!cmd.title) continue
    const keys = effectiveTable
      .filter((e) => e.command === cmd.id)
      .map((e) => e.key)
      .sort()
    const defaults = defaultTable
      .filter((e) => e.command === cmd.id)
      .map((e) => e.key)
      .sort()
    const modified = JSON.stringify(keys) !== JSON.stringify(defaults)
    rows.push({ commandId: cmd.id, title: cmd.title, scope: cmd.scope, keys, modified })
  }
  return rows
}

/** Conflict: does `key` (in `scope`) belong to another command? Returns the
 * holder's command id or null. Scope-aware: a module binding only conflicts
 * within the same scope; globals conflict everywhere; a module binding
 * conflicts with a global holding the same key. */
export function conflictFor(
  table: { key: string; command: string; scope: Scope }[],
  key: string,
  scope: Scope,
  excludeCommand: string,
): string | null {
  for (const e of table) {
    if (e.command === excludeCommand || e.key !== key) continue
    if (e.scope === scope || e.scope === 'global' || scope === 'global') return e.command
  }
  return null
}

export type RecordResult =
  { kind: 'ok'; key: string } | { kind: 'reserved'; key: string } | { kind: 'invalid' }

/** Translates a keydown event into CM key notation, or rejects it. */
export function recordKeyEvent(
  e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean },
  os: PlatformOS,
): RecordResult {
  const key = e.key
  if (key === 'Escape') return { kind: 'invalid' } // caller treats Esc as cancel
  if (['Meta', 'Control', 'Alt', 'Shift'].includes(key)) return { kind: 'invalid' }
  // File notation (ADR 0002): `Mod` for the primary modifier (Cmd on
  // macOS, Ctrl elsewhere); modifier order Mod, Ctrl, Alt, Shift matches
  // the template's examples ("Mod-Shift-p", "Ctrl-Shift-s").
  const primary = os === 'mac' ? e.metaKey : e.ctrlKey
  const mods: string[] = []
  if (primary) mods.push('Mod')
  if (os === 'mac' && e.ctrlKey) mods.push('Ctrl')
  if (e.altKey) mods.push('Alt')
  if (e.shiftKey) mods.push('Shift')
  let base = key.length === 1 ? key.toLowerCase() : key
  if (base === ' ') base = 'Space'
  const raw = [...mods, base].join('-')
  let normalized: string
  try {
    normalized = normalizeKey(raw, os)
  } catch {
    return { kind: 'invalid' }
  }
  if (isReserved(normalized, os)) return { kind: 'reserved', key: raw }
  return { kind: 'ok', key: raw }
}

export interface EditorState {
  /** user bindings list being edited (canonical ADR 0002 entries). */
  bindings: Binding[]
}

/** Rebind: remove existing entries for (command, key) conflicts produced by
 * the same key on other commands is NOT automatic — conflicts are shown,
 * not resolved. Adds/replaces the binding for the command: all existing
 * entries naming this command+key are dropped first. */
export function bindKey(
  bindings: Binding[],
  command: string,
  key: string,
  scope?: Scope,
): Binding[] {
  const entry: Binding = { key, command }
  if (scope) entry.scope = scope
  return [...bindings, entry]
}

/** Unbind every effective key of the command (writes unbind entries for
 * default keys and drops user entries for it). */
export function unbindAll(
  bindings: Binding[],
  command: string,
  effectiveKeys: string[],
): Binding[] {
  const kept = bindings.filter((b) => b.command !== command)
  const unbinds: Binding[] = effectiveKeys.map((key) => ({ key, command, unbind: true }))
  return [...kept, ...unbinds]
}

/** Reset: drop every user entry naming the command (defaults reapply). */
export function resetCommand(bindings: Binding[], command: string): Binding[] {
  return bindings.filter((b) => b.command !== command)
}

/** Parses keybindings.json text (JSONC); corrupt/missing ⇒ empty list. */
export function parseUserBindings(text: string | null): Binding[] {
  if (!text) return []
  try {
    const parsed = parseJsonc(text) as KeybindingsFile
    if (!parsed || !Array.isArray(parsed.bindings)) return []
    return parsed.bindings.filter(
      (b) => b && typeof b.key === 'string' && typeof b.command === 'string',
    )
  } catch {
    return []
  }
}

/** True when the file text carries comments that a canonical rewrite would
 * silently drop (the GUI shows a one-time notice before the first write). */
export function fileHasComments(text: string | null): boolean {
  if (!text) return false
  return text !== undefined && /\/\/|\/\*/.test(stripStrings(text))
}

function stripStrings(text: string): string {
  return text.replace(/"(?:[^"\\]|\\.)*"/g, '""')
}

/** Canonical serialization: valid JSON, no comments, stable ordering.
 * Unrelated entries (commands the editor doesn't know) are preserved. */
export function serializeBindings(bindings: Binding[]): string {
  const file: KeybindingsFile = { version: 1, bindings }
  return JSON.stringify(file, null, 2) + '\n'
}

/** Round-trip helper: entries not mentioning any known command survive
 * editing operations untouched. */
export function unrelatedEntries(bindings: Binding[], knownIds: Set<string>): Binding[] {
  return bindings.filter((b) => !knownIds.has(b.command))
}
