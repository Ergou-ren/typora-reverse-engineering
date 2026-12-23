// Full-size singleton Calendar tool card (ADR 0004 §2.2, ADR 0017 §2.4, Issue #180).
// Lazily loaded via dynamic `import()` on first open. Displays a Monday-start
// month grid showing daily note indicators and dated task previews, paired with
// a day detail panel supporting direct dual-path task toggling, source-line
// jump, and one-click open/create Daily Note.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getLocale, onLocaleChange, t } from '../../i18n'
import type { MdTaskItem } from '../../platform/types'
import { useSettings } from '../../settings/store'
import type {
  CardContext,
  CardEvent,
  CardInput,
  CardInstance,
  CardLocation,
} from '../../shell/types'
import { getUi, subscribeUi } from '../../shell/uiStore'
import {
  getMergedTasks,
  getWorkspaceIndexVersion,
  subscribeWorkspaceIndex,
} from '../../shell/workspaceIndex'
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight, FileText, Icon } from '../../ui/Icon'
import { buildMonthGrid, englishMonthName, groupTasksByDate, shiftMonth } from './calendarModel'
import { collectDailyNotesMap, parseDateKey, todayDateKey } from './dailyNotes'

const MAX_CELL_TASK_PILLS = 3

interface CalendarViewProps {
  ctx: CardContext
  selectedDate: string
  viewYear: number
  viewMonth: number
  onSelectDate: (dateKey: string) => void
  onChangeMonth: (year: number, month: number) => void
}

function formatMonthLabel(year: number, month: number): string {
  return t('calendar.monthHeader', {
    year,
    month: getLocale() === 'en' ? englishMonthName(month) : month,
  })
}

