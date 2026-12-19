// @vitest-environment jsdom
// Tests for Issue #62: wide table column widths, wrapping, horizontal scroll
// containment, and keeping the active cell visible during Tab navigation.
import { describe, it, expect, afterEach } from 'vitest'
import { EditorState, Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { history, undo, redo } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { workbenchSyntaxExtensions } from '../syntax/index'
import { blockLayerExtension } from './field'
import { parseTable, boundedDisplayWidth, type TableModel } from './tableModel'
import {
  computeColumnWidths,
  totalTableWidth,
  TABLE_COL_MIN_PX,
  TABLE_COL_MAX_PX,
} from './tableLayout'
import { ensureCellVisible, handleCellKey } from './table'

const mountedViews: EditorView[] = []

afterEach(() => {
  while (mountedViews.length > 0) {
    mountedViews.pop()!.destroy()
  }
  document.body.innerHTML = ''
})

function modelOf(src: string): TableModel {
  const doc = Text.of(src.split('\n'))
  const m = parseTable(doc, 0, doc.length)
  if (!m) throw new Error('parse failed')
  return m
}

function mountHybridView(doc: string): EditorView {
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        history(),
        markdown({ base: markdownLanguage, extensions: [GFM, ...workbenchSyntaxExtensions] }),
        blockLayerExtension(),
      ],
    }),
  })
  view.dom.querySelectorAll<HTMLElement>('.wb-table-cell').forEach((el) => {
    el.tabIndex = 0
  })
  mountedViews.push(view)
  return view
}

function makeWideTable(cols: number, rows: number): string {
  const header = '|' + Array.from({ length: cols }, (_, i) => ` Col ${i + 1} `).join('|') + '|'
  const delim = '|' + Array.from({ length: cols }, () => ' --- ').join('|') + '|'
  const body = Array.from(
    { length: rows },
    (_, r) => '|' + Array.from({ length: cols }, (_, c) => ` r${r + 1}c${c + 1} `).join('|') + '|',
  ).join('\n')
  return `${header}\n${delim}\n${body}`
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON() {
      return {}
    },
  } as DOMRect
}

describe('boundedDisplayWidth', () => {
  it('counts ASCII as 1, CJK as 2, combining marks as 0, and caps at limit', () => {
    expect(boundedDisplayWidth('abc', 10)).toBe(3)
    expect(boundedDisplayWidth('中文', 10)).toBe(4)
    expect(boundedDisplayWidth('e\u0301', 10)).toBe(1)
    expect(boundedDisplayWidth('a'.repeat(50_000), 40)).toBe(40)
    expect(boundedDisplayWidth('汉'.repeat(50_000), 40)).toBe(40)
    expect(boundedDisplayWidth('anything', 0)).toBe(0)
  })
})

describe('computeColumnWidths', () => {
  it('returns empty array for 0-column model', () => {
    const emptyRow = {
      cells: [],
      lineFrom: 0,
      lineTo: 0,
      insertPos: 0,
      trailingPipe: false,
    }
    const model: TableModel = {
      from: 0,
      to: 0,
      header: emptyRow,
      delimiter: emptyRow,
      align: [],
      rows: [],
      columnCount: 0,
    }
    expect(computeColumnWidths(model)).toEqual([])
    expect(totalTableWidth([])).toBe(0)
  })

  it('clamps short/empty columns to TABLE_COL_MIN_PX and long 500-char cells to TABLE_COL_MAX_PX', () => {
    const longZh = '宽表格测试内容用于验证自动换行与最大列宽上限。'.repeat(25) // >500 chars
    const longEn = 'Supercalifragilisticexpialidocious'.repeat(20) // >500 unbreakable chars
    const src = [
      '| # | Name | Description | Token |',
      '| --- | --- | --- | --- |',
      `|  | item-123456 | ${longZh} | ${longEn} |`,
    ].join('\n')
    const widths = computeColumnWidths(modelOf(src))
    expect(widths).toHaveLength(4)
    expect(widths[0]).toBe(TABLE_COL_MIN_PX)
    expect(widths[1]).toBeGreaterThan(TABLE_COL_MIN_PX)
    expect(widths[1]).toBeLessThan(TABLE_COL_MAX_PX)
    expect(widths[2]).toBe(TABLE_COL_MAX_PX)
    expect(widths[3]).toBe(TABLE_COL_MAX_PX)
  })

  it('allocates readable widths for a 20-column table exceeding card width', () => {
    const src = makeWideTable(20, 3)
    const widths = computeColumnWidths(modelOf(src))
    expect(widths).toHaveLength(20)
    for (const w of widths) {
      expect(w).toBeGreaterThanOrEqual(TABLE_COL_MIN_PX)
      expect(w).toBeLessThanOrEqual(TABLE_COL_MAX_PX)
    }
    expect(totalTableWidth(widths)).toBeGreaterThan(1200)
  })

  it('respects includeRow for middle rows in very tall tables beyond the sample cap', () => {
    const header = '| A | B |\n| --- | --- |'
    const body = Array.from({ length: 260 }, (_, i) =>
      i === 180 ? `| x | ${'长'.repeat(30)} |` : '| x | y |',
    ).join('\n')
    const model = modelOf(`${header}\n${body}`)
    const withoutInclude = computeColumnWidths(model)
    const withInclude = computeColumnWidths(model, { includeRow: 181 })
    expect(withoutInclude[1]).toBe(TABLE_COL_MIN_PX)
    expect(withInclude[1]).toBe(TABLE_COL_MAX_PX)
  })
})

