// Keyboard interceptor for the unified in-app confirmation dialog (ADR 0002).
import { getUi, resolveConfirmDialog } from '../shell/uiStore'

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
