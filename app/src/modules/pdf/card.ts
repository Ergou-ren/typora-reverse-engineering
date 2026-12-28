// PDF reader card (ADR 0004, ADR 0005, ADR 0009): continuous scroll,
// visible ± 1 page virtualization, DPR-aware canvas rendering, selectable
// TextLayer with NFKC copy normalization, zoom modes, PDF outline, shelf
// suspend/resume, canvas snapshot, and debounced reading_state persistence.
import { t, onLocaleChange, type Key } from '../../i18n'
import { createDomIcon } from '../../ui/domIcons'
import type {
  AnnotationAnchorV1,
  AnnotationColor,
  AnnotationKind,
  AnnotationRecord,
  MetadataDocumentUpdatedEvent,
  PdfRect,
  PdfTextPageInput,
} from '../../platform/types'
import type {
  CardAnnotationItem,
  CardContext,
  CardEvent,
  CardInput,
  CardInstance,
  CardLocation,
  SearchHighlightLocation,
  StructureNode,
  SuspendedState,
} from '../../shell/types'
import {
  ANNOTATION_COLORS,
  anchorToScreenRects,
  clientRectToPdfRect,
  hitTestPdfPoint,
  joinTextSegmentsWithSpacing,
  pdfRectsToScreenRects,
  relocateAnnotationInPages,
  screenPointToPdfPoint,
  selectionToAnchor,
  type AffineTransform,
  type PdfPageViewportMetrics,
  type PdfTextItem,
  type RectLike,
  type TextSegmentInput,
} from './annotations'
import {
  findDocumentMatchesOnPage,
  stepMatchIndex,
  type PdfDocumentFindMatch,
} from './documentFind'
import { formatPdfExcerpt } from './excerpt'
import { createPdfFindPanel, type PdfFindPanel } from './findPanel'
import { extractNormalizedPdfPageText, findSearchMatchRectsOnPage } from './textNormalize'
import {
  clampPage,
  computePageFraction,
  computePageOffsets,
  computeVisiblePages,
  formatZoomPercent,
  maxPageDimensions,
  normalizePdfText,
  parseReadingState,
  resolveRestoredScrollTop,
  resolveZoomScale,
  serializeReadingState,
  toggleZoomFit,
  zoomIn as stepZoomIn,
  zoomOut as stepZoomOut,
  type PageDimension,
  type PdfReadingState,
  type ZoomMode,
} from './layout'
import {
  classifyPdfError,
  loadPdfDocument,
  type PdfCancelableTask,
  type PdfDocumentLike,
  type PdfLoader,
  type PdfOutlineItemLike,
  type PdfPageLike,
} from './pdfjs'

const DEFAULT_PAGE_DIM: PageDimension = { width: 612, height: 792 }
const READING_STATE_DEBOUNCE_MS = 1000

function baseName(path: string): string {
  return path.split('/').pop() ?? path
}

function colorLabelKey(color: AnnotationColor): Key {
  if (color === 'green') return 'pdf.annot.color.green'
  if (color === 'blue') return 'pdf.annot.color.blue'
  if (color === 'pink') return 'pdf.annot.color.pink'
  return 'pdf.annot.color.yellow'
}

function sortAnnotations(list: AnnotationRecord[]): AnnotationRecord[] {
  return list.sort(
    (a, b) => a.pageIndex - b.pageIndex || a.createdAt - b.createdAt || a.id.localeCompare(b.id),
  )
}

function anchorsEqual(a: AnnotationAnchorV1, b: AnnotationAnchorV1): boolean {
  if (
    a.v !== b.v ||
    a.page !== b.page ||
    a.quote.exact !== b.quote.exact ||
    a.quote.prefix !== b.quote.prefix ||
    a.quote.suffix !== b.quote.suffix ||
    a.rects.length !== b.rects.length
  ) {
    return false
  }
  for (let i = 0; i < a.rects.length; i++) {
    const ra = a.rects[i]
    const rb = b.rects[i]
    if (ra[0] !== rb[0] || ra[1] !== rb[1] || ra[2] !== rb[2] || ra[3] !== rb[3]) {
      return false
    }
  }
  return true
}

/**
 * Clamps `range` to `container`'s contents, returning `null` when `range` does
 * not intersect `container`.
 */
function clampRangeToContainer(range: Range, container: HTMLElement): Range | null {
  try {
    const layerRange = document.createRange()
    layerRange.selectNodeContents(container)
    if (range.compareBoundaryPoints(Range.END_TO_START, layerRange) >= 0) return null
    if (range.compareBoundaryPoints(Range.START_TO_END, layerRange) <= 0) return null
    const clamped = range.cloneRange()
    if (clamped.compareBoundaryPoints(Range.START_TO_START, layerRange) < 0) {
      clamped.setStart(layerRange.startContainer, layerRange.startOffset)
    }
    if (clamped.compareBoundaryPoints(Range.END_TO_END, layerRange) > 0) {
      clamped.setEnd(layerRange.endContainer, layerRange.endOffset)
    }
    return clamped
  } catch {
    return null
  }
}

/**
 * Walks text nodes inside `container` to build a layout-aware page text string
 * (matching `indexPageTextItems` spacing across lines/gaps) and map a DOM
 * Range's start/end boundaries to character offsets inside that string.
 */
function extractRangeOffsetsInContainer(
  container: HTMLElement,
  range: Range,
  slotRect: RectLike,
  metrics: PdfPageViewportMetrics,
): { pageText: string; startOffset: number; endOffset: number } {
  const nodes: Text[] = []
  const segments: TextSegmentInput[] = []
  let pendingBreak = false

  const walker = document.createTreeWalker(
    container,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
  )
  let node: Node | null = walker.nextNode()
  while (node) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      if ((node as Element).tagName === 'BR') pendingBreak = true
    } else {
      const textNode = node as Text
      const text = textNode.textContent ?? ''
      const rect = textNode.parentElement?.getBoundingClientRect?.() ?? null
      const pdfRect =
        rect && rect.width > 0 && rect.height > 0
          ? clientRectToPdfRect(rect, slotRect, metrics)
          : null
      nodes.push(textNode)
      segments.push({
        text,
        pdfRect,
        precededByBreak: pendingBreak,
      })
      if (text.length > 0) pendingBreak = false
    }
    node = walker.nextNode()
  }

  let startSeg = -1
  let startChar = 0
  let endSeg = -1
  let endChar = 0

  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i] === range.startContainer) {
      startSeg = i
      startChar = range.startOffset
    }
    if (nodes[i] === range.endContainer) {
      endSeg = i
      endChar = range.endOffset
    }
  }

  // If a boundary sits on an Element node, locate the corresponding text node
  // via Range boundary comparison so inserted cross-line spaces are counted.
  if (startSeg < 0 && nodes.length > 0 && container.contains(range.startContainer)) {
    const probe = document.createRange()
    for (let i = 0; i < nodes.length; i++) {
      probe.setStart(nodes[i], 0)
      probe.setEnd(nodes[i], nodes[i].length)
      if (probe.compareBoundaryPoints(Range.END_TO_START, range) <= 0) {
        startSeg = i
        startChar = 0
        break
      }
    }
    if (startSeg < 0) {
      startSeg = nodes.length - 1
      startChar = nodes[nodes.length - 1].length
    }
  }
  if (endSeg < 0 && nodes.length > 0 && container.contains(range.endContainer)) {
    const probe = document.createRange()
    for (let i = nodes.length - 1; i >= 0; i--) {
      probe.setStart(nodes[i], 0)
      probe.setEnd(nodes[i], nodes[i].length)
      if (probe.compareBoundaryPoints(Range.START_TO_END, range) >= 0) {
        endSeg = i
        endChar = nodes[i].length
        break
      }
    }
    if (endSeg < 0) {
      endSeg = 0
      endChar = 0
    }
  }

  return joinTextSegmentsWithSpacing(segments, startSeg, startChar, endSeg, endChar)
}

interface RenderedPage {
  pageNum: number
  scale: number
  dpr: number
  canvas: HTMLCanvasElement
  highlightLayer: HTMLDivElement
  textLayer: HTMLDivElement
  viewportTransform?: AffineTransform
  pageProxy: PdfPageLike | null
  renderTask: PdfCancelableTask | null
  textTask: PdfCancelableTask | null
}

export interface PdfCardDeps {
  loadPdf?: PdfLoader
  persistDebounceMs?: number
  getDevicePixelRatio?: () => number
  createBitmap?: (canvas: HTMLCanvasElement) => Promise<ImageBitmap | null>
  /** Optional idle yield hook between background text-extraction pages (tests inject a fast tick). */
  yieldExtraction?: () => Promise<void>
  /** Optional idle yield hook between document-find pages (tests inject a fast tick). */
  yieldFind?: () => Promise<void>
  /** Optional batch size for background PDF text indexing (default 8 pages). */
  extractionBatchSize?: number
}

function yieldToIdle(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(() => resolve(), { timeout: 100 })
    } else {
      setTimeout(resolve, 16)
    }
  })
}

export class PdfCard implements CardInstance {
  readonly kind = 'pdf'
  readonly find = {
    open: () => this.openFind(),
    next: () => this.findNext(),
    previous: () => this.findPrevious(),
  }

  private ctx: CardContext
  private deps: PdfCardDeps
  private filePath: string | null
  private docId: string | null = null
  private doc: PdfDocumentLike | null = null
  private numPages = 0
  private pageDims: PageDimension[] = []
  private outline: StructureNode[] = []

  private currentPage = 1
  private zoomMode: ZoomMode = { kind: 'fit-width' }
  private effectiveScale = 1.0
  private lastScrollTop = 0

  private rootEl: HTMLDivElement | null = null
  private scrollerEl: HTMLDivElement | null = null
  private pagesEl: HTMLDivElement | null = null
  private slots: HTMLDivElement[] = []
  private rendered = new Map<number, RenderedPage>()

  private listeners = new Set<(e: CardEvent) => void>()
  private uiListeners = new Set<() => void>()
  private unsubMetaUpdate: (() => void) | null = null
  private resizeObserver: ResizeObserver | null = null
  private scrollRaf = 0
  private resizeRaf = 0

  private persistTimer: ReturnType<typeof setTimeout> | null = null
  private readingStateDirty = false
  private userNavigated = false
  private initialStateReady = false
  private pendingResumeState: PdfReadingState | null = null

  private loadGen = 0
  private loadController: AbortController | null = null
  private loading = false
  private errorMessage: string | null = null
  private suspended = false
  private disposed = false
  private programmaticScroll = false
  private pendingRestoreState: PdfReadingState | null = null
  private pendingLocate: CardLocation | null = null

  private annotationsList: AnnotationRecord[] = []
  private annotationsLoadedForDocId: string | null = null
  private annotationLoadGen = 0
  private annotationWriteQueue: Promise<void> = Promise.resolve()
  private earlyMetaUpdates = new Map<string, MetadataDocumentUpdatedEvent>()
  private metaUpdateEpoch = 0
  private unlocatedIds = new Set<string>()
  private pendingRelocation = false
  private relocationRunning = false
  private activeAnnotationId: string | null = null
  private hoveredAnnotationId: string | null = null
  private flashingAnnotationId: string | null = null
  private flashTimer: ReturnType<typeof setTimeout> | null = null
  private extractionGen = 0
  private extractionRunningForDocId: string | null = null
  private searchHighlight: { page: number; rects: PdfRect[]; query: string } | null = null
  private searchHighlightFlashing = false
  private searchFlashTimer: ReturnType<typeof setTimeout> | null = null
  private searchLocateGen = 0
  private findPanel: PdfFindPanel | null = null
  private findQuery = ''
  private findCaseSensitive = false
  private findWholeWord = false
  private findMatches: PdfDocumentFindMatch[] = []
  private findMatchesByPage = new Map<number, PdfDocumentFindMatch[]>()
  private findCurrentIndex = -1
  private findScanGen = 0
  private findScanning = false
  private findNeedsScrollCorrection = false
  private selBarEl: HTMLDivElement | null = null
  private popoverEl: HTMLDivElement | null = null
  private popoverDraft:
    | { mode: 'create'; anchor: AnnotationAnchorV1; color: AnnotationColor }
    | { mode: 'edit'; annotationId: string }
    | null = null
  private popoverCommitSave: (() => void) | null = null
  private unsubOverlayLocale: (() => void) | null = null
  private unsubAnnotationImports: (() => void) | null = null

  constructor(ctx: CardContext, input: CardInput, deps: PdfCardDeps = {}) {
    this.ctx = ctx
    this.deps = deps
    this.filePath = input.path
    this.setupDom()
    this.subscribeMetadataUpdates()
    this.unsubAnnotationImports = this.ctx.platform.onAppEvent(
      'metadata-annotations-imported',
      () => {
        const documentId = this.docId
        if (!this.disposed && documentId) {
          void this.loadAnnotationsForDoc(documentId, this.loadGen)
        }
      },
    )
    void this.openDocument(null)
  }

