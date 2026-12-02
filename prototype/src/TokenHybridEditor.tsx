import { useEffect, useImperativeHandle, useRef } from 'react'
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
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<SpikeEditorController | null>(null)
  const onMarkdownChangeRef = useRef(onMarkdownChange)
  const onDocumentChangeRef = useRef(onDocumentChange)
  const onReadyRef = useRef(onReady)
  const lastMarkdownRef = useRef(initialMarkdown)
  const initialMarkdownRef = useRef(initialMarkdown)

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

  return <div ref={hostRef} className="token-hybrid-editor" data-testid="token-hybrid-editor" />
}
