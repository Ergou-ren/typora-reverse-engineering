// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  browserPlatform,
  clearBrowserMockMdIndex,
  seedBrowserMockMdIndex,
} from '../platform/browser'
import type { MdTaskItem, Platform } from '../platform/types'
import { CardManager } from './cardManager'
import { setUi } from './uiStore'
import { TasksWidget } from './TasksWidget'
import {
  flushTasksStoreForTests,
  resetTasksStoreForTests,
  startTasksStore,
} from '../modules/tasks/taskStore'
import { clearLiveOverlay, extractLiveDocSnapshot, setLiveOverlay } from './workspaceIndex'
import { TasksView } from '../modules/tasks/TasksView'

const TODAY = '2026-12-22'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function buildEightTasks(): MdTaskItem[] {
  return [
    {
      sourcePath: '/ws/a.md',
      sourceTitle: 'a',
      line: 1,
      checked: false,
      text: 'Overdue one 📅 2026-12-18',
      dueDate: '2026-12-18',
      rawLineHash: 'h1',
    },
    {
      sourcePath: '/ws/a.md',
      sourceTitle: 'a',
      line: 2,
      checked: false,
      text: 'Today one @2026-12-22',
      dueDate: TODAY,
      rawLineHash: 'h2',
    },
    {
      sourcePath: '/ws/a.md',
      sourceTitle: 'a',
      line: 3,
      checked: false,
      text: 'Upcoming 1 📅 2026-12-23',
      dueDate: '2026-12-23',
      rawLineHash: 'h3',
    },
    {
      sourcePath: '/ws/a.md',
      sourceTitle: 'a',
      line: 4,
      checked: false,
      text: 'Upcoming 2 📅 2026-12-24',
      dueDate: '2026-12-24',
      rawLineHash: 'h4',
    },
    {
      sourcePath: '/ws/a.md',
      sourceTitle: 'a',
      line: 5,
      checked: false,
      text: 'Upcoming 3 📅 2026-12-25',
      dueDate: '2026-12-25',
      rawLineHash: 'h5',
    },
    {
      sourcePath: '/ws/a.md',
      sourceTitle: 'a',
      line: 6,
      checked: false,
      text: 'Upcoming 4 📅 2026-12-26',
      dueDate: '2026-12-26',
      rawLineHash: 'h6',
    },
    {
      sourcePath: '/ws/a.md',
      sourceTitle: 'a',
      line: 7,
      checked: false,
      text: 'Seventh open task (hidden beyond 6)',
      dueDate: null,
      rawLineHash: 'h7',
    },
    {
      sourcePath: '/ws/a.md',
      sourceTitle: 'a',
      line: 8,
      checked: true,
      text: 'Already done 📅 2026-12-15',
      dueDate: '2026-12-15',
      rawLineHash: 'h8',
    },
  ]
}

