// Drawing canvas shortcut isolation policy (ADR 0020 §2.4, ADR 0002, Issue #207).
// Intentionally imports ZERO runtime code from `@excalidraw/excalidraw` so
// `commands/dispatcher.ts` can consult it at startup without pulling Excalidraw
// into the main entry bundle.
import type { PlatformOS } from '../../platform/types'

export type CanvasKeyAction = 'canvas' | 'pica'

export interface CanvasKeyLike {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
  isComposing?: boolean
  keyCode?: number
}

// Primary-modifier global workbench shortcuts that remain owned by Pica when a
// drawing canvas card is focused (ADR 0020 §2.4, UI spec §7.2).
// Canvas-internal combos such as Mod+Z / Mod+Shift+Z / Mod+C / Mod+V / Mod+X /
// Mod+A / Mod+D / Mod+G (group) stay owned by Excalidraw.
const PICA_MOD_KEYS = new Set(['k', '.', '\\', 'w', ',', 'q', 's', 'o', 'n'])
const PICA_MOD_SHIFT_KEYS = new Set(['s', 'f', 'o', 'k'])

function normalizedKey(key: string): string {
  return key.length === 1 ? key.toLowerCase() : key
}

/**
 * Classifies a keyboard event occurring inside a focused drawing canvas card:
 * - `'pica'`: Pica's global ADR 0002 dispatcher / native menu handles the key
 *   (e.g. ⌘K, ⌘\, ⌘., ⌃Tab, ⌘W, ⌘Q, ⌘,, ⌘S, ⇧⌘S, ⌘O, ⇧⌘F).
 * - `'canvas'`: Excalidraw handles the key locally (single-letter tool keys
 *   V/R/D/O/A/L/P/T/E/H, Space, Delete/Backspace, Escape, Tab, Enter, arrows,
 *   and canvas Mod+Z / Mod+Shift+Z / Mod+C / Mod+V / Mod+A / Mod+D / Mod+G).
 */
export function classifyCanvasKey(ev: CanvasKeyLike, os: PlatformOS): CanvasKeyAction {
  if (ev.isComposing || ev.keyCode === 229) return 'canvas'

  const key = normalizedKey(ev.key)

  // Ctrl+Tab / Ctrl+Shift+Tab always switch shelf cards across all OSes.
  if (key === 'Tab' && ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    return 'pica'
  }

  const primaryMod = os === 'mac' ? ev.metaKey && !ev.ctrlKey : ev.ctrlKey && !ev.metaKey
  if (primaryMod && !ev.altKey) {
    if (!ev.shiftKey && PICA_MOD_KEYS.has(key)) return 'pica'
    if (ev.shiftKey && PICA_MOD_SHIFT_KEYS.has(key)) return 'pica'
  }

  return 'canvas'
}

/**
 * Used by `commands/dispatcher.ts` to ensure Pica's global/card dispatcher does
 * not hijack Excalidraw single-letter tool keys or canvas-internal shortcuts
 * while keeping global workbench shortcuts active.
 */
export function shouldDispatcherSkipCanvasKey(ev: CanvasKeyLike, os: PlatformOS): boolean {
  return classifyCanvasKey(ev, os) !== 'pica'
}
