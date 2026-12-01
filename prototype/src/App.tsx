import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { HybridEditor, type HybridEditorHandle } from './HybridEditor'
import { SourceEditor } from './SourceEditor'
import './App.css'

const SAMPLE_MARKDOWN = `# P0 structured Markdown prototype

This prototype tests the core architecture derived from the reverse-engineering matrix: a **structured document tree** with separate *hybrid* and *source* projections.

## Editing probes

- Type a list item and press Enter.
- Select text and use the floating toolbar.
- Toggle source mode with Cmd/Ctrl+E.

> Hybrid mode is not a Markdown textarea plus preview. It is a structured editing surface.

| Capability | P0 status |
| ---------- | --------- |
| Hybrid tree editing | enabled |
| Source projection | enabled |
| Open/save loop | enabled in Chromium |

\`\`\`ts
interface DocumentProjection {
  canonical: 'structured-tree'
  source: 'markdown-text'
}
\`\`\`
`

type Mode = 'hybrid' | 'source'

type FileHandleLike = {
  name?: string
  createWritable: () => Promise<{
    write: (data: string) => Promise<void>
    close: () => Promise<void>
  }>
}

function countWords(markdown: string) {
  const plain = markdown.replace(/[`*_#>|[\]()-]/g, ' ')
  return plain.split(/\s+/).filter(Boolean).length
}

function summarizeModel(model: unknown) {
  const counts = new Map<string, number>()
  let nodes = 0

  const walk = (value: unknown) => {
    if (!value || typeof value !== 'object') return
    const objectValue = value as { type?: string; content?: unknown[] }
    if (typeof objectValue.type === 'string') {
      nodes += 1
      counts.set(objectValue.type, (counts.get(objectValue.type) ?? 0) + 1)
    }
    objectValue.content?.forEach(walk)
  }

  walk(model)
  return { nodes, counts: Array.from(counts.entries()).sort((a, b) => b[1] - a[1]) }
}

function downloadText(name: string, text: string) {
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
  URL.revokeObjectURL(url)
}

export default function App() {
  const [mode, setMode] = useState<Mode>('hybrid')
  const [canonicalMarkdown, setCanonicalMarkdown] = useState(SAMPLE_MARKDOWN)
  const [savedMarkdown, setSavedMarkdown] = useState(SAMPLE_MARKDOWN)
  const [fileName, setFileName] = useState('untitled.md')
  const [fileHandle, setFileHandle] = useState<FileHandleLike | null>(null)
  const [documentKey, setDocumentKey] = useState(0)
  const [modelJson, setModelJson] = useState<unknown>(null)
  const [status, setStatus] = useState('ready')

  const hybridRef = useRef<HybridEditorHandle | null>(null)
  const fallbackOpenRef = useRef<HTMLInputElement | null>(null)

  const dirty = canonicalMarkdown !== savedMarkdown
  const modelSummary = useMemo(() => summarizeModel(modelJson), [modelJson])

  const refreshModel = useCallback(() => {
    setModelJson(hybridRef.current?.getDocumentJson() ?? null)
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(refreshModel, 500)
    return () => window.clearTimeout(timer)
  }, [documentKey, mode, refreshModel])

  const flushHybrid = useCallback(() => {
    if (mode !== 'hybrid') return canonicalMarkdown
    const markdown = hybridRef.current?.getMarkdown() ?? canonicalMarkdown
    if (markdown !== canonicalMarkdown) setCanonicalMarkdown(markdown)
    return markdown
  }, [canonicalMarkdown, mode])

  const loadDocument = useCallback((name: string, markdown: string, handle: FileHandleLike | null) => {
    setFileName(name)
    setFileHandle(handle)
    setCanonicalMarkdown(markdown)
    setSavedMarkdown(markdown)
    setModelJson(null)
    setDocumentKey((key) => key + 1)
    setStatus(`opened ${name}`)
  }, [])

  const openDocument = useCallback(async () => {
    const pickerWindow = window as Window & {
      showOpenFilePicker?: (options: unknown) => Promise<Array<FileHandleLike & { getFile: () => Promise<File> }>>
    }

    try {
      if (pickerWindow.showOpenFilePicker) {
        const [handle] = await pickerWindow.showOpenFilePicker({
          types: [
            {
              description: 'Markdown',
              accept: { 'text/markdown': ['.md', '.markdown', '.txt'] },
            },
          ],
          multiple: false,
        })
        const file = await handle.getFile()
        loadDocument(file.name, await file.text(), handle)
        return
      }

      fallbackOpenRef.current?.click()
    } catch (error) {
      if ((error as DOMException).name !== 'AbortError') {
        setStatus(`open failed: ${(error as Error).message}`)
      }
    }
  }, [loadDocument])

  const saveDocument = useCallback(async () => {
    const markdown = flushHybrid()

    try {
      let handle = fileHandle
      const pickerWindow = window as Window & {
        showSaveFilePicker?: (options: unknown) => Promise<FileHandleLike>
      }

      if (!handle && pickerWindow.showSaveFilePicker) {
        try {
          handle = await pickerWindow.showSaveFilePicker({
            suggestedName: fileName,
            types: [
              {
                description: 'Markdown',
                accept: { 'text/markdown': ['.md'] },
              },
            ],
          })
        } catch (error) {
          if ((error as DOMException).name === 'AbortError') return
          throw error
        }
      }

      if (!handle) {
        downloadText(fileName, markdown)
        setCanonicalMarkdown(markdown)
        setSavedMarkdown(markdown)
        setStatus('downloaded copy; browser cannot write back without File System Access')
        return
      }

      const writable = await handle.createWritable()
      await writable.write(markdown)
      await writable.close()

      const finalName = handle.name ?? fileName
      setFileHandle(handle)
      setFileName(finalName)
      setCanonicalMarkdown(markdown)
      setSavedMarkdown(markdown)
      setStatus(`saved ${finalName}`)
    } catch (error) {
      setStatus(`save failed: ${(error as Error).message}`)
    }
  }, [fileHandle, fileName, flushHybrid])

  const toggleMode = useCallback(() => {
    if (mode === 'hybrid') {
      const markdown = hybridRef.current?.getMarkdown() ?? canonicalMarkdown
      setCanonicalMarkdown(markdown)
      setMode('source')
      setStatus('source projection; undo is local to CodeMirror')
      return
    }

    hybridRef.current?.replaceMarkdown(canonicalMarkdown)
    setMode('hybrid')
    setStatus('hybrid projection; source edit committed as one replace transaction')
    window.setTimeout(() => {
      hybridRef.current?.focus()
      refreshModel()
    }, 0)
  }, [canonicalMarkdown, mode, refreshModel])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const command = event.metaKey || event.ctrlKey
      if (command && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void saveDocument()
      }
      if (command && event.key.toLowerCase() === 'e') {
        event.preventDefault()
        toggleMode()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [saveDocument, toggleMode])

  const onFallbackOpen = useCallback(
    async (file: File | undefined) => {
      if (!file) return
      loadDocument(file.name, await file.text(), null)
    },
    [loadDocument],
  )

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="window-title">
          <span className={dirty ? 'dirty-dot dirty' : 'dirty-dot'} aria-label={dirty ? 'unsaved changes' : 'saved'} />
          <strong>{fileName}</strong>
          <span className="mode-label">{mode === 'hybrid' ? 'Hybrid' : 'Source'}</span>
        </div>
        <div className="actions">
          <button type="button" onClick={() => void openDocument()}>Open</button>
          <button type="button" onClick={() => void saveDocument()}>Save</button>
          <button type="button" className="primary" onClick={toggleMode}>
            {mode === 'hybrid' ? 'Source Mode' : 'Hybrid Mode'}
          </button>
        </div>
      </header>

      <main className="workspace">
        <section className="editor-column">
          <div className={mode === 'hybrid' ? 'projection visible' : 'projection hidden'}>
            <HybridEditor
              key={`hybrid-${documentKey}`}
              ref={hybridRef}
              initialMarkdown={canonicalMarkdown}
              onMarkdownChange={(markdown) => {
                setCanonicalMarkdown(markdown)
                setStatus('hybrid document transaction')
              }}
              onDocumentChange={(json) => setModelJson(json)}
            />
          </div>

          {mode === 'source' ? (
            <div className="projection visible">
              <SourceEditor
                key={`source-${documentKey}`}
                initialMarkdown={canonicalMarkdown}
                onChange={(markdown) => {
                  setCanonicalMarkdown(markdown)
                  setStatus('source text edit')
                }}
              />
            </div>
          ) : null}
        </section>

        <aside className="inspector">
          <h2>P0 architecture probe</h2>
          <dl>
            <div><dt>Projection</dt><dd>{mode}</dd></div>
            <div><dt>Dirty</dt><dd>{dirty ? 'yes' : 'no'}</dd></div>
            <div><dt>Characters</dt><dd>{canonicalMarkdown.length}</dd></div>
            <div><dt>Words</dt><dd>{countWords(canonicalMarkdown)}</dd></div>
            <div><dt>Structured nodes</dt><dd>{modelSummary.nodes || '—'}</dd></div>
          </dl>

          <h3>Model node histogram</h3>
          {modelSummary.counts.length ? (
            <ul className="node-list">
              {modelSummary.counts.slice(0, 12).map(([type, count]) => (
                <li key={type}><span>{type}</span><b>{count}</b></li>
              ))}
            </ul>
          ) : (
            <p className="muted">The structured tree appears after the hybrid editor initializes or changes.</p>
          )}

          <h3>Verified design rules</h3>
          <ul className="rule-list">
            <li>Hybrid edits use a structured ProseMirror tree.</li>
            <li>Source mode edits raw Markdown in CodeMirror.</li>
            <li>Mode switching flushes pending hybrid edits before serializing.</li>
            <li>Returning from source commits one replace transaction into hybrid undo.</li>
            <li>Save reads directly from the active projection instead of waiting for a debounce.</li>
          </ul>

          <p className="status-line">{status}</p>
        </aside>
      </main>

      <input
        ref={fallbackOpenRef}
        type="file"
        accept=".md,.markdown,.txt,text/markdown,text/plain"
        hidden
        onChange={(event) => {
          void onFallbackOpen(event.currentTarget.files?.[0])
          event.currentTarget.value = ''
        }}
      />
    </div>
  )
}
