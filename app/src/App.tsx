import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { EditorView } from '@codemirror/view'
import { Text } from '@codemirror/state'
import {
  createMarkdownEditor,
  toggleMode,
  reconfigureKeymap,
  type EditorMode,
} from './modules/markdown/editor'
import { markdownCommands } from './modules/markdown/commands'
import { countWords } from './modules/markdown/wordcount'
import { setDocPath } from './modules/markdown/docState'
import { decideLeave, type LeaveAction } from './lifecycle'
import { platform } from './platform'
import { SAMPLE_DOC } from './platform/browser'
import { getStatus, setStatus, subscribeStatus } from './store'
import { nextPaint, logPerf } from './perf'
import {
  initCommandsSync,
  loadUserKeybindings,
  setDebugCommands,
  registerCommand,
  registerModule,
  runCommand,
  activeScopes,
  currentTable,
  subscribeTable,
  reloadKeybindings,
  currentKeybindingsPath,
  cmdLog,
} from './commands'
import { buildMenuSpec } from './menu'

function baseName(path: string): string {
  return path.split('/').pop() ?? path
}

const IDLE_DEBOUNCE_MS = 300
const ERROR_CLEAR_MS = 5000

// v0.1 is a single-window single-editor app: the controller state lives at
// module scope so commands registered once can reach it.
interface Controller {
  view: EditorView | null
  mode: EditorMode
  filePath: string | null
  savedDoc: Text
  showError: (msg: string) => void
  scheduleIdleWork: () => void
}
const ctl: Controller = {
  view: null,
  mode: 'hybrid',
  filePath: null,
  savedDoc: Text.empty,
  showError: (msg) => console.error(msg),
  scheduleIdleWork: () => {},
}

function docTitle(): string {
  return ctl.filePath ? baseName(ctl.filePath) : 'Untitled'
}

function pushDocumentState(dirtyOverride?: boolean): void {
  const edited = dirtyOverride ?? statusDirtyFlag()
  setStatus({ fileName: ctl.filePath ? baseName(ctl.filePath) : null, dirty: edited })
  void platform.setDocumentState(docTitle(), edited).catch(() => {})
}

function statusDirtyFlag(): boolean {
  const view = ctl.view
  if (!view) return false
  return !view.state.doc.eq(ctl.savedDoc)
}

function setDocument(text: string, path: string | null): void {
  const view = ctl.view
  if (!view) return
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text },
    effects: setDocPath.of(path),
  })
  ctl.savedDoc = view.state.doc
  ctl.filePath = path
  pushDocumentState(false)
  ctl.scheduleIdleWork()
}

async function openPath(path: string): Promise<void> {
  const t0 = performance.now()
  try {
    const text = await platform.readTextFile(path)
    setDocument(text, path)
    const bytes = new Blob([text]).size
    await nextPaint()
    const ms = Math.round(performance.now() - t0)
    logPerf('open', `${bytes}B`, `${ms}ms`)
    setStatus({ openMs: ms, openBytes: bytes })
  } catch (e) {
    ctl.showError(`Open failed: ${e instanceof Error ? e.message : String(e)}`)
  }
}

async function openDialog(): Promise<void> {
  try {
    const path = await platform.openMarkdownDialog()
    if (path) await openPath(path)
  } catch (e) {
    ctl.showError(`Open failed: ${e instanceof Error ? e.message : String(e)}`)
  }
}

async function saveTo(path: string): Promise<boolean> {
  const view = ctl.view
  if (!view) return false
  try {
    const text = view.state.doc.toString()
    await platform.writeTextFile(path, text)
    const isNewPath = ctl.filePath !== path
    ctl.filePath = path
    ctl.savedDoc = view.state.doc
    if (isNewPath) view.dispatch({ effects: setDocPath.of(path) })
    pushDocumentState(false)
    // Editing the keybindings file itself: reload on save.
    if (path === currentKeybindingsPath()) void reloadKeybindings()
    return true
  } catch (e) {
    ctl.showError(`Save failed: ${e instanceof Error ? e.message : String(e)}`)
    return false
  }
}

async function save(): Promise<boolean> {
  if (!ctl.filePath) {
    return saveAs()
  }
  return saveTo(ctl.filePath)
}

