// @vitest-environment jsdom
// End-to-end compatibility & security regression tests against the committed
// clean-room EPUB 2/3 & malicious security fixtures in `app/fixtures/epub/`
// (Issue #154, ADR 0016 §2.2).
import { describe, it, expect, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { sanitizeEpubChapter } from './sanitize'
import { mountEpubSandboxFrame, readCurrentPicaThemeVars } from './sandboxFrame'

const FIXTURE_DIR = resolve(__dirname, '..', '..', '..', 'fixtures', 'epub')

/** Minimal zero-dependency ZIP reader for committed clean-room EPUB fixtures. */
function readZipEntries(zipPath: string): Map<string, Buffer> {
  const buf = readFileSync(zipPath)
  // Locate End of Central Directory (0x06054b50) from the end of the file.
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error(`Invalid ZIP archive: ${zipPath}`)
  const entryCount = buf.readUInt16LE(eocd + 10)
  const centralOffset = buf.readUInt32LE(eocd + 16)

  const entries = new Map<string, Buffer>()
  let pos = centralOffset
  for (let n = 0; n < entryCount; n++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('Corrupt central directory')
    const method = buf.readUInt16LE(pos + 10)
    const compSize = buf.readUInt32LE(pos + 20)
    const nameLen = buf.readUInt16LE(pos + 28)
    const extraLen = buf.readUInt16LE(pos + 30)
    const commentLen = buf.readUInt16LE(pos + 32)
    const localOffset = buf.readUInt32LE(pos + 42)
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')
    pos += 46 + nameLen + extraLen + commentLen

    const localNameLen = buf.readUInt16LE(localOffset + 26)
    const localExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const slice = buf.subarray(dataStart, dataStart + compSize)
    const raw = method === 0 ? slice : method === 8 ? inflateRawSync(slice) : Buffer.alloc(0)
    entries.set(name, raw)
  }
  return entries
}

const resolveAsset = (epubPath: string) => (entryPath: string) =>
  `wbepub://localhost/${encodeURIComponent(epubPath)}/${encodeURIComponent(entryPath)}`

afterEach(() => {
  document.body.innerHTML = ''
})

describe('EPUB clean-room fixtures E2E compatibility & security regression (#154)', () => {
  it('sanitizes sample-epub3-cjk.epub chapters with CJK prose, local PNG/SVG figures, and cross-chapter links intact', () => {
    const epubPath = resolve(FIXTURE_DIR, 'sample-epub3-cjk.epub')
    const entries = readZipEntries(epubPath)
    expect(entries.get('mimetype')?.toString('utf8')).toBe('application/epub+zip')
    expect(entries.has('OEBPS/nav.xhtml')).toBe(true)
    expect(entries.has('OEBPS/images/diagram.png')).toBe(true)
    expect(entries.has('OEBPS/images/architecture.svg')).toBe(true)

    const ch0Xhtml = entries.get('OEBPS/text/ch0.xhtml')!.toString('utf8')
    const sanitized = sanitizeEpubChapter(ch0Xhtml, {
      chapterHref: 'OEBPS/text/ch0.xhtml',
      resolveAssetUrl: resolveAsset(epubPath),
    })

    expect(sanitized.bodyHtml).toContain('第一章 分布式共识基础')
    expect(sanitized.bodyHtml).toContain('分布式共识算法')
    expect(sanitized.bodyHtml).toContain(encodeURIComponent('OEBPS/images/diagram.png'))
    expect(sanitized.bodyHtml).toContain(encodeURIComponent('OEBPS/images/architecture.svg'))
    expect(sanitized.bodyHtml).toContain('data-epub-href="OEBPS/text/ch1.xhtml"')
    expect(sanitized.bodyHtml).toContain('data-epub-fragment="sec-quorum"')
    expect(sanitized.stylesheetUrls).toEqual([resolveAsset(epubPath)('OEBPS/styles/book.css')])
  })

  it('sanitizes sample-epub2-ncx.epub chapters cleanly for EPUB 2 compatibility', () => {
    const epubPath = resolve(FIXTURE_DIR, 'sample-epub2-ncx.epub')
    const entries = readZipEntries(epubPath)
    expect(entries.has('OEBPS/toc.ncx')).toBe(true)

    const intro = sanitizeEpubChapter(entries.get('OEBPS/intro.xhtml')!.toString('utf8'), {
      chapterHref: 'OEBPS/intro.xhtml',
      resolveAssetUrl: resolveAsset(epubPath),
    })
    expect(intro.bodyHtml).toContain('EPUB 2.0 archive')
    expect(intro.bodyHtml).toContain('data-epub-href="OEBPS/details.xhtml"')

    const details = sanitizeEpubChapter(entries.get('OEBPS/details.xhtml')!.toString('utf8'), {
      chapterHref: 'OEBPS/details.xhtml',
      resolveAssetUrl: resolveAsset(epubPath),
    })
    expect(details.bodyHtml).toContain('pica-epub2-ncx-token')
  })

  it('neutralizes every active XSS, remote tracker, CSS @import, iframe, and traversal payload in security-malicious.epub while keeping benign content', () => {
    const epubPath = resolve(FIXTURE_DIR, 'security-malicious.epub')
    const entries = readZipEntries(epubPath)
    const payloadsXhtml = entries.get('OEBPS/text/payloads.xhtml')!.toString('utf8')

    const sanitized = sanitizeEpubChapter(payloadsXhtml, {
      chapterHref: 'OEBPS/text/payloads.xhtml',
      resolveAssetUrl: resolveAsset(epubPath),
    })

    // 1. Active script, iframe, inline handlers, and javascript: URIs are 100% stripped.
    expect(sanitized.bodyHtml).not.toMatch(/<script/i)
    expect(sanitized.bodyHtml).not.toMatch(/<iframe/i)
    expect(sanitized.bodyHtml).not.toMatch(/\bonerror\s*=/i)
    expect(sanitized.bodyHtml).not.toMatch(/\bonload\s*=/i)
    expect(sanitized.bodyHtml).not.toMatch(/javascript:/i)
    expect(sanitized.bodyHtml).not.toContain('__picaPwn')

    // 2. Remote tracker URLs, CSS @import, and path traversal are 100% blocked.
    expect(sanitized.bodyHtml).not.toContain('https://example.invalid')
    expect(sanitized.bodyHtml).not.toContain('etc/passwd')
    for (const css of sanitized.inlineStyles) {
      expect(css).not.toContain('@import')
      expect(css).not.toContain('https://example.invalid')
    }

    // 3. Benign prose and legitimate local PNG remain intact via wbepub:.
    expect(sanitized.bodyHtml).toContain('Benign body text must remain readable')
    expect(sanitized.bodyHtml).toContain(encodeURIComponent('OEBPS/images/safe.png'))

    // 4. Mounted sandbox iframe enforces strict <meta CSP script-src 'none'> & no top-nav/forms/popups.
    const host = document.createElement('div')
    document.body.appendChild(host)
    const handle = mountEpubSandboxFrame(host, {
      chapter: sanitized,
      theme: readCurrentPicaThemeVars(),
      os: 'mac',
      title: 'Security Payloads',
    })
    expect(handle.iframe.getAttribute('sandbox')).toBe('allow-same-origin allow-scripts')
    expect(handle.iframe.srcdoc).toContain("script-src 'none'")
    expect(handle.iframe.srcdoc).toContain("default-src 'none'")
    expect(handle.iframe.srcdoc).toContain("connect-src 'none'")
    expect(handle.iframe.srcdoc).not.toContain('__picaPwn')
    expect(handle.iframe.srcdoc).not.toContain('https://example.invalid')
    handle.destroy()
  })
})
