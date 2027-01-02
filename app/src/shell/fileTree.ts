// File-tree model for the workspace panel: lazy per-directory expansion,
// collapse state kept in memory, refresh merging on fs-changed. Pure —
// the directory lister is injected so the model is unit-testable.
import type { FsDirEntry } from '../platform/types'

export type FileTreeIconKind = 'markdown' | 'table' | 'drawing' | 'mindmap' | 'reader' | 'other'

export function classifyFileIcon(name: string): FileTreeIconKind {
  if (/\.m(?:d|arkdown)$/i.test(name)) return 'markdown'
  if (/\.(?:csv|tsv|xlsx|xls|ods)$/i.test(name)) return 'table'
  if (/\.excalidraw$/i.test(name)) return 'drawing'
  if (/\.mindmap$/i.test(name)) return 'mindmap'
  if (/\.(?:pdf|epub)$/i.test(name)) return 'reader'
  return 'other'
}

function normalizePathForRelative(p: string): string {
  const slashed = p.replace(/\\/g, '/')
  if (/^[A-Za-z]:\/+$/.test(slashed)) return `${slashed.slice(0, 2)}/`
  if (/^\/+$/.test(slashed)) return '/'
  return slashed.replace(/\/+$/, '')
}

/**
 * Computes a clean relative path from `workspaceRoot` to `targetPath` without a
 * leading slash (Issue #305). Handles POSIX `/` and Windows `\` separators,
 * trailing slashes, nested files/folders, and prevents sibling-prefix false
 * positives (e.g. `/ws` vs `/ws-other/a.md`). Falls back to `targetPath` when
 * outside `workspaceRoot`.
 */
export function computeRelativePath(workspaceRoot: string, targetPath: string): string {
  if (!workspaceRoot || !targetPath) return targetPath
  const normRoot = normalizePathForRelative(workspaceRoot)
  const normTarget = normalizePathForRelative(targetPath)
  const isWindowsDrive = /^[A-Za-z]:\//.test(normRoot) && /^[A-Za-z]:\//.test(normTarget)

  const rootCmp = isWindowsDrive ? normRoot.toLowerCase() : normRoot
  const targetCmp = isWindowsDrive ? normTarget.toLowerCase() : normTarget

  if (targetCmp === rootCmp) return targetPath

  const prefix = rootCmp.endsWith('/') ? rootCmp : `${rootCmp}/`
  if (targetCmp.startsWith(prefix)) {
    return normTarget.slice(prefix.length)
  }
  return targetPath
}

export interface TreeRow {
  path: string
  name: string
  isDir: boolean
  depth: number
}

export interface TreeModel {
  /** Visible rows in display order (only expanded folders' children). */
  rows(): TreeRow[]
  /** Expand a folder — loads children if never loaded. */
  expand(path: string): Promise<void>
  collapse(path: string): void
  toggle(path: string): Promise<void>
  isExpanded(path: string): boolean
  /** Load (or reload) a directory's children; expanded state of child
   * folders survives a refresh. */
  refreshDir(path: string): Promise<void>
  /** Re-read every loaded directory affected by the given fs-changed
   * paths (the directories containing them, plus the paths themselves
   * when they are loaded dirs). */
  refreshForChangedPaths(paths: string[]): Promise<void>
  /** Re-read the workspace root and every currently expanded directory. */
  refreshAllLoaded(): Promise<void>
  /** Drop everything (new workspace or closed). */
  reset(root: string | null): void
  readonly root: string | null
}

function parentDir(path: string): string {
  const i = path.lastIndexOf('/')
  return i <= 0 ? '/' : path.slice(0, i)
}

export function createTreeModel(
  listDir: (path: string) => Promise<FsDirEntry[]>,
  initialRoot: string | null = null,
): TreeModel {
  let root = initialRoot
  let generation = 0
  const children = new Map<string, FsDirEntry[]>()
  const expanded = new Set<string>()
  const loading = new Set<string>()
  const pendingReload = new Set<string>()

  const load = async (path: string): Promise<void> => {
    if (loading.has(path)) {
      pendingReload.add(path)
      return
    }
    const gen = generation
    loading.add(path)
    try {
      do {
        pendingReload.delete(path)
        let entries: FsDirEntry[]
        try {
          entries = await listDir(path)
        } catch {
          entries = []
        }
        if (gen !== generation) return
        children.set(path, entries)
      } while (pendingReload.has(path) && gen === generation)
    } finally {
      loading.delete(path)
      if (gen !== generation) pendingReload.delete(path)
    }
  }

  const collect = (dir: string, depth: number, out: TreeRow[]): void => {
    const kids = children.get(dir)
    if (!kids) return
    for (const k of kids) {
      out.push({ path: k.path, name: k.name, isDir: k.isDir, depth })
      if (k.isDir && expanded.has(k.path)) collect(k.path, depth + 1, out)
    }
  }

  return {
    get root() {
      return root
    },
    rows() {
      const out: TreeRow[] = []
      if (root) collect(root, 0, out)
      return out
    },
    async expand(path) {
      expanded.add(path)
      if (!children.has(path)) await load(path)
    },
    collapse(path) {
      expanded.delete(path)
    },
    async toggle(path) {
      if (expanded.has(path)) {
        expanded.delete(path)
      } else {
        expanded.add(path)
        if (!children.has(path)) await load(path)
      }
    },
    isExpanded(path) {
      return expanded.has(path)
    },
    async refreshDir(path) {
      await load(path)
    },
    async refreshForChangedPaths(paths) {
      const dirs = new Set<string>()
      for (const p of paths) {
        const parent = parentDir(p)
        if (children.has(parent)) dirs.add(parent)
        if (children.has(p)) dirs.add(p) // the path itself is a loaded dir
      }
      await Promise.all(Array.from(dirs).map((d) => load(d)))
    },
    async refreshAllLoaded() {
      const dirs = new Set<string>()
      if (root) dirs.add(root)
      for (const d of expanded) dirs.add(d)
      await Promise.all(Array.from(dirs).map((d) => load(d)))
    },
    reset(newRoot) {
      generation += 1
      root = newRoot
      children.clear()
      expanded.clear()
      pendingReload.clear()
    },
  }
}
