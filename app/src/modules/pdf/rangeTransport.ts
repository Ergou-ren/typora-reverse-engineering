// Custom pdf.js PDFDataRangeTransport for `wbfile:` (ADR 0009 §2.2).
//
// pdf.js's built-in PDFFetchStreamReader sends an initial un-ranged GET probe
// before switching to Range requests. Because Tauri's custom protocol handler
// builds Response<Vec<u8>> eagerly, an un-ranged GET would read the entire PDF
// into Rust memory before cancellation could take effect.
//
// This transport probes file length with HEAD (empty body) and satisfies every
// chunk exclusively through `GET` with an exact `Range: bytes=a-b` header,
// requiring HTTP 206 and validating Content-Range and byte length.

export interface ParsedContentRange {
  start: number
  end: number
  total: number
}

export function parseContentRange(header: string | null): ParsedContentRange | null {
  if (!header) return null
  const m = header.trim().match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i)
  if (!m) return null
  const start = Number(m[1])
  const end = Number(m[2])
  const total = Number(m[3])
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(total) ||
    start > end ||
    end >= total
  ) {
    return null
  }
  return { start, end, total }
}

function makePdfError(name: string, message: string): Error {
  const err = new Error(message)
  err.name = name
  return err
}

function validatePdfUrl(url: string): URL {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw makePdfError('MissingPDFException', `Invalid PDF URL: ${url}`)
  }
  return parsed
}

/**
 * Probes the PDF byte length using a `HEAD` request (no body read on disk).
 */
export async function probePdfLength(
  url: string,
  options: { fetchFn?: typeof fetch; signal?: AbortSignal } = {},
): Promise<number> {
  validatePdfUrl(url)
  const fetchFn = options.fetchFn ?? globalThis.fetch
  const res = await fetchFn(url, {
    method: 'HEAD',
    signal: options.signal,
  })
  if (res.status === 404 || res.status === 403) {
    throw makePdfError('MissingPDFException', `PDF unavailable (HTTP ${res.status})`)
  }
  if (res.status !== 200) {
    throw makePdfError(
      'UnexpectedResponseException',
      `Unexpected HTTP ${res.status} on PDF HEAD probe`,
    )
  }
  const acceptRanges = res.headers.get('accept-ranges')
  if (acceptRanges && acceptRanges.trim().toLowerCase() === 'none') {
    throw makePdfError('UnexpectedResponseException', 'PDF endpoint does not support byte ranges')
  }
  const rawLen = res.headers.get('content-length')?.trim() ?? ''
  if (!/^\d+$/.test(rawLen)) {
    throw makePdfError('UnexpectedResponseException', 'Missing or invalid Content-Length on HEAD')
  }
  const length = Number(rawLen)
  if (!Number.isSafeInteger(length) || length <= 0) {
    throw makePdfError('InvalidPDFException', 'PDF file is empty or length is invalid')
  }
  return length
}

/** Structural subset of `pdfjs.PDFDataRangeTransport` so tests can inject
 * either the browser or legacy pdf.js build without duplicating logic. */
export interface PDFDataRangeTransportBase {
  length: number
  initialData: Uint8Array | null
  progressiveDone: boolean
  onDataRange(begin: number, chunk: Uint8Array | null): void
  requestDataRange(begin: number, end: number): void
  abort(): void
}

export interface PDFDataRangeTransportCtor<T extends PDFDataRangeTransportBase> {
  new (
    length: number,
    initialData: Uint8Array | null,
    progressiveDone?: boolean,
    contentDispositionFilename?: string,
  ): T
}

export interface WbFileRangeTransportOptions {
  url: string
  length: number
  fetchFn?: typeof fetch
  onFatalError?: (err: Error) => void
}

/**
 * Builds a `PDFDataRangeTransport` subclass bound to the given `pdfjs` base
 * class. Never sends an un-ranged GET; every read sends `Range: bytes=a-b`
 * and requires HTTP 206 with a matching `Content-Range` and byte length.
 */
