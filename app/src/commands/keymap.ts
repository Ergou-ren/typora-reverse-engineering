// Pure key-binding logic: normalization, merging, formatting. No DOM, no CM6.
import type { Binding, PlatformOS, Scope } from './types'

const MOD_ORDER = ['Shift', 'Meta', 'Ctrl', 'Alt'] as const
type Mod = (typeof MOD_ORDER)[number]

const NAMED_KEYS: Record<string, string> = {
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  enter: 'Enter',
  return: 'Enter',
  escape: 'Escape',
  esc: 'Escape',
  tab: 'Tab',
  space: 'Space',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
}
for (let i = 1; i <= 12; i++) NAMED_KEYS[`f${i}`] = `F${i}`

export class InvalidKeyError extends Error {}

/**
 * Parses a CM-style key string (`Mod-Shift-o`) into canonical form:
 * modifiers in fixed order `Shift-Meta-Ctrl-Alt` (same canonical order CM6
 * uses internally), `Mod` resolved per OS (Meta on mac, Ctrl elsewhere),
 * key name normalized (letters lowercase, named keys capitalized).
 * Throws InvalidKeyError for unknown modifiers, empty keys, or multi-stroke
 * sequences (not supported in v0.1).
 */
export function normalizeKey(key: string, os: PlatformOS): string {
  if (key === '') {
    throw new InvalidKeyError('empty key')
  }
  // Any whitespace means a multi-stroke sequence (the space key itself is
  // written as the named key "Space"). Not supported in v0.1.
  if (/\s/.test(key)) {
    throw new InvalidKeyError(`multi-stroke sequences not supported: "${key}"`)
  }
  // Split on '-' but keep a trailing '-' as the key itself (Mod-- = Mod+minus)
  const parts = key.split(/-(?!$)/)
  let keyName = parts[parts.length - 1]
  if (keyName === '') keyName = '-'
  const modParts = parts.slice(0, -1)
  const mods = new Set<Mod>()
  for (const raw of modParts) {
    const m = raw.toLowerCase()
    if (m === 'mod') {
      mods.add(os === 'mac' ? 'Meta' : 'Ctrl')
    } else if (m === 'shift' || m === 's') {
      mods.add('Shift')
    } else if (m === 'ctrl' || m === 'control' || m === 'c') {
      mods.add('Ctrl')
    } else if (m === 'alt' || m === 'option' || m === 'a') {
      mods.add('Alt')
    } else if (m === 'meta' || m === 'cmd' || m === 'command' || m === 'm') {
      mods.add('Meta')
    } else if (m === '') {
      throw new InvalidKeyError(`empty modifier in "${key}"`)
    } else {
      throw new InvalidKeyError(`unknown modifier "${raw}" in "${key}"`)
    }
  }
  let base: string
  const lower = keyName.toLowerCase()
  if (NAMED_KEYS[lower]) {
    base = NAMED_KEYS[lower]
  } else if (keyName.length === 1) {
    base = keyName.toLowerCase()
  } else {
    throw new InvalidKeyError(`unknown key name "${keyName}" in "${key}"`)
  }
  if (base === '-') {
    // lone '-' as a key is fine; but '-' written via split may have eaten mods
  }
  const ordered = MOD_ORDER.filter((m) => mods.has(m))
  return [...ordered, base].join('-')
}

/** Modifiers present in a normalized key, as a set. */
function modsOf(normalized: string): Set<string> {
  const parts = normalized.split(/-(?!$)/)
  return new Set(parts.slice(0, -1))
}

export function isReserved(key: string, os: PlatformOS): boolean {
  if (os !== 'mac') return false
  let normalized: string
  try {
    normalized = normalizeKey(key, os)
  } catch {
    return false
  }
  return ['Meta-q', 'Meta-h', 'Meta-m', 'Meta-Tab', 'Meta-`'].includes(normalized)
}

export interface TableEntry {
  key: string // normalized
  command: string
  scope: Scope
  source: 'core' | 'module' | 'user'
}

export type BindingTable = TableEntry[]

export interface MergeInput {
  core: Binding[]
  modules: Binding[]
  user: Binding[]
  os: PlatformOS
  commandIds: Set<string>
  commandScopes: Map<string, Scope>
}

export interface MergeResult {
  table: BindingTable
  warnings: string[]
}

