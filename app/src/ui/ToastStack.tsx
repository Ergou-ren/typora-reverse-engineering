// Unified 4-level notification stack (Issue #70, workbench-ui-design §10.5).
// Errors persist until explicitly dismissed and use `role="alert"`; info,
// success, and warning auto-dismiss and use `role="status"`.
import { useSyncExternalStore } from 'react'
import { t } from '../i18n'
import { dismissNotification, getUi, subscribeUi, type NotifyLevel } from '../shell/uiStore'
import { CircleAlert, CircleCheck, Icon, Info, TriangleAlert, X } from './Icon'

const LEVEL_ICON = {
  info: Info,
  success: CircleCheck,
  warning: TriangleAlert,
  error: CircleAlert,
} as const

function iconForLevel(level: NotifyLevel) {
  return LEVEL_ICON[level]
}

export function ToastStack() {
  const notifications = useSyncExternalStore(subscribeUi, () => getUi().notifications)
  if (notifications.length === 0) return null

  return (
    <div className="wb-toast-stack" aria-label={t('notify.regionAria')}>
      {notifications.map((item) => {
        const isError = item.level === 'error'
        return (
          <div
            key={item.id}
            className={`wb-toast-item wb-toast-${item.level}`}
            role={isError ? 'alert' : 'status'}
            aria-live={isError ? 'assertive' : 'polite'}
            aria-atomic="true"
            data-notify-level={item.level}
          >
            <span className="wb-toast-icon" aria-hidden="true">
              <Icon icon={iconForLevel(item.level)} size={15} />
            </span>
            <span className="wb-toast-msg">{item.message}</span>
            <button
              type="button"
              className="wb-toast-close"
              title={t('notify.dismiss')}
              aria-label={t('notify.dismiss')}
              onClick={() => dismissNotification(item.id)}
            >
              <Icon icon={X} size={13} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
