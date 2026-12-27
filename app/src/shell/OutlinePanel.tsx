// Outline tab: document headings / structure tree of the focused card,
// sharing the sidebar 30px tree grid with vertical guide lines, local branch
// collapse/expand, H1–H6 monospace badges for Markdown (with graceful fallback
// for PDF/EPUB/Table/MindMap), and pure floating-card active section highlight.
import { t } from '../i18n'
import { useEffect, useRef, useState, useSyncExternalStore as useSES } from 'react'
import type { CardManager } from './cardManager'
import { subscribeUi, getUi } from './uiStore'
import { scrollContainerOf } from '../modules/markdown/card'
import { isMarkdownCard } from './markdownGuard'
import type { CardInstance, StructureNode } from './types'
import {
  computeTopVisibleLine,
  cursorLineOfView,
  isOutlineNavigationKey,
  resolveActiveOutlineIndex,
  type OutlinePin,
  type OutlineViewLike,
} from './outlineSync'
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

function readPdfPage(card: CardInstance | null): number | undefined {
  if (!card || card.kind !== 'pdf') return undefined
  return (card as { getPageNumber?: () => number }).getPageNumber?.()
}

function readEpubSpine(card: CardInstance | null): number | undefined {
  if (!card || card.kind !== 'epub') return undefined
  return (card as { getCurrentSpineIndex?: () => number }).getCurrentSpineIndex?.()
}

function readTableSheet(card: CardInstance | null): number | undefined {
  if (!card || card.kind !== 'table') return undefined
  return (card as { getActiveSheetIndex?: () => number }).getActiveSheetIndex?.()
}

