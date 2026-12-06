// Cached workspace file listing (v0.3 step 4): populated once per workspace
// root and refreshed on fs-changed, debounced. The palette reads this
// synchronously; the search panel uses it only for the empty-workspace hint.
import { platform } from '../platform'
import { setUi } from './uiStore'

export interface WorkspaceFile {
  path: string
  relPath: string
  name: string
}

export const MARKDOWN_EXTENSIONS = ['md', 'markdown', 'mdown', 'mkd']

let files: WorkspaceFile[] = []
let cachedRoot: string | null = null
let loading: Promise<void> | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null

export function getWorkspaceFiles(): WorkspaceFile[] {
  return files
}

export async function loadWorkspaceFiles(root: string): Promise<void> {
  cachedRoot = root
  const p = (async () => {
    try {
      const list = await platform.listWorkspaceFiles(root, MARKDOWN_EXTENSIONS)
      // Only apply when the root hasn't changed underneath us.
      if (cachedRoot === root) {
        files = list
        setUi({ workspaceFilesVersion: (Date.now() % 1e9) + 1 })
      }
    } catch {
      if (cachedRoot === root) files = []
    }
  })()
  loading = p
  await p
  if (loading === p) loading = null
}

/** Debounced refresh, called from fs-changed. */
export function scheduleWorkspaceFilesRefresh(): void {
  if (!cachedRoot) return
  if (refreshTimer) clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => {
    if (cachedRoot) void loadWorkspaceFiles(cachedRoot)
  }, 400)
}

export function clearWorkspaceFiles(): void {
  files = []
  cachedRoot = null
}

/** Test hook. */
export function setWorkspaceFilesForTest(list: WorkspaceFile[]): void {
  files = list
}
