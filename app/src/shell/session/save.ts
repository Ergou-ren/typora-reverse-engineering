// Session capture + debounced persistence (ADR 0004 §2.8). Saves on
// structural changes (open/close/focus/collapse/swap/ratio/sidebar/
// workspace/mode) — scroll/selection are read at save time, never tracked.
import type { CardManager } from '../cardManager'
import { isMarkdownCard } from '../markdownGuard'
import type { Platform } from '../../platform/types'
import type { Session } from './model'
import { remapTree } from './model'
import { getUi, subscribeUi } from '../uiStore'

/** Reads the current shell state into a session object. Pure-ish: only
 * reads, no mutation — unit-testable with a fake manager. */
export function captureSession(
  manager: CardManager,
  win: { x: number; y: number; w: number; h: number },
): Session {
  const ui = getUi()
  const cards: Session['cards'] = {}
  for (const card of manager.cards) {
    // Local terminal sessions and ephemeral Git diff cards are never persisted across restarts.
    if (card.kind === 'terminal' || card.kind === 'git-diff') continue
    const path = card.path()
    if (!path) continue // untitled cards are covered by recovery
    const ref = manager.cardId(card)
    if (isMarkdownCard(card)) {
      let scrollTopLine = 1
      try {
        // The card's scroll container is the host's .wb-editor-scroll wrapper,
        // not CM's own scrollDOM (the editor column grows inside it).
        const scroller = card.view.dom.closest('.wb-editor-scroll')
        if (scroller) {
          const block = card.view.lineBlockAtHeight(scroller.scrollTop + 12)
          scrollTopLine = card.view.state.doc.lineAt(block.from).number
        }
      } catch {
        /* best effort */
      }
      cards[ref] = {
        kind: card.kind,
        path,
        mode: card.mode,
        ...(card.mode === 'split' || Math.abs(card.splitRatio - 0.5) > 0.0001
          ? { splitRatio: card.splitRatio }
          : {}),
        ...(card.mode === 'split' || card.splitLayout !== 'left-right'
          ? { splitLayout: card.splitLayout }
          : {}),
        scrollTopLine,
        selectionHead: card.view.state.selection.main.head,
      }
    } else {
      cards[ref] = {
        kind: card.kind,
        path,
      }
    }
  }
  const persistedRef = (ref: string): string | null => (cards[ref] ? ref : null)
  const focusedRef = manager.focused ? manager.cardId(manager.focused) : null
  return {
    version: 1,
    workspaceRoot: ui.workspaceRoot,
    sidebar: {
      open: ui.sidebarOpen,
      panel: ui.sidebarPanel,
      homeTab: ui.homeTab,
      width: ui.sidebarWidth,
      railOrder: [...ui.sidebarRailOrder],
      rightRailOrder: [...ui.rightRailOrder],
      rightOpen: ui.rightSidebarOpen,
      rightPanel: ui.rightSidebarPanel,
      rightWidth: ui.rightSidebarWidth,
      activeAgentEngine: ui.activeAgentEngine,
    },
    stage: remapTree(manager.tree, persistedRef),
    shelf: manager.shelf.filter((ref) => Boolean(cards[ref])),
    shelfDock: {
      dock: ui.shelfDock.dock,
      edgeOffsetRatio: ui.shelfDock.edgeOffsetRatio,
      floatingPos: {
        xRatio: ui.shelfDock.floatingPos.xRatio,
        yRatio: ui.shelfDock.floatingPos.yRatio,
      },
    },
    focused: focusedRef && cards[focusedRef] ? focusedRef : null,
    cards,
    window: win,
  }
}

export interface SessionSaver {
  flush(): void
  dispose(): void
}

/** Starts the debounced saver. `flush` writes synchronously — wired to the
 * card manager's beforeFinishLeave hook so quitting never loses state. */
export function startSessionSaver(manager: CardManager, platform: Platform): SessionSaver {
  let timer: ReturnType<typeof setTimeout> | null = null
  const write = () => {
    void (async () => {
      // Native geometry: WKWebView's window.screenX/screenY do not track
      // the native window frame.
      const win = await platform.windowGeometry().catch(() => ({
        x: 0,
        y: 0,
        w: window.innerWidth,
        h: window.innerHeight,
      }))
      const session = captureSession(manager, win)
      void platform.sessionSave(JSON.stringify(session)).catch(() => {})
    })()
  }
  const schedule = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      write()
    }, 500)
  }
  const unsubs = [manager.onChange(schedule), manager.onCardEvent(schedule), subscribeUi(schedule)]
  return {
    flush() {
      if (timer) clearTimeout(timer)
      timer = null
      write()
    },
    dispose() {
      if (timer) clearTimeout(timer)
      for (const u of unsubs) u()
    },
  }
}
