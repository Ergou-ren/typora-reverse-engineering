import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import {
  createWbFileRangeTransport,
  parseContentRange,
  probePdfLength,
  type PDFDataRangeTransportBase,
} from './rangeTransport'

const LARGE_PDF_PATH = fileURLToPath(
  new URL('../../../fixtures/pdf/large-320p.pdf', import.meta.url),
)
const SMALL_PDF_PATH = fileURLToPath(
  new URL('../../../fixtures/pdf/ps-function.pdf', import.meta.url),
)

interface FetchLog {
  headCount: number
  rangeRequests: { header: string; start: number; end: number; bytes: number }[]
  unrangedGets: number
  totalRangeBytes: number
}

function makeMockWbFileFetch(bytes: Uint8Array): { fetchFn: typeof fetch; log: FetchLog } {
  const log: FetchLog = {
    headCount: 0,
    rangeRequests: [],
    unrangedGets: 0,
    totalRangeBytes: 0,
  }
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? 'GET').toUpperCase()
    const headers = new Headers(init?.headers)
    const rangeHeader = headers.get('range')

    if (method === 'HEAD') {
      log.headCount++
      return new Response(null, {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Length': String(bytes.byteLength),
          'Accept-Ranges': 'bytes',
        },
      })
    }

    if (method === 'GET' && !rangeHeader) {
      log.unrangedGets++
      throw new Error(`Forbidden un-ranged GET for ${String(input)}`)
    }

    const m = rangeHeader?.match(/^bytes=(\d+)-(\d+)$/i)
    if (!m) {
      return new Response('invalid range', {
        status: 416,
        headers: { 'Content-Range': `bytes */${bytes.byteLength}` },
      })
    }
    const start = Number(m[1])
    const end = Math.min(Number(m[2]), bytes.byteLength - 1)
    const slice = bytes.slice(start, end + 1)
    log.rangeRequests.push({ header: rangeHeader!, start, end, bytes: slice.byteLength })
    log.totalRangeBytes += slice.byteLength
    return new Response(slice, {
      status: 206,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Range': `bytes ${start}-${end}/${bytes.byteLength}`,
        'Content-Length': String(slice.byteLength),
        'Accept-Ranges': 'bytes',
      },
    })
  }) as typeof fetch
  return { fetchFn, log }
}

describe('parseContentRange', () => {
  it('parses valid Content-Range headers and rejects malformed ones', () => {
    expect(parseContentRange('bytes 0-65535/416481')).toEqual({
      start: 0,
      end: 65535,
      total: 416481,
    })
    expect(parseContentRange(null)).toBeNull()
    expect(parseContentRange('bytes */100')).toBeNull()
    expect(parseContentRange('bytes 50-10/100')).toBeNull()
    expect(parseContentRange('bytes 0-100/100')).toBeNull()
    expect(parseContentRange('items 0-10/100')).toBeNull()
  })
})

describe('WbFileRangeTransport with real pdfjs-dist', () => {
  it('opens a 320-page PDF using only HEAD + 206 Range requests and zero un-ranged GETs', async () => {
    const pdfBytes = new Uint8Array(readFileSync(LARGE_PDF_PATH))
    const { fetchFn, log } = makeMockWbFileFetch(pdfBytes)
    const url = 'wbfile://localhost/%2Ffixtures%2Flarge-320p.pdf'

    const length = await probePdfLength(url, { fetchFn })
    expect(length).toBe(pdfBytes.byteLength)

    let fatalErr: Error | null = null
    const range = createWbFileRangeTransport(
      pdfjs.PDFDataRangeTransport as unknown as new (
        length: number,
        initialData: Uint8Array | null,
      ) => PDFDataRangeTransportBase,
      {
        url,
        length,
        fetchFn,
        onFatalError(err) {
          fatalErr = err
        },
      },
    )

    const loadingTask = pdfjs.getDocument({
      range: range as unknown as pdfjs.PDFDataRangeTransport,
      disableRange: false,
      disableStream: true,
      disableAutoFetch: true,
      useSystemFonts: true,
    })

    const doc = await loadingTask.promise
    expect(fatalErr).toBeNull()
    expect(doc.numPages).toBe(320)

    const p1 = await doc.getPage(1)
    const p1Text = await p1.getTextContent()
    expect(p1Text.items.length).toBeGreaterThan(0)
    p1.cleanup()

    // Strictly HEAD + 206 Ranges, zero un-ranged GETs, and not fetching whole file!
    expect(log.headCount).toBe(1)
    expect(log.unrangedGets).toBe(0)
    expect(log.rangeRequests.length).toBeGreaterThan(0)
    expect(log.totalRangeBytes).toBeLessThan(pdfBytes.byteLength)

    // Jumping to page 300 fetches only additional range chunks on demand
    const p300 = await doc.getPage(300)
    const p300Text = await p300.getTextContent()
    expect(p300Text.items.length).toBeGreaterThan(0)
    p300.cleanup()
    expect(log.unrangedGets).toBe(0)

    await loadingTask.destroy()
    expect(range.isAborted()).toBe(true)
    expect(range.inFlightCount()).toBe(0)
  })

  it('opens a small PDF (< 64KB) via HEAD + 206 Range with zero un-ranged GETs', async () => {
    const pdfBytes = new Uint8Array(readFileSync(SMALL_PDF_PATH))
    const { fetchFn, log } = makeMockWbFileFetch(pdfBytes)
    const url = 'wbfile://localhost/%2Ffixtures%2Fps-function.pdf'

    const length = await probePdfLength(url, { fetchFn })
    const range = createWbFileRangeTransport(
      pdfjs.PDFDataRangeTransport as unknown as new (
        length: number,
        initialData: Uint8Array | null,
      ) => PDFDataRangeTransportBase,
      { url, length, fetchFn },
    )

    const loadingTask = pdfjs.getDocument({
      range: range as unknown as pdfjs.PDFDataRangeTransport,
      disableRange: false,
      disableStream: true,
      disableAutoFetch: true,
      useSystemFonts: true,
    })

    const doc = await loadingTask.promise
    expect(doc.numPages).toBeGreaterThanOrEqual(1)
    expect(log.headCount).toBe(1)
    expect(log.unrangedGets).toBe(0)
    expect(log.rangeRequests.length).toBeGreaterThan(0)

    await loadingTask.destroy()
    expect(range.isAborted()).toBe(true)
  })
})