describe('TableWidget colgroup & live width updates', () => {
  it('renders <colgroup> widths and total grid width for 20-column and 500-char tables without altering source', () => {
    const longCell = '这是一段用于测试五百字单元格自动换行的中文文本。'.repeat(25)
    const src = `${makeWideTable(20, 2)}\n\n| ID | Details |\n| --- | --- |\n| 1 | ${longCell} |\n`
    const view = mountHybridView(src)

    const grids = view.dom.querySelectorAll<HTMLElement>('.wb-table-grid')
    expect(grids).toHaveLength(2)

    const cols20 = grids[0].querySelectorAll<HTMLElement>('colgroup col')
    expect(cols20).toHaveLength(20)
    expect(parseInt(grids[0].style.width, 10)).toBeGreaterThan(1200)

    const colsLong = grids[1].querySelectorAll<HTMLElement>('colgroup col')
    expect(colsLong).toHaveLength(2)
    expect(colsLong[0].style.width).toBe(`${TABLE_COL_MIN_PX}px`)
    expect(colsLong[1].style.width).toBe(`${TABLE_COL_MAX_PX}px`)
    expect(grids[1].style.width).toBe(`${TABLE_COL_MIN_PX + TABLE_COL_MAX_PX}px`)

    // Display-only: Markdown source stays byte-identical.
    expect(view.state.doc.toString()).toBe(src)
  })

  it('updates column width live while typing and restores it on undo/redo without writing widths to Markdown', () => {
    const src = '| a | b |\n| --- | --- |\n| 1 | 2 |\n'
    const view = mountHybridView(src)
    const grid = view.dom.querySelector<HTMLElement>('.wb-table-grid')!
    const col0 = () => grid.querySelectorAll<HTMLElement>('colgroup col')[0]
    const initialW = parseInt(col0().style.width, 10)
    expect(initialW).toBe(TABLE_COL_MIN_PX)

    const cell = view.dom.querySelector<HTMLElement>('[data-row="1"][data-col="0"]')!
    cell.focus()
    const longText = 'A reasonably long cell description that grows the column width'
    cell.textContent = longText
    cell.dispatchEvent(new Event('input', { bubbles: true }))

    const grownW = parseInt(col0().style.width, 10)
    expect(grownW).toBeGreaterThan(initialW)
    expect(grownW).toBeLessThanOrEqual(TABLE_COL_MAX_PX)
    // Source contains only the minimal cell edit — no column width syntax.
    expect(view.state.doc.toString()).toBe(`| a | b |\n| --- | --- |\n| ${longText} | 2 |\n`)

    expect(undo(view)).toBe(true)
    expect(parseInt(col0().style.width, 10)).toBe(TABLE_COL_MIN_PX)
    expect(document.activeElement).toBe(cell)

    expect(redo(view)).toBe(true)
    expect(parseInt(col0().style.width, 10)).toBe(grownW)
    expect(document.activeElement).toBe(cell)
  })
})

