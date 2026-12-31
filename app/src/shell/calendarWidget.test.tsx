// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import { browserPlatform } from '../platform/browser'
import type { Platform } from '../platform/types'
import { __setSettingsForTest } from '../settings/store'
import { CalendarWidget } from './CalendarWidget'
import { Sidebar } from './Sidebar'
import type { CardManager } from './cardManager'
import { getUi, setUi } from './uiStore'
import type { WorkspaceController } from './workspaceController'
import { setWorkspaceFilesForTest } from './workspaceFiles'
import {
  extractLiveDocSnapshot,
  resetWorkspaceIndexForTest,
  setLiveOverlay,
  syncWorkspaceIndex,
} from './workspaceIndex'

describe('CalendarWidget & Sidebar vertical widgets splitter', () => {
  let container: HTMLDivElement | null = null
  let root: Root | null = null

  beforeEach(() => {
    resetWorkspaceIndexForTest()
    setWorkspaceFilesForTest([])
    __setSettingsForTest({ 'dailyNotes.folder': 'daily', 'dailyNotes.format': 'YYYY-MM-DD' })
    setUi({
      workspaceRoot: '/ws',
      workspaceFilesVersion: 1,
      homeTab: 'files',
      sidebarPanel: 'home',
      sidebarOpen: true,
      sidebarWidgetsHeight: 260,
      calendarWidgetCollapsed: false,
    })
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    container?.remove()
    container = null
    resetWorkspaceIndexForTest()
    setWorkspaceFilesForTest([])
    __setSettingsForTest({})
  })

  it('renders today circle, selected outline, task/daily-note dots, hover tooltip, collapse, and click actions', async () => {
    const plat: Platform = {
      ...browserPlatform,
      os: 'mac',
      mdIndexSyncWorkspace: vi.fn(async (wsRoot: string) => ({
        workspaceRoot: wsRoot,
        totalFiles: 1,
        indexedFiles: 1,
        skippedFiles: 0,
        removedFiles: 0,
        durationMs: 1,
      })),
      mdIndexFiles: vi.fn(async () => [
        {
          path: '/ws/daily/2026-12-23.md',
          relPath: 'daily/2026-12-23.md',
          title: '2026-12-23',
          headings: [],
        },
      ]),
      mdIndexTasks: vi.fn(async () => ({
        tasks: [
          {
            sourcePath: '/ws/todo.md',
            sourceTitle: 'Todo',
            line: 2,
            checked: false,
            text: 'Review release checklist 📅 2026-12-23',
            dueDate: '2026-12-23',
            rawLineHash: 'h2',
          },
        ],
        countsByDate: { '2026-12-23': { total: 1, open: 1, completed: 0 } },
      })),
    }
    await syncWorkspaceIndex('/ws', plat)

    const openCalendar = vi.fn(async () => null)
    const openDailyNote = vi.fn(async () => null)
    const fakeManager = { openCalendar, openDailyNote } as unknown as CardManager

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => root!.render(<CalendarWidget manager={fakeManager} todayKeyOverride="2026-12-23" />))

    const todayBtn = container.querySelector<HTMLButtonElement>('[data-date="2026-12-23"]')!
    expect(todayBtn.classList.contains('is-today')).toBe(true)
    expect(todayBtn.classList.contains('is-selected')).toBe(true)
    expect(todayBtn.querySelector('.wb-minical-dot-task')).not.toBeNull()
    expect(todayBtn.querySelector('.wb-minical-dot-note')).not.toBeNull()
    expect(todayBtn.title).toContain('Review release checklist')

    // Expanded state: header open-card `↗` button is removed; footer Today's Note button is present
    expect(container.querySelector('.wb-widget-iconbtn')).toBeNull()
    const expandedTodayNoteBtn = container.querySelector<HTMLButtonElement>(
      '[data-action="calendar-open-today-note"]',
    )!
    expect(expandedTodayNoteBtn).not.toBeNull()
    expect(container.querySelector('[data-action="calendar-open-selected-note"]')).toBeNull()
    act(() => expandedTodayNoteBtn.click())
    expect(openDailyNote).toHaveBeenCalledWith('2026-12-23')
    expect(openCalendar).not.toHaveBeenCalled()

    // Single-click day -> updates selection ONLY, NEVER opens center calendar card,
    // and reveals secondary action to open the selected day's note
    const day24 = container.querySelector<HTMLButtonElement>('[data-date="2026-12-24"]')!
    act(() => day24.click())
    expect(openCalendar).not.toHaveBeenCalled()
    expect(
      container.querySelector('[data-date="2026-12-24"]')?.classList.contains('is-selected'),
    ).toBe(true)
    const selectedNoteBtn = container.querySelector<HTMLButtonElement>(
      '[data-action="calendar-open-selected-note"]',
    )!
    expect(selectedNoteBtn).not.toBeNull()
    expect(selectedNoteBtn.textContent).toContain('12/24')
    act(() => selectedNoteBtn.click())
    expect(openDailyNote).toHaveBeenLastCalledWith('2026-12-24')

    // Clicking Today's Note button while another day is selected still opens today's note
    act(() => expandedTodayNoteBtn.click())
    expect(openDailyNote).toHaveBeenLastCalledWith('2026-12-23')

    // Single-click outside-month date switches displayed month & selects without calling openCalendar
    const outsideDay = container.querySelector<HTMLButtonElement>('.wb-minical-day.is-outside')!
    const outsideDateKey = outsideDay.dataset.date!
    act(() => outsideDay.click())
    expect(openCalendar).not.toHaveBeenCalled()
    expect(
      container.querySelector(`[data-date="${outsideDateKey}"]`)?.classList.contains('is-selected'),
    ).toBe(true)
    // Jump back to December via header Today pill
    const headerTodayBtn = container.querySelector<HTMLButtonElement>('.wb-minical-todaybtn')!
    act(() => headerTodayBtn.click())

    // Double-click day -> opens/creates daily note
    const day24Again = container.querySelector<HTMLButtonElement>('[data-date="2026-12-24"]')!
    act(() => {
      day24Again.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    expect(openDailyNote).toHaveBeenLastCalledWith('2026-12-24')
    expect(openCalendar).not.toHaveBeenCalled()

    // Live overlay adding a task on 2026-12-25 adds a dot immediately
    act(() => {
      setLiveOverlay(
        '/ws/todo.md',
        extractLiveDocSnapshot({
          source: '# Todo\n- [ ] Live holiday prep @2026-12-25',
          sourcePath: '/ws/todo.md',
          workspaceRoot: '/ws',
        }),
      )
    })
    expect(container.querySelector('[data-date="2026-12-25"] .wb-minical-dot-task')).not.toBeNull()

    // Collapse & expand mini-calendar widget — header switches between expanded month
    // controls (‹ Today ›) and collapsed Today's Note C1 pill (no `↗` button in either state)
    expect(container.querySelector('.wb-minical-todaybtn')).not.toBeNull()
    expect(container.querySelector('.wb-widget-action')).toBeNull()
    const toggle = container.querySelector<HTMLButtonElement>('.wb-widget-toggle')!
    act(() => toggle.click())
    expect(container.querySelector('.wb-minical-grid')).toBeNull()
    expect(container.querySelector('.wb-widget-iconbtn')).toBeNull()
    expect(getUi().calendarWidgetCollapsed).toBe(true)
    const todayNotePill = container.querySelector<HTMLButtonElement>('.wb-widget-action')!
    expect(todayNotePill).not.toBeNull()
    act(() => todayNotePill.click())
    expect(openDailyNote).toHaveBeenLastCalledWith('2026-12-23')
    expect(openCalendar).not.toHaveBeenCalled()
    act(() => toggle.click())
    expect(container.querySelector('.wb-minical-grid')).not.toBeNull()
    expect(container.querySelector('.wb-minical-todaybtn')).not.toBeNull()
    expect(container.querySelector('[data-action="calendar-open-today-note"]')).not.toBeNull()
  })

  it('clamps vertical widget splitter drag between 60px and sidebarH - 160px', () => {
    const fakeManager = {
      cards: [],
      focused: null,
      onChange: () => () => {},
      onCardEvent: () => () => {},
      openUntitled: vi.fn(async () => null),
      openKind: vi.fn(async () => null),
      openCalendar: vi.fn(async () => null),
      openDailyNote: vi.fn(async () => null),
    } as unknown as CardManager
    const fakeController = {
      tree: {
        root: '/ws',
        rows: () => [],
        entries: () => [],
        isExpanded: () => false,
        toggle: async () => {},
        subscribe: () => () => {},
      },
      openFolder: async () => {},
    } as unknown as WorkspaceController

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => root!.render(<Sidebar controller={fakeController} manager={fakeManager} />))

    const sidebar = container.querySelector<HTMLElement>('.wb-sidebar-inner')!
    const widgets = container.querySelector<HTMLElement>('.wb-homewidgets')!
    const splitter = container.querySelector<HTMLElement>('.wb-homewidgets-resizer')!
    expect(splitter).not.toBeNull()
    expect(widgets.querySelector('[data-slot="sidebar-calendar-widget"]')).not.toBeNull()

    // Mock layout bounds: sidebarH = 700, widgets startH = 260 -> valid range [60, 540]
    vi.spyOn(sidebar, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 256,
      bottom: 700,
      width: 256,
      height: 700,
      toJSON: () => {},
    })
    vi.spyOn(widgets, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 440,
      top: 440,
      left: 0,
      right: 256,
      bottom: 700,
      width: 256,
      height: 260,
      toJSON: () => {},
    })
    splitter.setPointerCapture = vi.fn()
    splitter.releasePointerCapture = vi.fn()
    splitter.hasPointerCapture = vi.fn(() => true)

    // Drag up past ceiling -> clamped to 540 (700 - 160)
    act(() => {
      splitter.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, button: 0, clientY: 440 }),
      )
    })
    // Use PointerEvent fallback if available, else dispatch with pointerId
    const mkPtr = (type: string, clientY: number) => {
      const ev = new Event(type, { bubbles: true }) as unknown as PointerEvent
      Object.defineProperties(ev, {
        pointerId: { value: 1 },
        button: { value: 0 },
        clientY: { value: clientY },
      })
      return ev
    }
    act(() => {
      splitter.dispatchEvent(mkPtr('pointerdown', 440))
      splitter.dispatchEvent(mkPtr('pointermove', 40)) // delta +400 -> 660 clamped to 540
      splitter.dispatchEvent(mkPtr('pointerup', 40))
    })
    expect(getUi().sidebarWidgetsHeight).toBe(540)

    // Drag down past floor -> clamped to 60
    act(() => {
      splitter.dispatchEvent(mkPtr('pointerdown', 160))
      splitter.dispatchEvent(mkPtr('pointermove', 660)) // delta -500 -> clamped to 60
      splitter.dispatchEvent(mkPtr('pointerup', 660))
    })
    expect(getUi().sidebarWidgetsHeight).toBe(60)
  })
})
