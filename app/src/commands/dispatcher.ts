// The ONLY window-level keydown listener in the app. Handles keys when focus
// is outside the editor (the CM keymap handles editor focus).
import { keyName } from 'w3c-keyname'
import type { BindingTable } from './keymap'
import { runCommand } from './registry'
import type { CommandContext, Scope } from './types'
import { menuOwnedKeys } from './index'

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock'])

/** Converts a DOM keyboard event to the canonical normalized key form. */
export function eventToKey(event: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(event.key)) return null
  let base = keyName(event)
  if (base === ' ') base = 'Space'
  if (base.length === 1) base = base.toLowerCase()
  const mods: string[] = []
  if (event.shiftKey) mods.push('Shift')
  if (event.metaKey) mods.push('Meta')
  if (event.ctrlKey) mods.push('Ctrl')
  if (event.altKey) mods.push('Alt')
  // Shift is implied by uppercase letters in keyName — but we lowercased
  // letters, so Shift stays correct in both cases.
  return [...mods, base].join('-')
}

export interface DispatcherOptions {
  getTable: () => BindingTable
  getActiveScopes: () => readonly Scope[]
  getContext: () => CommandContext
  /** dev-only invocation source log */
  log?: (id: string, source: string) => void
}

export function installDispatcher(opts: DispatcherOptions): () => void {
  const listener = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return
    const key = eventToKey(event)
    if (!key) return
    if (menuOwnedKeys().has(key)) return // native menu is the sole key path
    const table = opts.getTable()
    const scopes = opts.getActiveScopes()
    // global bindings only — module scopes belong to focused modules and are
    // handled by the editor keymap when the editor has focus.
    const rank = new Map<Scope, number>()
    scopes.forEach((s, i) => rank.set(s, i))
    const candidates = table.filter((e) => e.key === key && e.scope === 'global')
    for (const entry of candidates) {
      const handled = runCommand(entry.command, opts.getContext(), scopes)
      if (handled) {
        opts.log?.(entry.command, 'dispatcher')
        event.preventDefault()
        return
      }
    }
  }
  window.addEventListener('keydown', listener)
  return () => window.removeEventListener('keydown', listener)
}
