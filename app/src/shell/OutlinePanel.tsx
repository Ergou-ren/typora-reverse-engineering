// Outline tab: document headings / structure tree of the focused card,
// sharing the sidebar 30px tree grid with vertical guide lines, local branch
// collapse/expand, H1–H6 monospace badges for Markdown (with graceful fallback
// for PDF/EPUB/Table/MindMap), and pure floating-card active section highlight.
import { t } from '../i18n'
import { useEffect, useState, useSyncExternalStore as useSES } from 'react'
import type { CardManager } from './cardManager'
import { subscribeUi, getUi } from './uiStore'
import { scrollContainerOf } from '../modules/markdown/card'
import { currentHeadingIndex } from '../modules/markdown/outline'
import { isMarkdownCard } from './markdownGuard'
import type { StructureNode } from './types'
import { ChevronDown, ChevronRight, Icon, ListTree } from '../ui/Icon'
import { EmptyState } from '../ui/EmptyState'
import { activeScopes, runCommand } from '../commands'

interface FlatOutlineRow {
  node: StructureNode
  depth: number
  flatIndex: number
  key: string
  hasChildren: boolean
}

function flattenStructure(
  nodes: StructureNode[],
  depth = 0,
  out: Array<{ node: StructureNode; depth: number }> = [],
): Array<{ node: StructureNode; depth: number }> {
  for (const node of nodes) {
    const effectiveDepth = node.level !== undefined ? Math.max(0, node.level - 1) : depth
    out.push({ node, depth: effectiveDepth })
    if (node.children?.length) flattenStructure(node.children, effectiveDepth + 1, out)
  }
  return out
}

function buildOutlineRows(headings: StructureNode[]): FlatOutlineRow[] {
  const flat = flattenStructure(headings)
  return flat.map((entry, idx) => {
    const h = entry.node
    const next = flat[idx + 1]
    const hasChildren = next !== undefined && next.depth > entry.depth
    const key = `${h.nodeId ?? h.page ?? h.spineIndex ?? h.sheetIndex ?? h.line ?? idx}-${h.fragment ?? ''}-${entry.depth}-${idx}`
    return {
      node: h,
      depth: entry.depth,
      flatIndex: idx,
      key,
      hasChildren,
    }
  })
}

function filterVisibleOutlineRows(
  rows: FlatOutlineRow[],
  collapsedKeys: ReadonlySet<string>,
): FlatOutlineRow[] {
  if (collapsedKeys.size === 0) return rows
  const visible: FlatOutlineRow[] = []
  let hiddenBelowDepth: number | null = null
  for (const row of rows) {
    if (hiddenBelowDepth !== null) {
      if (row.depth > hiddenBelowDepth) continue
      hiddenBelowDepth = null
    }
    visible.push(row)
    if (row.hasChildren && collapsedKeys.has(row.key)) {
      hiddenBelowDepth = row.depth
    }
  }
  return visible
}

export function OutlinePanel(props: { manager: CardManager }) {
  // Re-render when shell state flips (card replaced etc.).
  useSES(subscribeUi, getUi)
  const card = props.manager.focused
  const [, forceRender] = useState(0)
  const [collapseState, setCollapseState] = useState<{
    card: typeof card
    keys: Set<string>
  }>(() => ({ card, keys: new Set() }))
  const collapsedKeys = collapseState.card === card ? collapseState.keys : new Set<string>()

  // Follow card events (structure refresh, mode flips).
  useEffect(() => {
    if (!card) return
    const unsub = card.onChange(() => forceRender((n) => n + 1))
    return unsub
  }, [card])

  const [currentLine, setCurrentLine] = useState(1)

  const isMd = Boolean(card && isMarkdownCard(card))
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
            : isMd
              ? t('empty.outline.noHeadings')
              : t('outline.notDocument')
        }
      />
    )
  }

  const allRows = buildOutlineRows(headings)
  const visibleRows = filterVisibleOutlineRows(allRows, collapsedKeys)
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
  const active = isMd
    ? currentHeadingIndex(headings, currentLine)
    : epubSpine !== undefined
      ? allRows.findIndex((r) => r.node.spineIndex === epubSpine)
      : tableSheet !== undefined
        ? allRows.findIndex((r) => r.node.sheetIndex === tableSheet)
        : mindmapNodeId !== undefined
          ? allRows.findIndex((r) => r.node.nodeId === mindmapNodeId)
          : -1

  const toggleCollapsed = (key: string) => {
    setCollapseState((prev) => {
      const base = prev.card === card ? prev.keys : new Set<string>()
      const next = new Set(base)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return { card, keys: next }
    })
  }

  return (
    <div className="wb-outline">
      {visibleRows.map((row) => {
        const h = row.node
        const clampedDepth = Math.min(row.depth, 6)
        const isCollapsed = row.hasChildren && collapsedKeys.has(row.key)
        const levelNum =
          h.level !== undefined && h.level >= 1 && h.level <= 6
            ? h.level
            : Math.min(row.depth + 1, 6)
        const showMdBadge = isMd && h.level !== undefined && h.level >= 1 && h.level <= 6
        const guides = clampedDepth > 0 ? Array.from({ length: clampedDepth }, (_, g) => g) : null
        return (
          <div key={row.key} className="wb-outlinerow-wrap">
            {guides?.map((g) => (
              <span
                key={g}
                className="wb-outlineguide"
                style={{ left: 12 + g * 14 }}
                aria-hidden="true"
              />
            ))}
            <div
              className={`wb-outlinerow ${row.flatIndex === active ? 'current' : ''}`.trim()}
              data-level={levelNum}
              style={{ paddingLeft: 6 + clampedDepth * 14 }}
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
              {row.hasChildren ? (
                <button
                  type="button"
                  className="wb-outline-caret"
                  aria-expanded={!isCollapsed}
                  aria-label={isCollapsed ? t('outline.expand') : t('outline.collapse')}
                  onClick={(e) => {
                    e.stopPropagation()
                    toggleCollapsed(row.key)
                  }}
                >
                  <Icon icon={isCollapsed ? ChevronRight : ChevronDown} size={11} />
                </button>
              ) : (
                <span className="wb-outline-caret-spacer" aria-hidden="true" />
              )}
              {showMdBadge && <span className="wb-outline-badge">{`H${h.level}`}</span>}
              <span className="wb-outlinerow-title">{h.title}</span>
              {h.page !== undefined && <span className="wb-outlinerow-page">{h.page}</span>}
            </div>
          </div>
        )
      })}
    </div>
  )
}
