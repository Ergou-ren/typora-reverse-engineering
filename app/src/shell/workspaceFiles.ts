// Cached workspace file listing (v0.3 step 4): populated once per workspace
// root and refreshed on fs-changed, debounced with in-flight deduplication and
// a single trailing re-scan when bursts arrive mid-enumeration (Issue #361).
import { platform } from '../platform'
import type { Platform } from '../platform/types'
import { listSupportedExtensions } from './modules'
import { setUi } from './uiStore'

export interface WorkspaceFile {
  path: string
  relPath: string
  name: string
}

let files: WorkspaceFile[] = []
let cachedRoot: string | null = null
let activePlatform: Platform = platform
let inFlight: Promise<void> | null = null
let inFlightRoot: string | null = null
let pendingTrailingRoot: string | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null

export function getWorkspaceFiles(): WorkspaceFile[] {
  return files
}

export async function loadWorkspaceFiles(root: string, plat: Platform = platform): Promise<void> {
  cachedRoot = root
  activePlatform = plat
  if (refreshTimer) {
    clearTimeout(refreshTimer)
    refreshTimer = null
  }
  if (inFlight && inFlightRoot === root) {
    pendingTrailingRoot = root
    return inFlight
  }

  const run = async (targetRoot: string): Promise<void> => {
    inFlightRoot = targetRoot
    try {
      const list = await activePlatform.listWorkspaceFiles(targetRoot, listSupportedExtensions())
      // Only apply when the root hasn't changed underneath us.
      if (cachedRoot === targetRoot) {
        files = list
        setUi({ workspaceFilesVersion: (Date.now() % 1e9) + 1 })
      }
    } catch {
      if (cachedRoot === targetRoot) files = []
    }
  }

  const p = (async () => {
    let nextRoot: string | null = root
    while (nextRoot && cachedRoot === nextRoot) {
      pendingTrailingRoot = null
      await run(nextRoot)
      if (pendingTrailingRoot && pendingTrailingRoot === cachedRoot) {
        nextRoot = pendingTrailingRoot
      } else {
        nextRoot = null
      }
    }
  })()

  inFlight = p
  try {
    await p
  } finally {
    if (inFlight === p) {
      inFlight = null
      inFlightRoot = null
    }
  }
}

/** Debounced refresh, called from fs-changed. */
export function scheduleWorkspaceFilesRefresh(delayMs = 400, plat?: Platform): void {
  if (!cachedRoot) return
  if (plat) activePlatform = plat
  if (refreshTimer) clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => {
    refreshTimer = null
    if (cachedRoot) void loadWorkspaceFiles(cachedRoot, activePlatform)
  }, delayMs)
}

export function clearWorkspaceFiles(): void {
  if (refreshTimer) {
    clearTimeout(refreshTimer)
    refreshTimer = null
  }
  files = []
  cachedRoot = null
  pendingTrailingRoot = null
  activePlatform = platform
}

/** Test hook. */
export function setWorkspaceFilesForTest(list: WorkspaceFile[]): void {
  files = list
}
