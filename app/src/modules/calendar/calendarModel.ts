// Pure Calendar month grid, task aggregation, and sidebar widget sizing model
// (ADR 0017 §2.4, Issue #180). Zero DOM or React dependencies — unit-tested directly.
import type { MdTaskItem } from '../../platform/types'

export const BOTTOM_WIDGETS_MIN_HEIGHT = 60
export const SIDEBAR_TOP_MIN_HEIGHT = 160
export const BOTTOM_WIDGETS_DEFAULT_MAX_PX = 450
export const BOTTOM_WIDGETS_DEFAULT_VH_RATIO = 0.56

export interface CalendarCell {
  dateKey: string
  year: number
  month: number // 1..12
  day: number // 1..31
  inCurrentMonth: boolean
  isToday: boolean
  isSelected: boolean
  hasDailyNote: boolean
  dailyNotePath: string | null
  tasks: MdTaskItem[]
  openTaskCount: number
  completedTaskCount: number
}

export function formatYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate()
}

/** Shifts `(year, month)` by `delta` months (1-based `month` in `1..12`). */
export function shiftMonth(
  year: number,
  month: number,
  delta: number,
): {
  year: number
  month: number
} {
  const zeroBased = year * 12 + (month - 1) + delta
  const nextYear = Math.floor(zeroBased / 12)
  const nextMonth = (((zeroBased % 12) + 12) % 12) + 1
  return { year: nextYear, month: nextMonth }
}

/** Groups tasks with a valid `dueDate` into a `YYYY-MM-DD -> MdTaskItem[]` map
 * with incomplete tasks ordered before completed tasks, then by file and line. */
export function groupTasksByDate(tasks: ReadonlyArray<MdTaskItem>): Map<string, MdTaskItem[]> {
  const byDate = new Map<string, MdTaskItem[]>()
  for (const task of tasks) {
    if (!task.dueDate) continue
    const list = byDate.get(task.dueDate)
    if (list) list.push(task)
    else byDate.set(task.dueDate, [task])
  }
  for (const list of byDate.values()) {
    list.sort((a, b) => {
      if (a.checked !== b.checked) return a.checked ? 1 : -1
      if (a.sourcePath !== b.sourcePath) return a.sourcePath < b.sourcePath ? -1 : 1
      return a.line - b.line
    })
  }
  return byDate
}

/** Builds a Monday-first 6×7 (42 cells) calendar month grid for `(year, month)`. */
export function buildMonthGrid(params: {
  year: number
  month: number // 1..12
  todayKey: string
  selectedKey: string
  dailyNotesByDate: ReadonlyMap<string, string>
  tasksByDate: ReadonlyMap<string, ReadonlyArray<MdTaskItem>>
}): CalendarCell[] {
  const { year, month, todayKey, selectedKey, dailyNotesByDate, tasksByDate } = params
  // JS getDay(): 0 = Sun, 1 = Mon .. 6 = Sat -> Monday-first offset 0..6
  const firstWeekdayJs = new Date(year, month - 1, 1).getDay()
  const leadingDays = (firstWeekdayJs + 6) % 7
  const prev = shiftMonth(year, month, -1)
  const prevTotal = daysInMonth(prev.year, prev.month)
  const curTotal = daysInMonth(year, month)
  const next = shiftMonth(year, month, 1)

  const cells: CalendarCell[] = []
  for (let i = 0; i < 42; i++) {
    let cellYear: number
    let cellMonth: number
    let cellDay: number
    let inCurrentMonth: boolean

    if (i < leadingDays) {
      cellYear = prev.year
      cellMonth = prev.month
      cellDay = prevTotal - leadingDays + 1 + i
      inCurrentMonth = false
    } else if (i < leadingDays + curTotal) {
      cellYear = year
      cellMonth = month
      cellDay = i - leadingDays + 1
      inCurrentMonth = true
    } else {
      cellYear = next.year
      cellMonth = next.month
      cellDay = i - leadingDays - curTotal + 1
      inCurrentMonth = false
    }

    const dateKey = formatYmd(cellYear, cellMonth, cellDay)
    const dailyNotePath = dailyNotesByDate.get(dateKey) ?? null
    const dayTasks = tasksByDate.get(dateKey) ? [...tasksByDate.get(dateKey)!] : []
    let openTaskCount = 0
    let completedTaskCount = 0
    for (const item of dayTasks) {
      if (item.checked) completedTaskCount++
      else openTaskCount++
    }

    cells.push({
      dateKey,
      year: cellYear,
      month: cellMonth,
      day: cellDay,
      inCurrentMonth,
      isToday: dateKey === todayKey,
      isSelected: dateKey === selectedKey,
      hasDailyNote: dailyNotePath !== null,
      dailyNotePath,
      tasks: dayTasks,
      openTaskCount,
      completedTaskCount,
    })
  }
  return cells
}

/** Clamps the bottom widgets container height to `[60px, sidebarH - 160px]` (ADR 0017 §2.4). */
export function clampBottomWidgetsHeight(height: number, sidebarHeight: number): number {
  const maxHeight = Math.max(
    BOTTOM_WIDGETS_MIN_HEIGHT,
    Math.floor(sidebarHeight - SIDEBAR_TOP_MIN_HEIGHT),
  )
  const clamped = Math.round(height)
  return Math.max(BOTTOM_WIDGETS_MIN_HEIGHT, Math.min(maxHeight, clamped))
}

/** Default bottom widgets height: `min(450px, 56vh)` (ADR 0017 §2.4). */
export function defaultBottomWidgetsHeight(viewportHeight: number): number {
  return Math.round(
    Math.min(
      BOTTOM_WIDGETS_DEFAULT_MAX_PX,
      Math.max(BOTTOM_WIDGETS_MIN_HEIGHT, viewportHeight * BOTTOM_WIDGETS_DEFAULT_VH_RATIO),
    ),
  )
}

const ENGLISH_MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const

export function englishMonthName(month: number): string {
  return ENGLISH_MONTH_NAMES[(month - 1 + 12) % 12] ?? ''
}
