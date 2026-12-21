// Unified in-app confirmation dialog (Issue #70, workbench-ui-design §10.5).
// Follows macOS button order: secondary Cancel on the left, primary/danger
// Confirm on the right. Keyboard Escape/Enter is wired through the command
// dispatcher interceptor rather than an ad-hoc window keydown handler.
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { t } from '../i18n'
import { getUi, resolveConfirmDialog, subscribeUi } from '../shell/uiStore'
import { Icon, Info, TriangleAlert } from './Icon'

/** Key interceptor registered via `registerKeyInterceptor` (ADR 0002). */
export function createConfirmDialogKeyInterceptor(): (event: KeyboardEvent) => boolean {
  return (event: KeyboardEvent): boolean => {
    const dialog = getUi().confirmDialog
    if (!dialog) return false
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false
    if (event.key === 'Escape') {
      resolveConfirmDialog(false)
      return true
    }
    if (event.key === 'Enter') {
      const active = document.activeElement as HTMLElement | null
      if (active?.dataset.dialogAction === 'cancel') {
        resolveConfirmDialog(false)
        return true
      }
      resolveConfirmDialog(true)
      return true
    }
    return false
  }
}

export function ConfirmDialog() {
  const dialog = useSyncExternalStore(subscribeUi, () => getUi().confirmDialog)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!dialog) return
    returnFocusRef.current = document.activeElement as HTMLElement | null
    // Safe default focus: danger dialogs focus Cancel, normal dialogs focus Confirm.
    const target = dialog.tone === 'danger' ? cancelRef.current : confirmRef.current
    target?.focus()
    return () => {
      const prev = returnFocusRef.current
      returnFocusRef.current = null
      const active = document.activeElement
      if (prev && prev.isConnected && (!active || active === document.body)) {
        prev.focus()
      }
    }
  }, [dialog])

  if (!dialog) return null

  const titleId = `wb-dialog-title-${dialog.id}`
  const msgId = `wb-dialog-msg-${dialog.id}`
  const isDanger = dialog.tone === 'danger'

  return (
    <div
      className="wb-dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) resolveConfirmDialog(false)
      }}
    >
      <div
        className={`wb-dialog wb-dialog-${dialog.tone}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={msgId}
        data-dialog-tone={dialog.tone}
      >
        <div className="wb-dialog-header">
          <span className={`wb-dialog-icon wb-dialog-icon-${dialog.tone}`} aria-hidden="true">
            <Icon icon={isDanger ? TriangleAlert : Info} size={18} />
          </span>
          <div className="wb-dialog-body">
            <h2 id={titleId} className="wb-dialog-title">
              {dialog.title}
            </h2>
            <p id={msgId} className="wb-dialog-message">
              {dialog.message}
            </p>
            {dialog.codePreview ? (
              <pre className="wb-dialog-code-preview">{dialog.codePreview}</pre>
            ) : null}
          </div>
        </div>
        <div className="wb-dialog-actions">
          <button
            ref={cancelRef}
            type="button"
            className="wb-btn"
            data-dialog-action="cancel"
            onClick={() => resolveConfirmDialog(false)}
          >
            {dialog.cancelLabel ?? t('dialog.cancel')}
          </button>
          <button
            ref={confirmRef}
            type="button"
            className={isDanger ? 'wb-btn wb-btn-danger' : 'wb-btn wb-btn-primary'}
            data-dialog-action="confirm"
            onClick={() => resolveConfirmDialog(true)}
          >
            {dialog.confirmLabel ?? t('dialog.confirm')}
          </button>
        </div>
      </div>
    </div>
  )
}
