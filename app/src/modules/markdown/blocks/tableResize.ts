// Event-delegated column-width (64–800px) and row-height (32–400px) drag-resize
// controller for TableWidget (Issue #141).
//
// Performance & DOM budget (ADR 0001 §6, ADR 0008 §2.5):
// - Strictly 1 shared `.wb-table-resize-guide` overlay per table (zero per-cell
//   handle elements).
// - During drag: O(1) inline style updates on the single `<col>` / `<table>` or
//   `<tr>`, zero `doc.toString()`, zero `view.dispatch()`, rAF-coalesced
//   `view.requestMeasure()` for row drags, and guaranteed `view.requestMeasure()`
//   on `pointerup`/`pointercancel` to keep CM6's HeightMap exact.
import type { EditorView } from '@codemirror/view'
import { clampColWidth, clampRowHeight, type TableLayoutOverride } from './tableResizeState'

export interface TableResizeHost {
  wrap: HTMLElement
  scrollBox: HTMLElement
  table: HTMLElement
  getView: () => EditorView
  onCommitColWidth: (col: number, px: number) => void
  onResetColWidth: (col: number) => void
  onCommitRowHeight: (row: number, px: number) => void
  onDragStateChange?: (dragging: boolean) => void
}

export interface TableResizeController {
  isDragging: () => boolean
  destroy: () => void
}

type ResizeHit =
  | { kind: 'col'; col: number; edgeClientX: number }
  | { kind: 'row'; row: number; edgeClientY: number }

const RESIZE_EDGE_INNER_PX = 6
const RESIZE_EDGE_OUTER_PX = 2

/** Applies manual row height (px) to a single `<tr>` and its cells. In CSS
 * tables `height` on `tr`/`td`/`th` behaves as a minimum height — taller wrapped
 * text naturally expands the row without ever clipping content. */
export function applyRowHeight(tr: HTMLElement, px: number | null): boolean {
  const val = px !== null ? `${px}px` : ''
  let changed = false
  if (tr.style.height !== val) {
    tr.style.height = val
    changed = true
  }
  const cells = tr.children
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i] as HTMLElement
    if (cell.style.height !== val) {
      cell.style.height = val
      changed = true
    }
  }
  return changed
}

/** Applies all manual row height overrides for a table (and clears rows without
 * an override back to the CSS default `1.9em`). Returns true if any DOM style changed. */
export function applyRowHeights(table: HTMLElement, ov?: TableLayoutOverride | null): boolean {
  const trs = table.querySelectorAll<HTMLElement>('tr')
  let changed = false
  for (let r = 0; r < trs.length; r++) {
    const raw = ov?.rows?.[String(r)]
    const px = raw !== undefined ? clampRowHeight(raw) : null
    if (applyRowHeight(trs[r], px)) changed = true
  }
  return changed
}

function hitTestResizeBorder(
  table: HTMLElement,
  clientX: number,
  clientY: number,
  target: EventTarget | null,
): ResizeHit | null {
  if (!(target instanceof HTMLElement)) return null
  const cell = target.closest<HTMLElement>('.wb-table-cell')
  if (!cell || !table.contains(cell)) return null
  const rect = cell.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null

  const col = Number(cell.dataset.col)
  const row = Number(cell.dataset.row)

  // Column right inner border takes priority at cell corners.
  if (
    Number.isInteger(col) &&
    col >= 0 &&
    clientX >= rect.right - RESIZE_EDGE_INNER_PX &&
    clientX <= rect.right + RESIZE_EDGE_OUTER_PX
  ) {
    return { kind: 'col', col, edgeClientX: rect.right }
  }

  // Row bottom inner border.
  if (
    Number.isInteger(row) &&
    row >= 0 &&
    clientY >= rect.bottom - RESIZE_EDGE_INNER_PX &&
    clientY <= rect.bottom + RESIZE_EDGE_OUTER_PX
  ) {
    return { kind: 'row', row, edgeClientY: rect.bottom }
  }

  return null
}

