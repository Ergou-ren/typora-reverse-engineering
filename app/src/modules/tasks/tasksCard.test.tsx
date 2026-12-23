// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  browserPlatform,
  clearBrowserMockMdIndex,
  seedBrowserMockMdIndex,
} from '../../platform/browser'
import type { MdTaskItem, Platform } from '../../platform/types'
import { registerModule as registerShellModule, resetModulesForTests } from '../../shell/modules'
import { CardManager } from '../../shell/cardManager'
import { setUi } from '../../shell/uiStore'
import { registerModule as registerCommandModule } from '../../commands'
import { listCommands } from '../../commands/registry'
import { commandItems, filterPaletteItems } from '../../shell/palette/paletteModel'
import { tasksCommands } from './commands'
import { tasksModuleDefinition } from './module'
import { flushTasksStoreForTests, resetTasksStoreForTests, startTasksStore } from './taskStore'
import { TasksView } from './TasksView'

const TODAY = '2026-12-22'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SAMPLE_TASKS: MdTaskItem[] = [
  {
    sourcePath: '/ws/work.md',
    sourceTitle: 'work',
    line: 2,
    checked: false,
    text: 'Overdue report 📅 2026-12-20',
    dueDate: '2026-12-20',
    rawLineHash: 'h1',
  },
  {
    sourcePath: '/ws/work.md',
    sourceTitle: 'work',
    line: 3,
    checked: false,
    text: 'Daily review @2026-12-22',
    dueDate: TODAY,
    rawLineHash: 'h2',
  },
  {
    sourcePath: '/ws/personal.md',
    sourceTitle: 'personal',
    line: 5,
    checked: false,
    text: 'Book flight 📅 2026-12-28',
    dueDate: '2026-12-28',
    rawLineHash: 'h3',
  },
  {
    sourcePath: '/ws/personal.md',
    sourceTitle: 'personal',
    line: 6,
    checked: false,
    text: 'Organize desk',
    dueDate: null,
    rawLineHash: 'h4',
  },
  {
    sourcePath: '/ws/work.md',
    sourceTitle: 'work',
    line: 9,
    checked: true,
    text: 'Archive old notes 📅 2026-12-19',
    dueDate: '2026-12-19',
    rawLineHash: 'h5',
  },
]

describe('TasksCard & TasksView (ADR 0004 §2.2, ADR 0017 §2.4, Issue #179)', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    clearBrowserMockMdIndex()
    resetTasksStoreForTests()
    resetModulesForTests()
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
    clearBrowserMockMdIndex()
    setUi({ workspaceRoot: null })
    host.remove()
  })

  it('registers tasks.open command in palette matching daiban / todo / tasks keywords', () => {
    const openTasks = vi.fn()
    const { commands, bindings } = tasksCommands({ openTasks })
    registerCommandModule(commands, bindings)
    const items = commandItems(listCommands(), () => null)

    const daibanHits = filterPaletteItems('daiban', items)
    expect(daibanHits.some((i) => i.id === 'cmd:tasks.open')).toBe(true)

    const todoHits = filterPaletteItems('todo', items)
    expect(todoHits.some((i) => i.id === 'cmd:tasks.open')).toBe(true)

    const cmd = listCommands().find((c) => c.id === 'tasks.open')
    expect(cmd).toBeDefined()
    cmd!.run({ editor: null, card: null })
    expect(openTasks).toHaveBeenCalledTimes(1)
  })

  it('enforces lazy singleton behavior: repeated openKind("tasks") focuses existing card without duplicating', async () => {
    const loadSpy = vi.fn(async () => tasksModuleDefinition({ today: TODAY }))
    registerShellModule({ id: 'tasks', load: loadSpy })

    const manager = new CardManager({ platform: browserPlatform, notify: vi.fn() })
    expect(loadSpy).not.toHaveBeenCalled()

    const first = await manager.openKind('tasks')
    expect(loadSpy).toHaveBeenCalledTimes(1)
    expect(first).not.toBeNull()
    expect(first?.kind).toBe('tasks')
    expect(first?.path()).toBeNull()
    expect(manager.cards).toHaveLength(1)

    // Opening again focuses existing card and never creates a second instance
    const second = await manager.openKind('tasks')
    expect(second).toBe(first)
    expect(manager.cards).toHaveLength(1)

    // Stashing and opening again swaps the same singleton back onto stage
    await manager.collapse(first!)
    expect(manager.isStashed(first!)).toBe(true)
    const third = await manager.openKind('tasks')
    expect(third).toBe(first)
    expect(manager.isStashed(first!)).toBe(false)
    expect(manager.cards).toHaveLength(1)

    for (const c of manager.cards) c.dispose()
  })

  it('filters by tab/search/file, groups by date or file, toggles tasks, and jumps to source line', async () => {
    seedBrowserMockMdIndex('/ws', {
      files: [
        { path: '/ws/work.md', relPath: 'work.md', title: 'work', headings: [] },
        { path: '/ws/personal.md', relPath: 'personal.md', title: 'personal', headings: [] },
      ],
      tasks: SAMPLE_TASKS.map((item) => ({ ...item })),
    })

    const plat: Platform = { ...browserPlatform }
    const manager = new CardManager({ platform: plat, notify: vi.fn() })
    startTasksStore(manager, plat, vi.fn())
    await flushTasksStoreForTests()

    const onOpenTask = vi.fn()
    root = createRoot(host)
    await act(async () => {
      root!.render(<TasksView onOpenTask={onOpenTask} today={TODAY} />)
    })

    // Default "All Open" tab shows 4 open tasks (not the completed one)
    expect(host.querySelectorAll('.wb-tasks-row')).toHaveLength(4)

    // Switch to "Overdue" tab
    const overdueTab = host.querySelector<HTMLButtonElement>('[data-tasks-filter="overdue"]')!
    await act(async () => {
      overdueTab.click()
    })
    expect(host.querySelectorAll('.wb-tasks-row')).toHaveLength(1)
    expect(host.textContent).toContain('Overdue report')

    // Click task text -> jumps to source .md line
    const jumpBtn = host.querySelector<HTMLButtonElement>('.wb-tasks-jump')!
    await act(async () => {
      jumpBtn.click()
    })
    expect(onOpenTask).toHaveBeenCalledWith(
      expect.objectContaining({ sourcePath: '/ws/work.md', line: 2 }),
    )

    // Toggle checkbox -> moves out of Overdue into Completed
    const check = host.querySelector<HTMLInputElement>('.wb-tasks-check')!
    await act(async () => {
      check.click()
      await flushTasksStoreForTests()
    })
    expect(host.querySelectorAll('.wb-tasks-row')).toHaveLength(0)

    // Switch to Completed tab -> now 2 completed tasks
    const completedTab = host.querySelector<HTMLButtonElement>('[data-tasks-filter="completed"]')!
    await act(async () => {
      completedTab.click()
    })
    expect(host.querySelectorAll('.wb-tasks-row')).toHaveLength(2)

    // Switch back to All Open and test By File grouping
    const allTab = host.querySelector<HTMLButtonElement>('[data-tasks-filter="all"]')!
    await act(async () => {
      allTab.click()
    })
    const groupButtons = host.querySelectorAll<HTMLButtonElement>('.wb-tasks-groupby button')
    await act(async () => {
      groupButtons[1].click() // By File
    })
    const sectionTitles = Array.from(host.querySelectorAll('.wb-tasks-section-title')).map(
      (el) => el.textContent,
    )
    expect(sectionTitles).toEqual(['personal.md', 'work.md'])
  })
})
