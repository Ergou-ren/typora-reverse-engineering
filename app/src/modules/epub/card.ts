// EPUB reader card (ADR 0004 §2.3–2.4, ADR 0005, ADR 0016, Issue #149).
//
// Owns its DOM host: chapter viewport with ±1 iframe virtualization window,
// in-card find panel, bottom bar controls, theme sync, metadata reading_state
// persistence, and shelf hibernation. Designed with clean chapter-ready hooks
// so Task 3 (#150) can layer CFI/quote highlights and annotations without
// rewriting the reader shell.
import type {
  CardAnnotationItem,
  CardContext,
  CardEvent,
  CardFindCapability,
  CardInput,
  CardInstance,
  CardLocation,
  StructureNode,
  SuspendedState,
} from '../../shell/types'
import type {
  AnnotationAnchorV2,
  AnnotationColor,
  AnnotationRecord,
  EpubBookMeta,
  EpubTocItem,
} from '../../platform/types'
import { onLocaleChange, t, type Key } from '../../i18n'
import { createDomIcon } from '../../ui/domIcons'
import {
  EPUB_PAPER_TONES,
  getSettings,
  setSettings,
  subscribeSettings,
  type EpubPaperTone,
} from '../../settings/store'
import { createPdfFindPanel, type PdfFindPanel, type PdfFindPanelState } from '../pdf/findPanel'
import { stepMatchIndex } from '../pdf/documentFind'
import { sanitizeEpubChapter, type SanitizedEpubChapter } from './sanitize'
import {
  mountEpubSandboxFrame,
  readCurrentPicaThemeVars,
  type EpubLinkClick,
  type EpubSandboxFrameHandle,
  type EpubThemeVars,
} from './sandboxFrame'
import {
  clearFindHighlightsInDocument,
  extractChapterPlainText,
  findMatchesInChapterText,
  highlightFindMatchesInDocument,
  type EpubFindMatch,
} from './documentFind'
import { EPUB_HIGHLIGHT_ATTR, parseEpubCfi, rangeFromEpubCfi } from './cfi'
import { formatEpubExcerpt } from './excerpt'
import {
  applyEpubHighlight,
  buildEpubAnnotationAnchor,
  clearEpubHighlights,
  flashEpubHighlight,
  isEpubAnchorV2,
  relocateEpubAnnotationAcrossChapters,
  resolveEpubAnnotationInChapter,
  updateEpubHighlightColor,
  type EpubChapterSnapshot,
} from './annotations'
import { EpubAnnotationOverlay, iframeRectToHostRect, syncEpubHighlightTheme } from './annotationUi'

export const EPUB_MIN_FONT_SCALE = 0.8
export const EPUB_MAX_FONT_SCALE = 1.8
export const EPUB_FONT_SCALE_STEP = 0.1
export const EPUB_DEFAULT_FONT_SCALE = 1.0
const EPUB_BASE_FONT_PX = 16
const WINDOW_RADIUS = 1
const READING_STATE_DEBOUNCE_MS = 350

export interface EpubReadingState {
  v: 1
  spineIndex: number
  cfi: string | null
  scrollFraction: number
  fontScale: number
}

export interface EpubCardDeps {
  /** Pre-opened metadata passed by `epubModuleDefinition` during session restore. */
  preloadedMeta?: EpubBookMeta
}

interface MountedChapter {
  spineIndex: number
  slotEl: HTMLDivElement
  handle: EpubSandboxFrameHandle
  doc: Document | null
  cleanupAnnotations: (() => void) | null
}

type ChapterReadyListener = (spineIndex: number, doc: Document, iframe: HTMLIFrameElement) => void

export function clampEpubFontScale(raw: number): number {
  if (!Number.isFinite(raw)) return EPUB_DEFAULT_FONT_SCALE
  const clamped = Math.min(EPUB_MAX_FONT_SCALE, Math.max(EPUB_MIN_FONT_SCALE, raw))
  return Math.round(clamped * 100) / 100
}

function parseReadingState(raw: unknown): Partial<EpubReadingState> | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const out: Partial<EpubReadingState> = {}
  if (typeof r.spineIndex === 'number' && Number.isInteger(r.spineIndex) && r.spineIndex >= 0) {
    out.spineIndex = r.spineIndex
  }
  if (typeof r.cfi === 'string' || r.cfi === null) {
    out.cfi = r.cfi
  }
  if (typeof r.scrollFraction === 'number' && Number.isFinite(r.scrollFraction)) {
    out.scrollFraction = Math.min(1, Math.max(0, r.scrollFraction))
  }
  if (typeof r.fontScale === 'number' && Number.isFinite(r.fontScale)) {
    out.fontScale = clampEpubFontScale(r.fontScale)
  }
  return out
}

function fileBaseName(path: string | null): string {
  if (!path) return 'EPUB'
  return path.split(/[\\/]/).pop() ?? path
}

function tocToStructure(items: readonly EpubTocItem[]): StructureNode[] {
  return items.map((item) => {
    const node: StructureNode = {
      title: item.title,
      spineIndex: item.spineIndex ?? undefined,
      fragment: item.fragment ?? undefined,
    }
    if (item.children.length > 0) {
      node.children = tocToStructure(item.children)
    }
    return node
  })
}

function classifyEpubError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err ?? '')
  if (/drm|encrypted/i.test(msg)) return t('epub.errorDrm')
  if (/not found|no such file|access denied|not granted/i.test(msg)) return t('epub.errorMissing')
  if (/invalid epub|invalid opf|container\.xml|archive/i.test(msg)) return t('epub.errorCorrupt')
  if (/browser fallback/i.test(msg)) return t('epub.errorUnsupported')
  return t('epub.errorGeneric', { error: msg || 'unknown' })
}

export class EpubCard implements CardInstance {
  readonly kind = 'epub' as const

  private readonly ctx: CardContext
  private readonly filePath: string | null
  private readonly preloadedMeta: EpubBookMeta | null

  private root: HTMLDivElement | null = null
  private stageEl: HTMLDivElement | null = null
  private statusEl: HTMLDivElement | null = null

  private meta: EpubBookMeta | null = null
  private documentId: string | null = null
  private possiblyOutdated = false
  private annotationRecords: AnnotationRecord<AnnotationAnchorV2>[] = []
  private readonly relocatingIds = new Set<string>()
  private overlay: EpubAnnotationOverlay | null = null
  private unsubMetaUpdate: (() => void) | null = null
  private unsubSettings: (() => void) | null = null
  private themeObserver: MutationObserver | null = null

  private spineIndex = 0
  private cfi: string | null = null
  private scrollFraction = 0
  private fontScale = EPUB_DEFAULT_FONT_SCALE
  private pendingFragment: string | null = null
  private pendingScrollFraction: number | null = null
  private pendingCfi: string | null = null
  private lastJumpedCfi: { spineIndex: number; cfi: string; at: number } | null = null
  private pendingAnnotationId: string | null = null
  private pendingLocation: CardLocation | null = null

  private mountedChapters = new Map<number, MountedChapter>()
  private sanitizedCache = new Map<number, SanitizedEpubChapter>()
  private plainTextCache = new Map<number, string>()
  private windowGen = 0
  private loadStarted = false
  private loaded = false
  private suspended = false
  private disposed = false

  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private pendingSaveState: EpubReadingState | null = null

  private findPanel: PdfFindPanel | null = null
  private findState: PdfFindPanelState = { query: '', caseSensitive: false, wholeWord: false }
  private findMatches: EpubFindMatch[] = []
  private findActiveIndex = -1
  private findGen = 0

  private readonly listeners = new Set<(event: CardEvent) => void>()
  private readonly uiListeners = new Set<() => void>()
  private readonly chapterReadyListeners = new Set<ChapterReadyListener>()

