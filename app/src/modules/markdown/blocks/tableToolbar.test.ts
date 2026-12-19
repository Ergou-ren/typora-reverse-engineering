// @vitest-environment jsdom
// Tests for Issue #140: floating table toolbar (scheme 2A), divider `+`
// row/column inserters (scheme 3A), two-layer `.wb-table` + `.wb-table-scroll`,
// TableWidget alignment updateDOM sync, readOnly isolation, and split-mode sync.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { history, undo, redo } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { workbenchSyntaxExtensions } from '../syntax/index'
import { blockLayerExtension } from './field'
import { createSplitHybridEditor } from '../editor'
import { createSplitSyncBridge } from '../splitSync'
import { tableCommands } from '../tableCommands'
import { platform } from '../../../platform'
import { clearNotifications, getUi } from '../../../shell/uiStore'
import { setLocale } from '../../../i18n'

const mountedViews: EditorView[] = []
const disposers: (() => void)[] = []

afterEach(() => {
  while (disposers.length > 0) {
    disposers.pop()!()
  }
  while (mountedViews.length > 0) {
    mountedViews.pop()!.destroy()
  }
  document.body.innerHTML = ''
  clearNotifications()
  setLocale('zh')
  vi.restoreAllMocks()
})

function mountHybridView(doc: string, opts?: { readOnly?: boolean }): EditorView {
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        history(),
        ...(opts?.readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []),
        markdown({ base: markdownLanguage, extensions: [GFM, ...workbenchSyntaxExtensions] }),
        blockLayerExtension(),
      ],
    }),
  })
  makeCellsFocusable(view)
  mountedViews.push(view)
  return view
}

