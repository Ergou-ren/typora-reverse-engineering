// The ONLY window-level keydown listener in the app. Handles keys when focus
// is outside the editor (the CM keymap handles editor focus).
import { keyName } from 'w3c-keyname'
import type { BindingTable } from './keymap'
import { runCommand, getCommand } from './registry'
import type { CommandContext, PlatformOS, Scope } from './types'
import { menuOwnedKeys } from './index'
import { shouldDispatcherSkipTerminalKey } from '../modules/terminal/keyPolicy'
import { shouldDispatcherSkipCanvasKey } from '../modules/drawing/keyPolicy'
import { isPlainTextInputElement } from './plainInputUndo'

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
  /** Current platform OS for terminal 2A key isolation (defaults to `'mac'`). */
  getOS?: () => PlatformOS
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
    const inWorkspaceSearch =
      event.target instanceof HTMLElement && event.target.matches('.wb-searchinput')
    const scopes: readonly Scope[] = inWorkspaceSearch
      ? ['module:search', ...opts.getActiveScopes()]
      : opts.getActiveScopes()
    // When focus is in a plain CodeMirror text flow, CM's keymap owns module
    // and card:markdown keys so the dispatcher only runs global bindings.
    // Inside a nested editable widget (e.g. a table cell), CM ignores the
    // event so the dispatcher runs global + widget-safe module commands.
    // Outside any CM editor, scope-restricted card/module commands only run
    // when the event target is inside the focused card frame (`.wb-card.focused`),
    // so sidebar/search inputs never leak shortcuts like Alt+ArrowUp into a
    // focused Markdown card. Plain unmodified keys inside interactive controls
    // (inputs, buttons, selects, links, focusable chrome) stay local so Tab /
    // Shift-Tab / Enter / Space keep native focus traversal and activation.
    const targetEl = event.target instanceof HTMLElement ? event.target : null
    const inTerminal = targetEl !== null && targetEl.closest('.wb-terminal, .xterm') !== null
    if (inTerminal && shouldDispatcherSkipTerminalKey(event, opts.getOS?.() ?? 'mac')) {
      return
    }
    const inCanvas = targetEl !== null && targetEl.closest('.wb-drawing-root') !== null
    if (inCanvas && shouldDispatcherSkipCanvasKey(event, opts.getOS?.() ?? 'mac')) {
      return
    }
    const inEditor = targetEl !== null && targetEl.closest('.cm-editor') !== null
    const inPlainInput = isPlainTextInputElement(targetEl)
    const inNested = event.target instanceof Node && targetInNestedEditable(event.target)
    const inFocusedCard = targetEl !== null && targetEl.closest('.wb-card.focused') !== null
    const inInteractiveControl =
      targetEl !== null &&
      targetEl.closest(
        'input, textarea, select, button, a[href], [role="button"], [role="tab"], [role="menuitem"], [tabindex]:not([tabindex="-1"])',
      ) !== null
    const hasNonShiftMod = event.metaKey || event.ctrlKey || event.altKey
    const scopeRank = (scope: Scope): number => {
      const idx = scopes.indexOf(scope)
      return idx === -1 ? scopes.length : idx
    }
    const candidates = table
      .filter((e) => {
        if (e.key !== key) return false
        if (e.scope === 'global') return true
        if (e.scope === 'module:search') return inWorkspaceSearch
        if (inPlainInput) {
          // Plain <input>/<textarea> controls (Find, Replace, Global Search,
          // Table formula bar, MindMap inline input, PDF note textarea) own
          // their own Undo/Redo; never leak card/module undo/redo shortcuts
          // into the underlying document or canvas (Issue #223).
          if (e.command === 'find.replace') return scopes.includes(e.scope)
          if (e.command.endsWith('.undo') || e.command.endsWith('.redo')) return false
        }
        if (inEditor) {
          if (!inNested) return false
          // Widget focus: only widget-safe module commands — anything acting on
          // CM's selection would hit the block boundary, not the user's intent.
          return getCommand(e.command)?.widgetSafe === true
        }
        if (!inFocusedCard) return false
        if (inInteractiveControl && !hasNonShiftMod) return false
        return scopes.includes(e.scope)
      })
      .sort((a, b) => scopeRank(a.scope) - scopeRank(b.scope))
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
