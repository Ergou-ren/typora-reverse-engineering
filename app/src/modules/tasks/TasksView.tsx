// Full-size singleton Tasks tool card UI (ADR 0004 §2.2, ADR 0017 §2.4, Issue #179).
// Lazily loaded via dynamic `import()` on first open. Shares `taskStore` with
// the sidebar `TasksWidget` for real-time bidirectional synchronization.

import { useMemo, useRef, useState, type FormEvent } from 'react'
import { t, type Key } from '../../i18n'
import type { MdTaskItem } from '../../platform/types'
import { Calendar, Icon, Plus, Search } from '../../ui/Icon'
import {
  classifyTaskDate,
  formatLocalDate,
  groupAndSortTasks,
  stripTaskDateForDisplay,
  type TaskGroupKey,
} from './taskModel'
import { quickAddTaskFromStore, toggleTaskFromStore, useWorkspaceTasks } from './taskStore'

export type TasksFilterTab = 'all' | 'today' | 'overdue' | 'upcoming' | 'nodate' | 'completed'
export type TasksGroupBy = 'date' | 'file'

export interface TasksViewProps {
  onOpenTask: (task: MdTaskItem) => void
  /** Test hook for deterministic "today" classification (`YYYY-MM-DD`). */
  today?: string
  /** Optional ref for programmatic focus when the singleton card is focused. */
  searchInputRef?: React.RefObject<HTMLInputElement | null>
}

const FILTER_TABS: readonly TasksFilterTab[] = [
  'all',
  'today',
  'overdue',
  'upcoming',
  'nodate',
  'completed',
]

function relLabel(sourcePath: string, workspaceRoot: string | null): string {
  if (workspaceRoot) {
    const prefix = `${workspaceRoot.replace(/\/+$/, '')}/`
    if (sourcePath.startsWith(prefix)) return sourcePath.slice(prefix.length)
  }
  return sourcePath.split(/[/\\]/).pop() ?? sourcePath
}

function dateBadgeClass(task: MdTaskItem, today: string): string {
  if (!task.dueDate) return ''
  if (task.checked) return 'wb-tasks-badge wb-tasks-badge-done'
  return `wb-tasks-badge wb-tasks-badge-${classifyTaskDate(task.dueDate, today)}`
}

