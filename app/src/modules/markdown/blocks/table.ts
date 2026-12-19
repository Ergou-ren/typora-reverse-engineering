// Table block renderer (ADR 0008 §2.4 phase 1): the whole table is replaced
// by an editable grid — cells are contenteditable and writes go back as
// minimal cell edits, never a table reformat. Reveal policy differs from
// math: an empty caret never reveals a table; only a non-empty selection
// inside it (e.g. a find match) shows raw source.
//
// Staleness design: CM recreates the widget instance on every rebuild, but
// updateDOM keeps the existing DOM — whose event handlers close over the
// construction-time widget. All handlers therefore read state through a
// mutable `live` box stored on the DOM element; updateDOM swaps the box's
// model, so typing several characters in a row always edits the current
// document positions.
import type { ChangeSpec, Text } from '@codemirror/state'
import { WidgetType, type EditorView } from '@codemirror/view'
import { registerBlockRenderer } from './registry'
import { parseTable, cellEdit, addRowChange, type TableModel } from './tableModel'
import { computeColumnWidths, totalTableWidth } from './tableLayout'
import { attachTableChrome, type TableChromeController } from './tableChrome'
import { applyRowHeights, attachTableResize, type TableResizeController } from './tableResize'
import { getTableLayoutStore, tableKeyForModel } from './tableLayoutStore'
import { resolveEffectiveColumnWidths } from './tableResizeState'
import { loadEmojiNames, loadedEmojiNames, looksLikeShortcode } from '../emoji'

interface Live {
  model: TableModel
  view: EditorView
  tableKey?: string
  chrome?: TableChromeController
  resize?: TableResizeController
  unsubscribeLayout?: () => void
}

interface LiveElement extends HTMLElement {
  _wbLive?: Live
}

function shapeOf(model: TableModel): string {
  return `${model.rows.length + 1}x${model.columnCount}`
}

function rowOf(model: TableModel, row: number) {
  return row === 0 ? model.header : model.rows[row - 1]
}

function cellAtPos(table: HTMLElement, row: number, col: number): HTMLElement | null {
  return table.querySelector(`[data-row="${row}"][data-col="${col}"]`)
}

const CELL_SCROLL_PAD = 16

/** Keeps a table cell visible inside its horizontal `.wb-table-scroll` wrapper
 * (falling back to `.wb-table`) and vertical editor scroll container without
 * horizontally scrolling the document. */
export function ensureCellVisible(el: HTMLElement): void {
  const wrap = (el.closest('.wb-table-scroll') ?? el.closest('.wb-table')) as HTMLElement | null
  if (wrap && wrap.scrollWidth > wrap.clientWidth) {
    const wrapRect = wrap.getBoundingClientRect()
    const cellRect = el.getBoundingClientRect()
    if (cellRect.left < wrapRect.left + CELL_SCROLL_PAD) {
      wrap.scrollLeft = Math.max(
        0,
        wrap.scrollLeft - (wrapRect.left + CELL_SCROLL_PAD - cellRect.left),
      )
    } else if (cellRect.right > wrapRect.right - CELL_SCROLL_PAD) {
      // If a cell is wider than the viewport, align its left edge rather than
      // scrolling the start of the cell out of view.
      const delta = cellRect.right - (wrapRect.right - CELL_SCROLL_PAD)
      const maxLeftShift = Math.max(0, cellRect.left - (wrapRect.left + CELL_SCROLL_PAD))
      wrap.scrollLeft += Math.min(delta, maxLeftShift)
    }
  }

  const scroller = el.closest('.wb-editor-scroll, .wb-split-pane') as HTMLElement | null
  if (scroller && scroller.scrollHeight > scroller.clientHeight) {
    const sRect = scroller.getBoundingClientRect()
    const cellRect = el.getBoundingClientRect()
    if (cellRect.top < sRect.top + CELL_SCROLL_PAD) {
      scroller.scrollTop = Math.max(
        0,
        scroller.scrollTop - (sRect.top + CELL_SCROLL_PAD - cellRect.top),
      )
    } else if (cellRect.bottom > sRect.bottom - CELL_SCROLL_PAD) {
      const delta = cellRect.bottom - (sRect.bottom - CELL_SCROLL_PAD)
      const maxTopShift = Math.max(0, cellRect.top - (sRect.top + CELL_SCROLL_PAD))
      scroller.scrollTop += Math.min(delta, maxTopShift)
    }
  } else if (!scroller) {
    el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }
}

