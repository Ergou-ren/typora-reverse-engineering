// Collapsible Monday-start Sidebar mini-calendar floating card (ADR 0017 §2.4,
// Issues #180, #272 & #334). Single-line 32px header adapts cleanly between
// expanded (month + ‹ Today ›) and collapsed (Calendar + Today's Note pill).
// Expanded state keeps a quiet pure-paper Today's Note action bar at the bottom;
// clicking a date selects it without opening the center calendar card.
// Synchronizes live with `workspaceIndex` tasks and daily note files.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { getLocale, onLocaleChange, t } from '../i18n'
import {
  buildMonthGrid,
  englishMonthName,
  groupTasksByDate,
  shiftMonth,
  type CalendarCell,
} from '../modules/calendar/calendarModel'
import { collectDailyNotesMap, parseDateKey, todayDateKey } from '../modules/calendar/dailyNotes'
import { useSettings } from '../settings/store'
import {
  Calendar as CalendarIcon,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  Icon,
} from '../ui/Icon'
import type { CardManager } from './cardManager'
import { getUi, setUi, subscribeUi } from './uiStore'
import { getMergedTasks, getWorkspaceIndexVersion, subscribeWorkspaceIndex } from './workspaceIndex'

function formatMiniMonthLabel(year: number, month: number): string {
  return t('calendar.monthHeaderCompact', {
    year,
    month: getLocale() === 'en' ? englishMonthName(month) : month,
  })
}

function formatShortMonthDay(dateKey: string): string {
  const parsed = parseDateKey(dateKey)
  if (!parsed) return dateKey
  const m = String(parsed.month).padStart(2, '0')
  const d = String(parsed.day).padStart(2, '0')
  return `${m}/${d}`
}

function buildCellTooltip(cell: CalendarCell): string {
  const parts: string[] = [cell.dateKey]
  if (cell.hasDailyNote) parts.push(t('calendar.hasDailyNote'))
  if (cell.tasks.length > 0) {
    const preview = cell.tasks
      .slice(0, 3)
      .map((item) => `${item.checked ? '✓ ' : '• '}${item.text}`)
      .join(' / ')
    parts.push(`${t('calendar.tasksCount', { count: cell.tasks.length })}: ${preview}`)
  }
  return parts.join(' · ')
}