export function createWbFileRangeTransport<T extends PDFDataRangeTransportBase>(
  BaseTransport: PDFDataRangeTransportCtor<T>,
  opts: WbFileRangeTransportOptions,
): T & { isAborted(): boolean; inFlightCount(): number } {
  const expectedUrl = validatePdfUrl(opts.url)
  const fetchFn = opts.fetchFn ?? globalThis.fetch

  class WbFileRangeTransport extends (BaseTransport as unknown as PDFDataRangeTransportCtor<PDFDataRangeTransportBase>) {
    private aborted = false
    private inFlight = new Set<AbortController>()

    constructor() {
      super(opts.length, null)
    }

    isAborted(): boolean {
      return this.aborted
    }

    inFlightCount(): number {
      return this.inFlight.size
    }

    override requestDataRange(begin: number, end: number): void {
      if (this.aborted) return
      const clampedEnd = Math.min(this.length, end)
      const rangeEnd = clampedEnd - 1
      if (!Number.isSafeInteger(begin) || begin < 0 || rangeEnd < begin) {
        this.fail(makePdfError('InvalidPDFException', `Invalid byte range ${begin}-${end}`))
        return
      }

      const controller = new AbortController()
      this.inFlight.add(controller)

      void (async () => {
        try {
          const res = await fetchFn(opts.url, {
            method: 'GET',
            headers: { Range: `bytes=${begin}-${rangeEnd}` },
            signal: controller.signal,
          })
          if (this.aborted || controller.signal.aborted) return

          // Verify origin did not redirect across schemes/hosts when Response.url is populated.
          if (res.url) {
            try {
              const actualUrl = new URL(res.url)
              if (
                actualUrl.protocol !== expectedUrl.protocol ||
                actualUrl.host !== expectedUrl.host
              ) {
                throw makePdfError(
                  'UnexpectedResponseException',
                  `Unexpected PDF range response origin: ${actualUrl.origin}`,
                )
              }
            } catch (e) {
              if (e instanceof Error && e.name === 'UnexpectedResponseException') throw e
            }
          }

          if (res.status === 404 || res.status === 403) {
            throw makePdfError('MissingPDFException', `PDF range unavailable (HTTP ${res.status})`)
          }
          if (res.status !== 206) {
            throw makePdfError(
              'UnexpectedResponseException',
              `Expected HTTP 206 Partial Content for PDF range, got ${res.status}`,
            )
          }

          const cr = parseContentRange(res.headers.get('content-range'))
          if (!cr || cr.start !== begin || cr.end !== rangeEnd || cr.total !== this.length) {
            throw makePdfError(
              'UnexpectedResponseException',
              `Invalid Content-Range "${res.headers.get('content-range') ?? ''}" for bytes=${begin}-${rangeEnd}/${this.length}`,
            )
          }
          const expectedBytes = cr.end - cr.start + 1

          const buf = await res.arrayBuffer()
          if (this.aborted || controller.signal.aborted) return
          const chunk = new Uint8Array(buf)
          if (chunk.byteLength !== expectedBytes) {
            throw makePdfError(
              'UnexpectedResponseException',
              `PDF range byte length mismatch: expected ${expectedBytes}, got ${chunk.byteLength}`,
            )
          }

          this.onDataRange(begin, chunk)
        } catch (err) {
          if (this.aborted || controller.signal.aborted) return
          const error = err instanceof Error ? err : new Error(String(err))
          this.fail(error)
        } finally {
          this.inFlight.delete(controller)
        }
      })()
    }

    override abort(): void {
      if (this.aborted) return
      this.aborted = true
      for (const ctrl of Array.from(this.inFlight)) {
        ctrl.abort()
      }
      this.inFlight.clear()
    }

    private fail(err: Error): void {
      if (this.aborted) return
      this.abort()
      opts.onFatalError?.(err)
    }
  }

  return new WbFileRangeTransport() as unknown as T & {
    isAborted(): boolean
    inFlightCount(): number
  }
}
