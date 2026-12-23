import { describe, expect, it } from 'vitest'
import type { MdTaskItem } from '../../platform/types'
import {
  buildMonthGrid,
  clampBottomWidgetsHeight,
  defaultBottomWidgetsHeight,
  groupTasksByDate,
  shiftMonth,
} from './calendarModel'

describe('calendarModel', () => {
  it('builds a Monday-first 6x7 grid covering leap February, non-leap February, and Dec/Jan year rollover', () => {
    const emptyNotes = new Map<string, string>()
    const emptyTasks = new Map<string, MdTaskItem[]>()

    // February 2024: leap year (29 days); 2024-02-01 is Thursday -> 3 leading days (Jan 29, 30, 31)
    const feb2024 = buildMonthGrid({
      year: 2024,
      month: 2,
      todayKey: '2024-02-29',
      selectedKey: '2024-02-29',
      dailyNotesByDate: emptyNotes,
      tasksByDate: emptyTasks,
    })
    expect(feb2024).toHaveLength(42)
    expect(feb2024[0]).toMatchObject({ dateKey: '2024-01-29', inCurrentMonth: false })
    expect(feb2024[3]).toMatchObject({ dateKey: '2024-02-01', inCurrentMonth: true })
    expect(feb2024[31]).toMatchObject({
      dateKey: '2024-02-29',
      inCurrentMonth: true,
      isToday: true,
      isSelected: true,
    })
    expect(feb2024[32]).toMatchObject({ dateKey: '2024-03-01', inCurrentMonth: false })

    // February 2025: non-leap year (28 days); 2025-02-01 is Saturday -> 5 leading days (Jan 27..31)
    const feb2025 = buildMonthGrid({
      year: 2025,
      month: 2,
      todayKey: '2025-02-01',
      selectedKey: '2025-02-01',
      dailyNotesByDate: emptyNotes,
      tasksByDate: emptyTasks,
    })
    expect(feb2025).toHaveLength(42)
    expect(feb2025[0].dateKey).toBe('2025-01-27')
    expect(feb2025[5].dateKey).toBe('2025-02-01')
    expect(feb2025[32].dateKey).toBe('2025-02-28')
    expect(feb2025[33].dateKey).toBe('2025-03-01')

    // December 2026 -> January 2027 rollover: 2026-12-01 is Tuesday -> 1 leading day (Nov 30)
    const dec2026 = buildMonthGrid({
      year: 2026,
      month: 12,
      todayKey: '2026-12-23',
      selectedKey: '2026-12-23',
      dailyNotesByDate: emptyNotes,
      tasksByDate: emptyTasks,
    })
    expect(dec2026[0].dateKey).toBe('2026-11-30')
    expect(dec2026[31].dateKey).toBe('2026-12-31')
    expect(dec2026[32]).toMatchObject({ dateKey: '2027-01-01', inCurrentMonth: false })
  })

  it('shifts months cleanly across year boundaries', () => {
    expect(shiftMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 })
    expect(shiftMonth(2026, 1, -1)).toEqual({ year: 2025, month: 12 })
    expect(shiftMonth(2026, 6, 0)).toEqual({ year: 2026, month: 6 })
  })

  it('aggregates daily notes and dated tasks per day with open tasks ordered first', () => {
    const tasks: MdTaskItem[] = [
      {
        sourcePath: '/ws/a.md',
        sourceTitle: 'A',
        line: 3,
        checked: true,
        text: 'Done task',
        dueDate: '2026-12-23',
        rawLineHash: 'h1',
      },
      {
        sourcePath: '/ws/a.md',
        sourceTitle: 'A',
        line: 5,
        checked: false,
        text: 'Open task',
        dueDate: '2026-12-23',
        rawLineHash: 'h2',
      },
      {
        sourcePath: '/ws/a.md',
        sourceTitle: 'A',
        line: 7,
        checked: false,
        text: 'Undated task',
        dueDate: null,
        rawLineHash: 'h3',
      },
    ]
    const grouped = groupTasksByDate(tasks)
    expect(grouped.size).toBe(1)
    expect(grouped.get('2026-12-23')?.map((t) => t.text)).toEqual(['Open task', 'Done task'])

    const grid = buildMonthGrid({
      year: 2026,
      month: 12,
      todayKey: '2026-12-23',
      selectedKey: '2026-12-23',
      dailyNotesByDate: new Map([['2026-12-23', '/ws/daily/2026-12-23.md']]),
      tasksByDate: grouped,
    })
    const cell = grid.find((c) => c.dateKey === '2026-12-23')!
    expect(cell.hasDailyNote).toBe(true)
    expect(cell.openTaskCount).toBe(1)
    expect(cell.completedTaskCount).toBe(1)
  })

  it('clamps bottom widgets height to [60px, sidebarH - 160px] and computes min(450, 56vh) default', () => {
    expect(clampBottomWidgetsHeight(20, 700)).toBe(60)
    expect(clampBottomWidgetsHeight(650, 700)).toBe(540)
    expect(clampBottomWidgetsHeight(280, 700)).toBe(280)
    expect(clampBottomWidgetsHeight(200, 180)).toBe(60)
    expect(defaultBottomWidgetsHeight(1000)).toBe(450)
    expect(defaultBottomWidgetsHeight(600)).toBe(336)
  })
})