function applyColumnWidths(table: HTMLElement, widths: readonly number[]): boolean {
  let changed = false
  const first = table.firstElementChild
  let colgroup: HTMLElement | null =
    first && first.tagName === 'COLGROUP' ? (first as HTMLElement) : table.querySelector('colgroup')
  if (widths.length === 0) {
    if (colgroup) {
      colgroup.remove()
      changed = true
    }
    if (table.style.width !== '') {
      table.style.width = ''
      changed = true
    }
    return changed
  }
  if (!colgroup) {
    colgroup = document.createElement('colgroup')
    colgroup.className = 'wb-table-colgroup'
    table.insertBefore(colgroup, table.firstChild)
    changed = true
  }
  while (colgroup.children.length > widths.length) {
    colgroup.lastElementChild?.remove()
    changed = true
  }
  while (colgroup.children.length < widths.length) {
    colgroup.appendChild(document.createElement('col'))
    changed = true
  }
  for (let c = 0; c < widths.length; c++) {
    const col = colgroup.children[c] as HTMLElement
    const w = `${widths[c]}px`
    if (col.style.width !== w) {
      col.style.width = w
      changed = true
    }
  }
  const total = `${totalTableWidth(widths)}px`
  if (table.style.width !== total) {
    table.style.width = total
    changed = true
  }
  return changed
}

function focusCell(table: HTMLElement, row: number, col: number, atStart = false): boolean {
  const el = cellAtPos(table, row, col)
  if (!el) return false
  el.focus({ preventScroll: true })
  const sel = window.getSelection()
  if (sel) {
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(atStart)
    sel.removeAllRanges()
    sel.addRange(range)
  }
  ensureCellVisible(el)
  return true
}

// Locate the live grid element for the table block starting near
// `tableFrom`. Widget DOM can be recreated by CM after a shape-changing
// edit, so handlers must never hold on to a stale element — look the grid
// up fresh through this helper instead.
function findGrid(view: EditorView, tableFrom: number, tableTo: number): HTMLElement | null {
  for (const el of Array.from(view.dom.querySelectorAll<HTMLElement>('.wb-table'))) {
    const pos = view.posAtDOM(el)
    if (pos < tableFrom - 1 || pos > tableTo + 1) continue
    return el.querySelector('.wb-table-grid') as HTMLElement | null
  }
  return null
}

let plaintextOnlySupported: boolean | null = null
function setCellEditable(el: HTMLElement): void {
  if (plaintextOnlySupported === null) {
    const probe = document.createElement('div')
    probe.contentEditable = 'plaintext-only'
    plaintextOnlySupported = probe.contentEditable === 'plaintext-only'
  }
  // plaintext-only where supported; otherwise plain contenteditable — the
  // paste handler strips formatting either way.
  el.contentEditable = plaintextOnlySupported ? 'plaintext-only' : 'true'
}

function gridTable(el: HTMLElement): HTMLElement | null {
  return el.closest('.wb-table-grid')
}

function commitCell(el: HTMLElement, live: Live): void {
  const row = Number(el.dataset.row)
  const col = Number(el.dataset.col)
  const text = el.textContent ?? ''
  const model = live.model
  const cur = rowOf(model, row)?.cells[col]
  el.dataset.rawText = text
  if (!cur || cur.text === text) return
  live.view.dispatch({
    changes: cellEdit(model, row, col, text),
    userEvent: 'input.type',
    // Cursor at the table start: nothing scrolls away, and undo restores
    // don't fight the widget for selection.
    selection: { anchor: Math.min(model.from, live.view.state.doc.length) },
  })
}

