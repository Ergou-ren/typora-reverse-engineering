// Zero-dependency virtual-scrolling CSV / TSV / Excel TableCard
// (ADR 0004, ADR 0019 `1A`, Issue #209).
import './styles.css'
import type {
  CardContext,
  CardEvent,
  CardInstance,
  CardLocation,
  StructureNode,
  SuspendedState,
} from '../../shell/types'
import type {
  TableFilterSpec,
  TableFormat,
  TableMutation,
  TableOpenInfo,
  TableReadOnlyReason,
  TableSheetMeta,
  TableSortSpec,
} from '../../platform/types'
import { openConfirmDialog, type ConfirmDialogOptions } from '../../shell/uiStore'
import { t } from '../../i18n'
import {
  TABLE_DEFAULT_COL_WIDTH,
  TABLE_MAX_COL_WIDTH,
  TABLE_MIN_COL_WIDTH,
  TABLE_PAGE_SIZE,
  TABLE_ROW_HEIGHT,
  TABLE_ROW_HEADER_WIDTH,
  TablePageCache,
  UntitledCsvGrid,
  colIndexToLabel,
  computeVisibleCols,
  computeVisibleRows,
  formatCellCoord,
  serializeCsvText,
} from './virtualModel'

export interface TableCardOptions {
  confirmDialog?: (opts: ConfirmDialogOptions) => Promise<boolean>
}

interface TableSuspendedState {
  sheetIndex: number
  scrollTop: number
  scrollLeft: number
  selectedRow: number
  selectedCol: number
  sort: TableSortSpec | null
  filterCol: number
  filterText: string
  preserveHeaderRow: boolean
  dirty: boolean
  keptSessionId: string | null
  keptUntitledRows: string[][] | null
}

interface CellDraft {
  sheetIndex: number
  displayRow: number
  sourceRow: number
  col: number
  originalValue: string
  draftValue: string
}

interface ActiveEditorDraft extends CellDraft {
  source: 'inline' | 'formula'
  dirty: boolean
}

function baseName(p: string): string {
  const parts = p.split(/[\\/]/)
  return parts[parts.length - 1] || p
}

