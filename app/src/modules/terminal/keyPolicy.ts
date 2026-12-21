// Terminal 2A shortcut isolation policy, Bracketed Paste formatting, and
// WebLinks URL security validation (ADR 0010 §2.1–2.2, ADR 0002, Issue #162).
// Intentionally imports ZERO runtime code from `@xterm/xterm` so `dispatcher.ts`
// can consult it at startup without pulling xterm.js into the main bundle.
import type { PlatformOS } from '../../platform/types'

export type TerminalKeyAction = 'shell' | 'pica' | 'copy' | 'paste' | 'noop'

export interface TerminalKeyLike {
  key: string
  code?: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
  isComposing?: boolean
  keyCode?: number
}

// Keys that belong unconditionally to the shell / TUI when focus is inside a terminal.
const SHELL_CTRL_KEYS = new Set(['c', 'd', 'z', 'r', 'a', 'e', 'l'])
// Additional shell readline keys protected from global Ctrl+W / Ctrl+K on Windows/Linux.
const NON_MAC_SHELL_CTRL_KEYS = new Set(['w', 'k'])

// macOS Cmd+key global workbench shortcuts that remain owned by Pica (ADR 0010 §2.2).
const MAC_PICA_META_KEYS = new Set(['k', '.', '\\', 'w', ',', 'q', 'f', 'o', 'g'])
const MAC_PICA_META_SHIFT_KEYS = new Set(['f', 'o', 'g', 'k'])

// Windows/Linux workbench shortcuts that do not collide with core shell keys.
const NON_MAC_PICA_CTRL_KEYS = new Set(['.', '\\', ',', 'q'])
const NON_MAC_PICA_CTRL_SHIFT_KEYS = new Set(['f', 'o', 'p', 'k'])

function normalizedKey(key: string): string {
  return key.length === 1 ? key.toLowerCase() : key
}

/**
 * Classifies a keyboard event occurring inside a focused terminal (Decision 2A):
 * - `'shell'`: xterm handles and forwards to PTY (never intercepted by Pica)
 * - `'pica'`: xterm ignores (`return false`) so Pica's global dispatcher / menu runs
 * - `'copy'`: smart clipboard copy (selection present)
 * - `'paste'`: Bracketed Paste from system clipboard into PTY
 * - `'noop'`: swallow silently (e.g., macOS ⌘C with no selection — never send SIGINT)
 */
export function classifyTerminalKey(
  ev: TerminalKeyLike,
  os: PlatformOS,
  hasSelection: boolean,
): TerminalKeyAction {
  // Never interfere with active IME composition (CJK input).
  if (ev.isComposing || ev.keyCode === 229) return 'shell'

  const key = normalizedKey(ev.key)

  // Bare Escape always goes to the terminal (vim / less / fzf / TUI).
  if (key === 'Escape' && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey) {
    return 'shell'
  }

  // Tab / Shift+Tab belong to shell completion; Ctrl+Tab / Ctrl+Shift+Tab switch shelf cards.
  if (key === 'Tab') {
    if (ev.ctrlKey && !ev.metaKey && !ev.altKey) return 'pica'
    if (!ev.ctrlKey && !ev.metaKey && !ev.altKey) return 'shell'
  }

  if (os === 'mac') {
    // Smart Cmd+C / Cmd+V on macOS.
    if (ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey) {
      if (key === 'c') return hasSelection ? 'copy' : 'noop'
      if (key === 'v') return 'paste'
      if (MAC_PICA_META_KEYS.has(key)) return 'pica'
    }
    if (ev.metaKey && ev.shiftKey && !ev.ctrlKey && !ev.altKey) {
      if (MAC_PICA_META_SHIFT_KEYS.has(key)) return 'pica'
    }
    // Shell Ctrl+C/D/Z/R/A/E/L pass straight through to PTY.
    if (ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey && SHELL_CTRL_KEYS.has(key)) {
      return 'shell'
    }
    return 'shell'
  }

  // Windows / Linux: Ctrl+Shift+C / Ctrl+Shift+V for smart copy / paste.
  if (ev.ctrlKey && ev.shiftKey && !ev.metaKey && !ev.altKey) {
    if (key === 'c') return hasSelection ? 'copy' : 'noop'
    if (key === 'v') return 'paste'
    if (NON_MAC_PICA_CTRL_SHIFT_KEYS.has(key)) return 'pica'
  }

  // Protect shell Ctrl+C/D/Z/R/A/E/L and Ctrl+W/K from global workbench shortcuts.
  if (ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey) {
    if (SHELL_CTRL_KEYS.has(key) || NON_MAC_SHELL_CTRL_KEYS.has(key)) {
      return 'shell'
    }
    if (NON_MAC_PICA_CTRL_KEYS.has(key)) {
      return 'pica'
    }
  }

  return 'shell'
}

/**
 * Used by `commands/dispatcher.ts` to guarantee global workbench bindings never
 * hijack shell-owned keys when focus sits inside a terminal card (e.g., Ctrl+W /
 * Ctrl+K on Windows/Linux or Escape / Tab / Ctrl+C on any OS).
 */
export function shouldDispatcherSkipTerminalKey(ev: TerminalKeyLike, os: PlatformOS): boolean {
  return classifyTerminalKey(ev, os, false) !== 'pica'
}

const BRACKETED_PASTE_START = '\x1b[200~'
const BRACKETED_PASTE_END = '\x1b[201~'

/**
 * Wraps clipboard text in xterm Bracketed Paste escape sequences while stripping
 * any embedded start/end bracketed-paste markers to prevent breakout injection.
 */
export function formatBracketedPaste(text: string): string {
  // Strip any embedded CSI 200~ / 201~ markers that could prematurely close the paste.
  const sanitized = text.split(BRACKETED_PASTE_START).join('').split(BRACKETED_PASTE_END).join('')
  return `${BRACKETED_PASTE_START}${sanitized}${BRACKETED_PASTE_END}`
}

/**
 * Strict protocol allowlist for terminal clickable links (ADR 0010 §2.1):
 * permits ONLY `http:` and `https:`; rejects `file:`, `javascript:`, `data:`, etc.
 */
export function isSafeWebLinkUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}