export interface ExitBelowPlan {
  changes?: ChangeSpec
  anchor: number
}

/** Computes the minimal change + caret position to exit below a table into its
 * own empty paragraph line, keeping at least one blank line after the table
 * (GFM merges a non-blank line immediately following a table into it) and at
 * least one blank line before any following block so typing/pasting never
 * corrupts an adjacent paragraph, heading, or table. */
export function exitBelowPlan(doc: Text, tableTo: number): ExitBelowPlan {
  const lastLine = doc.lineAt(Math.min(Math.max(tableTo - 1, 0), doc.length))
  let blankCount = 0
  while (
    lastLine.number + blankCount < doc.lines &&
    doc.line(lastLine.number + blankCount + 1).text.trim() === ''
  ) {
    blankCount++
  }
  const hasFollowingContent = lastLine.number + blankCount < doc.lines
  // Need blank separator (N+1) + empty caret line (N+2), plus another blank
  // separator (N+3) when non-empty content follows.
  const needed = (hasFollowingContent ? 3 : 2) - blankCount
  if (needed <= 0) {
    return { anchor: doc.line(lastLine.number + 2).from }
  }
  if (blankCount === 0) {
    return {
      changes: { from: lastLine.to, to: lastLine.to, insert: '\n'.repeat(needed) },
      anchor: lastLine.to + 2,
    }
  }
  if (blankCount === 1) {
    const firstBlank = doc.line(lastLine.number + 1)
    return {
      changes: { from: firstBlank.to, to: firstBlank.to, insert: '\n'.repeat(needed) },
      anchor: firstBlank.to + 1,
    }
  }
  // blankCount === 2 && hasFollowingContent (needed === 1): keep line N+2 as
  // the empty caret line and insert one blank separator after it.
  const caretLine = doc.line(lastLine.number + 2)
  return {
    changes: { from: caretLine.to, to: caretLine.to, insert: '\n' },
    anchor: caretLine.from,
  }
}

export function exitBelow(live: Live): void {
  const view = live.view
  const plan = exitBelowPlan(view.state.doc, live.model.to)
  view.dispatch({
    ...(plan.changes ? { changes: plan.changes } : {}),
    selection: { anchor: plan.anchor },
  })
  view.focus()
}

function exitAbove(live: Live): void {
  const view = live.view
  const from = live.model.from
  if (from <= 0) {
    view.dispatch({ selection: { anchor: 0 } })
  } else {
    const line = view.state.doc.lineAt(Math.max(from - 1, 0))
    view.dispatch({ selection: { anchor: line.to } })
  }
  view.focus()
}

