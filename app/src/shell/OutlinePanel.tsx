// Outline tab: H1–H3 of the focused markdown card, indented by level,
// following the scroll position, clicking scrolls smoothly and moves the
// caret. Source mode / non-document ⇒ the spec's empty message.
import { t } from '../i18n'
import { useEffect, useState, useSyncExternalStore as useSES } from 'react'
import type { CardManager } from './cardManager'
import { subscribeUi, getUi } from './uiStore'
import { scrollContainerOf } from '../modules/markdown/card'
import { currentHeadingIndex } from '../modules/markdown/outline'
import { isMarkdownCard } from './markdownGuard'
import type { StructureNode } from './types'

export function OutlinePanel(props: { manager: CardManager }) {
  // Re-render when shell state flips (card replaced etc.).
  useSES(subscribeUi, getUi)
  const card = props.manager.focused
  const [, forceRender] = useState(0)

  // Follow card events (structure refresh, mode flips).
  useEffect(() => {
    if (!card) return
    const unsub = card.onChange(() => forceRender((n) => n + 1))
    return unsub
  }, [card])

  const [currentLine, setCurrentLine] = useState(1)

  // Scroll-follow: listen on the real scroll container, throttled by rAF.
  useEffect(() => {
    if (!card || !isMarkdownCard(card)) return
    const scroller = scrollContainerOf(card.view.dom)
    if (!scroller) return
    let raf = 0
    const update = () => {
      raf = 0
      const view = card.view
      // Viewport-top line: hit-test a point just below the scroller's top
      // edge; posAtDOM throws outside the editor, which we treat as
      // "before the document" (line 1).
      const rect = scroller.getBoundingClientRect()
      let pos = 0
      const el = document.elementFromPoint(rect.left + rect.width / 2, rect.top + 8)
      if (el) {
        try {
          pos = view.posAtDOM(el)
        } catch {
          pos = 0
        }
      }
      try {
        setCurrentLine(view.state.doc.lineAt(Math.min(pos, view.state.doc.length)).number)
      } catch {
        // geometry not ready — keep previous
      }
    }
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update)
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    update()
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [card])

  if (!card) {
    return <div className="wb-outlineempty">{t('outline.notDocument')}</div>
  }
  if (isMarkdownCard(card) && card.mode === 'source') {
    return <div className="wb-outlineempty">{t('outline.sourceMode')}</div>
  }
  const headings: StructureNode[] = card.structure?.() ?? []
  if (headings.length === 0) {
    return <div className="wb-outlineempty">{t('outline.notDocument')}</div>
  }
  const active = isMarkdownCard(card) ? currentHeadingIndex(headings, currentLine) : -1

  return (
    <div className="wb-outline">
      {headings.map((h, i) => (
        <div
          key={`${h.line}-${i}`}
          className={`wb-outlinerow ${i === active ? 'current' : ''}`}
          style={{ paddingLeft: 10 + ((h.level ?? 1) - 1) * 14 }}
          onClick={() => card.locate?.({ line: h.line })}
        >
          {h.title}
        </div>
      ))}
    </div>
  )
}