// The old Markdown Tab default shared editor.indentMore with Mod-].
// Once the user has assigned Tab, subsequent unbinds target that exact
// assignment. Only translate an unbind of the former default.
export function migrateTabUnbinding(bindings: Binding[]): Binding[] {
  let assigned = false
  return bindings.map((b) => {
    if (assigned || (b.command !== 'editor.indentMore' && b.command !== 'editor.insertTab'))
      return b
    if (!/^tab$/i.test(b.key) || (b.scope ?? 'module:markdown') !== 'module:markdown') return b
    if (!b.unbind) assigned = true
    if (b.unbind && b.command === 'editor.indentMore') return { ...b, command: 'editor.insertTab' }
    return b
  })
}

function hasNonShiftModifier(normalized: string): boolean {
  const mods = modsOf(normalized)
  return mods.has('Meta') || mods.has('Ctrl') || mods.has('Alt')
}

/**
 * Merges the three binding tiers. Precedence user > module > core.
 * `unbind` removes exactly one key→command pair (in the binding's scope).
 * Anything invalid is skipped with a warning — never throws.
 */
export function mergeBindings(input: MergeInput): MergeResult {
  const warnings: string[] = []
  const table: BindingTable = []
  const { os, commandIds, commandScopes } = input

  const validate = (
    b: Binding,
    tier: 'core' | 'module' | 'user',
  ): { key: string; scope: Scope } | null => {
    if (!commandIds.has(b.command)) {
      warnings.push(`${tier} binding "${b.key}": unknown command "${b.command}" — skipped`)
      return null
    }
    let key: string
    try {
      key = normalizeKey(b.key, os)
    } catch (e) {
      warnings.push(
        `${tier} binding "${b.key}" for "${b.command}": ${e instanceof Error ? e.message : String(e)} — skipped`,
      )
      return null
    }
    // Reserved system keys block user rebinding only — core/module defaults
    // may legitimately use them (e.g. app.quit on Mod-q).
    if (tier === 'user' && isReserved(key, os)) {
      warnings.push(`${tier} binding "${b.key}" for "${b.command}": reserved system key — skipped`)
      return null
    }
    const scope: Scope = b.scope ?? commandScopes.get(b.command) ?? 'global'
    if (scope === 'global' && !hasNonShiftModifier(key)) {
      warnings.push(
        `${tier} binding "${b.key}" for "${b.command}": global bindings need a modifier other than Shift — skipped`,
      )
      return null
    }
    return { key, scope }
  }

  const findIndex = (key: string, command: string, scope: Scope) =>
    table.findIndex((e) => e.key === key && e.command === command && e.scope === scope)

  const conflictAt = (key: string, scope: Scope) =>
    table.find((e) => e.key === key && e.scope === scope)

  const addTier = (bindings: Binding[], tier: 'core' | 'module' | 'user') => {
    for (const b of bindings) {
      const v = validate(b, tier)
      if (!v) continue
      if (b.unbind) {
        const idx = findIndex(v.key, b.command, v.scope)
        if (idx >= 0) table.splice(idx, 1)
        continue
      }
      const existing = conflictAt(v.key, v.scope)
      if (existing) {
        if (existing.command === b.command) continue
        const TIER_RANK = { core: 0, module: 1, user: 2 } as const
        const diff = TIER_RANK[tier] - TIER_RANK[existing.source]
        if (diff > 0) {
          // higher tier displaces a default; the warning names the displaced command
          warnings.push(
            `"${b.key}" in scope ${v.scope}: ${tier} binding "${b.command}" displaces default "${existing.command}"`,
          )
          table.splice(table.indexOf(existing), 1)
        } else {
          if (diff === 0) {
            warnings.push(
              `"${b.key}" in scope ${v.scope}: ${tier} binding "${b.command}" conflicts with earlier ${tier} binding "${existing.command}" — first wins, skipped`,
            )
          }
          // lower tiers never displace; skip silently if a higher tier owns it
          continue
        }
      }
      table.push({ key: v.key, command: b.command, scope: v.scope, source: tier })
    }
  }

  addTier(input.core, 'core')
  addTier(input.modules, 'module')
  const hasTabDefault = findIndex('Tab', 'editor.insertTab', 'module:markdown') >= 0
  addTier(hasTabDefault ? migrateTabUnbinding(input.user) : input.user, 'user')
  return { table, warnings }
}

