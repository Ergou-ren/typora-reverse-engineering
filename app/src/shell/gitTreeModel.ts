// Pure tree/list grouping, compact single-child folder merging, badge map
// builders, and relative time formatters for Git sidebar & file tree badges
// (ADR 0023, Issue #318).

import type { GitFileStatus, GitStatusCode, GitStatusResult, PlatformOS } from '../platform/types'

export interface GitTreeFolderNode {
  kind: 'folder'
  /** Full slash-joined folder path relative to repo root (e.g. `notes/2026`). */
  path: string
  /** Compact display label with single-child chains joined (e.g. `notes / 2026`). */
  label: string
  children: GitTreeNode[]
}

export interface GitTreeFileNode {
  kind: 'file'
  name: string
  file: GitFileStatus
}

export type GitTreeNode = GitTreeFolderNode | GitTreeFileNode

interface MutableFolder {
  segment: string
  fullPath: string
  folders: Map<string, MutableFolder>
  files: GitFileStatus[]
}

function finalizeFolder(folder: MutableFolder): GitTreeFolderNode {
  // Compact single-child folder chains (no direct files, exactly 1 child folder):
  // e.g. `notes` -> `2026` becomes label `notes / 2026` with path `notes/2026`.
  let cur = folder
  const labels = [cur.segment]
  while (cur.files.length === 0 && cur.folders.size === 1) {
    const next = cur.folders.values().next().value as MutableFolder
    labels.push(next.segment)
    cur = next
  }

  const childFolders = Array.from(cur.folders.values())
    .sort((a, b) => a.segment.toLowerCase().localeCompare(b.segment.toLowerCase()))
    .map(finalizeFolder)

  const childFiles: GitTreeFileNode[] = [...cur.files]
    .sort((a, b) => a.path.toLowerCase().localeCompare(b.path.toLowerCase()))
    .map((file) => {
      const idx = file.path.lastIndexOf('/')
      const name = idx >= 0 ? file.path.slice(idx + 1) : file.path
      return { kind: 'file', name, file }
    })

  return {
    kind: 'folder',
    path: cur.fullPath,
    label: labels.join(' / '),
    children: [...childFolders, ...childFiles],
  }
}

/** Builds a sorted collapsible folder tree with compact single-child folder chains. */
export function buildGitFileTree(files: GitFileStatus[]): GitTreeNode[] {
  const root: MutableFolder = {
    segment: '',
    fullPath: '',
    folders: new Map(),
    files: [],
  }

  for (const file of files) {
    const clean = file.path.replace(/\\/g, '/').replace(/^\/+/, '')
    const parts = clean.split('/').filter(Boolean)
    if (parts.length <= 1) {
      root.files.push(file)
      continue
    }
    let cur = root
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]
      let child = cur.folders.get(seg)
      if (!child) {
        child = {
          segment: seg,
          fullPath: cur.fullPath ? `${cur.fullPath}/${seg}` : seg,
          folders: new Map(),
          files: [],
        }
        cur.folders.set(seg, child)
      }
      cur = child
    }
    cur.files.push(file)
  }

  const topFolders = Array.from(root.folders.values())
    .sort((a, b) => a.segment.toLowerCase().localeCompare(b.segment.toLowerCase()))
    .map(finalizeFolder)

  const topFiles: GitTreeFileNode[] = [...root.files]
    .sort((a, b) => a.path.toLowerCase().localeCompare(b.path.toLowerCase()))
    .map((file) => ({
      kind: 'file',
      name: file.path.split('/').pop() ?? file.path,
      file,
    }))

  return [...topFolders, ...topFiles]
}

/** Splits a repo-relative path into filename and muted parent dir hint (for List Mode). */
export function splitGitRelPath(relPath: string): { name: string; dirHint: string } {
  const clean = relPath.replace(/\\/g, '/')
  const idx = clean.lastIndexOf('/')
  if (idx < 0) return { name: clean, dirHint: '' }
  return {
    name: clean.slice(idx + 1),
    dirHint: `${clean.slice(0, idx)}/`,
  }
}

function normalizeSep(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '') || '/'
}

const CODE_PRIORITY: Record<GitStatusCode, number> = {
  C: 6,
  D: 5,
  M: 4,
  R: 3,
  A: 2,
  U: 1,
}

export interface GitBadgeMaps {
  /** Absolute normalized file path -> highest-priority Git status code (`M`/`A`/`D`/`R`/`U`). */
  fileBadges: Map<string, GitStatusCode>
  /** Absolute normalized directory path -> true when any descendant file has a Git change. */
  dirtyFolders: Set<string>
  /** Total unique changed files across staged, unstaged, and untracked lists. */
  totalChanges: number
}

