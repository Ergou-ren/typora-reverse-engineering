// pdf.js engine adapter (ADR 0009 §2.1–2.2).
// Loaded lazily only when the `pdf` module is imported on first PDF open.
// Configures same-origin worker, packaged wasm/cmaps/standard_fonts assets
// with trailing-slash absolute URLs, WebAssembly decoding (no nowasm fallback),
// and on-demand HTTP Range loading over wbfile:.
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import 'pdfjs-dist/web/pdf_viewer.css'
import type { AffineTransform, PdfTextItem } from './annotations'
import { createWbFileRangeTransport, probePdfLength } from './rangeTransport'

export interface PdfCancelableTask {
  promise: Promise<void>
  cancel(): void
}

export interface PdfOutlineItemLike {
  title: string
  dest: string | unknown[] | null
  items?: PdfOutlineItemLike[]
}

export interface PdfPageLike {
  getViewport(scale: number): { width: number; height: number; transform?: AffineTransform }
  renderToCanvas(canvas: HTMLCanvasElement, scale: number, dpr: number): PdfCancelableTask
  renderTextLayer(container: HTMLElement, scale: number): PdfCancelableTask
  /** Extracts page text items with PDF-space bounding boxes for quote relocation. */
  getTextItems?(): Promise<PdfTextItem[]>
  cleanup(): void
}

export interface PdfDocumentLike {
  readonly numPages: number
  /** Returns the shared wrapper for a page, so callers can coordinate cleanup ownership. */
  getPage(pageNumber: number): Promise<PdfPageLike>
  getOutline(): Promise<PdfOutlineItemLike[] | null>
  /** Resolves a PDF outline destination to a 1-based page number (or null). */
  resolveDestPage(dest: string | unknown[] | null): Promise<number | null>
  destroy(): Promise<void>
}

export type PdfLoader = (url: string, signal?: AbortSignal) => Promise<PdfDocumentLike>

export type PdfErrorKind = 'encrypted' | 'corrupt' | 'missing' | 'unknown'

export function classifyPdfError(err: unknown): PdfErrorKind {
  if (err && typeof err === 'object') {
    const name = 'name' in err ? String((err as { name?: unknown }).name ?? '') : ''
    const message = 'message' in err ? String((err as { message?: unknown }).message ?? '') : ''
    if (name === 'PasswordException' || /password/i.test(message)) return 'encrypted'
    if (
      name === 'InvalidPDFException' ||
      name === 'FormatError' ||
      /invalid pdf|corrupt/i.test(message)
    ) {
      return 'corrupt'
    }
    if (
      name === 'MissingPDFException' ||
      name === 'UnexpectedResponseException' ||
      /404|403|missing pdf/i.test(message)
    ) {
      return 'missing'
    }
  }
  return 'unknown'
}

let workerConfigured = false

interface DestroyableWorker {
  destroy(): void
}

export function createPdfWorkerPool<T extends DestroyableWorker>(
  createWorker: () => T,
  idleTimeoutMs = 0,
): {
  acquire(): T
  release(worker: T): void
} {
  let worker: T | null = null
  let refs = 0
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  return {
    acquire() {
      if (idleTimer) {
        clearTimeout(idleTimer)
        idleTimer = null
      }
      if (!worker) worker = createWorker()
      refs += 1
      return worker
    },
    release(item) {
      if (item !== worker) return
      refs -= 1
      if (refs !== 0) return
      if (idleTimeoutMs <= 0) {
        worker = null
        item.destroy()
        return
      }
      idleTimer = setTimeout(() => {
        idleTimer = null
        if (refs === 0 && worker === item) {
          worker = null
          item.destroy()
        }
      }, idleTimeoutMs)
    },
  }
}

const PDF_WORKER_IDLE_TIMEOUT_MS = 10_000
const PDF_DESTROY_TIMEOUT_MS = 5_000

const sharedPdfWorkerPool = createPdfWorkerPool(
  () => pdfjs.PDFWorker.create({ name: 'workbench-pdf' }),
  PDF_WORKER_IDLE_TIMEOUT_MS,
)

function ensureWorkerConfigured(): void {
  if (workerConfigured) return
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
  workerConfigured = true
}