/** Entries of the table valid for the given active scopes, most specific first. */
export function bindingsForScopes(table: BindingTable, scopes: readonly Scope[]): TableEntry[] {
  // more specific scopes later in the list win; dedupe by key keeping the
  // most specific binding.
  const rank = new Map<Scope, number>()
  scopes.forEach((s, i) => rank.set(s, i))
  // lower rank index = more specific scope (scopes are passed most-specific first)
  const byKey = new Map<string, TableEntry>()
  for (const e of table) {
    const r = rank.get(e.scope)
    if (r === undefined) continue
    const cur = byKey.get(e.key)
    if (!cur || r < (rank.get(cur.scope) ?? Infinity)) {
      byKey.set(e.key, { ...e })
    }
  }
  return [...byKey.values()].sort(
    (a, b) => (rank.get(a.scope) ?? Infinity) - (rank.get(b.scope) ?? Infinity),
  )
}

const MAC_MOD_SYMBOLS: Record<string, string> = {
  Ctrl: '⌃',
  Alt: '⌥',
  Shift: '⇧',
  Meta: '⌘',
}
const MAC_KEY_SYMBOLS: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Enter: '⏎',
  Escape: '⎋',
  Tab: '⇥',
  Backspace: '⌫',
  Delete: '⌦',
  Space: '␣',
}

/** Display format: mac `⇧⌘O` (modifier order ⌃⌥⇧⌘), elsewhere `Ctrl+Shift+O`. */
export function formatKey(normalizedKey: string, os: PlatformOS): string {
  const parts = normalizedKey.split(/-(?!$)/)
  let base = parts[parts.length - 1]
  if (base === '') base = '-'
  const mods = new Set(parts.slice(0, -1))
  if (os === 'mac') {
    // macOS display order: ⌃ ⌥ ⇧ ⌘
    let out = ''
    if (mods.has('Ctrl')) out += MAC_MOD_SYMBOLS.Ctrl
    if (mods.has('Alt')) out += MAC_MOD_SYMBOLS.Alt
    if (mods.has('Shift')) out += MAC_MOD_SYMBOLS.Shift
    if (mods.has('Meta')) out += MAC_MOD_SYMBOLS.Meta
    out += MAC_KEY_SYMBOLS[base] ?? (base.length === 1 ? base.toUpperCase() : base)
    return out
  }
  const WIN_ORDER: Mod[] = ['Ctrl', 'Alt', 'Shift', 'Meta']
  const ordered = WIN_ORDER.filter((m) => mods.has(m))
  const keyName = MAC_KEY_SYMBOLS[base] ? base : base.length === 1 ? base.toUpperCase() : base
  const pretty: Record<string, string> = { Shift: 'Shift', Meta: 'Meta', Ctrl: 'Ctrl', Alt: 'Alt' }
  return [...ordered.map((m) => pretty[m]), keyName].join('+')
}

const MUDA_NAMED: Record<string, string> = {
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  Enter: 'Enter',
  Escape: 'Escape',
  Tab: 'Tab',
  Space: 'Space',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
}
const MUDA_PUNCT: Record<string, string> = {
  '/': '/',
  '[': '[',
  ']': ']',
  '`': '`',
  '\\': '\\',
  '-': '-',
  '=': '=',
  ',': ',',
  '.': '.',
  ';': ';',
  "'": "'",
}

/**
 * Converts a normalized key to a Tauri/muda accelerator string.
 * Meta (mac ⌘) becomes `CmdOrCtrl`. Returns null for anything that can't be
 * confidently mapped (multi-stroke, unknown keys).
 */
export function toAccelerator(normalizedKey: string): string | null {
  const parts = normalizedKey.split(/-(?!$)/)
  let base = parts[parts.length - 1]
  if (base === '') base = '-'
  const mods = new Set(parts.slice(0, -1))
  const out: string[] = []
  if (mods.has('Shift')) out.push('Shift')
  if (mods.has('Ctrl')) out.push('Ctrl')
  if (mods.has('Alt')) out.push('Alt')
  if (mods.has('Meta')) out.push('CmdOrCtrl')
  let key: string | null = null
  if (/^[a-z]$/.test(base)) {
    key = base.toUpperCase()
  } else if (/^[0-9]$/.test(base)) {
    key = base
  } else if (MUDA_NAMED[base]) {
    key = MUDA_NAMED[base]
  } else if (MUDA_PUNCT[base]) {
    key = MUDA_PUNCT[base]
  } else if (/^F\d{1,2}$/.test(base)) {
    key = base
  }
  if (!key) return null
  if (out.length === 0) return null // modifier-less keys make poor menu accelerators
  out.push(key)
  return out.join('+')
}
