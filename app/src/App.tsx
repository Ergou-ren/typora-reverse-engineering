// Thin shell (ADR 0004): mounts the focused card, renders the title strip
// and status bar from the card manager's state, wires menu/close/blur and
// the key dispatcher. All document logic lives in the cards; all open/close
// decisions in the card manager.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { markdownCommands } from './modules/markdown/commands'
import { platform } from './platform'
import { SAMPLE_DOC } from './platform/browser'
import { getStatus, setStatus, subscribeStatus } from './store'
import { nextPaint, logPerf } from './perf'
import {
  initCommandsSync,
  loadUserKeybindings,
  setDebugCommands,
  registerModule,
  runCommand,
  activeScopes,
  subscribeTable,
  cmdLog,
  setFocusedCardScope,
} from './commands'
import { getCommand } from './commands/registry'
import { focusedTableCell } from './modules/markdown/blocks/table'
import { buildMenuSpec } from './menu'
import { CardManager } from './shell/cardManager'
import { registerModule as registerShellModule } from './shell/modules'
import { markdownModuleDefinition } from './modules/markdown/module'
import { registerShellCommands } from './shell/shellCommands'
import { runTypingBench } from './perf/bench'
import { WorkspaceController } from './shell/workspaceController'
import { Sidebar } from './shell/Sidebar'
import { getUi, setUi, subscribeUi } from './shell/uiStore'
import { listSupportedExtensions } from './shell/modules'
import type { MarkdownCard } from './modules/markdown/card'

const ERROR_CLEAR_MS = 5000

// The markdown module is needed at startup — statically registered.
registerShellModule({
  id: 'markdown',
  fileExtensions: ['md', 'markdown'],
  definition: markdownModuleDefinition(),
})

// Markdown module commands/bindings: the toggle reads the focused card at
// invocation time, so registration can happen once at module load.
let managerRef: CardManager | null = null
let controllerRef: WorkspaceController | null = null
function focusedCard(): MarkdownCard | null {
  return managerRef?.focused ?? null
}
const md = markdownCommands({
  getMode: () => focusedCard()?.mode ?? 'hybrid',
  onToggleMode: () => focusedCard()?.toggleMode(),
})
registerModule(md.commands, md.bindings)