export function CalendarCardView(props: CalendarViewProps) {
  const ui = useSyncExternalStore(subscribeUi, getUi)
  const indexVersion = useSyncExternalStore(subscribeWorkspaceIndex, getWorkspaceIndexVersion)
  const settings = useSettings()
  const [, setLocaleTick] = useState(0)

  useEffect(() => onLocaleChange(() => setLocaleTick((n) => n + 1)), [])

  const todayKey = todayDateKey()
  const folder = settings['dailyNotes.folder']
  const format = settings['dailyNotes.format']

  const { tasksByDate, dailyNotesByDate } = useMemo(() => {
    void indexVersion
    void ui.workspaceFilesVersion
    void ui.workspaceRoot
    const merged = getMergedTasks()
    return {
      tasksByDate: groupTasksByDate(merged.tasks),
      dailyNotesByDate: collectDailyNotesMap(folder, format),
    }
  }, [indexVersion, ui.workspaceFilesVersion, ui.workspaceRoot, folder, format])

  const cells = useMemo(
    () =>
      buildMonthGrid({
        year: props.viewYear,
        month: props.viewMonth,
        todayKey,
        selectedKey: props.selectedDate,
        dailyNotesByDate,
        tasksByDate,
      }),
    [props.viewYear, props.viewMonth, todayKey, props.selectedDate, dailyNotesByDate, tasksByDate],
  )

  const selectedTasks = tasksByDate.get(props.selectedDate) ?? []
  const selectedHasDailyNote = dailyNotesByDate.has(props.selectedDate)

  const weekdays = [
    t('calendar.weekdayMon'),
    t('calendar.weekdayTue'),
    t('calendar.weekdayWed'),
    t('calendar.weekdayThu'),
    t('calendar.weekdayFri'),
    t('calendar.weekdaySat'),
    t('calendar.weekdaySun'),
  ]

  const goToday = () => {
    const parsed = parseDateKey(todayKey)
    if (parsed) {
      props.onChangeMonth(parsed.year, parsed.month)
      props.onSelectDate(todayKey)
    }
  }

  const handleToggle = (task: MdTaskItem) => {
    void props.ctx.toggleTask?.(task)
  }

  const handleJump = (task: MdTaskItem) => {
    void props.ctx.openFileAtLine?.(task.sourcePath, task.line)
  }

  const handleOpenDaily = (dateKey: string) => {
    void props.ctx.openDailyNote?.(dateKey)
  }

  return (
    <div className="wb-cal-card" data-testid="calendar-card">
      <div className="wb-cal-header">
        <div className="wb-cal-header-left">
          <Icon icon={CalendarIcon} size={16} />
          <h2 className="wb-cal-month-title">
            {formatMonthLabel(props.viewYear, props.viewMonth)}
          </h2>
        </div>
        <div className="wb-cal-header-actions">
          <button
            type="button"
            className="wb-cal-btn"
            aria-label={t('calendar.prevMonth')}
            title={t('calendar.prevMonth')}
            onClick={() => {
              const prev = shiftMonth(props.viewYear, props.viewMonth, -1)
              props.onChangeMonth(prev.year, prev.month)
            }}
          >
            <Icon icon={ChevronLeft} size={14} />
          </button>
          <button type="button" className="wb-cal-btn" onClick={goToday}>
            {t('calendar.today')}
          </button>
          <button
            type="button"
            className="wb-cal-btn"
            aria-label={t('calendar.nextMonth')}
            title={t('calendar.nextMonth')}
            onClick={() => {
              const next = shiftMonth(props.viewYear, props.viewMonth, 1)
              props.onChangeMonth(next.year, next.month)
            }}
          >
            <Icon icon={ChevronRight} size={14} />
          </button>
          <button
            type="button"
            className="wb-cal-btn primary"
            onClick={() => handleOpenDaily(todayKey)}
          >
            {t('calendar.openTodayNote')}
          </button>
        </div>
      </div>

      <div className="wb-cal-layout">
        <div className="wb-cal-grid-pane">
          <div className="wb-cal-weekdays" role="row">
            {weekdays.map((wd) => (
              <div key={wd} className="wb-cal-weekday" role="columnheader">
                {wd}
              </div>
            ))}
          </div>
          <div className="wb-cal-grid" role="grid">
            {cells.map((cell) => {
              const visibleTasks = cell.tasks.slice(0, MAX_CELL_TASK_PILLS)
              const overflow = cell.tasks.length - visibleTasks.length
              return (
                <div
                  key={cell.dateKey}
                  role="gridcell"
                  aria-selected={cell.isSelected}
                  data-date={cell.dateKey}
                  className={[
                    'wb-cal-cell',
                    cell.inCurrentMonth ? '' : 'is-outside',
                    cell.isToday ? 'is-today' : '',
                    cell.isSelected ? 'is-selected' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => {
                    if (!cell.inCurrentMonth) props.onChangeMonth(cell.year, cell.month)
                    props.onSelectDate(cell.dateKey)
                  }}
                  onDoubleClick={() => handleOpenDaily(cell.dateKey)}
                >
                  <div className="wb-cal-cell-top">
                    <span className="wb-cal-daynum">{cell.day}</span>
                    {cell.hasDailyNote && (
                      <button
                        type="button"
                        className="wb-cal-note-badge"
                        title={t('calendar.openDailyNote')}
                        aria-label={`${cell.dateKey} ${t('calendar.hasDailyNote')}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          handleOpenDaily(cell.dateKey)
                        }}
                      >
                        <Icon icon={FileText} size={11} />
                      </button>
                    )}
                  </div>
                  <div className="wb-cal-cell-tasks">
                    {visibleTasks.map((task, idx) => (
                      <div
                        key={`${task.sourcePath}:${task.line}:${idx}`}
                        className={`wb-cal-task-pill ${task.checked ? 'is-done' : ''}`.trim()}
                        title={task.text}
                      >
                        {task.text}
                      </div>
                    ))}
                    {overflow > 0 && (
                      <div className="wb-cal-task-more">
                        {t('calendar.moreTasks', { count: overflow })}
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        <aside className="wb-cal-detail" data-testid="calendar-day-detail">
          <div className="wb-cal-detail-hdr">
            <div className="wb-cal-detail-date">{props.selectedDate}</div>
            <div className="wb-cal-detail-note-row">
              <span className="wb-cal-detail-note-status">
                {selectedHasDailyNote ? t('calendar.hasDailyNote') : t('calendar.noDailyNote')}
              </span>
              <button
                type="button"
                className="wb-cal-btn primary"
                onClick={() => handleOpenDaily(props.selectedDate)}
              >
                {selectedHasDailyNote ? t('calendar.openDailyNote') : t('calendar.createDailyNote')}
              </button>
            </div>
          </div>

          <div className="wb-cal-detail-body">
            {selectedTasks.length === 0 ? (
              <div className="wb-cal-detail-empty">{t('calendar.noTasksForDay')}</div>
            ) : (
              <ul className="wb-cal-detail-list">
                {selectedTasks.map((task, idx) => (
                  <li
                    key={`${task.sourcePath}:${task.line}:${idx}`}
                    className={`wb-cal-detail-item ${task.checked ? 'is-done' : ''}`.trim()}
                  >
                    <input
                      type="checkbox"
                      className="wb-cal-detail-check"
                      checked={task.checked}
                      aria-label={task.text}
                      onChange={() => handleToggle(task)}
                    />
                    <button
                      type="button"
                      className="wb-cal-detail-taskbtn"
                      title={t('calendar.jumpToLine', { line: task.line })}
                      onClick={() => handleJump(task)}
                    >
                      <span className="wb-cal-detail-tasktext">{task.text}</span>
                      <span className="wb-cal-detail-source">
                        {task.sourceTitle} · L{task.line}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>
      </div>
    </div>
  )
}

export class CalendarCard implements CardInstance {
  readonly kind = 'calendar'
  private readonly ctx: CardContext
  private readonly listeners = new Set<(ev: CardEvent) => void>()
  private hostEl: HTMLDivElement | null = null
  private root: Root | null = null
  private disposed = false
  private unsubLocale: (() => void) | null = null

  private selectedDate: string
  private viewYear: number
  private viewMonth: number

  constructor(ctx: CardContext, input?: CardInput) {
    this.ctx = ctx
    const initialDate =
      input?.initialDate && parseDateKey(input.initialDate) ? input.initialDate : todayDateKey()
    const parsed = parseDateKey(initialDate)!
    this.selectedDate = initialDate
    this.viewYear = parsed.year
    this.viewMonth = parsed.month
    this.unsubLocale = onLocaleChange(() => this.emit('title'))
  }

  private emit(type: CardEvent['type']): void {
    for (const l of this.listeners) l({ type })
  }

  private render(): void {
    if (this.disposed || !this.root) return
    this.root.render(
      <CalendarCardView
        ctx={this.ctx}
        selectedDate={this.selectedDate}
        viewYear={this.viewYear}
        viewMonth={this.viewMonth}
        onSelectDate={(dateKey) => {
          this.selectedDate = dateKey
          this.render()
        }}
        onChangeMonth={(year, month) => {
          this.viewYear = year
          this.viewMonth = month
          this.render()
        }}
      />,
    )
  }

  mount(container: HTMLElement): void {
    if (this.disposed) return
    if (!this.hostEl) {
      this.hostEl = document.createElement('div')
      this.hostEl.className = 'wb-cal-host'
      this.hostEl.tabIndex = -1
      this.root = createRoot(this.hostEl)
    }
    container.appendChild(this.hostEl)
    this.render()
  }

  unmount(): void {
    this.hostEl?.remove()
  }

  focus(): void {
    this.hostEl?.focus()
  }

  path(): string | null {
    return null
  }

  title(): string {
    return t('calendar.title')
  }

  dirty(): boolean {
    return false
  }

  locate(location: CardLocation): void {
    if (!location.date) return
    const parsed = parseDateKey(location.date)
    if (!parsed) return
    this.selectedDate = location.date
    this.viewYear = parsed.year
    this.viewMonth = parsed.month
    this.render()
  }

  onChange(listener: (event: CardEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unsubLocale?.()
    this.unsubLocale = null
    const rootToUnmount = this.root
    this.root = null
    if (rootToUnmount) {
      queueMicrotask(() => rootToUnmount.unmount())
    }
    this.hostEl?.remove()
    this.hostEl = null
    this.listeners.clear()
  }
}
