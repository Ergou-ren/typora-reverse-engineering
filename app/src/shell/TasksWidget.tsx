// Sidebar Home bottom-half Tasks mini-widget (workbench-ui-design §6.2,
// ADR 0017 §2.4, Issue #179):
// - Collapsible independently inside the bottom-half widgets section
// - Shows up to 6 incomplete tasks (overdue -> today -> upcoming -> nodate)
// - Direct dual-path checkbox toggle, click text to jump + flash in source .md
// - Bottom quick-add input (defaults to `📅 YYYY-MM-DD`), completed count,
//   and "All" link opening/focusing the lazy singleton `tasks` tool card.

import { useMemo, useState, type FormEvent } from 'react'
import { t } from '../i18n'
import type { MdTaskItem } from '../platform/types'
import {
  classifyTaskDate,
  formatLocalDate,
  selectWidgetTasks,
  stripTaskDateForDisplay,
} from '../modules/tasks/taskModel'
import {
  quickAddTaskFromStore,
  toggleTaskFromStore,
  useWorkspaceTasks,
} from '../modules/tasks/taskStore'
import type { CardManager } from './cardManager'
import { ChevronDown, ChevronRight, Icon, Plus } from '../ui/Icon'

export interface TasksWidgetProps {
  manager: CardManager
  /** Test hook for deterministic "today" classification (`YYYY-MM-DD`). */
  today?: string
  /** Optional controlled collapse state (Sidebar uses this to size the bottom pane). */
  collapsed?: boolean
  onCollapsedChange?: (collapsed: boolean) => void
}

export function TasksWidget(props: TasksWidgetProps) {
  const store = useWorkspaceTasks()
  const today = props.today ?? formatLocalDate()
  const [uncontrolledCollapsed, setUncontrolledCollapsed] = useState(false)
  const [quickText, setQuickText] = useState('')
  const [pendingKeys, setPendingKeys] = useState<Set<string>>(() => new Set())

  const collapsed = props.collapsed ?? uncontrolledCollapsed
  const toggleCollapsed = () => {
    const next = !collapsed
    if (props.onCollapsedChange) props.onCollapsedChange(next)
    else setUncontrolledCollapsed(next)
  }

  const selection = useMemo(() => selectWidgetTasks(store.tasks, today, 6), [store.tasks, today])

  const openAllTasks = () => {
    void props.manager.openKind('tasks')
  }

  const openTaskSource = (task: MdTaskItem) => {
    void props.manager.openLink({
      path: task.sourcePath,
      line: task.line,
      flash: true,
    })
  }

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
    const res = await quickAddTaskFromStore(raw, { today })
    if (res.ok) setQuickText('')
  }

  return (
    <section
      className={`wb-widget wb-tasks-widget ${collapsed ? 'collapsed' : ''}`}
      aria-label={t('tasks.widgetTitle')}
      data-widget="tasks"
    >
      <div className="wb-widget-head">
        <button
          type="button"
          className="wb-widget-toggle"
          aria-expanded={!collapsed}
          onClick={toggleCollapsed}
        >
          <Icon icon={collapsed ? ChevronRight : ChevronDown} size={13} />
          <span className="wb-widget-title">{t('tasks.widgetTitle')}</span>
          {selection.openCount > 0 && (
            <span className="wb-widget-count">{selection.openCount}</span>
          )}
        </button>
        <button
          type="button"
          className="wb-widget-all"
          data-tasks-open-all="true"
          onClick={openAllTasks}
        >
          {t('tasks.all')}
        </button>
      </div>

      {!collapsed && (
        <div className="wb-widget-body">
          {!store.workspaceRoot ? (
            <div className="wb-widget-empty">{t('tasks.widgetNoWorkspace')}</div>
          ) : selection.items.length === 0 ? (
            <div className="wb-widget-empty">{t('tasks.widgetEmpty')}</div>
          ) : (
            <ul className="wb-tw-list">
              {selection.items.map((item) => {
                const key = `${item.sourcePath}:${item.line}`
                const label = stripTaskDateForDisplay(item.text)
                const urgency = item.dueDate ? classifyTaskDate(item.dueDate, today) : null
                return (
                  <li
                    key={key}
                    className="wb-tw-item"
                    data-task-path={item.sourcePath}
                    data-task-line={item.line}
                  >
                    <input
                      type="checkbox"
                      className="wb-tw-check"
                      checked={item.checked}
                      disabled={pendingKeys.has(key)}
                      aria-label={t('tasks.toggleAria', { text: label })}
                      onChange={() => void onToggle(item)}
                    />
                    <button
                      type="button"
                      className="wb-tw-jump"
                      title={item.text}
                      onClick={() => openTaskSource(item)}
                    >
                      <span className="wb-tw-text">{label}</span>
                      {item.dueDate && urgency && (
                        <span className={`wb-tasks-badge wb-tasks-badge-${urgency}`}>
                          {item.dueDate.slice(5)}
                        </span>
                      )}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}

          <div className="wb-tw-footer">
            <form className="wb-tw-quickadd" onSubmit={(e) => void onQuickAdd(e)}>
              <input
                type="text"
                className="wb-tw-input"
                placeholder={t('tasks.widgetQuickAddPlaceholder')}
                aria-label={t('tasks.quickAddAria')}
                value={quickText}
                onChange={(e) => setQuickText(e.target.value)}
              />
              <button
                type="submit"
                className="wb-tw-addbtn"
                disabled={!quickText.trim()}
                aria-label={t('tasks.quickAddSubmit')}
                title={t('tasks.quickAddSubmit')}
              >
                <Icon icon={Plus} size={13} />
              </button>
            </form>
            {selection.completedCount > 0 && (
              <div className="wb-tw-completed">
                {t('tasks.completedCount', { count: selection.completedCount })}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