export function handleCellKey(el: HTMLElement, e: KeyboardEvent, live: Live): boolean {
  // Never swallow modified shortcuts (Cmd/Alt/Ctrl); let the command system
  // handle e.g. Cmd-Enter (insertRowBelow), Alt-Up/Down (moveRowUp/Down),
  // Ctrl-Tab (shelf switcher), and Cmd-Z/Shift-Cmd-Z (undo/redo).
  if (e.metaKey || e.altKey || e.ctrlKey) return false
  const table = gridTable(el)
  if (!table) return false
  const row = Number(el.dataset.row)
  const col = Number(el.dataset.col)
  const rows = live.model.rows.length // body rows; header is row 0
  const cols = live.model.columnCount
  const flat = row * cols + col
  const flatMax = (rows + 1) * cols - 1

  if (e.key === 'Tab') {
    if (!e.shiftKey && flat === flatMax) {
      // Last cell: append a row, then focus its first cell once the rescan
      // has rebuilt/updated the grid.
      const view = live.view
      const { from, to } = live.model
      view.dispatch({
        changes: addRowChange(live.model, rows),
        userEvent: 'input.type',
      })
      // Shape changed ⇒ updateDOM returned false ⇒ CM recreated the grid
      // DOM; the `table` element we closed over is detached. Re-locate the
      // new grid after the measure and focus its new row.
      const focusNewRow = (retried: boolean) => {
        view.requestMeasure({
          read: () => findGrid(view, from, to),
          write: (grid) => {
            if (grid) {
              focusCell(grid, rows + 1, 0)
            } else if (!retried) {
              requestAnimationFrame(() => focusNewRow(true))
            }
          },
        })
      }
      focusNewRow(false)
      return true
    }
    const next = e.shiftKey ? flat - 1 : flat + 1
    if (next < 0) {
      exitAbove(live)
      return true
    }
    if (next > flatMax) return false
    return focusCell(table, Math.floor(next / cols), next % cols)
  }
  // Only Tab allows Shift (Shift+Tab); Shift+Enter/Arrows/Escape fall through
  // so text selection and custom command bindings work natively.
  if (e.shiftKey) return false
  if (e.key === 'Enter') {
    if (row < rows) return focusCell(table, row + 1, col)
    exitBelow(live)
    return true
  }
  if (e.key === 'Escape') {
    exitBelow(live)
    return true
  }
  if (e.key === 'ArrowDown') {
    if (row === rows) {
      exitBelow(live)
      return true
    }
    return focusCell(table, row + 1, col)
  }
  if (e.key === 'ArrowUp') {
    if (row === 0) {
      exitAbove(live)
      return true
    }
    return focusCell(table, row - 1, col)
  }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const sel = window.getSelection()
    const len = el.textContent?.length ?? 0
    if (!sel || sel.rangeCount === 0) return false
    if (e.key === 'ArrowLeft' && sel.anchorOffset === 0 && flat > 0) {
      const prev = flat - 1
      return focusCell(table, Math.floor(prev / cols), prev % cols)
    }
    if (e.key === 'ArrowRight' && sel.anchorOffset >= len && flat < flatMax) {
      const next = flat + 1
      return focusCell(table, Math.floor(next / cols), next % cols)
    }
  }
  return false
}

// The renderer is lazy-loaded (dynamic import) on first table render so
// renderHtml/entities/DOMPurify stay out of the startup chunk; cells show
// raw text until it arrives, then unfocused cells re-render.
type CellRenderer = (text: string) => string
let cellRenderer: CellRenderer | null = null
let cellRendererLoading = false
/** Every view that rendered cells while the renderer was loading. All of them
 * re-render when it arrives — a second card opened during the load must not be
 * left on raw text. */
const cellViewsWaiting = new Set<EditorView>()

function ensureCellRenderer(view: EditorView): void {
  if (cellRenderer) return
  cellViewsWaiting.add(view)
  if (cellRendererLoading) return
  cellRendererLoading = true
  void import('./cellRender')
    .then((mod) => {
      cellRenderer = mod.renderCellHtml
      // Re-render every unfocused cell now that real rendering exists.
      for (const v of cellViewsWaiting) refreshCells(v)
      cellViewsWaiting.clear()
    })
    .catch(() => {
      // Leave the renderer unset; the next table render retries.
      cellRendererLoading = false
      cellViewsWaiting.clear()
    })
}

/** Re-renders the unfocused cells of one view. Skipped once the view is gone:
 * EditorView.destroy() removes the DOM, so no parent means the card is closed.
 * A view inside a detached container still has a parent and is refreshed. */
function refreshCells(view: EditorView): void {
  if (!view.dom.parentNode) return
  for (const el of Array.from(view.dom.querySelectorAll<HTMLElement>('.wb-table-cell'))) {
    if (document.activeElement !== el) syncCellDisplay(el, view)
  }
}

function cellIsFocused(el: HTMLElement): boolean {
  return document.activeElement === el
}

