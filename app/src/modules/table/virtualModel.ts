// Pure, DOM-free virtual scrolling math, LRU page cache, spreadsheet coordinate
// helpers, and untitled CSV in-memory model (ADR 0019, Issue #209).
import type {
  TableFilterSpec,
  TableMutateResult,
  TableMutation,
  TableQueryResult,
  TableQuerySpec,
  TableSheetMeta,
  TableSortSpec,
  TableWindowResult,
} from '../../platform/types'

export const TABLE_ROW_HEIGHT = 30
export const TABLE_DEFAULT_COL_WIDTH = 140
export const TABLE_MIN_COL_WIDTH = 56
export const TABLE_MAX_COL_WIDTH = 520
export const TABLE_ROW_HEADER_WIDTH = 54
export const TABLE_PAGE_SIZE = 100
export const TABLE_MAX_CACHED_PAGES = 32
export const TABLE_ROW_OVERSCAN = 8
export const TABLE_COL_OVERSCAN = 2

/** Converts a 0-based column index to Excel-style column letters (0->A, 25->Z, 26->AA). */
export function colIndexToLabel(index: number): string {
  if (!Number.isFinite(index) || index < 0) return 'A'
  let n = Math.floor(index)
  let out = ''
  while (true) {
    out = String.fromCharCode(65 + (n % 26)) + out
    n = Math.floor(n / 26) - 1
    if (n < 0) break
  }
  return out
}

/** Formats 0-based `(row, col)` as human-readable spreadsheet coordinate (`A1`, `B12`). */
export function formatCellCoord(row: number, col: number): string {
  return `${colIndexToLabel(col)}${Math.max(0, Math.floor(row)) + 1}`
}

export interface VisibleRowWindow {
  startRow: number
  endRow: number
  totalHeight: number
}

/**
 * Computes the bounded visible row interval `[startRow, endRow)` for virtual
 * scrolling. Guarantees O(viewportHeight / rowHeight + 2 * overscan) DOM rows
 * regardless of `totalRows` (e.g. 100,000+ rows).
 */
export function computeVisibleRows(opts: {
  scrollTop: number
  viewportHeight: number
  rowHeight?: number
  totalRows: number
  overscan?: number
}): VisibleRowWindow {
  const rowHeight = Math.max(16, opts.rowHeight ?? TABLE_ROW_HEIGHT)
  const totalRows = Math.max(0, Math.floor(opts.totalRows))
  const totalHeight = totalRows * rowHeight
  if (totalRows === 0) {
    return { startRow: 0, endRow: 0, totalHeight: 0 }
  }
  const viewportHeight = Math.max(rowHeight, opts.viewportHeight || rowHeight * 12)
  const overscan = Math.max(0, opts.overscan ?? TABLE_ROW_OVERSCAN)
  const clampedScroll = Math.max(
    0,
    Math.min(opts.scrollTop, Math.max(0, totalHeight - viewportHeight)),
  )
  const firstVisible = Math.floor(clampedScroll / rowHeight)
  const visibleCount = Math.ceil(viewportHeight / rowHeight)
  const startRow = Math.max(0, firstVisible - overscan)
  const endRow = Math.min(totalRows, firstVisible + visibleCount + overscan)
  return { startRow, endRow, totalHeight }
}

export interface VisibleColWindow {
  startCol: number
  endCol: number
  totalWidth: number
  colLefts: number[]
}

/**
 * Computes visible column slice `[startCol, endCol)` and cumulative left offsets
 * for variable-width columns.
 */
export function computeVisibleCols(opts: {
  scrollLeft: number
  viewportWidth: number
  totalCols: number
  colWidths: number[]
  defaultWidth?: number
  overscan?: number
}): VisibleColWindow {
  const totalCols = Math.max(0, Math.floor(opts.totalCols))
  const defaultWidth = opts.defaultWidth ?? TABLE_DEFAULT_COL_WIDTH
  const overscan = Math.max(0, opts.overscan ?? TABLE_COL_OVERSCAN)
  const colLefts: number[] = new Array(totalCols)
  let acc = 0
  for (let c = 0; c < totalCols; c++) {
    colLefts[c] = acc
    acc += opts.colWidths[c] ?? defaultWidth
  }
  const totalWidth = acc
  if (totalCols === 0) {
    return { startCol: 0, endCol: 0, totalWidth: 0, colLefts }
  }
  const viewportWidth = Math.max(defaultWidth, opts.viewportWidth || 800)
  const scrollLeft = Math.max(0, opts.scrollLeft)
  const rightEdge = scrollLeft + viewportWidth

  let first = 0
  while (
    first < totalCols - 1 &&
    colLefts[first] + (opts.colWidths[first] ?? defaultWidth) <= scrollLeft
  ) {
    first++
  }
  let last = first
  while (last < totalCols && colLefts[last] < rightEdge) {
    last++
  }
  const startCol = Math.max(0, first - overscan)
  const endCol = Math.min(totalCols, last + overscan)
  return { startCol, endCol, totalWidth, colLefts }
}

