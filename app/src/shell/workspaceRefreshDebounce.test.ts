// Deterministic fake-timer regression tests for workspace/file-tree/Git burst
// event coalescing, in-flight concurrency deduplication, and trailing re-scan
// (Issue #361).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { browserPlatform } from '../platform/browser'
import type { FsDirEntry, GitStatusResult, Platform } from '../platform/types'
import { CardManager } from './cardManager'
import { createTreeModel } from './fileTree'
import { refreshGitStatus, resetGitStoreForTests, scheduleGitRefresh } from './gitStore'
import { setUi } from './uiStore'
import { WorkspaceController } from './workspaceController'
import {
  clearWorkspaceFiles,
  getWorkspaceFiles,
  loadWorkspaceFiles,
  scheduleWorkspaceFilesRefresh,
  type WorkspaceFile,
} from './workspaceFiles'

function createDeferred<T>() {
  let resolve!: (val: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
  }
}

function makeEmptyGitStatus(): GitStatusResult {
  return {
    isRepo: true,
    branch: 'main',
    headShort: '6f0730a',
    upstream: null,
    detached: false,
    ahead: 0,
    behind: 0,
    staged: [],
    unstaged: [],
    untracked: [],
    recentCommits: [],
  }
}

describe('workspace / file tree / Git burst refresh coalescing (Issue #361)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    clearWorkspaceFiles()
    resetGitStoreForTests()
    setUi({ workspaceRoot: null, treeVersion: 0 })
  })

  afterEach(() => {
    clearWorkspaceFiles()
    resetGitStoreForTests()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('deduplicates in-flight loadWorkspaceFiles and runs a single trailing scan on burst', async () => {
    const first = createDeferred<WorkspaceFile[]>()
    const second = createDeferred<WorkspaceFile[]>()
    let callCount = 0

    const plat: Platform = {
      ...browserPlatform,
      listWorkspaceFiles: vi.fn(() => {
        callCount += 1
        return callCount === 1 ? first.promise : second.promise
      }),
    }

    const p1 = loadWorkspaceFiles('/ws', plat)
    expect(callCount).toBe(1)

    // Burst of 10 scheduled refreshes + 2 overlapping calls while first scan is in flight.
    for (let i = 0; i < 10; i++) {
      scheduleWorkspaceFilesRefresh(100, plat)
    }
    vi.advanceTimersByTime(100)
    void loadWorkspaceFiles('/ws', plat)
    void loadWorkspaceFiles('/ws', plat)
    await flushMicrotasks()

    // Must NOT launch concurrent overlapping scans while first is still running.
    expect(callCount).toBe(1)

    // Resolve first scan -> triggers exactly ONE trailing scan.
    first.resolve([{ path: '/ws/a.md', relPath: 'a.md', name: 'a.md' }])
    await flushMicrotasks()
    expect(callCount).toBe(2)

    second.resolve([
      { path: '/ws/a.md', relPath: 'a.md', name: 'a.md' },
      { path: '/ws/b.md', relPath: 'b.md', name: 'b.md' },
    ])
    await p1
    await flushMicrotasks()

    expect(callCount).toBe(2)
    expect(getWorkspaceFiles().map((f) => f.name)).toEqual(['a.md', 'b.md'])
  })

  it('coalesces concurrent TreeModel.refreshDir calls into active + single trailing reload', async () => {
    const first = createDeferred<FsDirEntry[]>()
    const second = createDeferred<FsDirEntry[]>()
    let calls = 0

    const tree = createTreeModel(
      vi.fn(() => {
        calls += 1
        return calls === 1 ? first.promise : second.promise
      }),
      '/ws',
    )

    const initial = tree.refreshDir('/ws')
    expect(calls).toBe(1)

    // Multiple burst refreshes while first listDir is still running.
    void tree.refreshDir('/ws')
    void tree.refreshDir('/ws')
    void tree.refreshDir('/ws')
    expect(calls).toBe(1)

    first.resolve([{ name: 'old.md', path: '/ws/old.md', isDir: false }])
    await flushMicrotasks()
    expect(calls).toBe(2)

    second.resolve([
      { name: 'old.md', path: '/ws/old.md', isDir: false },
      { name: 'new.md', path: '/ws/new.md', isDir: false },
    ])
    await initial
    await flushMicrotasks()

    expect(calls).toBe(2)
    expect(tree.rows().map((r) => r.name)).toEqual(['old.md', 'new.md'])
  })

  it('executes single fs-changed immediately and coalesces rapid burst fs-changed events in WorkspaceController', async () => {
    const fsListenerRef: { current: ((paths: string[], kinds: string[]) => void) | null } = {
      current: null,
    }
    const listDir = vi.fn(async (_dir: string): Promise<FsDirEntry[]> => [
      { name: 'a.md', path: '/ws/a.md', isDir: false },
    ])
    const gitStatus = vi.fn(async () => makeEmptyGitStatus())
    const listWorkspaceFiles = vi.fn(async () => [])

    const plat: Platform = {
      ...browserPlatform,
      canonicalizePath: vi.fn(async (p: string) => p),
      watchWorkspace: vi.fn(async () => {}),
      listDir,
      listWorkspaceFiles,
      gitStatus,
      onFsChanged: (cb) => {
        fsListenerRef.current = cb
        return () => {
          fsListenerRef.current = null
        }
      },
    }
    const manager = new CardManager({ platform: plat, notify: vi.fn() })
    const ctrl = new WorkspaceController({
      platform: plat,
      manager,
      notify: vi.fn(),
      fileExtensions: () => ['md'],
      fsCooldownMs: 150,
    })

    await ctrl.setRoot('/ws')
    await flushMicrotasks()
    listDir.mockClear()
    gitStatus.mockClear()
    listWorkspaceFiles.mockClear()

    // 1. Single fs-changed fires immediately on leading edge (0ms lag).
    fsListenerRef.current?.(['/ws/a.md'], ['modify'])
    await flushMicrotasks()
    expect(listDir).toHaveBeenCalledTimes(1)

    // 2. Burst of 20 fs-changed events during the 150ms cooldown window -> zero immediate storms.
    for (let i = 0; i < 20; i++) {
      fsListenerRef.current?.([`/ws/file-${i}.md`, '/ws/a.md'], ['modify', 'modify'])
    }
    await flushMicrotasks()
    expect(listDir).toHaveBeenCalledTimes(1)
    expect(gitStatus).not.toHaveBeenCalled()

    // 3. Cooldown elapses -> exactly ONE trailing tree flush runs for the entire 20-event burst.
    vi.advanceTimersByTime(150)
    await flushMicrotasks()
    expect(listDir).toHaveBeenCalledTimes(2)

    // 4. Debounced gitStatus & workspaceFiles each coalesce to ONE call after their timers elapse.
    vi.advanceTimersByTime(400)
    await flushMicrotasks()
    expect(gitStatus).toHaveBeenCalledTimes(1)
    expect(listWorkspaceFiles).toHaveBeenCalledTimes(1)

    ctrl.dispose()
  })

  it('prevents overlapping gitStatus calls on scheduled burst while keeping explicit refreshGitStatus immediate', async () => {
    const first = createDeferred<GitStatusResult>()
    const second = createDeferred<GitStatusResult>()
    let calls = 0

    const plat: Platform = {
      ...browserPlatform,
      gitStatus: vi.fn(() => {
        calls += 1
        return calls === 1 ? first.promise : second.promise
      }),
    }

    // Explicit user refresh runs immediately (0ms delay).
    const p1 = refreshGitStatus('/ws', plat)
    expect(calls).toBe(1)

    // Multiple scheduled refreshes fire while first gitStatus is still running -> queued as single trailing refresh.
    scheduleGitRefresh('/ws', 100, plat)
    vi.advanceTimersByTime(100)
    scheduleGitRefresh('/ws', 100, plat)
    vi.advanceTimersByTime(100)
    await flushMicrotasks()
    expect(calls).toBe(1)

    // Completing the first refresh triggers exactly ONE trailing gitStatus call.
    first.resolve(makeEmptyGitStatus())
    await p1
    await flushMicrotasks()
    expect(calls).toBe(2)

    second.resolve(makeEmptyGitStatus())
    await flushMicrotasks()
    expect(calls).toBe(2)
  })
})
