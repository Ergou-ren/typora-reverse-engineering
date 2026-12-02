import { useEffect, useImperativeHandle, useRef, useState } from 'react'
import { createSpikeEditor, type SpikeEditorController } from './lib/singleParagraphTokenSpike'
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
  const shellRef = useRef<HTMLDivElement | null>(null)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<SpikeEditorController | null>(null)
  const onMarkdownChangeRef = useRef(onMarkdownChange)
  const onDocumentChangeRef = useRef(onDocumentChange)
  const onReadyRef = useRef(onReady)
  const lastMarkdownRef = useRef(initialMarkdown)
  const initialMarkdownRef = useRef(initialMarkdown)
  const [tableActive, setTableActive] = useState(false)
  const [tableToolbarPosition, setTableToolbarPosition] = useState({ top: 0, left: 0 })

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
    const updateTableToolbarPosition = () => {
      window.requestAnimationFrame(() => {
        const selection = window.getSelection()
        const selectedNode = selection?.anchorNode
        const selectedElement = selectedNode instanceof Element ? selectedNode : selectedNode?.parentElement
        const tableElement = selectedElement?.closest('.token-spike-table')
        const shellElement = shellRef.current
        if (!tableElement || !shellElement) return
        const tableRect = tableElement.getBoundingClientRect()
        const shellRect = shellElement.getBoundingClientRect()
        const next = {
          top: Math.max(0, tableRect.top - shellRect.top - 36),
          left: Math.max(0, tableRect.left - shellRect.left),
        }
        setTableToolbarPosition((current) => (current.top === next.top && current.left === next.left ? current : next))
      })
    }
    const view = createSpikeEditor(hostRef.current, initialMarkdownRef.current, (snapshot) => {
      setTableActive(snapshot.inTable)
      if (snapshot.inTable) updateTableToolbarPosition()
      if (viewRef.current) onDocumentChangeRef.current?.(viewRef.current.state.doc.toJSON())
      if (snapshot.serialized === lastMarkdownRef.current) return
      lastMarkdownRef.current = snapshot.serialized
      onMarkdownChangeRef.current(snapshot.serialized)
    })
    viewRef.current = view
    onReadyRef.current?.()
    return () => {
      viewRef.current = null
      view.destroy()
    }
  }, [])

  const tableButton = (label: string, command: Parameters<SpikeEditorController['runTableCommand']>[0]) => (
    <button key={label} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => viewRef.current?.runTableCommand(command)}>{label}</button>
  )

  return (
    <div ref={shellRef} className="token-hybrid-shell">
      {tableActive ? (
        <div className="table-context-toolbar" data-testid="table-context-toolbar" style={tableToolbarPosition}>
          {tableButton('←列', 'column-left')}{tableButton('列→', 'column-right')}{tableButton('↑行', 'row-up')}{tableButton('行↓', 'row-down')}
          {tableButton('+行', 'row-insert')}{tableButton('-行', 'row-delete')}{tableButton('+列', 'column-insert')}{tableButton('-列', 'column-delete')}
          {tableButton('左', 'align-left')}{tableButton('中', 'align-center')}{tableButton('右', 'align-right')}
        </div>
      ) : null}
      <div ref={hostRef} className="token-hybrid-editor token-spike-editor" data-testid="token-hybrid-editor" />
    </div>
  )
}
