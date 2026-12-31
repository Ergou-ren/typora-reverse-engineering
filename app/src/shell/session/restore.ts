import { tn } from '../../i18n'
import type { Platform } from '../../platform/types'
import type { CardManager } from '../cardManager'
import { clampSidebarWidth, SIDEBAR_DEFAULT_WIDTH } from '../sidebarResize'
import { normalizeRailOrder } from '../iconRailOrder'
import { normalizeShelfDockState } from '../shelf/shelfModel'
import { notify, setUi } from '../uiStore'
import type { WorkspaceController } from '../workspaceController'
import { parseSession } from './model'

// A workspace or a shelf can be restored without a focused card.
export async function restoreWorkbenchSession(
  platform: Pick<Platform, 'sessionLoad' | 'restoreWindowGeometry'>,
  controller: Pick<WorkspaceController, 'setRoot'>,
  manager: CardManager,
): Promise<boolean> {
  const text = await platform.sessionLoad()
  const session = text ? parseSession(text) : null
  if (!session || (!session.stage && !session.shelf.length && !session.workspaceRoot)) return false
  if (session.window) {
    void platform.restoreWindowGeometry(
      session.window.x,
      session.window.y,
      session.window.w,
      session.window.h,
    )
  }
  // Publish the saved root before the session saver starts, even when there
  // are no cards. Watching and listing the tree must not delay the first editor.
  setUi({
    workspaceRoot: session.workspaceRoot,
    sidebarOpen: session.sidebar.open,
    sidebarWidth: clampSidebarWidth(
      session.sidebar.width ?? SIDEBAR_DEFAULT_WIDTH,
      window.innerWidth,
    ),
    sidebarPanel: session.sidebar.panel,
    homeTab: session.sidebar.homeTab,
    ...(session.sidebar.railOrder
      ? { sidebarRailOrder: normalizeRailOrder(session.sidebar.railOrder) }
      : {}),
    ...(session.shelfDock ? { shelfDock: normalizeShelfDockState(session.shelfDock) } : {}),
  })
  if (session.workspaceRoot) void controller.setRoot(session.workspaceRoot)
  const missing = await manager.restoreSession(session)
  if (missing > 0) notify('warning', tn('unit.filesNotRestored', missing))

  return true
}