export interface CachedRowPage {
  pageIndex: number
  rowOffset: number
  rows: string[][]
  sourceRowIndices: number[]
}

/**
 * Bounded LRU page cache for paginated Rust table windows so scrolling through
 * 100k-row CSV files stays smooth without unbounded JS heap growth or redundant IPC.
 */
export class TablePageCache {
  private readonly maxPages: number
  private readonly pages = new Map<number, CachedRowPage>()

  constructor(maxPages = TABLE_MAX_CACHED_PAGES) {
    this.maxPages = Math.max(2, maxPages)
  }

  get(pageIndex: number): CachedRowPage | undefined {
    const hit = this.pages.get(pageIndex)
    if (!hit) return undefined
    // Promote to most-recently-used.
    this.pages.delete(pageIndex)
    this.pages.set(pageIndex, hit)
    return hit
  }

  set(page: CachedRowPage): void {
    if (this.pages.has(page.pageIndex)) {
      this.pages.delete(page.pageIndex)
    }
    this.pages.set(page.pageIndex, page)
    while (this.pages.size > this.maxPages) {
      const oldestKey = this.pages.keys().next().value
      if (oldestKey === undefined) break
      this.pages.delete(oldestKey)
    }
  }

  has(pageIndex: number): boolean {
    return this.pages.has(pageIndex)
  }

  clear(): void {
    this.pages.clear()
  }

  get size(): number {
    return this.pages.size
  }

  /** Reads a single cached row by display row index, or `null` if its page is not cached yet. */
  getRow(
    displayRow: number,
    pageSize = TABLE_PAGE_SIZE,
  ): { cells: string[]; sourceRow: number } | null {
    const pageIndex = Math.floor(displayRow / pageSize)
    const page = this.get(pageIndex)
    if (!page) return null
    const localIdx = displayRow - page.rowOffset
    if (localIdx < 0 || localIdx >= page.rows.length) return null
    return {
      cells: page.rows[localIdx],
      sourceRow: page.sourceRowIndices[localIdx] ?? displayRow,
    }
  }
}

/** RFC 4180 CSV serializer used when saving an untitled CSV table for the first time. */
export function serializeCsvText(rows: string[][], delimiter = ','): string {
  const needsQuote = (field: string): boolean =>
    field.includes(delimiter) || field.includes('"') || field.includes('\n') || field.includes('\r')
  const escapeField = (field: string): string =>
    needsQuote(field) ? `"${field.replace(/"/g, '""')}"` : field
  return rows.map((row) => row.map(escapeField).join(delimiter)).join('\n') + '\n'
}

function compareNaturalCells(a: string, b: string, dir: 'asc' | 'desc'): number {
  const ta = a.trim()
  const tb = b.trim()
  if (ta === '' && tb === '') return 0
  if (ta === '') return 1
  if (tb === '') return -1
  const na = Number(ta)
  const nb = Number(tb)
  const aNum = Number.isFinite(na)
  const bNum = Number.isFinite(nb)
  let cmp = 0
  if (aNum && bNum) cmp = na - nb
  else if (aNum) cmp = -1
  else if (bNum) cmp = 1
  else cmp = ta.toLowerCase().localeCompare(tb.toLowerCase()) || a.localeCompare(b)
  return dir === 'asc' ? cmp : -cmp
}

/**
 * Pure in-memory sheet model for brand-new untitled CSV tables (`table.newCsv`)
 * prior to their first `⌘S` save onto disk. Mirrors Rust `table/` query & mutate
 * contracts identically.
 */
export class UntitledCsvGrid {
  rows: string[][]
  sort: TableSortSpec | null = null
  filters: TableFilterSpec[] = []
  preserveHeaderRow = true
  viewRows: number[] | null = null
  dirty = false

  constructor(initialRows?: string[][]) {
    this.rows =
      initialRows && initialRows.length > 0
        ? initialRows.map((r) => [...r])
        : [
            ['Column 1', 'Column 2', 'Column 3', 'Column 4'],
            ['', '', '', ''],
            ['', '', '', ''],
            ['', '', '', ''],
            ['', '', '', ''],
          ]
  }

