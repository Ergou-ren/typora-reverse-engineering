// PDF reader card (ADR 0004, ADR 0005, ADR 0009): continuous scroll,
// visible ± 1 page virtualization, DPR-aware canvas rendering, selectable
// TextLayer with NFKC copy normalization, zoom modes, PDF outline, shelf
// suspend/resume, canvas snapshot, and debounced reading_state persistence.
import { t, onLocaleChange } from '../../i18n'
import type {
  CardContext,
  CardEvent,
  CardInput,
  CardInstance,
  CardLocation,
  StructureNode,
  SuspendedState,
} from '../../shell/types'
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

interface RenderedPage {
  pageNum: number
  scale: number
  dpr: number
  canvas: HTMLCanvasElement
  textLayer: HTMLDivElement
  pageProxy: PdfPageLike | null
  renderTask: PdfCancelableTask | null
  textTask: PdfCancelableTask | null
}

export interface PdfCardDeps {
  loadPdf?: PdfLoader
  persistDebounceMs?: number
  getDevicePixelRatio?: () => number
  createBitmap?: (canvas: HTMLCanvasElement) => Promise<ImageBitmap | null>
}

export class PdfCard implements CardInstance {
  readonly kind = 'pdf'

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

  constructor(ctx: CardContext, input: CardInput, deps: PdfCardDeps = {}) {
    this.ctx = ctx
    this.deps = deps
    this.filePath = input.path
    this.setupDom()
    this.subscribeMetadataUpdates()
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

  title(): string {
    return this.filePath ? baseName(this.filePath) : t('card.untitled')
  }

  dirty(): boolean {
    return false
  }

  structure(): StructureNode[] {
    return this.outline
  }

  locate(location: CardLocation): void {
    if (location.page === undefined || this.numPages <= 0) return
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
    this.suspended = true
    this.loadGen++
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
  }

  dispose(): void {
    if (this.disposed) return
    this.flushSync()
    this.disposed = true
    this.loadGen++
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
    zoomOutBtn.className = 'wb-modebtn'
    zoomOutBtn.textContent = '−'
    zoomOutBtn.addEventListener('click', () => this.zoomOut())

    const zoomPct = document.createElement('span')
    zoomPct.className = 'wb-pdf-zoompct'

    const zoomInBtn = document.createElement('button')
    zoomInBtn.type = 'button'
    zoomInBtn.className = 'wb-modebtn'
    zoomInBtn.textContent = '+'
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
      zoomInBtn.title = t('pdf.zoomIn')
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
    this.notifyUi()
    this.schedulePersistReadingState()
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
      if (ev.previousId === this.docId || ev.path === this.filePath) {
        const changed = this.docId !== ev.id
        this.docId = ev.id
        if (changed && !this.userNavigated && this.doc) {
          void this.ctx.platform
            .metadataReadingStateGet(ev.id)
            .then((raw) => {
              if (this.disposed || this.suspended || this.userNavigated) return
              const parsed = parseReadingState(raw)
              if (parsed) this.applyRestoredState(parsed)
            })
            .catch(() => {})
        }
      }
    })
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

  private async resolveMetadataAndReadingState(): Promise<PdfReadingState | null> {
    if (!this.filePath) return null
    try {
      const ref = await this.ctx.platform.metadataResolveDocument(this.filePath, 'pdf')
      if (this.disposed) return null
      this.docId = ref.id
      const raw = await this.ctx.platform.metadataReadingStateGet(ref.id)
      return parseReadingState(raw)
    } catch {
      return null
    }
  }

  private async openDocument(resumeState: PdfReadingState | null): Promise<void> {
    const gen = ++this.loadGen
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
    const statePromise = resumeState
      ? Promise.resolve(resumeState)
      : this.resolveMetadataAndReadingState()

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

    this.doc = loadedDoc
    this.numPages = loadedDoc.numPages

    // Fetch only page 1 to seed placeholder dimensions for all pages.
    let firstDim = DEFAULT_PAGE_DIM
    if (this.numPages > 0) {
      try {
        const p1 = await loadedDoc.getPage(1)
        if (gen !== this.loadGen || this.disposed || this.suspended) {
          p1.cleanup()
          return
        }
        const vp = p1.getViewport(1)
        if (vp.width > 0 && vp.height > 0) firstDim = { width: vp.width, height: vp.height }
        p1.cleanup()
      } catch {
        /* fall back to default letter dimensions */
      }
    }

    this.pageDims = Array.from({ length: this.numPages }, () => ({ ...firstDim }))
    this.buildSlots()
    this.loading = false
    this.clearStatusState()

    if (restored) {
      this.applyRestoredState(restored)
    } else {
      this.recomputeLayout(false)
      this.updateVisiblePages()
      this.notifyUi()
    }
    this.initialStateReady = true
    this.pendingResumeState = null

    // Load PDF outline in the background so it never delays first page paint.
    void this.loadOutline(loadedDoc, gen)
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
    this.currentPage = clamped
    this.setScrollTop(y)
    this.updateVisiblePages()
    this.notifyUi()
    this.schedulePersistReadingState()
  }

  private applyRestoredState(state: PdfReadingState): void {
    this.zoomMode = state.zoom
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
    const textLayer = document.createElement('div')
    textLayer.className = 'textLayer'

    slot.style.setProperty('--total-scale-factor', String(scale))
    slot.style.setProperty('--scale-round-x', '1px')
    slot.style.setProperty('--scale-round-y', '1px')
    slot.replaceChildren(canvas, textLayer)

    const entry: RenderedPage = {
      pageNum,
      scale,
      dpr,
      canvas,
      textLayer,
      pageProxy: null,
      renderTask: null,
      textTask: null,
    }
    this.rendered.set(pageNum, entry)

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
}

export function isPdfCard(card: CardInstance | null | undefined): card is PdfCard {
  return card instanceof PdfCard
}