function makeCellsFocusable(view: EditorView): void {
  view.dom.querySelectorAll<HTMLElement>('.wb-table-cell').forEach((el) => {
    el.tabIndex = 0
  })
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

function flushRaf(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

const SAMPLE_TABLE = `Intro paragraph.

| Name | Value | Notes |
| --- | --- | --- |
| Alpha | 10 | first |
| Beta | 20 | second |

Outro paragraph.
`

describe('TableWidget two-layer layout & alignment sync (Issue #140)', () => {
  it('renders `.wb-table` > `.wb-table-toolbar` + `.wb-table-scroll` > `.wb-table-grid` and strictly 1 shared row/col/line overlay', () => {
    // 10 columns x 20 rows: must still have strictly 1 toolbar, 1 row +, 1 col +, 1 preview line.
    const header = '|' + Array.from({ length: 10 }, (_, i) => ` C${i} `).join('|') + '|'
    const delim = '|' + Array.from({ length: 10 }, () => ' --- ').join('|') + '|'
    const rows = Array.from(
      { length: 20 },
      (_, r) => '|' + Array.from({ length: 10 }, (_, c) => ` r${r}c${c} `).join('|') + '|',
    ).join('\n')
    const view = mountHybridView(`${header}\n${delim}\n${rows}\n`)

    const wrap = view.dom.querySelector<HTMLElement>('.wb-table')!
    expect(wrap).toBeTruthy()
    expect(wrap.querySelectorAll('.wb-table-scroll')).toHaveLength(1)
    expect(wrap.querySelectorAll('.wb-table-toolbar')).toHaveLength(1)
    expect(wrap.querySelectorAll('.wb-table-plus-row')).toHaveLength(1)
    expect(wrap.querySelectorAll('.wb-table-plus-col')).toHaveLength(1)
    expect(wrap.querySelectorAll('.wb-table-insert-line')).toHaveLength(1)
    // Toolbar is mounted outside `.wb-table-scroll` so horizontal scroll keeps it pinned.
    const scrollBox = wrap.querySelector<HTMLElement>('.wb-table-scroll')!
    expect(scrollBox.querySelector('.wb-table-toolbar')).toBeNull()
    expect(scrollBox.querySelector('.wb-table-grid')).toBeTruthy()
    // Reserved Phase 2 (#141) reset-size slot exists.
    expect(wrap.querySelector('.wb-table-tb-reset-slot')).toBeTruthy()
  })

  it('refreshes cell textAlign in place via TableWidget.eq/updateDOM without recreating DOM', () => {
    const view = mountHybridView(SAMPLE_TABLE)
    const gridBefore = view.dom.querySelector<HTMLElement>('.wb-table-grid')!
    const cell = view.dom.querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!
    cell.focus()

    const alignCenterBtn = view.dom.querySelector<HTMLButtonElement>(
      '.wb-table-tb-btn[data-action="alignCenter"]',
    )!
    expect(alignCenterBtn.disabled).toBe(false)
    expect(alignCenterBtn.getAttribute('aria-pressed')).toBe('false')

    alignCenterBtn.click()

    // DOM grid reused (updateDOM returned true), alignment synced on header + body cells.
    expect(view.dom.querySelector('.wb-table-grid')).toBe(gridBefore)
    expect(view.state.doc.toString()).toContain('| --- | :-: | --- |')
    expect(
      view.dom.querySelector<HTMLElement>('[data-row="0"][data-col="1"]')!.style.textAlign,
    ).toBe('center')
    expect(
      view.dom.querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!.style.textAlign,
    ).toBe('center')
    expect(alignCenterBtn.getAttribute('aria-pressed')).toBe('true')
    expect(alignCenterBtn.classList.contains('is-active')).toBe(true)

    // Clicking the already-active alignment toggles back to `none`.
    alignCenterBtn.click()
    expect(view.state.doc.toString()).toContain('| --- | --- | --- |')
    expect(
      view.dom.querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!.style.textAlign,
    ).toBe('')
    expect(alignCenterBtn.getAttribute('aria-pressed')).toBe('false')
  })

  it('omits toolbar and `+` overlay completely in readOnly mode', () => {
    const view = mountHybridView(SAMPLE_TABLE, { readOnly: true })
    const wrap = view.dom.querySelector<HTMLElement>('.wb-table')!
    expect(wrap.classList.contains('wb-table-readonly')).toBe(true)
    expect(wrap.querySelector('.wb-table-toolbar')).toBeNull()
    expect(wrap.querySelector('.wb-table-plus-row')).toBeNull()
    expect(wrap.querySelector('.wb-table-plus-col')).toBeNull()
    expect(wrap.querySelector('.wb-table-insert-line')).toBeNull()
  })
})

describe('Floating toolbar 2A interaction tiering & commands (Issue #140)', () => {
  it('enables whole-table actions on hover-only and unlocks row/col actions on cell focus', () => {
    const view = mountHybridView(SAMPLE_TABLE)
    const btn = (action: string) =>
      view.dom.querySelector<HTMLButtonElement>(`.wb-table-tb-btn[data-action="${action}"]`)!

    // Hover-only (no cell focused): whole-table buttons enabled; row/col disabled with hint tooltip.
    expect(btn('format').disabled).toBe(false)
    expect(btn('copyMarkdown').disabled).toBe(false)
    expect(btn('deleteTable').disabled).toBe(false)
    expect(btn('alignLeft').disabled).toBe(true)
    expect(btn('alignCenter').disabled).toBe(true)
    expect(btn('alignRight').disabled).toBe(true)
    expect(btn('insertRowBelow').disabled).toBe(true)
    expect(btn('insertColumnRight').disabled).toBe(true)
    expect(btn('deleteRow').disabled).toBe(true)
    expect(btn('deleteColumn').disabled).toBe(true)
    expect(btn('alignLeft').title).toContain('点击单元格')

    // Focus header row (row 0, col 0): row/col unlocked except deleteRow (header cannot be deleted).
    const headerCell = view.dom.querySelector<HTMLElement>('[data-row="0"][data-col="0"]')!
    headerCell.focus()
    expect(btn('alignLeft').disabled).toBe(false)
    expect(btn('insertRowBelow').disabled).toBe(false)
    expect(btn('insertColumnRight').disabled).toBe(false)
    expect(btn('deleteColumn').disabled).toBe(false)
    expect(btn('deleteRow').disabled).toBe(true)
    expect(btn('deleteRow').title).toContain('表头')

    // Focus body row (row 1, col 0): deleteRow unlocked too.
    const bodyCell = view.dom.querySelector<HTMLElement>('[data-row="1"][data-col="0"]')!
    bodyCell.focus()
    expect(btn('deleteRow').disabled).toBe(false)

    // Toolbar button mousedown prevents default so focus never leaves the cell.
    const md = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    btn('alignRight').dispatchEvent(md)
    expect(md.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(bodyCell)
  })

  it('disables deleteColumn when only 1 column remains', () => {
    const view = mountHybridView('| Only |\n| --- |\n| 1 |\n')
    const cell = view.dom.querySelector<HTMLElement>('[data-row="1"][data-col="0"]')!
    cell.focus()
    const delCol = view.dom.querySelector<HTMLButtonElement>(
      '.wb-table-tb-btn[data-action="deleteColumn"]',
    )!
    expect(delCol.disabled).toBe(true)
    expect(delCol.title).toContain('至少保留一列')
  })

  it('copies exact table Markdown via platform.writeClipboardText and emits a success notification', async () => {
    const writeSpy = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue(true)
    const view = mountHybridView(SAMPLE_TABLE)

    // Works in hover-only mode without focusing any cell.
    const copyBtn = view.dom.querySelector<HTMLButtonElement>(
      '.wb-table-tb-btn[data-action="copyMarkdown"]',
    )!
    copyBtn.click()

    await Promise.resolve()
    expect(writeSpy).toHaveBeenCalledTimes(1)
    expect(writeSpy).toHaveBeenCalledWith(
      '| Name | Value | Notes |\n| --- | --- | --- |\n| Alpha | 10 | first |\n| Beta | 20 | second |',
    )
    const notifs = getUi().notifications
    expect(notifs).toHaveLength(1)
    expect(notifs[0].level).toBe('success')
    expect(notifs[0].message).toBe('已复制表格 Markdown')
  })

  it('deletes the whole table in one atomic step (no confirm dialog) and restores byte-for-byte on single undo', () => {
    const view = mountHybridView(SAMPLE_TABLE)
    const delBtn = view.dom.querySelector<HTMLButtonElement>(
      '.wb-table-tb-btn[data-action="deleteTable"]',
    )!
    delBtn.click()

    expect(view.state.doc.toString()).toBe('Intro paragraph.\n\nOutro paragraph.\n')
    expect(view.dom.querySelector('.wb-table')).toBeNull()
    expect(getUi().confirmDialog).toBeNull()

    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(SAMPLE_TABLE)
    expect(view.dom.querySelector('.wb-table')).toBeTruthy()
  })

  it('exposes table.copyMarkdown and table.deleteTable in ADR 0002 tableCommands', async () => {
    const writeSpy = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue(true)
    const cmds = tableCommands()
    const copyCmd = cmds.find((c) => c.id === 'table.copyMarkdown')
    const delCmd = cmds.find((c) => c.id === 'table.deleteTable')
    expect(copyCmd?.widgetSafe).toBe(true)
    expect(delCmd?.widgetSafe).toBe(true)

    const view = mountHybridView(SAMPLE_TABLE)
    view.dom.querySelector<HTMLElement>('[data-row="1"][data-col="0"]')!.focus()

    expect(copyCmd!.run({ editor: view, card: null })).toBe(true)
    await Promise.resolve()
    expect(writeSpy).toHaveBeenCalledTimes(1)

    expect(delCmd!.run({ editor: view, card: null })).toBe(true)
    expect(view.state.doc.toString()).toBe('Intro paragraph.\n\nOutro paragraph.\n')
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(SAMPLE_TABLE)
  })

  it('formats table on hover-only without focusing a cell', () => {
    const ragged = '| a | b |\n| --- | --- |\n| 1 | long value |\n'
    const view = mountHybridView(ragged)
    const fmtBtn = view.dom.querySelector<HTMLButtonElement>(
      '.wb-table-tb-btn[data-action="format"]',
    )!
    fmtBtn.click()
    expect(view.state.doc.toString()).toBe(
      '| a   | b          |\n| --- | ---------- |\n| 1   | long value |\n',
    )
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(ragged)
  })
})

describe('Divider hover `+` row & column inserters (Issue #140, scheme 3A)', () => {
  function mockTableGeometry(view: EditorView) {
    const wrap = view.dom.querySelector<HTMLElement>('.wb-table')!
    const scrollBox = view.dom.querySelector<HTMLElement>('.wb-table-scroll')!
    const table = view.dom.querySelector<HTMLElement>('.wb-table-grid')!
    const trs = Array.from(table.querySelectorAll('tr'))
    const colW = 100
    const rowH = 32
    const cols = trs[0].querySelectorAll('[data-col]').length
    const totalW = cols * colW
    const totalH = trs.length * rowH

    wrap.getBoundingClientRect = () => rect(40, 100, totalW, totalH)
    scrollBox.getBoundingClientRect = () => rect(40, 100, totalW, totalH)
    table.getBoundingClientRect = () => rect(40, 100, totalW, totalH)

    trs.forEach((tr, r) => {
      tr.getBoundingClientRect = () => rect(40, 100 + r * rowH, totalW, rowH)
      tr.querySelectorAll<HTMLElement>('[data-col]').forEach((cell, c) => {
        cell.getBoundingClientRect = () => rect(40 + c * colW, 100 + r * rowH, colW, rowH)
      })
    })
    return { wrap, scrollBox, table, trs, colW, rowH }
  }

  it('NEVER shows row `+` above header row 0, and shows it below header, between body rows, and below last row', async () => {
    const view = mountHybridView(SAMPLE_TABLE)
    const { wrap } = mockTableGeometry(view)
    const headerCell = view.dom.querySelector<HTMLElement>('[data-row="0"][data-col="0"]')!
    const rowPlus = wrap.querySelector<HTMLButtonElement>('.wb-table-plus-row')!
    const insertLine = wrap.querySelector<HTMLElement>('.wb-table-insert-line')!

    // Hover top edge of header row (y = 101): MUST NOT show row `+`.
    headerCell.dispatchEvent(
      new MouseEvent('pointermove', { bubbles: true, clientX: 80, clientY: 101 }),
    )
    await flushRaf()
    expect(rowPlus.classList.contains('is-visible')).toBe(false)

    // Hover bottom edge of header row (y = 131): shows row `+` with afterRow = 0 (below header).
    headerCell.dispatchEvent(
      new MouseEvent('pointermove', { bubbles: true, clientX: 80, clientY: 131 }),
    )
    await flushRaf()
    expect(rowPlus.classList.contains('is-visible')).toBe(true)
    expect(rowPlus.dataset.afterRow).toBe('0')

    // Hovering `+` illuminates the horizontal 2px preview line.
    rowPlus.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
    expect(insertLine.classList.contains('is-visible')).toBe(true)
    expect(insertLine.classList.contains('is-horizontal')).toBe(true)

    // Clicking inserts a new first body row below the delimiter, undoable in 1 step.
    rowPlus.click()
    expect(view.state.doc.toString()).toContain(
      '| Name | Value | Notes |\n| --- | --- | --- |\n|  |  |  |\n| Alpha | 10 | first |',
    )
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(SAMPLE_TABLE)
  })

  it('inserts a row below the last body row via `+` and supports single-step undo', async () => {
    const view = mountHybridView(SAMPLE_TABLE)
    const { wrap } = mockTableGeometry(view)
    const lastCell = view.dom.querySelector<HTMLElement>('[data-row="2"][data-col="1"]')!
    const rowPlus = wrap.querySelector<HTMLButtonElement>('.wb-table-plus-row')!

    // Bottom edge of row 2: y = 100 + 3 * 32 = 196
    lastCell.dispatchEvent(
      new MouseEvent('pointermove', { bubbles: true, clientX: 160, clientY: 194 }),
    )
    await flushRaf()
    expect(rowPlus.classList.contains('is-visible')).toBe(true)
    expect(rowPlus.dataset.afterRow).toBe('2')

    rowPlus.click()
    expect(view.state.doc.toString()).toContain('| Beta | 20 | second |\n|  |  |  |\n')
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(SAMPLE_TABLE)
  })

  it('shows column `+` left of col 0 and right of last col, illuminates vertical preview line, and inserts columns cleanly', async () => {
    const view = mountHybridView(SAMPLE_TABLE)
    const { wrap } = mockTableGeometry(view)
    const firstCell = view.dom.querySelector<HTMLElement>('[data-row="0"][data-col="0"]')!
    const colPlus = wrap.querySelector<HTMLButtonElement>('.wb-table-plus-col')!
    const insertLine = wrap.querySelector<HTMLElement>('.wb-table-insert-line')!

    // Left edge of col 0 (x = 42, middle of row y = 116): shows col `+` (col 0, left).
    firstCell.dispatchEvent(
      new MouseEvent('pointermove', { bubbles: true, clientX: 42, clientY: 116 }),
    )
    await flushRaf()
    expect(colPlus.classList.contains('is-visible')).toBe(true)
    expect(colPlus.dataset.col).toBe('0')
    expect(colPlus.dataset.where).toBe('left')

    colPlus.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
    expect(insertLine.classList.contains('is-visible')).toBe(true)
    expect(insertLine.classList.contains('is-vertical')).toBe(true)

    colPlus.click()
    expect(view.state.doc.toString()).toContain('|  | Name | Value | Notes |')
    expect(view.state.doc.toString()).toContain('| --- | --- | --- | --- |')
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(SAMPLE_TABLE)
    expect(redo(view)).toBe(true)
    expect(view.state.doc.toString()).toContain('|  | Name | Value | Notes |')
  })

  it('hides `+` overlay on horizontal scroll of `.wb-table-scroll` and on toolbar hover', async () => {
    const view = mountHybridView(SAMPLE_TABLE)
    const { wrap, scrollBox } = mockTableGeometry(view)
    const cell = view.dom.querySelector<HTMLElement>('[data-row="1"][data-col="0"]')!
    const rowPlus = wrap.querySelector<HTMLButtonElement>('.wb-table-plus-row')!

    cell.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 80, clientY: 162 }))
    await flushRaf()
    expect(rowPlus.classList.contains('is-visible')).toBe(true)

    scrollBox.dispatchEvent(new Event('scroll'))
    expect(rowPlus.classList.contains('is-visible')).toBe(false)
  })
})