  readonly find: CardFindCapability = {
    open: () => this.openFind(),
    next: () => this.stepFind(1),
    previous: () => this.stepFind(-1),
  }

  constructor(ctx: CardContext, input: CardInput, deps: EpubCardDeps = {}) {
    this.ctx = ctx
    this.filePath = input.path
    this.preloadedMeta = deps.preloadedMeta ?? null
  }

  path(): string | null {
    return this.filePath
  }

  title(): string {
    return this.meta?.title || fileBaseName(this.filePath)
  }

  dirty(): boolean {
    return false
  }

  /** Exposed for Task 3 (#150) annotation/highlight integration. */
  getDocumentId(): string | null {
    return this.documentId
  }

  /** Exposed for Task 3 (#150) & tests. */
  getBookMeta(): EpubBookMeta | null {
    return this.meta
  }

  /** Exposed for OutlinePanel / Task 3 / tests. */
  getCurrentSpineIndex(): number {
    return this.spineIndex
  }

  /** Exposed for tests & bottom bar. */
  getFontScale(): number {
    return this.fontScale
  }

  /** Exposed for Task 3 (#150): active chapter iframe + contentDocument if mounted. */
  getActiveChapter(): { spineIndex: number; doc: Document; iframe: HTMLIFrameElement } | null {
    const ch = this.mountedChapters.get(this.spineIndex)
    if (!ch?.doc) return null
    return { spineIndex: ch.spineIndex, doc: ch.doc, iframe: ch.handle.iframe }
  }

  /** Exposed for Task 3 (#150): notified whenever a chapter iframe finishes loading. */
  onChapterReady(listener: ChapterReadyListener): () => void {
    this.chapterReadyListeners.add(listener)
    return () => this.chapterReadyListeners.delete(listener)
  }

  /** Exposed for tests: returns currently mounted spine indices in the ±1 window. */
  mountedSpineIndices(): number[] {
    return Array.from(this.mountedChapters.keys()).sort((a, b) => a - b)
  }

  /** Exposed for Task 3 (#150) & tests. */
  getAnnotationRecords(): readonly AnnotationRecord<AnnotationAnchorV2>[] {
    return this.annotationRecords
  }

  annotations(): CardAnnotationItem[] {
    return this.annotationRecords.map((a) => ({
      id: a.id,
      kind: a.kind,
      color: a.color,
      page: a.anchorJson.spineIndex + 1,
      spineIndex: a.anchorJson.spineIndex,
      chapterTitle:
        a.anchorJson.chapterTitle || this.meta?.spine[a.anchorJson.spineIndex]?.title || '',
      cfi: a.anchorJson.cfi,
      quote: a.anchorJson.quote.exact,
      note: a.note,
      unlocated: a.unlocated,
    }))
  }

  structure(): StructureNode[] {
    if (!this.meta) return []
    if (this.meta.toc.length > 0) {
      return tocToStructure(this.meta.toc)
    }
    return this.meta.spine.map((s) => ({
      title: s.title || t('epub.chapterFallback', { n: s.spineIndex + 1 }),
      spineIndex: s.spineIndex,
    }))
  }

  mount(container: HTMLElement): void {
    if (this.disposed) return
    if (!this.root) {
      const root = document.createElement('div')
      root.className = 'wb-epub-root'
      root.tabIndex = -1
      root.dataset.epubTone = getSettings()['epub.paperTone']

      const stage = document.createElement('div')
      stage.className = 'wb-epub-stage'

      const status = document.createElement('div')
      status.className = 'wb-epub-status'
      status.textContent = t('epub.loading')

      root.append(status, stage)
      this.root = root
      this.stageEl = stage
      this.statusEl = status
      this.overlay = new EpubAnnotationOverlay(root, {
        onCreateHighlight: (anchor, color) => this.createAnnotation(anchor, color, ''),
        onCreateNote: (anchor, color, note) => this.createAnnotation(anchor, color, note),
        onUpdateAnnotation: (record, patch) => this.updateAnnotation(record, patch),
        onDeleteAnnotation: (record) => this.deleteAnnotation(record),
        onExcerpt: (anchor) => this.excerptSelectionToMarkdown(anchor),
      })
      root.addEventListener('mousedown', (e) => {
        if (!this.overlay?.containsTarget(e.target as Node | null)) {
          this.overlay?.hideAll()
        }
      })
    }

    if (this.root.parentElement !== container) {
      container.appendChild(this.root)
    }

    this.attachThemeWatchers()

    if (this.suspended) {
      this.suspended = false
      if (this.loaded && this.meta) {
        this.hideStatus()
        if (this.pendingLocation) {
          const loc = this.pendingLocation
          this.pendingLocation = null
          this.locate(loc)
        } else {
          this.syncChapterWindow()
        }
      }
      return
    }

    if (!this.loadStarted) {
      this.loadStarted = true
      void this.loadBook()
    } else if (this.loaded && this.meta) {
      this.hideStatus()
      if (this.pendingLocation) {
        const loc = this.pendingLocation
        this.pendingLocation = null
        this.locate(loc)
      } else {
        this.syncChapterWindow()
      }
    }
  }

  unmount(): void {
    this.root?.remove()
  }

  focus(): void {
    this.root?.focus({ preventScroll: true })
  }

  zoomIn(): void {
    this.setFontScale(this.fontScale + EPUB_FONT_SCALE_STEP)
  }

  zoomOut(): void {
    this.setFontScale(this.fontScale - EPUB_FONT_SCALE_STEP)
  }

  zoomReset(): void {
    this.setFontScale(EPUB_DEFAULT_FONT_SCALE)
  }

  setFontScale(scale: number): void {
    const next = clampEpubFontScale(scale)
    if (next === this.fontScale) return
    this.fontScale = next
    this.applyThemeToMountedChapters()
    this.scheduleReadingStateSave()
    this.emitUi()
  }

  prevChapter(): boolean {
    if (!this.meta || this.spineIndex <= 0) return false
    this.goToChapter(this.spineIndex - 1)
    return true
  }

  nextChapter(): boolean {
    if (!this.meta || this.spineIndex >= this.meta.spine.length - 1) return false
    this.goToChapter(this.spineIndex + 1)
    return true
  }

  goToChapter(
    targetIndex: number,
    opts?: { fragment?: string | null; scrollFraction?: number | null; cfi?: string | null },
  ): void {
    if (!this.meta || this.meta.spine.length === 0) return
    const clamped = Math.min(this.meta.spine.length - 1, Math.max(0, Math.floor(targetIndex)))
    const sameChapter = clamped === this.spineIndex
    this.overlay?.hideAll()
    this.spineIndex = clamped
    this.cfi = opts?.cfi ?? null
    this.lastJumpedCfi = null
    this.pendingFragment = opts?.fragment ?? null
    this.pendingCfi = opts?.cfi ?? null
    this.pendingScrollFraction = opts?.scrollFraction ?? (sameChapter ? null : 0)
    if (opts?.scrollFraction !== undefined && opts?.scrollFraction !== null) {
      this.scrollFraction = Math.min(1, Math.max(0, opts.scrollFraction))
    } else if (!sameChapter) {
      this.scrollFraction = 0
    }

    const existingActive = this.mountedChapters.get(clamped)
    if (!sameChapter || !existingActive || !existingActive.slotEl.classList.contains('is-active')) {
      this.syncChapterWindow()
    }
    const active = this.mountedChapters.get(clamped)
    if (active?.doc) {
      if (this.pendingFragment) {
        active.handle.scrollToFragment(this.pendingFragment)
        this.pendingFragment = null
      } else if (this.pendingCfi && !this.pendingAnnotationId) {
        const cfi = this.pendingCfi
        const jumped = this.scrollToCfiInDoc(active.doc, cfi, true)
        if (jumped) {
          this.lastJumpedCfi = { spineIndex: clamped, cfi, at: Date.now() }
        } else {
          active.handle.setScrollFraction(0)
        }
        this.pendingCfi = null
      } else if (this.pendingScrollFraction !== null) {
        active.handle.setScrollFraction(this.pendingScrollFraction)
        this.pendingScrollFraction = null
      }
      this.refreshActiveChapterFindHighlights()
    }

    this.scheduleReadingStateSave()
    this.emit({ type: 'structure' })
    this.emitUi()
  }

