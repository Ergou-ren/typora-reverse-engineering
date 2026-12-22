// Default working directory (cwd) resolver for new local terminals
// (ADR 0010 §2.3 Decision 3A, Issue #163).
// Priority:
//   1. Directory of the currently focused file-backed card (Markdown / PDF / EPUB)
//   2. Currently open workspace root directory
//   3. `undefined` (Rust PTY backend falls back safely to `$HOME`)
import type { PlatformOS } from '../platform/types'
import { normalizeWindowsVerbatimPath } from '../platform/windowsPath'

/**
 * Extracts the parent directory of an absolute file path on POSIX or Windows
 * (including drive paths, UNC paths, and Win32 `\\?\` verbatim prefixes).
 * Returns `null` when the input is empty or lacks a parent directory.
 */
export function dirnamePath(filePath: string, os: PlatformOS = 'mac'): string | null {
  const trimmed = filePath.trim()
  if (!trimmed) return null

  const normalized =
    os === 'windows' ? normalizeWindowsVerbatimPath(trimmed).replace(/\\/g, '/') : trimmed
  // Strip trailing slashes unless the entire string is a root (`/` or `C:/`).
  const stripped = normalized.replace(/\/+$/, '')
  if (!stripped) return normalized.startsWith('/') ? '/' : null

  if (os === 'windows') {
    // Drive root only (e.g. `C:`) has no file child to strip.
    if (/^[a-zA-Z]:$/.test(stripped)) return `${stripped}/`
    // UNC share root (`//server/share`) stays at share root.
    if (/^\/\/[^/]+\/[^/]+$/.test(stripped)) return stripped
    const idx = stripped.lastIndexOf('/')
    if (idx < 0) return null
    const parent = stripped.slice(0, idx)
    if (/^[a-zA-Z]:$/.test(parent)) return `${parent}/`
    if (parent === '/' || parent === '') return null
    // Guard against stripping into `//server` (invalid UNC without share).
    if (/^\/\/[^/]+$/.test(parent)) return null
    return parent
  }

  const idx = stripped.lastIndexOf('/')
  if (idx < 0) return null
  if (idx === 0) return '/'
  return stripped.slice(0, idx)
}

export interface ResolveTerminalCwdInput {
  /** Backing file path of the currently focused card, or null/undefined if none/untitled. */
  focusedCardPath?: string | null
  /** Currently open workspace root directory, or null/undefined. */
  workspaceRoot?: string | null
  /** Target OS for path separator rules (defaults to `'mac'`). */
  os?: PlatformOS
}

/**
 * Resolves the initial `cwd` for a newly spawned local terminal strictly per
 * ADR 0010 §2.3: focused document directory → workspace root → `undefined` (`$HOME`).
 */
export function resolveTerminalCwd(input: ResolveTerminalCwdInput): string | undefined {
  const os = input.os ?? 'mac'
  if (typeof input.focusedCardPath === 'string' && input.focusedCardPath.trim().length > 0) {
    const dir = dirnamePath(input.focusedCardPath, os)
    if (dir) return dir
  }
  if (typeof input.workspaceRoot === 'string' && input.workspaceRoot.trim().length > 0) {
    return os === 'windows'
      ? normalizeWindowsVerbatimPath(input.workspaceRoot.trim())
      : input.workspaceRoot.trim()
  }
  return undefined
}
