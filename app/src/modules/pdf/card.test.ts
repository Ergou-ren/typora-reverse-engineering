// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { PdfCard } from './card'
import { pdfModuleDefinition } from './module'
import type { PdfDocumentLike, PdfOutlineItemLike, PdfPageLike } from './pdfjs'
import type { AffineTransform, PdfTextItem } from './annotations'
import type { CardContext } from '../../shell/types'
import { browserPlatform } from '../../platform/browser'
import type {
  AnnotationRecord,
  AnnotationUpsertInput,
  MetadataDocumentUpdatedEvent,
  Platform,
} from '../../platform/types'
import { CardManager } from '../../shell/cardManager'
import { registerModule, resetModulesForTests } from '../../shell/modules'
import type { Session } from '../../shell/session/model'

interface FakeDocStats {
  destroyed: boolean
  destroyCalls: number
  cleanedPages: number[]
  cancelledTasks: number
  renderedPages: number[]
  requestedPages: number[]
}

function createFakeDocument(opts: {
  numPages: number
  outline?: PdfOutlineItemLike[]
  destMap?: Record<string, number>
  pageWidth?: number
  pageHeight?: number
  pageDimensions?: Record<number, { width: number; height: number }>
  pageTextItems?: Record<number, PdfTextItem[]>
  pageViewportTransforms?: Record<number, (scale: number) => AffineTransform>
}): { doc: PdfDocumentLike; stats: FakeDocStats } {
  const stats: FakeDocStats = {
    destroyed: false,
    destroyCalls: 0,
    cleanedPages: [],
    cancelledTasks: 0,
    renderedPages: [],
    requestedPages: [],
  }
  const defaultW = opts.pageWidth ?? 600
  const defaultH = opts.pageHeight ?? 800

  const doc: PdfDocumentLike = {
    numPages: opts.numPages,
    async getPage(pageNumber: number): Promise<PdfPageLike> {
      stats.requestedPages.push(pageNumber)
      const w = opts.pageDimensions?.[pageNumber]?.width ?? defaultW
      const h = opts.pageDimensions?.[pageNumber]?.height ?? defaultH
      return {
        getViewport(scale: number) {
          return {
            width: w * scale,
            height: h * scale,
            transform: opts.pageViewportTransforms?.[pageNumber]?.(scale),
          }
        },
        renderToCanvas(canvas, scale, dpr) {
          stats.renderedPages.push(pageNumber)
          canvas.width = Math.floor(w * scale * dpr)
          canvas.height = Math.floor(h * scale * dpr)
          return {
            promise: Promise.resolve(),
            cancel() {
              stats.cancelledTasks++
            },
          }
        },
        renderTextLayer(container) {
          const span = document.createElement('span')
          span.textContent =
            opts.pageTextItems?.[pageNumber]?.map((i) => i.str).join(' ') ??
            `Page ${pageNumber} text`
          container.replaceChildren(span)
          return {
            promise: Promise.resolve(),
            cancel() {
              stats.cancelledTasks++
            },
          }
        },
        async getTextItems() {
          return (
            opts.pageTextItems?.[pageNumber] ?? [
              { str: `Page ${pageNumber} text`, rect: [72, 700, 220, 714], hasEOL: true },
            ]
          )
        },
        cleanup() {
          stats.cleanedPages.push(pageNumber)
        },
      }
    },
    async getOutline() {
      return opts.outline ?? null
    },
    async resolveDestPage(dest) {
      if (typeof dest === 'string' && opts.destMap && dest in opts.destMap) {
        return opts.destMap[dest]
      }
      if (Array.isArray(dest) && typeof dest[0] === 'number') return dest[0] + 1
      return null
    },
    async destroy() {
      stats.destroyed = true
      stats.destroyCalls++
    },
  }
  return { doc, stats }
}

function createFakePlatform(overrides: Partial<Platform> = {}): {
  platform: Platform
  savedStates: Map<string, unknown>
  savedAnnotations: Map<string, AnnotationRecord>
  emitMetaUpdate: (ev: MetadataDocumentUpdatedEvent) => void
} {
  const savedStates = new Map<string, unknown>()
  const savedAnnotations = new Map<string, AnnotationRecord>()
  const metaListeners = new Set<(ev: MetadataDocumentUpdatedEvent) => void>()
  let seq = 0
  const platform: Platform = {
    ...browserPlatform,
    kind: 'tauri',
    pdfFileUrl: (p) => `wbfile://localhost/${encodeURIComponent(p)}`,
    canonicalizePath: async (p) => p,
    metadataResolveDocument: async (path) => ({
      id: `doc:${path}`,
      possiblyOutdated: false,
    }),
    onMetadataDocumentUpdated: (cb) => {
      metaListeners.add(cb)
      return () => metaListeners.delete(cb)
    },
    metadataReadingStateGet: async (id) => savedStates.get(id) ?? null,
    metadataReadingStateSet: async (id, json) => {
      savedStates.set(id, json)
    },
    metadataAnnotationsList: async (documentId) =>
      Array.from(savedAnnotations.values())
        .filter((a) => a.documentId === documentId)
        .sort(
          (a, b) =>
            a.pageIndex - b.pageIndex || a.createdAt - b.createdAt || a.id.localeCompare(b.id),
        ),
    metadataAnnotationUpsert: async (input) => {
      const id = input.id ?? `ann-${++seq}`
      const prev = savedAnnotations.get(id)
      const now = Date.now()
      const rec: AnnotationRecord = {
        id,
        documentId: input.documentId,
        kind: input.kind,
        color: input.color,
        pageIndex: input.pageIndex,
        anchorJson: input.anchorJson,
        note: input.note,
        unlocated: input.unlocated ?? prev?.unlocated ?? false,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      }
      savedAnnotations.set(id, rec)
      return rec
    },
    metadataAnnotationDelete: async (id) => {
      savedAnnotations.delete(id)
    },
    ...overrides,
  }
  return {
    platform,
    savedStates,
    savedAnnotations,
    emitMetaUpdate: (ev) => {
      for (const l of metaListeners) l(ev)
    },
  }
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve()
  }
}