export function attachTableResize(host: TableResizeHost): TableResizeController {
  const {
    wrap,
    scrollBox,
    table,
    getView,
    onCommitColWidth,
    onResetColWidth,
    onCommitRowHeight,
    onDragStateChange,
  } = host

  const guide = document.createElement('div')
  guide.className = 'wb-table-resize-guide'
  guide.setAttribute('aria-hidden', 'true')
  wrap.appendChild(guide)

  let dragging = false
  let activeCleanup: (() => void) | null = null
  let measureRaf: number | null = null
  // Track consecutive primary pointerdowns on a column border because calling
  // `preventDefault()` on `pointerdown` suppresses compatibility `dblclick`
  // mouse events in WebKit (W3C Pointer Events §11).
  let lastColDown: { col: number; time: number; x: number; y: number } | null = null
  const DBLCLICK_MAX_MS = 400
  const DBLCLICK_MAX_DIST_PX = 6

  function hideGuide(): void {
    guide.classList.remove('is-visible', 'is-dragging', 'is-col', 'is-row')
  }

  function showColGuide(edgeClientX: number, isActiveDrag: boolean): void {
    const wrapRect = wrap.getBoundingClientRect()
    const scrollRect = scrollBox.getBoundingClientRect()
    const tableRect = table.getBoundingClientRect()
    if (tableRect.height <= 0) {
      hideGuide()
      return
    }
    const clampedX = Math.min(Math.max(edgeClientX, scrollRect.left), scrollRect.right)
    guide.style.left = `${clampedX - wrapRect.left - 1}px`
    guide.style.top = `${tableRect.top - wrapRect.top}px`
    guide.style.width = '2px'
    guide.style.height = `${tableRect.height}px`
    guide.classList.remove('is-row')
    guide.classList.add('is-visible', 'is-col')
    guide.classList.toggle('is-dragging', isActiveDrag)
  }

  function showRowGuide(edgeClientY: number, isActiveDrag: boolean): void {
    const wrapRect = wrap.getBoundingClientRect()
    const scrollRect = scrollBox.getBoundingClientRect()
    const tableRect = table.getBoundingClientRect()
    if (tableRect.width <= 0) {
      hideGuide()
      return
    }
    const visLeft = Math.max(tableRect.left, scrollRect.left) - wrapRect.left
    const visRight = Math.min(tableRect.right, scrollRect.right) - wrapRect.left
    guide.style.left = `${visLeft}px`
    guide.style.top = `${edgeClientY - wrapRect.top - 1}px`
    guide.style.width = `${Math.max(0, visRight - visLeft)}px`
    guide.style.height = '2px'
    guide.classList.remove('is-col')
    guide.classList.add('is-visible', 'is-row')
    guide.classList.toggle('is-dragging', isActiveDrag)
  }

  function clearHoverState(): void {
    if (dragging) return
    delete table.dataset.resizeCursor
    hideGuide()
  }

  function scheduleMeasure(): void {
    if (measureRaf !== null) return
    measureRaf = requestAnimationFrame(() => {
      measureRaf = null
      if (wrap.isConnected) getView().requestMeasure()
    })
  }

  function cancelMeasureRaf(): void {
    if (measureRaf !== null) {
      cancelAnimationFrame(measureRaf)
      measureRaf = null
    }
  }

  const onTablePointerMove = (e: PointerEvent) => {
    if (dragging) return
    const hit = hitTestResizeBorder(table, e.clientX, e.clientY, e.target)
    if (!hit) {
      clearHoverState()
      return
    }
    table.dataset.resizeCursor = hit.kind
    if (hit.kind === 'col') showColGuide(hit.edgeClientX, false)
    else showRowGuide(hit.edgeClientY, false)
  }

  const onTablePointerLeave = () => {
    lastColDown = null
    clearHoverState()
  }

  const onTableDblClick = (e: MouseEvent) => {
    const hit = hitTestResizeBorder(table, e.clientX, e.clientY, e.target)
    if (!hit || hit.kind !== 'col') return
    e.preventDefault()
    e.stopPropagation()
    lastColDown = null
    clearHoverState()
    onResetColWidth(hit.col)
    getView().requestMeasure()
  }

  const onTablePointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return
    const hit = hitTestResizeBorder(table, e.clientX, e.clientY, e.target)
    if (!hit) {
      lastColDown = null
      return
    }

    e.preventDefault()
    e.stopPropagation()

    if (hit.kind === 'col') {
      const now = Date.now()
      const isDoubleTap =
        e.detail >= 2 ||
        (lastColDown !== null &&
          lastColDown.col === hit.col &&
          now - lastColDown.time <= DBLCLICK_MAX_MS &&
          Math.abs(e.clientX - lastColDown.x) <= DBLCLICK_MAX_DIST_PX &&
          Math.abs(e.clientY - lastColDown.y) <= DBLCLICK_MAX_DIST_PX)
      if (isDoubleTap) {
        lastColDown = null
        clearHoverState()
        onResetColWidth(hit.col)
        getView().requestMeasure()
        return
      }
      lastColDown = { col: hit.col, time: now, x: e.clientX, y: e.clientY }
    } else {
      lastColDown = null
    }

    const pointerId = e.pointerId
    if (typeof table.setPointerCapture === 'function') {
      try {
        table.setPointerCapture(pointerId)
      } catch {
        // Synthetic events in jsdom without an active pointer id safely fall back to window listeners.
      }
    }

    dragging = true
    onDragStateChange?.(true)
    table.dataset.resizeCursor = hit.kind
    document.body.classList.add(hit.kind === 'col' ? 'wb-resizing-col' : 'wb-resizing-row')

    let moved = false

    if (hit.kind === 'col') {
      const colgroup = table.querySelector('colgroup')
      const colEl = colgroup?.children[hit.col] as HTMLElement | undefined
      const headerCell = table.querySelector<HTMLElement>(
        `tr:first-child > [data-col="${hit.col}"]`,
      )
      const startWidth =
        (colEl ? parseFloat(colEl.style.width) : NaN) ||
        headerCell?.getBoundingClientRect().width ||
        100
      const startTotal =
        parseFloat(table.style.width) || table.getBoundingClientRect().width || startWidth
      const startX = e.clientX
      let currentWidth = clampColWidth(startWidth) ?? Math.round(startWidth)

      showColGuide(hit.edgeClientX, true)

      const onMove = (ev: PointerEvent) => {
        const delta = ev.clientX - startX
        if (!moved && Math.abs(delta) < 1) return
        moved = true
        lastColDown = null
        const next = clampColWidth(startWidth + delta)
        if (next === null) return
        currentWidth = next
        if (colEl) colEl.style.width = `${next}px`
        table.style.width = `${Math.round(startTotal - startWidth + next)}px`
        const cellRect = headerCell?.getBoundingClientRect()
        showColGuide(cellRect && cellRect.width > 0 ? cellRect.right : ev.clientX, true)
      }

      const finish = () => {
        cleanup()
        if (moved) {
          onCommitColWidth(hit.col, currentWidth)
          // Narrowing a column can wrap cell text and change total table height.
          getView().requestMeasure()
        }
      }

      const cleanup = () => {
        dragging = false
        onDragStateChange?.(false)
        document.body.classList.remove('wb-resizing-col', 'wb-resizing-row')
        delete table.dataset.resizeCursor
        hideGuide()
        if (typeof table.releasePointerCapture === 'function') {
          try {
            table.releasePointerCapture(pointerId)
          } catch {
            // Ignore when pointer capture was not active.
          }
        }
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', finish)
        window.removeEventListener('pointercancel', finish)
        activeCleanup = null
      }

      activeCleanup = cleanup
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', finish)
      window.addEventListener('pointercancel', finish)
      return
    }

    // Row height drag
    const trs = table.querySelectorAll<HTMLElement>('tr')
    const tr = trs[hit.row]
    if (!tr) {
      dragging = false
      onDragStateChange?.(false)
      document.body.classList.remove('wb-resizing-col', 'wb-resizing-row')
      return
    }
    const trRect = tr.getBoundingClientRect()
    const startHeight = trRect.height || parseFloat(tr.style.height) || 36
    const startY = e.clientY
    let currentHeight = clampRowHeight(startHeight) ?? Math.round(startHeight)

    showRowGuide(hit.edgeClientY, true)

    const onMove = (ev: PointerEvent) => {
      const delta = ev.clientY - startY
      if (!moved && Math.abs(delta) < 1) return
      moved = true
      const next = clampRowHeight(startHeight + delta)
      if (next === null) return
      currentHeight = next
      applyRowHeight(tr, next)
      const nextRect = tr.getBoundingClientRect()
      showRowGuide(nextRect.height > 0 ? nextRect.bottom : ev.clientY, true)
      scheduleMeasure()
    }

    const finish = () => {
      cancelMeasureRaf()
      cleanup()
      if (moved) {
        onCommitRowHeight(hit.row, currentHeight)
        getView().requestMeasure()
      }
    }

    const cleanup = () => {
      cancelMeasureRaf()
      dragging = false
      onDragStateChange?.(false)
      document.body.classList.remove('wb-resizing-col', 'wb-resizing-row')
      delete table.dataset.resizeCursor
      hideGuide()
      if (typeof table.releasePointerCapture === 'function') {
        try {
          table.releasePointerCapture(pointerId)
        } catch {
          // Ignore when pointer capture was not active.
        }
      }
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      activeCleanup = null
    }

    activeCleanup = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }

  table.addEventListener('pointermove', onTablePointerMove)
  table.addEventListener('pointerleave', onTablePointerLeave)
  table.addEventListener('pointerdown', onTablePointerDown)
  table.addEventListener('dblclick', onTableDblClick)

  return {
    isDragging: () => dragging,
    destroy() {
      activeCleanup?.()
      cancelMeasureRaf()
      table.removeEventListener('pointermove', onTablePointerMove)
      table.removeEventListener('pointerleave', onTablePointerLeave)
      table.removeEventListener('pointerdown', onTablePointerDown)
      table.removeEventListener('dblclick', onTableDblClick)
      guide.remove()
    },
  }
}
