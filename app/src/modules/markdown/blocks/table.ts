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
import { WidgetType, type EditorView } from '@codemirror/view'
import { registerBlockRenderer } from './registry'
import { parseTable, cellEdit, addRowChange, type TableModel } from './tableModel'

interface Live {
  model: TableModel
  view: EditorView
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

function focusCell(table: HTMLElement, row: number, col: number, atStart = false): boolean {
  const el = cellAtPos(table, row, col)
  if (!el) return false
  el.focus()
  const sel = window.getSelection()
  if (sel) {
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(atStart)
    sel.removeAllRanges()
    sel.addRange(range)
  }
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
  if (!cur || cur.text === text) return
  live.view.dispatch({
    changes: cellEdit(model, row, col, text),
    userEvent: 'input.type',
    // Cursor at the table start: nothing scrolls away, and undo restores
    // don't fight the widget for selection.
    selection: { anchor: Math.min(model.from, live.view.state.doc.length) },
  })
}

function exitBelow(live: Live): void {
  const view = live.view
  const docLen = view.state.doc.length
  const lineEnd = live.model.to
  if (lineEnd >= docLen) {
    // No line after the table — insert one and put the caret there.
    view.dispatch({
      changes: { from: docLen, to: docLen, insert: '\n' },
      selection: { anchor: docLen + 1 },
    })
  } else {
    view.dispatch({ selection: { anchor: Math.min(lineEnd + 1, docLen) } })
  }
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

function handleCellKey(el: HTMLElement, e: KeyboardEvent, live: Live): boolean {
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

function attachCellHandlers(el: HTMLElement, live: Live): void {
  let composing = false
  el.addEventListener('compositionstart', () => {
    composing = true
  })
  el.addEventListener('compositionend', () => {
    composing = false
    commitCell(el, live)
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
}

class TableWidget extends WidgetType {
  constructor(readonly model: TableModel) {
    super()
  }
  eq(other: TableWidget): boolean {
    if (!(other instanceof TableWidget)) return false
    if (shapeOf(other.model) !== shapeOf(this.model)) return false
    if (other.model.from !== this.model.from || other.model.to !== this.model.to) return false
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
    const live: Live = { model: this.model, view }
    const wrap = document.createElement('div') as LiveElement
    wrap.className = 'wb-table'
    wrap._wbLive = live
    const table = document.createElement('table')
    table.className = 'wb-table-grid'
    const model = this.model
    const alignOf = (c: number) => model.align[c] ?? 'none'
    const buildRow = (row: number, header: boolean) => {
      const tr = document.createElement('tr')
      for (let c = 0; c < model.columnCount; c++) {
        const el = document.createElement(header ? 'th' : 'td')
        setCellEditable(el)
        el.className = 'wb-table-cell'
        const align = alignOf(c)
        if (align !== 'none') el.style.textAlign = align
        el.dataset.row = String(row)
        el.dataset.col = String(c)
        const cell = rowOf(model, row)?.cells[c]
        el.textContent = cell && !cell.missing ? cell.text : ''
        attachCellHandlers(el, live)
        tr.appendChild(el)
      }
      return tr
    }
    table.appendChild(buildRow(0, true))
    for (let r = 1; r <= model.rows.length; r++) table.appendChild(buildRow(r, false))
    wrap.appendChild(table)
    return wrap
  }

  updateDOM(dom: HTMLElement, _view: EditorView): boolean {
    const wrap = dom as LiveElement
    const table = wrap.querySelector('.wb-table-grid') as HTMLElement | null
    const live = wrap._wbLive
    if (!table || !live) return false
    // Shape change (rows/cols added or removed): recreate from scratch.
    const trs = table.querySelectorAll('tr')
    if (trs.length !== this.model.rows.length + 1) return false
    if ((trs[0]?.querySelectorAll('[data-col]').length ?? 0) !== this.model.columnCount) {
      return false
    }
    // Rewrite only cells whose text differs — during typing none do (the
    // user typed it there); after undo/redo the reverted cells do, with
    // focus kept and the caret clamped.
    const allRows = [this.model.header, ...this.model.rows]
    table.querySelectorAll<HTMLElement>('[data-row][data-col]').forEach((el) => {
      const cell = allRows[Number(el.dataset.row)]?.cells[Number(el.dataset.col)]
      if (!cell) return
      const want = cell.missing ? '' : cell.text
      if ((el.textContent ?? '') !== want) {
        const focused = document.activeElement === el
        const offset = focused ? (window.getSelection()?.anchorOffset ?? 0) : 0
        el.textContent = want
        if (focused) {
          const sel = window.getSelection()
          if (sel && el.firstChild) {
            sel.collapse(el.firstChild, Math.min(offset, want.length))
          }
        }
      }
    })
    // Rebind: handlers read through the live box, so swapping the model is
    // enough — positions for the next keystroke are current.
    live.model = this.model
    return true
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
