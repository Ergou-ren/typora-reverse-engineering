// Keybindings editor model (pure): row state for the preferences editor,
// record/unbind/reset operations, conflict detection, and canonical
// serialization of keybindings.json (ADR 0002 format — JSONC in, canonical
// JSON out; comments are dropped on write).

import {
  normalizeKey,
  isReserved,
  migrateTabUnbinding,
  type BindingTable,
  type TableEntry,
} from '../commands/keymap'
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

/** Entry that a new binding of `key` (normalized) to `scope` would collide
 * with: another command in the same scope, a global binding when the new one
 * is scoped, or a scoped binding when the new one is global. Generic so
 * callers get the full table entry back (for "replace"). */
export function conflictEntry<T extends { key: string; command: string; scope: Scope }>(
  table: readonly T[],
  key: string,
  scope: Scope,
  excludeCommand: string,
): T | null {
  for (const e of table) {
    if (e.command === excludeCommand || e.key !== key) continue
    if (e.scope === scope || e.scope === 'global' || scope === 'global') return e
  }
  return null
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
  return conflictEntry(table, key, scope, excludeCommand)?.command ?? null
}

/** A user entry that already conflicts with another command in
 * keybindings.json, keyed by the command that holds the conflicting key. */
export interface RowConflict {
  /** Normalized key. */
  key: string
  /** Command id currently holding the key. */
  command: string
}

/** Conflicts already present in the hand-written file, per command: user
 * entries that claim a key another command holds in a scope that can be
 * active at the same time — an earlier user entry (first wins in the merge)
 * or a default the entry shadows. */
export function userConflicts(
  userBindings: Binding[],
  effectiveTable: BindingTable,
  defaults: BindingTable,
  os: PlatformOS,
  commandScopes: Map<string, Scope>,
): Map<string, RowConflict[]> {
  const out = new Map<string, RowConflict[]>()
  const seen = new Set<string>()
  // Defaults the file explicitly unbinds are not claims any more (that is
  // what the editor writes when a recording is resolved with "replace").
  const unbound = new Set<string>()
  const claimId = (key: string, command: string, scope: Scope) => `${key}|${command}|${scope}`
  for (const b of userBindings) {
    if (!b.unbind) continue
    try {
      unbound.add(
        claimId(
          normalizeKey(b.key, os),
          b.command,
          b.scope ?? commandScopes.get(b.command) ?? 'global',
        ),
      )
    } catch {
      // Invalid keys were skipped by the merge as well.
    }
  }
  for (const b of userBindings) {
    if (b.unbind || !commandScopes.has(b.command)) continue
    let key: string
    try {
      key = normalizeKey(b.key, os)
    } catch {
      continue
    }
    const scope = b.scope ?? commandScopes.get(b.command) ?? 'global'
    for (const table of [effectiveTable, defaults]) {
      const holder = conflictEntry(table, key, scope, b.command)
      if (!holder) continue
      if (table === defaults && unbound.has(claimId(key, holder.command, holder.scope))) continue
      const id = `${b.command}|${key}|${holder.command}`
      if (seen.has(id)) continue
      seen.add(id)
      const list = out.get(b.command) ?? []
      list.push({ key, command: holder.command })
      out.set(b.command, list)
    }
  }
  return out
}

export type RecordResult =
  | { kind: 'ok'; key: string; normalized: string }
  | { kind: 'reserved'; key: string }
  | { kind: 'invalid' }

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
  return { kind: 'ok', key: raw, normalized }
}

export interface EditorState {
  /** user bindings list being edited (canonical ADR 0002 entries). */
  bindings: Binding[]
}

export interface RecordOptions {
  command: string
  /** Notation to store in keybindings.json, e.g. "Mod-Shift-t". */
  key: string
  scope: Scope
  os: PlatformOS
  commandScopes: Map<string, Scope>
  /** Merged defaults (no user bindings). When a default holds the replaced
   * key, an `unbind` entry is written so the default does not come back. */
  defaults: BindingTable
}

function sameKey(a: string, b: string, os: PlatformOS): boolean {
  try {
    return normalizeKey(a, os) === b
  } catch {
    return a === b
  }
}

/** Canonicalizes and de-duplicates user bindings by normalized key, command,
 * resolved scope and bind/unbind flag; the later entry wins. */
export function dedupeBindings(
  bindings: Binding[],
  os: PlatformOS,
  commandScopes: Map<string, Scope>,
): Binding[] {
  const out: Binding[] = []
  const seen = new Map<string, number>()
  for (const b of bindings) {
    let key = b.key
    try {
      key = normalizeKey(b.key, os)
    } catch {
      // Unknown keys are kept verbatim; merge reports them.
    }
    const scope = b.scope ?? commandScopes.get(b.command) ?? 'global'
    const id = `${b.unbind ? 'unbind' : 'bind'}|${key}|${b.command}|${scope}`
    const at = seen.get(id)
    if (at === undefined) {
      seen.set(id, out.length)
      out.push(b)
    } else {
      out[at] = b
    }
  }
  return out
}

/** Records `key` for `command`. When `holder` is given ("replace"), the
 * holder loses the key first: user entries claiming it are dropped and
 * matching defaults get `unbind` entries, so the default does not come back.
 * Returns duplicate-free user bindings. */
export function recordBinding(
  bindings: Binding[],
  opts: RecordOptions & { holder?: TableEntry | null },
): Binding[] {
  const { command, key, scope, os, commandScopes, defaults, holder } = opts
  let out = bindings
  if (holder) {
    out = out.filter(
      (b) =>
        b.unbind ||
        b.command !== holder.command ||
        !sameKey(b.key, holder.key, os) ||
        (b.scope ?? commandScopes.get(b.command) ?? 'global') !== holder.scope,
    )
    for (const d of defaults) {
      if (d.command === holder.command && d.key === holder.key && d.scope === holder.scope) {
        out = [...out, { key: d.key, command: d.command, scope: d.scope, unbind: true }]
      }
    }
  }
  return dedupeBindings([...out, { key, command, scope }], os, commandScopes)
}

/** Resolves a recording that collided with another command: "replace" takes
 * the key from the holder and binds it to this command; "cancel" changes
 * nothing. */
export function resolveRecordConflict(
  bindings: Binding[],
  resolution: 'replace' | 'cancel',
  opts: RecordOptions & { holder: TableEntry },
): Binding[] {
  return resolution === 'cancel' ? bindings : recordBinding(bindings, opts)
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
    return migrateTabUnbinding(
      parsed.bindings.filter(
        (b) => b && typeof b.key === 'string' && typeof b.command === 'string',
      ),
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