  colCount(): number {
    let max = 0
    for (const r of this.rows) if (r.length > max) max = r.length
    return max
  }

  meta(): TableSheetMeta {
    return {
      index: 0,
      name: 'Sheet1',
      rowCount: this.rows.length,
      colCount: this.colCount(),
      hasFormulas: false,
      formulaCount: 0,
    }
  }

  readWindow(
    rowOffset: number,
    rowLimit: number,
    colOffset: number,
    colLimit: number,
  ): TableWindowResult {
    const totalRows = this.viewRows ? this.viewRows.length : this.rows.length
    const totalCols = this.colCount()
    const end = Math.min(totalRows, rowOffset + rowLimit)
    const rows: string[][] = []
    const sourceRowIndices: number[] = []
    for (let i = rowOffset; i < end; i++) {
      const srcIdx = this.viewRows ? this.viewRows[i] : i
      const raw = this.rows[srcIdx] ?? []
      rows.push(raw.slice(colOffset, colOffset + colLimit))
      sourceRowIndices.push(srcIdx)
    }
    return {
      sheetIndex: 0,
      rowOffset,
      colOffset,
      totalRows,
      rawRowCount: this.rows.length,
      totalCols,
      rows,
      sourceRowIndices,
    }
  }

  query(spec: TableQuerySpec): TableQueryResult {
    const activeFilters = (spec.filters ?? []).filter((f) => f.value.length > 0)
    this.sort = spec.sort ?? null
    this.filters = activeFilters
    this.preserveHeaderRow = Boolean(spec.preserveHeaderRow)
    if (!this.sort && activeFilters.length === 0) {
      this.viewRows = null
    } else {
      const hasHeader = this.preserveHeaderRow && this.rows.length > 0
      const start = hasHeader ? 1 : 0
      const matched: number[] = []
      for (let i = start; i < this.rows.length; i++) {
        const row = this.rows[i]
        let ok = true
        for (const f of activeFilters) {
          const cell = (row[f.col] ?? '').toLowerCase()
          const needle = f.value.toLowerCase()
          if (f.op === 'contains' ? !cell.includes(needle) : cell.trim() !== needle.trim()) {
            ok = false
            break
          }
        }
        if (ok) matched.push(i)
      }
      if (this.sort) {
        const s = this.sort
        matched.sort((ia, ib) => {
          const ca = this.rows[ia][s.col] ?? ''
          const cb = this.rows[ib][s.col] ?? ''
          return compareNaturalCells(ca, cb, s.direction) || ia - ib
        })
      }
      this.viewRows = hasHeader ? [0, ...matched] : matched
    }
    const window = this.readWindow(
      spec.rowOffset ?? 0,
      spec.rowLimit ?? TABLE_PAGE_SIZE,
      spec.colOffset ?? 0,
      spec.colLimit ?? 128,
    )
    return {
      sheetIndex: 0,
      matchedRows: window.totalRows,
      rawRowCount: this.rows.length,
      window,
    }
  }

  mutate(mutation: TableMutation): TableMutateResult {
    switch (mutation.kind) {
      case 'setCell': {
        if (mutation.row >= 0 && mutation.row < this.rows.length) {
          const r = this.rows[mutation.row]
          while (r.length <= mutation.col) r.push('')
          r[mutation.col] = mutation.value
        }
        break
      }
      case 'insertRow': {
        const cols = Math.max(1, this.colCount())
        const pos = Math.max(0, Math.min(mutation.at, this.rows.length))
        this.rows.splice(
          pos,
          0,
          Array.from({ length: cols }, () => ''),
        )
        break
      }
      case 'deleteRow': {
        if (mutation.at >= 0 && mutation.at < this.rows.length) {
          this.rows.splice(mutation.at, 1)
        }
        break
      }
      case 'insertCol': {
        for (const r of this.rows) {
          while (r.length < mutation.at) r.push('')
          r.splice(mutation.at, 0, '')
        }
        break
      }
      case 'deleteCol': {
        for (const r of this.rows) {
          if (mutation.at >= 0 && mutation.at < r.length) r.splice(mutation.at, 1)
        }
        break
      }
    }
    if (this.viewRows !== null) {
      this.query({
        sheetIndex: 0,
        sort: this.sort,
        filters: this.filters,
        preserveHeaderRow: this.preserveHeaderRow,
      })
    }
    this.dirty = true
    return {
      sheet: this.meta(),
      filteredRowCount: this.viewRows ? this.viewRows.length : this.rows.length,
      dirty: true,
    }
  }
}
