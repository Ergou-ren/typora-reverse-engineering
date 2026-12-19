// Shared table action executors used by both ADR 0002 tableCommands and the
// floating table toolbar / divider `+` inserters (Issue #140).
// Kept free of imports from `table.ts` to avoid circular module graphs.
import type { EditorView } from '@codemirror/view'
import type { ChangeSpec } from '@codemirror/state'
import { isolateHistory } from '@codemirror/commands'
import { platform } from '../../../platform'
import { notifySuccess } from '../../../shell/uiStore'
import { t } from '../../../i18n'
import {
  deleteColumnChange,
  deleteRowChange,
  deleteTableChange,
  formatTableChange,
  insertColumnChange,
  insertRowChange,
  setAlignChange,
  type Align,
  type TableModel,
} from './tableModel'
import { getTableLayoutStore, predictedTableKeyAfterOp, tableKeyForModel } from './tableLayoutStore'
import type { TableStructuralOp } from './tableResizeState'

/** Shifts manual column/row size overrides in `TableLayoutStore` right before a
 * structural edit dispatches so the rebuilt TableWidget picks up the shifted
 * indices synchronously without flashing (Issue #141). */
export function shiftTableLayoutsBeforeOp(
  view: EditorView,
  model: TableModel,
  op: TableStructuralOp,
): void {
  const store = getTableLayoutStore(view)
  const oldKey = tableKeyForModel(view.state, model)
  if (!oldKey || !store.hasOverrides(oldKey)) return
  const newKey = predictedTableKeyAfterOp(view.state, model, op)
  store.applyStructuralShift(oldKey, newKey, op)
}

export type RefocusCellFn = (
  view: EditorView,
  from: number,
  to: number,
  row: number,
  col: number,
) => void

function isEmptyChange(changes: ChangeSpec): boolean {
  return Array.isArray(changes) && changes.length === 0
}

/** Copies the table's exact Markdown source range to the system clipboard and
 * displays a `role="status"` success toast (Issue #70 / #140). */
export function executeCopyTableMarkdown(view: EditorView, model: TableModel): boolean {
  const from = Math.min(Math.max(model.from, 0), view.state.doc.length)
  const to = Math.min(Math.max(model.to, from), view.state.doc.length)
  const markdown = view.state.doc.sliceString(from, to)
  void platform.writeClipboardText(markdown).then((ok) => {
    if (ok) notifySuccess(t('table.copiedMarkdown'))
  })
  return true
}

/** Deletes the whole table cleanly (converging extra blank lines) in one atomic
 * transaction so single-step undo restores it byte-for-byte. */
export function executeDeleteTable(view: EditorView, model: TableModel): boolean {
  if (view.state.readOnly) return false
  const oldKey = tableKeyForModel(view.state, model)
  const plan = deleteTableChange(model, view.state.doc)
  if (oldKey) getTableLayoutStore(view).deleteTable(oldKey)
  view.dispatch({
    changes: plan.changes,
    selection: { anchor: plan.anchor },
    userEvent: 'delete.table',
    annotations: isolateHistory.of('full'),
  })
  view.focus()
  return true
}

/** Formats/re-pads the whole table. Preserves focused cell when provided. */
export function executeFormatTable(
  view: EditorView,
  model: TableModel,
  focused: { row: number; col: number } | null,
  refocus?: RefocusCellFn,
): boolean {
  if (view.state.readOnly) return false
  const { from, to } = model
  view.dispatch({
    changes: formatTableChange(model, view.state.doc),
    userEvent: 'input.table.format',
    annotations: isolateHistory.of('full'),
  })
  if (focused && refocus) {
    refocus(view, from, to, focused.row, focused.col)
  }
  return true
}

