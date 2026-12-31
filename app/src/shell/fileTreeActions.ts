// Pure helpers for File Tree context menu actions, starter file payloads,
// inline create/rename validation, open-card path remapping, tree clipboard
// state, and smart viewport positioning (Issue #316, Scheme 1).
import type { PlatformOS } from '../platform/types'
import { normalizePath } from './cardManager'

export type NewEntryKind = 'markdown' | 'mindmap' | 'excalidraw' | 'csv' | 'folder'

export interface TreeClipboardEntry {
  path: string
  name: string
  isDir: boolean
}

export type EntryNameError = 'empty' | 'dots' | 'separator' | 'illegalChars'

export type ValidateEntryNameResult =
  { ok: true; name: string } | { ok: false; error: EntryNameError }

// Windows-forbidden filename characters plus ASCII control characters.
// eslint-disable-next-line no-control-regex
const ILLEGAL_CHARS_RE = /[<>:"|?*\x00-\x1f\x7f]/

/**
 * Validates a single file or folder name entered in an inline create/rename
 * row. Rejects empty strings, `.`/`..`, path separators, and OS-illegal chars.
 */
export function validateEntryName(raw: string): ValidateEntryNameResult {
  const name = raw.trim()
  if (!name) return { ok: false, error: 'empty' }
  if (name === '.' || name === '..') return { ok: false, error: 'dots' }
  if (name.includes('/') || name.includes('\\')) return { ok: false, error: 'separator' }
  if (ILLEGAL_CHARS_RE.test(name)) return { ok: false, error: 'illegalChars' }
  return { ok: true, name }
}

/**
 * Computes `[start, end]` selection range for inline create/rename:
 * selects only the filename stem (excluding extension) for regular files,
 * and the full name for folders or extensionless/dotfile names.
 */
export function computeStemSelectionRange(name: string, isDir: boolean): [number, number] {
  if (isDir) return [0, name.length]
  const dot = name.lastIndexOf('.')
  if (dot > 0 && dot + 1 < name.length) {
    return [0, dot]
  }
  return [0, name.length]
}

export function defaultNameForNewEntry(
  kind: NewEntryKind,
  labels: { untitled: string; newFolder: string },
): string {
  switch (kind) {
    case 'markdown':
      return `${labels.untitled}.md`
    case 'mindmap':
      return `${labels.untitled}.mindmap`
    case 'excalidraw':
      return `${labels.untitled}.excalidraw`
    case 'csv':
      return `${labels.untitled}.csv`
    case 'folder':
      return labels.newFolder
  }
}

export function ensureExtensionForNewFile(
  kind: Exclude<NewEntryKind, 'folder'>,
  name: string,
): string {
  const lower = name.toLowerCase()
  switch (kind) {
    case 'markdown':
      return /\.m(?:d|arkdown)$/i.test(lower) ? name : `${name}.md`
    case 'mindmap':
      return lower.endsWith('.mindmap') ? name : `${name}.mindmap`
    case 'excalidraw':
      return lower.endsWith('.excalidraw') ? name : `${name}.excalidraw`
    case 'csv':
      return /\.(?:csv|tsv)$/i.test(lower) ? name : `${name}.csv`
  }
}

/**
 * Generates a valid canonical starter payload for each file type created from
 * the File Tree `New ▸` cascading submenu without eagerly pulling heavy card
 * bundles into the startup chunk.
 */
export function buildStarterContent(
  kind: Exclude<NewEntryKind, 'folder'>,
  fileName: string,
): string {
  const [stemStart, stemEnd] = computeStemSelectionRange(fileName, false)
  const stem = fileName.slice(stemStart, stemEnd).trim() || fileName
  switch (kind) {
    case 'markdown':
      return `# ${stem}\n\n`
    case 'mindmap':
      return `${JSON.stringify(
        {
          version: 1,
          layout: 'right',
          root: {
            id: 'root',
            text: stem,
            collapsed: false,
            children: [],
          },
        },
        null,
        2,
      )}\n`
    case 'excalidraw':
      return `${JSON.stringify(
        {
          type: 'excalidraw',
          version: 2,
          source: 'pica',
          elements: [],
          appState: {
            viewBackgroundColor: '#ffffff',
            gridSize: null,
          },
          files: {},
        },
        null,
        2,
      )}\n`
    case 'csv':
      return 'Column 1,Column 2,Column 3\n,,\n'
  }
}

export function joinTreePath(dir: string, name: string, os: PlatformOS = 'mac'): string {
  const sep = os === 'windows' && dir.includes('\\') ? '\\' : '/'
  const trimmedDir = dir.replace(/[/\\]+$/, '')
  if (!trimmedDir) return `${sep}${name}`
  return `${trimmedDir}${sep}${name}`
}

export function parentDirOf(path: string, os: PlatformOS = 'mac'): string {
  if (os === 'windows') {
    const clean = path.replace(/[/\\]+$/, '')
    const i = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
    if (i <= 0) return clean
    return clean.slice(0, i)
  }
  const clean = path.replace(/\/+$/, '')
  const i = clean.lastIndexOf('/')
  return i <= 0 ? '/' : clean.slice(0, i)
}

function comparableNormalized(path: string, os: PlatformOS): { norm: string; cmp: string } {
  const norm = normalizePath(path, os)
  const cmp = os === 'windows' ? norm.toLowerCase() : norm
  return { norm, cmp }
}

/**
 * Returns true if an open card at `cardPath` is affected by an operation on
 * `targetPath` (exact file match, or strict descendant when `isDir` is true).
 */
export function isPathAffectedByTarget(
  cardPath: string,
  targetPath: string,
  isDir: boolean,
  os: PlatformOS = 'mac',
): boolean {
  const card = comparableNormalized(cardPath, os)
  const target = comparableNormalized(targetPath, os)
  if (card.cmp === target.cmp) return true
  if (!isDir) return false
  const prefix = target.cmp.endsWith('/') ? target.cmp : `${target.cmp}/`
  return card.cmp.startsWith(prefix)
}

/**
 * Remaps an open card's path after a file or folder rename, returning `null`
 * if the card is unaffected. Guards against sibling prefix collisions
 * (`/ws/docs` will never match `/ws/docs-2/a.md`).
 */
export function remapPathAfterRename(
  cardPath: string,
  oldPath: string,
  newPath: string,
  isDir: boolean,
  os: PlatformOS = 'mac',
): string | null {
  const card = comparableNormalized(cardPath, os)
  const oldNorm = comparableNormalized(oldPath, os)
  const nextNorm = normalizePath(newPath, os)

  if (card.cmp === oldNorm.cmp) {
    return nextNorm
  }
  if (!isDir) return null
  const prefix = oldNorm.cmp.endsWith('/') ? oldNorm.cmp : `${oldNorm.cmp}/`
  if (!card.cmp.startsWith(prefix)) return null
  const suffix = card.norm.slice(prefix.length)
  const base = nextNorm.endsWith('/') ? nextNorm.slice(0, -1) : nextNorm
  return `${base}/${suffix}`
}

// ---- Viewport positioning for primary & cascading context menus ----

export interface ViewportSize {
  width: number
  height: number
}

export interface RectBox {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

export function computeMenuPosition(
  anchor: { x: number; y: number },
  menuSize: { width: number; height: number },
  viewport: ViewportSize,
  margin = 8,
): { left: number; top: number } {
  const maxLeft = Math.max(margin, viewport.width - menuSize.width - margin)
  const maxTop = Math.max(margin, viewport.height - menuSize.height - margin)
  const left = Math.min(Math.max(margin, anchor.x), maxLeft)
  const top = Math.min(Math.max(margin, anchor.y), maxTop)
  return { left, top }
}

export function computeSubmenuPosition(
  triggerRect: RectBox,
  submenuSize: { width: number; height: number },
  viewport: ViewportSize,
  margin = 8,
  overlap = 4,
): { left: number; top: number; flippedLeft: boolean } {
  const rightCandidate = triggerRect.right - overlap
  const fitsRight = rightCandidate + submenuSize.width + margin <= viewport.width
  const leftCandidate = triggerRect.left - submenuSize.width + overlap
  const flippedLeft = !fitsRight && leftCandidate >= margin
  const left = flippedLeft
    ? Math.max(margin, leftCandidate)
    : Math.min(rightCandidate, Math.max(margin, viewport.width - submenuSize.width - margin))

  const maxTop = Math.max(margin, viewport.height - submenuSize.height - margin)
  const top = Math.min(Math.max(margin, triggerRect.top - 4), maxTop)
  return { left, top, flippedLeft }
}

// ---- In-memory File Tree clipboard (Copy -> Paste / Paste into Folder) ----

let treeClipboard: TreeClipboardEntry | null = null
const clipboardListeners = new Set<() => void>()

export function getTreeClipboard(): TreeClipboardEntry | null {
  return treeClipboard
}

export function setTreeClipboard(entry: TreeClipboardEntry | null): void {
  treeClipboard = entry
  for (const l of Array.from(clipboardListeners)) l()
}

export function clearTreeClipboard(): void {
  setTreeClipboard(null)
}

export function subscribeTreeClipboard(listener: () => void): () => void {
  clipboardListeners.add(listener)
  return () => clipboardListeners.delete(listener)
}
