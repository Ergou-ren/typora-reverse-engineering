// Wiring: registry + merge + listeners. The single entry point business code
// (and the editor/App shell) uses.
import { coreDefaultBindings } from './defaults'
import { mergeBindings, type BindingTable } from './keymap'
import { parseJsonc } from './jsonc'
import { listCommands, registerCommand } from './registry'
import { installDispatcher } from './dispatcher'
import type { Binding, Command, CommandContext, KeybindingsFile, PlatformOS, Scope } from './types'
import { platform } from '../platform'
import { setStatus } from '../store'

export type { Command, CommandContext, Scope, Binding } from './types'
export { registerCommand, getCommand, listCommands, runCommand } from './registry'
export { formatKey, toAccelerator, normalizeKey } from './keymap'
export type { BindingTable, TableEntry } from './keymap'

const moduleDefaultBindings: Binding[] = []
let lastUserBindings: Binding[] = []
let commandsInitialized = false

/** Modules call this at load time with their commands and default bindings. */
export function registerModule(commands: Command[], bindings: Binding[]): void {
  for (const c of commands) registerCommand(c)
  for (const b of bindings) {
    const dup = moduleDefaultBindings.some(
      (existing) =>
        existing.command === b.command &&
        existing.key === b.key &&
        existing.scope === b.scope &&
        existing.unbind === b.unbind,
    )
    if (!dup) moduleDefaultBindings.push(b)
  }
  if (commandsInitialized) merge(platform.os, lastUserBindings)
}

let table: BindingTable = []
let currentWarnings: string[] = []
const listeners = new Set<() => void>()

export function currentTable(): BindingTable {
  return table
}