function sameOriginAssetDir(relDir: string): string {
  const base =
    typeof window !== 'undefined' && window.location?.href
      ? window.location.href
      : 'http://localhost/'
  const url = new URL(relDir, base).href
  return url.endsWith('/') ? url : `${url}/`
}

function wrapPage(page: pdfjs.PDFPageProxy): PdfPageLike {
  return {
    getViewport(scale: number) {
      const vp = page.getViewport({ scale })
      const tf = vp.transform
      const transform: AffineTransform | undefined =
        Array.isArray(tf) && tf.length === 6
          ? [tf[0], tf[1], tf[2], tf[3], tf[4], tf[5]]
          : undefined
      return { width: vp.width, height: vp.height, transform }
    },
    renderToCanvas(canvas: HTMLCanvasElement, scale: number, dpr: number): PdfCancelableTask {
      const viewport = page.getViewport({ scale })
      const outputScale = Math.max(1, dpr)
      canvas.width = Math.max(1, Math.floor(viewport.width * outputScale))
      canvas.height = Math.max(1, Math.floor(viewport.height * outputScale))
      canvas.style.width = `${viewport.width}px`
      canvas.style.height = `${viewport.height}px`
      const transform = outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined
      const task = page.render({
        canvas,
        viewport,
        transform,
      })
      return {
        promise: task.promise,
        cancel() {
          try {
            task.cancel()
          } catch {
            /* ignore cancel race */
          }
        },
      }
    },
    renderTextLayer(container: HTMLElement, scale: number): PdfCancelableTask {
      const viewport = page.getViewport({ scale })
      let cancelled = false
      let layer: pdfjs.TextLayer | null = null
      const promise = (async () => {
        const textContent = await page.getTextContent()
        if (cancelled) return
        container.replaceChildren()
        layer = new pdfjs.TextLayer({
          textContentSource: textContent,
          container,
          viewport,
        })
        await layer.render()
      })()
      return {
        promise,
        cancel() {
          cancelled = true
          try {
            layer?.cancel()
          } catch {
            /* ignore cancel race */
          }
        },
      }
    },
    async getTextItems(): Promise<PdfTextItem[]> {
      const content = await page.getTextContent()
      const items: PdfTextItem[] = []
      for (const raw of content.items) {
        if (!('str' in raw) || typeof raw.str !== 'string') continue
        if (raw.str.length === 0) {
          if (raw.hasEOL && items.length > 0) {
            items[items.length - 1].hasEOL = true
          }
          continue
        }
        const tf = raw.transform
        const a = tf[0] ?? 1
        const b = tf[1] ?? 0
        const c = tf[2] ?? 0
        const d = tf[3] ?? 1
        const tx = tf[4] ?? 0
        const ty = tf[5] ?? 0
        const fontH =
          typeof raw.height === 'number' && raw.height > 0
            ? raw.height
            : Math.hypot(c, d) || Math.hypot(a, b) || 10
        const w =
          typeof raw.width === 'number' && raw.width > 0
            ? raw.width
            : Math.max(1, raw.str.length * fontH * 0.5)

        let x1: number
        let y1: number
        let x2: number
        let y2: number
        if (Math.abs(b) > 0.01) {
          const angle = Math.atan2(b, a)
          const cos = Math.cos(angle)
          const sin = Math.sin(angle)
          const dx = w * cos
          const dy = w * sin
          const hx = -fontH * sin
          const hy = fontH * cos
          const xs = [tx, tx + dx, tx + hx, tx + dx + hx]
          const ys = [ty, ty + dy, ty + hy, ty + dy + hy]
          x1 = Math.min(...xs)
          x2 = Math.max(...xs)
          y1 = Math.min(...ys)
          y2 = Math.max(...ys)
        } else {
          x1 = tx
          x2 = tx + w
          y1 = ty - fontH * 0.2
          y2 = ty + fontH * 0.85
        }
        if (x2 > x1 && y2 > y1) {
          items.push({ str: raw.str, rect: [x1, y1, x2, y2], hasEOL: Boolean(raw.hasEOL) })
        }
      }
      return items
    },
    cleanup() {
      try {
        page.cleanup()
      } catch {
        /* best effort */
      }
    },
  }
}

