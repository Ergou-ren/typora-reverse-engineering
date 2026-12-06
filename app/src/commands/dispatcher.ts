// The ONLY window-level keydown listener in the app. Handles keys when focus
// is outside the editor (the CM keymap handles editor focus).
import { keyName } from 'w3c-keyname'
import type { BindingTable } from './keymap'
import { runCommand, getCommand } from './registry'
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

/** True when the event target sits inside a nested editable element within
 * a CM editor — i.e. widget content CM itself ignores (table cells). The
 * editor's own `.cm-content` is the outer editable and doesn't count. */
export function targetInNestedEditable(target: Node): boolean {
  if (!(target instanceof HTMLElement)) return false
  const editor = target.closest('.cm-editor')
  if (!editor) return false
  const editable = target.closest('[contenteditable="true"], [contenteditable="plaintext-only"]')
  if (!editable) return false
  return !editable.classList.contains('cm-content')
}

export interface DispatcherOptions {
  getTable: () => BindingTable
  getActiveScopes: () => readonly Scope[]
  getContext: () => CommandContext
  /** dev-only invocation source log */
  log?: (id: string, source: string) => void
}

/** Transient hold-state machines (the shelf ⌃Tab switcher) need key
 * semantics the command table can't express ( Escape-while-active). The
 * dispatcher stays the only window keydown listener — machines register an
 * interceptor here instead of adding their own listener. Return true to
 * consume the event. */
type KeyInterceptor = (event: KeyboardEvent) => boolean
const interceptors = new Set<KeyInterceptor>()

export function registerKeyInterceptor(fn: KeyInterceptor): () => void {
  interceptors.add(fn)
  return () => interceptors.delete(fn)
}

export function installDispatcher(opts: DispatcherOptions): () => void {
  const listener = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return
    for (const fn of Array.from(interceptors)) {
      if (fn(event)) {
        event.preventDefault()
        return
      }
    }
    const key = eventToKey(event)
    if (!key) return
    if (menuOwnedKeys().has(key)) return // native menu is the sole key path
    const table = opts.getTable()
    const scopes = opts.getActiveScopes()
    // When the key events lands inside a widget's nested editable in the
    // editor (e.g. a table cell), CM ignores the event entirely — the
    // editor keymap never sees it — so the dispatcher is the only key path
    // and must consider module scopes too. In the plain editor text flow
    // the CM keymap owns module keys and we stick to global bindings.
    const inNested = event.target instanceof Node && targetInNestedEditable(event.target)
    const candidates = table.filter((e) => {
      if (e.key !== key) return false
      if (e.scope === 'global') return true
      if (!inNested) return false
      // Widget focus: only widget-safe module commands — anything acting on
      // CM's selection would hit the block boundary, not the user's intent.
      return getCommand(e.command)?.widgetSafe === true
    })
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