describe('PdfCard lifecycle and virtualization', () => {
  let host: HTMLDivElement

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(() => {
    host.remove()
    vi.useRealTimers()
  })

  it('loads via wbfile:, virtualizes a 320-page PDF to visible ± 1, and exposes outline', async () => {
    const { platform } = createFakePlatform()
    const { doc, stats } = createFakeDocument({
      numPages: 320,
      outline: [
        {
          title: 'Chapter 1 \u2F42',
          dest: 'ch1',
          items: [{ title: 'Section 1.1', dest: 'sec11' }],
        },
        { title: 'Chapter 2', dest: [149] },
      ],
      destMap: { ch1: 1, sec11: 12 },
    })
    let loadedUrl = ''
    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(
      ctx,
      { path: '/docs/book.pdf' },
      {
        loadPdf: async (url) => {
          loadedUrl = url
          return doc
        },
        getDevicePixelRatio: () => 2,
      },
    )
    card.mount(host)
    await flushMicrotasks(10)

    expect(loadedUrl).toBe('wbfile://localhost/%2Fdocs%2Fbook.pdf')
    expect(card.getNumPages()).toBe(320)
    expect(card.getPageNumber()).toBe(1)
    // Only page 1 + 1 buffer page rendered initially (never all 320!)
    expect(card.getRenderedPages()).toEqual([1, 2])
    expect(card.getRenderedPageCount()).toBeLessThanOrEqual(3)

    // DPR=2 scaled backing store
    const p1Canvas = host.querySelector<HTMLCanvasElement>('[data-page-number="1"] canvas')
    expect(p1Canvas).toBeTruthy()
    expect(p1Canvas!.width).toBeGreaterThan(600)

    // Outline normalized (NFKC) and nested
    expect(card.structure()).toEqual([
      {
        title: 'Chapter 1 文',
        page: 1,
        children: [{ title: 'Section 1.1', page: 12, children: undefined }],
      },
      { title: 'Chapter 2', page: 150, children: undefined },
    ])

    // Jump to page 150 -> pages 1 and 2 evicted, only 149-151 rendered
    card.locate({ page: 150 })
    await flushMicrotasks(10)
    expect(card.getPageNumber()).toBe(150)
    expect(card.getRenderedPages()).toEqual([149, 150, 151])
    expect(stats.cleanedPages).toContain(1)
    expect(stats.cleanedPages).toContain(2)

    card.dispose()
    expect(stats.destroyed).toBe(true)
    expect(card.getRenderedPageCount()).toBe(0)
  })

  it('dispose destroys the document, cleans rendered pages, removes canvases, and unsubscribes listeners', async () => {
    const unsubMeta = vi.fn()
    const unsubImports = vi.fn()
    const noopUnsub = vi.fn()
    const { platform } = createFakePlatform({
      onMetadataDocumentUpdated: () => unsubMeta,
      onAppEvent: (name) => (name === 'metadata-annotations-imported' ? unsubImports : noopUnsub),
    })
    const { doc, stats } = createFakeDocument({ numPages: 5 })
    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(ctx, { path: '/docs/dispose.pdf' }, { loadPdf: async () => doc })
    card.mount(host)
    await flushMicrotasks(10)

    const canvas = host.querySelector<HTMLCanvasElement>('[data-page-number="1"] canvas')
    expect(canvas).not.toBeNull()
    expect(card.getRenderedPages()).toEqual([1, 2])

    card.dispose()

    expect(stats.destroyCalls).toBe(1)
    expect(stats.cleanedPages).toEqual(expect.arrayContaining([1, 2]))
    expect(canvas!.width).toBe(0)
    expect(canvas!.height).toBe(0)
    expect(host.contains(canvas)).toBe(false)
    expect(host.querySelector('.wb-pdf-root')).toBeNull()
    expect(unsubMeta).toHaveBeenCalledTimes(1)
    expect(unsubImports).toHaveBeenCalledTimes(1)
  })

  it('suspends releasing pdf.js document and resumes preserving page, zoom, and scroll', async () => {
    const { platform, savedStates } = createFakePlatform()
    const createdStats: FakeDocStats[] = []
    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(
      ctx,
      { path: '/docs/paper.pdf' },
      {
        loadPdf: async () => {
          const fake = createFakeDocument({ numPages: 50 })
          createdStats.push(fake.stats)
          return fake.doc
        },
        createBitmap: async (canvas) =>
          ({
            width: canvas.width,
            height: canvas.height,
            close: () => {},
          }) as unknown as ImageBitmap,
      },
    )
    card.mount(host)
    await flushMicrotasks(10)

    card.setZoom({ kind: 'scale', scale: 1.5 })
    card.locate({ page: 20 })
    await flushMicrotasks(10)

    // Snapshot captures visible canvas before suspend
    const snap = await card.snapshot()
    expect(snap).not.toBeNull()
    expect(snap!.width).toBeGreaterThan(0)

    // Suspend releases document and canvases, returns saved state
    const suspendedState = card.suspend()
    expect(createdStats[0].destroyed).toBe(true)
    expect(card.isDocumentLoaded()).toBe(false)
    expect(card.getRenderedPageCount()).toBe(0)
    expect(await card.snapshot()).toBeNull()
    // Reading state flushed to metadata on suspend
    expect(savedStates.get('doc:/docs/paper.pdf')).toMatchObject({
      v: 1,
      page: 20,
      zoom: { kind: 'scale', scale: 1.5 },
    })

    // Resume reloads a fresh pdf.js document at the preserved page & zoom
    card.resume(suspendedState)
    await flushMicrotasks(10)
    expect(createdStats).toHaveLength(2)
    expect(createdStats[1].destroyed).toBe(false)
    expect(card.isDocumentLoaded()).toBe(true)
    expect(card.getPageNumber()).toBe(20)
    expect(card.getZoomMode()).toEqual({ kind: 'scale', scale: 1.5 })
    expect(card.getRenderedPages()).toContain(20)

    // Dispose releases the resumed document as well
    card.dispose()
    expect(createdStats[1].destroyed).toBe(true)
    expect(card.isDocumentLoaded()).toBe(false)
  })

  it('restores reading state on open and debounces persistence for 1s', async () => {
    vi.useFakeTimers()
    const { platform, savedStates } = createFakePlatform()
    savedStates.set('doc:/docs/restored.pdf', {
      v: 1,
      page: 7,
      zoom: { kind: 'scale', scale: 1.25 },
      scrollTop: 0,
    })
    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(
      ctx,
      { path: '/docs/restored.pdf' },
      {
        loadPdf: async () => createFakeDocument({ numPages: 30 }).doc,
        persistDebounceMs: 1000,
      },
    )
    card.mount(host)
    await flushMicrotasks(10)

    expect(card.getPageNumber()).toBe(7)
    expect(card.getZoomMode()).toEqual({ kind: 'scale', scale: 1.25 })

    // Navigate to page 10 -> not saved immediately, saved after 1s debounce
    card.locate({ page: 10 })
    expect((savedStates.get('doc:/docs/restored.pdf') as { page: number }).page).toBe(7)
    vi.advanceTimersByTime(999)
    expect((savedStates.get('doc:/docs/restored.pdf') as { page: number }).page).toBe(7)
    vi.advanceTimersByTime(1)
    await flushMicrotasks(4)
    expect((savedStates.get('doc:/docs/restored.pdf') as { page: number }).page).toBe(10)

    card.dispose()
  })

  it('shows clear in-card errors for encrypted or corrupt PDFs without throwing', async () => {
    const { platform } = createFakePlatform()
    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }

    const encrypted = new PdfCard(
      ctx,
      { path: '/docs/locked.pdf' },
      {
        loadPdf: async () => {
          const e = new Error('No password given')
          e.name = 'PasswordException'
          throw e
        },
      },
    )
    encrypted.mount(host)
    await flushMicrotasks(8)
    expect(encrypted.getErrorMessage()).toBeTruthy()
    expect(host.querySelector('.wb-pdf-state-msg')?.textContent).toBe(encrypted.getErrorMessage())
    encrypted.dispose()

    const corrupt = new PdfCard(
      ctx,
      { path: '/docs/broken.pdf' },
      {
        loadPdf: async () => {
          const e = new Error('Invalid PDF structure')
          e.name = 'InvalidPDFException'
          throw e
        },
      },
    )
    corrupt.mount(host)
    await flushMicrotasks(8)
    expect(corrupt.getErrorMessage()).toBeTruthy()
    corrupt.dispose()
  })

  it('CardManager hibernates stashed PDF card and resumes it on swapIn', async () => {
    resetModulesForTests()
    const { platform } = createFakePlatform()
    const statsList: FakeDocStats[] = []

    registerModule({
      id: 'pdf',
      fileExtensions: ['pdf'],
      definition: {
        id: 'pdf',
        cardKinds: [
          {
            kind: 'pdf',
            category: 'reader',
            fileExtensions: ['pdf'],
            create: async (ctx, input) =>
              new PdfCard(ctx, input, {
                loadPdf: async () => {
                  const f = createFakeDocument({ numPages: 40 })
                  statsList.push(f.stats)
                  return f.doc
                },
              }),
          },
        ],
      },
    })

    const mgr = new CardManager({
      platform,
      showError: () => {},
      showStatus: () => {},
    })
    const card = (await mgr.open('/docs/a.pdf')) as PdfCard
    await flushMicrotasks(10)
    card.setZoom({ kind: 'scale', scale: 2.0 })
    card.locate({ page: 15 })
    await flushMicrotasks(6)

    await mgr.collapse(card)
    expect(mgr.isStashed(card)).toBe(true)
    expect(mgr.suspendCard(card)).toBe(true)
    expect(mgr.isSuspended(card)).toBe(true)
    expect(statsList[0].destroyed).toBe(true)

    await mgr.swapIn(mgr.cardId(card))
    await flushMicrotasks(10)
    expect(mgr.isSuspended(card)).toBe(false)
    expect(statsList).toHaveLength(2)
    expect(card.getPageNumber()).toBe(15)
    expect(card.getZoomMode()).toEqual({ kind: 'scale', scale: 2.0 })

    await mgr.close(card)
    expect(statsList[1].destroyed).toBe(true)
    resetModulesForTests()
  })

  it('aborts in-flight loadPdf signal on suspend and dispose', async () => {
    const { platform } = createFakePlatform()
    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const signals: (AbortSignal | undefined)[] = []

    const card = new PdfCard(
      ctx,
      { path: '/docs/slow.pdf' },
      {
        loadPdf: (_url, signal) => {
          signals.push(signal)
          return new Promise(() => {})
        },
      },
    )
    expect(signals).toHaveLength(1)
    expect(signals[0]?.aborted).toBe(false)

    const saved = card.suspend()
    expect(signals[0]?.aborted).toBe(true)

    card.resume(saved)
    expect(signals).toHaveLength(2)
    expect(signals[1]?.aborted).toBe(false)

    card.dispose()
    expect(signals[1]?.aborted).toBe(true)
  })

  it('restores onto the exact saved page even when stale pixel scrollTop would land elsewhere', async () => {
    const { platform, savedStates } = createFakePlatform()
    // Legacy state with stale scrollTop from a much larger scale that would land past page 25
    savedStates.set('doc:/docs/stale-scroll.pdf', {
      v: 1,
      page: 10,
      zoom: { kind: 'fit-width' },
      scrollTop: 50000,
    })
    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(
      ctx,
      { path: '/docs/stale-scroll.pdf' },
      { loadPdf: async () => createFakeDocument({ numPages: 30 }).doc },
    )
    card.mount(host)
    await flushMicrotasks(10)

    expect(card.getPageNumber()).toBe(10)
    expect(card.getRenderedPages()).toContain(10)
    card.dispose()
  })

  it('rescales fit-width monotonically for mixed-size wider pages without clipping or looping', async () => {
    const { platform } = createFakePlatform()
    // Page 1 is portrait 600x800; page 2 is wide landscape 1200x800.
    // Default headless viewport fallback is 800x600 (padX=24*2 => 752px available width).
    const { doc, stats } = createFakeDocument({
      numPages: 3,
      pageWidth: 600,
      pageHeight: 800,
      pageDimensions: {
        2: { width: 1200, height: 800 },
      },
    })
    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(ctx, { path: '/docs/mixed.pdf' }, { loadPdf: async () => doc })
    card.mount(host)
    await flushMicrotasks(20)

    // Scale must have dropped to fit the 1200pt wide page into 752px (<= 752 / 1200 ≈ 0.627).
    expect(card.getEffectiveScale()).toBeCloseTo(752 / 1200, 3)
    const slot2 = host.querySelector<HTMLDivElement>('[data-page-number="2"]')!
    expect(Number.parseInt(slot2.style.width, 10)).toBeLessThanOrEqual(752)
    // No infinite render/eviction loop: bounded total page requests.
    expect(stats.requestedPages.length).toBeLessThan(12)

    card.dispose()
  })

  it('restores shelf PDFs with hibernation scheduling even if metadata DB is unavailable, and drops deleted PDFs', async () => {
    vi.useFakeTimers()
    resetModulesForTests()
    const statsByPath = new Map<string, FakeDocStats[]>()
    const existing = new Set(['/docs/stage.pdf', '/docs/shelved.pdf'])

    // Simulate metadata DB being unavailable at startup: readable granted PDFs
    // must still restore via wbfile: HEAD without being dropped.
    const { platform } = createFakePlatform({
      metadataResolveDocument: async () => {
        throw new Error('metadata database unavailable')
      },
    })

    registerModule({
      id: 'pdf',
      fileExtensions: ['pdf'],
      definition: pdfModuleDefinition({
        probePdf: async (url) => {
          const decoded = decodeURIComponent(url.replace(/^wbfile:\/\/localhost\//, ''))
          if (!existing.has(decoded)) {
            const err = new Error('HTTP 404')
            err.name = 'MissingPDFException'
            throw err
          }
          return 1024
        },
        loadPdf: async (url) => {
          const decoded = decodeURIComponent(url.replace(/^wbfile:\/\/localhost\//, ''))
          if (!existing.has(decoded)) {
            const err = new Error('HTTP 404')
            err.name = 'MissingPDFException'
            throw err
          }
          const fake = createFakeDocument({ numPages: 20 })
          const list = statsByPath.get(decoded) ?? []
          list.push(fake.stats)
          statsByPath.set(decoded, list)
          return fake.doc
        },
      }),
    })

    const mgr = new CardManager({
      platform,
      showError: () => {},
      showStatus: () => {},
      suspendDelayMs: 500,
    })

    const session: Session = {
      version: 1,
      workspaceRoot: '/docs',
      sidebar: { open: true, panel: 'home', homeTab: 'files' },
      stage: {
        type: 'split',
        id: 's1',
        dir: 'row',
        ratio: 0.5,
        a: { type: 'leaf', cardId: 'c1' },
        b: { type: 'leaf', cardId: 'c3' },
      },
      shelf: ['c2'],
      focused: 'c1',
      cards: {
        c1: { kind: 'pdf', path: '/docs/stage.pdf' },
        c2: { kind: 'pdf', path: '/docs/shelved.pdf' },
        c3: { kind: 'pdf', path: '/docs/deleted.pdf' },
      },
    }

    await mgr.restoreSession(session)
    await flushMicrotasks(20)

    // Deleted PDF was dropped; stage & shelf PDFs were restored.
    expect(mgr.cards.map((c) => c.path())).toEqual(['/docs/stage.pdf', '/docs/shelved.pdf'])
    const shelvedCard = mgr.cards.find((c) => c.path() === '/docs/shelved.pdf') as PdfCard
    expect(mgr.isStashed(shelvedCard)).toBe(true)
    expect(mgr.isSuspended(shelvedCard)).toBe(false)

    // Restored shelf PDF hibernates after suspendDelayMs via the same policy.
    vi.advanceTimersByTime(500)
    await flushMicrotasks(6)
    expect(mgr.isSuspended(shelvedCard)).toBe(true)
    expect(statsByPath.get('/docs/shelved.pdf')![0].destroyed).toBe(true)

    // Swapping it in resumes the PDF document cleanly.
    await mgr.swapIn(mgr.cardId(shelvedCard))
    await flushMicrotasks(10)
    expect(mgr.isSuspended(shelvedCard)).toBe(false)
    expect(statsByPath.get('/docs/shelved.pdf')).toHaveLength(2)

    // Normal user open of a missing PDF still opens a card with an in-card error.
    const openedMissing = (await mgr.open('/docs/deleted.pdf')) as PdfCard
    await flushMicrotasks(10)
    expect(openedMissing).toBeTruthy()
    expect(openedMissing.getErrorMessage()).toBeTruthy()

    for (const c of [...mgr.cards]) await mgr.close(c)
    resetModulesForTests()
  })

  it('suspending during initial load does not overwrite metadata reading state with page 1', async () => {
    const { platform, savedStates } = createFakePlatform()
    savedStates.set('doc:/docs/overflow.pdf', {
      v: 1,
      page: 18,
      zoom: { kind: 'scale', scale: 1.75 },
      scrollTop: 0,
      pageFraction: 0.25,
    })

    const signals: (AbortSignal | undefined)[] = []
    let loadCount = 0
    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(
      ctx,
      { path: '/docs/overflow.pdf' },
      {
        loadPdf: (_url, signal) => {
          signals.push(signal)
          loadCount++
          if (loadCount === 1) {
            // Simulate initial load still pending when shelf cap suspends immediately
            return new Promise(() => {})
          }
          return Promise.resolve(createFakeDocument({ numPages: 40 }).doc)
        },
      },
    )
    card.mount(host)

    // Suspend before initial load/reading-state finishes -> returns null, aborts load
    const suspendedState = card.suspend()
    expect(suspendedState).toBeNull()
    expect(signals[0]?.aborted).toBe(true)
    expect(card.isDocumentLoaded()).toBe(false)

    // Resume reloads and restores the metadata-saved page 18 and 175% zoom
    card.resume(suspendedState)
    await flushMicrotasks(12)
    expect(card.isDocumentLoaded()).toBe(true)
    expect(card.getPageNumber()).toBe(18)
    expect(card.getZoomMode()).toEqual({ kind: 'scale', scale: 1.75 })
    card.dispose()

    // Explicit user zoom before initial load completes is preserved on suspend
    const navigatedCard = new PdfCard(
      ctx,
      { path: '/docs/overflow.pdf' },
      {
        loadPdf: () => new Promise(() => {}),
      },
    )
    navigatedCard.setZoom({ kind: 'scale', scale: 2.5 })
    const explicitState = navigatedCard.suspend()
    expect(explicitState).toMatchObject({
      v: 1,
      zoom: { kind: 'scale', scale: 2.5 },
    })
    navigatedCard.dispose()
  })

  it('keeps an existing zero-byte/invalid PDF as an in-card error during session restore while dropping missing ones', async () => {
    resetModulesForTests()
    const { platform } = createFakePlatform()
    const emptyErr = () => {
      const e = new Error('PDF file is empty or length is invalid')
      e.name = 'InvalidPDFException'
      return e
    }
    const missingErr = () => {
      const e = new Error('PDF unavailable (HTTP 404)')
      e.name = 'MissingPDFException'
      return e
    }

    registerModule({
      id: 'pdf',
      fileExtensions: ['pdf'],
      definition: pdfModuleDefinition({
        probePdf: async (url) => {
          const decoded = decodeURIComponent(url.replace(/^wbfile:\/\/localhost\//, ''))
          if (decoded === '/docs/empty.pdf') throw emptyErr()
          if (decoded === '/docs/gone.pdf') throw missingErr()
          return 1024
        },
        loadPdf: async (url) => {
          const decoded = decodeURIComponent(url.replace(/^wbfile:\/\/localhost\//, ''))
          if (decoded === '/docs/empty.pdf') throw emptyErr()
          throw missingErr()
        },
      }),
    })

    const mgr = new CardManager({
      platform,
      showError: () => {},
      showStatus: () => {},
    })
    const session: Session = {
      version: 1,
      workspaceRoot: '/docs',
      sidebar: { open: true, panel: 'home', homeTab: 'files' },
      stage: {
        type: 'split',
        id: 's1',
        dir: 'row',
        ratio: 0.5,
        a: { type: 'leaf', cardId: 'c1' },
        b: { type: 'leaf', cardId: 'c2' },
      },
      shelf: [],
      focused: 'c1',
      cards: {
        c1: { kind: 'pdf', path: '/docs/empty.pdf' },
        c2: { kind: 'pdf', path: '/docs/gone.pdf' },
      },
    }

    await mgr.restoreSession(session)
    await flushMicrotasks(20)

    // Existing zero-byte/corrupt PDF survives restore and displays an in-card error;
    // genuinely deleted PDF is dropped.
    expect(mgr.cards.map((c) => c.path())).toEqual(['/docs/empty.pdf'])
    const emptyCard = mgr.cards[0] as PdfCard
    expect(emptyCard.getErrorMessage()).toBeTruthy()

    for (const c of [...mgr.cards]) await mgr.close(c)
    resetModulesForTests()
  })

  it('preserves fullwidth punctuation on copy while still normalizing Kangxi radicals', async () => {
    const { platform } = createFakePlatform()
    const { doc } = createFakeDocument({ numPages: 2 })
    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(ctx, { path: '/docs/cjk.pdf' }, { loadPdf: async () => doc })
    card.mount(host)
    await flushMicrotasks(10)

    const scroller = host.querySelector<HTMLDivElement>('.wb-pdf-scroller')!
    const textNode = document.createTextNode('示例：中文（测试），内容')
    scroller.appendChild(textNode)

    const mockSelection = (text: string) =>
      vi.spyOn(window, 'getSelection').mockReturnValue({
        isCollapsed: false,
        anchorNode: textNode,
        toString: () => text,
      } as unknown as Selection)

    // Pure fullwidth punctuation must not be altered or intercepted.
    const spyPure = mockSelection('示例：中文（测试），内容！')
    let clipboardOut: string | null = null
    const pureEv = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(pureEv, 'clipboardData', {
      value: { setData: (_type: string, data: string) => (clipboardOut = data) },
    })
    scroller.dispatchEvent(pureEv)
    expect(pureEv.defaultPrevented).toBe(false)
    expect(clipboardOut).toBeNull()
    spyPure.mockRestore()

    // Mixed Kangxi radicals + fullwidth punctuation normalizes only the radicals.
    const spyMixed = mockSelection('示例：中\u2F42（\u2F64户），\u2F47志！')
    const mixedEv = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(mixedEv, 'clipboardData', {
      value: { setData: (_type: string, data: string) => (clipboardOut = data) },
    })
    scroller.dispatchEvent(mixedEv)
    expect(mixedEv.defaultPrevented).toBe(true)
    expect(clipboardOut).toBe('示例：中文（用户），日志！')
    spyMixed.mockRestore()

    card.dispose()
  })

  it('ignores .wb-stashhost scroll-to-0 resets across shelf stash and hibernation, while stage scroll to top still updates to page 1', async () => {
    const { platform, savedStates } = createFakePlatform()
    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(
      ctx,
      { path: '/docs/shelf-hibernation.pdf' },
      { loadPdf: async () => createFakeDocument({ numPages: 30 }).doc },
    )

    const stageSlot = document.createElement('div')
    stageSlot.className = 'wb-card-content'
    stageSlot.appendChild(host)
    document.body.appendChild(stageSlot)

    const stashHost = document.createElement('div')
    stashHost.className = 'wb-stashhost'
    document.body.appendChild(stashHost)

    try {
      card.mount(host)
      await flushMicrotasks(12)

      const scroller = host.querySelector<HTMLDivElement>('.wb-pdf-scroller')!
      // Match real WKWebView geometry where .wb-stashhost keeps nonzero dimensions.
      Object.defineProperty(scroller, 'clientWidth', { value: 860, configurable: true })
      Object.defineProperty(scroller, 'clientHeight', { value: 600, configurable: true })

      card.setZoom({ kind: 'scale', scale: 2.5 })
      card.locate({ page: 12 })
      expect(card.getPageNumber()).toBe(12)
      expect(card.getZoomMode()).toEqual({ kind: 'scale', scale: 2.5 })
      const expectedScrollTop = scroller.scrollTop
      expect(expectedScrollTop).toBeGreaterThan(0)

      // 1. Stash into .wb-stashhost: DOM adoption resets scrollTop to 0 and fires scroll.
      stashHost.appendChild(host)
      scroller.scrollTop = 0
      scroller.dispatchEvent(new Event('scroll'))
      card.updateVisiblePages()

      expect(card.getPageNumber()).toBe(12)

      // 2. Returning to stage without hibernation restores the saved scroll offset on focus.
      stageSlot.appendChild(host)
      card.focus()
      expect(card.getPageNumber()).toBe(12)
      expect(scroller.scrollTop).toBe(expectedScrollTop)

      // 3. Stash again, simulate DOM scroll reset to 0, then hibernate (shelf cap > 8).
      stashHost.appendChild(host)
      scroller.scrollTop = 0
      scroller.dispatchEvent(new Event('scroll'))
      const suspended = card.suspend() as {
        page: number
        zoom: { kind: string; scale?: number }
        scrollTop: number
      }
      expect(suspended).toBeTruthy()
      expect(suspended.page).toBe(12)
      expect(suspended.zoom).toEqual({ kind: 'scale', scale: 2.5 })
      expect(suspended.scrollTop).toBe(expectedScrollTop)
      const persisted = savedStates.get('doc:/docs/shelf-hibernation.pdf') as
        { page: number } | undefined
      expect(persisted?.page).toBe(12)

      // 4. Resume while still parked in .wb-stashhost (before React adopts host into stage),
      // then adopt into stage and focus (as Stage.tsx does on swapIn).
      card.resume(suspended)
      await flushMicrotasks(12)
      stageSlot.appendChild(host)
      scroller.scrollTop = 0
      card.focus()
      expect(card.getPageNumber()).toBe(12)
      expect(card.getZoomMode()).toEqual({ kind: 'scale', scale: 2.5 })
      expect(scroller.scrollTop).toBe(expectedScrollTop)

      // 5. Genuinely scrolling back to top on stage must still update currentPage to 1.
      scroller.scrollTop = 0
      scroller.dispatchEvent(new Event('scroll'))
      card.updateVisiblePages()
      expect(card.getPageNumber()).toBe(1)

      card.dispose()
    } finally {
      stageSlot.remove()
      stashHost.remove()
    }
  })

  it('shows selection toolbar with 4 colors, add-note, and excerpt button, persists highlight/edit/delete, and scales across zoom', async () => {
    const { platform, savedAnnotations } = createFakePlatform()
    const { doc } = createFakeDocument({
      numPages: 5,
      pageWidth: 600,
      pageHeight: 800,
      pageTextItems: {
        1: [
          {
            str: 'Prefix text selected highlight suffix text.',
            rect: [72, 700, 400, 716],
            hasEOL: true,
          },
        ],
      },
    })
    const events: string[] = []
    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(ctx, { path: '/docs/annot.pdf' }, { loadPdf: async () => doc })
    card.onChange((ev) => events.push(ev.type))
    card.mount(host)
    await flushMicrotasks(12)

    // Set scale to 1.0 for exact predictable geometry.
    card.setZoom({ kind: 'scale', scale: 1.0 })
    await flushMicrotasks(8)

    const slot = host.querySelector<HTMLDivElement>('[data-page-number="1"]')!
    const textSpan = slot.querySelector('.textLayer span')!
    const textNode = textSpan.firstChild!
    vi.spyOn(slot, 'getBoundingClientRect').mockReturnValue({
      left: 50,
      top: 20,
      right: 650,
      bottom: 820,
      width: 600,
      height: 800,
      x: 50,
      y: 20,
      toJSON: () => ({}),
    })

    const range = document.createRange()
    range.setStart(textNode, 12)
    range.setEnd(textNode, 30) // "selected highlight"
    ;(range as unknown as { getClientRects: () => DOMRectList }).getClientRects = () =>
      [
        { left: 150, top: 100, right: 350, bottom: 120, width: 200, height: 20 },
      ] as unknown as DOMRectList
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    const scroller = host.querySelector<HTMLDivElement>('.wb-pdf-scroller')!
    scroller.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))

    const selBar = host.querySelector<HTMLDivElement>('.wb-pdf-selbar')
    expect(selBar).toBeTruthy()
    expect(selBar!.querySelectorAll('.wb-pdf-swatch')).toHaveLength(4)
    const excerptBtn = selBar!.querySelector<HTMLButtonElement>('[data-action="excerpt"]')
    expect(excerptBtn).toBeTruthy()
    expect(excerptBtn!.hidden).toBe(false)

    // Click green swatch to create highlight
    selBar!.querySelector<HTMLButtonElement>('.wb-pdf-swatch[data-color="green"]')!.click()
    await flushMicrotasks(8)

    expect(savedAnnotations.size).toBe(1)
    const [created] = Array.from(savedAnnotations.values())
    expect(created.kind).toBe('highlight')
    expect(created.color).toBe('green')
    expect(created.pageIndex).toBe(0)
    expect(created.anchorJson.page).toBe(1)
    expect(created.anchorJson.rects).toEqual([[100, 700, 300, 720]])
    expect(created.anchorJson.quote.exact).toBe('selected highlight')
    expect(created.anchorJson.quote.prefix).toBe('Prefix text ')
    expect(created.anchorJson.quote.suffix).toBe(' suffix text.')
    expect(events).toContain('annotations')

    // Highlight rect rendered at 100% zoom
    let hlRect = host.querySelector<HTMLDivElement>('.wb-pdf-highlight-rect')!
    expect(hlRect).toBeTruthy()
    expect(hlRect.dataset.color).toBe('green')
    expect(hlRect.style.left).toBe('100px')
    expect(hlRect.style.top).toBe('80px')
    expect(hlRect.style.width).toBe('200px')
    expect(hlRect.style.height).toBe('20px')

    // Zoom to 200% -> highlight scales proportionally
    card.setZoom({ kind: 'scale', scale: 2.0 })
    await flushMicrotasks(8)
    hlRect = host.querySelector<HTMLDivElement>('.wb-pdf-highlight-rect')!
    expect(hlRect.style.left).toBe('200px')
    expect(hlRect.style.top).toBe('160px')
    expect(hlRect.style.width).toBe('400px')
    expect(hlRect.style.height).toBe('40px')

    // Click highlight -> edit popover opens; change color to pink and save note
    hlRect.click()
    const popover = host.querySelector<HTMLDivElement>('.wb-pdf-annot-popover')!
    expect(popover).toBeTruthy()
    popover.querySelector<HTMLButtonElement>('.wb-pdf-swatch[data-color="pink"]')!.click()
    await flushMicrotasks(6)
    expect(savedAnnotations.get(created.id)?.color).toBe('pink')

    const textarea = popover.querySelector<HTMLTextAreaElement>('.wb-pdf-annot-textarea')!
    textarea.value = 'Important theorem'
    popover.querySelector<HTMLButtonElement>('[data-action="save"]')!.click()
    await flushMicrotasks(8)

    const updated = savedAnnotations.get(created.id)!
    expect(updated.kind).toBe('note')
    expect(updated.color).toBe('pink')
    expect(updated.note).toBe('Important theorem')
    expect(card.annotations()[0]).toMatchObject({
      id: created.id,
      kind: 'note',
      color: 'pink',
      note: 'Important theorem',
    })

    // Locate annotation -> flashes highlight rect
    card.locate({ page: 1, annotationId: created.id })
    await flushMicrotasks(4)
    expect(
      host.querySelector('.wb-pdf-highlight-rect')?.classList.contains('wb-pdf-highlight-flash'),
    ).toBe(true)

    // Delete via popover
    host.querySelector<HTMLDivElement>('.wb-pdf-highlight-rect')!.click()
    host.querySelector<HTMLButtonElement>('.wb-pdf-annot-popover [data-action="delete"]')!.click()
    await flushMicrotasks(8)
    expect(savedAnnotations.size).toBe(0)
    expect(card.annotations()).toEqual([])
    expect(host.querySelector('.wb-pdf-highlight-rect')).toBeNull()

    card.dispose()
  })

  it('reloads annotations after move/rename hash reconciliation and relocates quotes on possiblyOutdated', async () => {
    const { platform, savedAnnotations, emitMetaUpdate } = createFakePlatform({
      metadataResolveDocument: async () => ({ id: 'prov-id', possiblyOutdated: false }),
    })

    // Pre-existing annotations stored under the original document id
    savedAnnotations.set('a-reloc', {
      id: 'a-reloc',
      documentId: 'orig-id',
      kind: 'highlight',
      color: 'yellow',
      pageIndex: 0,
      anchorJson: {
        v: 1,
        page: 1,
        rects: [[72, 700, 200, 714]],
        quote: {
          exact: 'relocatable phrase',
          prefix: 'Start ',
          suffix: ' end.',
        },
      },
      note: '',
      unlocated: false,
      createdAt: 1,
      updatedAt: 1,
    })
    savedAnnotations.set('a-missing', {
      id: 'a-missing',
      documentId: 'orig-id',
      kind: 'note',
      color: 'blue',
      pageIndex: 0,
      anchorJson: {
        v: 1,
        page: 1,
        rects: [[72, 650, 200, 664]],
        quote: {
          exact: 'deleted paragraph text',
          prefix: '',
          suffix: '',
        },
      },
      note: 'Old note',
      unlocated: false,
      createdAt: 2,
      updatedAt: 2,
    })

    // Revised PDF moved 'relocatable phrase' onto page 2 and removed 'deleted paragraph text'.
    const { doc } = createFakeDocument({
      numPages: 3,
      pageTextItems: {
        1: [{ str: 'Completely revised page one.', rect: [72, 720, 300, 734], hasEOL: true }],
        2: [{ str: 'Start relocatable phrase end.', rect: [90, 500, 310, 514], hasEOL: true }],
        3: [{ str: 'Page three.', rect: [72, 720, 150, 734], hasEOL: true }],
      },
    })

    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(ctx, { path: '/docs/moved.pdf' }, { loadPdf: async () => doc })
    card.mount(host)
    await flushMicrotasks(12)

    // Initially provisional id has 0 annotations
    expect(card.annotations()).toEqual([])

    // Background SHA-256 reconciliation resolves to orig-id AND flags possiblyOutdated = true
    emitMetaUpdate({
      id: 'orig-id',
      previousId: 'prov-id',
      path: '/docs/moved.pdf',
      possiblyOutdated: true,
    })
    await flushMicrotasks(20)

    const items = card.annotations()
    expect(items).toHaveLength(2)

    const relocated = items.find((i) => i.id === 'a-reloc')!
    expect(relocated.page).toBe(2)
    expect(relocated.unlocated).toBeUndefined()
    // Persisted back to SQLite with new pageIndex & rects
    const persistedReloc = savedAnnotations.get('a-reloc')!
    expect(persistedReloc.pageIndex).toBe(1)
    expect(persistedReloc.anchorJson.page).toBe(2)
    expect(persistedReloc.anchorJson.rects[0][1]).toBe(500)

    const missing = items.find((i) => i.id === 'a-missing')!
    expect(missing.unlocated).toBe(true)
    expect(card.isAnnotationUnlocated('a-missing')).toBe(true)
    // Unlocated annotation is not drawn at stale coordinates on page 1
    expect(host.querySelector('[data-annotation-id="a-missing"]')).toBeNull()

    card.dispose()
  })

  it('reloads annotations when same-id hash reconciliation applies pending imports', async () => {
    const { platform, savedAnnotations, emitMetaUpdate } = createFakePlatform({
      metadataResolveDocument: async () => ({ id: 'same-doc', possiblyOutdated: false }),
    })
    const { doc } = createFakeDocument({ numPages: 1 })
    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(ctx, { path: '/docs/new.pdf' }, { loadPdf: async () => doc })
    card.mount(host)
    await flushMicrotasks(12)
    expect(card.annotations()).toEqual([])

    savedAnnotations.set('ann-pending', {
      id: 'ann-pending',
      documentId: 'same-doc',
      kind: 'highlight',
      color: 'yellow',
      pageIndex: 0,
      anchorJson: {
        v: 1,
        page: 1,
        rects: [[72, 700, 200, 714]],
        quote: { exact: 'Page 1 text', prefix: '', suffix: '' },
      },
      note: '',
      unlocated: false,
      createdAt: 1,
      updatedAt: 1,
    })
    emitMetaUpdate({
      id: 'same-doc',
      previousId: 'same-doc',
      path: '/docs/new.pdf',
      possiblyOutdated: false,
    })
    await flushMicrotasks(12)

    expect(card.annotations().map((a) => a.id)).toContain('ann-pending')
    card.dispose()
  })

  it('restores annotations for a moved/renamed PDF when hash reconciliation arrives immediately or before resolve settles', async () => {
    // Subcase A: update event arrives immediately on the next microtask after resolve.
    {
      const savedAnnotations = new Map<string, AnnotationRecord>()
      savedAnnotations.set('a-moved-1', {
        id: 'a-moved-1',
        documentId: 'orig-doc-id',
        kind: 'note',
        color: 'yellow',
        pageIndex: 0,
        anchorJson: {
          v: 1,
          page: 1,
          rects: [[72, 700, 220, 716]],
          quote: { exact: 'Moved paper quote', prefix: '', suffix: '' },
        },
        note: 'Still here after rename',
        unlocated: false,
        createdAt: 1,
        updatedAt: 1,
      })

      const listeners = new Set<(ev: MetadataDocumentUpdatedEvent) => void>()
      const { platform } = createFakePlatform({
        onMetadataDocumentUpdated: (cb) => {
          listeners.add(cb)
          return () => listeners.delete(cb)
        },
        metadataResolveDocument: async () => {
          // Schedule reconciliation event immediately after resolution.
          queueMicrotask(() => {
            for (const l of listeners) {
              l({
                id: 'orig-doc-id',
                previousId: 'prov-doc-id',
                path: '/private/tmp/wb-i7/archive/renamed-paper.pdf',
                possiblyOutdated: false,
              })
            }
          })
          return { id: 'prov-doc-id', possiblyOutdated: false }
        },
        metadataAnnotationsList: async (docId) =>
          Array.from(savedAnnotations.values()).filter((a) => a.documentId === docId),
      })

      const { doc } = createFakeDocument({ numPages: 2 })
      const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
      const card = new PdfCard(
        ctx,
        { path: '/tmp/wb-i7/archive/renamed-paper.pdf' },
        { loadPdf: async () => doc },
      )
      card.mount(host)
      await flushMicrotasks(20)

      expect(card.annotations()).toHaveLength(1)
      expect(card.annotations()[0]).toMatchObject({
        id: 'a-moved-1',
        note: 'Still here after rename',
      })
      expect(host.querySelector('[data-annotation-id="a-moved-1"]')).toBeTruthy()
      card.dispose()
    }

    // Subcase B: update event arrives BEFORE metadataResolveDocument resolves
    // (simulating Rust background emit beating the invoke reply on macOS).
    {
      const savedAnnotations = new Map<string, AnnotationRecord>()
      savedAnnotations.set('a-moved-2', {
        id: 'a-moved-2',
        documentId: 'orig-doc-early',
        kind: 'highlight',
        color: 'green',
        pageIndex: 0,
        anchorJson: {
          v: 1,
          page: 1,
          rects: [[72, 680, 210, 696]],
          quote: { exact: 'Early emit quote', prefix: '', suffix: '' },
        },
        note: '',
        unlocated: false,
        createdAt: 1,
        updatedAt: 1,
      })

      const listeners = new Set<(ev: MetadataDocumentUpdatedEvent) => void>()
      const { platform } = createFakePlatform({
        onMetadataDocumentUpdated: (cb) => {
          listeners.add(cb)
          return () => listeners.delete(cb)
        },
        metadataResolveDocument: async () => {
          // Emit arrives synchronously BEFORE the invoke promise resolves, with
          // macOS canonicalized `/private/tmp/...` path differing from card path.
          for (const l of listeners) {
            l({
              id: 'orig-doc-early',
              previousId: 'prov-doc-early',
              path: '/private/tmp/wb-i7/archive/renamed-paper.pdf',
              possiblyOutdated: false,
            })
          }
          await Promise.resolve()
          return { id: 'prov-doc-early', possiblyOutdated: false }
        },
        metadataAnnotationsList: async (docId) =>
          Array.from(savedAnnotations.values()).filter((a) => a.documentId === docId),
      })

      const { doc } = createFakeDocument({ numPages: 2 })
      const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
      const card = new PdfCard(
        ctx,
        { path: '/tmp/wb-i7/archive/renamed-paper.pdf' },
        { loadPdf: async () => doc },
      )
      card.mount(host)
      await flushMicrotasks(20)

      expect(card.annotations()).toHaveLength(1)
      expect(card.annotations()[0]).toMatchObject({
        id: 'a-moved-2',
        color: 'green',
      })
      expect(host.querySelector('[data-annotation-id="a-moved-2"]')).toBeTruthy()
      card.dispose()
    }
  })

  it('inserts spaces across PDF text lines without trailing spaces so quote matches relocation', async () => {
    const { platform, savedAnnotations } = createFakePlatform()
    const page1Items: PdfTextItem[] = [
      { str: 'Intro line first', rect: [72, 700, 220, 716], hasEOL: true },
      { str: 'second line tail.', rect: [72, 680, 230, 696], hasEOL: true },
    ]
    const { doc } = createFakeDocument({
      numPages: 1,
      pageWidth: 600,
      pageHeight: 800,
      pageTextItems: { 1: page1Items },
    })
    // Override renderTextLayer to emit two separate line spans with distinct vertical rects
    // and NO trailing space on the first span (as pdf.js TextLayer does).
    const origGetPage = doc.getPage.bind(doc)
    doc.getPage = async (pageNumber: number) => {
      const page = await origGetPage(pageNumber)
      page.renderTextLayer = (container: HTMLElement) => {
        const s1 = document.createElement('span')
        s1.textContent = 'Intro line first'
        vi.spyOn(s1, 'getBoundingClientRect').mockReturnValue({
          left: 122,
          top: 104,
          right: 270,
          bottom: 120,
          width: 148,
          height: 16,
          x: 122,
          y: 104,
          toJSON: () => ({}),
        })
        const s2 = document.createElement('span')
        s2.textContent = 'second line tail.'
        vi.spyOn(s2, 'getBoundingClientRect').mockReturnValue({
          left: 122,
          top: 124,
          right: 280,
          bottom: 140,
          width: 158,
          height: 16,
          x: 122,
          y: 124,
          toJSON: () => ({}),
        })
        container.replaceChildren(s1, s2)
        return { promise: Promise.resolve(), cancel() {} }
      }
      return page
    }

    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(ctx, { path: '/docs/multiline.pdf' }, { loadPdf: async () => doc })
    card.mount(host)
    await flushMicrotasks(12)
    card.setZoom({ kind: 'scale', scale: 1.0 })
    await flushMicrotasks(8)

    const slot = host.querySelector<HTMLDivElement>('[data-page-number="1"]')!
    vi.spyOn(slot, 'getBoundingClientRect').mockReturnValue({
      left: 50,
      top: 20,
      right: 650,
      bottom: 820,
      width: 600,
      height: 800,
      x: 50,
      y: 20,
      toJSON: () => ({}),
    })

    const spans = slot.querySelectorAll('.textLayer span')
    const range = document.createRange()
    range.setStart(spans[0].firstChild!, 11) // "first"
    range.setEnd(spans[1].firstChild!, 11) // "second line"
    ;(range as unknown as { getClientRects: () => DOMRectList }).getClientRects = () =>
      [
        { left: 220, top: 104, right: 270, bottom: 120, width: 50, height: 16 },
        { left: 122, top: 124, right: 220, bottom: 140, width: 98, height: 16 },
      ] as unknown as DOMRectList
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    host
      .querySelector('.wb-pdf-scroller')!
      .dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    host
      .querySelector<HTMLButtonElement>('.wb-pdf-selbar .wb-pdf-swatch[data-color="yellow"]')!
      .click()
    await flushMicrotasks(8)

    const [saved] = Array.from(savedAnnotations.values())
    expect(saved.anchorJson.quote.exact).toBe('first second line')
    expect(saved.anchorJson.quote.prefix).toBe('Intro line ')
    expect(saved.anchorJson.quote.suffix).toBe(' tail.')

    // And the extracted anchor must relocate cleanly against the same PDF's text items!
    const { relocateAnnotationInPages } = await import('./annotations')
    const reloc = relocateAnnotationInPages(saved.anchorJson, new Map([[1, page1Items]]), 1)
    expect(reloc.status).toBe('relocated')

    card.dispose()
  })

  it('waits for metadataAnnotationsList to load before running or clearing pending relocation', async () => {
    let resolveList!: (items: AnnotationRecord[]) => void
    const upserted: AnnotationRecord[] = []

    const staleAnn: AnnotationRecord = {
      id: 'a-delayed',
      documentId: 'doc-outdated',
      kind: 'highlight',
      color: 'yellow',
      pageIndex: 0,
      anchorJson: {
        v: 1,
        page: 1,
        rects: [[72, 700, 200, 714]],
        quote: { exact: 'relocated target', prefix: 'Before ', suffix: ' after.' },
      },
      note: '',
      unlocated: false,
      createdAt: 1,
      updatedAt: 1,
    }

    const { platform } = createFakePlatform({
      metadataResolveDocument: async () => ({ id: 'doc-outdated', possiblyOutdated: true }),
      metadataAnnotationsList: () =>
        new Promise<AnnotationRecord[]>((resolve) => {
          resolveList = resolve
        }),
      metadataAnnotationUpsert: async (input) => {
        const rec: AnnotationRecord = {
          id: input.id ?? 'a-delayed',
          documentId: input.documentId,
          kind: input.kind,
          color: input.color,
          pageIndex: input.pageIndex,
          anchorJson: input.anchorJson,
          note: input.note,
          unlocated: input.unlocated ?? false,
          createdAt: 1,
          updatedAt: 2,
        }
        upserted.push(rec)
        return rec
      },
    })

    const { doc } = createFakeDocument({
      numPages: 2,
      pageTextItems: {
        1: [{ str: 'Before relocated target after.', rect: [80, 480, 320, 494], hasEOL: true }],
      },
    })

    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(ctx, { path: '/docs/delayed.pdf' }, { loadPdf: async () => doc })
    card.mount(host)
    // Document finishes loading while metadataAnnotationsList is still pending!
    await flushMicrotasks(16)
    expect(card.isDocumentLoaded()).toBe(true)
    expect(upserted).toHaveLength(0)

    // Now metadataAnnotationsList resolves with the outdated annotation.
    resolveList([staleAnn])
    await flushMicrotasks(20)

    // Relocation MUST run and persist the updated coordinates (y=480..494).
    expect(upserted).toHaveLength(1)
    expect(upserted[0].anchorJson.rects[0][1]).toBe(480)
    expect(card.getAnnotationRecords()[0].anchorJson.rects[0][1]).toBe(480)

    card.dispose()
  })

  it('does not resurrect an annotation deleted while relocation is in flight', async () => {
    let releaseTextItems!: () => void
    const textGate = new Promise<void>((resolve) => {
      releaseTextItems = resolve
    })

    const { platform, savedAnnotations } = createFakePlatform({
      metadataResolveDocument: async () => ({ id: 'doc-del-race', possiblyOutdated: true }),
    })
    savedAnnotations.set('a-del', {
      id: 'a-del',
      documentId: 'doc-del-race',
      kind: 'highlight',
      color: 'yellow',
      pageIndex: 0,
      anchorJson: {
        v: 1,
        page: 1,
        rects: [[72, 700, 200, 714]],
        quote: { exact: 'to be deleted', prefix: 'Start ', suffix: ' end.' },
      },
      note: '',
      unlocated: false,
      createdAt: 1,
      updatedAt: 1,
    })

    const { doc } = createFakeDocument({
      numPages: 1,
      pageTextItems: {
        1: [{ str: 'Start to be deleted end.', rect: [80, 500, 260, 514], hasEOL: true }],
      },
    })
    const origGetPage = doc.getPage.bind(doc)
    doc.getPage = async (pageNum: number) => {
      const page = await origGetPage(pageNum)
      const origGetText = page.getTextItems!.bind(page)
      page.getTextItems = async () => {
        await textGate
        return origGetText()
      }
      return page
    }

    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(ctx, { path: '/docs/del-race.pdf' }, { loadPdf: async () => doc })
    card.mount(host)
    await flushMicrotasks(16)

    // Relocation is paused awaiting getTextItems. User deletes the annotation now.
    expect(await card.deleteAnnotation('a-del')).toBe(true)
    expect(savedAnnotations.has('a-del')).toBe(false)

    // Let relocation finish.
    releaseTextItems()
    await flushMicrotasks(20)

    // Deleted annotation must NOT be resurrected in DB or in memory.
    expect(savedAnnotations.has('a-del')).toBe(false)
    expect(card.annotations()).toEqual([])

    card.dispose()

    // Case B: delete queued while relocation is already mid-batch (upserting annotation 1) -> must not resurrect annotation 2.
    {
      let releaseFirstUpsert!: () => void
      const firstUpsertGate = new Promise<void>((resolve) => {
        releaseFirstUpsert = resolve
      })
      const upsertedIds: string[] = []
      const store = new Map<string, AnnotationRecord>([
        [
          'a-batch-1',
          {
            id: 'a-batch-1',
            documentId: 'doc-del-batch',
            kind: 'highlight',
            color: 'yellow',
            pageIndex: 0,
            anchorJson: {
              v: 1,
              page: 1,
              rects: [[72, 700, 150, 714]],
              quote: { exact: 'first item', prefix: '', suffix: '' },
            },
            note: '',
            unlocated: false,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        [
          'a-batch-2',
          {
            id: 'a-batch-2',
            documentId: 'doc-del-batch',
            kind: 'highlight',
            color: 'green',
            pageIndex: 0,
            anchorJson: {
              v: 1,
              page: 1,
              rects: [[72, 660, 160, 674]],
              quote: { exact: 'second item', prefix: '', suffix: '' },
            },
            note: '',
            unlocated: false,
            createdAt: 2,
            updatedAt: 2,
          },
        ],
      ])

      const { platform: p2 } = createFakePlatform({
        metadataResolveDocument: async () => ({ id: 'doc-del-batch', possiblyOutdated: true }),
        metadataAnnotationsList: async (docId) =>
          Array.from(store.values()).filter((a) => a.documentId === docId),
        metadataAnnotationUpsert: async (input) => {
          const id = input.id ?? 'x'
          upsertedIds.push(id)
          if (id === 'a-batch-1') await firstUpsertGate
          const rec: AnnotationRecord = {
            id,
            documentId: input.documentId,
            kind: input.kind,
            color: input.color,
            pageIndex: input.pageIndex,
            anchorJson: input.anchorJson,
            note: input.note,
            unlocated: input.unlocated ?? store.get(id)?.unlocated ?? false,
            createdAt: store.get(id)?.createdAt ?? 1,
            updatedAt: 99,
          }
          store.set(id, rec)
          return rec
        },
        metadataAnnotationDelete: async (id) => {
          store.delete(id)
        },
      })

      const { doc: doc2 } = createFakeDocument({
        numPages: 1,
        pageTextItems: {
          1: [
            { str: 'first item', rect: [80, 520, 160, 534], hasEOL: true },
            { str: 'second item', rect: [80, 480, 170, 494], hasEOL: true },
          ],
        },
      })

      const card2 = new PdfCard(
        { platform: p2, showError: () => {}, showStatus: () => {} },
        { path: '/docs/del-batch.pdf' },
        { loadPdf: async () => doc2 },
      )
      card2.mount(host)
      await flushMicrotasks(20)
      expect(upsertedIds).toEqual(['a-batch-1'])

      // Delete a-batch-2 while a-batch-1's relocation upsert is in flight.
      const delPromise = card2.deleteAnnotation('a-batch-2')
      releaseFirstUpsert()
      expect(await delPromise).toBe(true)
      await flushMicrotasks(20)

      expect(store.has('a-batch-2')).toBe(false)
      expect(upsertedIds).toEqual(['a-batch-1'])
      expect(card2.annotations().map((a) => a.id)).toEqual(['a-batch-1'])
      card2.dispose()
    }
  })

  it('does not overwrite concurrent user color/note edits during relocation and serializes queued edits after relocation', async () => {
    // Case A: user edit finishes while relocation is still reading page text -> relocation must not overwrite.
    {
      let releaseTextItems!: () => void
      const textGate = new Promise<void>((resolve) => {
        releaseTextItems = resolve
      })

      const { platform, savedAnnotations } = createFakePlatform({
        metadataResolveDocument: async () => ({ id: 'doc-edit-a', possiblyOutdated: true }),
      })
      savedAnnotations.set('a-edit', {
        id: 'a-edit',
        documentId: 'doc-edit-a',
        kind: 'highlight',
        color: 'yellow',
        pageIndex: 0,
        anchorJson: {
          v: 1,
          page: 1,
          rects: [[72, 700, 200, 714]],
          quote: { exact: 'edited target', prefix: 'Lead ', suffix: ' tail.' },
        },
        note: '',
        unlocated: false,
        createdAt: 1,
        updatedAt: 1,
      })

      const { doc } = createFakeDocument({
        numPages: 1,
        pageTextItems: {
          1: [{ str: 'Lead edited target tail.', rect: [80, 500, 260, 514], hasEOL: true }],
        },
      })
      const origGetPage = doc.getPage.bind(doc)
      doc.getPage = async (pageNum: number) => {
        const page = await origGetPage(pageNum)
        const origGetText = page.getTextItems!.bind(page)
        page.getTextItems = async () => {
          await textGate
          return origGetText()
        }
        return page
      }

      const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
      const card = new PdfCard(ctx, { path: '/docs/edit-a.pdf' }, { loadPdf: async () => doc })
      card.mount(host)
      await flushMicrotasks(16)

      await card.updateAnnotation('a-edit', { color: 'pink', note: 'User note', kind: 'note' })
      releaseTextItems()
      await flushMicrotasks(20)

      const persisted = savedAnnotations.get('a-edit')!
      expect(persisted.color).toBe('pink')
      expect(persisted.note).toBe('User note')
      expect(persisted.kind).toBe('note')
      expect(persisted.anchorJson.rects[0][1]).toBe(500)
      expect(persisted.unlocated).toBe(false)
      expect(card.annotations()[0]).toMatchObject({
        color: 'pink',
        note: 'User note',
        kind: 'note',
      })
      card.dispose()
    }

    // Case B: user edit is triggered while relocation upsert is already in flight -> serialized after relocation so user edit wins AND keeps relocated rects.
    {
      let releaseRelocUpsert!: () => void
      const upsertGate = new Promise<void>((resolve) => {
        releaseRelocUpsert = resolve
      })
      let upsertCount = 0

      const savedAnnotations = new Map<string, AnnotationRecord>()
      savedAnnotations.set('a-edit-b', {
        id: 'a-edit-b',
        documentId: 'doc-edit-b',
        kind: 'highlight',
        color: 'yellow',
        pageIndex: 0,
        anchorJson: {
          v: 1,
          page: 1,
          rects: [[72, 700, 200, 714]],
          quote: { exact: 'queued target', prefix: 'Lead ', suffix: ' tail.' },
        },
        note: '',
        unlocated: false,
        createdAt: 1,
        updatedAt: 1,
      })

      const { platform } = createFakePlatform({
        metadataResolveDocument: async () => ({ id: 'doc-edit-b', possiblyOutdated: true }),
        metadataAnnotationsList: async (docId) =>
          Array.from(savedAnnotations.values()).filter((a) => a.documentId === docId),
        metadataAnnotationUpsert: async (input) => {
          upsertCount++
          if (upsertCount === 1) {
            await upsertGate
          }
          const id = input.id ?? 'a-edit-b'
          const prev = savedAnnotations.get(id)
          const rec: AnnotationRecord = {
            id,
            documentId: input.documentId,
            kind: input.kind,
            color: input.color,
            pageIndex: input.pageIndex,
            anchorJson: input.anchorJson,
            note: input.note,
            unlocated: input.unlocated ?? prev?.unlocated ?? false,
            createdAt: prev?.createdAt ?? 1,
            updatedAt: 100 + upsertCount,
          }
          savedAnnotations.set(rec.id, rec)
          return rec
        },
      })

      const { doc } = createFakeDocument({
        numPages: 1,
        pageTextItems: {
          1: [{ str: 'Lead queued target tail.', rect: [80, 460, 260, 474], hasEOL: true }],
        },
      })

      const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
      const card = new PdfCard(ctx, { path: '/docs/edit-b.pdf' }, { loadPdf: async () => doc })
      card.mount(host)
      await flushMicrotasks(20)
      // Relocation's upsert #1 is now in flight.
      expect(upsertCount).toBe(1)

      // User starts an edit while relocation upsert is paused.
      const userEditPromise = card.updateAnnotation('a-edit-b', {
        color: 'blue',
        note: 'Queued user edit',
        kind: 'note',
      })
      await flushMicrotasks(4)
      // Serialized queue must NOT send user's upsert until relocation's upsert finishes.
      expect(upsertCount).toBe(1)

      releaseRelocUpsert()
      await userEditPromise
      await flushMicrotasks(12)

      expect(upsertCount).toBe(2)
      const finalRec = savedAnnotations.get('a-edit-b')!
      expect(finalRec.color).toBe('blue')
      expect(finalRec.note).toBe('Queued user edit')
      expect(finalRec.kind).toBe('note')
      expect(finalRec.anchorJson.rects[0][1]).toBe(460)
      card.dispose()
    }
  })

  it('keeps the annotation popover open with unsaved draft text while scrolling and repositions it without auto-saving', async () => {
    const { platform, savedAnnotations } = createFakePlatform()
    savedAnnotations.set('a-scroll', {
      id: 'a-scroll',
      documentId: 'doc:/docs/scroll-draft.pdf',
      kind: 'highlight',
      color: 'yellow',
      pageIndex: 0,
      anchorJson: {
        v: 1,
        page: 1,
        rects: [[72, 700, 220, 716]],
        quote: { exact: 'Scrollable quote', prefix: '', suffix: '' },
      },
      note: 'Original note',
      unlocated: false,
      createdAt: 1,
      updatedAt: 1,
    })

    const { doc } = createFakeDocument({ numPages: 5, pageWidth: 600, pageHeight: 800 })
    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(ctx, { path: '/docs/scroll-draft.pdf' }, { loadPdf: async () => doc })
    card.mount(host)
    await flushMicrotasks(16)

    const scroller = host.querySelector<HTMLDivElement>('.wb-pdf-scroller')!
    Object.defineProperty(scroller, 'clientWidth', { value: 800, configurable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 600, configurable: true })

    // Click highlight to open edit popover and type an unsaved draft.
    const hl = host.querySelector<HTMLDivElement>('.wb-pdf-highlight-rect')!
    hl.click()
    const popover = host.querySelector<HTMLDivElement>('.wb-pdf-annot-popover')!
    expect(popover).toBeTruthy()
    const textarea = popover.querySelector<HTMLTextAreaElement>('.wb-pdf-annot-textarea')!
    textarea.value = 'Unsaved work-in-progress draft'

    // Simulate user scrolling the PDF.
    scroller.scrollTop = 240
    scroller.dispatchEvent(new Event('scroll'))
    await flushMicrotasks(4)

    // Popover and textarea must remain mounted with the exact draft text, and NOT auto-saved.
    const popoverAfter = host.querySelector<HTMLDivElement>('.wb-pdf-annot-popover')
    expect(popoverAfter).toBe(popover)
    const textareaAfter =
      popoverAfter!.querySelector<HTMLTextAreaElement>('.wb-pdf-annot-textarea')!
    expect(textareaAfter.value).toBe('Unsaved work-in-progress draft')
    expect(savedAnnotations.get('a-scroll')!.note).toBe('Original note')

    // Clicking Cancel discards the draft without saving.
    popoverAfter!.querySelector<HTMLButtonElement>('[data-action="cancel"]')!.click()
    await flushMicrotasks(4)
    expect(host.querySelector('.wb-pdf-annot-popover')).toBeNull()
    expect(savedAnnotations.get('a-scroll')!.note).toBe('Original note')

    card.dispose()
  })

  it('opens edit popover when locating an unlocated annotation so user can edit note/color or delete it', async () => {
    const statuses: string[] = []
    const { platform, savedAnnotations } = createFakePlatform({
      metadataResolveDocument: async () => ({ id: 'doc-unloc-edit', possiblyOutdated: true }),
    })
    savedAnnotations.set('a-unloc', {
      id: 'a-unloc',
      documentId: 'doc-unloc-edit',
      kind: 'note',
      color: 'yellow',
      pageIndex: 1,
      anchorJson: {
        v: 1,
        page: 2,
        rects: [[72, 600, 200, 614]],
        quote: { exact: 'removed sentence no longer in pdf', prefix: '', suffix: '' },
      },
      note: 'Original unlocated note',
      unlocated: false,
      createdAt: 1,
      updatedAt: 1,
    })

    const { doc } = createFakeDocument({
      numPages: 3,
      pageTextItems: {
        1: [{ str: 'Page one text.', rect: [72, 700, 200, 714], hasEOL: true }],
        2: [{ str: 'Rewritten page two.', rect: [72, 700, 200, 714], hasEOL: true }],
        3: [{ str: 'Page three text.', rect: [72, 700, 200, 714], hasEOL: true }],
      },
    })

    const ctx: CardContext = {
      platform,
      showError: () => {},
      showStatus: (msg) => statuses.push(msg),
    }
    const card = new PdfCard(ctx, { path: '/docs/unloc.pdf' }, { loadPdf: async () => doc })
    card.mount(host)
    await flushMicrotasks(24)

    expect(card.isAnnotationUnlocated('a-unloc')).toBe(true)
    expect(host.querySelector('[data-annotation-id="a-unloc"]')).toBeNull()

    // Sidebar click calls card.locate({ page: 2, annotationId: 'a-unloc' }).
    card.locate({ page: 2, annotationId: 'a-unloc' })
    expect(card.getPageNumber()).toBe(2)
    expect(statuses.length).toBeGreaterThan(0)

    const popover = host.querySelector<HTMLDivElement>('.wb-pdf-annot-popover')
    expect(popover).toBeTruthy()
    expect(popover!.querySelector('.wb-annots-unlocated')).toBeTruthy()

    // User edits color and note while still unlocated.
    popover!.querySelector<HTMLButtonElement>('.wb-pdf-swatch[data-color="blue"]')!.click()
    await flushMicrotasks(6)
    const textarea = popover!.querySelector<HTMLTextAreaElement>('.wb-pdf-annot-textarea')!
    textarea.value = 'Updated unlocated note'
    popover!.querySelector<HTMLButtonElement>('[data-action="save"]')!.click()
    await flushMicrotasks(8)

    expect(savedAnnotations.get('a-unloc')).toMatchObject({
      color: 'blue',
      note: 'Updated unlocated note',
      kind: 'note',
    })
    expect(card.isAnnotationUnlocated('a-unloc')).toBe(true)

    // Re-locate and delete the unlocated annotation.
    card.locate({ page: 2, annotationId: 'a-unloc' })
    host.querySelector<HTMLButtonElement>('.wb-pdf-annot-popover [data-action="delete"]')!.click()
    await flushMicrotasks(8)

    expect(savedAnnotations.has('a-unloc')).toBe(false)
    expect(card.annotations()).toEqual([])
    expect(card.isAnnotationUnlocated('a-unloc')).toBe(false)

    card.dispose()
  })

  it('clamps annotation popover inside narrow split card width', async () => {
    const { platform, savedAnnotations } = createFakePlatform()
    savedAnnotations.set('a-narrow', {
      id: 'a-narrow',
      documentId: 'doc:/docs/narrow.pdf',
      kind: 'highlight',
      color: 'yellow',
      pageIndex: 0,
      anchorJson: {
        v: 1,
        page: 1,
        rects: [[220, 700, 320, 716]],
        quote: { exact: 'Narrow split highlight', prefix: '', suffix: '' },
      },
      note: '',
      unlocated: false,
      createdAt: 1,
      updatedAt: 1,
    })

    const { doc } = createFakeDocument({ numPages: 1, pageWidth: 600, pageHeight: 800 })
    const card = new PdfCard(
      { platform, showError: () => {}, showStatus: () => {} },
      { path: '/docs/narrow.pdf' },
      { loadPdf: async () => doc },
    )
    card.mount(host)
    await flushMicrotasks(16)

    const rootEl = host.querySelector<HTMLDivElement>('.wb-pdf-root')!
    vi.spyOn(rootEl, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 200,
      bottom: 500,
      width: 200,
      height: 500,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    host.querySelector<HTMLDivElement>('.wb-pdf-highlight-rect')!.click()
    const popover = host.querySelector<HTMLDivElement>('.wb-pdf-annot-popover')!
    expect(popover).toBeTruthy()
    expect(Number.parseInt(popover.style.left, 10)).toBe(8)

    card.dispose()
  })

  it('persists unlocated=true across reopen, preserves unlocated on normal edit, and clears to false on later successful relocation', async () => {
    let outdated = true
    const { platform, savedAnnotations } = createFakePlatform({
      metadataResolveDocument: async () => ({
        id: 'doc-unloc-persist',
        possiblyOutdated: outdated,
      }),
    })
    savedAnnotations.set('a-persist', {
      id: 'a-persist',
      documentId: 'doc-unloc-persist',
      kind: 'note',
      color: 'yellow',
      pageIndex: 0,
      anchorJson: {
        v: 1,
        page: 1,
        rects: [[72, 700, 200, 714]],
        quote: { exact: 'vanished clause', prefix: 'Alpha ', suffix: ' omega.' },
      },
      note: 'Keep this note',
      unlocated: false,
      createdAt: 1,
      updatedAt: 1,
    })

    // 1. Open replaced PDF where quote is missing -> relocation fails and persists unlocated = true.
    const { doc: docMissing } = createFakeDocument({
      numPages: 1,
      pageTextItems: {
        1: [{ str: 'Completely different page text.', rect: [72, 700, 300, 714], hasEOL: true }],
      },
    })
    const card1 = new PdfCard(
      { platform, showError: () => {}, showStatus: () => {} },
      { path: '/docs/persist-unloc.pdf' },
      { loadPdf: async () => docMissing },
    )
    card1.mount(host)
    await flushMicrotasks(24)

    expect(savedAnnotations.get('a-persist')!.unlocated).toBe(true)
    expect(card1.annotations()[0].unlocated).toBe(true)
    expect(host.querySelector('[data-annotation-id="a-persist"]')).toBeNull()

    // Normal edit preserves unlocated = true in persistence.
    await card1.updateAnnotation('a-persist', { color: 'pink', note: 'Edited while unlocated' })
    expect(savedAnnotations.get('a-persist')).toMatchObject({
      color: 'pink',
      note: 'Edited while unlocated',
      unlocated: true,
    })
    card1.dispose()

    // 2. Reopen same replaced PDF (possiblyOutdated = false): must still show unlocated and NOT draw stale highlight.
    outdated = false
    const card2 = new PdfCard(
      { platform, showError: () => {}, showStatus: () => {} },
      { path: '/docs/persist-unloc.pdf' },
      { loadPdf: async () => docMissing },
    )
    card2.mount(host)
    await flushMicrotasks(20)

    expect(card2.isAnnotationUnlocated('a-persist')).toBe(true)
    expect(card2.annotations()[0]).toMatchObject({
      id: 'a-persist',
      color: 'pink',
      note: 'Edited while unlocated',
      unlocated: true,
    })
    expect(host.querySelector('[data-annotation-id="a-persist"]')).toBeNull()
    card2.dispose()

    // 3. Reopen with a new revision (possiblyOutdated = true) where the quote reappears -> relocates and clears unlocated to false.
    outdated = true
    const { doc: docRestored } = createFakeDocument({
      numPages: 1,
      pageTextItems: {
        1: [{ str: 'Alpha vanished clause omega.', rect: [90, 520, 310, 534], hasEOL: true }],
      },
    })
    const card3 = new PdfCard(
      { platform, showError: () => {}, showStatus: () => {} },
      { path: '/docs/persist-unloc.pdf' },
      { loadPdf: async () => docRestored },
    )
    card3.mount(host)
    await flushMicrotasks(24)

    const finalSaved = savedAnnotations.get('a-persist')!
    expect(finalSaved.unlocated).toBe(false)
    expect(finalSaved.anchorJson.rects[0][1]).toBe(520)
    expect(card3.isAnnotationUnlocated('a-persist')).toBe(false)
    expect(card3.annotations()[0].unlocated).toBeUndefined()
    expect(host.querySelector('[data-annotation-id="a-persist"]')).toBeTruthy()
    card3.dispose()
  })

  it('drains queued user update and delete writes when closing a PDF card while relocation is in flight', async () => {
    resetModulesForTests()
    let releaseRelocUpsert!: () => void
    const relocGate = new Promise<void>((resolve) => {
      releaseRelocUpsert = resolve
    })
    let upsertCalls = 0
    const store = new Map<string, AnnotationRecord>([
      [
        'a-close-upd',
        {
          id: 'a-close-upd',
          documentId: 'doc-close-drain',
          kind: 'highlight',
          color: 'yellow',
          pageIndex: 0,
          anchorJson: {
            v: 1,
            page: 1,
            rects: [[72, 700, 200, 714]],
            quote: { exact: 'keep and edit', prefix: '', suffix: '' },
          },
          note: '',
          unlocated: false,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      [
        'a-close-del',
        {
          id: 'a-close-del',
          documentId: 'doc-close-drain',
          kind: 'highlight',
          color: 'green',
          pageIndex: 0,
          anchorJson: {
            v: 1,
            page: 1,
            rects: [[72, 660, 200, 674]],
            quote: { exact: 'remove before close', prefix: '', suffix: '' },
          },
          note: '',
          unlocated: false,
          createdAt: 2,
          updatedAt: 2,
        },
      ],
    ])

    const { platform } = createFakePlatform({
      metadataResolveDocument: async () => ({ id: 'doc-close-drain', possiblyOutdated: true }),
      metadataAnnotationsList: async (docId) =>
        Array.from(store.values()).filter((a) => a.documentId === docId),
      metadataAnnotationUpsert: async (input) => {
        upsertCalls++
        if (upsertCalls === 1) await relocGate
        const id = input.id ?? `ann-${upsertCalls}`
        const prev = store.get(id)
        const rec: AnnotationRecord = {
          id,
          documentId: input.documentId,
          kind: input.kind,
          color: input.color,
          pageIndex: input.pageIndex,
          anchorJson: input.anchorJson,
          note: input.note,
          unlocated: input.unlocated ?? prev?.unlocated ?? false,
          createdAt: prev?.createdAt ?? 10,
          updatedAt: 100 + upsertCalls,
        }
        store.set(id, rec)
        return rec
      },
      metadataAnnotationDelete: async (id) => {
        store.delete(id)
      },
    })

    const { doc } = createFakeDocument({
      numPages: 1,
      pageTextItems: {
        1: [
          { str: 'keep and edit', rect: [80, 500, 210, 514], hasEOL: true },
          { str: 'remove before close', rect: [80, 460, 240, 474], hasEOL: true },
        ],
      },
    })

    registerModule({
      id: 'pdf',
      fileExtensions: ['pdf'],
      definition: {
        id: 'pdf',
        cardKinds: [
          {
            kind: 'pdf',
            category: 'reader',
            fileExtensions: ['pdf'],
            create: async (ctx, input) => new PdfCard(ctx, input, { loadPdf: async () => doc }),
          },
        ],
      },
    })

    const mgr = new CardManager({ platform, showError: () => {}, showStatus: () => {} })
    const card = (await mgr.open('/docs/close-drain.pdf')) as PdfCard
    await flushMicrotasks(20)
    // Relocation upsert #1 is now paused in flight.
    expect(upsertCalls).toBe(1)

    // User edits a-close-upd, deletes a-close-del, creates a new highlight, and immediately closes the card.
    const updPromise = card.updateAnnotation('a-close-upd', {
      color: 'pink',
      note: 'Saved right before close',
      kind: 'note',
    })
    const delPromise = card.deleteAnnotation('a-close-del')
    const createPromise = card.createAnnotation(
      {
        v: 1,
        page: 1,
        rects: [[90, 420, 180, 434]],
        quote: { exact: 'fresh highlight', prefix: '', suffix: '' },
      },
      'highlight',
      'blue',
      '',
    )
    const closePromise = mgr.close(card)

    // Release relocation gate; close() must wait until all queued user writes finish before disposing.
    releaseRelocUpsert()
    const [closed, updated, deleted, created] = await Promise.all([
      closePromise,
      updPromise,
      delPromise,
      createPromise,
    ])
    expect(closed).toBe(true)
    expect(updated).not.toBeNull()
    expect(deleted).toBe(true)
    expect(created).not.toBeNull()

    expect(store.get('a-close-upd')).toMatchObject({
      color: 'pink',
      note: 'Saved right before close',
      kind: 'note',
    })
    expect(store.has('a-close-del')).toBe(false)
    expect(store.has(created!.id)).toBe(true)
    expect(store.get(created!.id)).toMatchObject({ color: 'blue', kind: 'highlight' })

    resetModulesForTests()
  })

  it('omits unlocated on normal edit so a stale copy cannot clear unlocated=true persisted by another copy', async () => {
    const upsertInputs: Array<{ id?: string; unlocated?: boolean }> = []
    const store = new Map<string, AnnotationRecord>([
      [
        'a-shared',
        {
          id: 'a-shared',
          documentId: 'doc-shared-hash',
          kind: 'highlight',
          color: 'yellow',
          pageIndex: 0,
          anchorJson: {
            v: 1,
            page: 1,
            rects: [[72, 700, 200, 714]],
            quote: { exact: 'shared text', prefix: '', suffix: '' },
          },
          note: '',
          unlocated: false,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    ])

    const { platform } = createFakePlatform({
      metadataResolveDocument: async () => ({ id: 'doc-shared-hash', possiblyOutdated: false }),
      metadataAnnotationsList: async (docId) =>
        Array.from(store.values()).filter((a) => a.documentId === docId),
      metadataAnnotationUpsert: async (input) => {
        upsertInputs.push({ id: input.id, unlocated: input.unlocated })
        const id = input.id ?? 'a-shared'
        const prev = store.get(id)
        const rec: AnnotationRecord = {
          id,
          documentId: input.documentId,
          kind: input.kind,
          color: input.color,
          pageIndex: input.pageIndex,
          anchorJson: input.anchorJson,
          note: input.note,
          unlocated: input.unlocated ?? prev?.unlocated ?? false,
          createdAt: prev?.createdAt ?? 1,
          updatedAt: Date.now(),
        }
        store.set(id, rec)
        return rec
      },
    })

    const { doc } = createFakeDocument({ numPages: 1 })
    const staleCard = new PdfCard(
      { platform, showError: () => {}, showStatus: () => {} },
      { path: '/docs/copy-a.pdf' },
      { loadPdf: async () => doc },
    )
    staleCard.mount(host)
    await flushMicrotasks(16)
    // Stale copy loaded while unlocated was still false.
    expect(staleCard.isAnnotationUnlocated('a-shared')).toBe(false)

    // Meanwhile another copy's relocation persisted unlocated=true in SQLite.
    store.set('a-shared', { ...store.get('a-shared')!, unlocated: true })

    // User edits note/color on staleCard -> must omit unlocated so DB keeps unlocated=true.
    await staleCard.updateAnnotation('a-shared', {
      color: 'pink',
      note: 'Edited from stale copy',
      kind: 'note',
    })
    expect(upsertInputs).toHaveLength(1)
    expect(upsertInputs[0].unlocated).toBeUndefined()
    expect(store.get('a-shared')).toMatchObject({
      color: 'pink',
      note: 'Edited from stale copy',
      unlocated: true,
    })

    staleCard.dispose()
  })

  it('uses PDF page coordinates for cross-span quote spacing on 90-degree rotated pages', async () => {
    const { platform, savedAnnotations } = createFakePlatform()
    // 90-degree rotated page: natural PDF media box 600x800 maps to 800x600 viewport
    // via transform [0, scale, scale, 0, 0, 0] (PDF x -> screen y, PDF y -> screen x).
    const page1Items: PdfTextItem[] = [
      { str: 'micro', rect: [72, 700, 120, 714], hasEOL: false },
      { str: 'scope', rect: [120, 700, 168, 714], hasEOL: true },
      { str: 'optics', rect: [72, 676, 130, 690], hasEOL: true },
    ]
    const { doc } = createFakeDocument({
      numPages: 1,
      pageWidth: 800,
      pageHeight: 600,
      pageTextItems: { 1: page1Items },
    })

    const slotLeft = 50
    const slotTop = 20
    const origGetPage = doc.getPage.bind(doc)
    doc.getPage = async (pageNumber: number) => {
      const page = await origGetPage(pageNumber)
      page.getViewport = (scale: number) => ({
        width: 800 * scale,
        height: 600 * scale,
        transform: [0, scale, scale, 0, 0, 0] as const,
      })
      page.renderTextLayer = (container: HTMLElement) => {
        const makeSpan = (
          text: string,
          left: number,
          top: number,
          right: number,
          bottom: number,
        ) => {
          const span = document.createElement('span')
          span.textContent = text
          vi.spyOn(span, 'getBoundingClientRect').mockReturnValue({
            left,
            top,
            right,
            bottom,
            width: right - left,
            height: bottom - top,
            x: left,
            y: top,
            toJSON: () => ({}),
          })
          return span
        }
        // Under [0, 1, 1, 0, 0, 0], PDF [x1, y1, x2, y2] -> screen [slotLeft + y1, slotTop + x1, slotLeft + y2, slotTop + x2].
        // "micro" and "scope" are on the SAME PDF line (y=[700,714]) with adjacent PDF x ([72,120] and [120,168]),
        // so their screen Y differs by 48px!
        const s1 = makeSpan('micro', slotLeft + 700, slotTop + 72, slotLeft + 714, slotTop + 120)
        const s2 = makeSpan('scope', slotLeft + 700, slotTop + 120, slotLeft + 714, slotTop + 168)
        // "optics" is on a DIFFERENT PDF line (y=[676,690]).
        const s3 = makeSpan('optics', slotLeft + 676, slotTop + 72, slotLeft + 690, slotTop + 130)
        container.replaceChildren(s1, s2, s3)
        return { promise: Promise.resolve(), cancel() {} }
      }
      return page
    }

    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(ctx, { path: '/docs/rotated90.pdf' }, { loadPdf: async () => doc })
    card.mount(host)
    await flushMicrotasks(12)
    card.setZoom({ kind: 'scale', scale: 1.0 })
    await flushMicrotasks(8)

    const slot = host.querySelector<HTMLDivElement>('[data-page-number="1"]')!
    vi.spyOn(slot, 'getBoundingClientRect').mockReturnValue({
      left: slotLeft,
      top: slotTop,
      right: slotLeft + 800,
      bottom: slotTop + 600,
      width: 800,
      height: 600,
      x: slotLeft,
      y: slotTop,
      toJSON: () => ({}),
    })

    const spans = slot.querySelectorAll('.textLayer span')
    const range = document.createRange()
    range.setStart(spans[0].firstChild!, 0)
    range.setEnd(spans[2].firstChild!, 6)
    ;(range as unknown as { getClientRects: () => DOMRectList }).getClientRects = () =>
      [
        {
          left: slotLeft + 700,
          top: slotTop + 72,
          right: slotLeft + 714,
          bottom: slotTop + 168,
          width: 14,
          height: 96,
        },
        {
          left: slotLeft + 676,
          top: slotTop + 72,
          right: slotLeft + 690,
          bottom: slotTop + 130,
          width: 14,
          height: 58,
        },
      ] as unknown as DOMRectList
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    host
      .querySelector('.wb-pdf-scroller')!
      .dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    host
      .querySelector<HTMLButtonElement>('.wb-pdf-selbar .wb-pdf-swatch[data-color="yellow"]')!
      .click()
    await flushMicrotasks(8)

    const [saved] = Array.from(savedAnnotations.values())
    expect(saved.anchorJson.quote.exact).toBe('microscope optics')

    const { relocateAnnotationInPages } = await import('./annotations')
    const reloc = relocateAnnotationInPages(saved.anchorJson, new Map([[1, page1Items]]), 1)
    expect(reloc.status).toBe('relocated')

    card.dispose()
  })

  it('saves an open annotation popover via pdf.annotationSave command instead of a hardcoded textarea shortcut', async () => {
    const { pdfCommands } = await import('./commands')
    const { registerCommand } = await import('../../commands/registry')
    const { mergeBindings } = await import('../../commands/keymap')
    const { installDispatcher } = await import('../../commands/dispatcher')

    const { commands, bindings } = pdfCommands()
    const saveCmd = commands.find((c) => c.id === 'pdf.annotationSave')
    expect(saveCmd).toBeDefined()
    for (const c of commands) registerCommand(c)

    const { platform, savedAnnotations } = createFakePlatform()
    savedAnnotations.set('a-cmd-save', {
      id: 'a-cmd-save',
      documentId: 'doc:/docs/cmd-save.pdf',
      kind: 'note',
      color: 'yellow',
      pageIndex: 0,
      anchorJson: {
        v: 1,
        page: 1,
        rects: [[72, 700, 200, 714]],
        quote: { exact: 'cmd save target', prefix: '', suffix: '' },
      },
      note: 'Original note',
      unlocated: false,
      createdAt: 1,
      updatedAt: 1,
    })

    const { doc } = createFakeDocument({ numPages: 1 })
    const frame = document.createElement('div')
    frame.className = 'wb-card focused'
    host.appendChild(frame)

    const card = new PdfCard(
      { platform, showError: () => {}, showStatus: () => {} },
      { path: '/docs/cmd-save.pdf' },
      { loadPdf: async () => doc },
    )
    card.mount(frame)
    await flushMicrotasks(12)

    // With no annotation popover open (or no PDF card), pdf.annotationSave must synchronously return false.
    expect(saveCmd!.run({ editor: null, card: null })).toBe(false)
    expect(saveCmd!.run({ editor: null, card })).toBe(false)

    // Open edit popover by clicking the rendered highlight.
    const hl = frame.querySelector<HTMLDivElement>(
      '.wb-pdf-highlight-rect[data-annotation-id="a-cmd-save"]',
    )!
    hl.click()
    const textarea = frame.querySelector<HTMLTextAreaElement>('.wb-pdf-annot-textarea')!
    expect(textarea).not.toBeNull()
    textarea.value = 'Saved through command table'

    // Dispatching Meta+Enter directly on textarea WITHOUT the window dispatcher
    // must NOT save or close the popover (no hardcoded keydown shortcut).
    const directEv = new KeyboardEvent('keydown', {
      key: 'Enter',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    })
    textarea.dispatchEvent(directEv)
    await flushMicrotasks(4)
    expect(directEv.defaultPrevented).toBe(false)
    expect(frame.querySelector('.wb-pdf-annot-popover')).not.toBeNull()
    expect(savedAnnotations.get('a-cmd-save')?.note).toBe('Original note')

    // With the command dispatcher installed, Meta+Enter invokes pdf.annotationSave,
    // closes the popover, prevents default, and persists the updated note.
    const merged = mergeBindings({
      core: [],
      modules: bindings,
      user: [],
      os: 'mac',
      commandIds: new Set(commands.map((c) => c.id)),
      commandScopes: new Map(commands.map((c) => [c.id, c.scope])),
    })
    const uninstall = installDispatcher({
      getTable: () => merged.table,
      getActiveScopes: () => ['card:pdf', 'global'],
      getContext: () => ({ editor: null, card }),
    })

    try {
      const dispatchedEv = new KeyboardEvent('keydown', {
        key: 'Enter',
        metaKey: true,
        bubbles: true,
        cancelable: true,
      })
      textarea.dispatchEvent(dispatchedEv)
      expect(dispatchedEv.defaultPrevented).toBe(true)
      expect(frame.querySelector('.wb-pdf-annot-popover')).toBeNull()
      expect(frame.contains(document.activeElement)).toBe(true)
      await flushMicrotasks(8)
      expect(savedAnnotations.get('a-cmd-save')?.note).toBe('Saved through command table')

      // Once closed, invoking the command again returns false synchronously.
      expect(saveCmd!.run({ editor: null, card })).toBe(false)
    } finally {
      uninstall()
      card.dispose()
      frame.remove()
    }
  })

  it('excerpts selected PDF text to the last Markdown card via shell service with relative/untitled/missing handling', async () => {
    const { setLocale, resetLocaleForTests } = await import('../../i18n')
    const { platform } = createFakePlatform()
    const inserted: string[] = []
    const statuses: string[] = []
    let mdPath: string | null | undefined = '/ws/notes/reading.md'

    const { doc } = createFakeDocument({
      numPages: 3,
      pageTextItems: {
        1: [{ str: '使\u2F64核心 *结论* 内容', rect: [72, 700, 260, 714], hasEOL: true }],
      },
    })

    const ctx: CardContext = {
      platform,
      showError: () => {},
      showStatus: (m) => statuses.push(m),
      lastMarkdownCardPath: () => mdPath,
      insertIntoLastMarkdownCard: (text) => {
        if (mdPath === undefined) return false
        inserted.push(text)
        return true
      },
    }

    const card = new PdfCard(ctx, { path: '/ws/papers/论文名.pdf' }, { loadPdf: async () => doc })
    card.mount(host)
    await flushMicrotasks(12)
    card.setZoom({ kind: 'scale', scale: 1.0 })
    await flushMicrotasks(6)

    const slot = host.querySelector<HTMLDivElement>('[data-page-number="1"]')!
    vi.spyOn(slot, 'getBoundingClientRect').mockReturnValue({
      left: 50,
      top: 20,
      right: 650,
      bottom: 820,
      width: 600,
      height: 800,
      x: 50,
      y: 20,
      toJSON: () => ({}),
    })

    const triggerSelectAndExcerpt = () => {
      const span = slot.querySelector('.textLayer span')!
      const range = document.createRange()
      range.setStart(span.firstChild!, 0)
      range.setEnd(span.firstChild!, span.textContent!.length)
      ;(range as unknown as { getClientRects: () => DOMRectList }).getClientRects = () =>
        [
          { left: 122, top: 100, right: 310, bottom: 116, width: 188, height: 16 },
        ] as unknown as DOMRectList
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)
      host
        .querySelector('.wb-pdf-scroller')!
        .dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      const btn = host.querySelector<HTMLButtonElement>('.wb-pdf-selbar [data-action="excerpt"]')!
      expect(btn).toBeTruthy()
      btn.click()
    }

    try {
      // 1. Saved Markdown card in sibling dir (zh locale).
      setLocale('zh')
      triggerSelectAndExcerpt()
      expect(inserted).toEqual([
        '> 使用核心 \\*结论\\* 内容\n>\n> —— [论文名.pdf，第 1 页](../papers/论文名.pdf#page=1)',
      ])
      expect(statuses).toEqual([])

      // 2. Untitled Markdown card -> absolute path + notice.
      mdPath = null
      setLocale('en')
      triggerSelectAndExcerpt()
      expect(inserted[1]).toBe(
        '> 使用核心 \\*结论\\* 内容\n>\n> —— [论文名.pdf, p. 1](/ws/papers/论文名.pdf#page=1)',
      )
      expect(statuses).toHaveLength(1)

      // 3. No Markdown card open -> status message, no insertion.
      mdPath = undefined
      setLocale('zh')
      triggerSelectAndExcerpt()
      expect(inserted).toHaveLength(2)
      expect(statuses[1]).toBe('先打开一个 Markdown 文档')
    } finally {
      resetLocaleForTests()
      card.dispose()
    }
  })

  it('honors locate({ page }) called before initial PDF load completes', async () => {
    const { platform } = createFakePlatform()
    let resolveLoad!: (doc: PdfDocumentLike) => void
    const loadPromise = new Promise<PdfDocumentLike>((resolve) => {
      resolveLoad = resolve
    })
    const { doc } = createFakeDocument({ numPages: 20, pageWidth: 600, pageHeight: 800 })
    const card = new PdfCard(
      { platform, showError: () => {}, showStatus: () => {} },
      { path: '/docs/delayed-jump.pdf' },
      { loadPdf: () => loadPromise },
    )
    card.mount(host)

    // Link click triggers locate({ page: 12 }) before PDF finishes loading.
    card.locate({ page: 12 })
    resolveLoad(doc)
    await flushMicrotasks(16)

    expect(card.getPageNumber()).toBe(12)
    card.dispose()
  })

  it('honors locate({ page: 12 }) called while await getPage(1) is in flight and does not overwrite with restored state', async () => {
    const { platform, savedStates } = createFakePlatform()
    // Pre-seed persisted reading state at page 3 so a broken race would overwrite page 12 with page 3.
    savedStates.set('doc:/docs/getpage1-race.pdf', {
      v: 1,
      page: 3,
      zoom: { kind: 'scale', scale: 1.0 },
      scrollTop: 1600,
    })

    const { doc } = createFakeDocument({ numPages: 20, pageWidth: 600, pageHeight: 800 })
    const origGetPage = doc.getPage.bind(doc)
    let releasePage1!: () => void
    let page1Requested = false
    const page1Gate = new Promise<void>((resolve) => {
      releasePage1 = resolve
    })
    doc.getPage = async (pageNumber: number) => {
      if (pageNumber === 1 && !page1Requested) {
        page1Requested = true
        await page1Gate
      }
      return origGetPage(pageNumber)
    }

    const card = new PdfCard(
      { platform, showError: () => {}, showStatus: () => {} },
      { path: '/docs/getpage1-race.pdf' },
      { loadPdf: async () => doc },
    )
    card.mount(host)
    await flushMicrotasks(12)
    expect(page1Requested).toBe(true)

    // locate({ page: 12 }) arrives while openDocument is suspended inside await loadedDoc.getPage(1).
    card.locate({ page: 12 })
    releasePage1()
    await flushMicrotasks(16)

    expect(card.getPageNumber()).toBe(12)
    card.dispose()
  })

  it('uses full cross-page selected text for excerpts while retaining a single-page anchor for annotations', async () => {
    const { setLocale, resetLocaleForTests } = await import('../../i18n')
    const { platform, savedAnnotations } = createFakePlatform()
    const inserted: string[] = []

    const { doc } = createFakeDocument({
      numPages: 2,
      pageWidth: 600,
      pageHeight: 800,
      pageTextItems: {
        1: [{ str: 'Lead First page ending', rect: [72, 100, 260, 114], hasEOL: true }],
        2: [{ str: 'second page continuation tail', rect: [72, 700, 300, 714], hasEOL: true }],
      },
    })

    const ctx: CardContext = {
      platform,
      showError: () => {},
      showStatus: () => {},
      lastMarkdownCardPath: () => '/ws/notes/reading.md',
      insertIntoLastMarkdownCard: (text) => {
        inserted.push(text)
        return true
      },
    }

    const card = new PdfCard(ctx, { path: '/ws/papers/multi.pdf' }, { loadPdf: async () => doc })
    card.mount(host)
    await flushMicrotasks(16)
    card.setZoom({ kind: 'scale', scale: 1.0 })
    await flushMicrotasks(8)

    const slot1 = host.querySelector<HTMLDivElement>('[data-page-number="1"]')!
    const slot2 = host.querySelector<HTMLDivElement>('[data-page-number="2"]')!
    vi.spyOn(slot1, 'getBoundingClientRect').mockReturnValue({
      left: 50,
      top: 20,
      right: 650,
      bottom: 820,
      width: 600,
      height: 800,
      x: 50,
      y: 20,
      toJSON: () => ({}),
    })
    vi.spyOn(slot2, 'getBoundingClientRect').mockReturnValue({
      left: 50,
      top: 836,
      right: 650,
      bottom: 1636,
      width: 600,
      height: 800,
      x: 50,
      y: 836,
      toJSON: () => ({}),
    })

    const selectAcrossPages = () => {
      const span1 = slot1.querySelector('.textLayer span')!
      const span2 = slot2.querySelector('.textLayer span')!
      const range = document.createRange()
      // From "First page ending" on page 1 through "second page continuation" on page 2.
      range.setStart(span1.firstChild!, 5)
      range.setEnd(span2.firstChild!, 24)
      const mockRects = [
        { left: 122, top: 700, right: 310, bottom: 716, width: 188, height: 16 },
      ] as unknown as DOMRectList
      ;(range as unknown as { getClientRects: () => DOMRectList }).getClientRects = () => mockRects
      const origClone = range.cloneRange.bind(range)
      range.cloneRange = () => {
        const c = origClone()
        ;(c as unknown as { getClientRects: () => DOMRectList }).getClientRects = () => mockRects
        return c
      }
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)
      host
        .querySelector('.wb-pdf-scroller')!
        .dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    }

    try {
      setLocale('en')
      // 1. Excerpt includes text from BOTH page 1 and page 2, linking to starting page 1.
      selectAcrossPages()
      host.querySelector<HTMLButtonElement>('.wb-pdf-selbar [data-action="excerpt"]')!.click()
      expect(inserted).toEqual([
        '> First page ending second page continuation\n>\n> —— [multi.pdf, p. 1](../papers/multi.pdf#page=1)',
      ])

      // 2. Highlight annotation retains single-page anchor clamped to page 1.
      selectAcrossPages()
      host
        .querySelector<HTMLButtonElement>('.wb-pdf-selbar .wb-pdf-swatch[data-color="yellow"]')!
        .click()
      await flushMicrotasks(8)
      const [saved] = Array.from(savedAnnotations.values())
      expect(saved.anchorJson.page).toBe(1)
      expect(saved.anchorJson.quote.exact).toBe('First page ending')
    } finally {
      resetLocaleForTests()
      card.dispose()
    }
  })

  it('extracts PDF text in background batches, cancels cleanly on close, resumes on reopen, and re-extracts on content-hash change', async () => {
    const indexedPages = new Map<number, string>()
    const batches: Array<Array<{ pageIndex: number; text: string }>> = []

    const { platform, emitMetaUpdate } = createFakePlatform({
      metadataPdfTextStatus: async () => Array.from(indexedPages.keys()).sort((a, b) => a - b),
      metadataPdfTextUpsertBatch: async (_docId, pages) => {
        batches.push(pages.map((p) => ({ ...p })))
        for (const p of pages) indexedPages.set(p.pageIndex, p.text)
      },
    })

    const make5PageLoader = (prefix: string) => {
      return async (): Promise<PdfDocumentLike> => ({
        numPages: 5,
        async getPage(pageNumber: number): Promise<PdfPageLike> {
          return {
            getViewport: (scale) => ({ width: 600 * scale, height: 800 * scale }),
            renderToCanvas: () => ({ promise: Promise.resolve(), cancel() {} }),
            renderTextLayer: () => ({ promise: Promise.resolve(), cancel() {} }),
            getTextItems: async () => [
              { str: `${prefix} algo-`, rect: [50, 700, 120, 714], hasEOL: true },
              { str: `rithm page ${pageNumber}`, rect: [50, 680, 160, 694], hasEOL: false },
            ],
            cleanup() {},
          }
        },
        async getOutline() {
          return null
        },
        async resolveDestPage() {
          return null
        },
        async destroy() {},
      })
    }

    // 1. Open and close after the first batch (2 pages) is written: no error, partial progress kept.
    let releaseYield!: () => void
    let yields = 0
    const controlledYield = () =>
      new Promise<void>((resolve) => {
        yields++
        if (yields <= 2) resolve()
        else releaseYield = resolve
      })

    const host1 = document.createElement('div')
    document.body.appendChild(host1)
    const card1 = new PdfCard(
      { platform, showError: () => {}, showStatus: () => {} },
      { path: '/ws/book.pdf' },
      {
        loadPdf: make5PageLoader('v1'),
        extractionBatchSize: 2,
        yieldExtraction: controlledYield,
      },
    )
    card1.mount(host1)
    await vi.waitFor(() => expect(indexedPages.size).toBe(2))
    expect(Array.from(indexedPages.keys()).sort((a, b) => a - b)).toEqual([0, 1])
    expect(indexedPages.get(0)).toBe('v1 algorithm page 1')

    // Dispose mid-extraction (while yielded before page 3) -> must not throw or write page 3+.
    card1.dispose()
    releaseYield?.()
    await flushMicrotasks(12)
    expect(indexedPages.size).toBe(2)

    // 2. Reopen the same PDF -> resumes from page 3 (0-based index 2) without re-extracting 0..1.
    const host2 = document.createElement('div')
    document.body.appendChild(host2)
    const batchesBeforeReopen = batches.length
    const card2 = new PdfCard(
      { platform, showError: () => {}, showStatus: () => {} },
      { path: '/ws/book.pdf' },
      {
        loadPdf: make5PageLoader('v1'),
        extractionBatchSize: 2,
        yieldExtraction: () => Promise.resolve(),
      },
    )
    card2.mount(host2)
    try {
      await vi.waitFor(() => expect(indexedPages.size).toBe(5))
      const resumedPages = batches
        .slice(batchesBeforeReopen)
        .flat()
        .map((p) => p.pageIndex)
      expect(resumedPages).toEqual([2, 3, 4])

      // 3. Simulate content-hash change: Rust clears stale pdf_text and emits possiblyOutdated.
      indexedPages.clear()
      const ref = await platform.metadataResolveDocument('/ws/book.pdf', 'pdf')
      emitMetaUpdate({
        id: ref.id,
        previousId: ref.id,
        path: '/ws/book.pdf',
        possiblyOutdated: true,
      })
      await vi.waitFor(() => expect(indexedPages.size).toBe(5))
    } finally {
      card2.dispose()
      host1.remove()
      host2.remove()
    }
  })

  it('locate({ page, searchHighlight }) jumps to the page and renders highlight rects in .wb-pdf-highlight-layer', async () => {
    const { platform } = createFakePlatform()
    const loader = async (): Promise<PdfDocumentLike> => ({
      numPages: 6,
      async getPage(pageNumber: number): Promise<PdfPageLike> {
        return {
          getViewport: (scale) => ({ width: 600 * scale, height: 800 * scale }),
          renderToCanvas: () => ({ promise: Promise.resolve(), cancel() {} }),
          renderTextLayer: () => ({ promise: Promise.resolve(), cancel() {} }),
          getTextItems: async () =>
            pageNumber === 4
              ? [
                  { str: 'Cross-line algo-', rect: [60, 620, 180, 636], hasEOL: true },
                  { str: 'rithm highlight target', rect: [60, 600, 220, 616], hasEOL: false },
                ]
              : [{ str: `Page ${pageNumber}`, rect: [60, 700, 140, 716], hasEOL: false }],
          cleanup() {},
        }
      },
      async getOutline() {
        return null
      },
      async resolveDestPage() {
        return null
      },
      async destroy() {},
    })

    const cardHost = document.createElement('div')
    document.body.appendChild(cardHost)
    const card = new PdfCard(
      { platform, showError: () => {}, showStatus: () => {} },
      { path: '/ws/search-target.pdf' },
      { loadPdf: loader },
    )
    card.mount(cardHost)
    try {
      await flushMicrotasks(12)
      card.locate({
        page: 4,
        searchHighlight: { query: 'algorithm', caseSensitive: false, wholeWord: true },
      })

      await vi.waitFor(() => {
        expect(card.getPageNumber()).toBe(4)
        const slot4 = cardHost.querySelector<HTMLElement>('.wb-pdf-page-slot[data-page-number="4"]')
        const rects = slot4?.querySelectorAll('.wb-pdf-highlight-rect.wb-pdf-search-match')
        // Two rects because "algo-" + "rithm" spans two lines.
        expect(rects?.length).toBe(2)
      })
    } finally {
      card.dispose()
      cardHost.remove()
    }
  })

  it('document find scans pages, highlights matches, navigates across pages, and Escape restores focus', async () => {
    const { platform } = createFakePlatform()
    const { doc, stats } = createFakeDocument({
      numPages: 5,
      pageTextItems: {
        1: [{ str: 'target on first page', rect: [72, 700, 220, 714], hasEOL: true }],
        2: [{ str: 'no hit here', rect: [72, 700, 220, 714], hasEOL: true }],
        3: [
          { str: 'split tar', rect: [72, 700, 150, 714], hasEOL: false },
          { str: 'get across items', rect: [150, 700, 260, 714], hasEOL: true },
        ],
        4: [{ str: 'still no hit', rect: [72, 700, 220, 714], hasEOL: true }],
        5: [{ str: 'final target', rect: [72, 700, 220, 714], hasEOL: true }],
      },
    })
    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(
      ctx,
      { path: '/docs/find.pdf' },
      { loadPdf: async () => doc, yieldFind: () => Promise.resolve() },
    )
    card.mount(host)
    try {
      await flushMicrotasks(12)
      expect(card.find.open()).toBe(true)
      const input = host.querySelector<HTMLInputElement>('.wb-pdf-find-panel .wb-search-input')
      expect(input).toBeTruthy()
      const windowKeydown = vi.fn()
      window.addEventListener('keydown', windowKeydown)
      input!.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Tab',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
      expect(windowKeydown).toHaveBeenCalledTimes(1)
      window.removeEventListener('keydown', windowKeydown)

      input!.value = 'target'
      input!.dispatchEvent(new Event('input', { bubbles: true }))

      await vi.waitFor(() => {
        expect(host.querySelector('.wb-search-count')?.textContent).toBe('1 / 3')
      })
      expect(card.getPageNumber()).toBe(1)
      const slot1 = host.querySelector('.wb-pdf-page-slot[data-page-number="1"]')
      expect(slot1?.querySelectorAll('.wb-pdf-find-match').length).toBeGreaterThan(0)
      expect(slot1?.querySelectorAll('.wb-pdf-find-match.current').length).toBe(1)

      await vi.waitFor(() => expect(stats.requestedPages).toContain(5))
      await flushMicrotasks(8)

      expect(card.find.next()).toBe(true)
      await vi.waitFor(() => expect(card.getPageNumber()).toBe(3))
      expect(host.querySelector('.wb-search-count')?.textContent).toBe('2 / 3')
      const slot3 = host.querySelector('.wb-pdf-page-slot[data-page-number="3"]')
      expect(slot3?.querySelectorAll('.wb-pdf-find-match.current').length).toBe(1)

      input!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
      await vi.waitFor(() => expect(card.getPageNumber()).toBe(5))
      expect(host.querySelector('.wb-search-count')?.textContent).toBe('3 / 3')

      input!.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
      await vi.waitFor(() => expect(card.getPageNumber()).toBe(3))
      expect(host.querySelector('.wb-search-count')?.textContent).toBe('2 / 3')

      const caseBox = host.querySelector<HTMLInputElement>(
        '.wb-pdf-find-panel .wb-search-toggle input',
      )
      expect(caseBox).toBeTruthy()
      caseBox!.click()
      expect(document.activeElement).toBe(input)
      caseBox!.focus()
      caseBox!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
      expect(host.querySelector('.wb-pdf-find-panel')).toBeNull()
      expect(host.querySelector('.wb-pdf-find-match')).toBeNull()
      expect(document.activeElement).toBe(host.querySelector('.wb-pdf-root'))
    } finally {
      card.dispose()
    }
  })

  it('document find scrolls horizontally to a zoomed off-screen match', async () => {
    const { platform } = createFakePlatform()
    const { doc } = createFakeDocument({
      numPages: 1,
      pageTextItems: {
        1: [{ str: 'target at the right edge', rect: [500, 700, 580, 714], hasEOL: true }],
      },
    })
    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(
      ctx,
      { path: '/docs/find-horizontal.pdf' },
      { loadPdf: async () => doc, yieldFind: () => Promise.resolve() },
    )
    card.mount(host)
    try {
      await flushMicrotasks(12)
      card.setZoom({ kind: 'scale', scale: 4 })
      await flushMicrotasks(8)
      expect(card.find.open()).toBe(true)
      const input = host.querySelector<HTMLInputElement>('.wb-pdf-find-panel .wb-search-input')
      input!.value = 'target'
      input!.dispatchEvent(new Event('input', { bubbles: true }))

      await vi.waitFor(() => {
        expect(host.querySelector('.wb-search-count')?.textContent).toBe('1 / 1')
      })
      const scroller = host.querySelector<HTMLElement>('.wb-pdf-scroller')
      expect(scroller?.scrollLeft).toBe(1760)
    } finally {
      card.dispose()
    }
  })

  it('document find corrects scroll after an unrendered rotated page reports its transform', async () => {
    const { platform } = createFakePlatform()
    const { doc } = createFakeDocument({
      numPages: 3,
      pageTextItems: {
        1: [{ str: 'no hit', rect: [72, 700, 220, 714], hasEOL: true }],
        2: [{ str: 'still no hit', rect: [72, 700, 220, 714], hasEOL: true }],
        3: [{ str: 'rotated target', rect: [100, 100, 200, 110], hasEOL: true }],
      },
      pageViewportTransforms: {
        3: (scale) => [0, scale, scale, 0, 0, 0],
      },
    })
    const originalGetPage = doc.getPage
    let page3Requests = 0
    let releaseSecondPage3Request: () => void = () => {}
    const secondPage3Request = new Promise<void>((resolve) => {
      releaseSecondPage3Request = resolve
    })
    doc.getPage = async (pageNumber) => {
      if (pageNumber === 3) {
        page3Requests++
        if (page3Requests === 2) await secondPage3Request
      }
      return originalGetPage(pageNumber)
    }

    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(
      ctx,
      { path: '/docs/find-rotated.pdf' },
      { loadPdf: async () => doc, yieldFind: () => Promise.resolve() },
    )
    card.mount(host)
    try {
      await flushMicrotasks(12)
      expect(card.find.open()).toBe(true)
      const input = host.querySelector<HTMLInputElement>('.wb-pdf-find-panel .wb-search-input')
      input!.value = 'rotated target'
      input!.dispatchEvent(new Event('input', { bubbles: true }))

      await vi.waitFor(() => {
        expect(host.querySelector('.wb-search-count')?.textContent).toBe('1 / 1')
      })
      const scroller = host.querySelector<HTMLElement>('.wb-pdf-scroller')
      const fallbackScrollTop = scroller?.scrollTop ?? 0
      expect(page3Requests).toBeGreaterThanOrEqual(2)

      releaseSecondPage3Request()
      await flushMicrotasks(16)
      expect(scroller?.scrollTop).toBeLessThan(fallbackScrollTop - 100)
    } finally {
      releaseSecondPage3Request()
      card.dispose()
    }
  })

  it('document find cancels the previous page scan when the input changes', async () => {
    const { platform } = createFakePlatform()
    const { doc } = createFakeDocument({
      numPages: 3,
      pageTextItems: {
        1: [{ str: 'alpha first', rect: [72, 700, 220, 714], hasEOL: true }],
        2: [{ str: 'beta replacement', rect: [72, 700, 220, 714], hasEOL: true }],
        3: [{ str: 'late alpha', rect: [72, 700, 220, 714], hasEOL: true }],
      },
    })
    const yieldResolvers: Array<() => void> = []
    const ctx: CardContext = { platform, showError: () => {}, showStatus: () => {} }
    const card = new PdfCard(
      ctx,
      { path: '/docs/find-cancel.pdf' },
      {
        loadPdf: async () => doc,
        yieldFind: () =>
          new Promise<void>((resolve) => {
            yieldResolvers.push(resolve)
          }),
      },
    )
    card.mount(host)
    try {
      await flushMicrotasks(12)
      expect(card.find.open()).toBe(true)
      const input = host.querySelector<HTMLInputElement>('.wb-pdf-find-panel .wb-search-input')
      input!.value = 'alpha'
      input!.dispatchEvent(new Event('input', { bubbles: true }))

      expect(yieldResolvers.length).toBeGreaterThan(0)
      yieldResolvers.shift()!()
      await vi.waitFor(() => {
        expect(host.querySelector('.wb-search-count')?.textContent).toBe('1 / 1')
      })
      await vi.waitFor(() => expect(yieldResolvers.length).toBeGreaterThan(0))

      input!.value = 'beta'
      input!.dispatchEvent(new Event('input', { bubbles: true }))
      expect(host.querySelector('.wb-search-count')?.textContent).toBe('0 / 0')

      for (let round = 0; round < 12; round++) {
        while (yieldResolvers.length > 0) {
          yieldResolvers.shift()!()
          await flushMicrotasks(2)
        }
        await flushMicrotasks(2)
      }

      expect(host.querySelector('.wb-search-count')?.textContent).toBe('1 / 1')
      expect(card.getPageNumber()).toBe(2)
      const slot3 = host.querySelector('.wb-pdf-page-slot[data-page-number="3"]')
      expect(slot3?.querySelectorAll('.wb-pdf-find-match').length ?? 0).toBe(0)
    } finally {
      card.dispose()
    }
  })

  it('reconciles metadata on resume and re-extracts when a suspended PDF was replaced on disk', async () => {
    const indexedPages = new Map<number, string>()
    let resolveCount = 0
    let version: 'v1' | 'v2' = 'v1'

    const { platform, emitMetaUpdate } = createFakePlatform({
      metadataResolveDocument: async (path) => {
        resolveCount++
        const id = `doc:${path}`
        if (version === 'v2') {
          // Simulate Rust hash reconciliation detecting new bytes and purging stale pdf_text.
          indexedPages.clear()
          queueMicrotask(() => {
            emitMetaUpdate({
              id,
              previousId: id,
              path,
              possiblyOutdated: true,
            })
          })
        }
        return { id, possiblyOutdated: false }
      },
      metadataPdfTextStatus: async () => Array.from(indexedPages.keys()).sort((a, b) => a - b),
      metadataPdfTextUpsertBatch: async (_docId, pages) => {
        for (const p of pages) indexedPages.set(p.pageIndex, p.text)
      },
    })

    const loader = async (): Promise<PdfDocumentLike> => {
      const currentVersion = version
      return {
        numPages: 2,
        async getPage(pageNumber: number): Promise<PdfPageLike> {
          return {
            getViewport: (scale) => ({ width: 600 * scale, height: 800 * scale }),
            renderToCanvas: () => ({ promise: Promise.resolve(), cancel() {} }),
            renderTextLayer: () => ({ promise: Promise.resolve(), cancel() {} }),
            getTextItems: async () => [
              { str: `${currentVersion} content page ${pageNumber}`, rect: [50, 700, 220, 714] },
            ],
            cleanup() {},
          }
        },
        async getOutline() {
          return null
        },
        async resolveDestPage() {
          return null
        },
        async destroy() {},
      }
    }

    const cardHost = document.createElement('div')
    document.body.appendChild(cardHost)
    const card = new PdfCard(
      { platform, showError: () => {}, showStatus: () => {} },
      { path: '/ws/suspended.pdf' },
      { loadPdf: loader, yieldExtraction: () => Promise.resolve(), extractionBatchSize: 2 },
    )
    card.mount(cardHost)

    try {
      await vi.waitFor(() => {
        expect(indexedPages.get(0)).toBe('v1 content page 1')
        expect(indexedPages.get(1)).toBe('v1 content page 2')
      })
      expect(resolveCount).toBe(1)

      // Suspend card (keeping saved reading state & existing docId), replace PDF on disk, resume.
      const saved = card.suspend()
      version = 'v2'
      card.resume(saved)

      await vi.waitFor(() => {
        expect(resolveCount).toBe(2)
        expect(indexedPages.get(0)).toBe('v2 content page 1')
        expect(indexedPages.get(1)).toBe('v2 content page 2')
      })
    } finally {
      card.dispose()
      cardHost.remove()
    }
  })

  it('skips failed page extraction so reopen retries it, while recording genuinely blank pages', async () => {
    const indexedPages = new Map<number, string>()
    let failPage3 = true
    const extractedOnSecondOpen: number[] = []

    const { platform } = createFakePlatform({
      metadataPdfTextStatus: async () => Array.from(indexedPages.keys()).sort((a, b) => a - b),
      metadataPdfTextUpsertBatch: async (_docId, pages) => {
        for (const p of pages) {
          indexedPages.set(p.pageIndex, p.text)
          if (!failPage3) extractedOnSecondOpen.push(p.pageIndex)
        }
      },
    })

    const loader = async (): Promise<PdfDocumentLike> => ({
      numPages: 3,
      async getPage(pageNumber: number): Promise<PdfPageLike> {
        return {
          getViewport: (scale) => ({ width: 600 * scale, height: 800 * scale }),
          renderToCanvas: () => ({ promise: Promise.resolve(), cancel() {} }),
          renderTextLayer: () => ({ promise: Promise.resolve(), cancel() {} }),
          getTextItems: async () => {
            if (pageNumber === 1) {
              return [{ str: 'Hello page 1', rect: [50, 700, 150, 714] }]
            }
            if (pageNumber === 2) {
              return []
            }
            if (failPage3) {
              throw new Error('transient text extraction failure')
            }
            return [{ str: 'Recovered page 3', rect: [50, 700, 180, 714] }]
          },
          cleanup() {},
        }
      },
      async getOutline() {
        return null
      },
      async resolveDestPage() {
        return null
      },
      async destroy() {},
    })

    const host1 = document.createElement('div')
    document.body.appendChild(host1)
    const card1 = new PdfCard(
      { platform, showError: () => {}, showStatus: () => {} },
      { path: '/ws/partial-fail.pdf' },
      { loadPdf: loader, yieldExtraction: () => Promise.resolve(), extractionBatchSize: 8 },
    )
    card1.mount(host1)
    try {
      await vi.waitFor(() => {
        expect(indexedPages.has(0)).toBe(true)
        expect(indexedPages.has(1)).toBe(true)
      })
      await flushMicrotasks(12)
      // Page 1 indexed with text, page 2 (blank `[]`) recorded as empty string,
      // page 3 (threw) left unindexed.
      expect(indexedPages.get(0)).toBe('Hello page 1')
      expect(indexedPages.get(1)).toBe('')
      expect(indexedPages.has(2)).toBe(false)
    } finally {
      card1.dispose()
      host1.remove()
    }

    // Reopen when page 3 succeeds: only page 3 is retried; blank page 2 is not reprocessed.
    failPage3 = false
    const host2 = document.createElement('div')
    document.body.appendChild(host2)
    const card2 = new PdfCard(
      { platform, showError: () => {}, showStatus: () => {} },
      { path: '/ws/partial-fail.pdf' },
      { loadPdf: loader, yieldExtraction: () => Promise.resolve(), extractionBatchSize: 8 },
    )
    card2.mount(host2)
    try {
      await vi.waitFor(() => {
        expect(indexedPages.get(2)).toBe('Recovered page 3')
      })
      expect(extractedOnSecondOpen).toEqual([2])
    } finally {
      card2.dispose()
      host2.remove()
    }
  })

  it('buffers early hash-reconciliation update during resume instead of reverting docId to provisional ID', async () => {
    const path = '/ws/reconcile-resume.pdf'
    let resolveCalls = 0
    let releaseResumeResolve!: (ref: { id: string; possiblyOutdated: boolean }) => void
    const listedAnnotationDocIds: string[] = []
    const upsertedDocIds: string[] = []
    let provisionalDeleted = false

    const matchedAnnotation: AnnotationRecord = {
      id: 'ann-matched-1',
      documentId: 'M',
      kind: 'highlight',
      color: 'yellow',
      pageIndex: 0,
      anchorJson: {
        v: 1,
        page: 1,
        rects: [[50, 700, 150, 714]],
        quote: { exact: 'Matched doc quote', prefix: '', suffix: '' },
      },
      note: 'from matched document',
      unlocated: false,
      createdAt: 100,
      updatedAt: 100,
    }

    const { platform, emitMetaUpdate } = createFakePlatform({
      metadataResolveDocument: async () => {
        resolveCalls++
        if (resolveCalls === 1) {
          return { id: 'P', possiblyOutdated: false }
        }
        return new Promise((resolve) => {
          releaseResumeResolve = resolve
        })
      },
      metadataAnnotationsList: async (documentId) => {
        listedAnnotationDocIds.push(documentId)
        if (documentId === 'M') return [matchedAnnotation]
        if (provisionalDeleted) throw new Error('provisional document P was deleted')
        return []
      },
      metadataAnnotationUpsert: async (input) => {
        upsertedDocIds.push(input.documentId)
        if (provisionalDeleted && input.documentId === 'P') {
          throw new Error('FOREIGN KEY constraint failed: provisional P deleted')
        }
        return {
          id: input.id ?? 'ann-new-1',
          documentId: input.documentId,
          kind: input.kind,
          color: input.color,
          pageIndex: input.pageIndex,
          anchorJson: input.anchorJson,
          note: input.note,
          unlocated: input.unlocated ?? false,
          createdAt: 200,
          updatedAt: 200,
        }
      },
    })

    const loader = async (): Promise<PdfDocumentLike> => ({
      numPages: 1,
      async getPage(): Promise<PdfPageLike> {
        return {
          getViewport: (scale) => ({ width: 600 * scale, height: 800 * scale }),
          renderToCanvas: () => ({ promise: Promise.resolve(), cancel() {} }),
          renderTextLayer: () => ({ promise: Promise.resolve(), cancel() {} }),
          getTextItems: async () => [{ str: 'Matched doc quote', rect: [50, 700, 150, 714] }],
          cleanup() {},
        }
      },
      async getOutline() {
        return null
      },
      async resolveDestPage() {
        return null
      },
      async destroy() {},
    })

    const cardHost = document.createElement('div')
    document.body.appendChild(cardHost)
    const card = new PdfCard(
      { platform, showError: () => {}, showStatus: () => {} },
      { path },
      { loadPdf: loader, yieldExtraction: () => Promise.resolve() },
    )
    card.mount(cardHost)

    try {
      // 1. Card initially resolves docId P and finishes loading.
      await vi.waitFor(() => {
        expect(resolveCalls).toBe(1)
        expect(listedAnnotationDocIds).toEqual(['P'])
      })

      // Suspend card (which must clear docId after flushing).
      const saved = card.suspend()
      listedAnnotationDocIds.length = 0

      // 2. Resume calls metadataResolveDocument (returns provisional P once released).
      card.resume(saved)
      await vi.waitFor(() => {
        expect(resolveCalls).toBe(2)
        expect(typeof releaseResumeResolve).toBe('function')
      })

      // 3. Before the resolve continuation runs, hash reconciliation deletes P and emits P -> M.
      provisionalDeleted = true
      emitMetaUpdate({
        id: 'M',
        previousId: 'P',
        path,
        possiblyOutdated: false,
      })
      releaseResumeResolve({ id: 'P', possiblyOutdated: false })

      // 4. Effective docId & annotations must adopt M (never revert to P).
      await vi.waitFor(() => {
        expect(card.annotations().map((a) => a.id)).toEqual(['ann-matched-1'])
      })
      expect(listedAnnotationDocIds).toEqual(['M'])

      const created = await card.createAnnotation(
        {
          v: 1,
          page: 1,
          rects: [[50, 700, 120, 714]],
          quote: { exact: 'Matched doc', prefix: '', suffix: '' },
        },
        'note',
        'green',
        'new note after resume',
      )
      expect(created).not.toBeNull()
      expect(created?.documentId).toBe('M')
      expect(upsertedDocIds).toEqual(['M'])
    } finally {
      card.dispose()
      cardHost.remove()
    }
  })

  it('preserves a possiblyOutdated reconciliation event emitted while suspended and relocates annotations on resume', async () => {
    const path = '/ws/suspended-relocate.pdf'
    let resolveCalls = 0
    const relocatedUpserts: AnnotationUpsertInput[] = []

    const existingAnnotation: AnnotationRecord = {
      id: 'ann-reloc-1',
      documentId: 'M',
      kind: 'highlight',
      color: 'yellow',
      pageIndex: 0,
      anchorJson: {
        v: 1,
        page: 1,
        // Old rect at y=700..714; new PDF text moved to y=500..514.
        rects: [[50, 700, 180, 714]],
        quote: { exact: 'Moved theorem statement', prefix: '', suffix: '' },
      },
      note: 'verify relocation',
      unlocated: false,
      createdAt: 100,
      updatedAt: 100,
    }

    const { platform, emitMetaUpdate } = createFakePlatform({
      metadataResolveDocument: async () => {
        resolveCalls++
        // Initial open resolves provisional 'P'. After DB reconciliation completes
        // while suspended, resume's resolve sees the already-updated row 'M' with
        // possiblyOutdated: false.
        if (resolveCalls === 1) {
          return { id: 'P', possiblyOutdated: false }
        }
        return { id: 'M', possiblyOutdated: false }
      },
      metadataAnnotationsList: async (documentId) => {
        if (documentId === 'M') return [existingAnnotation]
        return []
      },
      metadataAnnotationUpsert: async (input) => {
        relocatedUpserts.push(input)
        return {
          id: input.id ?? 'ann-reloc-1',
          documentId: input.documentId,
          kind: input.kind,
          color: input.color,
          pageIndex: input.pageIndex,
          anchorJson: input.anchorJson,
          note: input.note,
          unlocated: input.unlocated ?? false,
          createdAt: 100,
          updatedAt: 200,
        }
      },
    })

    const loader = async (): Promise<PdfDocumentLike> => ({
      numPages: 1,
      async getPage(): Promise<PdfPageLike> {
        return {
          getViewport: (scale) => ({ width: 600 * scale, height: 800 * scale }),
          renderToCanvas: () => ({ promise: Promise.resolve(), cancel() {} }),
          renderTextLayer: () => ({ promise: Promise.resolve(), cancel() {} }),
          getTextItems: async () => [{ str: 'Moved theorem statement', rect: [50, 500, 210, 514] }],
          cleanup() {},
        }
      },
      async getOutline() {
        return null
      },
      async resolveDestPage() {
        return null
      },
      async destroy() {},
    })

    const cardHost = document.createElement('div')
    document.body.appendChild(cardHost)
    const card = new PdfCard(
      { platform, showError: () => {}, showStatus: () => {} },
      { path },
      { loadPdf: loader, yieldExtraction: () => Promise.resolve() },
    )
    card.mount(cardHost)

    try {
      await vi.waitFor(() => {
        expect(resolveCalls).toBe(1)
      })

      // Suspend before the in-flight reconciliation event arrives.
      const saved = card.suspend()

      // Reconciliation completes while the card is suspended, emitting P -> M with possiblyOutdated: true.
      emitMetaUpdate({
        id: 'M',
        previousId: 'P',
        path,
        possiblyOutdated: true,
      })

      // Resume must adopt M and run relocation (persisting updated rect at y=500..514).
      card.resume(saved)

      await vi.waitFor(() => {
        expect(resolveCalls).toBe(2)
        expect(relocatedUpserts.length).toBe(1)
      })
      expect(relocatedUpserts[0].documentId).toBe('M')
      expect(relocatedUpserts[0].id).toBe('ann-reloc-1')
      expect(relocatedUpserts[0].anchorJson.rects[0][1]).toBe(500)
      expect(card.annotations().map((a) => a.id)).toEqual(['ann-reloc-1'])
    } finally {
      card.dispose()
      cardHost.remove()
    }
  })

  it('keeps docId on suspend so an annotation update queued behind a blocked write still targets the original document', async () => {
    const path = '/ws/queued-suspend.pdf'
    let resolveCalls = 0
    let releaseFirstUpsert!: () => void
    const upserts: AnnotationUpsertInput[] = []

    const { platform } = createFakePlatform({
      metadataResolveDocument: async () => {
        resolveCalls++
        return {
          id: resolveCalls === 1 ? 'doc-orig' : 'doc-wrong-reresolve',
          possiblyOutdated: false,
        }
      },
      metadataAnnotationUpsert: async (input) => {
        upserts.push(input)
        const record: AnnotationRecord = {
          id: input.id ?? 'ann-queued-1',
          documentId: input.documentId,
          kind: input.kind,
          color: input.color,
          pageIndex: input.pageIndex,
          anchorJson: input.anchorJson,
          note: input.note,
          unlocated: input.unlocated ?? false,
          createdAt: 100,
          updatedAt: 100 + upserts.length,
        }
        if (upserts.length === 1) {
          await new Promise<void>((resolve) => {
            releaseFirstUpsert = resolve
          })
        }
        return record
      },
    })

    const loader = async (): Promise<PdfDocumentLike> => ({
      numPages: 1,
      async getPage(): Promise<PdfPageLike> {
        return {
          getViewport: (scale) => ({ width: 600 * scale, height: 800 * scale }),
          renderToCanvas: () => ({ promise: Promise.resolve(), cancel() {} }),
          renderTextLayer: () => ({ promise: Promise.resolve(), cancel() {} }),
          getTextItems: async () => [{ str: 'Queued write target', rect: [50, 700, 180, 714] }],
          cleanup() {},
        }
      },
      async getOutline() {
        return null
      },
      async resolveDestPage() {
        return null
      },
      async destroy() {},
    })

    const cardHost = document.createElement('div')
    document.body.appendChild(cardHost)
    const card = new PdfCard(
      { platform, showError: () => {}, showStatus: () => {} },
      { path },
      { loadPdf: loader, yieldExtraction: () => Promise.resolve() },
    )
    card.mount(cardHost)

    try {
      await vi.waitFor(() => {
        expect(resolveCalls).toBe(1)
      })

      // Start first annotation upsert (blocks until releaseFirstUpsert is called).
      const createPromise = card.createAnnotation(
        {
          v: 1,
          page: 1,
          rects: [[50, 700, 180, 714]],
          quote: { exact: 'Queued write target', prefix: '', suffix: '' },
        },
        'note',
        'yellow',
        'initial note',
      )

      await vi.waitFor(() => {
        expect(upserts.length).toBe(1)
        expect(typeof releaseFirstUpsert).toBe('function')
      })

      // Queue a second update behind the blocked first upsert, then suspend before releasing.
      const updatePromise = card.updateAnnotation('ann-queued-1', {
        note: 'updated before suspend',
        color: 'blue',
      })
      card.suspend()

      // Release the first write and await both queued operations.
      releaseFirstUpsert()
      const created = await createPromise
      const updated = await updatePromise

      expect(created).not.toBeNull()
      expect(updated).not.toBeNull()
      expect(updated?.documentId).toBe('doc-orig')
      expect(updated?.note).toBe('updated before suspend')
      expect(updated?.color).toBe('blue')
      expect(upserts.map((u) => u.documentId)).toEqual(['doc-orig', 'doc-orig'])
      expect(resolveCalls).toBe(1)
    } finally {
      card.dispose()
      cardHost.remove()
    }
  })

  it('keeps retained docId D when no-op reconciliation (P -> D) arrives during pending resume resolve', async () => {
    const path = '/ws/retained-copy.pdf'
    let resolveCalls = 0
    let releaseResumeResolve!: (ref: { id: string; possiblyOutdated: boolean }) => void
    const listedAnnotationDocIds: string[] = []
    const upsertedDocIds: string[] = []
    let provisionalDeleted = false

    const retainedAnnotation: AnnotationRecord = {
      id: 'ann-retained-1',
      documentId: 'D',
      kind: 'highlight',
      color: 'blue',
      pageIndex: 0,
      anchorJson: {
        v: 1,
        page: 1,
        rects: [[50, 700, 170, 714]],
        quote: { exact: 'Retained doc quote', prefix: '', suffix: '' },
      },
      note: 'belongs to D',
      unlocated: false,
      createdAt: 100,
      updatedAt: 100,
    }

    const { platform, emitMetaUpdate } = createFakePlatform({
      metadataResolveDocument: async () => {
        resolveCalls++
        if (resolveCalls === 1) {
          return { id: 'D', possiblyOutdated: false }
        }
        return new Promise((resolve) => {
          releaseResumeResolve = resolve
        })
      },
      metadataAnnotationsList: async (documentId) => {
        listedAnnotationDocIds.push(documentId)
        if (documentId === 'D') return [retainedAnnotation]
        if (provisionalDeleted) throw new Error('provisional P was deleted')
        return []
      },
      metadataAnnotationUpsert: async (input) => {
        upsertedDocIds.push(input.documentId)
        if (provisionalDeleted && input.documentId === 'P') {
          throw new Error('FOREIGN KEY constraint failed: provisional P deleted')
        }
        return {
          id: input.id ?? 'ann-new-d',
          documentId: input.documentId,
          kind: input.kind,
          color: input.color,
          pageIndex: input.pageIndex,
          anchorJson: input.anchorJson,
          note: input.note,
          unlocated: input.unlocated ?? false,
          createdAt: 200,
          updatedAt: 200,
        }
      },
    })

    const loader = async (): Promise<PdfDocumentLike> => ({
      numPages: 1,
      async getPage(): Promise<PdfPageLike> {
        return {
          getViewport: (scale) => ({ width: 600 * scale, height: 800 * scale }),
          renderToCanvas: () => ({ promise: Promise.resolve(), cancel() {} }),
          renderTextLayer: () => ({ promise: Promise.resolve(), cancel() {} }),
          getTextItems: async () => [{ str: 'Retained doc quote', rect: [50, 700, 170, 714] }],
          cleanup() {},
        }
      },
      async getOutline() {
        return null
      },
      async resolveDestPage() {
        return null
      },
      async destroy() {},
    })

    const cardHost = document.createElement('div')
    document.body.appendChild(cardHost)
    const card = new PdfCard(
      { platform, showError: () => {}, showStatus: () => {} },
      { path },
      { loadPdf: loader, yieldExtraction: () => Promise.resolve() },
    )
    card.mount(cardHost)

    try {
      // Initial card docId is D.
      await vi.waitFor(() => {
        expect(resolveCalls).toBe(1)
        expect(listedAnnotationDocIds).toEqual(['D'])
      })

      // Suspend and resume; resume resolve is pending and will return provisional P.
      const saved = card.suspend()
      listedAnnotationDocIds.length = 0
      card.resume(saved)

      await vi.waitFor(() => {
        expect(resolveCalls).toBe(2)
        expect(typeof releaseResumeResolve).toBe('function')
      })

      // Before releasing resolve, reconciliation deletes P and emits previousId=P -> id=D for samePath.
      provisionalDeleted = true
      emitMetaUpdate({
        id: 'D',
        previousId: 'P',
        path,
        possiblyOutdated: false,
      })

      // Release resolve as provisional P.
      releaseResumeResolve({ id: 'P', possiblyOutdated: false })

      // Final annotations must load from D (never P), and creating an annotation must write to D.
      await vi.waitFor(() => {
        expect(listedAnnotationDocIds).toEqual(['D'])
        expect(card.annotations().map((a) => a.id)).toEqual(['ann-retained-1'])
      })

      const created = await card.createAnnotation(
        {
          v: 1,
          page: 1,
          rects: [[50, 700, 140, 714]],
          quote: { exact: 'Retained doc', prefix: '', suffix: '' },
        },
        'note',
        'green',
        'written to retained D',
      )
      expect(created).not.toBeNull()
      expect(created?.documentId).toBe('D')
      expect(upsertedDocIds).toEqual(['D'])
    } finally {
      card.dispose()
      cardHost.remove()
    }
  })
})