  // ---- CardInstance ----

  mount(container: HTMLElement): void {
    if (!this.rootEl) this.setupDom()
    if (this.rootEl && this.rootEl.parentElement !== container) {
      container.appendChild(this.rootEl)
    }
    this.attachResizeObserver()
    if (this.doc && !this.suspended) {
      this.recomputeLayout(false)
      this.updateVisiblePages()
    }
  }

  unmount(): void {
    this.dismissOverlays()
    this.detachResizeObserver()
    this.rootEl?.remove()
  }

  focus(): void {
    // Re-apply restored or preserved scroll offset after DOM adoption across
    // stage <-> .wb-stashhost resets scroller.scrollTop to 0.
    if (this.isScrollerActive()) {
      if (this.pendingRestoreState && !this.userNavigated && this.doc) {
        const state = this.pendingRestoreState
        this.pendingRestoreState = null
        if (this.zoomMode.kind !== 'scale') {
          this.recomputeLayout(false)
        }
        this.setScrollTop(resolveRestoredScrollTop(state, this.scaledHeights()))
        this.updateVisiblePages()
      } else if (this.scrollerEl!.scrollTop === 0 && this.lastScrollTop > 0) {
        this.setScrollTop(this.lastScrollTop)
        this.updateVisiblePages()
      }
    }
    this.rootEl?.focus({ preventScroll: true })
  }

  path(): string | null {
    return this.filePath
  }

  exportAnnotations(): void {
    const documentId = this.docId
    const filePath = this.filePath
    if (!documentId || !filePath) {
      this.ctx.notify('warning', t('pdf.annotations.notReady'))
      return
    }
    void (async () => {
      try {
        const payload = await this.ctx.platform.metadataExportAnnotations(documentId)
        const base = baseName(filePath).replace(/\.pdf$/i, '') || 'annotations'
        const target = await this.ctx.platform.saveExportDialog(
          `${base}-annotations.json`,
          'json',
          filePath,
          t('dialog.exportAnnotations'),
        )
        if (!target) return
        await this.ctx.platform.writeTextFile(target, `${JSON.stringify(payload, null, 2)}\n`)
        this.ctx.notify('success', t('export.done', { file: target, warnings: '' }))
      } catch (e) {
        this.ctx.notify(
          'error',
          t('error.export', { error: e instanceof Error ? e.message : String(e) }),
        )
      }
    })()
  }

  title(): string {
    return this.filePath ? baseName(this.filePath) : t('card.untitled')
  }

  dirty(): boolean {
    return false
  }

  structure(): StructureNode[] {
    return this.outline
  }

  annotations(): CardAnnotationItem[] {
    return this.annotationsList.map((a) => ({
      id: a.id,
      kind: a.kind,
      color: a.color,
      page: a.anchorJson.page,
      quote: a.anchorJson.quote.exact,
      note: a.note,
      unlocated: this.unlocatedIds.has(a.id) || undefined,
    }))
  }

  locate(location: CardLocation): void {
    if (!this.initialStateReady || this.numPages <= 0 || !this.doc || this.slots.length === 0) {
      this.pendingLocate = location
      return
    }
    if (location.annotationId) {
      this.clearSearchHighlight()
      this.locateAnnotation(location.annotationId, location.page)
      return
    }
    if (location.page === undefined) return
    if (location.searchHighlight?.query) {
      this.locateSearchMatch(location.page, location.searchHighlight)
      return
    }
    this.clearSearchHighlight()
    const target = clampPage(location.page, this.numPages)
    this.userNavigated = true
    this.jumpToPage(target)
  }

  suspend(): SuspendedState {
    // If suspended before initial load/reading-state restoration finishes and
    // the user hasn't navigated, return null (or any pending resume state) so
    // resume() reloads metadata reading_state instead of overwriting it with
    // default page 1.
    const saved: SuspendedState =
      this.initialStateReady || this.userNavigated
        ? this.captureReadingState()
        : this.pendingResumeState
    this.flushSync()
    this.dismissOverlays()
    this.closeFindPanel(false)
    this.suspended = true
    this.loadGen++
    this.extractionGen++
    this.extractionRunningForDocId = null
    this.searchLocateGen++
    this.loadController?.abort()
    this.loadController = null
    this.releaseAllRenderedPages()
    const doc = this.doc
    this.doc = null
    if (doc) void doc.destroy().catch(() => {})
    return saved
  }

  resume(state: SuspendedState): void {
    if (this.disposed) return
    const parsed = parseReadingState(state)
    this.pendingResumeState = parsed
    this.userNavigated = false
    this.initialStateReady = false
    this.suspended = false
    void this.openDocument(parsed)
  }

  async snapshot(): Promise<ImageBitmap | null> {
    if (this.disposed || this.suspended) return null
    const entry =
      this.rendered.get(this.currentPage) ??
      Array.from(this.rendered.values()).find((r) => r.canvas.width > 0 && r.canvas.height > 0)
    if (!entry || entry.canvas.width === 0 || entry.canvas.height === 0) return null
    if (this.deps.createBitmap) return this.deps.createBitmap(entry.canvas)
    if (typeof createImageBitmap !== 'function') return null
    try {
      return await createImageBitmap(entry.canvas)
    } catch {
      return null
    }
  }

  async flush(): Promise<void> {
    await this.persistReadingStateNow()
    await this.drainAnnotationWrites()
  }

  private async drainAnnotationWrites(): Promise<void> {
    let tail = this.annotationWriteQueue
    while (true) {
      await tail
      if (this.annotationWriteQueue === tail) break
      tail = this.annotationWriteQueue
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.flushSync()
    this.dismissOverlays()
    this.closeFindPanel(false)
    if (this.flashTimer) {
      clearTimeout(this.flashTimer)
      this.flashTimer = null
    }
    if (this.searchFlashTimer) {
      clearTimeout(this.searchFlashTimer)
      this.searchFlashTimer = null
    }
    this.disposed = true
    this.pendingLocate = null
    this.loadGen++
    this.extractionGen++
    this.extractionRunningForDocId = null
    this.searchLocateGen++
    this.loadController?.abort()
    this.loadController = null
    if (this.scrollRaf) {
      cancelAnimationFrame(this.scrollRaf)
      this.scrollRaf = 0
    }
    if (this.resizeRaf) {
      cancelAnimationFrame(this.resizeRaf)
      this.resizeRaf = 0
    }
    this.detachResizeObserver()
    this.unsubMetaUpdate?.()
    this.unsubMetaUpdate = null
    this.earlyMetaUpdates.clear()
    this.unsubOverlayLocale?.()
    this.unsubOverlayLocale = null
    this.unsubAnnotationImports?.()
    this.unsubAnnotationImports = null
    this.releaseAllRenderedPages()
    const doc = this.doc
    this.doc = null
    if (doc) void doc.destroy().catch(() => {})
    this.rootEl?.remove()
    this.rootEl = null
    this.scrollerEl = null
    this.pagesEl = null
    this.slots = []
    this.listeners.clear()
    this.uiListeners.clear()
  }

  onChange(listener: (event: CardEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  mountBottomBar(el: HTMLElement): () => void {
    const pageWrap = document.createElement('span')
    pageWrap.className = 'wb-pdf-pagewrap'

    const pageBtn = document.createElement('button')
    pageBtn.type = 'button'
    pageBtn.className = 'wb-pdf-pagebtn'

    const pageInput = document.createElement('input')
    pageInput.type = 'text'
    pageInput.inputMode = 'numeric'
    pageInput.className = 'wb-pdf-pageinput'
    pageInput.style.display = 'none'

    let editingPage = false
    const closePageEdit = (commit: boolean) => {
      if (!editingPage) return
      editingPage = false
      if (commit && this.numPages > 0) {
        const parsed = Number.parseInt(pageInput.value.trim(), 10)
        if (Number.isFinite(parsed)) {
          this.userNavigated = true
          this.jumpToPage(clampPage(parsed, this.numPages))
        }
      }
      pageInput.style.display = 'none'
      pageBtn.style.display = ''
      sync()
    }

    pageBtn.addEventListener('click', () => {
      if (this.numPages <= 0) return
      editingPage = true
      pageInput.value = String(this.currentPage)
      pageBtn.style.display = 'none'
      pageInput.style.display = ''
      pageInput.focus()
      pageInput.select()
    })
    pageInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        closePageEdit(true)
        this.focus()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closePageEdit(false)
        this.focus()
      }
    })
    pageInput.addEventListener('blur', () => closePageEdit(true))

    pageWrap.append(pageBtn, pageInput)

    const spacer = document.createElement('span')
    spacer.className = 'wb-card-titlespace'

    const zoomOutBtn = document.createElement('button')
    zoomOutBtn.type = 'button'
    zoomOutBtn.className = 'wb-modebtn wb-pdf-zoombtn'
    zoomOutBtn.appendChild(createDomIcon('minus', { size: 13 }))
    zoomOutBtn.addEventListener('click', () => this.zoomOut())

    const zoomPct = document.createElement('span')
    zoomPct.className = 'wb-pdf-zoompct'

    const zoomInBtn = document.createElement('button')
    zoomInBtn.type = 'button'
    zoomInBtn.className = 'wb-modebtn wb-pdf-zoombtn'
    zoomInBtn.appendChild(createDomIcon('plus', { size: 13 }))
    zoomInBtn.addEventListener('click', () => this.zoomIn())

    const fitWidthBtn = document.createElement('button')
    fitWidthBtn.type = 'button'
    fitWidthBtn.addEventListener('click', () => this.setZoom({ kind: 'fit-width' }))

    const fitPageBtn = document.createElement('button')
    fitPageBtn.type = 'button'
    fitPageBtn.addEventListener('click', () => this.setZoom({ kind: 'fit-page' }))

    const sync = () => {
      pageBtn.title = t('pdf.pageInputTip')
      pageBtn.textContent =
        this.numPages > 0
          ? t('pdf.pageIndicator', { page: this.currentPage, total: this.numPages })
          : this.loading
            ? t('pdf.loading')
            : '—'
      zoomOutBtn.title = t('pdf.zoomOut')
      zoomOutBtn.setAttribute('aria-label', t('pdf.zoomOut'))
      zoomInBtn.title = t('pdf.zoomIn')
      zoomInBtn.setAttribute('aria-label', t('pdf.zoomIn'))
      zoomPct.textContent = formatZoomPercent(this.effectiveScale)
      fitWidthBtn.textContent = t('pdf.fitWidth')
      fitWidthBtn.className = `wb-modebtn ${this.zoomMode.kind === 'fit-width' ? 'active' : ''}`
      fitPageBtn.textContent = t('pdf.fitPage')
      fitPageBtn.className = `wb-modebtn ${this.zoomMode.kind === 'fit-page' ? 'active' : ''}`
    }

    sync()
    el.replaceChildren(pageWrap, spacer, zoomOutBtn, zoomPct, zoomInBtn, fitWidthBtn, fitPageBtn)

    const unsubUi = this.onUiChange(sync)
    const unsubLocale = onLocaleChange(sync)
    return () => {
      unsubUi()
      unsubLocale()
      el.replaceChildren()
    }
  }

  // ---- Zoom commands ----

  zoomIn(): void {
    this.setZoom(stepZoomIn(this.effectiveScale))
  }

  zoomOut(): void {
    this.setZoom(stepZoomOut(this.effectiveScale))
  }

  zoomFit(): void {
    this.setZoom(toggleZoomFit(this.zoomMode))
  }

  setZoom(mode: ZoomMode): void {
    this.hideSelectionToolbar()
    this.userNavigated = true
    const prevHeights = this.scaledHeights()
    const { tops: prevTops } = computePageOffsets(prevHeights)
    const anchorIdx = clampPage(this.currentPage, Math.max(1, this.numPages)) - 1
    const prevTop = prevTops[anchorIdx] ?? 0
    const prevH = prevHeights[anchorIdx] ?? DEFAULT_PAGE_DIM.height
    const curScroll = this.currentScrollTop()
    const relOffset = prevH > 0 ? Math.max(0, (curScroll - prevTop) / prevH) : 0

    this.zoomMode = mode
    this.recomputeLayout(false)

    if (this.numPages > 0) {
      const nextHeights = this.scaledHeights()
      const { tops: nextTops } = computePageOffsets(nextHeights)
      const nextTop = nextTops[anchorIdx] ?? 0
      const nextH = nextHeights[anchorIdx] ?? DEFAULT_PAGE_DIM.height
      this.setScrollTop(Math.max(0, Math.round(nextTop + relOffset * nextH)))
    }
    this.updateVisiblePages()
    this.repositionAnnotationPopover()
    this.notifyUi()
    this.schedulePersistReadingState()
  }

