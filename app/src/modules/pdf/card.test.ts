// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { PdfCard } from './card'
import { pdfModuleDefinition } from './module'
import type { PdfDocumentLike, PdfOutlineItemLike, PdfPageLike } from './pdfjs'
import type { CardContext } from '../../shell/types'
import { browserPlatform } from '../../platform/browser'
import type { Platform } from '../../platform/types'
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
          return { width: w * scale, height: h * scale }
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
          span.textContent = `Page ${pageNumber} text`
          container.replaceChildren(span)
          return {
            promise: Promise.resolve(),
            cancel() {
              stats.cancelledTasks++
            },
          }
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
} {
  const savedStates = new Map<string, unknown>()
  const platform: Platform = {
    ...browserPlatform,
    kind: 'tauri',
    pdfFileUrl: (p) => `wbfile://localhost/${encodeURIComponent(p)}`,
    canonicalizePath: async (p) => p,
    metadataResolveDocument: async (path) => ({
      id: `doc:${path}`,
      possiblyOutdated: false,
    }),
    onMetadataDocumentUpdated: () => () => {},
    metadataReadingStateGet: async (id) => savedStates.get(id) ?? null,
    metadataReadingStateSet: async (id, json) => {
      savedStates.set(id, json)
    },
    ...overrides,
  }
  return { platform, savedStates }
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
})
