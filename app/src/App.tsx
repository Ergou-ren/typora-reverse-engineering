import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { EditorView } from '@codemirror/view'
import { Text } from '@codemirror/state'
import { createMarkdownEditor, toggleMode, type EditorMode } from './modules/markdown/editor'
import { countWords } from './modules/markdown/wordcount'
import { platform } from './platform'
import { browserPlatform, SAMPLE_DOC } from './platform/browser'
import { getStatus, setStatus, subscribeStatus } from './store'
import { nextPaint, logPerf } from './perf'

function baseName(path: string): string {
  return path.split('/').pop() ?? path
}

const IDLE_DEBOUNCE_MS = 300
const ERROR_CLEAR_MS = 5000

export default function App() {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const modeRef = useRef<EditorMode>('hybrid')
  const fileRef = useRef<string | null>(null)
  const savedDocRef = useRef<Text>(Text.empty)
  const status = useSyncExternalStore(subscribeStatus, getStatus)

  useEffect(() => {
    if (!hostRef.current) return
    let destroyed = false
    let view: EditorView | null = null
    let errorTimer: ReturnType<typeof setTimeout> | null = null
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    let keyListener: ((e: KeyboardEvent) => void) | null = null

    const showError = (msg: string) => {
      setStatus({ error: msg })
      if (errorTimer) clearTimeout(errorTimer)
      errorTimer = setTimeout(() => setStatus({ error: null }), ERROR_CLEAR_MS)
    }

    // Trailing debounce: runs after typing pauses. Reads the *current* doc.
    const scheduleIdleWork = () => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        idleTimer = null
        const v = viewRef.current
        if (!v) return
        const dirty = !v.state.doc.eq(savedDocRef.current)
        const words = countWords(v.state.doc)
        setStatus({ dirty, words })
      }, IDLE_DEBOUNCE_MS)
    }

    const onDocChanged = () => {
      // Cheap path only: never stringify the document here.
      setStatus({ dirty: true })
      scheduleIdleWork()
    }

    const onToggleMode = () => {
      if (!viewRef.current) return
      modeRef.current = toggleMode(viewRef.current, modeRef.current)
      setStatus({ mode: modeRef.current })
    }

    void (async () => {
      const dev = await platform.devConfig()
      if (destroyed || !hostRef.current) return
      if (dev.mode) modeRef.current = dev.mode

      view = createMarkdownEditor({
        parent: hostRef.current,
        doc: '',
        initialMode: modeRef.current,
        onToggleMode,
        onDocChanged,
      })
      viewRef.current = view
      setStatus({ mode: modeRef.current })

      const setDocument = (text: string, path: string | null) => {
        if (!view) return
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: text },
        })
        savedDocRef.current = view.state.doc
        fileRef.current = path
        setStatus({
          dirty: false,
          fileName: path ? baseName(path) : null,
        })
        scheduleIdleWork()
      }

      const openPath = async (path: string) => {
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
          showError(`Open failed: ${e instanceof Error ? e.message : String(e)}`)
        }
      }

      const openDialog = async () => {
        try {
          const path = await platform.openMarkdownDialog()
          if (path) await openPath(path)
        } catch (e) {
          showError(`Open failed: ${e instanceof Error ? e.message : String(e)}`)
        }
      }

      const save = async () => {
        if (!view) return
        let path = fileRef.current
        if (!path) {
          try {
            path = await platform.saveMarkdownDialog('untitled.md')
          } catch (e) {
            showError(`Save failed: ${e instanceof Error ? e.message : String(e)}`)
            return
          }
          if (!path) return
        }
        try {
          const text = view.state.doc.toString()
          await platform.writeTextFile(path, text)
          fileRef.current = path
          savedDocRef.current = view.state.doc
          setStatus({ dirty: false, fileName: baseName(path) })
        } catch (e) {
          showError(`Save failed: ${e instanceof Error ? e.message : String(e)}`)
        }
      }

      keyListener = (e: KeyboardEvent) => {
        if (!(e.metaKey || e.ctrlKey)) return
        if (e.key === 'o') {
          e.preventDefault()
          void openDialog()
        } else if (e.key === 's') {
          e.preventDefault()
          void save()
        }
      }
      window.addEventListener('keydown', keyListener)

      // Initial document: dev override path, else the sample doc.
      if (dev.openPath) {
        await openPath(dev.openPath)
      } else {
        setDocument(SAMPLE_DOC, null)
      }

      // Startup-to-editable: initial doc dispatched and first paint done.
      await nextPaint()
      if (!destroyed) {
        view?.focus()
        const ms = Math.round(await platform.startupElapsedMs())
        logPerf('startup-to-editable', `${ms}ms`)
        setStatus({ startupMs: ms })
      }

      // Typing benchmark: 200 single-char inserts, one per frame, measuring
      // only the synchronous dispatch duration.
      if (dev.bench && view) {
        const v = view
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
      if (keyListener) window.removeEventListener('keydown', keyListener)
      view?.destroy()
      viewRef.current = null
    }
  }, [])

  return (
    <div className="wb-app">
      <div className="wb-titlestrip" data-tauri-drag-region />
      <div className="wb-editor-scroll">
        <div className="wb-editor-column" ref={hostRef} />
      </div>
      <div className="wb-statusbar">
        <span>{status.mode === 'hybrid' ? 'Hybrid' : 'Source'}</span>
        <span>
          {status.fileName ?? (platform === browserPlatform ? 'sample (in-memory)' : 'untitled')}
          {status.dirty && <span className="wb-dirty-dot"> ●</span>}
        </span>
        <span>{status.words} words</span>
        {status.error && <span className="wb-error">{status.error}</span>}
        <span className="spacer" />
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
