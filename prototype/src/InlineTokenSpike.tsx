import { useEffect, useRef, useState } from 'react'
import { createSpikeEditor, type SpikeEditorSnapshot } from './lib/singleParagraphTokenSpike'

const SPIKE_MARKDOWN = 'aa **bb** cc [x](u) and `code`'

export function InlineTokenSpike() {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [snapshot, setSnapshot] = useState<SpikeEditorSnapshot | null>(null)

  useEffect(() => {
    if (!hostRef.current) return
    const view = createSpikeEditor(hostRef.current, SPIKE_MARKDOWN, setSnapshot)
    ;(window as unknown as { __tokenSpikeView?: unknown }).__tokenSpikeView = view
    return () => {
      delete (window as unknown as { __tokenSpikeView?: unknown }).__tokenSpikeView
      view.destroy()
    }
  }, [])

  return (
    <section className="token-spike" aria-label="Inline token integration spike">
      <div className="token-spike-header">
        <h2>Inline token spike</h2>
        <p>Single-paragraph mdSyntax node experiment. Source fixture: <code>{SPIKE_MARKDOWN}</code></p>
      </div>
      <div ref={hostRef} className="token-spike-editor" data-testid="token-spike-editor" />
      <dl className="token-spike-state">
        <div><dt>PM position</dt><dd data-testid="token-spike-position">{snapshot?.position ?? '-'}</dd></div>
        <div><dt>active constructs</dt><dd data-testid="token-spike-active">{snapshot?.activeConstructIds.join(',') || 'none'}</dd></div>
        <div><dt>serialized</dt><dd data-testid="token-spike-serialized">{snapshot?.serialized ?? '-'}</dd></div>
      </dl>
    </section>
  )
}
