// Floating table toolbar (scheme 2A) and event-delegated divider `+` row/column
// inserters (scheme 3A) for TableWidget (Issue #140).
//
// Performance & DOM budget:
// - Strictly 1 `.wb-table-toolbar`, 1 `.wb-table-plus-row`, 1 `.wb-table-plus-col`,
//   and 1 `.wb-table-insert-line` per table — never per-cell or per-gap nodes.
// - Single rAF-throttled `pointermove` listener on `.wb-table` using event
//   delegation; zero `doc.toString()`, zero React re-renders.
import type { EditorView } from '@codemirror/view'
import { createDomIcon, type DomIconName } from '../../../ui/domIcons'
import { t, type Key } from '../../../i18n'
import type { Align, TableModel } from './tableModel'
import {
  executeCopyTableMarkdown,
  executeDeleteColumn,
  executeDeleteRow,
  executeDeleteTable,
  executeFormatTable,
  executeInsertColumn,
  executeInsertRow,
  executeSetAlign,
  type RefocusCellFn,
} from './tableActions'

export interface TableChromeHost {
  wrap: HTMLElement
  scrollBox: HTMLElement
  table: HTMLElement
  getModel: () => TableModel
  getView: () => EditorView
  refocusCell: RefocusCellFn
  commitActiveCell: () => void
  /** Phase 2 (#141): whether this table currently has any manual col/row overrides. */
  hasLayoutOverrides?: () => boolean
  /** Phase 2 (#141): clears all manual col/row overrides for this table. */
  onResetSizes?: () => void
  /** Phase 2 (#141): true while a column/row drag resize is active (suppresses `+` hover). */
  isResizing?: () => boolean
}

export interface TableChromeController {
  refreshToolbar: (focusedOverride?: { row: number; col: number } | null) => void
  hidePlus: () => void
  destroy: () => void
}

type ToolbarAction =
  | 'alignLeft'
  | 'alignCenter'
  | 'alignRight'
  | 'insertRowBelow'
  | 'insertColumnRight'
  | 'deleteRow'
  | 'deleteColumn'
  | 'format'
  | 'copyMarkdown'
  | 'resetSizes'
  | 'deleteTable'

interface RowInsertTarget {
  /** Body or header row index after which to insert (`insertRowChange(model, afterRow, 'below')`). */
  afterRow: number
  lineY: number
  lineLeft: number
  lineWidth: number
}

interface ColInsertTarget {
  col: number
  where: 'left' | 'right'
  lineX: number
  lineTop: number
  lineHeight: number
}

const DIVIDER_THRESHOLD_PX = 10
const EDGE_THRESHOLD_PX = 14
const STICKY_RADIUS_PX = 24
const TOOLBAR_TOP_CLEARANCE_PX = 46

function activeCellInTable(table: HTMLElement): { row: number; col: number } | null {
  const active = document.activeElement
  if (!(active instanceof HTMLElement)) return null
  if (!table.contains(active) || !active.classList.contains('wb-table-cell')) return null
  return { row: Number(active.dataset.row), col: Number(active.dataset.col) }
}

function withHint(label: string, hint: string): string {
  return `${label} — ${hint}`
}