export function TasksView(props: TasksViewProps) {
  const store = useWorkspaceTasks()
  const today = props.today ?? formatLocalDate()
  const [activeTab, setActiveTab] = useState<TasksFilterTab>('all')
  const [groupBy, setGroupBy] = useState<TasksGroupBy>('date')
  const [query, setQuery] = useState('')
  const [fileFilter, setFileFilter] = useState<string>('all')
  const [quickText, setQuickText] = useState('')
  const [quickDateMode, setQuickDateMode] = useState<'today' | 'none'>('today')
  const [pendingKeys, setPendingKeys] = useState<Set<string>>(() => new Set())
  const internalSearchRef = useRef<HTMLInputElement>(null)
  const searchRef = props.searchInputRef ?? internalSearchRef

  const grouped = useMemo(() => groupAndSortTasks(store.tasks, today), [store.tasks, today])

  const counts: Record<TasksFilterTab, number> = useMemo(
    () => ({
      all:
        grouped.overdue.length +
        grouped.today.length +
        grouped.upcoming.length +
        grouped.nodate.length,
      today: grouped.today.length,
      overdue: grouped.overdue.length,
      upcoming: grouped.upcoming.length,
      nodate: grouped.nodate.length,
      completed: grouped.completed.length,
    }),
    [grouped],
  )

  const sourceFiles = useMemo(() => {
    const map = new Map<string, string>()
    for (const item of store.tasks) {
      if (!map.has(item.sourcePath)) {
        map.set(item.sourcePath, relLabel(item.sourcePath, store.workspaceRoot))
      }
    }
    return Array.from(map.entries()).sort((a, b) => a[1].localeCompare(b[1]))
  }, [store.tasks, store.workspaceRoot])

  const effectiveFileFilter =
    fileFilter !== 'all' && sourceFiles.some(([p]) => p === fileFilter) ? fileFilter : 'all'

  const filteredSections = useMemo(() => {
    const q = query.trim().toLowerCase()
    const matches = (item: MdTaskItem): boolean => {
      if (effectiveFileFilter !== 'all' && item.sourcePath !== effectiveFileFilter) return false
      if (!q) return true
      const fileRel = relLabel(item.sourcePath, store.workspaceRoot).toLowerCase()
      return (
        item.text.toLowerCase().includes(q) ||
        item.sourceTitle.toLowerCase().includes(q) ||
        fileRel.includes(q) ||
        (item.dueDate?.includes(q) ?? false)
      )
    }

    const activeOrder: TaskGroupKey[] =
      activeTab === 'all' ? ['overdue', 'today', 'upcoming', 'nodate'] : [activeTab]

    if (groupBy === 'date') {
      return activeOrder
        .map((key) => ({
          id: `group:${key}`,
          title: t(`tasks.group.${key}` as Key),
          items: grouped[key].filter(matches),
        }))
        .filter((sec) => sec.items.length > 0)
    }

    // Group by source file while preserving date priority inside each file.
    const orderedItems = activeOrder.flatMap((key) => grouped[key].filter(matches))
    const byFile = new Map<string, MdTaskItem[]>()
    for (const item of orderedItems) {
      const list = byFile.get(item.sourcePath)
      if (list) list.push(item)
      else byFile.set(item.sourcePath, [item])
    }
    return Array.from(byFile.entries())
      .sort((a, b) =>
        relLabel(a[0], store.workspaceRoot).localeCompare(relLabel(b[0], store.workspaceRoot)),
      )
      .map(([path, items]) => ({
        id: `file:${path}`,
        title: relLabel(path, store.workspaceRoot),
        items,
      }))
  }, [activeTab, effectiveFileFilter, groupBy, grouped, query, store.workspaceRoot])

  const onToggle = async (task: MdTaskItem) => {
    const key = `${task.sourcePath}:${task.line}`
    if (pendingKeys.has(key)) return
    setPendingKeys((prev) => new Set(prev).add(key))
    try {
      await toggleTaskFromStore(task)
    } finally {
      setPendingKeys((prev) => {
        const next = new Set(prev)
        next.delete(key)
        return next
      })
    }
  }

  const onQuickAdd = async (e: FormEvent) => {
    e.preventDefault()
    const raw = quickText.trim()
    if (!raw) return
    const res = await quickAddTaskFromStore(raw, {
      today,
      defaultDate: quickDateMode === 'today' ? today : null,
    })
    if (res.ok) setQuickText('')
  }

  return (
    <div className="wb-tasks-card" data-tasks-card="true">
      <div className="wb-tasks-header">
        <div className="wb-tasks-tabs" role="tablist" aria-label={t('tasks.filterAria')}>
          {FILTER_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={activeTab === tab}
              className={`wb-tasks-tab ${activeTab === tab ? 'active' : ''}`}
              data-tasks-filter={tab}
              onClick={() => setActiveTab(tab)}
            >
              <span>{t(`tasks.filter.${tab}` as Key)}</span>
              <span className="wb-tasks-tab-count">{counts[tab]}</span>
            </button>
          ))}
        </div>

        <div className="wb-tasks-controls">
          <div className="wb-tasks-search">
            <Icon icon={Search} size={13} className="wb-tasks-search-icon" />
            <input
              ref={searchRef}
              type="search"
              className="wb-tasks-search-input"
              placeholder={t('tasks.searchPlaceholder')}
              aria-label={t('tasks.searchPlaceholder')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          <div className="wb-tasks-groupby" role="group" aria-label={t('tasks.groupByAria')}>
            <button
              type="button"
              className={groupBy === 'date' ? 'active' : ''}
              onClick={() => setGroupBy('date')}
            >
              {t('tasks.groupByDate')}
            </button>
            <button
              type="button"
              className={groupBy === 'file' ? 'active' : ''}
              onClick={() => setGroupBy('file')}
            >
              {t('tasks.groupByFile')}
            </button>
          </div>

          {sourceFiles.length > 1 && (
            <select
              className="wb-tasks-filefilter"
              aria-label={t('tasks.fileFilterAria')}
              value={effectiveFileFilter}
              onChange={(e) => setFileFilter(e.target.value)}
            >
              <option value="all">{t('tasks.allFiles')}</option>
              {sourceFiles.map(([path, label]) => (
                <option key={path} value={path}>
                  {label}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      <div className="wb-tasks-body">
        {!store.workspaceRoot ? (
          <div className="wb-tasks-empty">{t('tasks.noWorkspace')}</div>
        ) : filteredSections.length === 0 ? (
          <div className="wb-tasks-empty">
            {query.trim() ? t('tasks.noMatches') : t('tasks.empty')}
          </div>
        ) : (
          filteredSections.map((section) => (
            <section key={section.id} className="wb-tasks-section">
              <div className="wb-tasks-section-head">
                <span className="wb-tasks-section-title">{section.title}</span>
                <span className="wb-tasks-section-count">{section.items.length}</span>
              </div>
              <ul className="wb-tasks-list">
                {section.items.map((item) => {
                  const key = `${item.sourcePath}:${item.line}`
                  const label = stripTaskDateForDisplay(item.text)
                  const fileLabel = relLabel(item.sourcePath, store.workspaceRoot)
                  return (
                    <li
                      key={key}
                      className={`wb-tasks-row ${item.checked ? 'checked' : ''}`}
                      data-task-path={item.sourcePath}
                      data-task-line={item.line}
                    >
                      <input
                        type="checkbox"
                        className="wb-tasks-check"
                        checked={item.checked}
                        disabled={pendingKeys.has(key)}
                        aria-label={t('tasks.toggleAria', { text: label })}
                        onChange={() => void onToggle(item)}
                      />
                      <button
                        type="button"
                        className="wb-tasks-jump"
                        onClick={() => props.onOpenTask(item)}
                      >
                        <span className="wb-tasks-text">{label}</span>
                        <span className="wb-tasks-meta">
                          {item.dueDate && (
                            <span className={dateBadgeClass(item, today)}>{item.dueDate}</span>
                          )}
                          <span className="wb-tasks-source">
                            {fileLabel}:{item.line}
                          </span>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          ))
        )}
      </div>

      <form className="wb-tasks-quickadd" onSubmit={(e) => void onQuickAdd(e)}>
        <input
          type="text"
          className="wb-tasks-quickadd-input"
          placeholder={t('tasks.quickAddPlaceholder')}
          aria-label={t('tasks.quickAddAria')}
          value={quickText}
          onChange={(e) => setQuickText(e.target.value)}
        />
        <button
          type="button"
          className={`wb-tasks-datetoggle ${quickDateMode === 'today' ? 'active' : ''}`}
          title={t('tasks.quickAddDateTip')}
          aria-pressed={quickDateMode === 'today'}
          onClick={() => setQuickDateMode((m) => (m === 'today' ? 'none' : 'today'))}
        >
          <Icon icon={Calendar} size={13} />
          <span>{quickDateMode === 'today' ? today : t('tasks.noDateShort')}</span>
        </button>
        <button
          type="submit"
          className="wb-tasks-quickadd-submit"
          disabled={!quickText.trim()}
          aria-label={t('tasks.quickAddSubmit')}
        >
          <Icon icon={Plus} size={14} />
        </button>
      </form>
    </div>
  )
}