describe('ensureCellVisible & Tab navigation on wide tables', () => {
  function setupScrollableTable(opts: {
    wrapWidth: number
    scrollWidth: number
    initialScrollLeft?: number
    scrollerHeight?: number
    scrollerScrollHeight?: number
    initialScrollTop?: number
  }) {
    const scroller = document.createElement('div')
    scroller.className = 'wb-editor-scroll'
    Object.defineProperty(scroller, 'clientHeight', {
      value: opts.scrollerHeight ?? 600,
      configurable: true,
    })
    Object.defineProperty(scroller, 'scrollHeight', {
      value: opts.scrollerScrollHeight ?? 600,
      configurable: true,
    })
    scroller.scrollTop = opts.initialScrollTop ?? 0
    scroller.getBoundingClientRect = () => rect(0, 0, opts.wrapWidth, opts.scrollerHeight ?? 600)

    const wrap = document.createElement('div')
    wrap.className = 'wb-table'
    Object.defineProperty(wrap, 'clientWidth', { value: opts.wrapWidth, configurable: true })
    Object.defineProperty(wrap, 'scrollWidth', { value: opts.scrollWidth, configurable: true })
    wrap.scrollLeft = opts.initialScrollLeft ?? 0
    wrap.getBoundingClientRect = () => rect(0, 100, opts.wrapWidth, 200)

    const table = document.createElement('table')
    table.className = 'wb-table-grid'
    const tr = document.createElement('tr')
    const td = document.createElement('td')
    td.className = 'wb-table-cell'
    tr.appendChild(td)
    table.appendChild(tr)
    wrap.appendChild(table)
    scroller.appendChild(wrap)
    document.body.appendChild(scroller)

    return { scroller, wrap, td }
  }

  it('scrolls right when navigating to an offscreen right cell and leaves already-visible cells alone', () => {
    const { wrap, td } = setupScrollableTable({ wrapWidth: 700, scrollWidth: 1600 })

    // Already visible inside [16, 684]: scrollLeft stays 0.
    td.getBoundingClientRect = () => rect(100, 110, 80, 30)
    ensureCellVisible(td)
    expect(wrap.scrollLeft).toBe(0)

    // Offscreen to the right (left=760, right=840): advances scrollLeft by 840 - (700 - 16) = 156.
    td.getBoundingClientRect = () => rect(760, 110, 80, 30)
    ensureCellVisible(td)
    expect(wrap.scrollLeft).toBe(156)
  })

  it('scrolls back left when wrapping from column 19 to column 0', () => {
    const { wrap, td } = setupScrollableTable({
      wrapWidth: 700,
      scrollWidth: 1600,
      initialScrollLeft: 900,
    })
    td.getBoundingClientRect = () => rect(-900, 140, 80, 30)
    ensureCellVisible(td)
    expect(wrap.scrollLeft).toBe(0)
  })

  it('aligns left edge when a single cell is wider than a narrow split card', () => {
    const { wrap, td } = setupScrollableTable({
      wrapWidth: 300,
      scrollWidth: 800,
      initialScrollLeft: 100,
    })
    // Cell starts at left=120, width=360 (wider than 300px card): shift by 120 - 16 = 104.
    td.getBoundingClientRect = () => rect(120, 110, 360, 80)
    ensureCellVisible(td)
    expect(wrap.scrollLeft).toBe(204)
  })

  it('scrolls vertically in .wb-editor-scroll when navigating to a row below the fold', () => {
    const { scroller, td } = setupScrollableTable({
      wrapWidth: 700,
      scrollWidth: 700,
      scrollerHeight: 400,
      scrollerScrollHeight: 1200,
      initialScrollTop: 0,
    })
    td.getBoundingClientRect = () => rect(20, 420, 100, 40)
    ensureCellVisible(td)
    // bottom = 460 > 400 - 16 = 384 → delta = 76
    expect(scroller.scrollTop).toBe(76)
  })

  it('Tab and Shift+Tab navigate across a 20-column table and keep the focused cell visible', () => {
    const src = makeWideTable(20, 2)
    const view = mountHybridView(src)
    const wrap = view.dom.querySelector<HTMLElement>('.wb-table-scroll')!
    Object.defineProperty(wrap, 'clientWidth', { value: 600, configurable: true })
    Object.defineProperty(wrap, 'scrollWidth', { value: 1800, configurable: true })
    wrap.scrollLeft = 0
    wrap.getBoundingClientRect = () => rect(0, 0, 600, 150)

    const colWidth = 90
    view.dom.querySelectorAll<HTMLElement>('.wb-table-cell').forEach((cell) => {
      const col = Number(cell.dataset.col)
      cell.getBoundingClientRect = () => rect(col * colWidth - wrap.scrollLeft, 10, colWidth, 30)
    })

    const model = modelOf(src)
    const live = { model, view }
    let cur = view.dom.querySelector<HTMLElement>('[data-row="0"][data-col="0"]')!
    cur.focus()

    // Tab 19 times to reach col 19 of row 0.
    for (let i = 0; i < 19; i++) {
      expect(handleCellKey(cur, new KeyboardEvent('keydown', { key: 'Tab' }), live)).toBe(true)
      cur = document.activeElement as HTMLElement
      const cRect = cur.getBoundingClientRect()
      expect(cRect.left).toBeGreaterThanOrEqual(0)
      expect(cRect.right).toBeLessThanOrEqual(600)
    }
    expect(cur.dataset.row).toBe('0')
    expect(cur.dataset.col).toBe('19')
    expect(wrap.scrollLeft).toBeGreaterThan(1000)

    // One more Tab wraps to row 1, col 0 and resets scrollLeft back to 0.
    expect(handleCellKey(cur, new KeyboardEvent('keydown', { key: 'Tab' }), live)).toBe(true)
    cur = document.activeElement as HTMLElement
    expect(cur.dataset.row).toBe('1')
    expect(cur.dataset.col).toBe('0')
    expect(wrap.scrollLeft).toBe(0)

    // Shift+Tab wraps back to row 0, col 19 and scrolls right again.
    expect(
      handleCellKey(cur, new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true }), live),
    ).toBe(true)
    cur = document.activeElement as HTMLElement
    expect(cur.dataset.row).toBe('0')
    expect(cur.dataset.col).toBe('19')
    expect(wrap.scrollLeft).toBeGreaterThan(1000)
  })
})
