import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { browserPlatform } from '../platform/browser'
import type {
  MdBacklinkItem,
  MdIndexedFileInfo,
  MdTasksQueryResult,
  Platform,
} from '../platform/types'
import {
  clearLiveOverlay,
  extractLiveDocSnapshot,
  extractTaskDueDate,
  getBacklinksFor,
  getIndexedFiles,
  getLiveOverlay,
  getMergedTasks,
  LIVE_OVERLAY_DEBOUNCE_MS,
  loadBacklinksFor,
  resetWorkspaceIndexForTest,
  scheduleLiveOverlayUpdate,
  setLiveOverlay,
  startWorkspaceIndexEvents,
  subscribeWorkspaceIndex,
  syncWorkspaceIndex,
  WorkspaceCatalog,
} from './workspaceIndex'
import { setWorkspaceFilesForTest } from './workspaceFiles'

function makeMockPlatform(opts: {
  files?: MdIndexedFileInfo[]
  backlinksByTarget?: Record<string, MdBacklinkItem[]>
  tasks?: MdTasksQueryResult
}) {
  let updatedCb: ((wsRoot: string) => void) | null = null
  const state = {
    files: opts.files ?? [],
    backlinksByTarget: opts.backlinksByTarget ?? {},
    tasks: opts.tasks ?? { tasks: [], countsByDate: {} },
  }
  const plat: Platform = {
    ...browserPlatform,
    os: 'mac',
    mdIndexSyncWorkspace: vi.fn(async (wsRoot: string) => ({
      workspaceRoot: wsRoot,
      totalFiles: state.files.length,
      indexedFiles: state.files.length,
      skippedFiles: 0,
      removedFiles: 0,
      durationMs: 2,
    })),
    mdIndexRefreshFile: vi.fn(async () => true),
    mdIndexFiles: vi.fn(async () => state.files),
    mdIndexBacklinks: vi.fn(async (_wsRoot: string, targetPath: string) => {
      return state.backlinksByTarget[targetPath] ?? []
    }),
    mdIndexTasks: vi.fn(async () => state.tasks),
    onMdIndexUpdated: vi.fn((cb: (wsRoot: string) => void) => {
      updatedCb = cb
      return () => {
        if (updatedCb === cb) updatedCb = null
      }
    }),
  }
  return {
    plat,
    state,
    emitUpdated(wsRoot: string) {
      updatedCb?.(wsRoot)
    },
  }
}

describe('extractLiveDocSnapshot & WorkspaceCatalog', () => {
  it('parses headings, wikilinks, relative markdown links, and tasks while skipping code/math/html/frontmatter', () => {
    const source = [
      '---',
      'title: Frontmatter [[ignored]]',
      '- [ ] frontmatter task 📅 2026-12-25',
      '---',
      '# Alpha Note',
      'See [[beta#Intro|Beta Intro]] and [Gamma Guide](docs/gamma.md#setup).',
      'Skip embed ![[beta]], external [web](https://example.com/a.md), inline `[[code]]`, math $[[math]]$.',
      '```markdown',
      '[[in-fence]] and [bad](beta.md)',
      '- [ ] task in fence 📅 2026-12-25',
      '```',
      '$$',
      '[[in-math]]',
      '$$',
      '<!-- [[in-comment]] -->',
      '    [[in-indented-code]]',
      '## Action Items',
      '- [ ] Ship backlinks 📅\uFE0F 2026-12-23',
      '1. [x] Keyboard date @2026-12-24',
      '- [ ] Reject invalid date 📅 2026-02-30 and @2026-13-01',
    ].join('\n')

    const snap = extractLiveDocSnapshot({
      source,
      sourcePath: '/ws/alpha.md',
      workspaceRoot: '/ws',
      os: 'mac',
    })

    expect(snap.title).toBe('Alpha Note')
    expect(snap.headings).toEqual(['Alpha Note', 'Action Items'])
    expect(snap.links).toHaveLength(2)
    expect(snap.links[0]).toMatchObject({
      line: 6,
      targetRaw: 'beta',
      heading: 'Intro',
      alias: 'Beta Intro',
      kind: 'wikilink',
    })
    expect(snap.links[1]).toMatchObject({
      line: 6,
      targetRaw: 'docs/gamma.md',
      heading: 'setup',
      alias: 'Gamma Guide',
      kind: 'markdown',
    })

    expect(snap.tasks).toHaveLength(3)
    expect(snap.tasks[0]).toMatchObject({
      line: 18,
      checked: false,
      dueDate: '2026-12-23',
    })
    expect(snap.tasks[1]).toMatchObject({
      line: 19,
      checked: true,
      dueDate: '2026-12-24',
    })
    expect(snap.tasks[2]).toMatchObject({
      line: 20,
      checked: false,
      dueDate: null,
    })
  })

  it('rejects email-like @ dates and inline code dates in extractTaskDueDate', () => {
    expect(extractTaskDueDate('contact foo@2026-12-25.com')).toBeNull()
    expect(extractTaskDueDate('code `📅 2026-12-25` and `@2026-12-25`')).toBeNull()
    expect(extractTaskDueDate('due @2026-12-25!')).toBe('2026-12-25')
    expect(extractTaskDueDate('leap day 📅 2024-02-29')).toBe('2024-02-29')
    expect(extractTaskDueDate('non-leap 📅 2025-02-29')).toBeNull()
  })

  it('disambiguates duplicate basenames by same dir -> shortest path -> lexicographical', () => {
    const catalog = new WorkspaceCatalog([
      'notes/guide.md',
      'guide.md',
      'a/b/guide.md',
      'docs/spec.md',
    ])
    // Same directory wins over shorter root path
    expect(catalog.resolveTarget('notes/alpha.md', 'guide', 'wikilink')).toBe('notes/guide')
    // From unrelated dir, shortest path wins
    expect(catalog.resolveTarget('docs/other.md', 'guide', 'wikilink')).toBe('guide')
    // Path-qualified wikilink falls back to workspace root when not relative to source dir
    expect(catalog.resolveTarget('notes/alpha.md', 'docs/spec', 'wikilink')).toBe('docs/spec')
  })
})

