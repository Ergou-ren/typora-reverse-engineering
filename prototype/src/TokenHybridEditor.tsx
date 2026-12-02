import { useEffect, useRef } from 'react'
import { createSpikeEditor } from './lib/singleParagraphTokenSpike'

interface TokenHybridEditorProps {
  initialMarkdown: string
  onMarkdownChange: (markdown: string) => void
}

export function TokenHybridEditor({ initialMarkdown, onMarkdownChange }: TokenHybridEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const onMarkdownChangeRef = useRef(onMarkdownChange)
  const lastMarkdownRef = useRef(initialMarkdown)
  const initialMarkdownRef = useRef(initialMarkdown)

  useEffect(() => {
    onMarkdownChangeRef.current = onMarkdownChange
  }, [onMarkdownChange])

  useEffect(() => {
    if (!hostRef.current) return
    const view = createSpikeEditor(hostRef.current, initialMarkdownRef.current, (snapshot) => {
      if (snapshot.serialized === lastMarkdownRef.current) return
      lastMarkdownRef.current = snapshot.serialized
      onMarkdownChangeRef.current(snapshot.serialized)
    })
    return () => view.destroy()
  }, [])

  return <div ref={hostRef} className="token-hybrid-editor" data-testid="token-hybrid-editor" />
}
