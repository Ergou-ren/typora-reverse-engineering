import { describe, it, expect } from 'vitest'
import { Text } from '@codemirror/state'
import { parseTable } from './tableModel'
import {
  TABLE_RESIZE_COL_MIN_PX,
  TABLE_RESIZE_COL_MAX_PX,
  TABLE_RESIZE_ROW_MIN_PX,
  TABLE_RESIZE_ROW_MAX_PX,
  clampColWidth,
  clampRowHeight,
  sanitizeTableOverride,
  sanitizeTableLayouts,
  extractTableLayouts,
  mergeReadingStateWithTableLayouts,
  tableHeaderSignature,
  assignTableKeys,
  computeTableKey,
  headerSignatureAfterStructuralOp,
  rekeyTableLayout,
  pruneStaleTableKeys,
  shiftLayoutOnInsertCol,
  shiftLayoutOnDeleteCol,
  shiftLayoutOnMoveCol,
  shiftLayoutOnInsertRow,
  shiftLayoutOnDeleteRow,
  shiftLayoutOnMoveRow,
  resolveEffectiveColumnWidths,
} from './tableResizeState'

function parse(md: string) {
  const doc = Text.of(md.trimEnd().split('\n'))
  const model = parseTable(doc, 0, doc.length)
  if (!model) throw new Error('expected valid table')
  return model
}

describe('tableResizeState clamping & sanitization (Issue #141)', () => {
  it('clamps column widths to [64, 800] and row heights to [32, 400]', () => {
    expect(clampColWidth(10)).toBe(TABLE_RESIZE_COL_MIN_PX)
    expect(clampColWidth(64)).toBe(64)
    expect(clampColWidth(240.6)).toBe(241)
    expect(clampColWidth(1200)).toBe(TABLE_RESIZE_COL_MAX_PX)
    expect(clampColWidth(Number.NaN)).toBeNull()
    expect(clampColWidth(Number.POSITIVE_INFINITY)).toBeNull()

    expect(clampRowHeight(8)).toBe(TABLE_RESIZE_ROW_MIN_PX)
    expect(clampRowHeight(32)).toBe(32)
    expect(clampRowHeight(72.4)).toBe(72)
    expect(clampRowHeight(999)).toBe(TABLE_RESIZE_ROW_MAX_PX)
    expect(clampRowHeight(Number.NaN)).toBeNull()
    expect(clampRowHeight(Number.NEGATIVE_INFINITY)).toBeNull()
  })

  it('sanitizes corrupt/out-of-bounds overrides and drops empty tables', () => {
    expect(
      sanitizeTableOverride(
        {
          cols: { '0': 20, '1': 999, '-1': 120, '2.5': 150, bad: 100, '3': 'wide', '4': NaN },
          rows: { '0': 10, '1': 500, '2': 64, '-2': 40 },
        },
        { cols: 3, rows: 3 },
      ),
    ).toEqual({
      cols: { '0': 64, '1': 800 },
      rows: { '0': 32, '1': 400, '2': 64 },
    })

    expect(sanitizeTableOverride({ cols: {}, rows: {} })).toBeNull()
    expect(sanitizeTableOverride(null)).toBeNull()
    expect(sanitizeTableOverride('bad')).toBeNull()

    expect(
      sanitizeTableLayouts({
        'h:a|b#0': { cols: { '0': 180 } },
        'h:empty#0': { cols: {}, rows: {} },
        '': { cols: { '0': 120 } },
      }),
    ).toEqual({
      'h:a|b#0': { cols: { '0': 180 } },
    })
  })
})

