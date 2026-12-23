// Keyboard interceptor for the in-app SSH connection / bookmark modal (ADR 0002, ADR 0018).
import { closeSshDialog, getUi } from './uiStore'

/** Key interceptor registered via `registerKeyInterceptor` (ADR 0002). */
export function createSshDialogKeyInterceptor(): (event: KeyboardEvent) => boolean {
  return (event: KeyboardEvent): boolean => {
    if (!getUi().sshDialog) return false
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false
    if (event.key === 'Escape') {
      closeSshDialog()
      return true
    }
    return false
  }
}