export async function loadPdfDocument(url: string, signal?: AbortSignal): Promise<PdfDocumentLike> {
  ensureWorkerConfigured()
  const length = await probePdfLength(url, { signal })
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }

  let rejectFatal!: (err: Error) => void
  const fatalPromise = new Promise<never>((_resolve, reject) => {
    rejectFatal = reject
  })
  fatalPromise.catch(() => {})

  let loadingTask: pdfjs.PDFDocumentLoadingTask | null = null
  // Create the transport before acquiring the shared worker: a synchronous
  // failure here must not leak the worker reference.
  const range = createWbFileRangeTransport(pdfjs.PDFDataRangeTransport, {
    url,
    length,
    onFatalError(err) {
      rejectFatal(err)
      void loadingTask?.destroy().catch(() => {})
    },
  })
  const worker = sharedPdfWorkerPool.acquire()
  let workerReleased = false
  const releaseWorker = () => {
    if (workerReleased) return
    workerReleased = true
    sharedPdfWorkerPool.release(worker)
  }

  // Pass custom PDFDataRangeTransport (no `url`) so pdf.js never issues its
  // initial un-ranged GET probe; all reads are HEAD + HTTP 206 Range requests.
  try {
    loadingTask = pdfjs.getDocument({
      range,
      worker,
      wasmUrl: sameOriginAssetDir('pdfjs/wasm/'),
      cMapUrl: sameOriginAssetDir('pdfjs/cmaps/'),
      cMapPacked: true,
      standardFontDataUrl: sameOriginAssetDir('pdfjs/standard_fonts/'),
      useWasm: true,
      disableRange: false,
      disableStream: true,
      disableAutoFetch: true,
    })
  } catch (err) {
    releaseWorker()
    throw err
  }

  const onAbort = () => {
    range.abort()
    void loadingTask?.destroy().catch(() => {})
    rejectFatal(new DOMException('Aborted', 'AbortError'))
  }
  if (signal) {
    if (signal.aborted) {
      onAbort()
    } else {
      signal.addEventListener('abort', onAbort, { once: true })
    }
  }

  let doc: pdfjs.PDFDocumentProxy
  try {
    doc = await Promise.race([loadingTask.promise, fatalPromise])
  } catch (err) {
    range.abort()
    try {
      await loadingTask.destroy()
    } catch {
      /* ignore */
    }
    releaseWorker()
    throw err
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }

  const pageCache = new Map<number, Promise<PdfPageLike>>()

  return {
    get numPages() {
      return doc.numPages
    },
    getPage(pageNumber: number) {
      let cached = pageCache.get(pageNumber)
      if (!cached) {
        cached = doc.getPage(pageNumber).then(wrapPage)
        pageCache.set(pageNumber, cached)
        cached.catch(() => {
          if (pageCache.get(pageNumber) === cached) pageCache.delete(pageNumber)
        })
      }
      return cached
    },
    async getOutline() {
      const outline = await doc.getOutline()
      return outline as PdfOutlineItemLike[] | null
    },
    async resolveDestPage(dest: string | unknown[] | null): Promise<number | null> {
      if (!dest) return null
      try {
        const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest
        if (!Array.isArray(explicit) || explicit.length === 0) return null
        const ref = explicit[0]
        if (typeof ref === 'number' && Number.isFinite(ref)) return ref + 1
        if (ref && typeof ref === 'object') {
          const idx = await doc.getPageIndex(
            ref as Parameters<pdfjs.PDFDocumentProxy['getPageIndex']>[0],
          )
          return idx + 1
        }
      } catch {
        /* malformed destination */
      }
      return null
    },
    async destroy() {
      range.abort()
      // Do not await doc.cleanup() here: it can wait behind in-progress page
      // rendering, while loadingTask.destroy() force-cancels those renders and
      // performs the complete document/font/text-layer teardown itself.
      try {
        await Promise.race([
          loadingTask.destroy(),
          new Promise((resolve) => setTimeout(resolve, PDF_DESTROY_TIMEOUT_MS)),
        ])
      } catch {
        /* ignore */
      } finally {
        releaseWorker()
      }
    },
  }
}