export function CalendarWidget(props: { manager: CardManager; todayKeyOverride?: string }) {
  const ui = useSyncExternalStore(subscribeUi, getUi)
  const indexVersion = useSyncExternalStore(subscribeWorkspaceIndex, getWorkspaceIndexVersion)
  const settings = useSettings()
  const [, setLocaleTick] = useState(0)

  const todayKey = props.todayKeyOverride ?? todayDateKey()
  const initialParsed = parseDateKey(todayKey) ?? { year: 2026, month: 1, day: 1 }

  const [viewYear, setViewYear] = useState(initialParsed.year)
  const [viewMonth, setViewMonth] = useState(initialParsed.month)
  const [selectedKey, setSelectedKey] = useState(todayKey)

  useEffect(() => onLocaleChange(() => setLocaleTick((n) => n + 1)), [])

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
        year: viewYear,
        month: viewMonth,
        todayKey,
        selectedKey,
        dailyNotesByDate,
        tasksByDate,
      }),
    [viewYear, viewMonth, todayKey, selectedKey, dailyNotesByDate, tasksByDate],
  )

  const weekdays = [
    t('calendar.weekdayMon'),
    t('calendar.weekdayTue'),
    t('calendar.weekdayWed'),
    t('calendar.weekdayThu'),
    t('calendar.weekdayFri'),
    t('calendar.weekdaySat'),
    t('calendar.weekdaySun'),
  ]

  const collapsed = ui.calendarWidgetCollapsed

  const jumpToday = () => {
    const p = parseDateKey(todayKey)
    if (p) {
      setViewYear(p.year)
      setViewMonth(p.month)
      setSelectedKey(todayKey)
    }
  }

  return (
    <section
      className={`wb-widget wb-minical ${collapsed ? 'collapsed' : ''}`.trim()}
      data-testid="calendar-widget"
    >
      <div className="wb-widget-hdr">
        <button
          type="button"
          className="wb-widget-toggle"
          aria-expanded={!collapsed}
          aria-label={collapsed ? t('calendar.expand') : t('calendar.collapse')}
          onClick={() => setUi({ calendarWidgetCollapsed: !collapsed })}
        >
          <Icon icon={collapsed ? ChevronRight : ChevronDown} size={12} />
          <Icon icon={CalendarIcon} size={13} className="wb-widget-icon-c1" />
          <span className="wb-widget-title">
            {collapsed ? t('calendar.title') : formatMiniMonthLabel(viewYear, viewMonth)}
          </span>
        </button>
        <div className="wb-widget-actions">
          {collapsed ? (
            <button
              type="button"
              className="wb-widget-action"
              data-action="calendar-open-today-note"
              title={t('calendar.openTodayNote')}
              onClick={() => void props.manager.openDailyNote(todayKey)}
            >
              {t('calendar.openTodayNote')}
            </button>
          ) : (
            <div className="wb-minical-navbtns">
              <button
                type="button"
                className="wb-minical-navbtn"
                title={t('calendar.prevMonth')}
                aria-label={t('calendar.prevMonth')}
                onClick={() => {
                  const prev = shiftMonth(viewYear, viewMonth, -1)
                  setViewYear(prev.year)
                  setViewMonth(prev.month)
                }}
              >
                <Icon icon={ChevronLeft} size={12} />
              </button>
              <button
                type="button"
                className="wb-minical-todaybtn"
                title={t('calendar.today')}
                onClick={jumpToday}
              >
                {t('calendar.todayPill')}
              </button>
              <button
                type="button"
                className="wb-minical-navbtn"
                title={t('calendar.nextMonth')}
                aria-label={t('calendar.nextMonth')}
                onClick={() => {
                  const next = shiftMonth(viewYear, viewMonth, 1)
                  setViewYear(next.year)
                  setViewMonth(next.month)
                }}
              >
                <Icon icon={ChevronRight} size={12} />
              </button>
            </div>
          )}
        </div>
      </div>

      {!collapsed && (
        <div className="wb-minical-body">
          <div className="wb-minical-weekdays" aria-hidden="true">
            {weekdays.map((wd, idx) => (
              <span
                key={wd}
                className={`wb-minical-weekday ${idx >= 5 ? 'is-weekend' : ''}`.trim()}
              >
                {wd}
              </span>
            ))}
          </div>

          <div className="wb-minical-grid" role="grid">
            {cells.map((cell, idx) => {
              const hasTasks = cell.tasks.length > 0
              const isWeekend = idx % 7 >= 5
              const tooltip = buildCellTooltip(cell)
              return (
                <button
                  key={cell.dateKey}
                  type="button"
                  data-date={cell.dateKey}
                  title={tooltip}
                  aria-label={tooltip}
                  aria-pressed={cell.isSelected}
                  className={[
                    'wb-minical-day',
                    cell.inCurrentMonth ? '' : 'is-outside',
                    isWeekend ? 'is-weekend' : '',
                    cell.isToday ? 'is-today' : '',
                    cell.isSelected ? 'is-selected' : '',
                    hasTasks ? 'has-tasks' : '',
                    cell.hasDailyNote ? 'has-note' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => {
                    if (!cell.inCurrentMonth) {
                      setViewYear(cell.year)
                      setViewMonth(cell.month)
                    }
                    setSelectedKey(cell.dateKey)
                  }}
                  onDoubleClick={() => {
                    void props.manager.openDailyNote(cell.dateKey)
                  }}
                >
                  <span className="wb-minical-num">{cell.day}</span>
                  {(hasTasks || cell.hasDailyNote) && (
                    <span className="wb-minical-dots" aria-hidden="true">
                      {hasTasks && (
                        <span
                          className={`wb-minical-dot wb-minical-dot-task ${
                            cell.openTaskCount === 0 ? 'is-all-done' : ''
                          }`.trim()}
                        />
                      )}
                      {cell.hasDailyNote && <span className="wb-minical-dot wb-minical-dot-note" />}
                    </span>
                  )}
                </button>
              )
            })}
          </div>

          <div className="wb-minical-footer">
            <button
              type="button"
              className="wb-minical-today-note-btn"
              data-action="calendar-open-today-note"
              title={t('calendar.openTodayNote')}
              onClick={() => void props.manager.openDailyNote(todayKey)}
            >
              <Icon icon={FileText} size={12} />
              <span>{t('calendar.openTodayNote')}</span>
            </button>
            {selectedKey !== todayKey && (
              <button
                type="button"
                className="wb-minical-selected-note-btn"
                data-action="calendar-open-selected-note"
                title={selectedKey}
                onClick={() => void props.manager.openDailyNote(selectedKey)}
              >
                {t('calendar.openSelectedNote', { date: formatShortMonthDay(selectedKey) })}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
