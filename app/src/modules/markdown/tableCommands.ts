// Table structural commands (ADR 0008 §2.4 phase 2): all act on the focused
// cell — found through document.activeElement inside the editor — and
// refocus the logically corresponding cell after the edit. Pure transforms
// live in blocks/tableModel.ts.
import type { Command, Binding } from '../../commands/types'
import type { CommandContext } from '../../commands/types'
import type { EditorView } from '@codemirror/view'
import { focusedTableCell, refocusCell } from './blocks/table'
import {
  executeCopyTableMarkdown,
  executeDeleteColumn,
  executeDeleteRow,
  executeDeleteTable,
  executeFormatTable,
  shiftTableLayoutsBeforeOp,
} from './blocks/tableActions'
import type { TableStructuralOp } from './blocks/tableResizeState'
import {
  insertRowChange,
  insertColumnChange,
  moveRowChange,
  moveColumnChange,
  setAlignChange,
  insertTableText,
  type Align,
  type TableModel,
} from './blocks/tableModel'
import type { ChangeSpec } from '@codemirror/state'

const SCOPE = 'module:markdown' as const

interface Focus {
  model: TableModel
  view: EditorView
  row: number
  col: number
}

function focus(ctx: CommandContext): Focus | null {
  if (!ctx.editor) return null
  const f = focusedTableCell((ctx.editor as EditorView).dom)
  if (!f) return null
  // Re-parse from the live document — the live box's model is refreshed by
  // updateDOM on every rescan, so it is current.
  return { model: f.live.model, view: f.live.view, row: f.row, col: f.col }
}

function structural(
  id: string,
  title: string,
  spec: (f: Focus) => ChangeSpec | null,
  /** Where the focus goes after the edit, given the pre-edit position. */
  focusTo: (f: Focus) => { row: number; col: number },
  titleKey?: import('../../i18n').Key,
  layoutOp?: (f: Focus) => TableStructuralOp | null,
): Command {
  return {
    id,
    title,
    titleKey,
    scope: SCOPE,
    widgetSafe: true,
    run(ctx) {
      const f = focus(ctx)
      if (!f || f.view.state.readOnly) return false
      const changes = spec(f)
      if (!changes || (Array.isArray(changes) && changes.length === 0)) return false
      const { from, to } = f.model
      const op = layoutOp?.(f)
      if (op) shiftTableLayoutsBeforeOp(f.view, f.model, op)
      f.view.dispatch({ changes, userEvent: 'input.type' })
      const target = focusTo(f)
      refocusCell(f.view, from, to, target.row, target.col)
      return true
    },
  }
}

/** true when a table cell is focused — used by editor command delegation. */
export function tableCellFocused(ctx: CommandContext): boolean {
  return focus(ctx) !== null
}

function tableCmdRun(id: string, ctx: CommandContext): boolean {
  const cmd = tableCommands().find((c) => c.id === id)
  return cmd ? (cmd.run(ctx) as boolean) : false
}

/** Delegation entry points for editor.insertBlankLine / editor.moveLine*. */
export function delegateToTable(
  command: 'insertRowBelow' | 'moveRowUp' | 'moveRowDown',
  ctx: CommandContext,
): boolean {
  return tableCmdRun('table.' + command, ctx)
}

