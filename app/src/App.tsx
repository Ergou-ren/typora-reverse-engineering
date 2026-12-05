import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { EditorView } from '@codemirror/view'
import { Transaction, Text } from '@codemirror/state'
import { history } from '@codemirror/commands'
import {
  createMarkdownEditor,
  toggleMode,
  reconfigureKeymap,
  historyCompartment,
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
import { getCommand } from './commands/registry'
import { focusedTableCell } from './modules/markdown/blocks/table'
import { buildMenuSpec } from './menu'
import { createRecoveryScheduler } from './modules/recovery/scheduler'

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

// ---- recovery (ADR 0003) ----
// Snapshot operations are serialized through one promise chain so session
// end/begin and flushes can never interleave. Failures are logged, never
// fatal: recovery is a best-effort safety net.
let recSessionId: string | null = null
let recSnapshotExists = false
let recLastSnapshot: Text | null = null
let recChain: Promise<unknown> = Promise.resolve()

function recEnqueue(op: () => Promise<unknown>): void {
  recChain = recChain
    .then(op)
    .catch((e) => console.warn('[recovery]', e instanceof Error ? e.message : e))
}

function recBeginSessionCycle(): void {
  recSnapshotExists = false
  recLastSnapshot = null
  recEnqueue(async () => {
    // Read and clear the id inside the serialized chain: sessions begun by
    // an earlier enqueue are invisible outside it, and capturing early
    // would leak them.
    const oldId = recSessionId
    recSessionId = null
    if (oldId) await platform.endRecoverySession(oldId)
    recSessionId = await platform.beginRecoverySession()
  })
}

function recMarkClean(): void {
  recSnapshotExists = false
  recLastSnapshot = null
}

async function flushRecovery(): Promise<void> {
  const view = ctl.view
  const id = recSessionId
  if (!view || !id) return
  const doc = view.state.doc
  if (doc.eq(ctl.savedDoc)) {
    // Clean again (saved, or undone back to the saved version).
    if (recSnapshotExists) {
      recMarkClean()
      await platform.deleteRecovery(id)
    }
    return
  }
  // Text object identity / structural equality: nothing new to snapshot.
  if (recLastSnapshot !== null && (recLastSnapshot === doc || recLastSnapshot.eq(doc))) return
  const text = doc.toString()
  await platform.writeRecovery(id, text, ctl.filePath)
  recLastSnapshot = doc
  recSnapshotExists = true
}

// Reassigned inside the component effect once the scheduler exists.
let recSchedulerReset: () => void = () => {}

async function recEndSessionForLeave(): Promise<void> {
  recEnqueue(async () => {
    const id = recSessionId
    if (id) await platform.endRecoverySession(id)
  })
  // The process is about to die: wait for the chain so the files are gone.
  await recChain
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

function setDocument(text: string, path: string | null, savedText?: string): void {
  const view = ctl.view
  if (!view) return
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text },
    // Document loads and recovery restores are not undoable — undoing the
    // load itself would blank the editor underneath the user.
    annotations: Transaction.addToHistory.of(false),
    // The history still holds the PREVIOUS document's edits; drop them by
    // resetting the history extension (reconfigured back below), otherwise
    // undo would apply stale changes mapped onto the new document.
    effects: [setDocPath.of(path), historyCompartment.reconfigure([])],
  })
  view.dispatch({ effects: historyCompartment.reconfigure(history()) })
  // A recovered document is dirty by construction: its "saved" version is
  // whatever is on disk right now, not the snapshot text.
  ctl.savedDoc = savedText !== undefined ? view.state.toText(savedText) : view.state.doc
  ctl.filePath = path
  pushDocumentState(savedText !== undefined ? undefined : false)
  ctl.scheduleIdleWork()
  // New document, new session: the old document is clean at this point or
  // the user just chose what to do with it.
  recBeginSessionCycle()
  recSchedulerReset()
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
    // Unconditional: a snapshot write may still be in flight (the flag is
    // set only when it completes) — the delete must land after it in the
    // chain, and delete is a no-op when no files exist.
    recEnqueue(async () => {
      recMarkClean()
      const id = recSessionId
      if (id) await platform.deleteRecovery(id)
    })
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
    await recEndSessionForLeave()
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
    if (action === 'leave') {
      // Covers both "Don't Save" and a successful save-then-leave: either
      // way nothing remains to recover.
      await recEndSessionForLeave()
      await platform.finishLeave(kind)
    }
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
// Export commands lazy-import the whole export pipeline (katex, language
// packs, mermaid) on first use so startup cost is unaffected.
function registerExportCommand(id: string, title: string, mode: 'html' | 'embedded' | 'pdf'): void {
  registerCommand({
    id,
    title,
    scope: 'global',
    run: () => {
      void (async () => {
        const view = ctl.view
        if (!view) return
        try {
          if (mode === 'pdf') {
            const { printPdf } = await import('./modules/export/exportPrint')
            await printPdf(view, ctl.filePath)
          } else {
            const { exportToHtml } = await import('./modules/export/exportRun')
            const outcome = await exportToHtml(view, ctl.filePath, mode)
            if (outcome.ok && outcome.message) ctl.showError(outcome.message)
          }
        } catch (e) {
          ctl.showError(`Export: ${e instanceof Error ? e.message : String(e)}`)
        }
      })()
      return true
    },
  })
}
registerExportCommand('file.exportHtml', 'Export as HTML…', 'html')
registerExportCommand('file.exportHtmlEmbedded', 'Export as HTML with Embedded Images…', 'embedded')
registerExportCommand('file.exportPdf', 'Export as PDF…', 'pdf')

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
    let unsubscribeBlur: (() => void) | null = null
    const onWindowError = (e: ErrorEvent) => {
      ctl.showError(`uncaught: ${e.message}`)
      // Stack frames go to the server log via stderr in debug builds — the
      // status bar only has room for the message.
      if (e.error instanceof Error && e.error.stack) {
        // Debug only: full stack into the status line so automation can read
        // it — console output is unreachable inside the webview.
        ctl.showError(`uncaught: ${e.message} :: ${e.error.stack.slice(0, 600)}`)
      }
    }
    const onUnhandledRejection = (e: PromiseRejectionEvent) =>
      ctl.showError(`rejection: ${e.reason instanceof Error ? e.reason.message : String(e.reason)}`)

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

    const scheduler = createRecoveryScheduler({
      now: () => performance.now(),
      setTimer: (cb, ms) => setTimeout(cb, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      flush: () => recEnqueue(flushRecovery),
    })
    recSchedulerReset = () => scheduler.reset()
    unsubscribeBlur = platform.onWindowBlur(() => scheduler.flushNow())

    const onDocChanged = () => {
      // Cheap path only: never stringify the document here.
      setStatus({ dirty: true })
      void platform.setDocumentState(docTitle(), true).catch(() => {})
      ctl.scheduleIdleWork()
      scheduler.noteChange()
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
        imageImport: {
          // Untitled documents must be saved first — the save anchors the
          // assets/ folder location. Cancel ⇒ null ⇒ nothing inserted.
          ensureDocPath: async () => {
            if (ctl.filePath) return ctl.filePath
            const ok = await saveAs()
            return ok ? ctl.filePath : null
          },
          importImage: (docPath, bytes, fileName, mime) =>
            platform.importImage(docPath, bytes, fileName, mime),
          showError: (msg) => ctl.showError(msg),
          showStatus: (msg) => ctl.showError(msg),
        },
      })
      ctl.view = view
      setStatus({ mode: ctl.mode })
      recBeginSessionCycle()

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

      // Surface uncaught errors in the status bar — without this they die
      // silently in the webview console.
      window.addEventListener('error', onWindowError)
      window.addEventListener('unhandledrejection', onUnhandledRejection)

      unsubscribeMenu = platform.onMenuCommand((id) => {
        // Refuse-with-no-op: a module command that isn't widget-safe acts on
        // CM's selection, which sits at the block boundary while a widget
        // cell is focused — running it would edit the wrong text.
        const cmd = getCommand(id)
        if (
          cmd &&
          cmd.scope !== 'global' &&
          !cmd.widgetSafe &&
          ctl.view &&
          focusedTableCell(ctl.view.dom)
        ) {
          return
        }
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

      // Orphaned snapshots (ADR 0003 §2.4): ask newest-first; recovering one
      // stops the loop, the rest wait for the next launch.
      try {
        const orphans = await platform.listOrphanedRecovery()
        for (const orphan of orphans) {
          if (destroyed) break
          if (orphan.id === recSessionId) continue // never our own live session
          const when = new Date(orphan.savedAt).toLocaleString()
          const choice = await platform.confirmRecovery(orphan.title, when, orphan.diskChanged)
          if (choice === 'recover') {
            const snap = await platform.readRecovery(orphan.id)
            let diskText = ''
            if (snap.path) {
              try {
                diskText = await platform.readTextFile(snap.path)
              } catch {
                diskText = '' // missing or unreadable: everything is "unsaved"
              }
            }
            setDocument(snap.text, snap.path, diskText)
            // Crash-safety ordering: snapshot under the NEW session first,
            // then retire the orphan.
            recEnqueue(async () => {
              const id = recSessionId
              if (id) {
                await platform.writeRecovery(id, snap.text, snap.path)
                recSnapshotExists = true
                recLastSnapshot = ctl.view?.state.doc ?? null
              }
              await platform.endRecoverySession(orphan.id)
            })
            break
          }
          if (choice === 'discard') {
            recEnqueue(() => platform.endRecoverySession(orphan.id))
          }
          // 'later': keep the files, ask again next launch — continue either way.
        }
      } catch (e) {
        console.warn('[recovery] startup scan', e instanceof Error ? e.message : e)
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
        // Snapshot main-thread cost (ADR 0003 §2.7): stringifying the
        // document plus the invoke round-trip of one real recovery write.
        const s0 = performance.now()
        const snapText = v.state.doc.toString()
        const s1 = performance.now()
        const sid = recSessionId
        let sendMs = '0'
        let rtMs = '0'
        if (sid) {
          // The synchronous part of the invoke call (encode + serialize +
          // send) is what blocks the main thread; the promise resolution
          // waits on the Rust-side disk write, which is off-thread.
          const w0 = performance.now()
          const writePromise = platform.writeRecovery(sid, snapText, ctl.filePath)
          sendMs = (performance.now() - w0).toFixed(1)
          await writePromise
          rtMs = (performance.now() - w0).toFixed(1)
          await platform.deleteRecovery(sid)
          recSnapshotExists = false
          recLastSnapshot = null
        }
        const strMs = (s1 - s0).toFixed(1)
        const mainMs = (s1 - s0 + parseFloat(sendMs)).toFixed(1)
        logPerf(
          'recovery-snapshot',
          `main-thread ${mainMs}ms`,
          `(toString ${strMs} + send ${sendMs})`,
          `roundtrip ${rtMs}ms`,
        )
        setStatus({
          bench: `typing p50 ${p50} p95 ${p95} max ${max}ms · snap main ${mainMs} (str ${strMs} + send ${sendMs}) rt ${rtMs}ms`,
        })
      }
    })()

    return () => {
      destroyed = true
      if (errorTimer) clearTimeout(errorTimer)
      if (idleTimer) clearTimeout(idleTimer)
      unsubscribeMenu?.()
      unsubscribeClose?.()
      unsubscribeBlur?.()
      window.removeEventListener('error', onWindowError)
      window.removeEventListener('unhandledrejection', onUnhandledRejection)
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
