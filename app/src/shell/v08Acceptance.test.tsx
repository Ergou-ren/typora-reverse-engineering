// @vitest-environment jsdom
// v0.8 Links, Tasks & Calendar cross-module integration acceptance suite (Issue #182, ADR 0017).
// Verifies end-to-end interactions across #176 (derived index), #177 (wikilinks & export),
// #178 (500ms Live Overlay & BacklinksPanel), #179 (tasks & TasksWidget/TasksCard),
// and #180 (Daily Notes & CalendarWidget/CalendarCard), plus 1,000-file workspace index speed.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { undo } from '@codemirror/commands'
import {
  browserPlatform,
  clearBrowserMockMdIndex,
  seedBrowserMockMdIndex,
} from '../platform/browser'
import type { MdIndexedFileInfo, MdTaskItem, Platform, WorkspaceFileEntry } from '../platform/types'
import { __setSettingsForTest } from '../settings/store'
import { markdownModuleDefinition } from '../modules/markdown/module'
import { tasksModuleDefinition } from '../modules/tasks/module'
import { calendarModuleDefinition } from '../modules/calendar/module'
import { renderHtml } from '../modules/export/renderHtml'
import {
  exportHeadingId,
  parseWikiLinkRaw,
  relativeExportWikiHref,
  resolveWikiLinkTarget,
  shortestUniqueWikiTarget,
} from '../modules/markdown/wikilink'
import { openOrCreateDailyNote, resolveDailyNotePath } from '../modules/calendar/dailyNotes'
import { toggleTaskSafely } from '../modules/calendar/taskToggle'
import { CalendarView } from '../modules/calendar/CalendarView'
import { TasksView } from '../modules/tasks/TasksView'
import {
  flushTasksStoreForTests,
  resetTasksStoreForTests,
  startTasksStore,
} from '../modules/tasks/taskStore'
import { CardManager } from './cardManager'
import { isMarkdownCard } from './markdownGuard'
import { registerModule as registerShellModule, resetModulesForTests } from './modules'
import { setUi } from './uiStore'
import { BacklinksPanel } from './BacklinksPanel'
import { TasksWidget } from './TasksWidget'
import { CalendarWidget } from './CalendarWidget'
import {
  clearLiveOverlay,
  extractLiveDocSnapshot,
  getBacklinksFor,
  getIndexedFiles,
  getMergedTasks,
  loadBacklinksFor,
  resetWorkspaceIndexForTest,
  setLiveOverlay,
  syncWorkspaceIndex,
} from './workspaceIndex'

const TODAY = '2026-12-23'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// jsdom lacks Range.prototype.getClientRects used by CM6 layout measurement ticks.
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () =>
    ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList
}