describe('tableResizeState fingerprinting & re-keying (Issue #141)', () => {
  it('generates normalized header signatures, duplicate occurrence suffixes, and empty-header keys', () => {
    const t1 = parse('| Name | Role | Note |\n| --- | --- | --- |\n| A | B | C |')
    const t2 = parse('|  name  | ROLE | note |\n| --- | --- | --- |\n| X | Y | Z |')
    const tEmpty = parse('|  |  |  |\n| --- | --- | --- |\n| 1 | 2 | 3 |')
    const tEmpty2 = parse('|   |   |   |\n| --- | --- | --- |\n| 4 | 5 | 6 |')

    expect(tableHeaderSignature(t1)).toBe('h:name|role|note')
    expect(tableHeaderSignature(t2)).toBe('h:name|role|note')
    expect(tableHeaderSignature(tEmpty)).toBe('empty:3')

    const models = [t1, tEmpty, t2, tEmpty2]
    expect(assignTableKeys(models)).toEqual([
      'h:name|role|note#0',
      'empty:3#0',
      'h:name|role|note#1',
      'empty:3#1',
    ])
    expect(computeTableKey(models, 2)).toBe('h:name|role|note#1')
  })

  it('re-keys cleanly on header edit and predicts signature after column ops', () => {
    const t = parse('| Name | Role | Note |\n| --- | --- | --- |\n| A | B | C |')
    expect(headerSignatureAfterStructuralOp(t, { kind: 'insertCol', col: 0, where: 'right' })).toBe(
      'h:name||role|note',
    )
    expect(headerSignatureAfterStructuralOp(t, { kind: 'deleteCol', col: 1 })).toBe('h:name|note')
    expect(headerSignatureAfterStructuralOp(t, { kind: 'moveCol', col: 0, dir: 'right' })).toBe(
      'h:role|name|note',
    )

    const initial = { 'h:name|role#0': { cols: { '0': 220 } } }
    expect(rekeyTableLayout(initial, 'h:name|role#0', 'h:title|role#0')).toEqual({
      'h:title|role#0': { cols: { '0': 220 } },
    })

    expect(
      pruneStaleTableKeys(
        {
          'h:keep#0': { cols: { '0': 200 } },
          'h:gone#0': { cols: { '0': 300 } },
        },
        new Set(['h:keep#0']),
      ),
    ).toEqual({ 'h:keep#0': { cols: { '0': 200 } } })
  })
})

describe('tableResizeState structural index shifting (Issue #141)', () => {
  const base = {
    cols: { '0': 140, '1': 220, '2': 300 },
    rows: { '0': 44, '1': 64, '2': 88 },
  }

  it('shifts column indices on insertCol, deleteCol, and moveCol', () => {
    expect(shiftLayoutOnInsertCol(base, 1, 'left')).toEqual({
      cols: { '0': 140, '2': 220, '3': 300 },
      rows: base.rows,
    })
    expect(shiftLayoutOnInsertCol(base, 1, 'right')).toEqual({
      cols: { '0': 140, '1': 220, '3': 300 },
      rows: base.rows,
    })
    expect(shiftLayoutOnDeleteCol(base, 1)).toEqual({
      cols: { '0': 140, '1': 300 },
      rows: base.rows,
    })
    expect(shiftLayoutOnMoveCol(base, 1, 'right')).toEqual({
      cols: { '0': 140, '1': 300, '2': 220 },
      rows: base.rows,
    })
    expect(shiftLayoutOnMoveCol({ cols: { '0': 180 } }, 0, 'right')).toEqual({
      cols: { '1': 180 },
    })
  })

  it('shifts row indices on insertRow, deleteRow, and moveRow', () => {
    expect(shiftLayoutOnInsertRow(base, 1, 'above')).toEqual({
      cols: base.cols,
      rows: { '0': 44, '2': 64, '3': 88 },
    })
    expect(shiftLayoutOnInsertRow(base, 1, 'below')).toEqual({
      cols: base.cols,
      rows: { '0': 44, '1': 64, '3': 88 },
    })
    expect(shiftLayoutOnDeleteRow(base, 1)).toEqual({
      cols: base.cols,
      rows: { '0': 44, '1': 88 },
    })
    expect(shiftLayoutOnMoveRow(base, 2, 'up')).toEqual({
      cols: base.cols,
      rows: { '0': 44, '1': 88, '2': 64 },
    })
  })
})

describe('tableResizeState reading_state shallow merge & effective widths (Issue #141)', () => {
  it('shallow-merges tableLayouts without clobbering unknown top-level keys and writes empty map on reset', () => {
    const existing = {
      scrollTop: 420,
      customFlag: true,
      tableLayouts: { 'h:old#0': { cols: { '0': 180 } } },
    }
    expect(extractTableLayouts(existing)).toEqual({ 'h:old#0': { cols: { '0': 180 } } })

    const updated = mergeReadingStateWithTableLayouts(existing, {
      'h:new#0': { cols: { '1': 260 }, rows: { '1': 72 } },
    })
    expect(updated).toEqual({
      scrollTop: 420,
      customFlag: true,
      version: 1,
      tableLayouts: {
        'h:new#0': { cols: { '1': 260 }, rows: { '1': 72 } },
      },
    })

    const cleared = mergeReadingStateWithTableLayouts(updated, {})
    expect(cleared).toEqual({
      scrollTop: 420,
      customFlag: true,
      version: 1,
      tableLayouts: {},
    })
  })

  it('merges manual column overrides over auto-calculated widths', () => {
    expect(resolveEffectiveColumnWidths([100, 120, 140], { cols: { '1': 420 } })).toEqual([
      100, 420, 140,
    ])
    expect(resolveEffectiveColumnWidths([100, 120], null)).toEqual([100, 120])
  })
})