/** Sets alignment on column `col`, keeping focus on `(row, col)`. */
export function executeSetAlign(
  view: EditorView,
  model: TableModel,
  row: number,
  col: number,
  align: Align,
  refocus?: RefocusCellFn,
): boolean {
  if (view.state.readOnly) return false
  const changes = setAlignChange(model, col, align)
  if (isEmptyChange(changes)) return false
  const { from, to } = model
  view.dispatch({
    changes,
    userEvent: 'input.table.align',
    annotations: isolateHistory.of('full'),
  })
  refocus?.(view, from, to, row, col)
  return true
}

/** Inserts an empty row above/below `row` and focuses the newly created row. */
export function executeInsertRow(
  view: EditorView,
  model: TableModel,
  row: number,
  where: 'above' | 'below',
  focusCol: number,
  refocus?: RefocusCellFn,
): boolean {
  if (view.state.readOnly) return false
  const changes = insertRowChange(model, row, where)
  if (isEmptyChange(changes)) return false
  const { from, to } = model
  shiftTableLayoutsBeforeOp(view, model, { kind: 'insertRow', row, where })
  view.dispatch({
    changes,
    userEvent: 'input.table.insertRow',
    annotations: isolateHistory.of('full'),
  })
  const targetRow = where === 'below' ? row + 1 : row
  const clampedCol = Math.min(Math.max(focusCol, 0), Math.max(model.columnCount - 1, 0))
  refocus?.(view, from, to, targetRow, clampedCol)
  return true
}

/** Deletes body row `row` (header `row === 0` is forbidden) and keeps focus in range. */
export function executeDeleteRow(
  view: EditorView,
  model: TableModel,
  row: number,
  col: number,
  refocus?: RefocusCellFn,
): boolean {
  if (view.state.readOnly) return false
  if (row === 0 || model.rows.length === 0) return false
  const changes = deleteRowChange(model, row)
  if (isEmptyChange(changes)) return false
  const { from, to } = model
  const rowsBefore = model.rows.length
  shiftTableLayoutsBeforeOp(view, model, { kind: 'deleteRow', row })
  view.dispatch({
    changes,
    userEvent: 'delete.tableRow',
    annotations: isolateHistory.of('full'),
  })
  const targetRow = Math.min(row, rowsBefore - 1)
  refocus?.(view, from, to, targetRow, col)
  return true
}

/** Inserts an empty column left/right of `col` and focuses the newly created column. */
export function executeInsertColumn(
  view: EditorView,
  model: TableModel,
  col: number,
  where: 'left' | 'right',
  focusRow: number,
  refocus?: RefocusCellFn,
): boolean {
  if (view.state.readOnly) return false
  const changes = insertColumnChange(model, col, where, view.state.doc)
  if (isEmptyChange(changes)) return false
  const { from, to } = model
  shiftTableLayoutsBeforeOp(view, model, { kind: 'insertCol', col, where })
  view.dispatch({
    changes,
    userEvent: 'input.table.insertCol',
    annotations: isolateHistory.of('full'),
  })
  const targetCol = where === 'right' ? col + 1 : col
  const clampedRow = Math.min(Math.max(focusRow, 0), model.rows.length)
  refocus?.(view, from, to, clampedRow, targetCol)
  return true
}

/** Deletes column `col` (last remaining column is forbidden) and keeps focus in range. */
export function executeDeleteColumn(
  view: EditorView,
  model: TableModel,
  row: number,
  col: number,
  refocus?: RefocusCellFn,
): boolean {
  if (view.state.readOnly) return false
  if (model.columnCount <= 1) return false
  const changes = deleteColumnChange(model, col, view.state.doc)
  if (isEmptyChange(changes)) return false
  const { from, to } = model
  shiftTableLayoutsBeforeOp(view, model, { kind: 'deleteCol', col })
  view.dispatch({
    changes,
    userEvent: 'delete.tableCol',
    annotations: isolateHistory.of('full'),
  })
  const targetCol = Math.min(col, model.columnCount - 2)
  refocus?.(view, from, to, row, targetCol)
  return true
}
