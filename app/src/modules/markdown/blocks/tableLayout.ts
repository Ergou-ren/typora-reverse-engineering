// Pure display-only column width calculation for GFM table widgets (Issue #62).
// Widths are visual hints applied via <colgroup> and never written back to the
// Markdown source. Bounded per-cell and per-table work keeps large tables well
// within the ADR 0001 §6 typing/open budget.
import { boundedDisplayWidth, type TableModel, type TableRow } from './tableModel'

/** Minimum display width of a column (px) so short/empty cells stay clickable. */
export const TABLE_COL_MIN_PX = 64
/** Maximum display width of a column (px) before content wraps across lines. */
export const TABLE_COL_MAX_PX = 360
/** Horizontal padding + border + small breathing margin per cell (px). */
export const TABLE_COL_BASE_PX = 28
/** Estimated px per half-width display unit at the table's 0.92em body size. */
export const TABLE_COL_UNIT_PX = 8.5

const HEADER_WEIGHT = 1.08
const MAX_UNITS = Math.ceil((TABLE_COL_MAX_PX - TABLE_COL_BASE_PX) / TABLE_COL_UNIT_PX)
const MAX_HEAD_ROWS = 150
const MAX_TAIL_ROWS = 50

export interface ColumnWidthOptions {
  /** Optional 1-based body row index (e.g. currently focused row) always included
   * in the scan even for very tall tables exceeding the row sample cap. */
  includeRow?: number
}

function measureRow(
  row: TableRow,
  colUnits: Float64Array,
  weight: number,
  remaining: { count: number },
): void {
  const limit = Math.ceil(MAX_UNITS / weight)
  for (let c = 0; c < colUnits.length; c++) {
    if (colUnits[c] >= MAX_UNITS) continue
    const cell = row.cells[c]
    if (!cell || cell.missing || cell.text.length === 0) continue
    // Fast skip: even if every UTF-16 code unit were fullwidth (2 units),
    // this cell cannot exceed the column's current max.
    if (cell.text.length * 2 * weight <= colUnits[c]) continue
    const w = boundedDisplayWidth(cell.text, limit) * weight
    if (w > colUnits[c]) {
      colUnits[c] = Math.min(w, MAX_UNITS)
      if (colUnits[c] >= MAX_UNITS) remaining.count--
    }
  }
}

/** Computes content-driven display widths (px) for each column, clamped to
 * `[TABLE_COL_MIN_PX, TABLE_COL_MAX_PX]`. */
export function computeColumnWidths(model: TableModel, opts?: ColumnWidthOptions): number[] {
  const cols = model.columnCount
  if (cols <= 0) return []

  const colUnits = new Float64Array(cols)
  const remaining = { count: cols }

  measureRow(model.header, colUnits, HEADER_WEIGHT, remaining)

  const rows = model.rows
  const rowCount = rows.length
  if (remaining.count > 0 && rowCount > 0) {
    const headEnd = Math.min(rowCount, MAX_HEAD_ROWS)
    for (let r = 0; r < headEnd && remaining.count > 0; r++) {
      measureRow(rows[r], colUnits, 1, remaining)
    }
    const tailStart = Math.max(headEnd, rowCount - MAX_TAIL_ROWS)
    for (let r = tailStart; r < rowCount && remaining.count > 0; r++) {
      measureRow(rows[r], colUnits, 1, remaining)
    }
    const extra = opts?.includeRow
    if (
      remaining.count > 0 &&
      extra !== undefined &&
      extra >= 1 &&
      extra <= rowCount &&
      extra - 1 >= headEnd &&
      extra - 1 < tailStart
    ) {
      measureRow(rows[extra - 1], colUnits, 1, remaining)
    }
  }

  const widths = new Array<number>(cols)
  for (let c = 0; c < cols; c++) {
    const raw = TABLE_COL_BASE_PX + colUnits[c] * TABLE_COL_UNIT_PX
    widths[c] = Math.round(Math.min(TABLE_COL_MAX_PX, Math.max(TABLE_COL_MIN_PX, raw)))
  }
  return widths
}

/** Sum of column widths (px) used as the fixed grid width. */
export function totalTableWidth(widths: readonly number[]): number {
  let sum = 0
  for (let i = 0; i < widths.length; i++) sum += widths[i]
  return sum
}