async function saveAs(): Promise<boolean> {
  let path: string | null = null
  try {
    path = await platform.saveMarkdownDialog(ctl.filePath ? baseName(ctl.filePath) : 'untitled.md')
  } catch (e) {
    ctl.showError(`Save failed: ${e instanceof Error ? e.message : String(e)}`)
    return false
  }
  if (path) return saveTo(path)
  return false
}

function onToggleMode(): void {
  if (!ctl.view) return
  ctl.mode = toggleMode(ctl.view, ctl.mode)
  setStatus({ mode: ctl.mode })
}

// ---- close / quit protection ----

let leaveInProgress = false

async function confirmLeave(kind: 'close' | 'quit'): Promise<void> {
  if (leaveInProgress) return // re-entrancy guard: dialog already open
  const view = ctl.view
  if (!view) {
    await platform.finishLeave(kind)
    return
  }
  // Compute dirty fresh — do not rely on the debounced flag.
  const dirty = !view.state.doc.eq(ctl.savedDoc)
  if (!dirty) {
    await platform.finishLeave(kind)
    return
  }
  leaveInProgress = true
  try {
    const choice = await platform.confirmUnsaved(docTitle())
    let action: LeaveAction = decideLeave(dirty, choice, null)
    if (action === 'save-then-leave') {
      const saved = await save()
      action = decideLeave(dirty, choice, saved)
    }
    if (action === 'leave') await platform.finishLeave(kind)
    // 'abort': window stays open
  } catch (e) {
    ctl.showError(`Close: ${e instanceof Error ? e.message : String(e)}`)
  } finally {
    leaveInProgress = false
  }
}

// ---- command registrations (once per module load) ----

registerCommand({
  id: 'file.open',
  title: 'Open',
  scope: 'global',
  run: () => {
    void openDialog()
    return true
  },
})
registerCommand({
  id: 'file.save',
  title: 'Save',
  scope: 'global',
  run: () => {
    void save()
    return true
  },
})
registerCommand({
  id: 'file.saveAs',
  title: 'Save As',
  scope: 'global',
  run: () => {
    void saveAs()
    return true
  },
})
registerCommand({
  id: 'keybindings.openFile',
  title: 'Open Keybindings File',
  scope: 'global',
  run: () => {
    void (async () => {
      try {
        const path = await platform.openKeybindingsFile()
        await openPath(path)
      } catch (e) {
        ctl.showError(`Keybindings: ${e instanceof Error ? e.message : String(e)}`)
      }
    })()
    return true
  },
})
registerCommand({
  id: 'keybindings.reload',
  title: 'Reload Keybindings',
  scope: 'global',
  run: () => {
    void reloadKeybindings()
    return true
  },
})

registerCommand({
  id: 'window.close',
  title: 'Close Window',
  scope: 'global',
  run: () => {
    void confirmLeave('close')
    return true
  },
})
registerCommand({
  id: 'app.quit',
  title: 'Quit Workbench',
  scope: 'global',
  run: () => {
    void confirmLeave('quit')
    return true
  },
})

const md = markdownCommands({ getMode: () => ctl.mode, onToggleMode })
registerModule(md.commands, md.bindings)

