// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import { listCommands } from '../../commands/registry'
import PreferencesApp from '../../preferences/PreferencesApp'
import { browserPlatform } from '../../platform/browser'
import type { Platform } from '../../platform/types'
import { __setSettingsForTest, getSettings } from '../../settings/store'
import type { CardManager } from '../../shell/cardManager'
import { commandItems, filterPaletteItems } from '../../shell/palette/paletteModel'
import { registerShellCommands } from '../../shell/shellCommands'
import type { CardContext } from '../../shell/types'
import { setUi } from '../../shell/uiStore'
import { setWorkspaceFilesForTest } from '../../shell/workspaceFiles'
import {
  extractLiveDocSnapshot,
  resetWorkspaceIndexForTest,
  setLiveOverlay,
  syncWorkspaceIndex,
} from '../../shell/workspaceIndex'
import { CalendarCard } from './card'

describe('CalendarCard, commands, and Daily Notes preferences', () => {
  let container: HTMLDivElement | null = null
  let root: Root | null = null

  beforeEach(() => {
    resetWorkspaceIndexForTest()
    setWorkspaceFilesForTest([])
    __setSettingsForTest({ 'dailyNotes.folder': 'daily', 'dailyNotes.format': 'YYYY-MM-DD' })
    setUi({ workspaceRoot: '/ws', workspaceFilesVersion: 1 })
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

  it('locates dates, renders daily notes + tasks, toggles tasks, jumps to source line, and opens daily note', async () => {
    const plat: Platform = {
      ...browserPlatform,
      os: 'mac',
      mdIndexSyncWorkspace: vi.fn(async (wsRoot: string) => ({
        workspaceRoot: wsRoot,
        totalFiles: 2,
        indexedFiles: 2,
        skippedFiles: 0,
        removedFiles: 0,
        durationMs: 1,
      })),
      mdIndexFiles: vi.fn(async () => [
        {
          path: '/ws/daily/2026-12-23.md',
          relPath: 'daily/2026-12-23.md',
          title: '2026-12-23',
          headings: ['2026-12-23'],
        },
        { path: '/ws/plan.md', relPath: 'plan.md', title: 'Plan', headings: ['Plan'] },
      ]),
      mdIndexTasks: vi.fn(async () => ({
        tasks: [
          {
            sourcePath: '/ws/plan.md',
            sourceTitle: 'Plan',
            line: 4,
            checked: false,
            text: 'Ship calendar card 📅 2026-12-23',
            dueDate: '2026-12-23',
            rawLineHash: 'h4',
          },
        ],
        countsByDate: { '2026-12-23': { total: 1, open: 1, completed: 0 } },
      })),
    }
    await syncWorkspaceIndex('/ws', plat)

    const openDailyNote = vi.fn(async () => {})
    const openFileAtLine = vi.fn(async () => {})
    const toggleTask = vi.fn(async () => true)
    const ctx: CardContext = {
      platform: plat,
      notify: vi.fn(),
      openDailyNote,
      openFileAtLine,
      toggleTask,
    }

    container = document.createElement('div')
    document.body.appendChild(container)
    const card = new CalendarCard(ctx, { path: null, initialDate: '2026-12-23' })
    act(() => card.mount(container!))

    // Day cell shows daily note badge + task pill
    const cell23 = container.querySelector('[data-date="2026-12-23"]')!
    expect(cell23.classList.contains('is-selected')).toBe(true)
    expect(cell23.querySelector('.wb-cal-note-badge')).not.toBeNull()
    expect(cell23.textContent).toContain('Ship calendar card')

    // Day detail drawer lists the task; toggling checkbox invokes ctx.toggleTask
    const checkbox = container.querySelector<HTMLInputElement>('.wb-cal-detail-check')!
    expect(checkbox.checked).toBe(false)
    act(() => checkbox.click())
    expect(toggleTask).toHaveBeenCalledWith(
      expect.objectContaining({ sourcePath: '/ws/plan.md', line: 4, checked: false }),
    )

    // Clicking task jumps to source file + line
    const taskBtn = container.querySelector<HTMLButtonElement>('.wb-cal-detail-taskbtn')!
    act(() => taskBtn.click())
    expect(openFileAtLine).toHaveBeenCalledWith('/ws/plan.md', 4)

    // Clicking Open Daily Note button invokes ctx.openDailyNote
    const detailBtn = container.querySelector<HTMLButtonElement>(
      '.wb-cal-detail .wb-cal-btn.primary',
    )!
    act(() => detailBtn.click())
    expect(openDailyNote).toHaveBeenCalledWith('2026-12-23')

    // locate({ date }) switches month & selected day, and live overlay task appears immediately
    act(() => {
      setLiveOverlay(
        '/ws/plan.md',
        extractLiveDocSnapshot({
          source: '# Plan\n- [ ] Leap year milestone @2024-02-29',
          sourcePath: '/ws/plan.md',
          workspaceRoot: '/ws',
        }),
      )
      card.locate({ date: '2024-02-29' })
    })
    expect(
      container.querySelector('[data-date="2024-02-29"]')?.classList.contains('is-selected'),
    ).toBe(true)
    expect(container.querySelector('[data-testid="calendar-day-detail"]')?.textContent).toContain(
      'Leap year milestone',
    )

    act(() => card.dispose())
  })

  it('registers dailyNotes.openToday and calendar.open matching riji/rili/daily/calendar in palette', () => {
    const fakeMgr = {
      focused: null,
      openDailyNote: vi.fn(async () => null),
      openCalendar: vi.fn(async () => null),
    } as unknown as CardManager
    registerShellCommands({ manager: () => fakeMgr, notify: vi.fn() })
    const items = commandItems(listCommands(), () => null)

    expect(filterPaletteItems('riji', items).some((i) => i.id === 'cmd:dailyNotes.openToday')).toBe(
      true,
    )
    expect(
      filterPaletteItems('daily', items).some((i) => i.id === 'cmd:dailyNotes.openToday'),
    ).toBe(true)
    expect(filterPaletteItems('rili', items).some((i) => i.id === 'cmd:calendar.open')).toBe(true)
    expect(filterPaletteItems('calendar', items).some((i) => i.id === 'cmd:calendar.open')).toBe(
      true,
    )
  })

  it('validates and persists dailyNotes.folder and dailyNotes.format in PreferencesApp', async () => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(<PreferencesApp />)
      await Promise.resolve()
      await Promise.resolve()
    })

    // Daily notes settings live under the "Editor & Typography" tab (Issue #286)
    const editorTab = container.querySelector<HTMLButtonElement>('[data-prefs-section="editor"]')!
    expect(editorTab).not.toBeNull()
    act(() => {
      editorTab.click()
    })

    const folderInput = container.querySelector<HTMLInputElement>('input.prefs-input')!
    expect(folderInput.value).toBe('daily')

    // Invalid traversal path shows role="alert" and does NOT persist
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(folderInput, '../escape')
      folderInput.dispatchEvent(new Event('input', { bubbles: true }))
      folderInput.dispatchEvent(new FocusEvent('blur', { bubbles: true }))
    })
    expect(container.querySelector('[role="alert"]')).not.toBeNull()
    expect(getSettings()['dailyNotes.folder']).toBe('daily')

    // Valid nested path persists immediately on Enter/blur
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(folderInput, 'journal/daily')
      folderInput.dispatchEvent(new Event('input', { bubbles: true }))
      folderInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await Promise.resolve()
    })
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(getSettings()['dailyNotes.folder']).toBe('journal/daily')

    // Format select updates dailyNotes.format
    const formatSelect = Array.from(
      container.querySelectorAll<HTMLSelectElement>('select.prefs-select'),
    ).find((sel) => Array.from(sel.options).some((o) => o.value === 'YYYY/MM/YYYY-MM-DD'))!
    await act(async () => {
      formatSelect.value = 'YYYY/MM/YYYY-MM-DD'
      formatSelect.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
    })
    expect(getSettings()['dailyNotes.format']).toBe('YYYY/MM/YYYY-MM-DD')
  })
})