  locate(location: CardLocation): void {
    if (!this.loaded || !this.meta) {
      this.pendingLocation = location
      return
    }
    const targetAnnot = location.annotationId
      ? this.annotationRecords.find((a) => a.id === location.annotationId)
      : undefined
    const cfiSpine =
      location.spineIndex === undefined && location.cfi
        ? (parseEpubCfi(location.cfi)?.spineIndex ?? undefined)
        : undefined
    const targetSpine =
      targetAnnot !== undefined
        ? targetAnnot.anchorJson.spineIndex
        : location.spineIndex !== undefined
          ? location.spineIndex
          : cfiSpine !== undefined
            ? cfiSpine
            : location.page !== undefined
              ? Math.max(0, location.page - 1)
              : this.spineIndex

    this.pendingAnnotationId = location.annotationId ?? null
    this.goToChapter(targetSpine, {
      fragment: location.fragment ?? null,
      scrollFraction: location.fraction ?? null,
      cfi: targetAnnot?.anchorJson.cfi ?? location.cfi ?? null,
    })

    if (location.annotationId) {
      const active = this.mountedChapters.get(this.spineIndex)
      if (active?.doc) {
        this.revealAnnotationInChapter(active.doc, active.handle.iframe, location.annotationId)
        this.pendingAnnotationId = null
        this.pendingCfi = null
      }
    }

    if (location.searchHighlight?.query) {
      this.findState = {
        query: location.searchHighlight.query,
        caseSensitive: Boolean(location.searchHighlight.caseSensitive),
        wholeWord: Boolean(location.searchHighlight.wholeWord),
      }
      this.openFind(true)
      void this.runFindQuery(this.findState, targetSpine)
    }
  }

  suspend(): SuspendedState {
    const state = this.snapshotReadingState()
    this.suspended = true
    this.windowGen++
    this.overlay?.hideAll()
    this.destroyAllMountedChapters()
    void this.flush()
    return state
  }

  resume(state: SuspendedState): void {
    const parsed = parseReadingState(state)
    if (parsed && !this.pendingLocation) {
      if (parsed.spineIndex !== undefined) this.spineIndex = parsed.spineIndex
      if (parsed.cfi !== undefined) this.cfi = parsed.cfi
      if (parsed.scrollFraction !== undefined) {
        this.scrollFraction = parsed.scrollFraction
        this.pendingScrollFraction = parsed.scrollFraction
      }
      if (parsed.fontScale !== undefined) this.fontScale = parsed.fontScale
    }
    this.suspended = false
    if (this.loaded && this.meta && this.root) {
      this.hideStatus()
      if (this.pendingLocation) {
        const loc = this.pendingLocation
        this.pendingLocation = null
        this.locate(loc)
      } else {
        this.syncChapterWindow()
      }
    }
    this.emitUi()
  }

  snapshot(): Promise<ImageBitmap | null> {
    // Returning null delegates to CardManager's native WKWebView.takeSnapshot
    // on macOS and unified BookOpen reader tile fallback elsewhere.
    return Promise.resolve(null)
  }