// gemoji loads on demand (ADR 0012 §2.2). Cells keep shortcodes literal until
// the name table lands, so each editor that showed one re-renders its own grids
// when it arrives. Keyed by view: the load is cached in emoji.ts, so every view
// subscribes once and the load still happens once.
const emojiWaits = new WeakMap<EditorView, true>()

function requestEmojiNames(view: EditorView): void {
  if (emojiWaits.has(view)) return
  emojiWaits.set(view, true)
  void loadEmojiNames().then((names) => {
    if (!names) return // load failed: the source stays as written
    refreshCells(view)
  })
}

/** Shows the cell in its unfocused (rendered) or focused (raw) form. Until
 * the lazy renderer arrives, unfocused cells show raw text (phase-1 style). */
function syncCellDisplay(el: HTMLElement, view: EditorView): void {
  const raw = el.dataset.rawText ?? ''
  if (cellIsFocused(el)) {
    if (!el.dataset.rawShown) {
      el.textContent = raw
      el.dataset.rawShown = '1'
    }
    return
  }
  delete el.dataset.rawShown
  // Ask for the name table before the renderer check: a view can render its
  // cells while the lazy cellRenderer is still loading, and it must still
  // subscribe to the emoji load.
  if (!loadedEmojiNames() && looksLikeShortcode(raw)) requestEmojiNames(view)
  if (!cellRenderer) {
    if ((el.textContent ?? '') !== raw) el.textContent = raw
    return
  }
  const html = cellRenderer(raw)
  if (el.innerHTML !== html) el.innerHTML = html
}

function attachCellHandlers(el: HTMLElement, live: Live): void {
  let composing = false
  el.addEventListener('compositionstart', () => {
    composing = true
  })
  el.addEventListener('compositionend', () => {
    composing = false
    commitCell(el, live)
  })
  el.addEventListener('beforeinput', (e) => {
    // Cells are single-line: block native line-break/paragraph insertion at
    // the input layer (e.g. unbound Shift+Enter) so keydown still reaches the
    // command dispatcher for custom remaps while no unpersisted <br> enters DOM.
    if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') {
      e.preventDefault()
    }
  })
  el.addEventListener('input', () => {
    if (!composing) commitCell(el, live)
  })
  el.addEventListener('paste', (e) => {
    e.preventDefault()
    const text = (e.clipboardData?.getData('text/plain') ?? '').replace(/\r?\n/g, ' ')
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return
    const range = sel.getRangeAt(0)
    range.deleteContents()
    const node = document.createTextNode(text)
    range.insertNode(node)
    range.setStartAfter(node)
    range.collapse(true)
    sel.removeAllRanges()
    sel.addRange(range)
    commitCell(el, live)
  })
  el.addEventListener('keydown', (e) => {
    if (handleCellKey(el, e, live)) {
      e.preventDefault()
      e.stopPropagation()
    }
  })
  // Rendered ↔ raw switching: focus shows the raw Markdown text (caret at
  // the end), blur commits and re-renders.
  el.addEventListener('focusin', () => {
    if (!el.dataset.rawShown) {
      el.textContent = el.dataset.rawText ?? ''
      el.dataset.rawShown = '1'
      const sel = window.getSelection()
      if (sel && el.firstChild) {
        sel.collapse(el.firstChild, (el.textContent ?? '').length)
      }
      live.view.requestMeasure()
    }
    live.chrome?.refreshToolbar({
      row: Number(el.dataset.row),
      col: Number(el.dataset.col),
    })
  })
  el.addEventListener('focusout', (e) => {
    commitCell(el, live)
    syncCellDisplay(el, live.view)
    live.view.requestMeasure()
    const nextEl = (e as FocusEvent).relatedTarget
    const table = gridTable(el)
    if (
      table &&
      nextEl instanceof HTMLElement &&
      table.contains(nextEl) &&
      nextEl.classList.contains('wb-table-cell')
    ) {
      live.chrome?.refreshToolbar({
        row: Number(nextEl.dataset.row),
        col: Number(nextEl.dataset.col),
      })
    } else {
      live.chrome?.refreshToolbar(null)
    }
  })
  // Links in the rendered view must not navigate — clicking focuses.
  el.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('a')) e.preventDefault()
  })
}

