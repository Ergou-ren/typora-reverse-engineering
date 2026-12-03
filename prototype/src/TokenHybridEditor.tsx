import { useEffect, useImperativeHandle, useRef, useState } from 'react'
import { createSpikeEditor, refreshImageResourceDom, subscribeImageResourceChanges, type SpikeEditorController } from './lib/singleParagraphTokenSpike'
import type { HybridEditorHandle } from './HybridEditor'

interface TokenHybridEditorProps {
  initialMarkdown: string
  onMarkdownChange: (markdown: string) => void
  onDocumentChange?: (documentJson: unknown) => void
  onReady?: () => void
  ref?: React.Ref<HybridEditorHandle>
}

export function TokenHybridEditor({
  initialMarkdown,
  onMarkdownChange,
  onDocumentChange,
  onReady,
  ref,
}: TokenHybridEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<SpikeEditorController | null>(null)
  const onMarkdownChangeRef = useRef(onMarkdownChange)
  const onDocumentChangeRef = useRef(onDocumentChange)
  const onReadyRef = useRef(onReady)
  const lastMarkdownRef = useRef(initialMarkdown)
  const initialMarkdownRef = useRef(initialMarkdown)
  const [tableActive, setTableActive] = useState(false)

  useEffect(() => {
    onMarkdownChangeRef.current = onMarkdownChange
    onDocumentChangeRef.current = onDocumentChange
    onReadyRef.current = onReady
  }, [onMarkdownChange, onDocumentChange, onReady])

  useImperativeHandle(ref, () => ({
    getMarkdown: () => viewRef.current?.getMarkdown() ?? lastMarkdownRef.current,
    getDocument: () => viewRef.current?.state.doc ?? null,
    getDocumentJson: () => viewRef.current?.state.doc.toJSON() ?? null,
    replaceMarkdown: (markdown: string) => {
      lastMarkdownRef.current = markdown
      viewRef.current?.replaceMarkdown(markdown)
    },
    focus: () => {
      hostRef.current?.querySelector<HTMLElement>('.ProseMirror')?.focus()
    },
  }), [])

  useEffect(() => {
    if (!hostRef.current) return
    const view = createSpikeEditor(hostRef.current, initialMarkdownRef.current, (snapshot) => {
      setTableActive(snapshot.inTable)
      if (viewRef.current) onDocumentChangeRef.current?.(viewRef.current.state.doc.toJSON())
      if (snapshot.serialized === lastMarkdownRef.current) return
      lastMarkdownRef.current = snapshot.serialized
      onMarkdownChangeRef.current(snapshot.serialized)
    })
    viewRef.current = view
    if (import.meta.env.DEV) {
      ;(window as unknown as { __markdownHybridView?: SpikeEditorController }).__markdownHybridView = view
    }
    const refreshImages = () => {
      if (hostRef.current) refreshImageResourceDom(hostRef.current)
    }
    const unsubscribeImages = subscribeImageResourceChanges(refreshImages)
    refreshImages()
    onReadyRef.current?.()
    return () => {
      unsubscribeImages()
      viewRef.current = null
      delete (window as unknown as { __markdownHybridView?: SpikeEditorController }).__markdownHybridView
      view.destroy()
    }
  }, [])

  const tableButton = (label: string, command: Parameters<SpikeEditorController['runTableCommand']>[0]) => (
    <button key={label} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => viewRef.current?.runTableCommand(command)}>{label}</button>
  )

  return (
    <div className="token-hybrid-shell">
      {tableActive ? (
        <div className="table-context-toolbar" data-testid="table-context-toolbar">
          {tableButton('←列', 'column-left')}{tableButton('列→', 'column-right')}{tableButton('↑行', 'row-up')}{tableButton('行↓', 'row-down')}
          {tableButton('+行', 'row-insert')}{tableButton('-行', 'row-delete')}{tableButton('+列', 'column-insert')}{tableButton('-列', 'column-delete')}
          {tableButton('左', 'align-left')}{tableButton('中', 'align-center')}{tableButton('右', 'align-right')}{tableButton('美化', 'prettify')}{tableButton('删表', 'table-delete')}
          <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => { void viewRef.current?.copyTable() }}>复制</button>
        </div>
      ) : null}
      <div ref={hostRef} className="token-hybrid-editor token-spike-editor" data-testid="token-hybrid-editor" />
    </div>
  )
}