  // ---- Document find ----

  openFind(): boolean {
    if (this.disposed || this.suspended || !this.doc || this.numPages <= 0) return false
    this.hideSelectionToolbar()
    if (this.findPanel) {
      this.findPanel.focusInput()
      return true
    }

    const panel = createPdfFindPanel(
      {
        query: this.findQuery,
        caseSensitive: this.findCaseSensitive,
        wholeWord: this.findWholeWord,
      },
      {
        onQueryChange: (state) => {
          this.findQuery = state.query
          this.findCaseSensitive = state.caseSensitive
          this.findWholeWord = state.wholeWord
          this.restartFindScan()
        },
        onNext: () => {
          this.findNext()
        },
        onPrevious: () => {
          this.findPrevious()
        },
        onClose: () => {
          this.closeFindPanel(true)
        },
      },
    )
    this.findPanel = panel
    if (this.rootEl && this.scrollerEl) {
      this.rootEl.insertBefore(panel.dom, this.scrollerEl)
    }
    this.updateFindCount()
    panel.focusInput()
    if (this.findQuery) this.restartFindScan()
    return true
  }

  findNext(): boolean {
    return this.stepFind(1)
  }

  findPrevious(): boolean {
    return this.stepFind(-1)
  }

  private stepFind(direction: 1 | -1): boolean {
    if (!this.findPanel || this.findMatches.length === 0) return false
    // At the temporary end of a still-running scan, wait for more results
    // instead of wrapping too early. Once scanning finishes, next wraps.
    if (
      direction === 1 &&
      this.findScanning &&
      this.findCurrentIndex === this.findMatches.length - 1
    ) {
      return true
    }
    const next = stepMatchIndex(this.findCurrentIndex, this.findMatches.length, direction)
    if (next < 0) return false
    this.activateFindMatch(next)
    return true
  }

  private closeFindPanel(restoreFocus: boolean): void {
    this.findScanGen++
    this.findScanning = false
    this.clearFindMatches()
    if (this.findPanel) {
      this.findPanel.dom.remove()
      this.findPanel = null
    }
    if (restoreFocus) this.focus()
  }

  private updateFindCount(): void {
    if (!this.findPanel) return
    const visible = this.findQuery.length > 0
    const current = this.findCurrentIndex >= 0 ? this.findCurrentIndex + 1 : 0
    this.findPanel.setCount(current, this.findMatches.length, visible)
  }

  private clearFindMatches(): void {
    if (this.findMatches.length === 0 && this.findCurrentIndex < 0) return
    const pages = new Set(this.findMatchesByPage.keys())
    this.findMatches = []
    this.findMatchesByPage.clear()
    this.findCurrentIndex = -1
    this.findNeedsScrollCorrection = false
    for (const page of pages) {
      if (this.rendered.has(page)) this.renderPageHighlights(page)
    }
  }

  private restartFindScan(): void {
    const gen = ++this.findScanGen
    this.clearFindMatches()
    this.findScanning = false
    this.updateFindCount()
    if (!this.findPanel || !this.findQuery || !this.doc || this.numPages <= 0) return
    this.findScanning = true
    this.updateFindCount()
    void this.runFindScan(gen, this.findQuery, {
      caseSensitive: this.findCaseSensitive,
      wholeWord: this.findWholeWord,
    })
  }

  private isFindScanStale(gen: number, doc: PdfDocumentLike): boolean {
    return (
      this.disposed ||
      this.suspended ||
      !this.findPanel ||
      gen !== this.findScanGen ||
      this.doc !== doc
    )
  }

  private async runFindScan(
    gen: number,
    query: string,
    opts: { caseSensitive: boolean; wholeWord: boolean },
  ): Promise<void> {
    const doc = this.doc
    if (!doc) return
    const yieldFn = this.deps.yieldFind ?? this.deps.yieldExtraction ?? yieldToIdle

    for (let pageNum = 1; pageNum <= this.numPages; pageNum++) {
      await yieldFn()
      if (this.isFindScanStale(gen, doc)) return

      let items: PdfTextItem[] | null = null
      const rendered = this.rendered.get(pageNum)
      if (rendered?.pageProxy?.getTextItems) {
        try {
          items = await rendered.pageProxy.getTextItems()
        } catch {
          items = null
        }
      }
      if (items === null) {
        let page: PdfPageLike | null = null
        try {
          page = await doc.getPage(pageNum)
          if (this.isFindScanStale(gen, doc)) {
            return
          }
          if (page.getTextItems) {
            items = await page.getTextItems()
          }
        } catch {
          items = null
        } finally {
          if (page && this.rendered.get(pageNum)?.pageProxy !== page) {
            page.cleanup()
          }
        }
      }
      if (this.isFindScanStale(gen, doc) || items === null) continue

      const pageMatches = findDocumentMatchesOnPage(items, pageNum, query, opts)
      this.addFindPageMatches(pageMatches)
    }

    if (!this.isFindScanStale(gen, doc)) {
      this.findScanning = false
      this.updateFindCount()
    }
  }

  private addFindPageMatches(pageMatches: PdfDocumentFindMatch[]): void {
    if (pageMatches.length === 0) return
    const page = pageMatches[0].page
    const existing = this.findMatchesByPage.get(page) ?? []
    existing.push(...pageMatches)
    this.findMatchesByPage.set(page, existing)
    this.findMatches.push(...pageMatches)
    if (this.rendered.has(page)) this.renderPageHighlights(page)

    if (this.findCurrentIndex < 0) {
      this.activateFindMatch(0)
    } else {
      this.updateFindCount()
    }
  }

  private scrollFindMatchIntoView(match: PdfDocumentFindMatch): void {
    const metrics = this.pageViewportMetrics(match.page, this.effectiveScale)
    const screenRects = pdfRectsToScreenRects(match.rects, metrics)
    if (screenRects.length === 0) return
    const { tops } = computePageOffsets(this.scaledHeights())
    const pageTop = tops[match.page - 1] ?? 0
    const vp = this.viewportSize()
    const y = Math.max(0, Math.round(pageTop + screenRects[0].top - vp.height * 0.3))
    this.setScrollTop(y)

    const scroller = this.scrollerEl
    const slot = this.slots[match.page - 1]
    if (scroller && slot) {
      const rect = screenRects[0]
      const x = slot.offsetLeft + rect.left
      const margin = 24
      const visibleLeft = scroller.scrollLeft
      const visibleRight = visibleLeft + vp.width
      if (x < visibleLeft + margin || x + rect.width > visibleRight - margin) {
        scroller.scrollLeft = Math.max(0, Math.round(x - vp.width * 0.3))
      }
    }
    this.updateVisiblePages()
  }

  private activateFindMatch(index: number): void {
    const match = this.findMatches[index]
    if (!match) return
    const previousPage =
      this.findCurrentIndex >= 0 ? (this.findMatches[this.findCurrentIndex]?.page ?? null) : null
    this.findCurrentIndex = index
    this.userNavigated = true
    this.jumpToPage(match.page)
    this.findNeedsScrollCorrection =
      this.pageViewportMetrics(match.page, this.effectiveScale).transform === undefined
    this.scrollFindMatchIntoView(match)

    if (previousPage !== null && previousPage !== match.page && this.rendered.has(previousPage)) {
      this.renderPageHighlights(previousPage)
    }
    if (this.rendered.has(match.page)) this.renderPageHighlights(match.page)
    this.updateFindCount()
  }

  // ---- Read-only state accessors (for tests & commands) ----

  getPageNumber(): number {
    return this.currentPage
  }

  getNumPages(): number {
    return this.numPages
  }

  getZoomMode(): ZoomMode {
    return this.zoomMode
  }

  getEffectiveScale(): number {
    return this.effectiveScale
  }

  getRenderedPageCount(): number {
    return this.rendered.size
  }

  getRenderedPages(): number[] {
    return Array.from(this.rendered.keys()).sort((a, b) => a - b)
  }

  getErrorMessage(): string | null {
    return this.errorMessage
  }

  isDocumentLoaded(): boolean {
    return this.doc !== null
  }

  getAnnotationRecords(): readonly AnnotationRecord[] {
    return this.annotationsList
  }

  isAnnotationUnlocated(id: string): boolean {
    return this.unlocatedIds.has(id)
  }

  // ---- Internal lifecycle ----

  private emit(type: CardEvent['type']): void {
    const ev: CardEvent = { type }
    for (const l of Array.from(this.listeners)) l(ev)
  }

  private onUiChange(listener: () => void): () => void {
    this.uiListeners.add(listener)
    return () => this.uiListeners.delete(listener)
  }

  private notifyUi(): void {
    for (const l of Array.from(this.uiListeners)) l()
  }

