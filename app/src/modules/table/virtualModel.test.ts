import { describe, expect, it } from 'vitest'
import {
  TABLE_ROW_HEIGHT,
  TablePageCache,
  UntitledCsvGrid,
  colIndexToLabel,
  computeVisibleCols,
  computeVisibleRows,
  formatCellCoord,
  serializeCsvText,
} from './virtualModel'

describe('Table virtual scrolling & coordinate model (ADR 0019, Issue #209)', () => {
  it('converts 0-based column indices to Excel letters and coordinates', () => {
    expect(colIndexToLabel(0)).toBe('A')
    expect(colIndexToLabel(1)).toBe('B')
    expect(colIndexToLabel(25)).toBe('Z')
    expect(colIndexToLabel(26)).toBe('AA')
    expect(colIndexToLabel(27)).toBe('AB')
    expect(colIndexToLabel(701)).toBe('ZZ')
    expect(colIndexToLabel(702)).toBe('AAA')
    expect(formatCellCoord(0, 0)).toBe('A1')
    expect(formatCellCoord(11, 1)).toBe('B12')
  })

  it('keeps rendered row window strictly O(viewport) even at 100,000 rows', () => {
    const totalRows = 100_000
    const top = computeVisibleRows({
      scrollTop: 0,
      viewportHeight: 600,
      rowHeight: TABLE_ROW_HEIGHT,
      totalRows,
      overscan: 8,
    })
    expect(top.totalHeight).toBe(totalRows * TABLE_ROW_HEIGHT)
    expect(top.startRow).toBe(0)
    expect(top.endRow - top.startRow).toBeLessThanOrEqual(36)

    const mid = computeVisibleRows({
      scrollTop: 50_000 * TABLE_ROW_HEIGHT,
      viewportHeight: 600,
      rowHeight: TABLE_ROW_HEIGHT,
      totalRows,
      overscan: 8,
    })
    expect(mid.startRow).toBe(49_992)
    expect(mid.endRow - mid.startRow).toBe(36)

    const tail = computeVisibleRows({
      scrollTop: 99_980 * TABLE_ROW_HEIGHT,
      viewportHeight: 600,
      rowHeight: TABLE_ROW_HEIGHT,
      totalRows,
      overscan: 8,
    })
    expect(tail.endRow).toBe(100_000)
    expect(tail.endRow - tail.startRow).toBeLessThanOrEqual(36)
  })

  it('computes visible variable-width column slice with overscan', () => {
    const widths = Array.from({ length: 50 }, () => 120)
    const win = computeVisibleCols({
      scrollLeft: 1200,
      viewportWidth: 480,
      totalCols: 50,
      colWidths: widths,
      overscan: 2,
    })
    expect(win.totalWidth).toBe(6000)
    expect(win.startCol).toBe(8)
    expect(win.endCol).toBe(16)
    expect(win.colLefts[10]).toBe(1200)
  })

  it('evicts least-recently-used pages in TablePageCache', () => {
    const cache = new TablePageCache(3)
    cache.set({ pageIndex: 0, rowOffset: 0, rows: [['a']], sourceRowIndices: [0] })
    cache.set({ pageIndex: 1, rowOffset: 100, rows: [['b']], sourceRowIndices: [100] })
    cache.set({ pageIndex: 2, rowOffset: 200, rows: [['c']], sourceRowIndices: [200] })
    // Touch page 0 so page 1 becomes LRU.
    expect(cache.getRow(0)?.cells).toEqual(['a'])
    cache.set({ pageIndex: 3, rowOffset: 300, rows: [['d']], sourceRowIndices: [300] })
    expect(cache.size).toBe(3)
    expect(cache.has(0)).toBe(true)
    expect(cache.has(1)).toBe(false)
    expect(cache.has(2)).toBe(true)
    expect(cache.has(3)).toBe(true)
  })

  it('serializes RFC 4180 CSV with quotes, commas, and newlines and supports UntitledCsvGrid', () => {
    const csv = serializeCsvText([
      ['Name', 'Note'],
      ['Alice, A.', 'Line 1\n"Quoted"'],
    ])
    expect(csv).toBe('Name,Note\n"Alice, A.","Line 1\n""Quoted"""\n')

    const grid = new UntitledCsvGrid([
      ['Name', 'Score'],
      ['Bob', '20'],
      ['Alice', '5'],
      ['Empty', ''],
    ])
    const q = grid.query({
      sheetIndex: 0,
      sort: { col: 1, direction: 'asc' },
      preserveHeaderRow: true,
    })
    expect(q.window.rows.map((r) => r[1])).toEqual(['Score', '5', '20', ''])
  })
})