function applyTableLayoutForLive(live: Live, table: HTMLElement, focusedRow?: number): boolean {
  const store = getTableLayoutStore(live.view)
  const ov = store.get(live.tableKey ?? '')
  const effectiveWidths = resolveEffectiveColumnWidths(
    computeColumnWidths(live.model, { includeRow: focusedRow }),
    ov,
  )
  const colsChanged = applyColumnWidths(table, effectiveWidths)
  const rowsChanged = applyRowHeights(table, ov)
  live.chrome?.refreshToolbar()
  return colsChanged || rowsChanged
}

class TableWidget extends WidgetType {
  constructor(readonly model: TableModel) {
    super()
  }
  eq(other: TableWidget): boolean {
    if (!(other instanceof TableWidget)) return false
    if (shapeOf(other.model) !== shapeOf(this.model)) return false
    if (other.model.from !== this.model.from || other.model.to !== this.model.to) return false
    for (let c = 0; c < this.model.columnCount; c++) {
      if ((this.model.align[c] ?? 'none') !== (other.model.align[c] ?? 'none')) return false
    }
    const a = [this.model.header, ...this.model.rows]
    const b = [other.model.header, ...other.model.rows]
    for (let r = 0; r < a.length; r++) {
      for (let c = 0; c < this.model.columnCount; c++) {
        if (a[r].cells[c]?.text !== b[r].cells[c]?.text) return false
      }
    }
    return true
  }

  toDOM(view: EditorView): HTMLElement {
    ensureCellRenderer(view)
    const readOnly = view.state.readOnly
    const model = this.model
    const store = getTableLayoutStore(view)
    const tableKey = tableKeyForModel(view.state, model)
    const live: Live = { model, view, tableKey }
    const wrap = document.createElement('div') as LiveElement
    wrap.className = readOnly ? 'wb-table wb-table-readonly' : 'wb-table'
    wrap._wbLive = live
    const scrollBox = document.createElement('div')
    scrollBox.className = 'wb-table-scroll'
    const table = document.createElement('table')
    table.className = 'wb-table-grid'
    const initialOv = store.get(tableKey)
    applyColumnWidths(table, resolveEffectiveColumnWidths(computeColumnWidths(model), initialOv))
    const alignOf = (c: number) => model.align[c] ?? 'none'
    const buildRow = (row: number, header: boolean) => {
      const tr = document.createElement('tr')
      for (let c = 0; c < model.columnCount; c++) {
        const el = document.createElement(header ? 'th' : 'td')
        if (!readOnly) setCellEditable(el)
        el.className = 'wb-table-cell'
        const align = alignOf(c)
        if (align !== 'none') el.style.textAlign = align
        el.dataset.row = String(row)
        el.dataset.col = String(c)
        const cell = rowOf(model, row)?.cells[c]
        el.dataset.rawText = cell && !cell.missing ? cell.text : ''
        syncCellDisplay(el, view)
        if (!readOnly) attachCellHandlers(el, live)
        tr.appendChild(el)
      }
      return tr
    }
    table.appendChild(buildRow(0, true))
    for (let r = 1; r <= model.rows.length; r++) table.appendChild(buildRow(r, false))
    applyRowHeights(table, initialOv)
    scrollBox.appendChild(table)
    wrap.appendChild(scrollBox)
    live.unsubscribeLayout = store.subscribe(() => {
      if (!wrap.isConnected) return
      if (live.resize?.isDragging()) return
      const changed = applyTableLayoutForLive(live, table)
      if (changed) live.view.requestMeasure()
    })
    if (!readOnly) {
      live.resize = attachTableResize({
        wrap,
        scrollBox,
        table,
        getView: () => live.view,
        onCommitColWidth: (col, px) => {
          if (live.tableKey) getTableLayoutStore(live.view).setColWidth(live.tableKey, col, px)
        },
        onResetColWidth: (col) => {
          if (live.tableKey) getTableLayoutStore(live.view).resetColWidth(live.tableKey, col)
        },
        onCommitRowHeight: (row, px) => {
          if (live.tableKey) getTableLayoutStore(live.view).setRowHeight(live.tableKey, row, px)
        },
        onDragStateChange: (isDragging) => {
          if (isDragging) live.chrome?.hidePlus()
        },
      })
      live.chrome = attachTableChrome({
        wrap,
        scrollBox,
        table,
        getModel: () => live.model,
        getView: () => live.view,
        refocusCell,
        commitActiveCell: () => {
          const active = document.activeElement
          if (
            active instanceof HTMLElement &&
            table.contains(active) &&
            active.classList.contains('wb-table-cell')
          ) {
            commitCell(active, live)
          }
        },
        hasLayoutOverrides: () =>
          Boolean(live.tableKey && getTableLayoutStore(live.view).hasOverrides(live.tableKey)),
        onResetSizes: () => {
          if (live.tableKey) getTableLayoutStore(live.view).resetTable(live.tableKey)
          live.view.requestMeasure()
        },
        isResizing: () => Boolean(live.resize?.isDragging()),
      })
    }
    return wrap
  }