  private setupDom(): void {
    const root = document.createElement('div')
    root.className = 'wb-pdf-root'
    root.tabIndex = -1

    const scroller = document.createElement('div')
    scroller.className = 'wb-pdf-scroller'

    const pages = document.createElement('div')
    pages.className = 'wb-pdf-pages'

    scroller.appendChild(pages)
    root.appendChild(scroller)

    scroller.addEventListener(
      'scroll',
      () => {
        // Ignore browser scroll-reset to 0 while detached or parked in .wb-stashhost.
        if (!this.isScrollerActive()) return
        if (!this.programmaticScroll) {
          this.userNavigated = true
          this.pendingRestoreState = null
          this.hideSelectionToolbar()
          this.repositionAnnotationPopover()
        }
        this.lastScrollTop = scroller.scrollTop
        if (this.scrollRaf) return
        this.scrollRaf = requestAnimationFrame(() => {
          this.scrollRaf = 0
          this.updateVisiblePages()
        })
      },
      { passive: true },
    )

    scroller.addEventListener('mouseup', (e) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('.wb-pdf-selbar, .wb-pdf-annot-popover')) return
      this.handleSelectionReady()
    })

    scroller.addEventListener('keyup', () => {
      this.handleSelectionReady()
    })

    scroller.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('.wb-pdf-selbar, .wb-pdf-annot-popover')) return
      this.clearSearchHighlight()
      this.handleScrollerClick(e)
    })

    scroller.addEventListener(
      'mousemove',
      (e) => {
        if (e.buttons !== 0) return
        this.handleScrollerHover(e)
      },
      { passive: true },
    )

    scroller.addEventListener('mouseleave', () => {
      this.setHoveredAnnotation(null)
    })

    // Normalize copied text from pdf.js text layers (ADR 0009 §2.1 #4: NFKC
    // handles Kangxi radicals emitted by macOS CoreGraphics PDFs).
    scroller.addEventListener('copy', (e) => {
      const sel = window.getSelection?.()
      if (!sel || sel.isCollapsed) return
      const anchor = sel.anchorNode
      if (!anchor || !scroller.contains(anchor)) return
      const raw = sel.toString()
      if (!raw) return
      const normalized = normalizePdfText(raw)
      if (normalized !== raw && e.clipboardData) {
        e.preventDefault()
        e.clipboardData.setData('text/plain', normalized)
      }
    })

    this.rootEl = root
    this.scrollerEl = scroller
    this.pagesEl = pages
  }

  private attachResizeObserver(): void {
    if (this.resizeObserver || !this.scrollerEl || typeof ResizeObserver === 'undefined') return
    this.resizeObserver = new ResizeObserver(() => {
      if (this.resizeRaf) return
      this.resizeRaf = requestAnimationFrame(() => {
        this.resizeRaf = 0
        if (this.disposed || this.suspended || !this.doc || !this.isScrollerActive()) return
        const prevScale = this.effectiveScale
        if (this.zoomMode.kind !== 'scale') {
          this.recomputeLayout(false)
        }
        if (this.pendingRestoreState && !this.userNavigated) {
          const state = this.pendingRestoreState
          this.pendingRestoreState = null
          const targetTop = resolveRestoredScrollTop(state, this.scaledHeights())
          this.setScrollTop(targetTop)
        } else if (this.scrollerEl!.scrollTop === 0 && this.lastScrollTop > 0) {
          this.setScrollTop(this.lastScrollTop)
        }
        this.updateVisiblePages()
        this.repositionAnnotationPopover()
        if (Math.abs(this.effectiveScale - prevScale) > 0.005) {
          this.notifyUi()
        }
      })
    })
    this.resizeObserver.observe(this.scrollerEl)
  }

  private detachResizeObserver(): void {
    this.resizeObserver?.disconnect()
    this.resizeObserver = null
  }

  private subscribeMetadataUpdates(): void {
    if (!this.filePath) return
    this.unsubMetaUpdate = this.ctx.platform.onMetadataDocumentUpdated((ev) => {
      if (this.disposed) return
      if (this.docId === null) {
        // Reconciliation event arrived before `metadataResolveDocument` settled;
        // buffer by `previousId` so resolution adopts the final identity directly.
        this.earlyMetaUpdates.set(ev.previousId, ev)
        if (this.earlyMetaUpdates.size > 32) {
          const oldest = this.earlyMetaUpdates.keys().next().value
          if (oldest !== undefined) this.earlyMetaUpdates.delete(oldest)
        }
        return
      }
      if (ev.previousId === this.docId || ev.path === this.filePath) {
        this.applyMetadataDocumentUpdate(ev)
      }
    })
  }

  private applyMetadataDocumentUpdate(ev: MetadataDocumentUpdatedEvent): void {
    this.metaUpdateEpoch++
    const changed = this.docId !== ev.id
    this.docId = ev.id
    if (ev.possiblyOutdated) {
      this.pendingRelocation = true
    }
    if (changed && !this.userNavigated && this.doc) {
      void this.ctx.platform
        .metadataReadingStateGet(ev.id)
        .then((raw) => {
          if (this.disposed || this.suspended || this.userNavigated || this.docId !== ev.id) return
          const parsed = parseReadingState(raw)
          if (parsed) this.applyRestoredState(parsed)
        })
        .catch(() => {})
    }
    // Hash reconciliation can apply pending annotation imports without changing
    // the document id, so every metadata update must refresh the annotation list.
    void this.loadAnnotationsForDoc(ev.id, this.loadGen).then(() => {
      if (this.pendingRelocation && this.doc && !this.suspended && !this.disposed) {
        void this.runRelocationIfNeeded(this.loadGen)
      }
    })
    if ((changed || ev.possiblyOutdated) && this.doc && !this.suspended && !this.disposed) {
      this.extractionGen++
      this.extractionRunningForDocId = null
      void this.startBackgroundTextExtraction(ev.id, this.loadGen)
    }
  }

  private renderStatusState(title: string, msg?: string): void {
    if (!this.rootEl) return
    if (this.scrollerEl) this.scrollerEl.style.display = 'none'
    let box = this.rootEl.querySelector<HTMLDivElement>('.wb-pdf-state')
    if (!box) {
      box = document.createElement('div')
      box.className = 'wb-pdf-state'
      this.rootEl.appendChild(box)
    }
    const titleEl = document.createElement('div')
    titleEl.className = 'wb-pdf-state-title'
    titleEl.textContent = title
    box.replaceChildren(titleEl)
    if (msg) {
      const msgEl = document.createElement('div')
      msgEl.className = 'wb-pdf-state-msg'
      msgEl.textContent = msg
      box.appendChild(msgEl)
    }
  }

  private clearStatusState(): void {
    if (!this.rootEl) return
    this.rootEl.querySelector('.wb-pdf-state')?.remove()
    if (this.scrollerEl) this.scrollerEl.style.display = ''
  }

  private async resolveMetadataAndReadingState(gen: number): Promise<PdfReadingState | null> {
    if (!this.filePath) return null
    const prevDocId = this.docId
    const prevEpoch = this.metaUpdateEpoch
    try {
      const ref = await this.ctx.platform.metadataResolveDocument(this.filePath, 'pdf')
      if (this.disposed || this.suspended || gen !== this.loadGen) return null
      const early = this.earlyMetaUpdates.get(ref.id) ?? null
      this.earlyMetaUpdates.clear()
      // If a relevant metadata update applied while metadataResolveDocument
      // was in flight (even if the reconciled ID equals prevDocId), keep the
      // reconciled identity authoritative instead of reverting to ref.id.
      const reconciledDuringResolve = this.metaUpdateEpoch !== prevEpoch && this.docId !== null
      const effectiveId = reconciledDuringResolve ? this.docId! : early ? early.id : ref.id
      const possiblyOutdated = ref.possiblyOutdated || Boolean(early?.possiblyOutdated)
      this.docId = effectiveId
      if (possiblyOutdated) {
        this.pendingRelocation = true
      }
      // Load annotations in the background so it never delays first page paint
      // (skip only if applyMetadataDocumentUpdate already triggered a reload due to ID change).
      if (!(reconciledDuringResolve && this.docId !== prevDocId)) {
        void this.loadAnnotationsForDoc(effectiveId, gen).then(() => {
          if (this.pendingRelocation && this.doc && !this.suspended && !this.disposed) {
            void this.runRelocationIfNeeded(gen)
          }
        })
      }
      const raw = await this.ctx.platform.metadataReadingStateGet(effectiveId)
      if (this.disposed || this.suspended || gen !== this.loadGen || this.docId !== effectiveId) {
        return null
      }
      return parseReadingState(raw)
    } catch {
      return null
    }
  }

  private async loadAnnotationsForDoc(documentId: string, gen: number): Promise<void> {
    const annotationGen = ++this.annotationLoadGen
    try {
      const list = await this.ctx.platform.metadataAnnotationsList(documentId)
      if (this.disposed || this.docId !== documentId || annotationGen !== this.annotationLoadGen) {
        return
      }
      this.annotationsList = sortAnnotations([...list])
      this.annotationsLoadedForDocId = documentId
      this.unlocatedIds = new Set(this.annotationsList.filter((a) => a.unlocated).map((a) => a.id))
      if (gen === this.loadGen && !this.suspended) {
        this.renderAllVisibleHighlights()
      }
      this.emit('annotations')
    } catch {
      /* metadata unavailable — leave annotations empty without blocking reading */
    }
  }

  private async openDocument(resumeState: PdfReadingState | null): Promise<void> {
    const gen = ++this.loadGen
    this.closeFindPanel(false)
    this.loadController?.abort()
    const loadController = new AbortController()
    this.loadController = loadController
    this.loading = true
    this.errorMessage = null
    this.renderStatusState(t('pdf.loading'))
    this.notifyUi()

    const url = this.filePath ? this.ctx.platform.pdfFileUrl(this.filePath) : null
    if (!url) {
      this.loading = false
      this.errorMessage = t('pdf.errorUnsupported')
      this.renderStatusState(t('pdf.errorTitle'), this.errorMessage)
      this.notifyUi()
      return
    }

    const loader = this.deps.loadPdf ?? loadPdfDocument
    // Always re-resolve metadata on resume so background SHA-256 reconciliation
    // detects file replacements that occurred while the card was suspended.
    const statePromise = resumeState
      ? this.resolveMetadataAndReadingState(gen).then(() => resumeState)
      : this.resolveMetadataAndReadingState(gen)

    let loadedDoc: PdfDocumentLike
    try {
      loadedDoc = await loader(url, loadController.signal)
    } catch (err) {
      if (gen !== this.loadGen || this.disposed || this.suspended) return
      this.loading = false
      this.errorMessage = this.formatErrorMessage(err)
      this.renderStatusState(t('pdf.errorTitle'), this.errorMessage)
      this.notifyUi()
      return
    }

    if (gen !== this.loadGen || this.disposed || this.suspended) {
      void loadedDoc.destroy().catch(() => {})
      return
    }

    const restored = await statePromise
    if (gen !== this.loadGen || this.disposed || this.suspended) {
      void loadedDoc.destroy().catch(() => {})
      return
    }

    const totalPages = loadedDoc.numPages

    // Fetch only page 1 to seed placeholder dimensions for all pages before
    // publishing `doc`/`numPages` so `locate()` never jumps against empty layout.
    let firstDim = DEFAULT_PAGE_DIM
    if (totalPages > 0) {
      try {
        const p1 = await loadedDoc.getPage(1)
        if (gen !== this.loadGen || this.disposed || this.suspended) {
          p1.cleanup()
          void loadedDoc.destroy().catch(() => {})
          return
        }
        const vp = p1.getViewport(1)
        if (vp.width > 0 && vp.height > 0) firstDim = { width: vp.width, height: vp.height }
        p1.cleanup()
      } catch {
        if (gen !== this.loadGen || this.disposed || this.suspended) {
          void loadedDoc.destroy().catch(() => {})
          return
        }
        /* fall back to default letter dimensions */
      }
    }

    this.doc = loadedDoc
    this.numPages = totalPages
    this.pageDims = Array.from({ length: this.numPages }, () => ({ ...firstDim }))
    this.buildSlots()
    this.loading = false
    this.clearStatusState()

    if (this.pendingLocate) {
      if (restored) {
        this.zoomMode = restored.zoom
      }
      this.recomputeLayout(false)
      this.initialStateReady = true
      this.pendingResumeState = null
      const pending = this.pendingLocate
      this.pendingLocate = null
      this.locate(pending)
    } else if (restored) {
      this.applyRestoredState(restored)
      this.initialStateReady = true
      this.pendingResumeState = null
    } else {
      this.recomputeLayout(false)
      this.updateVisiblePages()
      this.notifyUi()
      this.initialStateReady = true
      this.pendingResumeState = null
    }

    // Load PDF outline in the background so it never delays first page paint.
    void this.loadOutline(loadedDoc, gen)
    // Run quote relocation if the file's content hash changed since last open.
    if (this.pendingRelocation) {
      void this.runRelocationIfNeeded(gen)
    }
    // Index page text into SQLite FTS5 in the background without blocking reading.
    if (this.docId) {
      void this.startBackgroundTextExtraction(this.docId, gen)
    }
  }

  private formatErrorMessage(err: unknown): string {
    const kind = classifyPdfError(err)
    if (kind === 'encrypted') return t('pdf.errorEncrypted')
    if (kind === 'corrupt') return t('pdf.errorCorrupt')
    if (kind === 'missing') return t('pdf.errorMissing')
    const detail = err instanceof Error ? err.message : String(err)
    return t('pdf.errorGeneric', { error: detail })
  }

  private buildSlots(): void {
    if (!this.pagesEl) return
    this.releaseAllRenderedPages()
    this.slots = []
    const frag = document.createDocumentFragment()
    for (let i = 0; i < this.numPages; i++) {
      const slot = document.createElement('div')
      slot.className = 'wb-pdf-page-slot'
      slot.dataset.pageNumber = String(i + 1)
      this.slots.push(slot)
      frag.appendChild(slot)
    }
    this.pagesEl.replaceChildren(frag)
  }

  private viewportSize(): { width: number; height: number } {
    const w = this.scrollerEl?.clientWidth ?? 0
    const h = this.scrollerEl?.clientHeight ?? 0
    return { width: w > 0 ? w : 800, height: h > 0 ? h : 600 }
  }

  private recomputeLayout(updateVisible: boolean): void {
    const refDim = maxPageDimensions(this.pageDims)
    this.effectiveScale = resolveZoomScale(this.zoomMode, refDim, this.viewportSize())
    for (let i = 0; i < this.slots.length; i++) {
      const dim = this.pageDims[i] ?? DEFAULT_PAGE_DIM
      const w = Math.round(dim.width * this.effectiveScale)
      const h = Math.round(dim.height * this.effectiveScale)
      this.slots[i].style.width = `${w}px`
      this.slots[i].style.height = `${h}px`
      this.slots[i].style.setProperty('--total-scale-factor', String(this.effectiveScale))
      this.slots[i].style.setProperty('--scale-round-x', '1px')
      this.slots[i].style.setProperty('--scale-round-y', '1px')
    }
    if (updateVisible) this.updateVisiblePages()
  }

  private isStashedInDom(): boolean {
    return Boolean(this.scrollerEl?.closest('.wb-stashhost'))
  }

  /** True when the scroller is mounted in an active visible stage slot (not
   * detached and not parked inside the hidden `.wb-stashhost`). */
  private isScrollerActive(): boolean {
    const s = this.scrollerEl
    return Boolean(s && s.isConnected && s.clientHeight > 0 && !this.isStashedInDom())
  }

  private currentScrollTop(): number {
    return this.isScrollerActive() ? this.scrollerEl!.scrollTop : this.lastScrollTop
  }

  private scaledHeights(): number[] {
    return this.pageDims.map((d) => Math.round(d.height * this.effectiveScale))
  }

  private setScrollTop(y: number): void {
    this.lastScrollTop = Math.max(0, y)
    if (this.scrollerEl) {
      this.programmaticScroll = true
      this.scrollerEl.scrollTop = this.lastScrollTop
      this.programmaticScroll = false
    }
  }

  private jumpToPage(page: number): void {
    if (this.numPages <= 0) return
    const clamped = clampPage(page, this.numPages)
    const { tops } = computePageOffsets(this.scaledHeights())
    const y = tops[clamped - 1] ?? 0
    const prevPage = this.currentPage
    this.currentPage = clamped
    this.setScrollTop(y)
    this.updateVisiblePages()
    this.repositionAnnotationPopover()
    if (this.currentPage !== prevPage) this.emit('structure')
    this.notifyUi()
    this.schedulePersistReadingState()
  }

  private applyRestoredState(state: PdfReadingState): void {
    this.zoomMode = state.zoom
    const prevPage = this.currentPage
    this.currentPage = clampPage(state.page, Math.max(1, this.numPages))
    this.recomputeLayout(false)
    const targetTop = resolveRestoredScrollTop(state, this.scaledHeights())
    this.setScrollTop(targetTop)
    if (!this.isScrollerActive()) {
      this.pendingRestoreState = state
    } else {
      this.pendingRestoreState = null
    }
    this.updateVisiblePages()
    if (this.currentPage !== prevPage) this.emit('structure')
    this.notifyUi()
  }

  private getDpr(): number {
    if (this.deps.getDevicePixelRatio) return this.deps.getDevicePixelRatio()
    return typeof window !== 'undefined' && window.devicePixelRatio > 0
      ? window.devicePixelRatio
      : 1
  }

  /** Renders visible pages ± 1 and releases canvases outside the window. */
  updateVisiblePages(): void {
    if (this.disposed || this.suspended || !this.doc || this.numPages === 0) return
    if (this.isStashedInDom()) return
    const scrollTop = this.currentScrollTop()
    const vpH = this.viewportSize().height
    const heights = this.scaledHeights()
    const vis = computeVisiblePages(scrollTop, vpH, heights, { buffer: 1 })
    const renderSet = new Set(vis.render)
    const scale = this.effectiveScale
    const dpr = this.getDpr()

    // Evict pages outside visible ± 1 first to bound live canvas count.
    for (const pageNum of Array.from(this.rendered.keys())) {
      if (!renderSet.has(pageNum)) this.evictPage(pageNum)
    }

    for (const pageNum of vis.render) {
      const existing = this.rendered.get(pageNum)
      if (
        existing &&
        Math.abs(existing.scale - scale) < 0.001 &&
        Math.abs(existing.dpr - dpr) < 0.01
      ) {
        continue
      }
      if (existing) this.evictPage(pageNum)
      this.renderPage(pageNum, scale, dpr)
    }

    const prevPage = this.currentPage
    this.currentPage = vis.currentPage
    this.lastScrollTop = scrollTop
    if (this.currentPage !== prevPage) {
      this.emit('structure')
      this.notifyUi()
      this.schedulePersistReadingState()
    } else if (this.userNavigated) {
      this.schedulePersistReadingState()
    }
  }

  private renderPage(pageNum: number, scale: number, dpr: number): void {
    const doc = this.doc
    const slot = this.slots[pageNum - 1]
    if (!doc || !slot) return

    const canvas = document.createElement('canvas')
    canvas.className = 'wb-pdf-canvas'
    const highlightLayer = document.createElement('div')
    highlightLayer.className = 'wb-pdf-highlight-layer'
    const textLayer = document.createElement('div')
    textLayer.className = 'textLayer'

    slot.style.setProperty('--total-scale-factor', String(scale))
    slot.style.setProperty('--scale-round-x', '1px')
    slot.style.setProperty('--scale-round-y', '1px')
    slot.replaceChildren(canvas, highlightLayer, textLayer)

    const entry: RenderedPage = {
      pageNum,
      scale,
      dpr,
      canvas,
      highlightLayer,
      textLayer,
      viewportTransform: undefined,
      pageProxy: null,
      renderTask: null,
      textTask: null,
    }
    this.rendered.set(pageNum, entry)
    this.renderPageHighlights(pageNum)

    const gen = this.loadGen
    void (async () => {
      let page: PdfPageLike
      try {
        page = await doc.getPage(pageNum)
      } catch {
        return
      }
      if (
        gen !== this.loadGen ||
        this.disposed ||
        this.suspended ||
        this.rendered.get(pageNum) !== entry
      ) {
        page.cleanup()
        return
      }
      entry.pageProxy = page

      // Refine placeholder dimensions if this page differs from page 1.
      const natural = page.getViewport(1)
      const prevDim = this.pageDims[pageNum - 1]
      if (
        natural.width > 0 &&
        natural.height > 0 &&
        prevDim &&
        (Math.abs(natural.width - prevDim.width) > 1 ||
          Math.abs(natural.height - prevDim.height) > 1)
      ) {
        const prevMax = maxPageDimensions(this.pageDims)
        const prevHeights = this.scaledHeights()
        const anchorPage = this.currentPage
        const anchorFraction = computePageFraction(this.currentScrollTop(), anchorPage, prevHeights)
        const oldH = Math.round(prevDim.height * scale)

        this.pageDims[pageNum - 1] = { width: natural.width, height: natural.height }
        const nextMax = maxPageDimensions(this.pageDims)
        const fitGrew =
          this.zoomMode.kind === 'fit-width'
            ? nextMax.width > prevMax.width + 1
            : this.zoomMode.kind === 'fit-page'
              ? nextMax.width > prevMax.width + 1 || nextMax.height > prevMax.height + 1
              : false

        if (fitGrew) {
          this.recomputeLayout(false)
          const targetTop = resolveRestoredScrollTop(
            {
              v: 1,
              page: anchorPage,
              zoom: this.zoomMode,
              scrollTop: 0,
              pageFraction: anchorFraction,
            },
            this.scaledHeights(),
          )
          this.setScrollTop(targetTop)
          if (Math.abs(this.effectiveScale - scale) >= 0.001) {
            // Re-render visible window at the new monotonically fitted scale.
            this.updateVisiblePages()
            this.notifyUi()
            return
          }
          this.notifyUi()
        } else {
          const newW = Math.round(natural.width * scale)
          const newH = Math.round(natural.height * scale)
          slot.style.width = `${newW}px`
          slot.style.height = `${newH}px`
          if (pageNum < this.currentPage) {
            this.setScrollTop(this.currentScrollTop() + (newH - oldH))
          }
        }
      }

      const scaledVp = page.getViewport(scale)
      entry.viewportTransform = scaledVp.transform
      this.renderPageHighlights(pageNum)
      const currentFind =
        this.findCurrentIndex >= 0 ? this.findMatches[this.findCurrentIndex] : undefined
      if (currentFind?.page === pageNum && this.findNeedsScrollCorrection) {
        this.findNeedsScrollCorrection = false
        this.scrollFindMatchIntoView(currentFind)
      }

      const renderTask = page.renderToCanvas(canvas, scale, dpr)
      entry.renderTask = renderTask
      const textTask = page.renderTextLayer(textLayer, scale)
      entry.textTask = textTask

      await Promise.allSettled([renderTask.promise, textTask.promise])
    })()
  }

  private evictPage(pageNum: number): void {
    const entry = this.rendered.get(pageNum)
    if (!entry) return
    this.rendered.delete(pageNum)
    entry.renderTask?.cancel()
    entry.textTask?.cancel()
    entry.canvas.width = 0
    entry.canvas.height = 0
    entry.canvas.remove()
    entry.highlightLayer.remove()
    entry.textLayer.remove()
    entry.pageProxy?.cleanup()
  }

  private releaseAllRenderedPages(): void {
    for (const pageNum of Array.from(this.rendered.keys())) {
      this.evictPage(pageNum)
    }
  }

  private async loadOutline(doc: PdfDocumentLike, gen: number): Promise<void> {
    try {
      const items = await doc.getOutline()
      if (gen !== this.loadGen || this.disposed || this.suspended) return
      if (!items || items.length === 0) {
        this.outline = []
        this.emit('structure')
        return
      }
      const convert = async (list: PdfOutlineItemLike[]): Promise<StructureNode[]> => {
        const out: StructureNode[] = []
        for (const item of list) {
          if (gen !== this.loadGen || this.disposed || this.suspended) return out
          const page = await doc.resolveDestPage(item.dest)
          const children = item.items?.length ? await convert(item.items) : undefined
          out.push({
            title: normalizePdfText(item.title || '').trim() || '—',
            page: page ?? undefined,
            children: children?.length ? children : undefined,
          })
        }
        return out
      }
      const nodes = await convert(items)
      if (gen !== this.loadGen || this.disposed || this.suspended) return
      this.outline = nodes
      this.emit('structure')
    } catch {
      /* outline is optional */
    }
  }

  // ---- Reading state persistence ----

  private captureReadingState(): PdfReadingState {
    const scrollTop = this.currentScrollTop()
    const heights = this.scaledHeights()
    return serializeReadingState({
      v: 1,
      page: this.currentPage,
      zoom: this.zoomMode,
      scrollTop,
      pageFraction:
        heights.length > 0 ? computePageFraction(scrollTop, this.currentPage, heights) : undefined,
    })
  }

  private schedulePersistReadingState(): void {
    this.readingStateDirty = true
    if (this.persistTimer) clearTimeout(this.persistTimer)
    const delay = this.deps.persistDebounceMs ?? READING_STATE_DEBOUNCE_MS
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      void this.persistReadingStateNow()
    }, delay)
  }

  private flushSync(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    void this.persistReadingStateNow()
  }

  private async persistReadingStateNow(): Promise<void> {
    if (!this.readingStateDirty || !this.docId) return
    this.readingStateDirty = false
    const state = this.captureReadingState()
    try {
      await this.ctx.platform.metadataReadingStateSet(this.docId, state)
    } catch {
      /* persistence failure must not interrupt reading */
    }
  }

  // ---- Annotations: overlay, selection toolbar, popover, relocation ----

  private pageViewportMetrics(
    pageNum: number,
    scale = this.effectiveScale,
  ): PdfPageViewportMetrics {
    const dim = this.pageDims[pageNum - 1] ?? DEFAULT_PAGE_DIM
    const entry = this.rendered.get(pageNum)
    const transform =
      entry && Math.abs(entry.scale - scale) < 0.001 ? entry.viewportTransform : undefined
    return {
      width: dim.width,
      height: dim.height,
      scale,
      transform,
    }
  }

  private renderAllVisibleHighlights(): void {
    for (const pageNum of this.rendered.keys()) {
      this.renderPageHighlights(pageNum)
    }
  }

  private renderPageHighlights(pageNum: number): void {
    const entry = this.rendered.get(pageNum)
    if (!entry) return

    const pageAnnots = this.annotationsList.filter(
      (a) => a.anchorJson.page === pageNum && !this.unlocatedIds.has(a.id),
    )
    const activeSearch =
      this.searchHighlight &&
      this.searchHighlight.page === pageNum &&
      this.searchHighlight.rects.length > 0
        ? this.searchHighlight
        : null
    const pageFindMatches = this.findMatchesByPage.get(pageNum) ?? []
    if (pageAnnots.length === 0 && !activeSearch && pageFindMatches.length === 0) {
      entry.highlightLayer.replaceChildren()
      return
    }

    const metrics = this.pageViewportMetrics(pageNum, entry.scale)
    const frag = document.createDocumentFragment()
    let flashedId: string | null = null
    let flashedSearch = false

    for (const ann of pageAnnots) {
      const rects = anchorToScreenRects(ann.anchorJson, metrics)
      const isFlashing = this.flashingAnnotationId === ann.id
      if (isFlashing) flashedId = ann.id

      for (const r of rects) {
        const div = document.createElement('div')
        div.className = 'wb-pdf-highlight-rect'
        if (ann.note.trim().length > 0) div.classList.add('has-note')
        if (ann.id === this.activeAnnotationId) div.classList.add('active')
        if (ann.id === this.hoveredAnnotationId) div.classList.add('hovered')
        if (isFlashing) div.classList.add('wb-pdf-highlight-flash')
        div.dataset.annotationId = ann.id
        div.dataset.color = ann.color
        div.style.left = `${r.left}px`
        div.style.top = `${r.top}px`
        div.style.width = `${r.width}px`
        div.style.height = `${r.height}px`
        frag.appendChild(div)
      }
    }

    if (activeSearch) {
      const searchRects = anchorToScreenRects(
        {
          v: 1,
          page: pageNum,
          rects: activeSearch.rects,
          quote: { exact: activeSearch.query, prefix: '', suffix: '' },
        },
        metrics,
      )
      if (this.searchHighlightFlashing) flashedSearch = true
      for (const r of searchRects) {
        const div = document.createElement('div')
        div.className = 'wb-pdf-highlight-rect wb-pdf-search-match'
        if (this.searchHighlightFlashing) div.classList.add('wb-pdf-highlight-flash')
        div.style.left = `${r.left}px`
        div.style.top = `${r.top}px`
        div.style.width = `${r.width}px`
        div.style.height = `${r.height}px`
        frag.appendChild(div)
      }
    }

    const currentFind =
      this.findCurrentIndex >= 0 ? this.findMatches[this.findCurrentIndex] : undefined
    for (const match of pageFindMatches) {
      const rects = pdfRectsToScreenRects(match.rects, metrics)
      for (const r of rects) {
        const div = document.createElement('div')
        div.className = 'wb-pdf-highlight-rect wb-pdf-find-match'
        if (match === currentFind) div.classList.add('current')
        div.style.left = `${r.left}px`
        div.style.top = `${r.top}px`
        div.style.width = `${r.width}px`
        div.style.height = `${r.height}px`
        frag.appendChild(div)
      }
    }

    entry.highlightLayer.replaceChildren(frag)

    if (flashedId && !this.flashTimer) {
      const targetId = flashedId
      this.flashTimer = setTimeout(() => {
        this.flashTimer = null
        if (this.flashingAnnotationId === targetId) {
          this.flashingAnnotationId = null
        }
        if (!this.pagesEl) return
        for (const el of Array.from(
          this.pagesEl.querySelectorAll<HTMLElement>(
            `.wb-pdf-highlight-rect[data-annotation-id="${targetId}"].wb-pdf-highlight-flash`,
          ),
        )) {
          el.classList.remove('wb-pdf-highlight-flash')
        }
      }, 950)
    }

    if (flashedSearch && !this.searchFlashTimer) {
      this.searchFlashTimer = setTimeout(() => {
        this.searchFlashTimer = null
        this.searchHighlightFlashing = false
        if (!this.pagesEl) return
        for (const el of Array.from(
          this.pagesEl.querySelectorAll<HTMLElement>(
            '.wb-pdf-highlight-rect.wb-pdf-search-match.wb-pdf-highlight-flash',
          ),
        )) {
          el.classList.remove('wb-pdf-highlight-flash')
        }
      }, 950)
    }
  }

  private clearSearchHighlight(): void {
    const prev = this.searchHighlight
    if (!prev) return
    this.searchHighlight = null
    this.searchHighlightFlashing = false
    if (this.searchFlashTimer) {
      clearTimeout(this.searchFlashTimer)
      this.searchFlashTimer = null
    }
    this.renderPageHighlights(prev.page)
  }

  private locateSearchMatch(rawPage: number, opts: SearchHighlightLocation): void {
    const targetPage = clampPage(rawPage, this.numPages)
    this.userNavigated = true
    this.jumpToPage(targetPage)

    const doc = this.doc
    if (!doc) return
    const sGen = ++this.searchLocateGen
    const lGen = this.loadGen

    void (async () => {
      let items: PdfTextItem[] = []
      const rendered = this.rendered.get(targetPage)
      if (rendered?.pageProxy?.getTextItems) {
        try {
          items = await rendered.pageProxy.getTextItems()
        } catch {
          items = []
        }
      }
      if (items.length === 0) {
        try {
          const page = await doc.getPage(targetPage)
          if (
            this.disposed ||
            this.suspended ||
            sGen !== this.searchLocateGen ||
            lGen !== this.loadGen
          ) {
            if (this.rendered.get(targetPage)?.pageProxy !== page) page.cleanup()
            return
          }
          if (page.getTextItems) {
            items = await page.getTextItems()
          }
          if (this.rendered.get(targetPage)?.pageProxy !== page) {
            page.cleanup()
          }
        } catch {
          return
        }
      }
      if (
        this.disposed ||
        this.suspended ||
        sGen !== this.searchLocateGen ||
        lGen !== this.loadGen
      ) {
        return
      }

      const prevPage = this.searchHighlight?.page ?? null
      const matchGroups = findSearchMatchRectsOnPage(items, opts.query, {
        caseSensitive: opts.caseSensitive,
        wholeWord: opts.wholeWord,
      })
      const rects = matchGroups.flat()
      if (this.searchFlashTimer) {
        clearTimeout(this.searchFlashTimer)
        this.searchFlashTimer = null
      }
      this.searchHighlight =
        rects.length > 0 ? { page: targetPage, rects, query: opts.query } : null
      this.searchHighlightFlashing = rects.length > 0

      if (prevPage !== null && prevPage !== targetPage) {
        this.renderPageHighlights(prevPage)
      }

      if (rects.length > 0) {
        const { tops } = computePageOffsets(this.scaledHeights())
        const pageTop = tops[targetPage - 1] ?? 0
        const metrics = this.pageViewportMetrics(targetPage, this.effectiveScale)
        const screenRects = anchorToScreenRects(
          {
            v: 1,
            page: targetPage,
            rects,
            quote: { exact: opts.query, prefix: '', suffix: '' },
          },
          metrics,
        )
        if (screenRects.length > 0) {
          const vpH = this.viewportSize().height
          const y = Math.max(0, Math.round(pageTop + screenRects[0].top - vpH * 0.3))
          this.setScrollTop(y)
          this.updateVisiblePages()
        }
      }

      if (this.rendered.has(targetPage)) {
        this.renderPageHighlights(targetPage)
      }
    })()
  }

  private isExtractionAborted(docId: string, loadGen: number, extractGen: number): boolean {
    return (
      this.disposed ||
      this.suspended ||
      !this.doc ||
      this.docId !== docId ||
      loadGen !== this.loadGen ||
      extractGen !== this.extractionGen
    )
  }

  /**
   * Background page-by-page PDF text extraction (ADR 0005 §2.5): skips pages
   * already in `pdf_text`, yields between pages so scrolling/reading never
   * stutters, sends batched writes to Rust, and cancels cleanly on close or
   * suspend so reopening resumes from the remaining pages.
   */
  private async startBackgroundTextExtraction(docId: string, loadGen: number): Promise<void> {
    if (
      this.disposed ||
      this.suspended ||
      !this.doc ||
      this.numPages <= 0 ||
      this.docId !== docId
    ) {
      return
    }
    if (this.extractionRunningForDocId === docId) return

    const extractGen = ++this.extractionGen
    this.extractionRunningForDocId = docId
    const doc = this.doc
    const totalPages = this.numPages
    const batchSize = Math.max(1, this.deps.extractionBatchSize ?? 8)
    const yieldFn = this.deps.yieldExtraction ?? yieldToIdle

    try {
      const indexed = await this.ctx.platform.metadataPdfTextStatus(docId)
      if (this.isExtractionAborted(docId, loadGen, extractGen)) return

      const indexedSet = new Set(indexed)
      const missingPages: number[] = []
      for (let p = 1; p <= totalPages; p++) {
        if (!indexedSet.has(p - 1)) missingPages.push(p)
      }
      if (missingPages.length === 0) return

      let batch: PdfTextPageInput[] = []
      for (const pageNum of missingPages) {
        await yieldFn()
        if (this.isExtractionAborted(docId, loadGen, extractGen)) return

        let items: PdfTextItem[] | null = null
        const rendered = this.rendered.get(pageNum)
        if (rendered?.pageProxy?.getTextItems) {
          try {
            items = await rendered.pageProxy.getTextItems()
          } catch {
            items = null
          }
        }
        if (items === null) {
          try {
            const page = await doc.getPage(pageNum)
            if (this.isExtractionAborted(docId, loadGen, extractGen)) {
              if (this.rendered.get(pageNum)?.pageProxy !== page) page.cleanup()
              return
            }
            if (page.getTextItems) {
              items = await page.getTextItems()
            }
            if (this.rendered.get(pageNum)?.pageProxy !== page) {
              page.cleanup()
            }
          } catch {
            items = null
          }
        }
        if (this.isExtractionAborted(docId, loadGen, extractGen)) return
        // Leave failed pages unindexed so a later open retries them; legitimately
        // blank pages return `[]` and are recorded as empty strings.
        if (items === null) continue

        const text = extractNormalizedPdfPageText(items)
        batch.push({ pageIndex: pageNum - 1, text })

        if (batch.length >= batchSize) {
          const toFlush = batch
          batch = []
          await this.ctx.platform.metadataPdfTextUpsertBatch(docId, toFlush)
          if (this.isExtractionAborted(docId, loadGen, extractGen)) return
        }
      }

      if (batch.length > 0 && !this.isExtractionAborted(docId, loadGen, extractGen)) {
        await this.ctx.platform.metadataPdfTextUpsertBatch(docId, batch)
      }
    } catch {
      /* metadata unavailable or card closed mid-extraction — never disrupt reading */
    } finally {
      if (this.extractionGen === extractGen && this.extractionRunningForDocId === docId) {
        this.extractionRunningForDocId = null
      }
    }
  }

  private locateAnnotation(annotationId: string, fallbackPage?: number): void {
    const ann = this.annotationsList.find((a) => a.id === annotationId)
    const rawPage = ann?.anchorJson.page ?? fallbackPage
    if (rawPage === undefined) return
    const targetPage = clampPage(rawPage, this.numPages)
    this.userNavigated = true

    if (ann && this.unlocatedIds.has(ann.id)) {
      this.jumpToPage(targetPage)
      this.ctx.notify('warning', t('pdf.annot.unlocatedToast'))
      this.hideSelectionToolbar()
      this.openAnnotationPopover({ mode: 'edit', annotationId: ann.id })
      return
    }

    const { tops } = computePageOffsets(this.scaledHeights())
    let y = tops[targetPage - 1] ?? 0
    if (ann && ann.anchorJson.rects.length > 0) {
      const metrics = this.pageViewportMetrics(targetPage, this.effectiveScale)
      const screenRects = anchorToScreenRects(ann.anchorJson, metrics)
      if (screenRects.length > 0) {
        const vpH = this.viewportSize().height
        y = Math.max(0, Math.round(y + screenRects[0].top - vpH * 0.3))
      }
    }

    const prevPage = this.currentPage
    this.currentPage = targetPage
    if (this.flashTimer) {
      clearTimeout(this.flashTimer)
      this.flashTimer = null
    }
    this.flashingAnnotationId = ann ? ann.id : null
    this.setScrollTop(y)
    this.updateVisiblePages()
    if (ann && this.rendered.has(targetPage)) {
      this.renderPageHighlights(targetPage)
    }
    if (this.currentPage !== prevPage) this.emit('structure')
    this.notifyUi()
    this.schedulePersistReadingState()
  }

  private setHoveredAnnotation(id: string | null): void {
    if (this.hoveredAnnotationId === id) return
    const prev = this.hoveredAnnotationId
    this.hoveredAnnotationId = id
    if (!this.pagesEl) return
    if (prev) {
      for (const el of Array.from(
        this.pagesEl.querySelectorAll<HTMLElement>(
          `.wb-pdf-highlight-rect[data-annotation-id="${prev}"]`,
        ),
      )) {
        el.classList.remove('hovered')
      }
    }
    if (id) {
      for (const el of Array.from(
        this.pagesEl.querySelectorAll<HTMLElement>(
          `.wb-pdf-highlight-rect[data-annotation-id="${id}"]`,
        ),
      )) {
        el.classList.add('hovered')
      }
    }
    if (this.scrollerEl) {
      this.scrollerEl.style.cursor = id ? 'pointer' : ''
    }
  }

  private hitTestEventAnnotation(e: MouseEvent): { ann: AnnotationRecord; pageNum: number } | null {
    const target = e.target as HTMLElement | null
    const directRect = target?.closest<HTMLElement>('.wb-pdf-highlight-rect')
    if (directRect?.dataset.annotationId) {
      const ann = this.annotationsList.find((a) => a.id === directRect.dataset.annotationId)
      if (ann && !this.unlocatedIds.has(ann.id)) {
        return { ann, pageNum: ann.anchorJson.page }
      }
    }

    const slot = target?.closest<HTMLElement>('.wb-pdf-page-slot')
    if (!slot || !this.pagesEl?.contains(slot)) return null
    const pageNum = Number(slot.dataset.pageNumber)
    if (!Number.isInteger(pageNum) || pageNum < 1) return null

    const pageAnnots = this.annotationsList.filter(
      (a) => a.anchorJson.page === pageNum && !this.unlocatedIds.has(a.id),
    )
    if (pageAnnots.length === 0) return null

    const slotRect = slot.getBoundingClientRect()
    const metrics = this.pageViewportMetrics(pageNum)
    const pt = screenPointToPdfPoint(e.clientX - slotRect.left, e.clientY - slotRect.top, metrics)
    if (!pt) return null

    // Search newest-first so stacked highlights prefer the topmost item.
    for (let i = pageAnnots.length - 1; i >= 0; i--) {
      if (hitTestPdfPoint(pt[0], pt[1], pageAnnots[i].anchorJson.rects)) {
        return { ann: pageAnnots[i], pageNum }
      }
    }
    return null
  }

  private handleScrollerHover(e: MouseEvent): void {
    const hit = this.hitTestEventAnnotation(e)
    this.setHoveredAnnotation(hit ? hit.ann.id : null)
  }

  private handleScrollerClick(e: MouseEvent): void {
    const sel = window.getSelection?.()
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
      return
    }
    const hit = this.hitTestEventAnnotation(e)
    if (hit) {
      this.hideSelectionToolbar()
      this.openAnnotationPopover({ mode: 'edit', annotationId: hit.ann.id })
      return
    }
    this.dismissOverlays()
  }

  private handleSelectionReady(): void {
    if (!this.pagesEl || !this.rootEl || !this.doc || this.disposed || this.suspended) return
    const sel = window.getSelection?.()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      this.hideSelectionToolbar()
      return
    }

    const range = sel.getRangeAt(0)
    const findSlot = (node: Node | null): HTMLElement | null => {
      if (!node) return null
      const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement
      const slot = el?.closest<HTMLElement>('.wb-pdf-page-slot') ?? null
      return slot && this.pagesEl!.contains(slot) ? slot : null
    }

    const slot =
      findSlot(range.startContainer) ??
      findSlot(range.endContainer) ??
      findSlot(range.commonAncestorContainer)
    if (!slot) {
      this.hideSelectionToolbar()
      return
    }

    const pageNum = Number(slot.dataset.pageNumber)
    const textLayer = slot.querySelector<HTMLElement>('.textLayer')
    if (!Number.isInteger(pageNum) || pageNum < 1 || !textLayer) {
      this.hideSelectionToolbar()
      return
    }

    // Clamp range to this page's textLayer only if selection spilled across pages.
    const isCrossPage =
      !textLayer.contains(range.startContainer) || !textLayer.contains(range.endContainer)
    let targetRange = range
    if (isCrossPage) {
      targetRange = clampRangeToContainer(range, textLayer) ?? range
    }

    const rawRects: RectLike[] = Array.from(targetRange.getClientRects?.() ?? [])
    if (rawRects.length === 0 && typeof targetRange.getBoundingClientRect === 'function') {
      const b = targetRange.getBoundingClientRect()
      if (b.width > 0 && b.height > 0) rawRects.push(b)
    }

    const slotRect = slot.getBoundingClientRect()
    const metrics = this.pageViewportMetrics(pageNum)
    const { pageText, startOffset, endOffset } = extractRangeOffsetsInContainer(
      textLayer,
      targetRange,
      slotRect,
      metrics,
    )
    const anchor = selectionToAnchor({
      page: pageNum,
      clientRects: rawRects,
      slotRect,
      metrics,
      pageText,
      startOffset,
      endOffset,
      fallbackExact: targetRange.toString() || sel.toString(),
    })

    if (!anchor) {
      this.hideSelectionToolbar()
      return
    }

    // Excerpts preserve full cross-page selected PDF text while annotations keep
    // their single-page anchor (ADR 0009 §2.4–2.5).
    const excerptText = isCrossPage
      ? this.extractCrossPageSelectionText(range, anchor.quote.exact)
      : anchor.quote.exact

    this.closeAnnotationPopover()
    this.showSelectionToolbar(anchor, excerptText)
  }

  private extractCrossPageSelectionText(range: Range, fallback: string): string {
    const chunks: string[] = []
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]
      const textLayer = slot.querySelector<HTMLElement>('.textLayer')
      if (!textLayer) continue
      const clamped = clampRangeToContainer(range, textLayer)
      if (!clamped) continue
      const pageNum = i + 1
      const slotRect = slot.getBoundingClientRect()
      const metrics = this.pageViewportMetrics(pageNum)
      const { pageText, startOffset, endOffset } = extractRangeOffsetsInContainer(
        textLayer,
        clamped,
        slotRect,
        metrics,
      )
      const selected = pageText.slice(startOffset, endOffset).trim()
      if (selected) chunks.push(selected)
    }
    return chunks.length > 0 ? chunks.join('\n') : fallback
  }

  private anchorViewportRect(anchor: AnnotationAnchorV1): RectLike | null {
    const slot = this.slots[anchor.page - 1]
    if (!slot) return null
    const slotRect = slot.getBoundingClientRect()
    const metrics = this.pageViewportMetrics(anchor.page)
    const screenRects = anchorToScreenRects(anchor, metrics)
    if (screenRects.length === 0) return null
    let minL = Infinity
    let minT = Infinity
    let maxR = -Infinity
    let maxB = -Infinity
    for (const r of screenRects) {
      minL = Math.min(minL, r.left)
      minT = Math.min(minT, r.top)
      maxR = Math.max(maxR, r.left + r.width)
      maxB = Math.max(maxB, r.top + r.height)
    }
    return {
      left: slotRect.left + minL,
      top: slotRect.top + minT,
      right: slotRect.left + maxR,
      bottom: slotRect.top + maxB,
    }
  }

  private positionFloatingBox(
    box: HTMLElement,
    targetViewportRect: RectLike | null,
    preferAbove: boolean,
  ): void {
    if (!this.rootEl) return
    const rootRect = this.rootEl.getBoundingClientRect()
    const rootW = rootRect.width || this.rootEl.clientWidth || 600
    const rootH = rootRect.height || this.rootEl.clientHeight || 400
    const rawBoxW = box.offsetWidth || 220
    const boxW = Math.min(rawBoxW, Math.max(0, rootW - 16))
    const boxH = box.offsetHeight || 36

    const relLeft = targetViewportRect ? targetViewportRect.left - rootRect.left : 24
    const relRight = targetViewportRect ? targetViewportRect.right - rootRect.left : 24
    const relTop = targetViewportRect ? targetViewportRect.top - rootRect.top : 24
    const relBottom = targetViewportRect ? targetViewportRect.bottom - rootRect.top : 44

    const centerX = (relLeft + relRight) * 0.5 - boxW * 0.5
    const left = Math.max(8, Math.min(Math.max(8, rootW - boxW - 8), Math.round(centerX)))

    let top: number
    if (preferAbove) {
      const above = relTop - boxH - 8
      top = above >= 8 ? above : relBottom + 8
    } else {
      const below = relBottom + 8
      top = below + boxH <= rootH - 8 ? below : relTop - boxH - 8
    }
    top = Math.max(8, Math.min(Math.max(8, rootH - boxH - 8), Math.round(top)))

    box.style.left = `${left}px`
    box.style.top = `${top}px`
  }

  private repositionAnnotationPopover(): void {
    const draft = this.popoverDraft
    if (!this.popoverEl || !draft) return
    let targetRect: RectLike | null = null
    if (draft.mode === 'create') {
      targetRect = this.anchorViewportRect(draft.anchor)
    } else {
      const ann = this.annotationsList.find((a) => a.id === draft.annotationId)
      if (!ann) return
      targetRect = this.unlocatedIds.has(ann.id) ? null : this.anchorViewportRect(ann.anchorJson)
    }
    this.positionFloatingBox(this.popoverEl, targetRect, false)
  }

  private ensureOverlayLocaleSub(): void {
    if (this.unsubOverlayLocale) return
    this.unsubOverlayLocale = onLocaleChange(() => {
      if (this.popoverDraft) {
        const currentText =
          this.popoverEl?.querySelector<HTMLTextAreaElement>('.wb-pdf-annot-textarea')?.value
        this.openAnnotationPopover(this.popoverDraft, currentText)
      }
    })
  }

  private showSelectionToolbar(anchor: AnnotationAnchorV1, excerptText = anchor.quote.exact): void {
    if (!this.rootEl) return
    this.hideSelectionToolbar()
    this.ensureOverlayLocaleSub()

    const bar = document.createElement('div')
    bar.className = 'wb-pdf-selbar'
    bar.addEventListener('mousedown', (e) => {
      // Prevent clearing browser selection before button click fires.
      e.preventDefault()
    })

    for (const color of ANNOTATION_COLORS) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'wb-pdf-swatch'
      btn.dataset.color = color
      btn.title = t(colorLabelKey(color))
      btn.setAttribute('aria-label', t(colorLabelKey(color)))
      btn.addEventListener('click', () => {
        window.getSelection?.()?.removeAllRanges()
        this.hideSelectionToolbar()
        void this.createAnnotation(anchor, 'highlight', color, '')
      })
      bar.appendChild(btn)
    }

    const sep = document.createElement('span')
    sep.className = 'wb-pdf-selbar-sep'
    bar.appendChild(sep)

    const noteBtn = document.createElement('button')
    noteBtn.type = 'button'
    noteBtn.className = 'wb-pdf-selbtn'
    noteBtn.dataset.action = 'add-note'
    noteBtn.title = t('pdf.annot.addNote')
    noteBtn.textContent = t('pdf.annot.addNoteShort')
    noteBtn.addEventListener('click', () => {
      window.getSelection?.()?.removeAllRanges()
      this.hideSelectionToolbar()
      this.openAnnotationPopover({ mode: 'create', anchor, color: 'yellow' })
    })
    bar.appendChild(noteBtn)

    const excerptBtn = document.createElement('button')
    excerptBtn.type = 'button'
    excerptBtn.className = 'wb-pdf-selbtn'
    excerptBtn.dataset.action = 'excerpt'
    excerptBtn.title = t('pdf.annot.excerptToMarkdown')
    excerptBtn.appendChild(document.createTextNode(t('pdf.annot.excerptShort')))
    excerptBtn.appendChild(createDomIcon('arrow-up-right', { size: 11 }))
    excerptBtn.addEventListener('click', () => {
      window.getSelection?.()?.removeAllRanges()
      this.hideSelectionToolbar()
      this.excerptSelectionToMarkdown(anchor, excerptText)
    })
    bar.appendChild(excerptBtn)

    this.rootEl.appendChild(bar)
    this.selBarEl = bar
    this.positionFloatingBox(bar, this.anchorViewportRect(anchor), true)
  }

  private excerptSelectionToMarkdown(anchor: AnnotationAnchorV1, excerptText: string): void {
    if (!this.filePath) return
    const targetPath = this.ctx.lastMarkdownCardPath?.()
    if (targetPath === undefined) {
      this.ctx.notify('warning', t('pdf.excerpt.noMarkdownCard'))
      return
    }
    const { markdown, usedAbsolutePath } = formatPdfExcerpt({
      text: excerptText,
      pdfPath: this.filePath,
      page: anchor.page,
      targetMarkdownPath: targetPath,
      linkLabel: (file, page) => t('pdf.excerpt.linkLabel', { file, page }),
      os: this.ctx.platform.os,
    })
    const inserted = this.ctx.insertIntoLastMarkdownCard?.(markdown) ?? false
    if (!inserted) {
      this.ctx.notify('warning', t('pdf.excerpt.noMarkdownCard'))
      return
    }
    if (usedAbsolutePath) {
      this.ctx.notify('info', t('pdf.excerpt.untitledNotice'))
    }
  }

  private hideSelectionToolbar(): void {
    this.selBarEl?.remove()
    this.selBarEl = null
  }

  private openAnnotationPopover(
    draft:
      | { mode: 'create'; anchor: AnnotationAnchorV1; color: AnnotationColor }
      | { mode: 'edit'; annotationId: string },
    draftTextOverride?: string,
  ): void {
    if (!this.rootEl) return
    this.closeAnnotationPopover()
    this.ensureOverlayLocaleSub()

    const existing =
      draft.mode === 'edit'
        ? (this.annotationsList.find((a) => a.id === draft.annotationId) ?? null)
        : null
    if (draft.mode === 'edit' && !existing) return

    this.popoverDraft = draft
    let currentColor: AnnotationColor = existing
      ? existing.color
      : (draft as { color: AnnotationColor }).color
    const anchor = existing ? existing.anchorJson : (draft as { anchor: AnnotationAnchorV1 }).anchor

    if (existing) {
      this.activeAnnotationId = existing.id
      this.renderPageHighlights(existing.anchorJson.page)
    }

    const pop = document.createElement('div')
    pop.className = 'wb-pdf-annot-popover'

    const head = document.createElement('div')
    head.className = 'wb-pdf-annot-pophead'

    const swatchEls: HTMLButtonElement[] = []
    const syncActiveSwatch = () => {
      for (const sw of swatchEls) {
        sw.classList.toggle('active', sw.dataset.color === currentColor)
      }
    }

    for (const color of ANNOTATION_COLORS) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'wb-pdf-swatch'
      btn.dataset.color = color
      btn.title = t(colorLabelKey(color))
      btn.setAttribute('aria-label', t(colorLabelKey(color)))
      btn.addEventListener('click', () => {
        currentColor = color
        if (draft.mode === 'create') {
          draft.color = color
        } else if (existing) {
          void this.updateAnnotation(existing.id, { color })
        }
        syncActiveSwatch()
      })
      swatchEls.push(btn)
      head.appendChild(btn)
    }
    syncActiveSwatch()

    const spacer = document.createElement('span')
    spacer.className = 'wb-pdf-annot-popspacer'
    head.appendChild(spacer)

    if (existing) {
      const delBtn = document.createElement('button')
      delBtn.type = 'button'
      delBtn.className = 'wb-pdf-annot-delete'
      delBtn.dataset.action = 'delete'
      delBtn.textContent = t('pdf.annot.delete')
      delBtn.addEventListener('click', () => {
        const id = existing.id
        this.closeAnnotationPopover()
        void this.deleteAnnotation(id)
      })
      head.appendChild(delBtn)
    }

    const textarea = document.createElement('textarea')
    textarea.className = 'wb-pdf-annot-textarea'
    textarea.placeholder = t('pdf.annot.notePlaceholder')
    textarea.value = draftTextOverride ?? (existing ? existing.note : '')

    const commitSave = () => {
      const note = textarea.value
      const nextKind: AnnotationKind = note.trim().length > 0 ? 'note' : 'highlight'
      this.closeAnnotationPopover()
      if (existing) {
        void this.updateAnnotation(existing.id, {
          color: currentColor,
          note,
          kind: nextKind,
        })
      } else {
        void this.createAnnotation(anchor, nextKind, currentColor, note)
      }
    }

    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        this.closeAnnotationPopover()
        this.focus()
      }
    })

    const actions = document.createElement('div')
    actions.className = 'wb-pdf-annot-popactions'

    const cancelBtn = document.createElement('button')
    cancelBtn.type = 'button'
    cancelBtn.className = 'wb-pdf-annot-btn'
    cancelBtn.dataset.action = 'cancel'
    cancelBtn.textContent = t('pdf.annot.cancel')
    cancelBtn.addEventListener('click', () => {
      this.closeAnnotationPopover()
    })

    const saveBtn = document.createElement('button')
    saveBtn.type = 'button'
    saveBtn.className = 'wb-pdf-annot-btn primary'
    saveBtn.dataset.action = 'save'
    saveBtn.textContent = t('pdf.annot.saveNote')
    saveBtn.addEventListener('click', commitSave)

    actions.append(cancelBtn, saveBtn)
    if (existing && this.unlocatedIds.has(existing.id)) {
      const badge = document.createElement('span')
      badge.className = 'wb-annots-unlocated'
      badge.title = t('annotations.unlocatedTip')
      badge.textContent = t('annotations.unlocated')
      pop.append(head, badge, textarea, actions)
    } else {
      pop.append(head, textarea, actions)
    }
    this.rootEl.appendChild(pop)
    this.popoverEl = pop
    this.popoverCommitSave = commitSave

    const targetRect =
      existing && this.unlocatedIds.has(existing.id) ? null : this.anchorViewportRect(anchor)
    this.positionFloatingBox(pop, targetRect, false)
    textarea.focus()
  }

  /**
   * Synchronously commits the currently open annotation popover (if any),
   * returns focus to the card, and triggers the asynchronous metadata write.
   * Invoked by the `pdf.annotationSave` command (ADR 0002).
   */
  saveAnnotationPopover(): boolean {
    if (this.disposed || !this.popoverEl || !this.popoverDraft || !this.popoverCommitSave) {
      return false
    }
    const commit = this.popoverCommitSave
    commit()
    this.focus()
    return true
  }

  private closeAnnotationPopover(): void {
    const prevActive = this.activeAnnotationId
    this.activeAnnotationId = null
    this.popoverDraft = null
    this.popoverCommitSave = null
    this.popoverEl?.remove()
    this.popoverEl = null
    if (prevActive) {
      const ann = this.annotationsList.find((a) => a.id === prevActive)
      if (ann) this.renderPageHighlights(ann.anchorJson.page)
    }
  }

  private dismissOverlays(): void {
    this.hideSelectionToolbar()
    this.closeAnnotationPopover()
  }

  private async ensureDocumentId(): Promise<string | null> {
    if (this.docId) return this.docId
    if (!this.filePath) return null
    try {
      const ref = await this.ctx.platform.metadataResolveDocument(this.filePath, 'pdf')
      const early = this.earlyMetaUpdates.get(ref.id) ?? null
      this.earlyMetaUpdates.clear()
      const resolvedId = early ? early.id : ref.id
      if (!this.disposed) {
        this.docId = resolvedId
        if (ref.possiblyOutdated || early?.possiblyOutdated) this.pendingRelocation = true
      }
      return resolvedId
    } catch {
      return null
    }
  }

  private enqueueAnnotationWrite<T>(task: () => Promise<T>): Promise<T> {
    const run = this.annotationWriteQueue.then(task, task)
    this.annotationWriteQueue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  async createAnnotation(
    anchor: AnnotationAnchorV1,
    kind: AnnotationKind,
    color: AnnotationColor,
    note: string,
  ): Promise<AnnotationRecord | null> {
    return this.enqueueAnnotationWrite(async () => {
      const documentId = await this.ensureDocumentId()
      if (!documentId) return null
      try {
        const saved = await this.ctx.platform.metadataAnnotationUpsert({
          documentId,
          kind,
          color,
          pageIndex: anchor.page - 1,
          anchorJson: anchor,
          note,
          unlocated: false,
        })
        this.annotationsList = sortAnnotations([
          ...this.annotationsList.filter((a) => a.id !== saved.id),
          saved,
        ])
        this.unlocatedIds.delete(saved.id)
        if (!this.disposed) {
          this.renderPageHighlights(saved.anchorJson.page)
          this.emit('annotations')
        }
        return saved
      } catch (err) {
        if (!this.disposed) {
          this.ctx.notify(
            'error',
            t('pdf.annot.saveFailed', { error: err instanceof Error ? err.message : String(err) }),
          )
        }
        return null
      }
    })
  }

  async updateAnnotation(
    id: string,
    patch: Partial<{ color: AnnotationColor; note: string; kind: AnnotationKind }>,
  ): Promise<AnnotationRecord | null> {
    return this.enqueueAnnotationWrite(async () => {
      const current = this.annotationsList.find((a) => a.id === id)
      if (!current || !this.docId) return null
      const nextColor = patch.color ?? current.color
      const nextNote = patch.note ?? current.note
      const nextKind = patch.kind ?? current.kind
      try {
        const saved = await this.ctx.platform.metadataAnnotationUpsert({
          id: current.id,
          documentId: this.docId,
          kind: nextKind,
          color: nextColor,
          pageIndex: current.anchorJson.page - 1,
          anchorJson: current.anchorJson,
          note: nextNote,
        })
        this.annotationsList = sortAnnotations(
          this.annotationsList.map((a) => (a.id === saved.id ? saved : a)),
        )
        if (saved.unlocated) this.unlocatedIds.add(saved.id)
        else this.unlocatedIds.delete(saved.id)
        if (!this.disposed) {
          this.renderPageHighlights(saved.anchorJson.page)
          this.emit('annotations')
        }
        return saved
      } catch (err) {
        if (!this.disposed) {
          this.ctx.notify(
            'error',
            t('pdf.annot.saveFailed', { error: err instanceof Error ? err.message : String(err) }),
          )
        }
        return null
      }
    })
  }

  async deleteAnnotation(id: string): Promise<boolean> {
    return this.enqueueAnnotationWrite(async () => {
      const current = this.annotationsList.find((a) => a.id === id)
      if (!current) return false
      try {
        await this.ctx.platform.metadataAnnotationDelete(id)
        this.annotationsList = this.annotationsList.filter((a) => a.id !== id)
        this.unlocatedIds.delete(id)
        if (!this.disposed) {
          if (this.activeAnnotationId === id) this.closeAnnotationPopover()
          this.renderPageHighlights(current.anchorJson.page)
          this.emit('annotations')
        }
        return true
      } catch (err) {
        if (!this.disposed) {
          this.ctx.notify(
            'error',
            t('pdf.annot.deleteFailed', {
              error: err instanceof Error ? err.message : String(err),
            }),
          )
        }
        return false
      }
    })
  }

  private async runRelocationIfNeeded(gen: number): Promise<void> {
    if (
      this.relocationRunning ||
      !this.pendingRelocation ||
      !this.doc ||
      !this.docId ||
      this.disposed ||
      this.suspended
    ) {
      return
    }
    const doc = this.doc
    const docId = this.docId
    // Wait until annotations for this document have actually finished loading;
    // never clear `pendingRelocation` while the list is merely unloaded.
    if (this.annotationsLoadedForDocId !== docId) {
      return
    }
    if (this.annotationsList.length === 0) {
      this.pendingRelocation = false
      return
    }

    this.relocationRunning = true
    this.pendingRelocation = false

    try {
      const snapshot = [...this.annotationsList]

      // Collect every candidate page (original page ± 1) across all annotations.
      const neededPages = new Set<number>()
      for (const ann of snapshot) {
        const p = ann.anchorJson.page
        for (const cand of [p, p - 1, p + 1]) {
          if (cand >= 1 && cand <= this.numPages) neededPages.add(cand)
        }
      }

      const pageTextMap = new Map<number, PdfTextItem[]>()
      for (const pageNum of neededPages) {
        if (gen !== this.loadGen || this.disposed || this.suspended) return
        const rendered = this.rendered.get(pageNum)
        if (rendered?.pageProxy?.getTextItems) {
          try {
            pageTextMap.set(pageNum, await rendered.pageProxy.getTextItems())
            continue
          } catch {
            /* fall back to fresh getPage */
          }
        }
        try {
          const page = await doc.getPage(pageNum)
          if (gen !== this.loadGen || this.disposed || this.suspended) {
            page.cleanup()
            return
          }
          if (page.getTextItems) {
            pageTextMap.set(pageNum, await page.getTextItems())
          }
          if (this.rendered.get(pageNum)?.pageProxy !== page) {
            page.cleanup()
          }
        } catch {
          /* skip unreadable page */
        }
      }

      if (gen !== this.loadGen || this.disposed || this.suspended || this.docId !== docId) return

      const computed = snapshot.map((snap) => ({
        snap,
        result: relocateAnnotationInPages(snap.anchorJson, pageTextMap, this.numPages),
      }))

      for (const { snap, result } of computed) {
        if (gen !== this.loadGen || this.disposed || this.suspended || this.docId !== docId) return
        await this.enqueueAnnotationWrite(async () => {
          if (gen !== this.loadGen || this.disposed || this.suspended || this.docId !== docId) {
            return
          }
          // Read the live record inside the serialized write queue: skip if
          // deleted concurrently or if another write already changed the anchor;
          // merge live user edits (color/note/kind) with the relocation outcome.
          const live = this.annotationsList.find((a) => a.id === snap.id)
          if (!live || !anchorsEqual(live.anchorJson, snap.anchorJson)) {
            return
          }
          if (result.status === 'relocated') {
            const nextAnchor: AnnotationAnchorV1 = {
              ...live.anchorJson,
              page: result.page,
              rects: result.rects,
            }
            let updated: AnnotationRecord
            try {
              updated = await this.ctx.platform.metadataAnnotationUpsert({
                id: live.id,
                documentId: docId,
                kind: live.kind,
                color: live.color,
                pageIndex: result.page - 1,
                anchorJson: nextAnchor,
                note: live.note,
                unlocated: false,
              })
            } catch {
              updated = {
                ...live,
                pageIndex: result.page - 1,
                anchorJson: nextAnchor,
                unlocated: false,
              }
            }
            if (gen !== this.loadGen || this.disposed || this.docId !== docId) return
            this.unlocatedIds.delete(updated.id)
            this.annotationsList = sortAnnotations(
              this.annotationsList.map((a) => (a.id === updated.id ? updated : a)),
            )
          } else {
            let updated: AnnotationRecord
            try {
              updated = await this.ctx.platform.metadataAnnotationUpsert({
                id: live.id,
                documentId: docId,
                kind: live.kind,
                color: live.color,
                pageIndex: live.anchorJson.page - 1,
                anchorJson: live.anchorJson,
                note: live.note,
                unlocated: true,
              })
            } catch {
              updated = {
                ...live,
                unlocated: true,
              }
            }
            if (gen !== this.loadGen || this.disposed || this.docId !== docId) return
            this.unlocatedIds.add(updated.id)
            this.annotationsList = sortAnnotations(
              this.annotationsList.map((a) => (a.id === updated.id ? updated : a)),
            )
          }
        })
      }

      if (gen !== this.loadGen || this.disposed || this.suspended || this.docId !== docId) return
      this.renderAllVisibleHighlights()
      this.emit('annotations')
    } finally {
      this.relocationRunning = false
    }
  }
}

export function isPdfCard(card: CardInstance | null | undefined): card is PdfCard {
  return card instanceof PdfCard
}
