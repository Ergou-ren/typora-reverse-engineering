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
import { ListTree } from '../ui/Icon'
import { EmptyState } from '../ui/EmptyState'
import { activeScopes, runCommand } from '../commands'

interface FlatOutlineRow {
  node: StructureNode
  depth: number
}

function flattenStructure(
  nodes: StructureNode[],
  depth = 0,
  out: FlatOutlineRow[] = [],
): FlatOutlineRow[] {
  for (const node of nodes) {
    const effectiveDepth = node.level !== undefined ? Math.max(0, node.level - 1) : depth
    out.push({ node, depth: effectiveDepth })
    if (node.children?.length) flattenStructure(node.children, effectiveDepth + 1, out)
  }
  return out
}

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

  const cardMode = card && isMarkdownCard(card) ? card.mode : null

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
  }, [card, cardMode])

  if (!card) {
    return (
      <EmptyState
        variant="panel"
        className="wb-outlineempty"
        icon={ListTree}
        description={t('outline.notDocument')}
        action={{
          label: t('cmd.file.open'),
          onClick: () => runCommand('file.open', { editor: null, card: null }, activeScopes()),
        }}
      />
    )
  }
  if (isMarkdownCard(card) && card.mode === 'source') {
    return (
      <EmptyState
        variant="panel"
        className="wb-outlineempty"
        icon={ListTree}
        description={t('outline.sourceMode')}
        action={{
          label: t('empty.outline.switchHybrid'),
          onClick: () =>
            runCommand('editor.toggleSourceMode', { editor: card.view, card }, activeScopes()),
        }}
      />
    )
  }
  const headings: StructureNode[] = card.structure?.() ?? []
  if (headings.length === 0) {
    return (
      <EmptyState
        variant="panel"
        className="wb-outlineempty"
        icon={ListTree}
        description={
          card.kind === 'pdf' || card.kind === 'epub'
            ? t('outline.noOutline')
            : isMarkdownCard(card)
              ? t('empty.outline.noHeadings')
              : t('outline.notDocument')
        }
      />
    )
  }
  const rows = flattenStructure(headings)
  const epubSpine =
    card.kind === 'epub'
      ? (card as { getCurrentSpineIndex?: () => number }).getCurrentSpineIndex?.()
      : undefined
  const tableSheet =
    card.kind === 'table'
      ? (card as { getActiveSheetIndex?: () => number }).getActiveSheetIndex?.()
      : undefined
  const mindmapNodeId =
    card.kind === 'mindmap'
      ? (card as { getSelectedNodeId?: () => string }).getSelectedNodeId?.()
      : undefined
  const active = isMarkdownCard(card)
    ? currentHeadingIndex(headings, currentLine)
    : epubSpine !== undefined
      ? rows.findIndex((r) => r.node.spineIndex === epubSpine)
      : tableSheet !== undefined
        ? rows.findIndex((r) => r.node.sheetIndex === tableSheet)
        : mindmapNodeId !== undefined
          ? rows.findIndex((r) => r.node.nodeId === mindmapNodeId)
          : -1

  return (
    <div className="wb-outline">
      {rows.map(({ node: h, depth }, i) => (
        <div
          key={`${h.nodeId ?? h.page ?? h.spineIndex ?? h.sheetIndex ?? h.line ?? ''}-${h.fragment ?? ''}-${depth}-${i}`}
          className={`wb-outlinerow ${i === active ? 'current' : ''}`}
          style={{ paddingLeft: 10 + Math.min(depth, 6) * 14 }}
          onClick={() => {
            if (h.nodeId !== undefined) {
              card.locate?.({ nodeId: h.nodeId })
            } else if (h.sheetIndex !== undefined) {
              card.locate?.({ sheetIndex: h.sheetIndex })
            } else if (h.spineIndex !== undefined) {
              card.locate?.({ spineIndex: h.spineIndex, fragment: h.fragment })
            } else if (h.page !== undefined) {
              card.locate?.({ page: h.page })
            } else if (h.line !== undefined) {
              card.locate?.({ line: h.line })
            }
          }}
        >
          <span className="wb-outlinerow-title">{h.title}</span>
          {h.page !== undefined && <span className="wb-outlinerow-page">{h.page}</span>}
        </div>
      ))}
    </div>
  )
}