  async flush(): Promise<void> {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    const payload = this.pendingSaveState
    this.pendingSaveState = null
    if (!payload || !this.documentId) return
    try {
      await this.ctx.platform.metadataReadingStateSet(this.documentId, payload)
    } catch {
      // Metadata sidecar failure must never interrupt reading.
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.windowGen++
    this.findGen++
    void this.flush()
    this.detachThemeWatchers()
    this.unsubMetaUpdate?.()
    this.unsubMetaUpdate = null
    this.closeFind()
    this.overlay?.dispose()
    this.overlay = null
    this.destroyAllMountedChapters()
    this.sanitizedCache.clear()
    this.plainTextCache.clear()
    this.relocatingIds.clear()
    this.annotationRecords = []
    this.root?.remove()
    this.root = null
    this.stageEl = null
    this.statusEl = null
    this.listeners.clear()
    this.uiListeners.clear()
    this.chapterReadyListeners.clear()
  }

  onChange(listener: (event: CardEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  mountBottomBar(el: HTMLElement): () => void {
    const nav = document.createElement('div')
    nav.className = 'wb-epub-bar-nav'

    const prevBtn = document.createElement('button')
    prevBtn.type = 'button'
    prevBtn.className = 'wb-epub-bar-btn'
    prevBtn.title = t('epub.prevChapter')
    prevBtn.setAttribute('aria-label', t('epub.prevChapter'))
    prevBtn.appendChild(createDomIcon('chevron-left', { size: 13 }))
    prevBtn.addEventListener('click', () => this.prevChapter())

    const chapterLabel = document.createElement('span')
    chapterLabel.className = 'wb-epub-bar-chapter'

    const progressLabel = document.createElement('span')
    progressLabel.className = 'wb-epub-bar-progress'

    const nextBtn = document.createElement('button')
    nextBtn.type = 'button'
    nextBtn.className = 'wb-epub-bar-btn'
    nextBtn.title = t('epub.nextChapter')
    nextBtn.setAttribute('aria-label', t('epub.nextChapter'))
    nextBtn.appendChild(createDomIcon('chevron-right', { size: 13 }))
    nextBtn.addEventListener('click', () => this.nextChapter())

    nav.append(prevBtn, chapterLabel, progressLabel, nextBtn)

    const tones = document.createElement('div')
    tones.className = 'wb-epub-bar-tones'
    tones.setAttribute('role', 'radiogroup')

    const toneLabelKey = (tone: EpubPaperTone): Key => `epub.paperTone.${tone}`
    const selectTone = (tone: EpubPaperTone, focusBtn?: HTMLButtonElement) => {
      void setSettings({ 'epub.paperTone': tone })
      focusBtn?.focus()
    }
    const toneBtns: Array<{ tone: EpubPaperTone; btn: HTMLButtonElement }> = EPUB_PAPER_TONES.map(
      (tone, idx) => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'wb-epub-tone-dot'
        btn.dataset.tone = tone
        btn.setAttribute('role', 'radio')
        btn.addEventListener('click', () => selectTone(tone))
        btn.addEventListener('keydown', (e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
            e.preventDefault()
            const nextIdx = (idx + 1) % EPUB_PAPER_TONES.length
            selectTone(EPUB_PAPER_TONES[nextIdx], toneBtns[nextIdx]?.btn)
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
            e.preventDefault()
            const prevIdx = (idx - 1 + EPUB_PAPER_TONES.length) % EPUB_PAPER_TONES.length
            selectTone(EPUB_PAPER_TONES[prevIdx], toneBtns[prevIdx]?.btn)
          }
        })
        tones.appendChild(btn)
        return { tone, btn }
      },
    )

    const zoom = document.createElement('div')
    zoom.className = 'wb-epub-bar-zoom'

    const zoomOutBtn = document.createElement('button')
    zoomOutBtn.type = 'button'
    zoomOutBtn.className = 'wb-epub-bar-btn'
    zoomOutBtn.title = t('epub.zoomOut')
    zoomOutBtn.setAttribute('aria-label', t('epub.zoomOut'))
    zoomOutBtn.appendChild(createDomIcon('minus', { size: 13 }))
    zoomOutBtn.addEventListener('click', () => this.zoomOut())

    const zoomResetBtn = document.createElement('button')
    zoomResetBtn.type = 'button'
    zoomResetBtn.className = 'wb-epub-bar-pct'
    zoomResetBtn.title = t('epub.zoomReset')
    zoomResetBtn.addEventListener('click', () => this.zoomReset())

    const zoomInBtn = document.createElement('button')
    zoomInBtn.type = 'button'
    zoomInBtn.className = 'wb-epub-bar-btn'
    zoomInBtn.title = t('epub.zoomIn')
    zoomInBtn.setAttribute('aria-label', t('epub.zoomIn'))
    zoomInBtn.appendChild(createDomIcon('plus', { size: 13 }))
    zoomInBtn.addEventListener('click', () => this.zoomIn())

    zoom.append(zoomOutBtn, zoomResetBtn, zoomInBtn)

    el.replaceChildren(nav, tones, zoom)

    const syncTones = () => {
      const activeTone = getSettings()['epub.paperTone']
      tones.setAttribute('aria-label', t('epub.paperToneGroup'))
      for (const { tone, btn } of toneBtns) {
        const label = t(toneLabelKey(tone))
        const active = tone === activeTone
        btn.title = label
        btn.setAttribute('aria-label', label)
        btn.setAttribute('aria-checked', String(active))
        btn.tabIndex = active ? 0 : -1
      }
    }

    const sync = () => {
      const total = this.meta?.spine.length ?? 0
      const cur = total > 0 ? this.spineIndex + 1 : 0
      const spineItem = this.meta?.spine[this.spineIndex]
      const chapTitle = spineItem?.title || (total > 0 ? t('epub.chapterFallback', { n: cur }) : '')
      chapterLabel.textContent = chapTitle
      chapterLabel.title = chapTitle
      progressLabel.textContent = total > 0 ? `${cur} / ${total}` : ''
      prevBtn.disabled = total === 0 || this.spineIndex <= 0
      nextBtn.disabled = total === 0 || this.spineIndex >= total - 1
      zoomResetBtn.textContent = `${Math.round(this.fontScale * 100)}%`
      zoomOutBtn.disabled = this.fontScale <= EPUB_MIN_FONT_SCALE
      zoomInBtn.disabled = this.fontScale >= EPUB_MAX_FONT_SCALE
      syncTones()
    }
    sync()
    this.uiListeners.add(sync)
    const unsubToneSettings = subscribeSettings(syncTones)
    const unsubLocale = onLocaleChange(sync)
    return () => {
      this.uiListeners.delete(sync)
      unsubToneSettings()
      unsubLocale()
      el.replaceChildren()
    }
  }

  private emit(event: CardEvent): void {
    for (const fn of Array.from(this.listeners)) fn(event)
  }

  private emitUi(): void {
    for (const fn of Array.from(this.uiListeners)) fn()
  }

  private currentThemeVars(explicitTone?: EpubPaperTone): EpubThemeVars {
    const domTone = document.documentElement.dataset.epubTone
    const resolvedTone: EpubPaperTone =
      explicitTone ??
      (domTone === 'ivory' || domTone === 'warm' || domTone === 'sage'
        ? domTone
        : getSettings()['epub.paperTone'])
    return readCurrentPicaThemeVars(
      {
        fontSizePx: Math.round(EPUB_BASE_FONT_PX * this.fontScale),
      },
      resolvedTone,
    )
  }

  private attachThemeWatchers(): void {
    if (!this.unsubSettings) {
      this.unsubSettings = subscribeSettings(() => {
        const tone = getSettings()['epub.paperTone']
        if (this.root) this.root.dataset.epubTone = tone
        // Defer one microtask so `applyThemeToDocument` has updated attributes.
        queueMicrotask(() => this.applyThemeToMountedChapters(tone))
      })
    }
    if (!this.themeObserver && typeof MutationObserver !== 'undefined') {
      this.themeObserver = new MutationObserver(() => {
        this.applyThemeToMountedChapters()
      })
      this.themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme', 'data-palette', 'data-epub-tone', 'style'],
      })
    }
  }

  private detachThemeWatchers(): void {
    this.unsubSettings?.()
    this.unsubSettings = null
    this.themeObserver?.disconnect()
    this.themeObserver = null
  }

  private applyThemeToMountedChapters(explicitTone?: EpubPaperTone): void {
    if (this.disposed) return
    if (this.root && explicitTone) {
      this.root.dataset.epubTone = explicitTone
    }
    const vars = this.currentThemeVars(explicitTone)
    for (const ch of this.mountedChapters.values()) {
      ch.handle.updateTheme(vars)
      if (ch.doc && this.root) {
        syncEpubHighlightTheme(ch.doc, this.root)
      }
    }
  }

  private showError(message: string): void {
    if (!this.statusEl) return
    this.statusEl.hidden = false
    this.statusEl.className = 'wb-epub-status wb-epub-error'
    this.statusEl.replaceChildren()

    const titleEl = document.createElement('div')
    titleEl.className = 'wb-epub-error-title'
    titleEl.textContent = t('epub.errorTitle')

    const descEl = document.createElement('div')
    descEl.className = 'wb-epub-error-desc'
    descEl.textContent = message

    this.statusEl.append(titleEl, descEl)
  }

  private hideStatus(): void {
    if (!this.statusEl) return
    this.statusEl.hidden = true
  }

  private async loadBook(): Promise<void> {
    if (!this.filePath) {
      this.showError(t('epub.errorMissing'))
      return
    }

    try {
      const meta = this.preloadedMeta ?? (await this.ctx.platform.epubOpen(this.filePath))
      if (this.disposed) return
      this.meta = meta

      // Resolve ADR 0005 metadata identity & hydrate persisted reading_state
      // before marking `loaded = true`, so any `locate()` arriving during
      // async SQLite hydration queues into `pendingLocation` rather than
      // racing and being overwritten by persisted reading_state.
      await this.hydrateMetadataAndReadingState()
      if (this.disposed) return
      this.loaded = true

      this.emit({ type: 'title' })
      this.emit({ type: 'structure' })
      this.emitUi()

      if (this.pendingLocation) {
        if (!this.suspended) {
          const loc = this.pendingLocation
          this.pendingLocation = null
          this.hideStatus()
          this.locate(loc)
        }
        return
      }

      if (!this.suspended) {
        this.hideStatus()
        this.syncChapterWindow()
      }
    } catch (err) {
      if (this.disposed) return
      this.showError(classifyEpubError(err))
      this.emitUi()
    }
  }

  private async hydrateMetadataAndReadingState(): Promise<void> {
    if (!this.filePath || !this.meta) return
    try {
      this.unsubMetaUpdate = this.ctx.platform.onMetadataDocumentUpdated((ev) => {
        if (this.disposed) return
        if (ev.previousId === this.documentId || ev.id === this.documentId) {
          const changed = ev.id !== this.documentId
          this.documentId = ev.id
          if (ev.possiblyOutdated) this.possiblyOutdated = true
          if (changed || ev.possiblyOutdated) {
            void this.loadAnnotations(ev.id, this.possiblyOutdated)
          }
        }
      })
      const resolved = await this.ctx.platform.metadataResolveDocument(this.filePath, 'epub')
      if (this.disposed) return
      this.documentId = resolved.id
      this.possiblyOutdated = resolved.possiblyOutdated
      await this.loadAnnotations(resolved.id, resolved.possiblyOutdated)
      if (this.disposed) return

      const saved = await this.ctx.platform.metadataReadingStateGet(resolved.id)
      if (this.disposed) return
      const parsed = parseReadingState(saved)
      if (parsed && !this.pendingLocation) {
        if (parsed.spineIndex !== undefined && this.meta.spine.length > 0) {
          this.spineIndex = Math.min(this.meta.spine.length - 1, Math.max(0, parsed.spineIndex))
        }
        if (parsed.cfi !== undefined) this.cfi = parsed.cfi
        if (parsed.scrollFraction !== undefined) {
          this.scrollFraction = parsed.scrollFraction
          this.pendingScrollFraction = parsed.scrollFraction
        }
        if (parsed.fontScale !== undefined) {
          this.fontScale = parsed.fontScale
        }
      }
    } catch {
      // Silent in-memory degradation when metadata sidecar is unavailable.
    }
  }

  private snapshotReadingState(): EpubReadingState {
    const active = this.mountedChapters.get(this.spineIndex)
    if (active?.doc) {
      this.scrollFraction = active.handle.getScrollFraction()
    }
    return {
      v: 1,
      spineIndex: this.spineIndex,
      cfi: this.cfi,
      scrollFraction: Math.round(this.scrollFraction * 10000) / 10000,
      fontScale: this.fontScale,
    }
  }

  private scheduleReadingStateSave(): void {
    if (this.disposed || !this.documentId) return
    this.pendingSaveState = this.snapshotReadingState()
    if (this.saveTimer !== null) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      void this.flush()
    }, READING_STATE_DEBOUNCE_MS)
  }

  private syncChapterWindow(): void {
    if (this.disposed || this.suspended || !this.meta || !this.stageEl) return
    const total = this.meta.spine.length
    if (total === 0) return

    const minIdx = Math.max(0, this.spineIndex - WINDOW_RADIUS)
    const maxIdx = Math.min(total - 1, this.spineIndex + WINDOW_RADIUS)
    const wanted = new Set<number>()
    for (let i = minIdx; i <= maxIdx; i++) wanted.add(i)

    // Evict out-of-window chapters to release iframe DOM & decoded images.
    for (const [idx, mounted] of Array.from(this.mountedChapters.entries())) {
      if (!wanted.has(idx)) {
        mounted.cleanupAnnotations?.()
        mounted.cleanupAnnotations = null
        mounted.handle.destroy()
        mounted.slotEl.remove()
        this.mountedChapters.delete(idx)
      }
    }

    // Update active class on already-mounted slots.
    for (const [idx, mounted] of this.mountedChapters.entries()) {
      mounted.slotEl.classList.toggle('is-active', idx === this.spineIndex)
    }

    // Mount missing chapters, prioritizing the active chapter first.
    const order = [this.spineIndex]
    for (const idx of wanted) {
      if (idx !== this.spineIndex) order.push(idx)
    }
    const gen = ++this.windowGen
    for (const idx of order) {
      if (this.mountedChapters.has(idx)) continue
      void this.mountChapterSlot(idx, gen)
    }
  }

  private async loadSanitizedChapter(spineIdx: number): Promise<SanitizedEpubChapter | null> {
    const cached = this.sanitizedCache.get(spineIdx)
    if (cached) return cached
    if (!this.filePath) return null

    const raw = await this.ctx.platform.epubReadChapter(this.filePath, spineIdx)
    const sanitized = sanitizeEpubChapter(raw.xhtml, {
      chapterHref: raw.href,
      resolveAssetUrl: (entryPath) => this.ctx.platform.epubAssetUrl(this.filePath!, entryPath),
    })
    this.sanitizedCache.set(spineIdx, sanitized)
    if (!this.plainTextCache.has(spineIdx)) {
      this.plainTextCache.set(spineIdx, extractChapterPlainText(sanitized.bodyHtml))
    }
    return sanitized
  }

  private async mountChapterSlot(spineIdx: number, gen: number): Promise<void> {
    if (this.disposed || this.suspended || !this.stageEl || !this.meta) return
    try {
      const sanitized = await this.loadSanitizedChapter(spineIdx)
      if (!sanitized || this.disposed || this.suspended || !this.stageEl) return
      // Re-check whether `spineIdx` is still inside the active ±1 window.
      if (gen !== this.windowGen && Math.abs(spineIdx - this.spineIndex) > WINDOW_RADIUS) {
        return
      }
      if (this.mountedChapters.has(spineIdx)) return

      const slotEl = document.createElement('div')
      slotEl.className = 'wb-epub-chapter-slot'
      slotEl.dataset.spineIndex = String(spineIdx)
      slotEl.classList.toggle('is-active', spineIdx === this.spineIndex)

      const spineItem = this.meta.spine[spineIdx]
      const handle = mountEpubSandboxFrame(slotEl, {
        chapter: sanitized,
        theme: this.currentThemeVars(),
        os: this.ctx.platform.os,
        title: spineItem?.title || this.title(),
        onLinkClick: (link) => this.handleChapterLinkClick(link),
        onScroll: (frac) => {
          if (spineIdx !== this.spineIndex) return
          this.overlay?.hideAll()
          this.scrollFraction = frac
          if (this.lastJumpedCfi && Date.now() - this.lastJumpedCfi.at >= 2500) {
            this.lastJumpedCfi = null
          }
          this.scheduleReadingStateSave()
        },
        onReload: (doc) => this.handleChapterReload(spineIdx, doc),
        forwardShortcuts: true,
      })

      const entry: MountedChapter = {
        spineIndex: spineIdx,
        slotEl,
        handle,
        doc: null,
        cleanupAnnotations: null,
      }
      this.mountedChapters.set(spineIdx, entry)
      this.stageEl.appendChild(slotEl)

      const doc = await handle.ready
      if (this.disposed || this.mountedChapters.get(spineIdx) !== entry) return
      entry.doc = doc
      // Cache exact rendered DOM text for find offset consistency.
      this.plainTextCache.set(spineIdx, doc.body?.textContent ?? '')
      if (this.root) {
        syncEpubHighlightTheme(doc, this.root)
      }
      entry.cleanupAnnotations = this.attachChapterAnnotationListeners(spineIdx, doc, handle.iframe)
      this.renderChapterAnnotations(spineIdx, doc)

      if (spineIdx === this.spineIndex) {
        this.applyPendingNavigationToChapter(spineIdx, doc, handle)
        this.refreshActiveChapterFindHighlights()
      }

      for (const listener of Array.from(this.chapterReadyListeners)) {
        listener(spineIdx, doc, handle.iframe)
      }
    } catch (err) {
      if (this.disposed || spineIdx !== this.spineIndex) return
      this.showError(classifyEpubError(err))
    }
  }

  private applyPendingNavigationToChapter(
    spineIdx: number,
    doc: Document,
    handle: EpubSandboxFrameHandle,
  ): boolean {
    if (this.pendingAnnotationId) {
      this.revealAnnotationInChapter(doc, handle.iframe, this.pendingAnnotationId)
      this.pendingAnnotationId = null
      this.pendingCfi = null
      this.pendingFragment = null
      this.pendingScrollFraction = null
      return true
    }
    if (this.pendingFragment) {
      const fragment = this.pendingFragment
      handle.scrollToFragment(fragment)
      this.pendingFragment = null
      return true
    }
    if (this.pendingCfi) {
      const cfi = this.pendingCfi
      const jumped = this.scrollToCfiInDoc(doc, cfi, true)
      if (jumped) {
        this.lastJumpedCfi = { spineIndex: spineIdx, cfi, at: Date.now() }
      } else {
        handle.setScrollFraction(0)
      }
      this.pendingCfi = null
      return true
    }
    if (this.pendingScrollFraction !== null) {
      handle.setScrollFraction(this.pendingScrollFraction)
      this.pendingScrollFraction = null
      return true
    }
    return false
  }

  private handleChapterReload(spineIdx: number, doc: Document): boolean {
    if (this.disposed || this.suspended) return false
    const entry = this.mountedChapters.get(spineIdx)
    if (!entry) return false
    entry.cleanupAnnotations?.()
    entry.cleanupAnnotations = null
    entry.doc = doc
    this.plainTextCache.set(spineIdx, doc.body?.textContent ?? '')
    if (this.root) {
      syncEpubHighlightTheme(doc, this.root)
    }
    entry.cleanupAnnotations = this.attachChapterAnnotationListeners(
      spineIdx,
      doc,
      entry.handle.iframe,
    )
    this.renderChapterAnnotations(spineIdx, doc)
    let handledScroll = false
    if (spineIdx === this.spineIndex) {
      const recentCfi =
        this.lastJumpedCfi &&
        this.lastJumpedCfi.spineIndex === spineIdx &&
        (this.scrollFraction === 0 || Date.now() - this.lastJumpedCfi.at < 2500)
          ? this.lastJumpedCfi
          : null

      if (this.applyPendingNavigationToChapter(spineIdx, doc, entry.handle)) {
        handledScroll = true
        const replayedCfi = this.lastJumpedCfi
        if (
          replayedCfi &&
          replayedCfi.spineIndex === spineIdx &&
          typeof requestAnimationFrame === 'function'
        ) {
          requestAnimationFrame(() => {
            if (
              !this.disposed &&
              this.mountedChapters.get(spineIdx) === entry &&
              entry.doc === doc
            ) {
              this.scrollToCfiInDoc(doc, replayedCfi.cfi, false)
            }
          })
        }
      } else if (recentCfi) {
        const shouldFlash = Date.now() - recentCfi.at < 2500
        if (this.scrollToCfiInDoc(doc, recentCfi.cfi, shouldFlash)) {
          handledScroll = true
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
              if (
                !this.disposed &&
                this.mountedChapters.get(spineIdx) === entry &&
                entry.doc === doc
              ) {
                this.scrollToCfiInDoc(doc, recentCfi.cfi, false)
              }
            })
          }
        }
      } else if (this.scrollFraction > 0) {
        const targetFraction = this.scrollFraction
        handledScroll = true
        entry.handle.setScrollFraction(targetFraction)
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            if (!this.disposed && this.mountedChapters.get(spineIdx) === entry) {
              entry.handle.setScrollFraction(targetFraction)
            }
          })
        }
      }
      this.refreshActiveChapterFindHighlights()
    }
    return handledScroll
  }

  private destroyAllMountedChapters(): void {
    for (const mounted of this.mountedChapters.values()) {
      mounted.cleanupAnnotations?.()
      mounted.cleanupAnnotations = null
      mounted.handle.destroy()
      mounted.slotEl.remove()
    }
    this.mountedChapters.clear()
  }

  private handleChapterLinkClick(link: EpubLinkClick): void {
    if (link.kind === 'anchor') {
      const active = this.mountedChapters.get(this.spineIndex)
      active?.handle.scrollToFragment(link.fragment)
      return
    }
    if (link.kind === 'internal') {
      if (!this.meta) return
      const target = this.meta.spine.find((s) => s.href === link.href)
      if (target) {
        this.goToChapter(target.spineIndex, { fragment: link.fragment })
      }
      return
    }
    if (link.kind === 'external') {
      void this.ctx.platform.openExternalUrl(link.url).catch((err) => {
        this.ctx.notify('error', err instanceof Error ? err.message : String(err))
      })
    }
  }

  // ---- In-book Find (⌘F / ⌘G / ⇧⌘G) ----

  private openFind(skipFocus = false): boolean {
    if (!this.root || this.disposed) return false
    if (!this.findPanel) {
      this.findPanel = createPdfFindPanel(this.findState, {
        onQueryChange: (next) => {
          this.findState = next
          void this.runFindQuery(next)
        },
        onNext: () => {
          this.stepFind(1)
        },
        onPrevious: () => {
          this.stepFind(-1)
        },
        onClose: () => {
          this.closeFind()
        },
      })
      this.findPanel.dom.classList.add('wb-epub-find-panel')
      this.root.appendChild(this.findPanel.dom)
    } else {
      this.findPanel.input.value = this.findState.query
    }
    if (!skipFocus) this.findPanel.focusInput()
    if (this.findState.query.trim()) {
      void this.runFindQuery(this.findState)
    } else {
      this.findPanel.setCount(0, 0, false)
    }
    return true
  }

  private closeFind(): void {
    this.findGen++
    this.findMatches = []
    this.findActiveIndex = -1
    for (const ch of this.mountedChapters.values()) {
      if (ch.doc) clearFindHighlightsInDocument(ch.doc)
    }
    if (this.findPanel) {
      this.findPanel.dom.remove()
      this.findPanel = null
      this.focus()
    }
  }

  private async runFindQuery(state: PdfFindPanelState, preferSpine?: number): Promise<void> {
    const gen = ++this.findGen
    const query = state.query.trim()
    if (!query || !this.meta || !this.filePath) {
      this.findMatches = []
      this.findActiveIndex = -1
      for (const ch of this.mountedChapters.values()) {
        if (ch.doc) clearFindHighlightsInDocument(ch.doc)
      }
      this.findPanel?.setCount(0, 0, false)
      return
    }

    const matches: EpubFindMatch[] = []
    for (let i = 0; i < this.meta.spine.length; i++) {
      if (gen !== this.findGen || this.disposed) return
      let text = this.plainTextCache.get(i)
      if (text === undefined) {
        try {
          const sanitized = await this.loadSanitizedChapter(i)
          if (gen !== this.findGen || this.disposed) return
          text =
            this.plainTextCache.get(i) ??
            (sanitized ? extractChapterPlainText(sanitized.bodyHtml) : '')
        } catch {
          text = ''
        }
      }
      if (!text) continue
      const chapterHits = findMatchesInChapterText(i, text, query, {
        caseSensitive: state.caseSensitive,
        wholeWord: state.wholeWord,
      })
      matches.push(...chapterHits)
    }

    if (gen !== this.findGen || this.disposed) return
    this.findMatches = matches
    if (matches.length === 0) {
      this.findActiveIndex = -1
      for (const ch of this.mountedChapters.values()) {
        if (ch.doc) clearFindHighlightsInDocument(ch.doc)
      }
      this.findPanel?.setCount(0, 0, true)
      return
    }

    const startSpine = preferSpine ?? this.spineIndex
    const firstAtOrAfter = matches.findIndex((m) => m.spineIndex >= startSpine)
    this.findActiveIndex = firstAtOrAfter >= 0 ? firstAtOrAfter : 0
    this.activateCurrentFindMatch()
  }

  private stepFind(direction: 1 | -1): boolean {
    if (!this.findPanel) {
      if (!this.findState.query.trim()) return this.openFind()
      this.openFind(true)
    }
    if (this.findMatches.length === 0) {
      if (this.findState.query.trim()) {
        void this.runFindQuery(this.findState)
        return true
      }
      return false
    }
    this.findActiveIndex = stepMatchIndex(this.findActiveIndex, this.findMatches.length, direction)
    this.activateCurrentFindMatch()
    return true
  }

  private activateCurrentFindMatch(): void {
    const match = this.findMatches[this.findActiveIndex]
    if (!match) return
    this.findPanel?.setCount(this.findActiveIndex + 1, this.findMatches.length, true)
    if (match.spineIndex !== this.spineIndex) {
      this.goToChapter(match.spineIndex)
    } else {
      this.refreshActiveChapterFindHighlights()
    }
  }

  private refreshActiveChapterFindHighlights(): void {
    const active = this.mountedChapters.get(this.spineIndex)
    if (!active?.doc) return
    const query = this.findState.query.trim()
    if (!query || this.findMatches.length === 0) {
      clearFindHighlightsInDocument(active.doc)
      return
    }
    const activeMatch = this.findMatches[this.findActiveIndex]
    const activeLocalIdx =
      activeMatch && activeMatch.spineIndex === this.spineIndex ? activeMatch.localIndex : -1
    highlightFindMatchesInDocument(active.doc, query, activeLocalIdx, {
      caseSensitive: this.findState.caseSensitive,
      wholeWord: this.findState.wholeWord,
    })
  }

  // ---- Annotations, CFI/quote dual-anchor relocation & overlay UI (Issue #150) ----

  private sortAnnotationRecords(): void {
    this.annotationRecords.sort(
      (a, b) => a.pageIndex - b.pageIndex || a.createdAt - b.createdAt || a.id.localeCompare(b.id),
    )
  }

  private chapterTitleFor(spineIdx: number): string {
    const title = this.meta?.spine[spineIdx]?.title
    if (title && title.trim().length > 0) return title
    return t('epub.chapterFallback', { n: spineIdx + 1 })
  }

  private async loadAnnotations(docId: string, possiblyOutdated: boolean): Promise<void> {
    try {
      const list = await this.ctx.platform.metadataEpubAnnotationsList(docId)
      if (this.disposed || this.documentId !== docId) return
      this.annotationRecords = list.filter((r) => isEpubAnchorV2(r.anchorJson))
      this.sortAnnotationRecords()
      this.possiblyOutdated = possiblyOutdated
      this.emit({ type: 'annotations' })

      for (const [idx, ch] of this.mountedChapters.entries()) {
        if (ch.doc) {
          this.renderChapterAnnotations(idx, ch.doc)
        }
      }
      if (this.pendingAnnotationId) {
        const active = this.mountedChapters.get(this.spineIndex)
        if (active?.doc) {
          this.revealAnnotationInChapter(active.doc, active.handle.iframe, this.pendingAnnotationId)
          this.pendingAnnotationId = null
          this.pendingCfi = null
        }
      }
    } catch {
      // Metadata sidecar failure must never interrupt reading.
    }
  }

  private renderChapterAnnotations(spineIdx: number, doc: Document): void {
    if (this.disposed) return
    if (this.root) syncEpubHighlightTheme(doc, this.root)
    clearEpubHighlights(doc)

    const chapTitle = this.chapterTitleFor(spineIdx)
    const chapterAnnots = this.annotationRecords.filter((r) => r.anchorJson.spineIndex === spineIdx)
    for (const rec of chapterAnnots) {
      if (rec.unlocated && !this.possiblyOutdated) continue
      const res = resolveEpubAnnotationInChapter(doc, spineIdx, chapTitle, rec.anchorJson, {
        preferQuote: this.possiblyOutdated || rec.unlocated,
      })
      if (res.status === 'located') {
        applyEpubHighlight(doc, res.range, rec.id, rec.color)
      } else if (res.status === 'relocated') {
        applyEpubHighlight(doc, res.range, rec.id, rec.color)
        if (
          res.cfi !== rec.anchorJson.cfi ||
          res.spineIndex !== rec.anchorJson.spineIndex ||
          rec.unlocated
        ) {
          void this.persistRelocatedAnnotation(rec, {
            spineIndex: res.spineIndex,
            chapterTitle: res.chapterTitle,
            cfi: res.cfi,
            unlocated: false,
          })
        }
      } else {
        void this.relocateAnnotationAcrossNeighbors(rec, spineIdx, doc)
      }
    }
  }

  private async buildChapterSnapshot(spineIdx: number): Promise<EpubChapterSnapshot | null> {
    if (!this.meta || spineIdx < 0 || spineIdx >= this.meta.spine.length) return null
    const mounted = this.mountedChapters.get(spineIdx)
    if (mounted?.doc) {
      return {
        spineIndex: spineIdx,
        chapterTitle: this.chapterTitleFor(spineIdx),
        doc: mounted.doc,
      }
    }
    try {
      const sanitized = await this.loadSanitizedChapter(spineIdx)
      if (!sanitized || this.disposed) return null
      const parser = new DOMParser()
      const parsed = parser.parseFromString(
        `<!DOCTYPE html><html><body>${sanitized.bodyHtml}</body></html>`,
        'text/html',
      )
      return {
        spineIndex: spineIdx,
        chapterTitle: this.chapterTitleFor(spineIdx),
        doc: parsed,
      }
    } catch {
      return null
    }
  }

  private async relocateAnnotationAcrossNeighbors(
    rec: AnnotationRecord<AnnotationAnchorV2>,
    currentSpine: number,
    currentDoc: Document,
  ): Promise<void> {
    if (this.disposed || this.relocatingIds.has(rec.id)) return
    this.relocatingIds.add(rec.id)
    try {
      const chapters = new Map<number, EpubChapterSnapshot>()
      chapters.set(currentSpine, {
        spineIndex: currentSpine,
        chapterTitle: this.chapterTitleFor(currentSpine),
        doc: currentDoc,
      })
      for (const neighborIdx of [currentSpine - 1, currentSpine + 1]) {
        const snap = await this.buildChapterSnapshot(neighborIdx)
        if (snap) chapters.set(neighborIdx, snap)
      }
      if (this.disposed) return
      const res = relocateEpubAnnotationAcrossChapters(rec.anchorJson, chapters, {
        possiblyOutdated: true,
      })
      if (res.status === 'relocated' || res.status === 'located') {
        await this.persistRelocatedAnnotation(rec, {
          spineIndex: res.spineIndex,
          chapterTitle: res.chapterTitle,
          cfi: res.cfi,
          unlocated: false,
        })
        const targetMounted = this.mountedChapters.get(res.spineIndex)
        if (targetMounted?.doc) {
          this.renderChapterAnnotations(res.spineIndex, targetMounted.doc)
        }
      } else if (!rec.unlocated) {
        await this.persistRelocatedAnnotation(rec, {
          spineIndex: rec.anchorJson.spineIndex,
          chapterTitle: rec.anchorJson.chapterTitle,
          cfi: rec.anchorJson.cfi,
          unlocated: true,
        })
      }
    } finally {
      this.relocatingIds.delete(rec.id)
    }
  }

  private async persistRelocatedAnnotation(
    rec: AnnotationRecord<AnnotationAnchorV2>,
    next: { spineIndex: number; chapterTitle: string; cfi: string; unlocated: boolean },
  ): Promise<void> {
    if (this.disposed || !this.documentId) return
    const live = this.annotationRecords.find((a) => a.id === rec.id)
    if (!live) return
    const nextAnchor: AnnotationAnchorV2 = {
      ...live.anchorJson,
      spineIndex: next.spineIndex,
      chapterTitle: next.chapterTitle,
      cfi: next.cfi,
    }
    try {
      const saved = await this.ctx.platform.metadataEpubAnnotationUpsert({
        id: live.id,
        documentId: this.documentId,
        kind: live.kind,
        color: live.color,
        pageIndex: next.spineIndex,
        anchorJson: nextAnchor,
        note: live.note,
        unlocated: next.unlocated,
      })
      if (this.disposed) return
      const idx = this.annotationRecords.findIndex((a) => a.id === saved.id)
      if (idx >= 0) this.annotationRecords[idx] = saved
      this.sortAnnotationRecords()
      this.emit({ type: 'annotations' })
    } catch {
      // Sidecar write errors must not interrupt reading.
    }
  }

  private attachChapterAnnotationListeners(
    spineIdx: number,
    doc: Document,
    iframe: HTMLIFrameElement,
  ): () => void {
    const onMouseUp = () => {
      if (this.disposed || spineIdx !== this.spineIndex || !this.root) return
      const sel = doc.defaultView?.getSelection()
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return
      const range = sel.getRangeAt(0)
      if (range.collapsed || !range.toString().trim()) return

      const anchor = buildEpubAnnotationAnchor({
        spineIndex: spineIdx,
        chapterTitle: this.chapterTitleFor(spineIdx),
        range,
        doc,
      })
      if (!anchor) return
      const innerRect = range.getBoundingClientRect()
      const hostRect = iframeRectToHostRect(innerRect, iframe, this.root)
      this.overlay?.showSelectionToolbar(anchor, hostRect)
    }

    const onSelectionChange = () => {
      if (this.disposed || spineIdx !== this.spineIndex) return
      const sel = doc.defaultView?.getSelection()
      if (!sel || sel.isCollapsed) {
        this.overlay?.hideToolbar()
      }
    }

    const onClick = (e: MouseEvent) => {
      if (this.disposed || spineIdx !== this.spineIndex || !this.root) return
      const sel = doc.defaultView?.getSelection()
      if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return

      const target = e.target as Element | null
      const mark = target?.closest?.(`mark[${EPUB_HIGHLIGHT_ATTR}]`) as HTMLElement | null
      if (mark) {
        const id = mark.getAttribute(EPUB_HIGHLIGHT_ATTR)
        const rec = id ? this.annotationRecords.find((a) => a.id === id) : undefined
        if (rec) {
          const hostRect = iframeRectToHostRect(mark.getBoundingClientRect(), iframe, this.root)
          this.overlay?.showEditPopover(rec, hostRect)
          return
        }
      }

      if (this.overlay?.isOpen()) {
        this.overlay.hideAll()
      }
    }

    doc.addEventListener('mouseup', onMouseUp)
    doc.addEventListener('selectionchange', onSelectionChange)
    doc.addEventListener('click', onClick)
    return () => {
      doc.removeEventListener('mouseup', onMouseUp)
      doc.removeEventListener('selectionchange', onSelectionChange)
      doc.removeEventListener('click', onClick)
    }
  }

  private async createAnnotation(
    anchor: AnnotationAnchorV2,
    color: AnnotationColor,
    note: string,
  ): Promise<void> {
    if (this.disposed || !this.documentId) return
    const active = this.mountedChapters.get(anchor.spineIndex)
    active?.doc?.defaultView?.getSelection()?.removeAllRanges()

    try {
      const saved = await this.ctx.platform.metadataEpubAnnotationUpsert({
        documentId: this.documentId,
        kind: note.trim().length > 0 ? 'note' : 'highlight',
        color,
        pageIndex: anchor.spineIndex,
        anchorJson: anchor,
        note,
        unlocated: false,
      })
      if (this.disposed) return
      this.annotationRecords.push(saved)
      this.sortAnnotationRecords()

      if (active?.doc) {
        const range = rangeFromEpubCfi(active.doc, saved.anchorJson.cfi)
        if (range && !range.collapsed) {
          applyEpubHighlight(active.doc, range, saved.id, saved.color)
        }
      }
      this.emit({ type: 'annotations' })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.ctx.notify('error', t('pdf.annot.saveFailed', { error: message }))
    }
  }

  private async updateAnnotation(
    record: AnnotationRecord<AnnotationAnchorV2>,
    patch: { color: AnnotationColor; note: string },
  ): Promise<void> {
    if (this.disposed || !this.documentId) return
    try {
      const saved = await this.ctx.platform.metadataEpubAnnotationUpsert({
        id: record.id,
        documentId: this.documentId,
        kind: patch.note.trim().length > 0 ? 'note' : 'highlight',
        color: patch.color,
        pageIndex: record.pageIndex,
        anchorJson: record.anchorJson,
        note: patch.note,
        unlocated: record.unlocated,
      })
      if (this.disposed) return
      const idx = this.annotationRecords.findIndex((a) => a.id === saved.id)
      if (idx >= 0) this.annotationRecords[idx] = saved
      const ch = this.mountedChapters.get(saved.anchorJson.spineIndex)
      if (ch?.doc) {
        updateEpubHighlightColor(ch.doc, saved.id, saved.color)
      }
      this.emit({ type: 'annotations' })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.ctx.notify('error', t('pdf.annot.saveFailed', { error: message }))
    }
  }

  private async deleteAnnotation(record: AnnotationRecord<AnnotationAnchorV2>): Promise<void> {
    if (this.disposed) return
    try {
      await this.ctx.platform.metadataAnnotationDelete(record.id)
      if (this.disposed) return
      this.annotationRecords = this.annotationRecords.filter((a) => a.id !== record.id)
      const ch = this.mountedChapters.get(record.anchorJson.spineIndex)
      if (ch?.doc) {
        clearEpubHighlights(ch.doc, record.id)
      }
      this.emit({ type: 'annotations' })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.ctx.notify('error', t('pdf.annot.deleteFailed', { error: message }))
    }
  }

  private excerptSelectionToMarkdown(anchor: AnnotationAnchorV2): void {
    if (!this.filePath) return
    const active = this.mountedChapters.get(anchor.spineIndex)
    active?.doc?.defaultView?.getSelection()?.removeAllRanges()

    const targetPath = this.ctx.lastMarkdownCardPath?.()
    if (targetPath === undefined) {
      this.ctx.notify('warning', t('epub.excerpt.noMarkdownCard'))
      return
    }
    const { markdown, usedAbsolutePath } = formatEpubExcerpt({
      text: anchor.quote.exact,
      epubPath: this.filePath,
      spineIndex: anchor.spineIndex,
      chapterTitle: anchor.chapterTitle || this.meta?.spine[anchor.spineIndex]?.title || '',
      cfi: anchor.cfi,
      targetMarkdownPath: targetPath,
      chapterFallback: (n) => t('epub.chapterFallback', { n }),
      linkLabel: (file, chapter) => t('epub.excerpt.linkLabel', { file, chapter }),
      os: this.ctx.platform.os,
    })
    const inserted = this.ctx.insertIntoLastMarkdownCard?.(markdown) ?? false
    if (!inserted) {
      this.ctx.notify('warning', t('epub.excerpt.noMarkdownCard'))
      return
    }
    if (usedAbsolutePath) {
      this.ctx.notify('info', t('epub.excerpt.untitledNotice'))
    }
  }

  private scrollToCfiInDoc(doc: Document, cfi: string, flash = false): boolean {
    const range = rangeFromEpubCfi(doc, cfi)
    if (!range) return false
    const startEl =
      range.startContainer.nodeType === 1
        ? (range.startContainer as Element)
        : range.startContainer.parentElement
    if (!startEl) return false
    if (typeof startEl.scrollIntoView === 'function') {
      startEl.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
    if (flash) {
      const targetEl =
        (startEl.closest?.(
          'p, li, blockquote, h1, h2, h3, h4, h5, h6, pre, td, th, div',
        ) as HTMLElement | null) ?? (startEl as HTMLElement)
      if (targetEl && targetEl !== doc.body && targetEl !== doc.documentElement) {
        targetEl.classList.remove('wb-epub-jump-flash')
        void targetEl.offsetWidth
        targetEl.classList.add('wb-epub-jump-flash')
        setTimeout(() => {
          if (!this.disposed) {
            targetEl.classList.remove('wb-epub-jump-flash')
          }
        }, 1450)
      }
    }
    return true
  }

  private revealAnnotationInChapter(
    doc: Document,
    iframe: HTMLIFrameElement,
    annotationId: string,
  ): void {
    const rec = this.annotationRecords.find((a) => a.id === annotationId)
    if (!rec) return
    if (rec.unlocated) {
      this.ctx.notify('info', t('epub.annot.unlocatedToast'))
      if (this.root) {
        const w = this.root.clientWidth || 640
        this.overlay?.showEditPopover(rec, {
          left: Math.round(w * 0.5) - 60,
          top: 24,
          right: Math.round(w * 0.5) + 60,
          bottom: 48,
        })
      }
      return
    }
    const flashed = flashEpubHighlight(doc, annotationId)
    if (!flashed) {
      this.scrollToCfiInDoc(doc, rec.anchorJson.cfi)
    } else if (this.root) {
      const mark = doc.querySelector<HTMLElement>(`mark[${EPUB_HIGHLIGHT_ATTR}="${annotationId}"]`)
      if (mark && iframe) {
        // Keep focus crisp without auto-popping the edit dialog on sidebar jump.
        mark.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
      }
    }
  }
}