export default function App() {
  const hostRef = useRef<HTMLDivElement>(null)
  const status = useSyncExternalStore(subscribeStatus, getStatus)

  useEffect(() => {
    if (!hostRef.current) return
    let destroyed = false
    let errorTimer: ReturnType<typeof setTimeout> | null = null
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    let uninstallDispatcher: (() => void) | null = null
    let unsubscribeTable: (() => void) | null = null
    let unsubscribeMenu: (() => void) | null = null
    let unsubscribeClose: (() => void) | null = null

    ctl.showError = (msg: string) => {
      setStatus({ error: msg })
      if (errorTimer) clearTimeout(errorTimer)
      errorTimer = setTimeout(() => setStatus({ error: null }), ERROR_CLEAR_MS)
    }

    ctl.scheduleIdleWork = () => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        idleTimer = null
        const v = ctl.view
        if (!v) return
        const dirty = !v.state.doc.eq(ctl.savedDoc)
        const words = countWords(v.state.doc)
        setStatus({ dirty, words })
        void platform.setDocumentState(docTitle(), dirty).catch(() => {})
      }, IDLE_DEBOUNCE_MS)
    }

    const onDocChanged = () => {
      // Cheap path only: never stringify the document here.
      setStatus({ dirty: true })
      void platform.setDocumentState(docTitle(), true).catch(() => {})
      ctl.scheduleIdleWork()
    }

    // Commands system init is synchronous (core+module defaults, no IPC) so
    // the editor is created in the first tick. The user keybindings file and
    // the native menu install happen in the background / after first paint.
    uninstallDispatcher = initCommandsSync(() => ({ editor: ctl.view }))

    void (async () => {
      const dev = await platform.devConfig()
      if (destroyed || !hostRef.current) return
      if (dev.mode) ctl.mode = dev.mode
      setDebugCommands(dev.debugCommands)

      const view = createMarkdownEditor({
        parent: hostRef.current,
        doc: '',
        initialMode: ctl.mode,
        initialTable: currentTable(),
        onDocChanged,
      })
      ctl.view = view
      setStatus({ mode: ctl.mode })

      // Menu is installed only after first paint; before that, table changes
      // just reconfigure the editor keymap.
      let menuReady = false
      const installMenu = () => {
        void platform.setMenu(buildMenuSpec()).catch((e) => console.warn('[menu]', e))
      }
      const rebuild = () => {
        reconfigureKeymap(view, currentTable())
        if (menuReady) installMenu()
      }
      unsubscribeTable = subscribeTable(rebuild)
      rebuild()

      unsubscribeMenu = platform.onMenuCommand((id) => {
        if (runCommand(id, { editor: ctl.view }, activeScopes())) cmdLog(id, 'menu')
      })

      unsubscribeClose = platform.onCloseRequested((kind) => {
        void confirmLeave(kind)
      })

      // User keybindings load in the background; when they resolve the table
      // changes and rebuild() reconfigures keymap + menu.
      void loadUserKeybindings()

      if (dev.openPath) {
        await openPath(dev.openPath)
      } else {
        setDocument(SAMPLE_DOC, null)
      }

      // Startup-to-editable: initial doc dispatched and first paint done.
      await nextPaint()
      if (!destroyed) {
        view.focus()
        const ms = Math.round(await platform.startupElapsedMs())
        logPerf('startup-to-editable', `${ms}ms`)
        setStatus({ startupMs: ms })
        menuReady = true
        installMenu()
      }

      // Typing benchmark: 200 single-char inserts, one per frame, measuring
      // only the synchronous dispatch duration.
      if (dev.bench && ctl.view) {
        const v = ctl.view
        const mid = Math.floor(v.state.doc.length / 2)
        v.dispatch({ selection: { anchor: mid } })
        const times: number[] = []
        let i = 0
        await new Promise<void>((resolve) => {
          const step = () => {
            if (i >= 200) {
              resolve()
              return
            }
            const pos = v.state.selection.main.head
            const t0 = performance.now()
            v.dispatch({ changes: { from: pos, insert: 'x' } })
            times.push(performance.now() - t0)
            i++
            requestAnimationFrame(step)
          }
          requestAnimationFrame(step)
        })
        times.sort((a, b) => a - b)
        const p50 = times[Math.floor(times.length * 0.5)].toFixed(1)
        const p95 = times[Math.floor(times.length * 0.95)].toFixed(1)
        const max = times[times.length - 1].toFixed(1)
        logPerf('typing', `p50 ${p50}ms`, `p95 ${p95}ms`, `max ${max}ms`)
        setStatus({ bench: `typing p50 ${p50} p95 ${p95} max ${max}ms` })
      }
    })()

    return () => {
      destroyed = true
      if (errorTimer) clearTimeout(errorTimer)
      if (idleTimer) clearTimeout(idleTimer)
      unsubscribeMenu?.()
      unsubscribeClose?.()
      unsubscribeTable?.()
      uninstallDispatcher?.()
      ctl.view?.destroy()
      ctl.view = null
    }
  }, [])

  return (
    <div className="wb-app">
      <div className="wb-titlestrip" data-tauri-drag-region>
        <span className="wb-titlestrip-name">
          {status.fileName ?? 'Untitled'}
          {status.dirty && <span className="wb-titlestrip-edited"> — Edited</span>}
        </span>
      </div>
      <div className="wb-editor-scroll">
        <div className="wb-editor-column" ref={hostRef} />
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