describe('WbFileRangeTransport validation and abort behavior', () => {
  class StubBaseTransport implements PDFDataRangeTransportBase {
    length: number
    initialData: Uint8Array | null
    progressiveDone: boolean
    received: { begin: number; chunk: Uint8Array | null }[] = []

    constructor(length: number, initialData: Uint8Array | null, progressiveDone = false) {
      this.length = length
      this.initialData = initialData
      this.progressiveDone = progressiveDone
    }

    onDataRange(begin: number, chunk: Uint8Array | null): void {
      this.received.push({ begin, chunk })
    }

    requestDataRange(_begin: number, _end: number): void {}
    abort(): void {}
  }

  it('rejects non-206 status, mismatched Content-Range, and truncated bodies', async () => {
    const cases: { name: string; response: () => Response }[] = [
      {
        name: '200 instead of 206',
        response: () =>
          new Response(new Uint8Array(10), {
            status: 200,
            headers: { 'Content-Range': 'bytes 0-9/100' },
          }),
      },
      {
        name: 'mismatched Content-Range start',
        response: () =>
          new Response(new Uint8Array(10), {
            status: 206,
            headers: { 'Content-Range': 'bytes 1-10/100' },
          }),
      },
      {
        name: 'mismatched Content-Range total',
        response: () =>
          new Response(new Uint8Array(10), {
            status: 206,
            headers: { 'Content-Range': 'bytes 0-9/999' },
          }),
      },
      {
        name: 'consistent but short Content-Range',
        response: () =>
          new Response(new Uint8Array(5), {
            status: 206,
            headers: { 'Content-Range': 'bytes 0-4/100' },
          }),
      },
      {
        name: 'body length mismatch',
        response: () =>
          new Response(new Uint8Array(5), {
            status: 206,
            headers: { 'Content-Range': 'bytes 0-9/100' },
          }),
      },
    ]

    for (const c of cases) {
      const errors: Error[] = []
      const transport = createWbFileRangeTransport(StubBaseTransport, {
        url: 'wbfile://localhost/%2Ftest.pdf',
        length: 100,
        fetchFn: (async () => c.response()) as typeof fetch,
        onFatalError: (err) => errors.push(err),
      })
      transport.requestDataRange(0, 10)
      await new Promise((r) => setTimeout(r, 10))
      expect(errors, c.name).toHaveLength(1)
      expect(transport.received, c.name).toHaveLength(0)
      expect(transport.isAborted(), c.name).toBe(true)
    }
  })

  it('rejects HEAD 403/404, empty files, and Accept-Ranges: none', async () => {
    await expect(
      probePdfLength('wbfile://localhost/%2Fmissing.pdf', {
        fetchFn: (async () => new Response(null, { status: 404 })) as typeof fetch,
      }),
    ).rejects.toMatchObject({ name: 'MissingPDFException' })

    await expect(
      probePdfLength('wbfile://localhost/%2Fempty.pdf', {
        fetchFn: (async () =>
          new Response(null, {
            status: 200,
            headers: { 'Content-Length': '0', 'Accept-Ranges': 'bytes' },
          })) as typeof fetch,
      }),
    ).rejects.toMatchObject({ name: 'InvalidPDFException' })

    await expect(
      probePdfLength('wbfile://localhost/%2Fnoranges.pdf', {
        fetchFn: (async () =>
          new Response(null, {
            status: 200,
            headers: { 'Content-Length': '100', 'Accept-Ranges': 'none' },
          })) as typeof fetch,
      }),
    ).rejects.toMatchObject({ name: 'UnexpectedResponseException' })
  })

  it('abort() cancels in-flight fetches and suppresses late onDataRange delivery', async () => {
    let capturedSignal: AbortSignal | undefined
    let resolveFetch!: (r: Response) => void
    const transport = createWbFileRangeTransport(StubBaseTransport, {
      url: 'wbfile://localhost/%2Fslow.pdf',
      length: 100,
      fetchFn: ((_u: RequestInfo | URL, init?: RequestInit) => {
        capturedSignal = init?.signal ?? undefined
        return new Promise<Response>((resolve) => {
          resolveFetch = resolve
        })
      }) as typeof fetch,
    })

    transport.requestDataRange(0, 10)
    expect(transport.inFlightCount()).toBe(1)
    expect(capturedSignal?.aborted).toBe(false)

    transport.abort()
    expect(transport.isAborted()).toBe(true)
    expect(capturedSignal?.aborted).toBe(true)
    expect(transport.inFlightCount()).toBe(0)

    // Even if the underlying fetch resolves late, onDataRange must not fire.
    resolveFetch(
      new Response(new Uint8Array(10), {
        status: 206,
        headers: { 'Content-Range': 'bytes 0-9/100' },
      }),
    )
    await new Promise((r) => setTimeout(r, 10))
    expect(transport.received).toHaveLength(0)
  })
})