export function tableCommands(): Command[] {
  const align = (a: Align, title: string, titleKey: import('../../i18n').Key): Command =>
    structural(
      'table.align' + title,
      'Align ' + title,
      (f) => setAlignChange(f.model, f.col, a),
      (f) => ({
        row: f.row,
        col: f.col,
      }),
      titleKey,
    )
  return [
    structural(
      'table.insertRowAbove',
      'Insert Row Above',
      (f) => insertRowChange(f.model, f.row, 'above'),
      (f) => ({
        row: f.row,
        col: f.col,
      }),
      'cmd.table.insertRowAbove',
      (f) => ({ kind: 'insertRow', row: f.row, where: 'above' }),
    ),
    structural(
      'table.insertRowBelow',
      'Insert Row Below',
      (f) => insertRowChange(f.model, f.row, 'below'),
      (f) => ({ row: f.row + 1, col: f.col }),
      'cmd.table.insertRowBelow',
      (f) => ({ kind: 'insertRow', row: f.row, where: 'below' }),
    ),
    {
      id: 'table.deleteRow',
      title: 'Delete Row',
      titleKey: 'cmd.table.deleteRow',
      scope: SCOPE,
      widgetSafe: true,
      run(ctx) {
        const f = focus(ctx)
        if (!f) return false
        return executeDeleteRow(f.view, f.model, f.row, f.col, refocusCell)
      },
    },
    structural(
      'table.insertColumnLeft',
      'Insert Column Left',
      (f) => insertColumnChange(f.model, f.col, 'left', f.view.state.doc),
      (f) => ({ row: f.row, col: f.col }),
      'cmd.table.insertColumnLeft',
      (f) => ({ kind: 'insertCol', col: f.col, where: 'left' }),
    ),
    structural(
      'table.insertColumnRight',
      'Insert Column Right',
      (f) => insertColumnChange(f.model, f.col, 'right', f.view.state.doc),
      (f) => ({ row: f.row, col: f.col + 1 }),
      'cmd.table.insertColumnRight',
      (f) => ({ kind: 'insertCol', col: f.col, where: 'right' }),
    ),
    {
      id: 'table.deleteColumn',
      title: 'Delete Column',
      titleKey: 'cmd.table.deleteColumn',
      scope: SCOPE,
      widgetSafe: true,
      run(ctx) {
        const f = focus(ctx)
        if (!f) return false
        return executeDeleteColumn(f.view, f.model, f.row, f.col, refocusCell)
      },
    },
    structural(
      'table.moveRowUp',
      'Move Row Up',
      (f) => {
        if (f.row < 2) return null // header + first body row can't move up
        return moveRowChange(f.model, f.row, 'up', f.view.state.doc)
      },
      (f) => ({ row: f.row - 1, col: f.col }),
      'cmd.table.moveRowUp',
      (f) => ({ kind: 'moveRow', row: f.row, dir: 'up' }),
    ),
    structural(
      'table.moveRowDown',
      'Move Row Down',
      (f) => {
        if (f.row < 1 || f.row >= f.model.rows.length) return null
        return moveRowChange(f.model, f.row, 'down', f.view.state.doc)
      },
      (f) => ({ row: f.row + 1, col: f.col }),
      'cmd.table.moveRowDown',
      (f) => ({ kind: 'moveRow', row: f.row, dir: 'down' }),
    ),
    structural(
      'table.moveColumnLeft',
      'Move Column Left',
      (f) => (f.col < 1 ? null : moveColumnChange(f.model, f.col, 'left', f.view.state.doc)),
      (f) => ({ row: f.row, col: f.col - 1 }),
      'cmd.table.moveColumnLeft',
      (f) => ({ kind: 'moveCol', col: f.col, dir: 'left' }),
    ),
    structural(
      'table.moveColumnRight',
      'Move Column Right',
      (f) =>
        f.col >= f.model.columnCount - 1
          ? null
          : moveColumnChange(f.model, f.col, 'right', f.view.state.doc),
      (f) => ({ row: f.row, col: f.col + 1 }),
      'cmd.table.moveColumnRight',
      (f) => ({ kind: 'moveCol', col: f.col, dir: 'right' }),
    ),
    align('left', 'Left', 'cmd.table.alignLeft'),
    align('center', 'Center', 'cmd.table.alignCenter'),
    align('right', 'Right', 'cmd.table.alignRight'),
    align('none', 'None', 'cmd.table.alignNone'),
    {
      id: 'table.format',
      title: 'Format Table',
      titleKey: 'cmd.table.format',
      scope: SCOPE,
      widgetSafe: true,
      run(ctx) {
        const f = focus(ctx)
        if (!f) return false
        return executeFormatTable(f.view, f.model, { row: f.row, col: f.col }, refocusCell)
      },
    },
    {
      id: 'table.copyMarkdown',
      title: 'Copy Table Markdown',
      titleKey: 'cmd.table.copyMarkdown',
      scope: SCOPE,
      widgetSafe: true,
      run(ctx) {
        const f = focus(ctx)
        if (!f) return false
        return executeCopyTableMarkdown(f.view, f.model)
      },
    },
    {
      id: 'table.deleteTable',
      title: 'Delete Table',
      titleKey: 'cmd.table.deleteTable',
      scope: SCOPE,
      widgetSafe: true,
      run(ctx) {
        const f = focus(ctx)
        if (!f) return false
        return executeDeleteTable(f.view, f.model)
      },
    },
    {
      id: 'table.insert',
      title: 'Insert Table',
      titleKey: 'cmd.table.insert',
      scope: SCOPE,
      widgetSafe: true,
      run(ctx) {
        if (!ctx.editor) return false
        const view = ctx.editor as EditorView
        const pos = view.state.selection.main.head
        const line = view.state.doc.lineAt(pos)
        // Fresh lines: blank line before unless at line start after a blank
        // line or document start; blank line after unless at document end.
        let insert = ''
        let tableFrom = line.from
        if (line.text.trim() !== '') {
          insert = insertTableText()
          const atLineStart = pos === line.from
          if (atLineStart) {
            tableFrom = pos
            insert += '\n'
          } else {
            tableFrom = line.to + 1
            insert = '\n' + insert + '\n'
          }
          view.dispatch({
            changes: { from: atLineStart ? pos : line.to, to: atLineStart ? pos : line.to, insert },
            userEvent: 'input.type',
          })
        } else {
          tableFrom = line.from
          view.dispatch({
            changes: { from: line.from, to: line.to, insert: insertTableText() },
            userEvent: 'input.type',
          })
        }
        refocusCell(view, tableFrom, tableFrom + insertTableText().length, 0, 0)
        return true
      },
    },
  ]
}

export function tableBindings(): Binding[] {
  return [
    { key: 'Ctrl-Mod-ArrowLeft', command: 'table.moveColumnLeft' },
    { key: 'Ctrl-Mod-ArrowRight', command: 'table.moveColumnRight' },
  ]
}