describe('v0.8 cross-module integration acceptance (Issue #182, ADR 0017)', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    clearBrowserMockMdIndex()
    resetWorkspaceIndexForTest()
    resetTasksStoreForTests()
    resetModulesForTests()
    __setSettingsForTest({
      'dailyNotes.folder': 'daily',
      'dailyNotes.format': 'YYYY-MM-DD',
    })
    setUi({ workspaceRoot: '/ws' })
  })

  afterEach(() => {
    if (root) {
      act(() => {
        root!.unmount()
      })
      root = null
    }
    resetTasksStoreForTests()
    resetWorkspaceIndexForTest()
    clearBrowserMockMdIndex()
    setUi({ workspaceRoot: null })
    host.remove()
  })

  it('closes the loop on multi-doc wikilinks + standard .md backlinks + Live Overlay + HTML export', async () => {
    const files: WorkspaceFileEntry[] = [
      { path: '/ws/intro.md', relPath: 'intro.md', name: 'intro.md' },
      { path: '/ws/docs/intro.md', relPath: 'docs/intro.md', name: 'intro.md' },
      { path: '/ws/guide.md', relPath: 'guide.md', name: 'guide.md' },
      { path: '/ws/draft.md', relPath: 'draft.md', name: 'draft.md' },
    ]

    // 1. Disambiguation on colliding basenames (`intro.md` vs `docs/intro.md`)
    expect(shortestUniqueWikiTarget(files[1], files)).toBe('docs/intro')
    const parsedExplicit = parseWikiLinkRaw('[[docs/intro#Overview|Docs Intro]]')!
    const resolved = resolveWikiLinkTarget(parsedExplicit, {
      docPath: '/ws/guide.md',
      workspaceRoot: '/ws',
      workspaceFiles: files,
      os: 'mac',
    })
    expect(resolved.status).toBe('resolved')
    if (resolved.status === 'resolved') {
      expect(resolved.path).toBe('/ws/docs/intro.md')
      expect(resolved.heading).toBe('Overview')
    }

    // 2. HTML export converts wikilinks cleanly with zero raw `[[...]]` leakage
    const exported = renderHtml(
      '# Guide\n\nSee [[docs/intro#Overview|Docs Intro]], [[#Guide]], and [[missing-note]].\n',
      {
        resolveWikiLink: (parsed) => {
          const r = resolveWikiLinkTarget(parsed, {
            docPath: '/ws/guide.md',
            workspaceRoot: '/ws',
            workspaceFiles: files,
            os: 'mac',
          })
          if (r.status === 'self') {
            return { href: `#${exportHeadingId(r.heading)}`, label: parsed.displayText }
          }
          if (r.status === 'resolved') {
            return {
              href: relativeExportWikiHref('/ws/guide.md', r.path, r.heading, 'mac'),
              label: parsed.displayText,
            }
          }
          return null
        },
      },
    )
    expect(exported.body).not.toContain('[[')
    expect(exported.body).not.toContain(']]')
    expect(exported.body).toContain('Docs Intro')
    expect(exported.body).toContain('wb-wikilink-unresolved')

    // 3. BacklinksPanel merges SQLite wikilink + standard .md links with live unsaved overlay
    seedBrowserMockMdIndex('/ws', {
      files: files.map((f) => ({
        path: f.path,
        relPath: f.relPath,
        title: f.name.replace(/\.md$/, ''),
        headings: ['Overview'],
      })),
      backlinksByTarget: {
        '/ws/docs/intro.md': [
          {
            sourcePath: '/ws/guide.md',
            sourceTitle: 'guide',
            line: 3,
            col: 5,
            targetRaw: 'docs/intro',
            heading: 'Overview',
            alias: 'Docs Intro',
            kind: 'wikilink',
            context: 'See [[docs/intro#Overview|Docs Intro]]',
          },
          {
            sourcePath: '/ws/guide.md',
            sourceTitle: 'guide',
            line: 4,
            col: 1,
            targetRaw: 'docs/intro.md',
            heading: 'Overview',
            alias: '',
            kind: 'markdown',
            context: '[Standard](docs/intro.md#Overview)',
          },
        ],
      },
      tasks: [],
    })

    registerShellModule({
      id: 'markdown',
      fileExtensions: ['md', 'markdown'],
      definition: markdownModuleDefinition(),
    })

    const plat: Platform = {
      ...browserPlatform,
      readTextFile: async () => '# Docs Intro\n\n## Overview\n',
    }
    const manager = new CardManager({ platform: plat, notify: vi.fn() })
    await syncWorkspaceIndex('/ws', plat)
    await manager.open('/ws/docs/intro.md')

    root = createRoot(host)
    await act(async () => {
      root!.render(<BacklinksPanel manager={manager} />)
    })
    expect(host.textContent).toContain('guide')
    expect(host.textContent).toContain('See [[docs/intro#Overview|Docs Intro]]')
    expect(host.textContent).toContain('[Standard](docs/intro.md#Overview)')

    // Live unsaved draft referencing docs/intro appears immediately via Live Overlay
    await act(async () => {
      setLiveOverlay(
        '/ws/draft.md',
        extractLiveDocSnapshot({
          source: '# Draft\n\nUnsaved link to [[docs/intro]]\n',
          sourcePath: '/ws/draft.md',
          workspaceRoot: '/ws',
          os: 'mac',
        }),
      )
    })
    expect(host.textContent).toContain('Draft')
    expect(host.textContent).toContain('Unsaved link to [[docs/intro]]')

    // Clearing overlay reverts cleanly to SQLite rows
    await act(async () => {
      clearLiveOverlay('/ws/draft.md')
    })
    expect(host.textContent).not.toContain('Unsaved link to [[docs/intro]]')

    for (const c of manager.cards) c.dispose()
  })

  it('synchronizes open-card CM6 toggle + ⌘Z, closed-file hash conflict guard, and 4-way Tasks/Calendar UI', async () => {
    const openDoc = `# Plan\n\n- [ ] Open plan task 📅 ${TODAY}\n`
    const closedTask: MdTaskItem = {
      sourcePath: '/ws/closed.md',
      sourceTitle: 'closed',
      line: 2,
      checked: false,
      text: `Closed backlog task 📅 ${TODAY}`,
      dueDate: TODAY,
      rawLineHash: 'stale-hash',
    }

    seedBrowserMockMdIndex('/ws', {
      files: [
        { path: '/ws/plan.md', relPath: 'plan.md', title: 'Plan', headings: [] },
        { path: '/ws/closed.md', relPath: 'closed.md', title: 'closed', headings: [] },
      ],
      tasks: [
        {
          sourcePath: '/ws/plan.md',
          sourceTitle: 'Plan',
          line: 3,
          checked: false,
          text: `Open plan task 📅 ${TODAY}`,
          dueDate: TODAY,
          rawLineHash: 'plan-hash',
        },
        closedTask,
      ],
    })

    const toggleMarkdownTask = vi.fn(
      async (path: string, line: number, checked: boolean, hash: string) => {
        // Simulate external edit causing line-hash mismatch on closed.md
        if (path === '/ws/closed.md' && hash === 'stale-hash') {
          return {
            updated: false,
            conflict: true,
            conflictReason: 'line_hash_mismatch',
            checked,
            newLineHash: 'external-new-hash',
          }
        }
        return browserPlatform.toggleMarkdownTask(path, line, checked, hash)
      },
    )
    const mdIndexRefreshFile = vi.fn(async () => true)
    const writeTextFile = vi.fn(async () => {})
    const notify = vi.fn()

    const plat: Platform = {
      ...browserPlatform,
      readTextFile: async (p) => (p === '/ws/plan.md' ? openDoc : '# Closed\n'),
      writeTextFile,
      toggleMarkdownTask,
      mdIndexRefreshFile,
    }

    registerShellModule({
      id: 'markdown',
      fileExtensions: ['md', 'markdown'],
      definition: markdownModuleDefinition(),
    })

    const manager = new CardManager({ platform: plat, notify })
    startTasksStore(manager, plat, notify)
    await flushTasksStoreForTests()

    // Open plan.md in a real MarkdownCard
    const planCard = await manager.open('/ws/plan.md')
    expect(planCard && isMarkdownCard(planCard)).toBe(true)

    root = createRoot(host)
    const fakeCtx = {
      platform: plat,
      notify,
      openLink: vi.fn(async () => {}),
      toggleTask: (task: MdTaskItem) => toggleTaskSafely(task, { manager, platform: plat, notify }),
      openDailyNote: vi.fn(async () => {}),
    }

    await act(async () => {
      root!.render(
        <div>
          <CalendarWidget manager={manager} todayKeyOverride={TODAY} />
          <TasksWidget manager={manager} today={TODAY} />
          <TasksView onOpenTask={vi.fn()} today={TODAY} />
          <CalendarView
            ctx={fakeCtx}
            selectedDate={TODAY}
            viewYear={2026}
            viewMonth={12}
            onSelectDate={vi.fn()}
            onChangeMonth={vi.fn()}
          />
        </div>,
      )
    })

    // Both tasks appear across TasksWidget & TasksView
    expect(host.querySelectorAll('.wb-tw-item')).toHaveLength(2)
    expect(host.querySelectorAll('.wb-tasks-row')).toHaveLength(2)

    // 1. Toggle open plan.md task via CalendarView's toggleTaskSafely -> Path A CM6 tx (no disk write!)
    const planTask = getMergedTasks().tasks.find((t) => t.sourcePath === '/ws/plan.md')!
    await act(async () => {
      const ok = await toggleTaskSafely(planTask, { manager, platform: plat, notify })
      expect(ok).toBe(true)
    })
    expect(writeTextFile).not.toHaveBeenCalled()
    expect(toggleMarkdownTask).not.toHaveBeenCalled()
    expect(isMarkdownCard(planCard!) && planCard.view.state.doc.toString()).toContain(
      `- [x] Open plan task 📅 ${TODAY}`,
    )
    // TasksWidget & TasksView immediately drop the completed open task from open list
    expect(host.querySelectorAll('.wb-tw-item')).toHaveLength(1)
    expect(host.querySelectorAll('.wb-tasks-row')).toHaveLength(1)

    // ⌘Z undo inside open plan.md reverts the single-char toggle cleanly
    await act(async () => {
      expect(isMarkdownCard(planCard!) && undo(planCard.view)).toBe(true)
    })
    expect(isMarkdownCard(planCard!) && planCard.view.state.doc.toString()).toBe(openDoc)

    // 2. Toggle closed.md task with stale hash -> conflict guard refuses write, warns, refreshes index
    const closedCheck = host.querySelector<HTMLInputElement>(
      '[data-task-path="/ws/closed.md"] .wb-tw-check',
    )!
    await act(async () => {
      closedCheck.click()
      await flushTasksStoreForTests()
    })
    expect(toggleMarkdownTask).toHaveBeenCalledWith('/ws/closed.md', 2, false, 'stale-hash')
    expect(notify).toHaveBeenCalledWith('warning', expect.any(String))
    expect(mdIndexRefreshFile).toHaveBeenCalledWith('/ws', '/ws/closed.md')

    await act(async () => {
      for (const c of manager.cards) c.dispose()
    })
  })

  it('creates daily notes safely across configured formats and enforces lazy singleton tasks & calendar cards', async () => {
    const written = new Map<string, string>()
    const plat: Platform = {
      ...browserPlatform,
      isPathGranted: async () => true,
      readTextFile: async (p) => {
        const hit = written.get(p)
        if (hit === undefined) throw new Error('ENOENT')
        return hit
      },
      writeTextFile: async (p, text) => {
        written.set(p, text)
      },
      createTextFileIfAbsent: async (p, text) => {
        if (written.has(p)) return false
        written.set(p, text)
        return true
      },
    }

    // Verify daily notes path resolution + traversal rejection
    expect(
      resolveDailyNotePath('/ws', TODAY, { folder: 'journal', format: 'YYYY/MM/YYYY-MM-DD' }),
    ).toEqual({
      absPath: `/ws/journal/2026/12/${TODAY}.md`,
      relPath: `journal/2026/12/${TODAY}.md`,
    })
    expect(
      resolveDailyNotePath('/ws', TODAY, { folder: '../escape', format: 'YYYY-MM-DD' }),
    ).toBeNull()

    // Register markdown + lazy tasks + lazy calendar
    const tasksLoadSpy = vi.fn(async () => tasksModuleDefinition({ today: TODAY }))
    const calLoadSpy = vi.fn(async () => calendarModuleDefinition())
    registerShellModule({
      id: 'markdown',
      fileExtensions: ['md', 'markdown'],
      definition: markdownModuleDefinition(),
    })
    registerShellModule({ id: 'tasks', load: tasksLoadSpy })
    registerShellModule({ id: 'calendar', load: calLoadSpy })

    const manager = new CardManager({ platform: plat, notify: vi.fn() })
    expect(tasksLoadSpy).not.toHaveBeenCalled()
    expect(calLoadSpy).not.toHaveBeenCalled()

    // Open/create today's daily note
    const dailyCard = await openOrCreateDailyNote(TODAY, {
      manager,
      platform: plat,
      notify: vi.fn(),
      workspaceRoot: '/ws',
    })
    expect(dailyCard).not.toBeNull()
    expect(written.get(`/ws/daily/${TODAY}.md`)).toBe(`# ${TODAY}\n\n`)

    // Lazy singleton tasks & calendar cards load once and never duplicate
    let t1: unknown
    let t2: unknown
    let c1: unknown
    let c2: unknown
    await act(async () => {
      t1 = await manager.openKind('tasks')
      t2 = await manager.openKind('tasks')
      c1 = await manager.openKind('calendar')
      c2 = await manager.openKind('calendar')
    })
    expect(tasksLoadSpy).toHaveBeenCalledTimes(1)
    expect(t1).toBe(t2)
    expect(calLoadSpy).toHaveBeenCalledTimes(1)
    expect(c1).toBe(c2)

    await act(async () => {
      for (const c of manager.cards) c.dispose()
    })
  })

  it('queries 1,000 indexed Markdown files + tasks + backlinks with Live Overlay in milliseconds', async () => {
    const files: MdIndexedFileInfo[] = []
    const tasks: MdTaskItem[] = []
    for (let i = 0; i < 1000; i++) {
      const path = `/ws/note-${i}.md`
      const day = String((i % 28) + 1).padStart(2, '0')
      files.push({
        path,
        relPath: `note-${i}.md`,
        title: `Note ${i}`,
        headings: [`Section ${i}`],
      })
      tasks.push({
        sourcePath: path,
        sourceTitle: `Note ${i}`,
        line: 4,
        checked: i % 5 === 0,
        text: `Synthetic task ${i} 📅 2026-12-${day}`,
        dueDate: `2026-12-${day}`,
        rawLineHash: `hash-${i}`,
      })
    }

    seedBrowserMockMdIndex('/ws', {
      files,
      tasks,
      backlinksByTarget: {
        '/ws/note-0.md': [
          {
            sourcePath: '/ws/note-999.md',
            sourceTitle: 'Note 999',
            line: 3,
            col: 1,
            targetRaw: 'note-0',
            heading: '',
            alias: '',
            kind: 'wikilink',
            context: 'See [[note-0]]',
          },
        ],
      },
    })

    await syncWorkspaceIndex('/ws', browserPlatform)
    await loadBacklinksFor('/ws/note-0.md', browserPlatform)

    // Activate one dirty live overlay on note-500.md
    setLiveOverlay(
      '/ws/note-500.md',
      extractLiveDocSnapshot({
        source: `# Note 500\n\nLinks [[note-0]]\n- [ ] Live task 500 📅 ${TODAY}\n`,
        sourcePath: '/ws/note-500.md',
        workspaceRoot: '/ws',
        os: 'mac',
      }),
    )

    const t0 = performance.now()
    const mergedTasks = getMergedTasks()
    const backlinks = getBacklinksFor('/ws/note-0.md')
    const indexedFiles = getIndexedFiles()
    const elapsedMs = performance.now() - t0

    expect(indexedFiles).toHaveLength(1000)
    expect(mergedTasks.tasks).toHaveLength(1000)
    expect(backlinks).toHaveLength(2) // note-999 (SQLite) + note-500 (Live Overlay)
    expect(elapsedMs).toBeLessThan(100)
  })
})