function readMindmapNodeId(card: CardInstance | null): string | undefined {
  if (!card || card.kind !== 'mindmap') return undefined
  return (card as { getSelectedNodeId?: () => string }).getSelectedNodeId?.()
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

  const isMd = Boolean(card && isMarkdownCard(card))
  const cardMode = card && isMarkdownCard(card) ? card.mode : null
  const previewView = card && isMarkdownCard(card) ? (card.previewView ?? null) : null

  const [currentLine, setCurrentLine] = useState(1)
  const [pinState, setPinState] = useState<{
    card: CardInstance | null
    mode: string | null
    pin: OutlinePin | null
  }>({ card: null, mode: null, pin: null })

  const activePin = pinState.card === card && pinState.mode === cardMode ? pinState.pin : null
  const pinnedRef = useRef<OutlinePin | null>(null)

  useEffect(() => {
    pinnedRef.current = activePin
  }, [activePin])

  // Follow card events (structure refresh, mode flips, PDF page changes, EPUB spine changes).
  useEffect(() => {
    if (!card) return
    let lastPdfPage = readPdfPage(card)
    let lastEpubSpine = readEpubSpine(card)
    let lastTableSheet = readTableSheet(card)
    let lastMindmapNodeId = readMindmapNodeId(card)

    const unsub = card.onChange(() => {
      const pin = pinnedRef.current
      const nextPdfPage = readPdfPage(card)
      const nextEpubSpine = readEpubSpine(card)
      const nextTableSheet = readTableSheet(card)
      const nextMindmapNodeId = readMindmapNodeId(card)

      let shouldClearPin = false
      if (
        pin?.kind === 'pdf' &&
        nextPdfPage !== undefined &&
        nextPdfPage !== lastPdfPage &&
        nextPdfPage !== pin.page
      ) {
        shouldClearPin = true
      } else if (
        pin?.kind === 'epub' &&
        nextEpubSpine !== undefined &&
        nextEpubSpine !== lastEpubSpine &&
        nextEpubSpine !== pin.spineIndex
      ) {
        shouldClearPin = true
      } else if (
        pin?.kind === 'table' &&
        nextTableSheet !== undefined &&
        nextTableSheet !== lastTableSheet &&
        nextTableSheet !== pin.sheetIndex
      ) {
        shouldClearPin = true
      } else if (
        pin?.kind === 'mindmap' &&
        nextMindmapNodeId !== undefined &&
        nextMindmapNodeId !== lastMindmapNodeId &&
        nextMindmapNodeId !== pin.nodeId
      ) {
        shouldClearPin = true
      }

      lastPdfPage = nextPdfPage
      lastEpubSpine = nextEpubSpine
      lastTableSheet = nextTableSheet
      lastMindmapNodeId = nextMindmapNodeId

      if (shouldClearPin) {
        pinnedRef.current = null
        setPinState((prev) => (prev.pin === null ? prev : { card, mode: cardMode, pin: null }))
      }
      forceRender((n) => n + 1)
    })
    return unsub
  }, [card, cardMode])

  // Scroll-follow & user-interaction unlock for Markdown (hybrid + split panes).
  // Uses CM6 `lineBlockAtHeight` instead of `document.elementFromPoint`, and
  // honors Click-Pin while `MarkdownCard.locate()` smooth-scrolls to the target.
  useEffect(() => {
    if (!card || !isMarkdownCard(card)) return
    const primaryScroller = scrollContainerOf(card.view.dom)
    const surfaces: Array<{
      view: OutlineViewLike & { dom: HTMLElement; contentDOM: HTMLElement }
      scroller: HTMLElement
    }> = []
    if (primaryScroller) {
      surfaces.push({ view: card.view, scroller: primaryScroller })
    }
    if (cardMode === 'split' && previewView) {
      const previewScroller = scrollContainerOf(previewView.dom)
      if (previewScroller && previewScroller !== primaryScroller) {
        surfaces.push({ view: previewView, scroller: previewScroller })
      }
    }
    if (surfaces.length === 0) return

    let scrollRaf = 0
    let cursorRaf = 0
    let scrollScheduled = false
    let cursorScheduled = false
    let pendingScrollSurface: (typeof surfaces)[number] | null = null
    let pendingCursorView: OutlineViewLike | null = null

    const releaseMarkdownPin = () => {
      if (pinnedRef.current?.kind !== 'markdown') return
      pinnedRef.current = null
      setPinState((prev) => (prev.pin === null ? prev : { card, mode: cardMode, pin: null }))
    }

    const syncFromScroll = (surface: (typeof surfaces)[number]) => {
      const line = computeTopVisibleLine(surface.view, surface.scroller)
      if (line !== null) {
        setCurrentLine((prev) => (prev === line ? prev : line))
      }
    }

    const scheduleScrollSync = (surface: (typeof surfaces)[number]) => {
      pendingScrollSurface = surface
      if (scrollScheduled) return
      scrollScheduled = true
      scrollRaf = requestAnimationFrame(() => {
        scrollScheduled = false
        scrollRaf = 0
        if (pinnedRef.current?.kind === 'markdown') return
        const target = pendingScrollSurface
        pendingScrollSurface = null
        if (target) syncFromScroll(target)
      })
    }

    const scheduleCursorSync = (view: OutlineViewLike) => {
      pendingCursorView = view
      if (cursorScheduled) return
      cursorScheduled = true
      cursorRaf = requestAnimationFrame(() => {
        cursorScheduled = false
        cursorRaf = 0
        if (pinnedRef.current?.kind === 'markdown') return
        const target = pendingCursorView
        pendingCursorView = null
        const line = cursorLineOfView(target)
        if (line !== null) {
          setCurrentLine((prev) => (prev === line ? prev : line))
        }
      })
    }

    const cleanups: Array<() => void> = []
    for (const surface of surfaces) {
      const { view, scroller } = surface
      const onScroll = () => {
        if (pinnedRef.current?.kind === 'markdown') return
        scheduleScrollSync(surface)
      }
      const onWheelOrTouch = () => {
        releaseMarkdownPin()
        scheduleScrollSync(surface)
      }
      const onPointerDown = (e: PointerEvent) => {
        releaseMarkdownPin()
        const target = e.target
        if (target instanceof Node && view.contentDOM.contains(target)) {
          scheduleCursorSync(view)
        } else {
          scheduleScrollSync(surface)
        }
      }
      const onKeyDown = (e: KeyboardEvent) => {
        if (!isOutlineNavigationKey(e.key)) return
        releaseMarkdownPin()
        scheduleCursorSync(view)
      }

      scroller.addEventListener('scroll', onScroll, { passive: true })
      scroller.addEventListener('wheel', onWheelOrTouch, { passive: true })
      scroller.addEventListener('touchstart', onWheelOrTouch, { passive: true })
      scroller.addEventListener('pointerdown', onPointerDown, { passive: true })
      view.dom.addEventListener('keydown', onKeyDown, { passive: true })

      cleanups.push(() => {
        scroller.removeEventListener('scroll', onScroll)
        scroller.removeEventListener('wheel', onWheelOrTouch)
        scroller.removeEventListener('touchstart', onWheelOrTouch)
        scroller.removeEventListener('pointerdown', onPointerDown)
        view.dom.removeEventListener('keydown', onKeyDown)
      })
    }

    // Initial sync on card/mode mount when not pinned
    if (pinnedRef.current?.kind !== 'markdown') {
      syncFromScroll(surfaces[0])
    }

    return () => {
      for (const fn of cleanups) fn()
      if (scrollRaf) cancelAnimationFrame(scrollRaf)
      if (cursorRaf) cancelAnimationFrame(cursorRaf)
    }
  }, [card, cardMode, previewView])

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
  const active = resolveActiveOutlineIndex({
    isMd,
    headings,
    allRows,
    currentLine,
    pin: activePin,
    pdfPage: readPdfPage(card),
    epubSpine: readEpubSpine(card),
    tableSheet: readTableSheet(card),
    mindmapNodeId: readMindmapNodeId(card),
  })

  const applyPin = (pin: OutlinePin) => {
    pinnedRef.current = pin
    setPinState({ card, mode: cardMode, pin })
  }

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
                  applyPin({ kind: 'mindmap', key: row.key, nodeId: h.nodeId })
                  card.locate?.({ nodeId: h.nodeId })
                } else if (h.sheetIndex !== undefined) {
                  applyPin({ kind: 'table', key: row.key, sheetIndex: h.sheetIndex })
                  card.locate?.({ sheetIndex: h.sheetIndex })
                } else if (h.spineIndex !== undefined) {
                  applyPin({ kind: 'epub', key: row.key, spineIndex: h.spineIndex })
                  card.locate?.({ spineIndex: h.spineIndex, fragment: h.fragment })
                } else if (h.page !== undefined) {
                  applyPin({ kind: 'pdf', key: row.key, page: h.page })
                  card.locate?.({ page: h.page })
                } else if (h.line !== undefined) {
                  applyPin({ kind: 'markdown', key: row.key, line: h.line })
                  setCurrentLine(h.line)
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