describe('TasksWidget (workbench-ui-design §6.2, ADR 0017 §2.4, Issue #179)', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    clearBrowserMockMdIndex()
    resetTasksStoreForTests()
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

  it('displays at most 6 open tasks, supports collapse, click-to-jump, and All button opens singleton tasks card', async () => {
    seedBrowserMockMdIndex('/ws', {
      files: [{ path: '/ws/a.md', relPath: 'a.md', title: 'a', headings: [] }],
      tasks: buildEightTasks(),
    })

    const manager = new CardManager({ platform: browserPlatform, notify: vi.fn() })
    const openKindSpy = vi.spyOn(manager, 'openKind').mockResolvedValue(null)
    const openLinkSpy = vi.spyOn(manager, 'openLink').mockResolvedValue()

    startTasksStore(manager, browserPlatform, vi.fn())
    await flushTasksStoreForTests()

    root = createRoot(host)
    await act(async () => {
      root!.render(<TasksWidget manager={manager} today={TODAY} />)
    })

    // Capped at 6 open tasks, total open badge = 7, completed footer = 1
    const renderedItems = host.querySelectorAll('.wb-tw-item')
    expect(renderedItems).toHaveLength(6)
    expect(renderedItems[0].classList.contains('is-overdue')).toBe(true)
    expect(renderedItems[1].classList.contains('is-today')).toBe(true)
    expect(host.querySelector('.wb-widget-count')?.textContent).toBe('7')
    expect(host.querySelector('.wb-tw-completed')?.textContent).toContain('1')
    expect(host.textContent).not.toContain('Seventh open task')

    // Click first item -> jumps to source .md line with flash: true
    const firstJump = host.querySelector<HTMLButtonElement>('.wb-tw-jump')!
    await act(async () => {
      firstJump.click()
    })
    expect(openLinkSpy).toHaveBeenCalledWith({
      path: '/ws/a.md',
      line: 1,
      flash: true,
    })

    // Click "All" -> opens singleton tasks card
    const allBtn = host.querySelector<HTMLButtonElement>('[data-tasks-open-all="true"]')!
    await act(async () => {
      allBtn.click()
    })
    expect(openKindSpy).toHaveBeenCalledWith('tasks')

    // Toggle collapse hides body cleanly
    const toggleBtn = host.querySelector<HTMLButtonElement>('.wb-widget-toggle')!
    await act(async () => {
      toggleBtn.click()
    })
    expect(host.querySelector('.wb-widget-body')).toBeNull()
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false')
  })

  it('syncs checkbox toggle bidirectionally between TasksWidget and TasksView and supports quick-add', async () => {
    const written = new Map<string, string>()
    const tasks = buildEightTasks().slice(0, 2)
    seedBrowserMockMdIndex('/ws', {
      files: [{ path: '/ws/a.md', relPath: 'a.md', title: 'a', headings: [] }],
      tasks,
    })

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
    }
    const manager = new CardManager({ platform: plat, notify: vi.fn() })
    startTasksStore(manager, plat, vi.fn())
    await flushTasksStoreForTests()

    root = createRoot(host)
    await act(async () => {
      root!.render(
        <div>
          <TasksWidget manager={manager} today={TODAY} />
          <TasksView onOpenTask={vi.fn()} today={TODAY} />
        </div>,
      )
    })

    expect(host.querySelectorAll('.wb-tw-item')).toHaveLength(2)
    expect(host.querySelectorAll('.wb-tasks-row')).toHaveLength(2)

    // Check first task inside TasksWidget -> both widget and TasksView update together
    const firstCheck = host.querySelector<HTMLInputElement>('.wb-tw-check')!
    await act(async () => {
      firstCheck.click()
      await flushTasksStoreForTests()
    })

    expect(host.querySelectorAll('.wb-tw-item')).toHaveLength(1)
    expect(host.querySelectorAll('.wb-tasks-row')).toHaveLength(1)

    // Quick-add from widget writes canonical 📅 YYYY-MM-DD
    const input = host.querySelector<HTMLInputElement>('.wb-tw-input')!
    const form = host.querySelector<HTMLFormElement>('.wb-tw-quickadd')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'New quick item')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await flushTasksStoreForTests()
    })

    expect(written.get('/ws/daily/2026-12-22.md')).toBe(
      '# 2026-12-22\n\n- [ ] New quick item 📅 2026-12-22\n',
    )
    expect(input.value).toBe('')
  })

  it('consumes shared workspaceIndex Live Overlay updates without duplicate scanning', async () => {
    seedBrowserMockMdIndex('/ws', {
      files: [{ path: '/ws/a.md', relPath: 'a.md', title: 'a', headings: [] }],
      tasks: [buildEightTasks()[0]],
    })

    const manager = new CardManager({ platform: browserPlatform, notify: vi.fn() })
    startTasksStore(manager, browserPlatform, vi.fn())
    await flushTasksStoreForTests()

    root = createRoot(host)
    await act(async () => {
      root!.render(<TasksWidget manager={manager} today={TODAY} />)
    })
    expect(host.textContent).toContain('Overdue one')

    // Push an unsaved Live Overlay via shared workspaceIndex -> widget updates live
    await act(async () => {
      setLiveOverlay(
        '/ws/a.md',
        extractLiveDocSnapshot({
          source: '# a\n- [ ] Live overlay task 📅 2026-12-22\n',
          sourcePath: '/ws/a.md',
          workspaceRoot: '/ws',
          os: 'mac',
        }),
      )
    })
    expect(host.textContent).toContain('Live overlay task')
    expect(host.textContent).not.toContain('Overdue one')

    // Clear overlay -> reverts cleanly to SQLite indexed state
    await act(async () => {
      clearLiveOverlay('/ws/a.md')
    })
    expect(host.textContent).toContain('Overdue one')
  })
})