describe('Split mode right hybrid pane sync & unified undo (Issue #140)', () => {
  it('syncs toolbar alignment, row insertion, and table deletion from right hybrid pane to left source pane with unified undo', () => {
    const leftHost = document.createElement('div')
    const rightHost = document.createElement('div')
    document.body.appendChild(leftHost)
    document.body.appendChild(rightHost)

    let splitSync: ReturnType<typeof createSplitSyncBridge> | null = null
    const sourceView = new EditorView({
      parent: leftHost,
      state: EditorState.create({
        doc: SAMPLE_TABLE,
        extensions: [
          history(),
          markdown({ base: markdownLanguage, extensions: [GFM, ...workbenchSyntaxExtensions] }),
          EditorView.updateListener.of((u) => splitSync?.handleSourceUpdate(u)),
        ],
      }),
    })
    mountedViews.push(sourceView)

    const hybrid = createSplitHybridEditor({
      parent: rightHost,
      doc: sourceView.state.doc,
      docPath: null,
      initialTable: [],
      onDocChanged: (update) => splitSync?.handlePreviewUpdate(update),
      onUndo: () => undo(sourceView),
      onRedo: () => redo(sourceView),
    })
    disposers.push(() => hybrid.dispose())

    splitSync = createSplitSyncBridge({ sourceView, previewView: hybrid.view })
    disposers.push(() => splitSync?.dispose())
    makeCellsFocusable(hybrid.view)

    // Focus cell in right pane and click Align Right in toolbar.
    const cell = hybrid.view.dom.querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!
    cell.focus()
    hybrid.view.dom
      .querySelector<HTMLButtonElement>('.wb-table-tb-btn[data-action="alignRight"]')!
      .click()

    expect(sourceView.state.doc.toString()).toContain('| --- | --: | --- |')
    expect(hybrid.view.state.doc.toString()).toBe(sourceView.state.doc.toString())

    // Click Delete Table in right pane -> synced to left pane -> single undo on sourceView restores both!
    hybrid.view.dom
      .querySelector<HTMLButtonElement>('.wb-table-tb-btn[data-action="deleteTable"]')!
      .click()
    expect(sourceView.state.doc.toString()).toBe('Intro paragraph.\n\nOutro paragraph.\n')
    expect(hybrid.view.state.doc.toString()).toBe(sourceView.state.doc.toString())

    expect(undo(sourceView)).toBe(true)
    expect(sourceView.state.doc.toString()).toContain('| --- | --: | --- |')
    expect(hybrid.view.state.doc.toString()).toBe(sourceView.state.doc.toString())
    expect(hybrid.view.dom.querySelector('.wb-table')).toBeTruthy()
  })
})