function stemName(p: string | null): string {
  if (!p) return 'untitled'
  const base = baseName(p)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

function inferExportFormat(
  destPath: string,
  fallback: 'xlsx' | 'csv' | 'tsv',
): 'xlsx' | 'csv' | 'tsv' {
  const ext = destPath.split('.').pop()?.toLowerCase() ?? ''
  if (ext === 'xlsx' || ext === 'csv' || ext === 'tsv') return ext
  return fallback
}

export class TableCard implements CardInstance {
  readonly kind = 'table'

  private readonly ctx: CardContext
  private readonly confirmDialogFn: (opts: ConfirmDialogOptions) => Promise<boolean>
  private readonly listeners = new Set<(e: CardEvent) => void>()

  private filePath: string | null
  private sessionId: string | null = null
  private untitledGrid: UntitledCsvGrid | null = null
  private format: TableFormat = 'csv'
  private readOnly = false
  private readOnlyReason: TableReadOnlyReason | null = null
  private hasFormulas = false
  private formulaCount = 0
  private isDirty = false
  private mutationVersion = 0
  private sheets: TableSheetMeta[] = []

  private activeSheet = 0
  private visibleRowCount = 0
  private rawRowCount = 0
  private totalCols = 0
  private colWidths: number[] = []
  private sort: TableSortSpec | null = null
  private filterCol = 0
  private filterText = ''
  private preserveHeaderRow = true

  private selectedRow = 0
  private selectedCol = 0
  private activeEdit: ActiveEditorDraft | null = null
  private readonly inFlightDirtyEdits = new Map<string, CellDraft>()
  private readonly failedEdits = new Map<string, CellDraft>()
  private lastEmittedDirty = false
  private inlineEditorEl: HTMLInputElement | null = null
  private suppressInlineBlur = false
  private inFlightCommit: Promise<boolean> | null = null
  private scrollTop = 0
  private scrollLeft = 0
  private viewportHeight = 480
  private viewportWidth = 720

  private readonly pageCache = new TablePageCache()
  private readonly pendingPages = new Set<number>()
  private loadSeq = 0
  private loadError: string | null = null
  private loaded = false
  private disposed = false
  private suspendedState: TableSuspendedState | null = null

  private container: HTMLElement | null = null
  private rootEl: HTMLDivElement | null = null
  private bannerEl: HTMLDivElement | null = null
  private coordEl: HTMLSpanElement | null = null
  private formulaInputEl: HTMLInputElement | null = null
  private filterColEl: HTMLSelectElement | null = null
  private filterInputEl: HTMLInputElement | null = null
  private mutBtns: HTMLButtonElement[] = []
  private viewportEl: HTMLDivElement | null = null
  private canvasEl: HTMLDivElement | null = null
  private colHeadersEl: HTMLDivElement | null = null
  private bodyEl: HTMLDivElement | null = null
  private bottomBarEl: HTMLElement | null = null
  private resizeObserver: ResizeObserver | null = null
  private filterDebounceTimer: ReturnType<typeof setTimeout> | null = null
  private scrollRaf = 0

  constructor(ctx: CardContext, input: { path: string | null }, opts: TableCardOptions = {}) {
    this.ctx = ctx
    this.filePath = input.path
    this.confirmDialogFn = opts.confirmDialog ?? openConfirmDialog
    if (!this.filePath) {
      this.initUntitled()
    }
  }

  private initUntitled(initialRows?: string[][]): void {
    this.untitledGrid = new UntitledCsvGrid(initialRows)
    this.format = 'csv'
    this.readOnly = false
    this.readOnlyReason = null
    this.hasFormulas = false
    this.formulaCount = 0
    this.sheets = [this.untitledGrid.meta()]
    this.activeSheet = 0
    this.rawRowCount = this.untitledGrid.rows.length
    this.visibleRowCount = this.rawRowCount
    this.totalCols = this.untitledGrid.colCount()
    this.ensureColWidths(this.totalCols)
    this.loaded = true
    this.loadError = null
  }

  private emit(type: CardEvent['type']): void {
    for (const l of Array.from(this.listeners)) l({ type })
  }

  onChange(listener: (event: CardEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  path(): string | null {
    return this.filePath
  }

  rebindPath(newPath: string): void {
    if (this.disposed || this.filePath === newPath) return
    this.filePath = newPath
    this.emit('path')
    this.emit('title')
  }

  title(): string {
    return this.filePath ? baseName(this.filePath) : t('table.untitledTitle')
  }

  dirty(): boolean {
    return this.isDirty || this.hasPendingEdits()
  }

  private hasPendingEdits(): boolean {
    return (
      this.inFlightDirtyEdits.size > 0 || this.failedEdits.size > 0 || this.hasActiveDirtyEdit()
    )
  }

  private isSaveCurrent(version: number): boolean {
    return !this.disposed && version === this.mutationVersion && !this.hasPendingEdits()
  }

  private notifyDirtyIfChanged(): void {
    const now = this.dirty()
    if (now !== this.lastEmittedDirty) {
      this.lastEmittedDirty = now
      this.emit('dirty')
    }
  }

  getActiveSheetIndex(): number {
    return this.activeSheet
  }

  structure(): StructureNode[] {
    return this.sheets.map((s) => ({
      title: s.name,
      sheetIndex: s.index,
    }))
  }

  locate(location: CardLocation): void {
    if (location.sheetIndex !== undefined && location.sheetIndex !== this.activeSheet) {
      void this.switchSheet(location.sheetIndex)
    }
  }

  focus(): void {
    this.rootEl?.focus()
  }

  mount(container: HTMLElement): void {
    this.container = container
    container.textContent = ''

    const root = document.createElement('div')
    root.className = 'wb-sheet-root'
    root.tabIndex = 0
    root.dataset.tableFormat = this.format
    root.addEventListener('keydown', (ev) => this.handleKeyDown(ev))

    const banner = document.createElement('div')
    banner.className = 'wb-sheet-banner'
    banner.hidden = true

    const toolbar = this.buildToolbar()

    const viewport = document.createElement('div')
    viewport.className = 'wb-sheet-viewport'
    viewport.addEventListener(
      'scroll',
      () => {
        this.scrollTop = viewport.scrollTop
        this.scrollLeft = viewport.scrollLeft
        if (this.scrollRaf) return
        if (typeof requestAnimationFrame === 'function') {
          this.scrollRaf = requestAnimationFrame(() => {
            this.scrollRaf = 0
            this.renderGrid()
          })
        } else {
          this.renderGrid()
        }
      },
      { passive: true },
    )

    const canvas = document.createElement('div')
    canvas.className = 'wb-sheet-canvas'

    const headerRow = document.createElement('div')
    headerRow.className = 'wb-sheet-header-row'
    const corner = document.createElement('div')
    corner.className = 'wb-sheet-corner'
    const colHeaders = document.createElement('div')
    colHeaders.className = 'wb-sheet-colheaders'
    headerRow.append(corner, colHeaders)

    const body = document.createElement('div')
    body.className = 'wb-sheet-body'

    canvas.append(headerRow, body)
    viewport.appendChild(canvas)

    root.append(banner, toolbar, viewport)
    container.appendChild(root)

    this.rootEl = root
    this.bannerEl = banner
    this.viewportEl = viewport
    this.canvasEl = canvas
    this.colHeadersEl = colHeaders
    this.bodyEl = body

    this.measureViewport()
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.measureViewport()
        this.renderGrid()
      })
      this.resizeObserver.observe(viewport)
    }

    if (this.loaded) {
      this.syncChrome()
      void this.ensurePageLoaded(Math.floor(this.selectedRow / TABLE_PAGE_SIZE))
      this.renderGrid()
      if (this.viewportEl) {
        this.viewportEl.scrollTop = this.scrollTop
        this.viewportEl.scrollLeft = this.scrollLeft
      }
      this.renderBottomBar()
      this.syncFormulaBarFromSelection({ force: true })
    } else if (this.filePath) {
      void this.openFromBackend()
    }
  }

  unmount(): void {
    if (this.scrollRaf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.scrollRaf)
      this.scrollRaf = 0
    }
    this.resizeObserver?.disconnect()
    this.resizeObserver = null
    if (this.container) this.container.textContent = ''
    this.container = null
    this.rootEl = null
    this.bannerEl = null
    this.coordEl = null
    this.formulaInputEl = null
    this.filterColEl = null
    this.filterInputEl = null
    this.mutBtns = []
    this.viewportEl = null
    this.canvasEl = null
    this.colHeadersEl = null
    this.bodyEl = null
    this.inlineEditorEl = null
  }

  mountBottomBar(el: HTMLElement): () => void {
    this.bottomBarEl = el
    this.renderBottomBar()
    return () => {
      if (this.bottomBarEl === el) {
        el.textContent = ''
        this.bottomBarEl = null
      }
    }
  }

  /**
   * Hibernation (ADR 0004 §2.4, ADR 0019 §2.4):
   * - Clean (`!dirty()`): releases Rust session & page cache, keeping sheet/scroll/selection/query.
   * - Dirty (`dirty()`): retains Rust session (or untitled grid) so zero unsaved edits are lost.
   */
  suspend(): SuspendedState {
    if (this.hasActiveDirtyEdit()) {
      void this.commitPendingEdit({ retryFailed: false })
    }
    const keepSession = this.dirty()
    const snapshot: TableSuspendedState = {
      sheetIndex: this.activeSheet,
      scrollTop: this.scrollTop,
      scrollLeft: this.scrollLeft,
      selectedRow: this.selectedRow,
      selectedCol: this.selectedCol,
      sort: this.sort ? { ...this.sort } : null,
      filterCol: this.filterCol,
      filterText: this.filterText,
      preserveHeaderRow: this.preserveHeaderRow,
      dirty: keepSession,
      keptSessionId: keepSession ? this.sessionId : null,
      keptUntitledRows:
        keepSession && this.untitledGrid ? this.untitledGrid.rows.map((r) => [...r]) : null,
    }
    if (!keepSession && this.sessionId) {
      const closing = this.sessionId
      this.sessionId = null
      this.loaded = false
      void this.ctx.platform.tableClose(closing).catch(() => {})
    }
    this.pageCache.clear()
    this.pendingPages.clear()
    this.suspendedState = snapshot
    return snapshot
  }

  resume(state: SuspendedState): void {
    const s = state as TableSuspendedState | null
    if (!s) return
    this.suspendedState = s
    this.activeSheet = s.sheetIndex
    this.scrollTop = s.scrollTop
    this.scrollLeft = s.scrollLeft
    this.selectedRow = s.selectedRow
    this.selectedCol = s.selectedCol
    this.sort = s.sort ? { ...s.sort } : null
    this.filterCol = s.filterCol
    this.filterText = s.filterText
    this.preserveHeaderRow = s.preserveHeaderRow
    this.isDirty = s.dirty
    this.lastEmittedDirty = this.dirty()

    if (s.keptSessionId) {
      this.sessionId = s.keptSessionId
      this.loaded = true
      this.syncChrome()
      this.renderGrid()
      this.renderBottomBar()
    } else if (s.keptUntitledRows) {
      this.initUntitled(s.keptUntitledRows)
      this.isDirty = s.dirty
      this.lastEmittedDirty = this.dirty()
      if (this.untitledGrid) this.untitledGrid.dirty = s.dirty
      this.syncChrome()
      this.renderGrid()
      this.renderBottomBar()
    } else if (this.filePath) {
      void this.openFromBackend()
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.filterDebounceTimer) {
      clearTimeout(this.filterDebounceTimer)
      this.filterDebounceTimer = null
    }
    this.unmount()
    if (this.sessionId) {
      const sid = this.sessionId
      this.sessionId = null
      void this.ctx.platform.tableClose(sid).catch(() => {})
    }
    this.pageCache.clear()
    this.pendingPages.clear()
    this.listeners.clear()
  }

  // ---- Save & ADR 0019 (1A) Formula Protection ----

  async save(): Promise<boolean> {
    if (this.disposed) return false

    const committed = await this.flushPendingEdit()
    if (!committed || this.disposed) return false

    const version = this.mutationVersion

    // Untitled CSV -> prompt save dialog, write via writeTextFile, then upgrade to Rust session.
    if (!this.filePath && this.untitledGrid) {
      let chosen: string | null = null
      try {
        chosen = await this.ctx.platform.saveExportDialog(
          'untitled.csv',
          'csv',
          null,
          t('table.saveCsvDialogTitle'),
        )
      } catch (e) {
        this.ctx.notify(
          'error',
          t('error.save', { error: e instanceof Error ? e.message : String(e) }),
        )
        return false
      }
      if (!chosen) return false
      try {
        const csvText = serializeCsvText(this.untitledGrid.rows)
        await this.ctx.platform.writeTextFile(chosen, csvText)
        if (!this.isSaveCurrent(version)) return false
        this.filePath = chosen
        this.untitledGrid = null
        this.isDirty = false
        this.emit('path')
        this.emit('title')
        this.notifyDirtyIfChanged()
        await this.openFromBackend()
        if (this.disposed || this.dirty()) return false
        this.ctx.notify('success', t('table.saved'))
        return true
      } catch (e) {
        this.ctx.notify(
          'error',
          t('error.save', { error: e instanceof Error ? e.message : String(e) }),
        )
        return false
      }
    }

    if (!this.sessionId) return false

    // ADR 0019 (1A) HARD REDLINE: Formula-bearing `.xlsx` MUST NEVER call in-place `tableSave`.
    if (this.format === 'xlsx' && this.hasFormulas) {
      const confirmed = await this.confirmDialogFn({
        title: t('table.formulaSaveConfirmTitle'),
        message: t('table.formulaSaveConfirmMessage', { count: this.formulaCount }),
        confirmLabel: t('table.formulaSaveConfirmAction'),
        cancelLabel: t('dialog.cancel'),
        tone: 'danger',
      })
      if (!confirmed) return false
      return this.saveAsCopy('xlsx')
    }

    if (this.readOnly) {
      return this.saveAsCopy('csv')
    }

    try {
      const res = await this.ctx.platform.tableSave(this.sessionId)
      // A reply describes the saved snapshot. A later mutation owns the session's dirty flag.
      if (this.disposed || this.mutationVersion !== version) return false
      this.isDirty = res.dirty
      this.notifyDirtyIfChanged()
      this.renderBottomBar()
      if (this.dirty()) return false
      this.ctx.notify('success', t('table.saved'))
      return true
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (msg.includes('FORMULA_OVERWRITE_BLOCKED')) {
        this.hasFormulas = true
        this.syncChrome()
        return this.save()
      }
      this.ctx.notify('error', t('error.save', { error: msg }))
      return false
    }
  }

  async saveAsCopy(defaultExt: 'xlsx' | 'csv' | 'tsv' = 'xlsx'): Promise<boolean> {
    if (this.disposed) return false
    const committed = await this.flushPendingEdit()
    if (!committed || this.disposed) return false
    const version = this.mutationVersion
    const stem = stemName(this.filePath)
    const suffix = this.hasFormulas && defaultExt === 'xlsx' ? '-values' : ''
    const suggested = `${stem}${suffix}.${defaultExt}`
    let chosen: string | null = null
    try {
      chosen = await this.ctx.platform.saveExportDialog(
        suggested,
        defaultExt,
        this.filePath,
        defaultExt === 'xlsx' ? t('table.saveAsXlsxDialogTitle') : t('table.saveAsCsvDialogTitle'),
      )
    } catch (e) {
      this.ctx.notify(
        'error',
        t('error.save', { error: e instanceof Error ? e.message : String(e) }),
      )
      return false
    }
    if (!chosen) return false

    const targetFormat = inferExportFormat(chosen, defaultExt)

    if (!this.sessionId && this.untitledGrid) {
      try {
        const delim = targetFormat === 'tsv' ? '\t' : ','
        await this.ctx.platform.writeTextFile(
          chosen,
          serializeCsvText(this.untitledGrid.rows, delim),
        )
        if (!this.isSaveCurrent(version)) return false
        this.ctx.notify('success', t('table.exportedTo', { file: baseName(chosen) }))
        return true
      } catch (e) {
        this.ctx.notify(
          'error',
          t('error.save', { error: e instanceof Error ? e.message : String(e) }),
        )
        return false
      }
    }

    if (!this.sessionId) return false
    try {
      await this.ctx.platform.tableSaveAs(this.sessionId, chosen, {
        format: targetFormat,
        sheetIndex: this.activeSheet,
        scope: targetFormat === 'xlsx' ? 'allSheets' : 'activeSheet',
      })
      if (!this.isSaveCurrent(version)) return false
      this.ctx.notify('success', t('table.exportedTo', { file: baseName(chosen) }))
      return true
    } catch (e) {
      this.ctx.notify(
        'error',
        t('error.save', { error: e instanceof Error ? e.message : String(e) }),
      )
      return false
    }
  }

  // ---- Backend Data Loading & Querying ----

  private async openFromBackend(): Promise<void> {
    if (!this.filePath) return
    const seq = ++this.loadSeq
    try {
      const info: TableOpenInfo = await this.ctx.platform.tableOpen(this.filePath)
      if (this.disposed || seq !== this.loadSeq) {
        void this.ctx.platform.tableClose(info.sessionId).catch(() => {})
        return
      }
      this.sessionId = info.sessionId
      this.format = info.format
      this.readOnly = info.readOnly
      this.readOnlyReason = info.readOnlyReason
      this.hasFormulas = info.hasFormulas
      this.formulaCount = info.formulaCount
      this.isDirty = info.dirty
      this.lastEmittedDirty = this.dirty()
      this.sheets = info.sheets
      this.loaded = true
      this.loadError = null

      const restored = this.suspendedState
      this.suspendedState = null
      this.activeSheet =
        restored && restored.sheetIndex < this.sheets.length ? restored.sheetIndex : 0
      this.pageCache.clear()
      this.pendingPages.clear()

      const sheet = this.sheets[this.activeSheet]
      this.rawRowCount = sheet?.rowCount ?? 0
      this.visibleRowCount = this.rawRowCount
      this.totalCols = sheet?.colCount ?? 0
      this.ensureColWidths(this.totalCols)

      if (this.rootEl) this.rootEl.dataset.tableFormat = this.format
      this.syncChrome()
      this.emit('structure')

      if (restored && (restored.sort || restored.filterText)) {
        this.sort = restored.sort
        this.filterCol = restored.filterCol
        this.filterText = restored.filterText
        this.preserveHeaderRow = restored.preserveHeaderRow
        await this.runQuery()
      } else {
        await this.ensurePageLoaded(0)
      }

      if (this.viewportEl && restored) {
        this.viewportEl.scrollTop = restored.scrollTop
        this.viewportEl.scrollLeft = restored.scrollLeft
        this.scrollTop = restored.scrollTop
        this.scrollLeft = restored.scrollLeft
      }
      this.renderGrid()
      this.renderBottomBar()
      this.syncFormulaBarFromSelection()
    } catch (e) {
      if (this.disposed || seq !== this.loadSeq) return
      this.loadError = e instanceof Error ? e.message : String(e)
      this.loaded = true
      this.renderGrid()
    }
  }

  private async switchSheet(sheetIndex: number): Promise<void> {
    if (sheetIndex < 0 || sheetIndex >= this.sheets.length || sheetIndex === this.activeSheet)
      return
    const committed = await this.flushPendingEdit()
    if (!committed || this.disposed || this.hasPendingEdits()) return
    this.activeEdit = null
    this.inlineEditorEl = null
    this.activeSheet = sheetIndex
    this.sort = null
    this.filterCol = 0
    this.filterText = ''
    if (this.filterInputEl) this.filterInputEl.value = ''
    this.selectedRow = 0
    this.selectedCol = 0
    this.scrollTop = 0
    this.scrollLeft = 0
    if (this.viewportEl) {
      this.viewportEl.scrollTop = 0
      this.viewportEl.scrollLeft = 0
    }
    this.pageCache.clear()
    this.pendingPages.clear()

    const sheet = this.sheets[sheetIndex]
    this.rawRowCount = sheet?.rowCount ?? 0
    this.visibleRowCount = this.rawRowCount
    this.totalCols = sheet?.colCount ?? 0
    this.ensureColWidths(this.totalCols)

    this.syncChrome()
    this.emit('structure')
    await this.ensurePageLoaded(0)
    this.renderGrid()
    this.renderBottomBar()
    this.syncFormulaBarFromSelection({ force: true })
  }

  private buildFilters(): TableFilterSpec[] {
    if (!this.filterText) return []
    return [{ col: this.filterCol, op: 'contains', value: this.filterText }]
  }

  async runQuery(): Promise<void> {
    const committed = await this.flushPendingEdit()
    if (!committed || this.disposed) return
    const filters = this.buildFilters()
    this.pageCache.clear()
    this.pendingPages.clear()
    this.scrollTop = 0
    if (this.viewportEl) this.viewportEl.scrollTop = 0

    if (this.untitledGrid) {
      const res = this.untitledGrid.query({
        sheetIndex: 0,
        sort: this.sort,
        filters,
        preserveHeaderRow: this.preserveHeaderRow,
        rowOffset: 0,
        rowLimit: TABLE_PAGE_SIZE,
        colOffset: 0,
        colLimit: Math.max(128, this.totalCols),
      })
      this.visibleRowCount = res.matchedRows
      this.rawRowCount = res.rawRowCount
      this.pageCache.set({
        pageIndex: 0,
        rowOffset: res.window.rowOffset,
        rows: res.window.rows,
        sourceRowIndices: res.window.sourceRowIndices,
      })
      this.renderGrid()
      this.renderBottomBar()
      this.syncFormulaBarFromSelection()
      return
    }

    if (!this.sessionId) return
    const seq = ++this.loadSeq
    try {
      const res = await this.ctx.platform.tableQuery(this.sessionId, {
        sheetIndex: this.activeSheet,
        sort: this.sort,
        filters,
        preserveHeaderRow: this.preserveHeaderRow,
        rowOffset: 0,
        rowLimit: TABLE_PAGE_SIZE,
        colOffset: 0,
        colLimit: Math.max(128, this.totalCols),
      })
      if (this.disposed || seq !== this.loadSeq) return
      this.visibleRowCount = res.matchedRows
      this.rawRowCount = res.rawRowCount
      this.totalCols = res.window.totalCols
      this.pageCache.set({
        pageIndex: 0,
        rowOffset: res.window.rowOffset,
        rows: res.window.rows,
        sourceRowIndices: res.window.sourceRowIndices,
      })
      this.renderGrid()
      this.renderBottomBar()
      this.syncFormulaBarFromSelection()
    } catch (e) {
      this.ctx.notify(
        'error',
        t('table.queryError', { error: e instanceof Error ? e.message : String(e) }),
      )
    }
  }

  private async ensurePageLoaded(pageIndex: number): Promise<void> {
    if (pageIndex < 0) return
    const rowOffset = pageIndex * TABLE_PAGE_SIZE
    if (this.visibleRowCount > 0 && rowOffset >= this.visibleRowCount) return
    if (this.pageCache.has(pageIndex) || this.pendingPages.has(pageIndex)) return

    if (this.untitledGrid) {
      const win = this.untitledGrid.readWindow(
        rowOffset,
        TABLE_PAGE_SIZE,
        0,
        Math.max(128, this.totalCols),
      )
      this.visibleRowCount = win.totalRows
      this.rawRowCount = win.rawRowCount
      this.totalCols = win.totalCols
      this.pageCache.set({
        pageIndex,
        rowOffset: win.rowOffset,
        rows: win.rows,
        sourceRowIndices: win.sourceRowIndices,
      })
      return
    }

    if (!this.sessionId) return
    this.pendingPages.add(pageIndex)
    const seq = this.loadSeq
    const sheetIdx = this.activeSheet
    try {
      const win = await this.ctx.platform.tableReadWindow(
        this.sessionId,
        sheetIdx,
        rowOffset,
        TABLE_PAGE_SIZE,
        0,
        Math.max(128, this.totalCols),
      )
      if (this.disposed || seq !== this.loadSeq || sheetIdx !== this.activeSheet) return
      this.visibleRowCount = win.totalRows
      this.rawRowCount = win.rawRowCount
      this.totalCols = win.totalCols
      this.ensureColWidths(this.totalCols)
      this.pageCache.set({
        pageIndex,
        rowOffset: win.rowOffset,
        rows: win.rows,
        sourceRowIndices: win.sourceRowIndices,
      })
      this.renderGrid()
      this.syncFormulaBarFromSelection()
    } finally {
      this.pendingPages.delete(pageIndex)
    }
  }

  private async applyMutation(mutation: TableMutation): Promise<boolean> {
    if (this.readOnly || this.disposed) return false
    this.mutationVersion++
    if (this.untitledGrid) {
      const res = this.untitledGrid.mutate(mutation)
      this.sheets[0] = res.sheet
      this.rawRowCount = res.sheet.rowCount
      this.visibleRowCount = res.filteredRowCount
      this.totalCols = res.sheet.colCount
      this.ensureColWidths(this.totalCols)
      this.isDirty = res.dirty
      this.pageCache.clear()
      await this.ensurePageLoaded(Math.floor(this.selectedRow / TABLE_PAGE_SIZE))
      this.notifyDirtyIfChanged()
      this.syncChrome()
      this.renderGrid()
      this.renderBottomBar()
      this.syncFormulaBarFromSelection()
      return true
    }
    if (!this.sessionId) return false
    try {
      const res = await this.ctx.platform.tableMutate(this.sessionId, mutation)
      if (this.disposed) return false
      this.sheets[mutation.sheetIndex] = res.sheet
      this.isDirty = res.dirty
      if (mutation.sheetIndex === this.activeSheet) {
        this.rawRowCount = res.sheet.rowCount
        this.visibleRowCount = res.filteredRowCount
        this.totalCols = res.sheet.colCount
        this.ensureColWidths(this.totalCols)
        this.pageCache.clear()
        this.pendingPages.clear()
        const pageIdx = Math.floor(
          Math.min(this.selectedRow, Math.max(0, this.visibleRowCount - 1)) / TABLE_PAGE_SIZE,
        )
        await this.ensurePageLoaded(pageIdx)
      }
      this.notifyDirtyIfChanged()
      this.syncChrome()
      this.renderGrid()
      this.renderBottomBar()
      this.syncFormulaBarFromSelection()
      return true
    } catch (e) {
      this.ctx.notify(
        'error',
        t('table.mutateError', { error: e instanceof Error ? e.message : String(e) }),
      )
      return false
    }
  }

  private resolveSourceRow(displayRow: number): number {
    const cached = this.pageCache.getRow(displayRow)
    return cached ? cached.sourceRow : displayRow
  }

  private cellKey(sheetIndex: number, sourceRow: number, col: number): string {
    return `${sheetIndex}:${sourceRow}:${col}`
  }

  private getCommittedCellValue(displayRow: number, col: number): string {
    const cached = this.pageCache.getRow(displayRow)
    return cached?.cells[col] ?? ''
  }

  private getEffectiveCellValue(displayRow: number, col: number): string {
    const sourceRow = this.resolveSourceRow(displayRow)
    const key = this.cellKey(this.activeSheet, sourceRow, col)
    const inFlight = this.inFlightDirtyEdits.get(key)
    if (inFlight) return inFlight.draftValue
    const failed = this.failedEdits.get(key)
    if (failed) return failed.draftValue
    return this.getCommittedCellValue(displayRow, col)
  }

  private isEditorBoundTo(edit: ActiveEditorDraft): boolean {
    return (
      edit.sheetIndex === this.activeSheet &&
      edit.displayRow === this.selectedRow &&
      edit.col === this.selectedCol
    )
  }

  private readLiveDraftValue(edit: ActiveEditorDraft): string {
    if (edit.source === 'inline') {
      if (this.inlineEditorEl && this.isEditorBoundTo(edit)) {
        return this.inlineEditorEl.value
      }
      return edit.draftValue
    }
    if (this.formulaInputEl && this.isEditorBoundTo(edit)) {
      return this.formulaInputEl.value
    }
    return edit.draftValue
  }

  private readActiveEditCandidate(): ActiveEditorDraft | null {
    if (this.readOnly) return null
    if (this.activeEdit) {
      const liveValue = this.readLiveDraftValue(this.activeEdit)
      return {
        ...this.activeEdit,
        draftValue: liveValue,
        dirty: liveValue !== this.activeEdit.originalValue,
      }
    }
    if (
      this.formulaInputEl &&
      this.visibleRowCount > 0 &&
      this.totalCols > 0 &&
      (this.pageCache.getRow(this.selectedRow) !== undefined || this.untitledGrid !== null)
    ) {
      const effective = this.getEffectiveCellValue(this.selectedRow, this.selectedCol)
      if (this.formulaInputEl.value !== effective) {
        const sourceRow = this.resolveSourceRow(this.selectedRow)
        return {
          source: 'formula',
          sheetIndex: this.activeSheet,
          displayRow: this.selectedRow,
          sourceRow,
          col: this.selectedCol,
          originalValue: effective,
          draftValue: this.formulaInputEl.value,
          dirty: true,
        }
      }
    }
    return null
  }

  private hasActiveDirtyEdit(): boolean {
    const candidate = this.readActiveEditCandidate()
    return candidate !== null && candidate.dirty
  }

  private beginFormulaEdit(): void {
    if (this.readOnly || this.visibleRowCount === 0 || this.totalCols === 0) return
    if (this.activeEdit?.source === 'inline') {
      void this.commitPendingEdit({ retryFailed: false })
    }
    if (
      this.activeEdit?.source === 'formula' &&
      this.activeEdit.sheetIndex === this.activeSheet &&
      this.activeEdit.displayRow === this.selectedRow &&
      this.activeEdit.col === this.selectedCol
    ) {
      return
    }
    const sourceRow = this.resolveSourceRow(this.selectedRow)
    // A second edit starts from the value shown, even while its write is pending.
    const originalValue = this.getEffectiveCellValue(this.selectedRow, this.selectedCol)
    const draftValue = this.formulaInputEl?.value ?? originalValue
    this.activeEdit = {
      source: 'formula',
      sheetIndex: this.activeSheet,
      displayRow: this.selectedRow,
      sourceRow,
      col: this.selectedCol,
      originalValue,
      draftValue,
      dirty: draftValue !== originalValue,
    }
  }

  private updateFormulaDraft(value: string): void {
    if (this.readOnly || this.visibleRowCount === 0 || this.totalCols === 0) return
    if (
      !this.activeEdit ||
      this.activeEdit.source !== 'formula' ||
      this.activeEdit.sheetIndex !== this.activeSheet ||
      this.activeEdit.displayRow !== this.selectedRow ||
      this.activeEdit.col !== this.selectedCol
    ) {
      this.beginFormulaEdit()
    }
    if (this.activeEdit && this.activeEdit.source === 'formula') {
      this.activeEdit.draftValue = value
      this.activeEdit.dirty = value !== this.activeEdit.originalValue
    }
    this.notifyDirtyIfChanged()
  }

  private cancelPendingEdit(): void {
    const cancelled = this.activeEdit
    const wasInline = cancelled?.source === 'inline'
    this.activeEdit = null
    if (cancelled) {
      const key = this.cellKey(cancelled.sheetIndex, cancelled.sourceRow, cancelled.col)
      this.failedEdits.delete(key)
    }
    if (wasInline) {
      this.inlineEditorEl = null
    }
    this.renderGrid()
    this.syncFormulaBarFromSelection({ force: true })
    this.notifyDirtyIfChanged()
    this.rootEl?.focus()
  }

  private async executeCellDraftCommit(draft: CellDraft, key: string): Promise<boolean> {
    if (this.readOnly) {
      if (this.inFlightDirtyEdits.get(key) === draft) {
        this.inFlightDirtyEdits.delete(key)
      }
      this.failedEdits.delete(key)
      this.notifyDirtyIfChanged()
      return true
    }
    if (draft.draftValue === draft.originalValue) {
      if (this.inFlightDirtyEdits.get(key) === draft) {
        this.inFlightDirtyEdits.delete(key)
      }
      this.failedEdits.delete(key)
      this.notifyDirtyIfChanged()
      return true
    }
    const ok = await this.applyMutation({
      kind: 'setCell',
      sheetIndex: draft.sheetIndex,
      row: draft.sourceRow,
      col: draft.col,
      value: draft.draftValue,
    })
    if (ok) {
      if (this.inFlightDirtyEdits.get(key) === draft) {
        this.inFlightDirtyEdits.delete(key)
      }
      if (this.failedEdits.get(key) === draft) {
        this.failedEdits.delete(key)
      }
      this.notifyDirtyIfChanged()
      return true
    }
    // Keep the failed edit bound strictly to its own target coordinates & exact draft value
    // (never pulling values from any newly selected cell) and keep dirty() true without any gap.
    if (this.inFlightDirtyEdits.get(key) === draft) {
      this.failedEdits.set(key, draft)
      this.inFlightDirtyEdits.delete(key)
    }
    this.renderGrid()
    this.syncFormulaBarFromSelection()
    this.notifyDirtyIfChanged()
    return false
  }

  private commitPendingEdit(opts: { retryFailed?: boolean } = {}): Promise<boolean> {
    const prev = this.inFlightCommit
    const candidate = this.readActiveEditCandidate()
    const wasInline = candidate?.source === 'inline'

    // Synchronously detach the active DOM editor and register any dirty candidate in
    // `inFlightDirtyEdits` BEFORE clearing `activeEdit`, guaranteeing:
    // 1. `dirty()` never drops to `false` during an in-flight mutation;
    // 2. Subsequent `selectCell()` / `save()` / `blur` never duplicate-commit the same edit.
    let activeKey: string | null = null
    let activeDraft: CellDraft | null = null
    if (candidate) {
      const key = this.cellKey(candidate.sheetIndex, candidate.sourceRow, candidate.col)
      if (candidate.dirty && candidate.draftValue !== candidate.originalValue) {
        activeKey = key
        activeDraft = {
          sheetIndex: candidate.sheetIndex,
          displayRow: candidate.displayRow,
          sourceRow: candidate.sourceRow,
          col: candidate.col,
          originalValue: candidate.originalValue,
          draftValue: candidate.draftValue,
        }
        this.inFlightDirtyEdits.set(key, activeDraft)
        // Only a new edit supersedes a failed write. Refocusing keeps it available for retry.
        this.failedEdits.delete(key)
      }
      this.activeEdit = null
      if (wasInline) {
        this.inlineEditorEl = null
        // Do not read the old formula bar text as a second edit while this write is pending.
        this.syncFormulaBarFromSelection()
      }
    }

    let task!: Promise<boolean>
    const run = async (): Promise<boolean> => {
      try {
        if (prev) {
          const prevOk = await prev
          if (!prevOk) {
            if (activeKey && activeDraft) {
              this.failedEdits.set(activeKey, activeDraft)
              this.inFlightDirtyEdits.delete(activeKey)
              this.notifyDirtyIfChanged()
            }
            return false
          }
        }

        if (opts.retryFailed && this.failedEdits.size > 0) {
          const retries = Array.from(this.failedEdits.entries())
          for (const [key, failedDraft] of retries) {
            if (activeKey === key) continue
            this.failedEdits.delete(key)
            this.inFlightDirtyEdits.set(key, failedDraft)
            const ok = await this.executeCellDraftCommit(failedDraft, key)
            if (!ok) {
              if (activeKey && activeDraft) {
                this.failedEdits.set(activeKey, activeDraft)
                this.inFlightDirtyEdits.delete(activeKey)
                this.notifyDirtyIfChanged()
              }
              return false
            }
          }
        }

        if (!candidate) return true
        if (!activeKey || !activeDraft) {
          if (wasInline) {
            this.renderGrid()
          }
          this.syncFormulaBarFromSelection()
          this.notifyDirtyIfChanged()
          return true
        }

        return await this.executeCellDraftCommit(activeDraft, activeKey)
      } finally {
        if (this.inFlightCommit === task) {
          this.inFlightCommit = null
        }
      }
    }

    task = run()
    this.inFlightCommit = task
    return task
  }

  private flushPendingEdit(): Promise<boolean> {
    return this.commitPendingEdit({ retryFailed: true })
  }

  // ---- UI Construction & Virtual Grid Rendering ----

  private buildToolbar(): HTMLDivElement {
    const bar = document.createElement('div')
    bar.className = 'wb-sheet-toolbar'

    const coord = document.createElement('span')
    coord.className = 'wb-sheet-coord'
    coord.dataset.tableCoord = 'true'
    coord.textContent = 'A1'

    const formulaInput = document.createElement('input')
    formulaInput.type = 'text'
    formulaInput.className = 'wb-sheet-formulainput'
    formulaInput.dataset.tableFormulaInput = 'true'
    formulaInput.placeholder = t('table.formulaBarPlaceholder')
    formulaInput.setAttribute('aria-label', t('table.formulaBarAria'))
    formulaInput.addEventListener('focus', () => {
      this.beginFormulaEdit()
    })
    formulaInput.addEventListener('input', () => {
      this.updateFormulaDraft(formulaInput.value)
    })
    formulaInput.addEventListener('blur', () => {
      if (this.activeEdit?.source === 'formula') {
        void this.commitPendingEdit({ retryFailed: false })
      }
    })
    formulaInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault()
        ev.stopPropagation()
        void this.commitAndMove(1, 0)
      } else if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        this.cancelPendingEdit()
      }
    })

    const filterWrap = document.createElement('div')
    filterWrap.className = 'wb-sheet-filterwrap'

    const filterCol = document.createElement('select')
    filterCol.className = 'wb-sheet-filtercol'
    filterCol.dataset.tableFilter = 'col'
    filterCol.setAttribute('aria-label', t('table.filterColumnAria'))
    filterCol.addEventListener('change', () => {
      this.filterCol = Number(filterCol.value) || 0
      if (this.filterText) void this.runQuery()
    })

    const filterInput = document.createElement('input')
    filterInput.type = 'search'
    filterInput.className = 'wb-sheet-filterinput'
    filterInput.dataset.tableFilter = 'input'
    filterInput.placeholder = t('table.filterPlaceholder')
    filterInput.setAttribute('aria-label', t('table.filterInputAria'))
    filterInput.addEventListener('input', () => {
      this.filterText = filterInput.value
      if (this.filterDebounceTimer) clearTimeout(this.filterDebounceTimer)
      this.filterDebounceTimer = setTimeout(() => {
        this.filterDebounceTimer = null
        void this.runQuery()
      }, 180)
    })
    filterInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault()
        ev.stopPropagation()
        if (this.filterDebounceTimer) {
          clearTimeout(this.filterDebounceTimer)
          this.filterDebounceTimer = null
        }
        void this.runQuery()
      }
    })

    filterWrap.append(filterCol, filterInput)

    const actions = document.createElement('div')
    actions.className = 'wb-sheet-actions'

    const makeBtn = (
      label: string,
      action: string,
      onClick: () => void,
      accent = false,
    ): HTMLButtonElement => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = accent ? 'wb-sheet-btn wb-sheet-btn-accent' : 'wb-sheet-btn'
      btn.dataset.tableAction = action
      btn.textContent = label
      btn.addEventListener('click', onClick)
      return btn
    }

    const addRowBtn = makeBtn(t('table.addRow'), 'insert-row', () => {
      void this.flushPendingEdit().then((ok) => {
        if (!ok || this.disposed) return
        const at = this.rawRowCount === 0 ? 0 : this.resolveSourceRow(this.selectedRow) + 1
        void this.applyMutation({ kind: 'insertRow', sheetIndex: this.activeSheet, at })
      })
    })
    const delRowBtn = makeBtn(t('table.deleteRow'), 'delete-row', () => {
      void this.flushPendingEdit().then((ok) => {
        if (!ok || this.disposed || this.rawRowCount === 0) return
        const at = this.resolveSourceRow(this.selectedRow)
        void this.applyMutation({ kind: 'deleteRow', sheetIndex: this.activeSheet, at })
      })
    })
    const addColBtn = makeBtn(t('table.addCol'), 'insert-col', () => {
      void this.flushPendingEdit().then((ok) => {
        if (!ok || this.disposed) return
        const at = this.totalCols === 0 ? 0 : this.selectedCol + 1
        void this.applyMutation({ kind: 'insertCol', sheetIndex: this.activeSheet, at })
      })
    })
    const delColBtn = makeBtn(t('table.deleteCol'), 'delete-col', () => {
      void this.flushPendingEdit().then((ok) => {
        if (!ok || this.disposed || this.totalCols === 0) return
        void this.applyMutation({
          kind: 'deleteCol',
          sheetIndex: this.activeSheet,
          at: this.selectedCol,
        })
      })
    })
    const exportBtn = makeBtn(t('table.exportCopy'), 'export-copy', () => {
      void this.saveAsCopy(this.format === 'xlsx' ? 'xlsx' : 'csv')
    })

    this.mutBtns = [addRowBtn, delRowBtn, addColBtn, delColBtn]
    actions.append(addRowBtn, delRowBtn, addColBtn, delColBtn, exportBtn)

    bar.append(coord, formulaInput, filterWrap, actions)
    this.coordEl = coord
    this.formulaInputEl = formulaInput
    this.filterColEl = filterCol
    this.filterInputEl = filterInput
    return bar
  }

  private syncChrome(): void {
    // Banner: Formula warning (ADR 0019 1A) or Read-Only notice
    if (this.bannerEl) {
      this.bannerEl.textContent = ''
      if (this.hasFormulas) {
        this.bannerEl.hidden = false
        this.bannerEl.className = 'wb-sheet-banner wb-sheet-banner-formula'
        this.bannerEl.dataset.tableBanner = 'formula'

        const textWrap = document.createElement('span')
        textWrap.className = 'wb-sheet-banner-text'
        textWrap.textContent = t('table.formulaBanner', { count: this.formulaCount })

        const acts = document.createElement('span')
        acts.className = 'wb-sheet-banner-actions'

        const saveXlsx = document.createElement('button')
        saveXlsx.type = 'button'
        saveXlsx.className = 'wb-sheet-btn wb-sheet-btn-accent'
        saveXlsx.dataset.tableAction = 'save-as-xlsx'
        saveXlsx.textContent = t('table.saveValuesXlsx')
        saveXlsx.addEventListener('click', () => void this.saveAsCopy('xlsx'))

        const saveCsv = document.createElement('button')
        saveCsv.type = 'button'
        saveCsv.className = 'wb-sheet-btn'
        saveCsv.dataset.tableAction = 'save-as-csv'
        saveCsv.textContent = t('table.exportCsv')
        saveCsv.addEventListener('click', () => void this.saveAsCopy('csv'))

        acts.append(saveXlsx, saveCsv)
        this.bannerEl.append(textWrap, acts)
      } else if (this.readOnly) {
        this.bannerEl.hidden = false
        this.bannerEl.className = 'wb-sheet-banner wb-sheet-banner-readonly'
        this.bannerEl.dataset.tableBanner = 'readonly'
        const msg =
          this.readOnlyReason === 'LARGE_FILE_READ_ONLY'
            ? t('table.readOnlyLargeBanner')
            : t('table.readOnlyFormatBanner')
        const textWrap = document.createElement('span')
        textWrap.className = 'wb-sheet-banner-text'
        textWrap.textContent = msg
        this.bannerEl.append(textWrap)
      } else {
        this.bannerEl.hidden = true
        delete this.bannerEl.dataset.tableBanner
      }
    }

    if (this.formulaInputEl) {
      this.formulaInputEl.disabled = this.readOnly
    }
    for (const btn of this.mutBtns) {
      btn.disabled = this.readOnly
    }

    // Sync filter column dropdown options
    if (this.filterColEl) {
      const colCount = Math.max(1, this.totalCols)
      if (this.filterColEl.options.length !== colCount) {
        this.filterColEl.textContent = ''
        for (let c = 0; c < colCount; c++) {
          const opt = document.createElement('option')
          opt.value = String(c)
          opt.textContent = colIndexToLabel(c)
          this.filterColEl.appendChild(opt)
        }
      }
      if (this.filterCol >= colCount) this.filterCol = 0
      this.filterColEl.value = String(this.filterCol)
    }
  }

  private ensureColWidths(cols: number): void {
    while (this.colWidths.length < cols) {
      this.colWidths.push(TABLE_DEFAULT_COL_WIDTH)
    }
  }

  private measureViewport(): void {
    if (!this.viewportEl) return
    const h = this.viewportEl.clientHeight
    const w = this.viewportEl.clientWidth
    if (h > 0) this.viewportHeight = h
    if (w > 0) this.viewportWidth = w
  }

  private async commitAndMove(deltaRow: number, deltaCol: number): Promise<void> {
    const sheet = this.activeSheet
    const row = this.selectedRow
    const col = this.selectedCol
    const ok = await this.commitPendingEdit({ retryFailed: false })
    // Never move focus off a newer selection or overwrite an editor opened while awaiting IPC.
    if (
      !ok ||
      this.disposed ||
      this.activeEdit ||
      sheet !== this.activeSheet ||
      row !== this.selectedRow ||
      col !== this.selectedCol
    )
      return
    this.selectCell(row + deltaRow, col + deltaCol, { skipCommit: true })
    this.rootEl?.focus()
  }

  private selectCell(displayRow: number, col: number, opts: { skipCommit?: boolean } = {}): void {
    if (this.visibleRowCount === 0 || this.totalCols === 0) return
    const nextRow = Math.max(0, Math.min(this.visibleRowCount - 1, displayRow))
    const nextCol = Math.max(0, Math.min(this.totalCols - 1, col))
    if (!opts.skipCommit) {
      const pending = this.readActiveEditCandidate()
      if (pending) {
        void this.commitPendingEdit({ retryFailed: false })
      }
    }
    this.selectedRow = nextRow
    this.selectedCol = nextCol
    this.scrollSelectionIntoView()
    this.syncFormulaBarFromSelection({ force: true })
    this.renderGrid()
  }

  private scrollSelectionIntoView(): void {
    if (!this.viewportEl) return
    const top = this.selectedRow * TABLE_ROW_HEIGHT
    const bottom = top + TABLE_ROW_HEIGHT
    const visibleH = Math.max(TABLE_ROW_HEIGHT, this.viewportHeight - TABLE_ROW_HEIGHT)
    if (top < this.viewportEl.scrollTop) {
      this.viewportEl.scrollTop = top
      this.scrollTop = top
    } else if (bottom > this.viewportEl.scrollTop + visibleH) {
      const next = bottom - visibleH
      this.viewportEl.scrollTop = next
      this.scrollTop = next
    }
  }

  private syncFormulaBarFromSelection(opts: { force?: boolean } = {}): void {
    if (this.coordEl) {
      this.coordEl.textContent = formatCellCoord(this.selectedRow, this.selectedCol)
    }
    const preserveActiveFormulaDraft =
      !opts.force &&
      this.activeEdit?.source === 'formula' &&
      this.activeEdit.dirty &&
      this.isEditorBoundTo(this.activeEdit)
    if (this.formulaInputEl && !preserveActiveFormulaDraft) {
      this.formulaInputEl.value = this.getEffectiveCellValue(this.selectedRow, this.selectedCol)
    }
  }

  private startInlineEdit(displayRow: number, col: number): void {
    if (this.readOnly) return
    const pending = this.readActiveEditCandidate()
    if (
      pending &&
      (pending.sheetIndex !== this.activeSheet ||
        pending.displayRow !== displayRow ||
        pending.col !== col ||
        pending.source === 'formula')
    ) {
      void this.commitPendingEdit({ retryFailed: false })
    }
    this.selectedRow = displayRow
    this.selectedCol = col
    const sourceRow = this.resolveSourceRow(displayRow)
    const draftValue = this.getEffectiveCellValue(displayRow, col)
    this.activeEdit = {
      source: 'inline',
      sheetIndex: this.activeSheet,
      displayRow,
      sourceRow,
      col,
      originalValue: draftValue,
      draftValue,
      dirty: false,
    }
    this.syncFormulaBarFromSelection({ force: true })
    this.renderGrid()
    if (this.inlineEditorEl) {
      this.inlineEditorEl.focus()
      this.inlineEditorEl.select()
    }
  }

  private handleKeyDown(ev: KeyboardEvent): void {
    // ADR 0002: never intercept global modifier shortcuts (`⌘K`, `⌘S`, `⌘W`, `⌃Tab`, `⌘.`, etc.).
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return
    const target = ev.target as HTMLElement | null
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')
    ) {
      return
    }
    if (this.visibleRowCount === 0 || this.totalCols === 0) return

    switch (ev.key) {
      case 'ArrowDown':
        ev.preventDefault()
        this.selectCell(this.selectedRow + 1, this.selectedCol)
        break
      case 'ArrowUp':
        ev.preventDefault()
        this.selectCell(this.selectedRow - 1, this.selectedCol)
        break
      case 'ArrowRight':
        ev.preventDefault()
        this.selectCell(this.selectedRow, this.selectedCol + 1)
        break
      case 'ArrowLeft':
        ev.preventDefault()
        this.selectCell(this.selectedRow, this.selectedCol - 1)
        break
      case 'Tab':
        ev.preventDefault()
        this.selectCell(this.selectedRow, this.selectedCol + (ev.shiftKey ? -1 : 1))
        break
      case 'Enter':
      case 'F2':
        if (!this.readOnly) {
          ev.preventDefault()
          this.startInlineEdit(this.selectedRow, this.selectedCol)
        }
        break
      case 'PageDown':
        ev.preventDefault()
        this.selectCell(
          this.selectedRow + Math.max(1, Math.floor(this.viewportHeight / TABLE_ROW_HEIGHT) - 1),
          this.selectedCol,
        )
        break
      case 'PageUp':
        ev.preventDefault()
        this.selectCell(
          this.selectedRow - Math.max(1, Math.floor(this.viewportHeight / TABLE_ROW_HEIGHT) - 1),
          this.selectedCol,
        )
        break
      case 'Home':
        ev.preventDefault()
        this.selectCell(this.selectedRow, 0)
        break
      case 'End':
        ev.preventDefault()
        this.selectCell(this.selectedRow, this.totalCols - 1)
        break
    }
  }

  private cycleColumnSort(col: number): void {
    if (!this.sort || this.sort.col !== col) {
      this.sort = { col, direction: 'asc' }
    } else if (this.sort.direction === 'asc') {
      this.sort = { col, direction: 'desc' }
    } else {
      this.sort = null
    }
    void this.runQuery()
  }

  private startColumnResize(col: number, startX: number): void {
    const initialWidth = this.colWidths[col] ?? TABLE_DEFAULT_COL_WIDTH
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(
        TABLE_MIN_COL_WIDTH,
        Math.min(TABLE_MAX_COL_WIDTH, Math.round(initialWidth + (ev.clientX - startX))),
      )
      this.colWidths[col] = next
      this.renderGrid()
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  /** Renders ONLY the visible virtual row & column slices (`O(visible cells)` DOM nodes). */
  renderGrid(): void {
    if (!this.canvasEl || !this.colHeadersEl || !this.bodyEl) return

    if (this.loadError) {
      this.colHeadersEl.textContent = ''
      this.bodyEl.textContent = ''
      this.bodyEl.style.height = 'auto'
      const err = document.createElement('div')
      err.className = 'wb-sheet-error'
      err.textContent = t('table.loadError', { error: this.loadError })
      this.bodyEl.appendChild(err)
      return
    }

    if (this.visibleRowCount === 0) {
      this.colHeadersEl.textContent = ''
      this.bodyEl.textContent = ''
      this.bodyEl.style.height = 'auto'
      const empty = document.createElement('div')
      empty.className = 'wb-sheet-empty'
      empty.textContent = this.filterText ? t('table.noFilterMatches') : t('table.emptySheet')
      this.bodyEl.appendChild(empty)
      return
    }

    const rowWin = computeVisibleRows({
      scrollTop: this.scrollTop,
      viewportHeight: Math.max(TABLE_ROW_HEIGHT * 4, this.viewportHeight - TABLE_ROW_HEIGHT),
      rowHeight: TABLE_ROW_HEIGHT,
      totalRows: this.visibleRowCount,
    })

    const colWin = computeVisibleCols({
      scrollLeft: this.scrollLeft,
      viewportWidth: Math.max(
        TABLE_DEFAULT_COL_WIDTH * 2,
        this.viewportWidth - TABLE_ROW_HEADER_WIDTH,
      ),
      totalCols: Math.max(1, this.totalCols),
      colWidths: this.colWidths,
    })

    // Ensure all pages overlapping the visible row window are fetched asynchronously.
    const firstPage = Math.floor(rowWin.startRow / TABLE_PAGE_SIZE)
    const lastPage = Math.floor(Math.max(rowWin.startRow, rowWin.endRow - 1) / TABLE_PAGE_SIZE)
    for (let p = firstPage; p <= lastPage; p++) {
      if (!this.pageCache.has(p)) {
        void this.ensurePageLoaded(p)
      }
    }

    const totalCanvasWidth = TABLE_ROW_HEADER_WIDTH + colWin.totalWidth
    this.canvasEl.style.width = `${totalCanvasWidth}px`
    this.colHeadersEl.style.width = `${colWin.totalWidth}px`
    this.bodyEl.style.height = `${rowWin.totalHeight}px`
    this.bodyEl.style.width = `${totalCanvasWidth}px`

    // Render visible column headers
    const hdrFrag = document.createDocumentFragment()
    for (let c = colWin.startCol; c < colWin.endCol; c++) {
      const colEl = document.createElement('div')
      const sorted = this.sort && this.sort.col === c ? this.sort.direction : null
      colEl.className = sorted ? 'wb-sheet-colheader is-sorted' : 'wb-sheet-colheader'
      colEl.dataset.colIndex = String(c)
      if (sorted) colEl.dataset.sortDir = sorted
      colEl.style.left = `${colWin.colLefts[c]}px`
      colEl.style.width = `${this.colWidths[c] ?? TABLE_DEFAULT_COL_WIDTH}px`

      const lbl = document.createElement('span')
      lbl.className = 'wb-sheet-colheader-label'
      lbl.textContent = colIndexToLabel(c)
      colEl.appendChild(lbl)

      if (sorted) {
        const ind = document.createElement('span')
        ind.className = 'wb-sheet-colheader-sort'
        ind.textContent = sorted === 'asc' ? '▲' : '▼'
        colEl.appendChild(ind)
      }

      colEl.addEventListener('click', (ev) => {
        if ((ev.target as HTMLElement | null)?.classList.contains('wb-sheet-colresize')) return
        this.cycleColumnSort(c)
      })

      const resizer = document.createElement('div')
      resizer.className = 'wb-sheet-colresize'
      resizer.addEventListener('pointerdown', (ev) => {
        ev.preventDefault()
        ev.stopPropagation()
        this.startColumnResize(c, ev.clientX)
      })
      colEl.appendChild(resizer)
      hdrFrag.appendChild(colEl)
    }
    this.colHeadersEl.textContent = ''
    this.colHeadersEl.appendChild(hdrFrag)

    // Render visible virtual rows ONLY
    const prevInline = this.inlineEditorEl
    const inlineHadFocus = prevInline !== null && document.activeElement === prevInline
    const inlineSelStart = inlineHadFocus ? prevInline.selectionStart : null
    const inlineSelEnd = inlineHadFocus ? prevInline.selectionEnd : null
    if (
      prevInline &&
      this.activeEdit?.source === 'inline' &&
      this.isEditorBoundTo(this.activeEdit)
    ) {
      this.activeEdit.draftValue = prevInline.value
      this.activeEdit.dirty = prevInline.value !== this.activeEdit.originalValue
    }
    this.inlineEditorEl = null
    const bodyFrag = document.createDocumentFragment()
    for (let r = rowWin.startRow; r < rowWin.endRow; r++) {
      const rowEl = document.createElement('div')
      rowEl.className = 'wb-sheet-row'
      rowEl.dataset.rowIndex = String(r)
      rowEl.style.top = `${r * TABLE_ROW_HEIGHT}px`
      rowEl.style.width = `${totalCanvasWidth}px`

      const numEl = document.createElement('div')
      numEl.className = 'wb-sheet-row-num'
      numEl.textContent = String(r + 1)

      const cellsWrap = document.createElement('div')
      cellsWrap.className = 'wb-sheet-row-cells'
      cellsWrap.style.width = `${colWin.totalWidth}px`

      for (let c = colWin.startCol; c < colWin.endCol; c++) {
        const cellEl = document.createElement('div')
        const isSelected = r === this.selectedRow && c === this.selectedCol
        cellEl.className = isSelected ? 'wb-sheet-cell is-selected' : 'wb-sheet-cell'
        cellEl.dataset.row = String(r)
        cellEl.dataset.col = String(c)
        cellEl.style.left = `${colWin.colLefts[c]}px`
        cellEl.style.width = `${this.colWidths[c] ?? TABLE_DEFAULT_COL_WIDTH}px`

        const val = this.getEffectiveCellValue(r, c)
        const isEditing =
          this.activeEdit !== null &&
          this.activeEdit.source === 'inline' &&
          this.activeEdit.sheetIndex === this.activeSheet &&
          this.activeEdit.displayRow === r &&
          this.activeEdit.col === c

        if (isEditing && this.activeEdit) {
          const inp = document.createElement('input')
          inp.type = 'text'
          inp.className = 'wb-sheet-cell-editor'
          inp.value = this.activeEdit.draftValue
          inp.addEventListener('input', () => {
            if (
              this.activeEdit?.source === 'inline' &&
              this.activeEdit.displayRow === r &&
              this.activeEdit.col === c
            ) {
              this.activeEdit.draftValue = inp.value
              this.activeEdit.dirty = inp.value !== this.activeEdit.originalValue
              this.notifyDirtyIfChanged()
            }
          })
          inp.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
              ev.preventDefault()
              ev.stopPropagation()
              void this.commitAndMove(1, 0)
            } else if (ev.key === 'Tab') {
              ev.preventDefault()
              ev.stopPropagation()
              void this.commitAndMove(0, ev.shiftKey ? -1 : 1)
            } else if (ev.key === 'Escape') {
              ev.preventDefault()
              ev.stopPropagation()
              this.cancelPendingEdit()
            }
          })
          inp.addEventListener('blur', () => {
            if (
              !this.suppressInlineBlur &&
              this.activeEdit?.source === 'inline' &&
              this.activeEdit.displayRow === r &&
              this.activeEdit.col === c
            ) {
              void this.commitPendingEdit({ retryFailed: false })
            }
          })
          this.inlineEditorEl = inp
          cellEl.appendChild(inp)
        } else {
          cellEl.textContent = val
          cellEl.title = val
          cellEl.addEventListener('click', () => this.selectCell(r, c))
          cellEl.addEventListener('dblclick', () => this.startInlineEdit(r, c))
        }

        cellsWrap.appendChild(cellEl)
      }

      rowEl.append(numEl, cellsWrap)
      bodyFrag.appendChild(rowEl)
    }

    this.suppressInlineBlur = true
    try {
      this.bodyEl.textContent = ''
      this.bodyEl.appendChild(bodyFrag)
    } finally {
      this.suppressInlineBlur = false
    }
    if (inlineHadFocus && this.inlineEditorEl) {
      this.inlineEditorEl.focus()
      if (inlineSelStart !== null && inlineSelEnd !== null) {
        this.inlineEditorEl.setSelectionRange(inlineSelStart, inlineSelEnd)
      }
    }
  }

  private renderBottomBar(): void {
    if (!this.bottomBarEl) return
    this.bottomBarEl.textContent = ''

    const wrap = document.createElement('div')
    wrap.className = 'wb-sheet-bottombar'

    const sheetsWrap = document.createElement('div')
    sheetsWrap.className = 'wb-sheet-sheets'
    sheetsWrap.setAttribute('role', 'tablist')
    sheetsWrap.setAttribute('aria-label', t('table.sheetsAria'))

    for (const sheet of this.sheets) {
      const tab = document.createElement('button')
      tab.type = 'button'
      tab.role = 'tab'
      tab.className =
        sheet.index === this.activeSheet ? 'wb-sheet-sheettab is-active' : 'wb-sheet-sheettab'
      tab.dataset.sheetIndex = String(sheet.index)
      tab.setAttribute('aria-selected', String(sheet.index === this.activeSheet))
      tab.textContent = sheet.name
      if (sheet.hasFormulas) {
        const fx = document.createElement('span')
        fx.className = 'wb-sheet-sheettab-formula'
        fx.textContent = 'fx'
        fx.title = t('table.sheetHasFormulas', { count: sheet.formulaCount })
        tab.appendChild(fx)
      }
      tab.addEventListener('click', () => void this.switchSheet(sheet.index))
      sheetsWrap.appendChild(tab)
    }

    const status = document.createElement('div')
    status.className = 'wb-sheet-status'
    status.dataset.tableStatus = 'true'
    const rowLabel =
      this.filterText && this.visibleRowCount !== this.rawRowCount
        ? t('table.statusFilteredRows', {
            matched: this.visibleRowCount,
            total: this.rawRowCount,
          })
        : t('table.statusRowsCols', { rows: this.rawRowCount, cols: this.totalCols })
    status.textContent = rowLabel

    wrap.append(sheetsWrap, status)
    this.bottomBarEl.appendChild(wrap)
  }
}
