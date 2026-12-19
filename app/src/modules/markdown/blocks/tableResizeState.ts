// Pure state, clamping, fingerprinting, structural index shifting, and ADR 0005
// `reading_state` shallow-merge helpers for Markdown table drag-resize
// persistence (Issue #141, scheme 1A2).
//
// Zero DOM / CodeMirror side effects so every invariant is unit-testable in
// isolation and safe under ADR 0001 §4/§6 (never modifies `.md` bytes).
import { TABLE_COL_MIN_PX } from './tableLayout'
import type { TableModel } from './tableModel'

/** Minimum manually resized column width (px); matches `#62` auto floor. */
export const TABLE_RESIZE_COL_MIN_PX = TABLE_COL_MIN_PX
/** Maximum manually resized column width (px); allows widening past `#62`'s 360px auto cap. */
export const TABLE_RESIZE_COL_MAX_PX = 800
/** Minimum manually resized row height (px). */
export const TABLE_RESIZE_ROW_MIN_PX = 32
/** Maximum manually resized row height (px). */
export const TABLE_RESIZE_ROW_MAX_PX = 400
/** Schema version stored inside `reading_state.state_json` for Markdown docs. */
export const TABLE_LAYOUT_STATE_VERSION = 1

export interface TableLayoutOverride {
  cols?: Record<string, number>
  rows?: Record<string, number>
}

export type TableLayoutsMap = Record<string, TableLayoutOverride>

export type TableStructuralOp =
  | { kind: 'insertCol'; col: number; where: 'left' | 'right' }
  | { kind: 'deleteCol'; col: number }
  | { kind: 'moveCol'; col: number; dir: 'left' | 'right' }
  | { kind: 'insertRow'; row: number; where: 'above' | 'below' }
  | { kind: 'deleteRow'; row: number }
  | { kind: 'moveRow'; row: number; dir: 'up' | 'down' }

const NON_NEG_INT_KEY = /^(?:0|[1-9]\d*)$/

export function clampColWidth(px: number): number | null {
  if (typeof px !== 'number' || !Number.isFinite(px)) return null
  return Math.round(Math.min(TABLE_RESIZE_COL_MAX_PX, Math.max(TABLE_RESIZE_COL_MIN_PX, px)))
}

