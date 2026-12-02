import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { HybridEditor, type HybridEditorHandle } from './HybridEditor'
import { InlineTokenSpike } from './InlineTokenSpike'
import { SourceEditor } from './SourceEditor'
import { TokenHybridEditor } from './TokenHybridEditor'
import { registerImageResource, setImageAssetPersister } from './lib/singleParagraphTokenSpike'
import { workspaceModules, type WorkspaceModuleId } from './lib/workspaceModules'
import { TodoModule } from './modules/TodoModule'
import {
  CanonicalDocumentStore,
  type CanonicalSerializationResult,
} from './lib/canonicalDocument'
import './App.css'

const SAMPLE_MARKDOWN = `P0 structured Markdown prototype
================================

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

type Mode = 'hybrid' | 'source' | 'legacy'

type FileHandleLike = {
  name?: string
  getFile?: () => Promise<File>
  createWritable: () => Promise<{
    write: (data: string | Blob) => Promise<void>
    close: () => Promise<void>
  }>
}

type DirectoryHandleLike = {
  name?: string
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<FileHandleLike>
}

type DesktopShell = {
  shell: 'electron'
  openMarkdown: () => Promise<{ path: string; name: string; content: string; modifiedAt: number } | null>
  readMarkdown: (path: string) => Promise<{ path: string; name: string; content: string; modifiedAt: number }>
  writeMarkdown: (path: string, content: string) => Promise<{ path: string; name: string; modifiedAt: number }>
  saveMarkdownAs: (suggestedName: string, content: string) => Promise<{ path: string; name: string; modifiedAt: number } | null>
  chooseAssetsDirectory: () => Promise<{ path: string; name: string } | null>
  writeBinaryFile: (path: string, bytes: ArrayBuffer) => Promise<unknown>
  readBinaryFile: (path: string) => Promise<ArrayBuffer>
}

function getDesktopShell(): DesktopShell | null {
  return (window as Window & { desktopShell?: DesktopShell }).desktopShell ?? null
}

function createDesktopFileHandle(path: string, name: string, desktop: DesktopShell): FileHandleLike {
  return {
    name,
    getFile: async () => {
      const result = await desktop.readMarkdown(path)
      return new File([result.content], result.name, { lastModified: result.modifiedAt })
    },
    createWritable: async () => ({
      write: async (data) => {
        if (typeof data !== 'string') throw new Error('desktop Markdown writer expects text')
        await desktop.writeMarkdown(path, data)
      },
      close: async () => {},
    }),
  }
}

function createDesktopAssetsDirectory(path: string, name: string, desktop: DesktopShell): DirectoryHandleLike {
  return {
    name,
    getFileHandle: async (fileName) => ({
      name: fileName,
      getFile: async () => {
        const bytes = await desktop.readBinaryFile(`${path}/${fileName}`)
        return new File([bytes], fileName)
      },
      createWritable: async () => ({
        write: async (data) => {
          const bytes = data instanceof Blob ? await data.arrayBuffer() : new TextEncoder().encode(data).buffer as ArrayBuffer
          await desktop.writeBinaryFile(`${path}/${fileName}`, bytes)
        },
        close: async () => {},
      }),
    }),
  }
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
  const [preservationStats, setPreservationStats] = useState<CanonicalSerializationResult['stats'] | null>(null)
  const [preservationMode, setPreservationMode] = useState<string>('not initialized')
  const [fileModifiedAt, setFileModifiedAt] = useState<number | null>(null)
  const [externalFile, setExternalFile] = useState<{ name: string; lastModified: number; markdown: string } | null>(null)
  const [showInspector, setShowInspector] = useState(false)
  const [activeModule, setActiveModule] = useState<WorkspaceModuleId>('markdown')
  const [assetsDirectoryName, setAssetsDirectoryName] = useState<string | null>(null)

  const hybridRef = useRef<HybridEditorHandle | null>(null)
  const legacyRef = useRef<HybridEditorHandle | null>(null)
  const fallbackOpenRef = useRef<HTMLInputElement | null>(null)
  const assetsDirectoryRef = useRef<DirectoryHandleLike | null>(null)
  const canonicalStoreRef = useRef(new CanonicalDocumentStore(SAMPLE_MARKDOWN))

  const activeModuleDefinition = workspaceModules.find((module) => module.id === activeModule) ?? workspaceModules[0]
  const dirty = canonicalMarkdown !== savedMarkdown
  const modelSummary = useMemo(() => summarizeModel(modelJson), [modelJson])

  const refreshModel = useCallback(() => {
    setModelJson(hybridRef.current?.getDocumentJson() ?? null)
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(refreshModel, 500)
    return () => window.clearTimeout(timer)
  }, [documentKey, mode, refreshModel])

  const resolveMarkdownImageResources = useCallback(async (markdown: string) => {
    const directory = assetsDirectoryRef.current
    if (!directory) return
    const destinations = Array.from(markdown.matchAll(/!\[[^\]]*\]\((assets\/[^)]+)\)/g))
      .map((match) => match[1].trim().replace(/^<|>$/g, '').replace(/\s+["'].*$/, ''))
    for (const destination of new Set(destinations)) {
      try {
        const fileHandle = await directory.getFileHandle(destination.slice('assets/'.length))
        const file = await fileHandle.getFile?.()
        if (file) registerImageResource(destination, URL.createObjectURL(file))
      } catch {
        // Missing image files remain unresolved; broken-image diagnostics are a later milestone.
      }
    }
  }, [])

  useEffect(() => {
    void resolveMarkdownImageResources(canonicalMarkdown)
  }, [assetsDirectoryName, documentKey, resolveMarkdownImageResources])

  const chooseAssetsDirectory = useCallback(async () => {
    const pickerWindow = window as Window & {
      showDirectoryPicker?: (options?: unknown) => Promise<DirectoryHandleLike>
    }
    const desktop = getDesktopShell()
    if (desktop) {
      const selected = await desktop.chooseAssetsDirectory()
      if (!selected) return
      const directory = createDesktopAssetsDirectory(selected.path, selected.name, desktop)
      assetsDirectoryRef.current = directory
      setAssetsDirectoryName(selected.name)
      setImageAssetPersister({
        saveImage: async (file, path) => {
          const imageHandle = await directory.getFileHandle(path.slice('assets/'.length), { create: true })
          const writable = await imageHandle.createWritable()
          await writable.write(file)
          await writable.close()
          setStatus(`saved image ${path}`)
        },
      })
      await resolveMarkdownImageResources(canonicalMarkdown)
      setStatus(`using assets folder ${selected.name}`)
      return
    }
    if (!pickerWindow.showDirectoryPicker) {
      setStatus('assets persistence requires Chromium File System Access')
      return
    }
    try {
      const directory = await pickerWindow.showDirectoryPicker({ mode: 'readwrite' })
      assetsDirectoryRef.current = directory
      setAssetsDirectoryName(directory.name ?? 'assets')
      setImageAssetPersister({
        saveImage: async (file, path) => {
          const name = path.slice('assets/'.length)
          const imageHandle = await directory.getFileHandle(name, { create: true })
          const writable = await imageHandle.createWritable()
          await writable.write(file)
          await writable.close()
          setStatus(`saved image ${path}`)
        },
      })
      await resolveMarkdownImageResources(canonicalMarkdown)
      setStatus(`using assets folder ${directory.name ?? 'assets'}`)
    } catch (error) {
      if ((error as DOMException).name !== 'AbortError') {
        setStatus(`assets folder failed: ${(error as Error).message}`)
      }
    }
  }, [canonicalMarkdown, resolveMarkdownImageResources])

  const rebaseCanonicalStore = useCallback(() => {
    const doc = hybridRef.current?.getDocument()
    if (!doc) return
    const store = canonicalStoreRef.current
    const serializedMarkdown = hybridRef.current?.getMarkdown() ?? store.getSourceBase()
    const result = store.rebase(doc, store.getSourceBase(), serializedMarkdown)
    setPreservationMode(result.valid ? 'identity' : 'semantic-fallback')
  }, [])

  const adaptSerializedMarkdown = useCallback((serializedMarkdown: string) => {
    const doc = hybridRef.current?.getDocument()
    if (!doc) return serializedMarkdown

    const result = canonicalStoreRef.current.serializeWithPreservation(doc, serializedMarkdown)
    setPreservationStats(result.stats)
    setPreservationMode(result.mode)
    return result.markdown
  }, [])

  const flushHybrid = useCallback(() => {
    if (mode !== 'hybrid' && mode !== 'legacy') return canonicalMarkdown
    const activeRef = mode === 'legacy' ? legacyRef : hybridRef
    const serializedMarkdown = activeRef.current?.getMarkdown() ?? canonicalMarkdown
    const markdown = mode === 'legacy' ? adaptSerializedMarkdown(serializedMarkdown) : serializedMarkdown
    if (markdown !== canonicalMarkdown) setCanonicalMarkdown(markdown)
    return markdown
  }, [adaptSerializedMarkdown, canonicalMarkdown, mode])

  const loadDocument = useCallback((name: string, markdown: string, handle: FileHandleLike | null, modifiedAt: number | null = null) => {
    canonicalStoreRef.current.reset(markdown)
    setPreservationStats(null)
    setPreservationMode('not initialized')
    setFileModifiedAt(modifiedAt)
    setExternalFile(null)
    setFileName(name)
    setFileHandle(handle)
    setCanonicalMarkdown(markdown)
    setSavedMarkdown(markdown)
    setModelJson(null)
    setDocumentKey((key) => key + 1)
    setStatus(`opened ${name}`)
  }, [])

  const openDocument = useCallback(async () => {
    if (dirty && !window.confirm(`Discard unsaved changes in ${fileName}?`)) return
    const pickerWindow = window as Window & {
      showOpenFilePicker?: (options: unknown) => Promise<Array<FileHandleLike & { getFile: () => Promise<File> }>>
    }

    try {
      const desktop = getDesktopShell()
      if (desktop) {
        const result = await desktop.openMarkdown()
        if (!result) return
        loadDocument(result.name, result.content, createDesktopFileHandle(result.path, result.name, desktop), result.modifiedAt)
        return
      }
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
        loadDocument(file.name, await file.text(), handle, file.lastModified)
        return
      }

      fallbackOpenRef.current?.click()
    } catch (error) {
      if ((error as DOMException).name !== 'AbortError') {
        setStatus(`open failed: ${(error as Error).message}`)
      }
    }
  }, [dirty, fileName, loadDocument])

  const newDocument = useCallback(() => {
    if (dirty && !window.confirm(`Discard unsaved changes in ${fileName}?`)) return
    loadDocument('untitled.md', '', null, null)
    setStatus('new empty document')
  }, [dirty, fileName, loadDocument])

  const saveDocument = useCallback(async () => {
    const markdown = flushHybrid()
    if (externalFile && !window.confirm(`${externalFile.name} changed on disk. Overwrite those changes?`)) return

    try {
      let handle = fileHandle
      const pickerWindow = window as Window & {
        showSaveFilePicker?: (options: unknown) => Promise<FileHandleLike>
      }

      const desktop = getDesktopShell()
      if (!handle && desktop) {
        const saved = await desktop.saveMarkdownAs(fileName, markdown)
        if (!saved) return
        handle = createDesktopFileHandle(saved.path, saved.name, desktop)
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
      if (handle.getFile) {
        const writtenFile = await handle.getFile()
        setFileModifiedAt(writtenFile.lastModified)
      }
      setExternalFile(null)
    } catch (error) {
      setStatus(`save failed: ${(error as Error).message}`)
    }
  }, [externalFile, fileHandle, fileName, flushHybrid])

  const saveDocumentAs = useCallback(async () => {
    const markdown = flushHybrid()
    if (externalFile && !window.confirm(`${externalFile.name} changed on disk. Overwrite or diverge from those changes?`)) return

    try {
      const pickerWindow = window as Window & {
        showSaveFilePicker?: (options: unknown) => Promise<FileHandleLike>
      }

      const desktop = getDesktopShell()
      if (desktop) {
        const saved = await desktop.saveMarkdownAs(fileName, markdown)
        if (!saved) return
        const handle = createDesktopFileHandle(saved.path, saved.name, desktop)
        setFileHandle(handle)
        setFileName(saved.name)
        setCanonicalMarkdown(markdown)
        setSavedMarkdown(markdown)
        setExternalFile(null)
        setFileModifiedAt(saved.modifiedAt)
        setStatus(`saved as ${saved.name}`)
        return
      }

      if (!pickerWindow.showSaveFilePicker) {
        downloadText(fileName, markdown)
        setCanonicalMarkdown(markdown)
        setSavedMarkdown(markdown)
        setStatus('downloaded copy; browser cannot write back without File System Access')
        return
      }

      const handle = await pickerWindow.showSaveFilePicker({
        suggestedName: fileName,
        types: [
          {
            description: 'Markdown',
            accept: { 'text/markdown': ['.md'] },
          },
        ],
      })
      const writable = await handle.createWritable()
      await writable.write(markdown)
      await writable.close()

      const finalName = handle.name ?? fileName
      setFileHandle(handle)
      setFileName(finalName)
      setCanonicalMarkdown(markdown)
      setSavedMarkdown(markdown)
      setExternalFile(null)
      if (handle.getFile) {
        const writtenFile = await handle.getFile()
        setFileModifiedAt(writtenFile.lastModified)
      }
      setStatus(`saved as ${finalName}`)
    } catch (error) {
      if ((error as DOMException).name !== 'AbortError') {
        setStatus(`save as failed: ${(error as Error).message}`)
      }
    }
  }, [externalFile, fileName, flushHybrid])

  const activateMode = useCallback((targetMode: Mode) => {
    if (targetMode === mode) return

    let nextMarkdown = canonicalMarkdown
    if (mode === 'hybrid' || mode === 'legacy') {
      const activeRef = mode === 'legacy' ? legacyRef : hybridRef
      const serializedMarkdown = activeRef.current?.getMarkdown() ?? canonicalMarkdown
      nextMarkdown = mode === 'legacy' ? adaptSerializedMarkdown(serializedMarkdown) : serializedMarkdown
      setCanonicalMarkdown(nextMarkdown)
    }

    if (targetMode === 'hybrid') {
      canonicalStoreRef.current.setSourceBase(nextMarkdown)
      hybridRef.current?.replaceMarkdown(nextMarkdown)
      setMode('hybrid')
      setStatus('token-authoritative hybrid projection; source edit committed as one replace transaction')
      window.setTimeout(() => {
        hybridRef.current?.focus()
        refreshModel()
      }, 0)
      return
    }

    setMode(targetMode)
    setStatus(targetMode === 'source'
      ? 'source projection; undo is local to CodeMirror'
      : 'legacy Milkdown projection kept as a compatibility reference')
  }, [adaptSerializedMarkdown, canonicalMarkdown, mode, refreshModel])

  const toggleMode = useCallback(() => {
    activateMode(mode === 'hybrid' ? 'source' : mode === 'source' ? 'legacy' : 'hybrid')
  }, [activateMode, mode])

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

  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  useEffect(() => {
    if (!fileHandle?.getFile) return
    let cancelled = false
    const checkExternalModification = async () => {
      try {
        const file = await fileHandle.getFile!()
        if (cancelled || file.lastModified === fileModifiedAt || file.lastModified === externalFile?.lastModified) return
        setExternalFile({ name: file.name, lastModified: file.lastModified, markdown: await file.text() })
      } catch {
        if (!cancelled) setStatus('could not check file for external modifications')
      }
    }
    const timer = window.setInterval(() => void checkExternalModification(), 1500)
    void checkExternalModification()
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [externalFile?.lastModified, fileHandle, fileModifiedAt])

  const reloadExternalFile = useCallback(() => {
    if (!externalFile) return
    if (dirty && !window.confirm(`Discard unsaved changes and reload ${externalFile.name} from disk?`)) return
    loadDocument(externalFile.name, externalFile.markdown, fileHandle, externalFile.lastModified)
  }, [dirty, externalFile, fileHandle, loadDocument])

  const keepEditingExternalFile = useCallback(() => {
    if (!externalFile) return
    setFileModifiedAt(externalFile.lastModified)
    setExternalFile(null)
    setStatus('kept in-memory edits; saving will overwrite the external file version')
  }, [externalFile])

  const onFallbackOpen = useCallback(
    async (file: File | undefined) => {
      if (!file) return
      if (dirty && !window.confirm(`Discard unsaved changes in ${fileName}?`)) return
      loadDocument(file.name, await file.text(), null)
    },
    [dirty, fileName, loadDocument],
  )

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="window-title">
          <span className={dirty ? 'dirty-dot dirty' : 'dirty-dot'} aria-label={dirty ? 'unsaved changes' : 'saved'} />
          <strong>{fileName}</strong>
          <span className="mode-label">{mode === 'hybrid' ? 'Hybrid' : mode === 'source' ? 'Source' : 'Legacy'}</span>
        </div>
        <div className="actions">
          <button type="button" onClick={newDocument}>New</button>
          <button type="button" onClick={() => void openDocument()}>Open</button>
          <button type="button" onClick={() => void saveDocument()}>Save</button>
          <button type="button" onClick={() => void saveDocumentAs()}>Save As</button>
          <button type="button" title={assetsDirectoryName ? `Assets folder: ${assetsDirectoryName}` : 'Choose assets folder'} onClick={() => void chooseAssetsDirectory()}>Assets</button>
          <button type="button" onClick={() => setShowInspector((visible) => !visible)}>{showInspector ? 'Hide Inspector' : 'Inspector'}</button>
          <div className="mode-switch" role="group" aria-label="Editor projection">
            {(['hybrid', 'source', 'legacy'] as const).map((projection) => (
              <button
                key={projection}
                type="button"
                className={mode === projection ? 'mode-option active' : 'mode-option'}
                onClick={() => activateMode(projection)}
              >
                {projection}
              </button>
            ))}
          </div>
        </div>
      </header>

      <nav className="module-strip" aria-label="Workspace modules">
        {workspaceModules.map((module) => (
          <button
            key={module.id}
            type="button"
            className={activeModule === module.id ? 'module-option active' : 'module-option'}
            title={`${module.description} — ${module.capabilities.join(', ')}`}
            onClick={() => setActiveModule(module.id)}
          >
            {module.title}
          </button>
        ))}
      </nav>

      <main className={showInspector ? 'workspace' : 'workspace inspector-hidden'}>
        {activeModule !== 'markdown' ? (
          activeModule === 'todo' ? <TodoModule /> : (
            <section className="module-placeholder">
              <h2>{activeModuleDefinition.title}</h2>
              <p>{activeModuleDefinition.description}</p>
              <p className="muted">Planned capabilities: {activeModuleDefinition.capabilities.join(', ')}</p>
            </section>
          )
        ) : null}
        <section className={activeModule === 'markdown' ? 'editor-column' : 'editor-column module-inactive'}>
          {externalFile ? (
            <div className="external-warning" role="status">
              <span>{externalFile.name} changed on disk.</span>
              <button type="button" onClick={reloadExternalFile}>Reload</button>
              <button type="button" onClick={keepEditingExternalFile}>Keep editing</button>
            </div>
          ) : null}
          <div className={mode === 'hybrid' ? 'projection visible' : 'projection hidden'}>
            <TokenHybridEditor
              key={`hybrid-${documentKey}`}
              ref={hybridRef}
              initialMarkdown={canonicalMarkdown}
              onMarkdownChange={(markdown) => {
                canonicalStoreRef.current.setSourceBase(markdown)
                setCanonicalMarkdown(markdown)
                setStatus('token-authoritative hybrid document transaction')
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
                  canonicalStoreRef.current.setSourceBase(markdown)
                  setCanonicalMarkdown(markdown)
                  setStatus('source text edit')
                }}
              />
            </div>
          ) : null}

          {mode === 'legacy' ? (
            <div className="projection visible">
              <HybridEditor
                key={`legacy-${documentKey}`}
                ref={legacyRef}
                initialMarkdown={canonicalMarkdown}
                onMarkdownChange={(markdown) => {
                  const preservedMarkdown = adaptSerializedMarkdown(markdown)
                  setCanonicalMarkdown(preservedMarkdown)
                  setStatus('legacy Milkdown document transaction')
                }}
                onDocumentChange={(json) => setModelJson(json)}
                onReady={rebaseCanonicalStore}
              />
            </div>
          ) : null}
        </section>

        <aside className={showInspector ? 'inspector' : 'inspector inspector-collapsed'}>
          <h2>P0 architecture probe</h2>
          <dl>
            <div><dt>Projection</dt><dd>{mode}</dd></div>
            <div><dt>Dirty</dt><dd>{dirty ? 'yes' : 'no'}</dd></div>
            <div><dt>Characters</dt><dd>{canonicalMarkdown.length}</dd></div>
            <div><dt>Words</dt><dd>{countWords(canonicalMarkdown)}</dd></div>
            <div><dt>Structured nodes</dt><dd>{modelSummary.nodes || '—'}</dd></div>
            <div><dt>Canonical source</dt><dd>{mode === 'hybrid' ? 'exact' : 'adapter-backed'}</dd></div>
            <div><dt>Legacy reused blocks</dt><dd>{preservationStats ? `${preservationStats.reusedBlocks}/${preservationStats.serializedBlocks}` : '—'}</dd></div>
            <div><dt>Legacy preservation</dt><dd>{preservationMode}</dd></div>
            <div><dt>Legacy byte-exact merge</dt><dd>{preservationStats ? (preservationStats.exact ? 'yes' : 'no') : '—'}</dd></div>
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
            <li>Hybrid edits use the token-authoritative structured ProseMirror tree.</li>
            <li>Source mode edits raw Markdown in CodeMirror.</li>
            <li>Mode switching flushes pending hybrid edits before serializing.</li>
            <li>Returning from source commits one replace transaction into hybrid undo.</li>
            <li>Save reads directly from the active projection instead of waiting for a debounce.</li>
            <li>Serializer output is merged with prior source spans for semantically unchanged blocks.</li>
          </ul>

          <p className="status-line">{status}</p>
        </aside>
      </main>

      <InlineTokenSpike />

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