export function attachTableChrome(host: TableChromeHost): TableChromeController {
  const {
    wrap,
    scrollBox,
    table,
    getModel,
    getView,
    refocusCell,
    commitActiveCell,
    hasLayoutOverrides,
    onResetSizes,
    isResizing,
  } = host

  // ---- 1. Floating toolbar (mounted as direct child of `.wb-table`, outside `.wb-table-scroll`) ----
  const toolbar = document.createElement('div')
  toolbar.className = 'wb-table-toolbar'
  toolbar.setAttribute('role', 'toolbar')
  toolbar.setAttribute('aria-label', t('table.toolbar.aria'))

  const buttons = new Map<ToolbarAction, HTMLButtonElement>()

  const addButton = (
    action: ToolbarAction,
    icon: DomIconName,
    labelKey: Key,
    opts?: { danger?: boolean; toggle?: boolean },
  ): HTMLButtonElement => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.tabIndex = -1
    btn.className = opts?.danger ? 'wb-table-tb-btn wb-table-tb-danger' : 'wb-table-tb-btn'
    btn.dataset.action = action
    const label = t(labelKey)
    btn.title = label
    btn.setAttribute('aria-label', label)
    if (opts?.toggle) btn.setAttribute('aria-pressed', 'false')
    btn.appendChild(createDomIcon(icon, { size: 14 }))
    // Never steal focus from the active cell when clicking toolbar buttons.
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault()
    })
    btn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (btn.disabled) return
      runToolbarAction(action)
    })
    toolbar.appendChild(btn)
    buttons.set(action, btn)
    return btn
  }

  const addSep = () => {
    const sep = document.createElement('span')
    sep.className = 'wb-table-tb-sep'
    sep.setAttribute('role', 'separator')
    toolbar.appendChild(sep)
  }

  addButton('alignLeft', 'align-left', 'cmd.table.alignLeft', { toggle: true })
  addButton('alignCenter', 'align-center', 'cmd.table.alignCenter', { toggle: true })
  addButton('alignRight', 'align-right', 'cmd.table.alignRight', { toggle: true })
  addSep()
  addButton('insertRowBelow', 'rows-2-plus-bottom', 'cmd.table.insertRowBelow')
  addButton('insertColumnRight', 'columns-2-plus-right', 'cmd.table.insertColumnRight')
  addButton('deleteRow', 'panel-bottom-close', 'cmd.table.deleteRow')
  addButton('deleteColumn', 'panel-right-close', 'cmd.table.deleteColumn')
  addSep()
  addButton('format', 'table-properties', 'cmd.table.format')
  addButton('copyMarkdown', 'copy', 'cmd.table.copyMarkdown')
  // Phase 2 (#141): mount the "Reset column widths & row heights" button inside
  // the reserved `.wb-table-tb-reset-slot` — visible only when overrides exist.
  const resetSlot = document.createElement('span')
  resetSlot.className = 'wb-table-tb-reset-slot'
  resetSlot.hidden = true
  const resetBtn = document.createElement('button')
  resetBtn.type = 'button'
  resetBtn.tabIndex = -1
  resetBtn.className = 'wb-table-tb-btn'
  resetBtn.dataset.action = 'resetSizes'
  const resetLabel = t('table.toolbar.resetSizes')
  resetBtn.title = resetLabel
  resetBtn.setAttribute('aria-label', resetLabel)
  resetBtn.appendChild(createDomIcon('rotate-ccw', { size: 14 }))
  resetBtn.addEventListener('mousedown', (e) => {
    e.preventDefault()
  })
  resetBtn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (resetBtn.disabled) return
    runToolbarAction('resetSizes')
  })
  resetSlot.appendChild(resetBtn)
  buttons.set('resetSizes', resetBtn)
  toolbar.appendChild(resetSlot)
  addButton('deleteTable', 'trash', 'cmd.table.deleteTable', { danger: true })

  wrap.insertBefore(toolbar, scrollBox)

  function updateToolbarPlacement(): void {
    const scroller = wrap.closest('.wb-editor-scroll, .wb-split-pane') as HTMLElement | null
    if (!scroller) {
      toolbar.classList.remove('wb-table-toolbar-bottom')
      return
    }
    const wrapRect = wrap.getBoundingClientRect()
    const scrollerRect = scroller.getBoundingClientRect()
    // Guard against unlaid-out / jsdom zero rects.
    if (wrapRect.height <= 0 || scrollerRect.height <= 0) {
      toolbar.classList.remove('wb-table-toolbar-bottom')
      return
    }
    const spaceAbove = wrapRect.top - scrollerRect.top
    toolbar.classList.toggle('wb-table-toolbar-bottom', spaceAbove < TOOLBAR_TOP_CLEARANCE_PX)
  }

  function refreshToolbar(focusedOverride?: { row: number; col: number } | null): void {
    const fc = focusedOverride !== undefined ? focusedOverride : activeCellInTable(table)
    const model = getModel()
    const needCell = t('table.toolbar.needCellFocus')

    toolbar.setAttribute('aria-label', t('table.toolbar.aria'))

    // Group 1: alignment (2A — unlocked when a cell is focused)
    const alignDefs: [ToolbarAction, Align, Key][] = [
      ['alignLeft', 'left', 'cmd.table.alignLeft'],
      ['alignCenter', 'center', 'cmd.table.alignCenter'],
      ['alignRight', 'right', 'cmd.table.alignRight'],
    ]
    const currentAlign: Align = fc ? (model.align[fc.col] ?? 'none') : 'none'
    for (const [action, alignVal, key] of alignDefs) {
      const btn = buttons.get(action)!
      const label = t(key)
      const disabled = fc === null
      const active = !disabled && currentAlign === alignVal
      btn.disabled = disabled
      btn.setAttribute('aria-pressed', String(active))
      btn.classList.toggle('is-active', active)
      const tip = disabled
        ? withHint(label, needCell)
        : active
          ? `${label} (${t('cmd.table.alignNone')})`
          : label
      btn.title = tip
      btn.setAttribute('aria-label', tip)
    }

    // Group 2: row & column operations (2A — unlocked when a cell is focused)
    const setRowColBtn = (action: ToolbarAction, key: Key, disabled: boolean, reason?: string) => {
      const btn = buttons.get(action)!
      const label = t(key)
      btn.disabled = disabled
      const tip = disabled && reason ? withHint(label, reason) : label
      btn.title = tip
      btn.setAttribute('aria-label', tip)
    }

    setRowColBtn('insertRowBelow', 'cmd.table.insertRowBelow', fc === null, needCell)
    setRowColBtn('insertColumnRight', 'cmd.table.insertColumnRight', fc === null, needCell)

    const cannotDeleteRow = fc !== null && (fc.row === 0 || model.rows.length === 0)
    setRowColBtn(
      'deleteRow',
      'cmd.table.deleteRow',
      fc === null || cannotDeleteRow,
      fc === null ? needCell : t('table.toolbar.cannotDeleteHeader'),
    )

    const cannotDeleteCol = fc !== null && model.columnCount <= 1
    setRowColBtn(
      'deleteColumn',
      'cmd.table.deleteColumn',
      fc === null || cannotDeleteCol,
      fc === null ? needCell : t('table.toolbar.cannotDeleteLastColumn'),
    )

    // Group 3: whole-table actions (2A — always enabled on hover or focus)
    const wholeDefs: [ToolbarAction, Key][] = [
      ['format', 'cmd.table.format'],
      ['copyMarkdown', 'cmd.table.copyMarkdown'],
      ['deleteTable', 'cmd.table.deleteTable'],
    ]
    for (const [action, key] of wholeDefs) {
      const btn = buttons.get(action)!
      const label = t(key)
      btn.disabled = false
      btn.title = label
      btn.setAttribute('aria-label', label)
    }

    const hasOverrides = Boolean(hasLayoutOverrides?.())
    resetSlot.hidden = !hasOverrides
    const resetTip = t('table.toolbar.resetSizes')
    resetBtn.disabled = !hasOverrides
    resetBtn.title = resetTip
    resetBtn.setAttribute('aria-label', resetTip)

    // Keep `+` button tooltips synced with current locale as well.
    rowPlusBtn.title = t('table.plus.insertRow')
    rowPlusBtn.setAttribute('aria-label', t('table.plus.insertRow'))
    colPlusBtn.title = t('table.plus.insertColumn')
    colPlusBtn.setAttribute('aria-label', t('table.plus.insertColumn'))

    if (fc !== null) updateToolbarPlacement()
  }

  function runToolbarAction(action: ToolbarAction): void {
    const view = getView()
    const fc = activeCellInTable(table)
    if (fc) commitActiveCell()
    const model = getModel()

    switch (action) {
      case 'alignLeft':
      case 'alignCenter':
      case 'alignRight': {
        if (!fc) return
        const want: Align =
          action === 'alignLeft' ? 'left' : action === 'alignCenter' ? 'center' : 'right'
        const current = model.align[fc.col] ?? 'none'
        const next: Align = current === want ? 'none' : want
        executeSetAlign(view, model, fc.row, fc.col, next, refocusCell)
        return
      }
      case 'insertRowBelow': {
        if (!fc) return
        executeInsertRow(view, model, fc.row, 'below', fc.col, refocusCell)
        return
      }
      case 'insertColumnRight': {
        if (!fc) return
        executeInsertColumn(view, model, fc.col, 'right', fc.row, refocusCell)
        return
      }
      case 'deleteRow': {
        if (!fc) return
        executeDeleteRow(view, model, fc.row, fc.col, refocusCell)
        return
      }
      case 'deleteColumn': {
        if (!fc) return
        executeDeleteColumn(view, model, fc.row, fc.col, refocusCell)
        return
      }
      case 'format': {
        executeFormatTable(view, model, fc, refocusCell)
        return
      }
      case 'copyMarkdown': {
        executeCopyTableMarkdown(view, model)
        return
      }
      case 'resetSizes': {
        onResetSizes?.()
        refreshToolbar(fc)
        return
      }
      case 'deleteTable': {
        hidePlus()
        executeDeleteTable(view, model)
        return
      }
    }
  }

  // ---- 2. Shared divider `+` inserters (1 row `+`, 1 col `+`, 1 preview line) ----
  const insertLine = document.createElement('div')
  insertLine.className = 'wb-table-insert-line'
  insertLine.setAttribute('aria-hidden', 'true')

  const rowPlusBtn = document.createElement('button')
  rowPlusBtn.type = 'button'
  rowPlusBtn.tabIndex = -1
  rowPlusBtn.className = 'wb-table-plus-btn wb-table-plus-row'
  rowPlusBtn.dataset.plusKind = 'row'
  rowPlusBtn.title = t('table.plus.insertRow')
  rowPlusBtn.setAttribute('aria-label', t('table.plus.insertRow'))
  rowPlusBtn.appendChild(createDomIcon('plus', { size: 11, strokeWidth: 2.2 }))

  const colPlusBtn = document.createElement('button')
  colPlusBtn.type = 'button'
  colPlusBtn.tabIndex = -1
  colPlusBtn.className = 'wb-table-plus-btn wb-table-plus-col'
  colPlusBtn.dataset.plusKind = 'col'
  colPlusBtn.title = t('table.plus.insertColumn')
  colPlusBtn.setAttribute('aria-label', t('table.plus.insertColumn'))
  colPlusBtn.appendChild(createDomIcon('plus', { size: 11, strokeWidth: 2.2 }))

  wrap.appendChild(insertLine)
  wrap.appendChild(rowPlusBtn)
  wrap.appendChild(colPlusBtn)

  let rowTarget: RowInsertTarget | null = null
  let colTarget: ColInsertTarget | null = null
  let hoveringPlus: 'row' | 'col' | null = null
  let pendingRaf: number | null = null
  let pendingPointer: { clientX: number; clientY: number; target: EventTarget | null } | null = null

  function hideLine(): void {
    insertLine.classList.remove('is-visible', 'is-horizontal', 'is-vertical')
  }

  function showRowLine(target: RowInsertTarget): void {
    insertLine.style.left = `${target.lineLeft}px`
    insertLine.style.top = `${target.lineY - 1}px`
    insertLine.style.width = `${target.lineWidth}px`
    insertLine.style.height = '2px'
    insertLine.classList.remove('is-vertical')
    insertLine.classList.add('is-visible', 'is-horizontal')
  }

  function showColLine(target: ColInsertTarget): void {
    insertLine.style.left = `${target.lineX - 1}px`
    insertLine.style.top = `${target.lineTop}px`
    insertLine.style.width = '2px'
    insertLine.style.height = `${target.lineHeight}px`
    insertLine.classList.remove('is-horizontal')
    insertLine.classList.add('is-visible', 'is-vertical')
  }

  function applyRowTarget(next: RowInsertTarget | null): void {
    rowTarget = next
    if (!next) {
      rowPlusBtn.classList.remove('is-visible')
      delete rowPlusBtn.dataset.afterRow
      if (hoveringPlus === 'row') {
        hoveringPlus = null
        hideLine()
      }
      return
    }
    rowPlusBtn.style.left = `${next.lineLeft - 9}px`
    rowPlusBtn.style.top = `${next.lineY}px`
    rowPlusBtn.dataset.afterRow = String(next.afterRow)
    rowPlusBtn.classList.add('is-visible')
    if (hoveringPlus === 'row') showRowLine(next)
  }

  function applyColTarget(next: ColInsertTarget | null): void {
    colTarget = next
    if (!next) {
      colPlusBtn.classList.remove('is-visible')
      delete colPlusBtn.dataset.col
      delete colPlusBtn.dataset.where
      if (hoveringPlus === 'col') {
        hoveringPlus = null
        hideLine()
      }
      return
    }
    colPlusBtn.style.left = `${next.lineX}px`
    colPlusBtn.style.top = `${next.lineTop - 9}px`
    colPlusBtn.dataset.col = String(next.col)
    colPlusBtn.dataset.where = next.where
    colPlusBtn.classList.add('is-visible')
    if (hoveringPlus === 'col') showColLine(next)
  }

  function hidePlus(): void {
    if (pendingRaf !== null) {
      cancelAnimationFrame(pendingRaf)
      pendingRaf = null
    }
    pendingPointer = null
    hoveringPlus = null
    applyRowTarget(null)
    applyColTarget(null)
    hideLine()
  }

  function findRowByY(clientY: number): { row: number; rect: DOMRect } | null {
    const trs = table.querySelectorAll('tr')
    for (let r = 0; r < trs.length; r++) {
      const rect = trs[r].getBoundingClientRect()
      if (clientY >= rect.top - EDGE_THRESHOLD_PX && clientY <= rect.bottom + EDGE_THRESHOLD_PX) {
        return { row: r, rect }
      }
    }
    return null
  }

  function findColByX(clientX: number): { col: number; rect: DOMRect } | null {
    const headerCells = table.querySelectorAll<HTMLElement>('tr:first-child > [data-col]')
    for (let c = 0; c < headerCells.length; c++) {
      const rect = headerCells[c].getBoundingClientRect()
      if (clientX >= rect.left - EDGE_THRESHOLD_PX && clientX <= rect.right + EDGE_THRESHOLD_PX) {
        return { col: c, rect }
      }
    }
    return null
  }

  function evaluatePointer(clientX: number, clientY: number, target: EventTarget | null): void {
    if (isResizing?.()) {
      hidePlus()
      return
    }
    if (target instanceof Node) {
      if (toolbar.contains(target)) {
        hidePlus()
        return
      }
      if (rowPlusBtn.contains(target) || colPlusBtn.contains(target)) {
        return
      }
    }

    const wrapRect = wrap.getBoundingClientRect()
    const scrollRect = scrollBox.getBoundingClientRect()
    const tableRect = table.getBoundingClientRect()
    if (tableRect.width <= 0 || tableRect.height <= 0) {
      hidePlus()
      return
    }

    const visLeftClient = Math.max(tableRect.left, scrollRect.left)
    const visRightClient = Math.min(tableRect.right, scrollRect.right)
    const visLeft = visLeftClient - wrapRect.left
    const visRight = visRightClient - wrapRect.left
    const visTop = tableRect.top - wrapRect.top
    const visBottom = tableRect.bottom - wrapRect.top

    const cell =
      target instanceof HTMLElement ? target.closest<HTMLElement>('.wb-table-cell') : null
    const cellInThisTable = cell && table.contains(cell) ? cell : null

    // ---- Row divider hit test (GFM rule: NEVER above header row 0) ----
    let nextRow: RowInsertTarget | null = null
    let rowHitInfo: { row: number; rect: DOMRect } | null = null
    if (cellInThisTable) {
      const tr = cellInThisTable.closest('tr')
      if (tr)
        rowHitInfo = { row: Number(cellInThisTable.dataset.row), rect: tr.getBoundingClientRect() }
    } else if (
      Math.abs(clientX - visLeftClient) <= STICKY_RADIUS_PX &&
      clientY >= tableRect.top - EDGE_THRESHOLD_PX &&
      clientY <= tableRect.bottom + EDGE_THRESHOLD_PX
    ) {
      rowHitInfo = findRowByY(clientY)
    }

    if (rowHitInfo) {
      const nearLeft = clientX <= visLeftClient + 28
      const thresh = nearLeft ? EDGE_THRESHOLD_PX : DIVIDER_THRESHOLD_PX
      const distTop = Math.abs(clientY - rowHitInfo.rect.top)
      const distBottom = Math.abs(clientY - rowHitInfo.rect.bottom)
      if (rowHitInfo.row > 0 && distTop <= thresh && distTop <= distBottom) {
        nextRow = {
          afterRow: rowHitInfo.row - 1,
          lineY: rowHitInfo.rect.top - wrapRect.top,
          lineLeft: visLeft,
          lineWidth: Math.max(0, visRight - visLeft),
        }
      } else if (distBottom <= thresh) {
        nextRow = {
          afterRow: rowHitInfo.row,
          lineY: rowHitInfo.rect.bottom - wrapRect.top,
          lineLeft: visLeft,
          lineWidth: Math.max(0, visRight - visLeft),
        }
      }
    }

    // Keep row `+` alive while pointer approaches the left button within sticky radius.
    if (!nextRow && rowTarget) {
      const btnX = wrapRect.left + rowTarget.lineLeft - 9
      const btnY = wrapRect.top + rowTarget.lineY
      if (Math.hypot(clientX - btnX, clientY - btnY) <= STICKY_RADIUS_PX) {
        nextRow = rowTarget
      }
    }

    // ---- Column divider hit test (all boundaries allowed) ----
    let nextCol: ColInsertTarget | null = null
    let colHitInfo: { col: number; rect: DOMRect } | null = null
    if (cellInThisTable) {
      colHitInfo = {
        col: Number(cellInThisTable.dataset.col),
        rect: cellInThisTable.getBoundingClientRect(),
      }
    } else if (
      Math.abs(clientY - tableRect.top) <= STICKY_RADIUS_PX &&
      clientX >= scrollRect.left - EDGE_THRESHOLD_PX &&
      clientX <= scrollRect.right + EDGE_THRESHOLD_PX
    ) {
      colHitInfo = findColByX(clientX)
    }

    if (colHitInfo) {
      const nearTop = clientY <= tableRect.top + 28
      const thresh = nearTop ? EDGE_THRESHOLD_PX : DIVIDER_THRESHOLD_PX
      const distLeft = Math.abs(clientX - colHitInfo.rect.left)
      const distRight = Math.abs(clientX - colHitInfo.rect.right)
      if (distLeft <= thresh && distLeft <= distRight) {
        const xClient = colHitInfo.rect.left
        if (xClient >= scrollRect.left - 2 && xClient <= scrollRect.right + 2) {
          nextCol = {
            col: colHitInfo.col,
            where: 'left',
            lineX: xClient - wrapRect.left,
            lineTop: visTop,
            lineHeight: Math.max(0, visBottom - visTop),
          }
        }
      } else if (distRight <= thresh) {
        const xClient = colHitInfo.rect.right
        if (xClient >= scrollRect.left - 2 && xClient <= scrollRect.right + 2) {
          nextCol = {
            col: colHitInfo.col,
            where: 'right',
            lineX: xClient - wrapRect.left,
            lineTop: visTop,
            lineHeight: Math.max(0, visBottom - visTop),
          }
        }
      }
    }

    // Keep col `+` alive while pointer approaches the top button within sticky radius.
    if (!nextCol && colTarget) {
      const btnX = wrapRect.left + colTarget.lineX
      const btnY = wrapRect.top + colTarget.lineTop - 9
      if (Math.hypot(clientX - btnX, clientY - btnY) <= STICKY_RADIUS_PX) {
        nextCol = colTarget
      }
    }

    applyRowTarget(nextRow)
    applyColTarget(nextCol)
  }

  // ---- Event bindings ----
  const onRowPlusEnter = () => {
    if (!rowTarget) return
    hoveringPlus = 'row'
    showRowLine(rowTarget)
  }
  const onRowPlusLeave = () => {
    if (hoveringPlus === 'row') {
      hoveringPlus = null
      hideLine()
    }
  }
  const onColPlusEnter = () => {
    if (!colTarget) return
    hoveringPlus = 'col'
    showColLine(colTarget)
  }
  const onColPlusLeave = () => {
    if (hoveringPlus === 'col') {
      hoveringPlus = null
      hideLine()
    }
  }

  rowPlusBtn.addEventListener('pointerenter', onRowPlusEnter)
  rowPlusBtn.addEventListener('pointerleave', onRowPlusLeave)
  rowPlusBtn.addEventListener('mouseenter', onRowPlusEnter)
  rowPlusBtn.addEventListener('mouseleave', onRowPlusLeave)
  rowPlusBtn.addEventListener('mousedown', (e) => e.preventDefault())
  rowPlusBtn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (!rowTarget) return
    const { afterRow } = rowTarget
    const fc = activeCellInTable(table)
    if (fc) commitActiveCell()
    const view = getView()
    const model = getModel()
    hidePlus()
    executeInsertRow(view, model, afterRow, 'below', fc ? fc.col : 0, refocusCell)
  })

  colPlusBtn.addEventListener('pointerenter', onColPlusEnter)
  colPlusBtn.addEventListener('pointerleave', onColPlusLeave)
  colPlusBtn.addEventListener('mouseenter', onColPlusEnter)
  colPlusBtn.addEventListener('mouseleave', onColPlusLeave)
  colPlusBtn.addEventListener('mousedown', (e) => e.preventDefault())
  colPlusBtn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (!colTarget) return
    const { col, where } = colTarget
    const fc = activeCellInTable(table)
    if (fc) commitActiveCell()
    const view = getView()
    const model = getModel()
    hidePlus()
    executeInsertColumn(view, model, col, where, fc ? fc.row : 0, refocusCell)
  })

  const onWrapPointerEnter = () => {
    updateToolbarPlacement()
    refreshToolbar()
  }

  const onWrapPointerMove = (e: PointerEvent) => {
    if (isResizing?.()) {
      hidePlus()
      return
    }
    if (toolbar.contains(e.target as Node)) {
      hidePlus()
      return
    }
    if (rowPlusBtn.contains(e.target as Node) || colPlusBtn.contains(e.target as Node)) {
      return
    }
    pendingPointer = { clientX: e.clientX, clientY: e.clientY, target: e.target }
    if (pendingRaf !== null) return
    pendingRaf = requestAnimationFrame(() => {
      pendingRaf = null
      const p = pendingPointer
      pendingPointer = null
      if (!p || !wrap.isConnected) return
      evaluatePointer(p.clientX, p.clientY, p.target)
    })
  }

  const onWrapPointerLeave = () => {
    hidePlus()
  }

  const onScroll = () => {
    hidePlus()
  }

  wrap.addEventListener('pointerenter', onWrapPointerEnter)
  wrap.addEventListener('mouseenter', onWrapPointerEnter)
  wrap.addEventListener('pointermove', onWrapPointerMove)
  wrap.addEventListener('pointerleave', onWrapPointerLeave)
  wrap.addEventListener('mouseleave', onWrapPointerLeave)
  scrollBox.addEventListener('scroll', onScroll, { passive: true })

  // Initial sync (hover-only state until a cell is focused).
  refreshToolbar(null)

  return {
    refreshToolbar,
    hidePlus,
    destroy() {
      hidePlus()
      wrap.removeEventListener('pointerenter', onWrapPointerEnter)
      wrap.removeEventListener('mouseenter', onWrapPointerEnter)
      wrap.removeEventListener('pointermove', onWrapPointerMove)
      wrap.removeEventListener('pointerleave', onWrapPointerLeave)
      wrap.removeEventListener('mouseleave', onWrapPointerLeave)
      scrollBox.removeEventListener('scroll', onScroll)
    },
  }
}