export function buildGitBadgeMaps(
  workspaceRoot: string | null,
  status: GitStatusResult | null,
): GitBadgeMaps {
  const fileBadges = new Map<string, GitStatusCode>()
  const dirtyFolders = new Set<string>()
  if (!workspaceRoot || !status || !status.isRepo) {
    return { fileBadges, dirtyFolders, totalChanges: 0 }
  }

  const root = normalizeSep(workspaceRoot)
  const uniqueRel = new Set<string>()
  const all = [
    ...(status.conflicted ?? []),
    ...status.staged,
    ...status.unstaged,
    ...status.untracked,
  ]

  for (const item of all) {
    const rel = item.path.replace(/\\/g, '/').replace(/^\/+/, '')
    if (!rel) continue
    uniqueRel.add(rel)
    const abs = root === '/' ? `/${rel}` : `${root}/${rel}`
    const prev = fileBadges.get(abs)
    if (!prev || CODE_PRIORITY[item.code] > CODE_PRIORITY[prev]) {
      fileBadges.set(abs, item.code)
    }

    // Mark every ancestor folder inside workspace root as dirty for collapsed folder dots.
    const parts = rel.split('/')
    let cur = root
    for (let i = 0; i < parts.length - 1; i++) {
      cur = cur === '/' ? `/${parts[i]}` : `${cur}/${parts[i]}`
      dirtyFolders.add(cur)
    }
  }

  return { fileBadges, dirtyFolders, totalChanges: uniqueRel.size }
}

/** Formats a Unix timestamp (seconds) into a compact relative time label (`10m`, `2h`, `1d`). */
export function formatRelativeCommitTime(timestampSec: number, nowMs: number = Date.now()): string {
  const diffSec = Math.max(0, Math.floor(nowMs / 1000) - timestampSec)
  if (diffSec < 60) return 'now'
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d`
  const months = Math.floor(days / 30)
  if (months < 12) return `${months}mo`
  return `${Math.floor(months / 12)}y`
}

/** Recursively collects all changed files inside a Git tree folder node. */
export function collectFolderFiles(node: GitTreeFolderNode): GitFileStatus[] {
  const out: GitFileStatus[] = []
  const visit = (children: GitTreeNode[]) => {
    for (const child of children) {
      if (child.kind === 'file') out.push(child.file)
      else visit(child.children)
    }
  }
  visit(node.children)
  return out
}

/** Recursively collects all folder paths in a Git file tree (for collapse/expand all). */
export function collectAllFolderPaths(nodes: GitTreeNode[]): string[] {
  const out: string[] = []
  const visit = (list: GitTreeNode[]) => {
    for (const node of list) {
      if (node.kind === 'folder') {
        out.push(node.path)
        visit(node.children)
      }
    }
  }
  visit(nodes)
  return out
}

/** Splits working-tree entries into tracked changes and untracked (`U`) files so bulk discard never silently deletes untracked files. */
export function partitionWorkingFiles(files: readonly GitFileStatus[]): {
  tracked: GitFileStatus[]
  untracked: GitFileStatus[]
} {
  const tracked: GitFileStatus[] = []
  const untracked: GitFileStatus[] = []
  for (const file of files) {
    if (file.code === 'U') untracked.push(file)
    else tracked.push(file)
  }
  return { tracked, untracked }
}

/** Joins a workspace root and repo-relative POSIX path into an OS-appropriate absolute path. */
export function joinRepoPath(
  workspaceRoot: string,
  relPath: string,
  os: PlatformOS = 'mac',
): string {
  const sep = os === 'windows' && workspaceRoot.includes('\\') ? '\\' : '/'
  const cleanRoot = workspaceRoot.replace(/[/\\]+$/, '')
  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')
  if (!cleanRel) return workspaceRoot
  const formattedRel = sep === '\\' ? cleanRel.replace(/\//g, '\\') : cleanRel
  if (!cleanRoot) return `${sep}${formattedRel}`
  return `${cleanRoot}${sep}${formattedRel}`
}

/** Returns ordered ancestor directory paths between `workspaceRoot` (exclusive) and `relPath` (exclusive). */
export function ancestorDirsForRelPath(
  workspaceRoot: string,
  relPath: string,
  os: PlatformOS = 'mac',
): string[] {
  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')
  const parts = cleanRel.split('/').filter(Boolean)
  if (parts.length <= 1) return []
  const dirs: string[] = []
  let relAcc = ''
  for (let i = 0; i < parts.length - 1; i++) {
    relAcc = relAcc ? `${relAcc}/${parts[i]}` : parts[i]
    dirs.push(joinRepoPath(workspaceRoot, relAcc, os))
  }
  return dirs
}

/**
 * Computes viewport-safe context menu coordinates with automatic horizontal and
 * vertical edge flipping (e.g. upward flip for bottom Recent Commits rows) plus
 * clamping when neither side has full room.
 */
export function computeGitMenuPosition(
  anchor: { x: number; y: number },
  menuSize: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8,
): { left: number; top: number; flippedX: boolean; flippedY: boolean } {
  const maxLeft = Math.max(margin, viewport.width - menuSize.width - margin)
  const maxTop = Math.max(margin, viewport.height - menuSize.height - margin)

  const fitsRight = anchor.x + menuSize.width + margin <= viewport.width
  const flipLeftCandidate = anchor.x - menuSize.width
  const flippedX = !fitsRight && flipLeftCandidate >= margin
  const left = flippedX
    ? Math.min(Math.max(margin, flipLeftCandidate), maxLeft)
    : Math.min(Math.max(margin, anchor.x), maxLeft)

  const fitsDown = anchor.y + menuSize.height + margin <= viewport.height
  const flipUpCandidate = anchor.y - menuSize.height
  const flippedY = !fitsDown && flipUpCandidate >= margin
  const top = flippedY
    ? Math.min(Math.max(margin, flipUpCandidate), maxTop)
    : Math.min(Math.max(margin, anchor.y), maxTop)

  return { left, top, flippedX, flippedY }
}