export function subscribeTable(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

function notify(): void {
  for (const l of listeners) l()
}

let parseWarnings: string[] = []

function publishWarnings(mergeWarnings: string[]): void {
  const warnings = [...parseWarnings, ...mergeWarnings]
  currentWarnings = warnings
  if (warnings.length > 0) {
    for (const w of warnings) console.warn('[keybindings]', w)
    setStatus({ kbWarnings: warnings.length, kbWarningText: warnings.join('\n') })
  } else {
    setStatus({ kbWarnings: 0, kbWarningText: null })
  }
}

export function keybindingWarnings(): string[] {
  return currentWarnings
}

function buildUserBindings(text: string | null): { bindings: Binding[]; warnings: string[] } {
  if (!text) return { bindings: [], warnings: [] }
  try {
    const parsed = parseJsonc(text) as KeybindingsFile
    if (!parsed || !Array.isArray(parsed.bindings)) {
      return {
        bindings: [],
        warnings: ['keybindings.json: missing "bindings" array — using defaults'],
      }
    }
    return { bindings: parsed.bindings, warnings: [] }
  } catch (e) {
    return {
      bindings: [],
      warnings: [
        `keybindings.json: parse failed (${e instanceof Error ? e.message : String(e)}) — using defaults`,
      ],
    }
  }
}

function merge(os: PlatformOS, userBindings: Binding[]): void {
  const commands = listCommands()
  const commandIds = new Set(commands.map((c) => c.id))
  const commandScopes = new Map(commands.map((c) => [c.id, c.scope]))
  const { table: mergedTable, warnings } = mergeBindings({
    core: coreDefaultBindings,
    modules: moduleDefaultBindings,
    user: userBindings,
    os,
    commandIds,
    commandScopes,
  })
  table = mergedTable
  publishWarnings(warnings)
  notify()
}

/** The shell sets this when card focus changes (ADR 0004 §2.7). */
let focusedCardScope: Scope | null = null
export function setFocusedCardScope(scope: Scope | null): void {
  focusedCardScope = scope
}

/** Active scopes for command dispatch: the focused card's `card:<kind>`
 * and its owning module `module:<kind>` (when a card is focused), plus
 * `global`. */
export function activeScopes(): Scope[] {
  if (!focusedCardScope) return ['global']
  if (focusedCardScope.startsWith('card:')) {
    const kind = focusedCardScope.slice('card:'.length)
    return [focusedCardScope, `module:${kind}` as Scope, 'global']
  }
  return [focusedCardScope, 'global']
}

let keybindingsPath: string | null = null

export function currentKeybindingsPath(): string | null {
  return keybindingsPath
}

/** Synchronous init: merges core+module defaults immediately (no IPC), so
 * the editor can be created with a working table in the same tick. User
 * keybindings load in the background via loadUserKeybindings(). */
export function initCommandsSync(getCtx: () => CommandContext): () => void {
  commandsInitialized = true
  lastUserBindings = []
  merge(platform.os, lastUserBindings)
  return installDispatcher({
    getTable: () => table,
    getActiveScopes: activeScopes,
    getContext: getCtx,
    getOS: () => platform.os,
    log: cmdLog,
  })
}

/** Preview merge: core+module defaults plus arbitrary user bindings —
 * the keybindings editor uses this to render edits before saving. */
export function previewTable(userBindings: Binding[]): BindingTable {
  const commands = listCommands()
  const commandIds = new Set(commands.map((c) => c.id))
  const commandScopes = new Map(commands.map((c) => [c.id, c.scope]))
  return mergeBindings({
    core: coreDefaultBindings,
    modules: moduleDefaultBindings,
    user: userBindings,
    os: platform.os,
    commandIds,
    commandScopes,
  }).table
}

/** The merged table with no user bindings — the "reset" reference for the
 * keybindings editor. */
export function defaultTable(): BindingTable {
  const commands = listCommands()
  const commandIds = new Set(commands.map((c) => c.id))
  const commandScopes = new Map(commands.map((c) => [c.id, c.scope]))
  return mergeBindings({
    core: coreDefaultBindings,
    modules: moduleDefaultBindings,
    user: [],
    os: platform.os,
    commandIds,
    commandScopes,
  }).table
}

/** Background load of the user keybindings file; on success the table is
 * rebuilt and subscribers (editor keymap, menu) rebuild. Never blocks. */
export async function loadUserKeybindings(): Promise<void> {
  try {
    const kb = await platform.readKeybindings()
    keybindingsPath = kb.path
    const { bindings, warnings } = buildUserBindings(kb.text)
    parseWarnings = warnings
    lastUserBindings = bindings
    merge(platform.os, bindings)
  } catch (e) {
    console.warn('[keybindings] read failed', e)
  }
}

export async function reloadKeybindings(): Promise<void> {
  try {
    const kb = await platform.readKeybindings()
    keybindingsPath = kb.path
    const { bindings, warnings } = buildUserBindings(kb.text)
    parseWarnings = warnings
    lastUserBindings = bindings
    merge(platform.os, bindings)
  } catch (e) {
    console.warn('[keybindings] reload failed', e)
  }
}

// Keys owned by menu accelerators: the webview layers (editor keymap and
// dispatcher) skip them so the native menu is the sole key path.
let menuOwned = new Set<string>()

export function setMenuOwnedKeys(keys: Set<string>): void {
  menuOwned = keys
}

export function menuOwnedKeys(): Set<string> {
  return menuOwned
}

// Dev-only invocation counter log: [cmd] <id> via <menu|editor|dispatcher> ×N.
// Always logged to console.debug; shown in the status bar only when the dev
// flag WORKBENCH_DEBUG_CMDS=1 is set.
const cmdCounts = new Map<string, number>()
let debugCommands = false

export function setDebugCommands(on: boolean): void {
  debugCommands = on
  if (!on) setStatus({ cmdLog: null })
}

export function cmdLog(id: string, source: string): void {
  const key = `${id} via ${source}`
  const n = (cmdCounts.get(key) ?? 0) + 1
  cmdCounts.set(key, n)
  console.debug(`[cmd] ${id} via ${source} ×${n}`)
  if (!debugCommands) return
  // cumulative display: every command that has run, with its count
  const all = [...cmdCounts.entries()].map(([k, c]) => `${k} ×${c}`).join('  ')
  setStatus({ cmdLog: all })
}