  updateDOM(dom: HTMLElement, view: EditorView): boolean {
    const wrap = dom as LiveElement
    const table = wrap.querySelector('.wb-table-grid') as HTMLElement | null
    const live = wrap._wbLive
    if (!table || !live) return false
    const readOnly = view.state.readOnly
    if (wrap.classList.contains('wb-table-readonly') !== readOnly) return false
    // Shape change (rows/cols added or removed): recreate from scratch.
    const trs = table.querySelectorAll('tr')
    if (trs.length !== this.model.rows.length + 1) return false
    if ((trs[0]?.querySelectorAll('[data-col]').length ?? 0) !== this.model.columnCount) {
      return false
    }
    // Rewrite only cells whose text or alignment differs — during typing none
    // do (the user typed it there); after undo/redo or alignment edits the
    // changed cells refresh in place with focus kept and caret clamped.
    const allRows = [this.model.header, ...this.model.rows]
    const prevRows = [live.model.header, ...live.model.rows]
    let contentChanged = false
    let focusedRow: number | undefined
    table.querySelectorAll<HTMLElement>('[data-row][data-col]').forEach((el) => {
      const r = Number(el.dataset.row)
      const c = Number(el.dataset.col)
      const cell = allRows[r]?.cells[c]
      if (!cell) return
      const wantAlign = this.model.align[c] ?? 'none'
      const cssAlign = wantAlign === 'none' ? '' : wantAlign
      if (el.style.textAlign !== cssAlign) el.style.textAlign = cssAlign
      const want = cell.missing ? '' : cell.text
      const prevCell = prevRows[r]?.cells[c]
      const prevWant = !prevCell || prevCell.missing ? '' : prevCell.text
      if (prevWant !== want) contentChanged = true
      const focused = !readOnly && document.activeElement === el
      if (focused) focusedRow = r
      if ((el.dataset.rawText ?? '') !== want) {
        const offset = focused ? (window.getSelection()?.anchorOffset ?? 0) : 0
        el.dataset.rawText = want
        if (focused) {
          el.textContent = want
          const sel = window.getSelection()
          if (sel) {
            if (el.firstChild) {
              sel.collapse(el.firstChild, Math.min(offset, want.length))
            } else {
              sel.collapse(el, 0)
            }
          }
        } else {
          syncCellDisplay(el, view)
        }
      }
    })
    // Re-key manual layout overrides smoothly when header text is edited in place.
    const store = getTableLayoutStore(view)
    const nextKey = tableKeyForModel(view.state, this.model)
    if (live.tableKey && nextKey && live.tableKey !== nextKey) {
      store.rekey(live.tableKey, nextKey)
      live.tableKey = nextKey
    } else if (!live.tableKey && nextKey) {
      live.tableKey = nextKey
    }
    if (contentChanged) {
      const ov = store.get(live.tableKey ?? '')
      const widths = resolveEffectiveColumnWidths(
        computeColumnWidths(this.model, { includeRow: focusedRow }),
        ov,
      )
      const colsChanged = applyColumnWidths(table, widths)
      const rowsChanged = applyRowHeights(table, ov)
      if (colsChanged || rowsChanged) view.requestMeasure()
    }
    // Rebind: handlers read through the live box, so swapping the model is
    // enough — positions for the next keystroke are current.
    live.model = this.model
    live.view = view
    live.chrome?.refreshToolbar()
    return true
  }