export function clampRowHeight(px: number): number | null {
  if (typeof px !== 'number' || !Number.isFinite(px)) return null
  return Math.round(Math.min(TABLE_RESIZE_ROW_MAX_PX, Math.max(TABLE_RESIZE_ROW_MIN_PX, px)))
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sanitizeIndexMap(
  raw: unknown,
  clamp: (n: number) => number | null,
  maxExclusive?: number,
): Record<string, number> | undefined {
  if (!isPlainRecord(raw)) return undefined
  const out: Record<string, number> = {}
  let count = 0
  for (const [key, val] of Object.entries(raw)) {
    if (!NON_NEG_INT_KEY.test(key)) continue
    const idx = Number(key)
    if (!Number.isSafeInteger(idx) || idx < 0) continue
    if (maxExclusive !== undefined && idx >= maxExclusive) continue
    if (typeof val !== 'number') continue
    const clamped = clamp(val)
    if (clamped === null) continue
    out[String(idx)] = clamped
    count++
  }
  return count > 0 ? out : undefined
}

/** Sanitizes a single table's override object. Returns `null` when both `cols`
 * and `rows` are empty so empty entries are never kept in `tableLayouts`. */
export function sanitizeTableOverride(
  raw: unknown,
  limits?: { cols?: number; rows?: number },
): TableLayoutOverride | null {
  if (!isPlainRecord(raw)) return null
  const cols = sanitizeIndexMap(raw.cols, clampColWidth, limits?.cols)
  const rows = sanitizeIndexMap(raw.rows, clampRowHeight, limits?.rows)
  if (!cols && !rows) return null
  const out: TableLayoutOverride = {}
  if (cols) out.cols = cols
  if (rows) out.rows = rows
  return out
}

/** Sanitizes a `tableLayouts` dictionary, dropping invalid/empty entries. */
export function sanitizeTableLayouts(raw: unknown): TableLayoutsMap {
  if (!isPlainRecord(raw)) return {}
  const out: TableLayoutsMap = {}
  for (const [key, val] of Object.entries(raw)) {
    if (!key) continue
    const clean = sanitizeTableOverride(val)
    if (clean) out[key] = clean
  }
  return out
}

export function hasLayoutOverrides(ov: TableLayoutOverride | null | undefined): boolean {
  if (!ov) return false
  return (
    (ov.cols !== undefined && Object.keys(ov.cols).length > 0) ||
    (ov.rows !== undefined && Object.keys(ov.rows).length > 0)
  )
}

/** Extracts sanitized `tableLayouts` from a raw ADR 0005 `reading_state` JSON value. */
export function extractTableLayouts(readingState: unknown): TableLayoutsMap {
  if (!isPlainRecord(readingState)) return {}
  return sanitizeTableLayouts(readingState.tableLayouts)
}

/** Shallow-merges `tableLayouts` into an existing `reading_state` object,
 * preserving any unknown top-level fields for future Markdown state extensions. */
export function mergeReadingStateWithTableLayouts(
  existing: unknown,
  layouts: TableLayoutsMap,
): Record<string, unknown> {
  const base = isPlainRecord(existing) ? { ...existing } : {}
  return {
    ...base,
    version: TABLE_LAYOUT_STATE_VERSION,
    tableLayouts: sanitizeTableLayouts(layouts),
  }
}

/** Normalized header signature for a `TableModel`:
 * - `h:col0|col1|...` when at least one header cell has non-empty text
 * - `empty:<columnCount>` when all header cells are empty. */
export function tableHeaderSignatureFromTexts(
  headerTexts: readonly string[],
  columnCount: number,
): string {
  const count = Math.max(columnCount, headerTexts.length)
  const parts: string[] = []
  let anyNonEmpty = false
  for (let c = 0; c < count; c++) {
    const norm = (headerTexts[c] ?? '').trim().toLowerCase()
    if (norm.length > 0) anyNonEmpty = true
    parts.push(norm)
  }
  if (!anyNonEmpty) return `empty:${count}`
  return `h:${parts.join('|')}`
}

export function tableHeaderSignature(model: TableModel): string {
  const texts = model.header.cells.map((c) => (c.missing ? '' : c.text))
  return tableHeaderSignatureFromTexts(texts, model.columnCount)
}

/** Assigns deterministic `<sig>#<occ>` keys for all tables in document order. */
export function assignTableKeys(models: readonly TableModel[]): string[] {
  const counts = new Map<string, number>()
  return models.map((m) => {
    const sig = tableHeaderSignature(m)
    const occ = counts.get(sig) ?? 0
    counts.set(sig, occ + 1)
    return `${sig}#${occ}`
  })
}

/** Computes the `<sig>#<occ>` key for table `index` in a document's ordered table list. */
export function computeTableKey(models: readonly TableModel[], index: number): string {
  const target = models[index]
  if (!target) return ''
  const sig = tableHeaderSignature(target)
  let occ = 0
  for (let i = 0; i < index; i++) {
    if (tableHeaderSignature(models[i]) === sig) occ++
  }
  return `${sig}#${occ}`
}

/** Computes the header signature after applying a column structural edit, so
 * re-keying can happen atomically before CM6 recreates the table widget. */
export function headerSignatureAfterStructuralOp(model: TableModel, op: TableStructuralOp): string {
  const texts = Array.from({ length: model.columnCount }, (_, c) => {
    const cell = model.header.cells[c]
    return !cell || cell.missing ? '' : cell.text
  })
  switch (op.kind) {
    case 'insertCol': {
      const idx = op.where === 'right' ? op.col + 1 : op.col
      const clamped = Math.min(Math.max(idx, 0), texts.length)
      texts.splice(clamped, 0, '')
      return tableHeaderSignatureFromTexts(texts, texts.length)
    }
    case 'deleteCol': {
      if (op.col >= 0 && op.col < texts.length && texts.length > 1) {
        texts.splice(op.col, 1)
      }
      return tableHeaderSignatureFromTexts(texts, texts.length)
    }
    case 'moveCol': {
      const other = op.dir === 'left' ? op.col - 1 : op.col + 1
      if (op.col >= 0 && op.col < texts.length && other >= 0 && other < texts.length) {
        const tmp = texts[op.col]
        texts[op.col] = texts[other]
        texts[other] = tmp
      }
      return tableHeaderSignatureFromTexts(texts, texts.length)
    }
    default:
      return tableHeaderSignature(model)
  }
}

/** Moves an entry from `oldKey` to `newKey` when a table's header text is edited
 * in place, preserving manual sizes across header edits. */
export function rekeyTableLayout(
  layouts: TableLayoutsMap,
  oldKey: string,
  newKey: string,
): TableLayoutsMap {
  if (!oldKey || !newKey || oldKey === newKey) return layouts
  const existing = layouts[oldKey]
  if (!existing) return layouts
  const next: TableLayoutsMap = { ...layouts }
  delete next[oldKey]
  if (!next[newKey]) {
    next[newKey] = existing
  }
  return next
}

/** Drops keys that no longer match any table in the document (e.g. after heavy
 * external edits) to keep `reading_state.state_json` compact. */
export function pruneStaleTableKeys(
  layouts: TableLayoutsMap,
  validKeys: ReadonlySet<string>,
): TableLayoutsMap {
  const out: TableLayoutsMap = {}
  for (const [key, val] of Object.entries(layouts)) {
    if (!validKeys.has(key)) continue
    const clean = sanitizeTableOverride(val)
    if (clean) out[key] = clean
  }
  return out
}

function shiftMapInsert(
  map: Record<string, number> | undefined,
  insertIndex: number,
): Record<string, number> | undefined {
  if (!map) return undefined
  const out: Record<string, number> = {}
  let count = 0
  for (const [k, v] of Object.entries(map)) {
    const idx = Number(k)
    const nextIdx = idx >= insertIndex ? idx + 1 : idx
    out[String(nextIdx)] = v
    count++
  }
  return count > 0 ? out : undefined
}

function shiftMapDelete(
  map: Record<string, number> | undefined,
  deleteIndex: number,
): Record<string, number> | undefined {
  if (!map) return undefined
  const out: Record<string, number> = {}
  let count = 0
  for (const [k, v] of Object.entries(map)) {
    const idx = Number(k)
    if (idx === deleteIndex) continue
    const nextIdx = idx > deleteIndex ? idx - 1 : idx
    out[String(nextIdx)] = v
    count++
  }
  return count > 0 ? out : undefined
}

function shiftMapSwap(
  map: Record<string, number> | undefined,
  a: number,
  b: number,
): Record<string, number> | undefined {
  if (!map || a === b || a < 0 || b < 0) return map
  const out: Record<string, number> = { ...map }
  const ka = String(a)
  const kb = String(b)
  const va = map[ka]
  const vb = map[kb]
  if (vb !== undefined) out[ka] = vb
  else delete out[ka]
  if (va !== undefined) out[kb] = va
  else delete out[kb]
  return Object.keys(out).length > 0 ? out : undefined
}

function packOverride(
  cols: Record<string, number> | undefined,
  rows: Record<string, number> | undefined,
): TableLayoutOverride | null {
  const out: TableLayoutOverride = {}
  if (cols && Object.keys(cols).length > 0) out.cols = cols
  if (rows && Object.keys(rows).length > 0) out.rows = rows
  return hasLayoutOverrides(out) ? out : null
}

export function shiftLayoutOnInsertCol(
  ov: TableLayoutOverride | null | undefined,
  col: number,
  where: 'left' | 'right',
): TableLayoutOverride | null {
  if (!ov) return null
  const insertIndex = where === 'right' ? col + 1 : col
  return packOverride(shiftMapInsert(ov.cols, insertIndex), ov.rows)
}

export function shiftLayoutOnDeleteCol(
  ov: TableLayoutOverride | null | undefined,
  col: number,
): TableLayoutOverride | null {
  if (!ov) return null
  return packOverride(shiftMapDelete(ov.cols, col), ov.rows)
}

export function shiftLayoutOnMoveCol(
  ov: TableLayoutOverride | null | undefined,
  col: number,
  dir: 'left' | 'right',
): TableLayoutOverride | null {
  if (!ov) return null
  const other = dir === 'left' ? col - 1 : col + 1
  return packOverride(shiftMapSwap(ov.cols, col, other), ov.rows)
}

export function shiftLayoutOnInsertRow(
  ov: TableLayoutOverride | null | undefined,
  row: number,
  where: 'above' | 'below',
): TableLayoutOverride | null {
  if (!ov) return null
  const insertIndex = where === 'below' ? row + 1 : row
  return packOverride(ov.cols, shiftMapInsert(ov.rows, insertIndex))
}

export function shiftLayoutOnDeleteRow(
  ov: TableLayoutOverride | null | undefined,
  row: number,
): TableLayoutOverride | null {
  if (!ov) return null
  return packOverride(ov.cols, shiftMapDelete(ov.rows, row))
}

export function shiftLayoutOnMoveRow(
  ov: TableLayoutOverride | null | undefined,
  row: number,
  dir: 'up' | 'down',
): TableLayoutOverride | null {
  if (!ov) return null
  const other = dir === 'up' ? row - 1 : row + 1
  return packOverride(ov.cols, shiftMapSwap(ov.rows, row, other))
}

export function applyStructuralOpToOverride(
  ov: TableLayoutOverride | null | undefined,
  op: TableStructuralOp,
): TableLayoutOverride | null {
  switch (op.kind) {
    case 'insertCol':
      return shiftLayoutOnInsertCol(ov, op.col, op.where)
    case 'deleteCol':
      return shiftLayoutOnDeleteCol(ov, op.col)
    case 'moveCol':
      return shiftLayoutOnMoveCol(ov, op.col, op.dir)
    case 'insertRow':
      return shiftLayoutOnInsertRow(ov, op.row, op.where)
    case 'deleteRow':
      return shiftLayoutOnDeleteRow(ov, op.row)
    case 'moveRow':
      return shiftLayoutOnMoveRow(ov, op.row, op.dir)
  }
}

/** Merges manual column-width overrides over `#62` auto-computed widths so
 * cell typing preserves resized columns while recalculating untouched ones. */
export function resolveEffectiveColumnWidths(
  autoWidths: readonly number[],
  ov?: TableLayoutOverride | null,
): number[] {
  if (!ov?.cols) return [...autoWidths]
  return autoWidths.map((auto, c) => {
    const manual = ov.cols?.[String(c)]
    if (manual === undefined) return auto
    const clamped = clampColWidth(manual)
    return clamped ?? auto
  })
}