export default function App() {
  const hostRef = useRef<HTMLDivElement>(null)
  const [shell, setShell] = useState<{
    manager: CardManager
    controller: WorkspaceController
  } | null>(null)
  const status = useSyncExternalStore(subscribeStatus, getStatus)
  const ui = useSyncExternalStore(subscribeUi, getUi)

  useEffect(() => {
    if (!hostRef.current) return
    let destroyed = false
    let errorTimer: ReturnType<typeof setTimeout> | null = null
    let uninstallDispatcher: (() => void) | null = null
    let unsubscribeTable: (() => void) | null = null
    let unsubscribeMenu: (() => void) | null = null
    let unsubscribeClose: (() => void) | null = null
    let unsubscribeBlur: (() => void) | null = null
    let unsubscribeManager: (() => void) | null = null

    const showErrorTimed = (msg: string) => {
      setStatus({ error: msg })
      if (errorTimer) clearTimeout(errorTimer)
      errorTimer = setTimeout(() => setStatus({ error: null }), ERROR_CLEAR_MS)
    }
    const onWindowError = (e: ErrorEvent) => {
      // Debug only: full stack into the status line so automation can read
      // it — console output is unreachable inside the webview.
      if (e.error instanceof Error && e.error.stack) {
        showErrorTimed(`uncaught: ${e.message} :: ${e.error.stack.slice(0, 600)}`)
      } else {
        showErrorTimed(`uncaught: ${e.message}`)
      }
    }
    const onUnhandledRejection = (e: PromiseRejectionEvent) =>
      showErrorTimed(
        `rejection: ${e.reason instanceof Error ? e.reason.message : String(e.reason)}`,
      )

    const manager = new CardManager({
      platform,
      showError: showErrorTimed,
      showStatus: showErrorTimed,
      onOpened: (_path, bytes, ms) => {
        logPerf('open', `${bytes}B`, `${ms}ms`)
        setStatus({ openMs: ms, openBytes: bytes })
      },
    })
    managerRef = manager
    manager.attachHost(hostRef.current)

    const controller = new WorkspaceController({
      platform,
      manager,
      showStatus: showErrorTimed,
      fileExtensions: listSupportedExtensions,
    })
    controllerRef = controller
    setShell({ manager, controller })

    // Title strip / status bar follow the focused card's events.
    const pushCardState = () => {
      const card = manager.focused
      if (!card) {
        setStatus({ fileName: null, dirty: false, words: 0 })
        return
      }
      const dirty = card.dirtyCached
      setStatus({
        fileName: card.filePath ? card.title() : null,
        dirty,
        words: card.wordCount,
        mode: card.mode,
      })
      void platform.setDocumentState(card.title(), dirty).catch(() => {})
    }
    unsubscribeManager = manager.onChange(pushCardState)
    setFocusedCardScope('card:markdown')

    registerShellCommands({
      manager: () => manager,
      showError: showErrorTimed,
      openFolder: () => void controller.openFolder(),
      toggleSidebar: () => setUi({ sidebarOpen: !getUi().sidebarOpen }),
    })

    // Commands system init is synchronous (core+module defaults, no IPC) so
    // the editor is created in the first tick. The user keybindings file and
    // the native menu install happen in the background / after first paint.
    uninstallDispatcher = initCommandsSync(() => ({
      editor: manager.focused?.view ?? null,
      card: manager.focused,
    }))

    void (async () => {
      const dev = await platform.devConfig()
      if (destroyed || !hostRef.current) return
      setDebugCommands(dev.debugCommands)
      if (dev.mode) manager.initialMode = dev.mode

      const card = dev.openPath
        ? await manager.open(dev.openPath)
        : await manager.openUntitled(SAMPLE_DOC)
      if (!card) return
      if (dev.workspace) void controller.setRoot(dev.workspace)

      pushCardState()

      // Menu is installed only after first paint; before that, table changes
      // just reconfigure the editor keymap (per-card, inside the module).
      let menuReady = false
      const installMenu = () => {
        void platform.setMenu(buildMenuSpec()).catch((e) => console.warn('[menu]', e))
      }
      unsubscribeTable = subscribeTable(() => {
        if (menuReady) installMenu()
      })
      installMenu()
      menuReady = true

      // Surface uncaught errors in the status bar — without this they die
      // silently in the webview console.
      window.addEventListener('error', onWindowError)
      window.addEventListener('unhandledrejection', onUnhandledRejection)

      unsubscribeMenu = platform.onMenuCommand((id) => {
        // Refuse-with-no-op: a module command that isn't widget-safe acts on
        // CM's selection, which sits at the block boundary while a widget
        // cell is focused — running it would edit the wrong text.
        const cmd = getCommand(id)
        const view = manager.focused?.view
        if (
          cmd &&
          cmd.scope !== 'global' &&
          !cmd.widgetSafe &&
          view &&
          focusedTableCell(view.dom)
        ) {
          return
        }
        if (
          runCommand(
            id,
            { editor: manager.focused?.view ?? null, card: manager.focused },
            activeScopes(),
          )
        )
          cmdLog(id, 'menu')
      })

      unsubscribeClose = platform.onCloseRequested((kind) => {
        void manager.confirmLeave(kind)
      })

      unsubscribeBlur = platform.onWindowBlur(() => manager.focused?.flushRecoveryNow())

      // User keybindings load in the background; when they resolve the table
      // changes and the module reconfigures every live markdown view.
      void loadUserKeybindings()

      // Startup-to-editable: initial doc dispatched and first paint done.
      await nextPaint()
      if (!destroyed) {
        card.focus()
        const ms = Math.round(await platform.startupElapsedMs())
        logPerf('startup-to-editable', `${ms}ms`)
        setStatus({ startupMs: ms })
      }

      // Recovery orphans (ADR 0003 §2.4), same flow as before, recovering
      // into the focused card.
      await manager.recoverOrphans(() => destroyed)

      if (dev.bench && manager.focused) {
        await runTypingBench(manager.focused)
      }
    })()

    return () => {
      destroyed = true
      if (errorTimer) clearTimeout(errorTimer)
      unsubscribeMenu?.()
      unsubscribeClose?.()
      unsubscribeBlur?.()
      window.removeEventListener('error', onWindowError)
      window.removeEventListener('unhandledrejection', onUnhandledRejection)
      unsubscribeTable?.()
      uninstallDispatcher?.()
      unsubscribeManager?.()
      controller.dispose()
      controllerRef = null
      manager.focused?.dispose()
      managerRef = null
    }
  }, [])

  const focusedPath = shell?.manager.focused?.filePath ?? null
  return (
    <div className="wb-app">
      <div className="wb-titlestrip" data-tauri-drag-region>
        <span className="wb-titlestrip-leftspace" />
        <span className="wb-titlestrip-name">
          {status.fileName ?? 'Untitled'}
          {focusedPath && <span className="wb-titlestrip-path"> — {focusedPath}</span>}
          {status.dirty && <span className="wb-titlestrip-edited"> — Edited</span>}
        </span>
      </div>
      <div className="wb-body">
        {shell && <Sidebar controller={shell.controller} manager={shell.manager} />}
        <div className="wb-stage">
          {ui.notice && (
            <div className="wb-noticebar">
              {ui.notice.kind === 'changed' ? (
                <>
                  <span>This file changed on disk.</span>
                  <button onClick={() => void controllerRef?.noticeReload()}>
                    Reload — discard my changes
                  </button>
                  <button onClick={() => controllerRef?.noticeKeepMine()}>Keep mine</button>
                </>
              ) : (
                <>
                  <span>This file was deleted on disk. Saving will recreate it.</span>
                  <button onClick={() => controllerRef?.noticeDismiss()}>Dismiss</button>
                </>
              )}
            </div>
          )}
          <div className="wb-editor-scroll">
            <div className="wb-editor-column" ref={hostRef} />
          </div>
        </div>
      </div>
      <div className="wb-statusbar">
        <span>{status.mode === 'hybrid' ? 'Hybrid' : 'Source'}</span>
        <span>{status.words} words</span>
        {status.kbWarnings > 0 && (
          <span className="wb-error" title={status.kbWarningText ?? undefined}>
            Keybindings: {status.kbWarnings} warning{status.kbWarnings === 1 ? '' : 's'}
          </span>
        )}
        {status.error && <span className="wb-error">{status.error}</span>}
        <span className="spacer" />
        {status.cmdLog && <span className="wb-perf">{status.cmdLog}</span>}
        {status.bench && <span className="wb-perf">{status.bench}</span>}
        {status.openMs !== null && (
          <span className="wb-perf">
            open {status.openBytes}B {status.openMs}ms
          </span>
        )}
        {status.startupMs !== null && (
          <span className="wb-perf">startup-to-editable {status.startupMs}ms</span>
        )}
      </div>
    </div>
  )
}