  destroy(dom: HTMLElement): void {
    const live = (dom as LiveElement)._wbLive
    live?.unsubscribeLayout?.()
    live?.resize?.destroy()
    live?.chrome?.destroy()
  }

  ignoreEvent(): boolean {
    // Everything inside the grid is handled natively/by the cells — CM must
    // not treat clicks or keys here as editor interaction.
    return true
  }
}

registerBlockRenderer({
  kind: 'table',
  nodeName: 'Table',
  extract(state, from, to) {
    return { model: parseTable(state.doc, from, to) }
  },
  contentStart(_state, block) {
    return block.from
  },
  render(_state, block) {
    const model = block.data.model as TableModel | null
    if (!model) {
      // Unparseable table — render an empty inert grid rather than crash.
      const row = {
        cells: [],
        lineFrom: block.from,
        lineTo: block.to,
        insertPos: block.from,
        trailingPipe: false,
      }
      return new TableWidget({
        from: block.from,
        to: block.to,
        header: row,
        delimiter: row,
        align: [],
        rows: [],
        columnCount: 0,
      })
    }
    return new TableWidget(model)
  },
  reveal(sel, block) {
    // Tables never reveal for an empty caret — only a non-empty eligible
    // range lying inside the table (e.g. a find match) reveals raw source.
    return sel.some((r) => r.from !== r.to && r.from >= block.from && r.to <= block.to)
  },
  enter(view, block, direction) {
    const v = view as EditorView
    const model = block.data.model as TableModel | null
    if (!model) return false
    const grid = findGrid(v, block.from, block.to)
    if (!grid) return false
    if (direction === 'down' || direction === 'right') {
      return focusCell(grid, 0, 0, true)
    }
    return focusCell(grid, model.rows.length, 0, true)
  },
})

/** Finds the focused table cell inside the editor, if any. The live box on
 * the wrapper carries the current model + view. */
export function focusedTableCell(editorDom: HTMLElement): {
  live: Live
  row: number
  col: number
  el: HTMLElement
} | null {
  const active = document.activeElement
  if (!(active instanceof HTMLElement)) return null
  if (!editorDom.contains(active)) return null
  if (!active.classList.contains('wb-table-cell')) return null
  const wrap = active.closest('.wb-table') as LiveElement | null
  if (!wrap?._wbLive) return null
  return {
    live: wrap._wbLive,
    row: Number(active.dataset.row),
    col: Number(active.dataset.col),
    el: active,
  }
}

/** Re-focuses the logically corresponding cell after a structural edit —
 * the grid DOM may have been recreated, so look it up fresh. */
export function refocusCell(
  view: EditorView,
  from: number,
  to: number,
  row: number,
  col: number,
): void {
  const attempt = (retried: boolean) => {
    view.requestMeasure({
      read: () => findGrid(view, from, to),
      write: (grid) => {
        if (grid) focusCell(grid, row, col)
        else if (!retried) requestAnimationFrame(() => attempt(true))
      },
    })
  }
  attempt(false)
}