describe('workspaceIndex store + Live Overlay merge', () => {
  beforeEach(() => {
    resetWorkspaceIndexForTest()
    setWorkspaceFilesForTest([])
  })

  afterEach(() => {
    vi.useRealTimers()
    resetWorkspaceIndexForTest()
    setWorkspaceFilesForTest([])
  })

  it('merges SQLite backlinks with dirty Live Overlay and falls back on clearLiveOverlay', async () => {
    const { plat } = makeMockPlatform({
      files: [
        { path: '/ws/a.md', relPath: 'a.md', title: 'Alpha', headings: ['Alpha'] },
        { path: '/ws/b.md', relPath: 'b.md', title: 'Beta', headings: ['Beta'] },
        { path: '/ws/c.md', relPath: 'c.md', title: 'Gamma', headings: ['Gamma'] },
      ],
      backlinksByTarget: {
        '/ws/b.md': [
          {
            sourcePath: '/ws/a.md',
            sourceTitle: 'Alpha',
            line: 2,
            col: 1,
            targetRaw: 'b',
            heading: '',
            alias: '',
            kind: 'wikilink',
            context: 'From SQLite [[b]]',
          },
        ],
      },
    })

    await syncWorkspaceIndex('/ws', plat)
    const initial = await loadBacklinksFor('/ws/b.md', plat)
    expect(initial).toHaveLength(1)
    expect(initial[0].sourcePath).toBe('/ws/a.md')

    // Dirty c.md adds both a wikilink and a standard .md link to b.md (unsaved!)
    setLiveOverlay(
      '/ws/c.md',
      extractLiveDocSnapshot({
        source: '# Gamma Live\nReferencing [[b]] and [Beta Doc](b.md).',
        sourcePath: '/ws/c.md',
        workspaceRoot: '/ws',
      }),
    )

    const merged = getBacklinksFor('/ws/b.md')
    expect(merged).toHaveLength(3)
    expect(merged.map((m) => [m.sourcePath, m.kind])).toEqual([
      ['/ws/a.md', 'wikilink'],
      ['/ws/c.md', 'wikilink'],
      ['/ws/c.md', 'markdown'],
    ])
    expect(merged[1].sourceTitle).toBe('Gamma Live')

    // Dirty a.md removes its link to b.md -> Live Overlay MUST supersede SQLite row!
    setLiveOverlay(
      '/ws/a.md',
      extractLiveDocSnapshot({
        source: '# Alpha\nNo links here anymore.',
        sourcePath: '/ws/a.md',
        workspaceRoot: '/ws',
      }),
    )
    const afterRemove = getBacklinksFor('/ws/b.md')
    expect(afterRemove.map((m) => m.sourcePath)).toEqual(['/ws/c.md', '/ws/c.md'])

    // Closing/saving a.md clears overlay -> SQLite row returns cleanly
    clearLiveOverlay('/ws/a.md')
    expect(getBacklinksFor('/ws/b.md').map((m) => m.sourcePath)).toEqual([
      '/ws/a.md',
      '/ws/c.md',
      '/ws/c.md',
    ])
  })

  it('excludes self-links by default and includes them when includeSelf is true', async () => {
    const { plat } = makeMockPlatform({
      files: [{ path: '/ws/b.md', relPath: 'b.md', title: 'Beta', headings: ['Beta', 'Sub'] }],
      backlinksByTarget: {
        '/ws/b.md': [
          {
            sourcePath: '/ws/b.md',
            sourceTitle: 'Beta',
            line: 3,
            col: 1,
            targetRaw: '',
            heading: 'Sub',
            alias: '',
            kind: 'wikilink',
            context: 'Jump to [[#Sub]]',
          },
        ],
      },
    })
    await syncWorkspaceIndex('/ws', plat)
    await loadBacklinksFor('/ws/b.md', plat)
    expect(getBacklinksFor('/ws/b.md')).toHaveLength(0)
    expect(getBacklinksFor('/ws/b.md', { includeSelf: true })).toHaveLength(1)
  })

  it('merges SQLite tasks + Live Overlay tasks and recomputes countsByDate', async () => {
    const { plat } = makeMockPlatform({
      files: [
        { path: '/ws/a.md', relPath: 'a.md', title: 'Alpha', headings: ['Alpha'] },
        { path: '/ws/b.md', relPath: 'b.md', title: 'Beta', headings: ['Beta'] },
      ],
      tasks: {
        tasks: [
          {
            sourcePath: '/ws/a.md',
            sourceTitle: 'Alpha',
            line: 2,
            checked: false,
            text: 'Disk task 📅 2026-12-23',
            dueDate: '2026-12-23',
            rawLineHash: 'hash-a',
          },
          {
            sourcePath: '/ws/b.md',
            sourceTitle: 'Beta',
            line: 2,
            checked: true,
            text: 'Done disk task 📅 2026-12-23',
            dueDate: '2026-12-23',
            rawLineHash: 'hash-b',
          },
        ],
        countsByDate: { '2026-12-23': { total: 2, open: 1, completed: 1 } },
      },
    })

    await syncWorkspaceIndex('/ws', plat)

    // Overlay replaces a.md tasks and updates title/headings
    setLiveOverlay(
      '/ws/a.md',
      extractLiveDocSnapshot({
        source:
          '# Alpha Updated\n- [x] Finished live 📅 2026-12-23\n- [ ] New tomorrow @2026-12-24',
        sourcePath: '/ws/a.md',
        workspaceRoot: '/ws',
      }),
    )

    const all = getMergedTasks()
    expect(all.tasks).toHaveLength(3)
    expect(all.countsByDate['2026-12-23']).toEqual({ total: 2, open: 0, completed: 2 })
    expect(all.countsByDate['2026-12-24']).toEqual({ total: 1, open: 1, completed: 0 })

    const openOnly = getMergedTasks({ checked: false })
    expect(openOnly.tasks).toHaveLength(1)
    expect(openOnly.tasks[0].dueDate).toBe('2026-12-24')

    const files = getIndexedFiles()
    expect(files.find((f) => f.path === '/ws/a.md')?.title).toBe('Alpha Updated')
  })

  it('coalesces rapid edits into a single 500ms idle-debounced extraction (ADR 0001 §6)', async () => {
    vi.useFakeTimers()
    const { plat } = makeMockPlatform({
      files: [{ path: '/ws/b.md', relPath: 'b.md', title: 'Beta', headings: [] }],
    })
    await syncWorkspaceIndex('/ws', plat)

    let latestDoc = '# Draft\n'
    const readSource = vi.fn(() => latestDoc)
    const onUpdate = vi.fn()
    const unsub = subscribeWorkspaceIndex(onUpdate)

    // Simulate 10 rapid keystrokes spaced 40ms apart (400ms total < 500ms debounce)
    for (let i = 0; i < 10; i++) {
      latestDoc = `# Draft\nTyping ${i} [[b]]`
      scheduleLiveOverlayUpdate('/ws/draft.md', readSource)
      vi.advanceTimersByTime(40)
    }

    // Zero calls during active typing!
    expect(readSource).not.toHaveBeenCalled()
    expect(getLiveOverlay('/ws/draft.md')).toBeNull()

    // Advance remaining idle time up to 500ms
    vi.advanceTimersByTime(LIVE_OVERLAY_DEBOUNCE_MS)
    expect(readSource).toHaveBeenCalledTimes(1)
    expect(getLiveOverlay('/ws/draft.md')?.links).toHaveLength(1)
    expect(getBacklinksFor('/ws/b.md')).toHaveLength(1)
    expect(onUpdate).toHaveBeenCalled()

    unsub()
  })

  it('reloads SQLite index when Rust emits md-index-updated', async () => {
    vi.useFakeTimers()
    const { plat, state, emitUpdated } = makeMockPlatform({
      files: [{ path: '/ws/b.md', relPath: 'b.md', title: 'Beta', headings: [] }],
      backlinksByTarget: { '/ws/b.md': [] },
    })

    const unsub = startWorkspaceIndexEvents(plat)
    await syncWorkspaceIndex('/ws', plat)
    expect(await loadBacklinksFor('/ws/b.md', plat)).toHaveLength(0)

    // Simulate Rust watcher indexing a newly saved file on disk
    state.backlinksByTarget['/ws/b.md'] = [
      {
        sourcePath: '/ws/new.md',
        sourceTitle: 'New Note',
        line: 1,
        col: 1,
        targetRaw: 'b',
        heading: '',
        alias: '',
        kind: 'wikilink',
        context: 'See [[b]]',
      },
    ]
    emitUpdated('/ws')
    await vi.advanceTimersByTimeAsync(100)

    expect(getBacklinksFor('/ws/b.md')).toHaveLength(1)
    expect(getBacklinksFor('/ws/b.md')[0].sourceTitle).toBe('New Note')
    unsub()
  })
})
