// pdf.js engine adapter (ADR 0009 §2.1–2.2).
// Loaded lazily only when the `pdf` module is imported on first PDF open.
// Configures same-origin worker, packaged wasm/cmaps/standard_fonts assets
// with trailing-slash absolute URLs, WebAssembly decoding (no nowasm fallback),
// and on-demand HTTP Range loading over wbfile:.
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import 'pdfjs-dist/web/pdf_viewer.css'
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
  getViewport(scale: number): { width: number; height: number }
  renderToCanvas(canvas: HTMLCanvasElement, scale: number, dpr: number): PdfCancelableTask
  renderTextLayer(container: HTMLElement, scale: number): PdfCancelableTask
  cleanup(): void
}

export interface PdfDocumentLike {
  readonly numPages: number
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
      return { width: vp.width, height: vp.height }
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
  const range = createWbFileRangeTransport(pdfjs.PDFDataRangeTransport, {
    url,
    length,
    onFatalError(err) {
      rejectFatal(err)
      void loadingTask?.destroy().catch(() => {})
    },
  })

  // Pass custom PDFDataRangeTransport (no `url`) so pdf.js never issues its
  // initial un-ranged GET probe; all reads are HEAD + HTTP 206 Range requests.
  loadingTask = pdfjs.getDocument({
    range,
    wasmUrl: sameOriginAssetDir('pdfjs/wasm/'),
    cMapUrl: sameOriginAssetDir('pdfjs/cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: sameOriginAssetDir('pdfjs/standard_fonts/'),
    useWasm: true,
    disableRange: false,
    disableStream: true,
    disableAutoFetch: true,
  })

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
    void loadingTask.destroy().catch(() => {})
    throw err
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }

  return {
    get numPages() {
      return doc.numPages
    },
    async getPage(pageNumber: number) {
      const page = await doc.getPage(pageNumber)
      return wrapPage(page)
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
      try {
        await doc.cleanup()
      } catch {
        /* ignore */
      }
      try {
        await loadingTask.destroy()
      } catch {
        /* ignore */
      }
    },
  }
}
