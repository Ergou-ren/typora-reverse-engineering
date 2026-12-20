// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { browserPlatform, clearBrowserMockEpubs, registerBrowserMockEpub } from './browser'
import { tauriPlatform } from './tauri'

describe('platform openExternalUrl & isPathGranted', () => {
  it('allows only http and https URLs in browserPlatform.openExternalUrl', async () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null)
    try {
      await browserPlatform.openExternalUrl('https://example.com/a?b=1')
      await browserPlatform.openExternalUrl('http://example.com/')
      expect(openSpy).toHaveBeenCalledTimes(2)
      expect(openSpy).toHaveBeenNthCalledWith(
        1,
        'https://example.com/a?b=1',
        '_blank',
        'noopener,noreferrer',
      )

      for (const bad of [
        'javascript:alert(1)',
        'file:///etc/passwd',
        'data:text/html,hi',
        'mailto:a@b.com',
        'not a url',
      ]) {
        await expect(browserPlatform.openExternalUrl(bad)).rejects.toThrow()
      }
      expect(openSpy).toHaveBeenCalledTimes(2)
      expect(await browserPlatform.isPathGranted('/any/path.pdf')).toBe(true)
    } finally {
      openSpy.mockRestore()
    }
  })
})

describe('platform pdfFileUrl', () => {
  it('returns null in browser fallback and percent-encoded wbfile URL in tauri', () => {
    expect(browserPlatform.pdfFileUrl('/docs/my paper.pdf')).toBeNull()
    expect(tauriPlatform.pdfFileUrl('/docs/my paper#1.pdf')).toBe(
      'wbfile://localhost/%2Fdocs%2Fmy%20paper%231.pdf',
    )
  })
})

describe('browserPlatform metadata fallback', () => {
  it('resolves stable document ids and roundtrips reading state in memory', async () => {
    const first = await browserPlatform.metadataResolveDocument('/docs/a.pdf', 'pdf')
    const second = await browserPlatform.metadataResolveDocument('/docs/a.pdf', 'pdf')
    const other = await browserPlatform.metadataResolveDocument('/docs/b.pdf', 'pdf')

    expect(first.id).toBe(second.id)
    expect(first.possiblyOutdated).toBe(false)
    expect(other.id).not.toBe(first.id)

    expect(await browserPlatform.metadataReadingStateGet(first.id)).toBeNull()
    const state = { page: 4, zoom: 1.25, scrollY: 180 }
    await browserPlatform.metadataReadingStateSet(first.id, state)
    expect(await browserPlatform.metadataReadingStateGet(first.id)).toEqual(state)

    const unsub = browserPlatform.onMetadataDocumentUpdated(() => {})
    expect(typeof unsub).toBe('function')
    unsub()

    expect(await browserPlatform.metadataAnnotationsList(first.id)).toEqual([])
    const created = await browserPlatform.metadataAnnotationUpsert({
      documentId: first.id,
      kind: 'highlight',
      color: 'yellow',
      pageIndex: 1,
      anchorJson: {
        v: 1,
        page: 2,
        rects: [[10, 20, 100, 34]],
        quote: { exact: 'hello', prefix: '', suffix: '' },
      },
      note: '',
    })
    expect(created.id).toBeTruthy()
    expect(created.unlocated).toBe(false)
    const marked = await browserPlatform.metadataAnnotationUpsert({
      id: created.id,
      documentId: first.id,
      kind: 'highlight',
      color: 'yellow',
      pageIndex: 1,
      anchorJson: created.anchorJson,
      note: '',
      unlocated: true,
    })
    expect(marked.unlocated).toBe(true)
    // Omitting `unlocated` on update preserves existing `unlocated: true`.
    const edited = await browserPlatform.metadataAnnotationUpsert({
      id: created.id,
      documentId: first.id,
      kind: 'note',
      color: 'blue',
      pageIndex: 1,
      anchorJson: created.anchorJson,
      note: 'keep unlocated',
    })
    expect(edited.unlocated).toBe(true)
    expect(await browserPlatform.metadataAnnotationsList(first.id)).toHaveLength(1)
    expect((await browserPlatform.metadataAnnotationsList(first.id))[0].unlocated).toBe(true)
    // Explicitly passing `unlocated: false` clears it.
    const cleared = await browserPlatform.metadataAnnotationUpsert({
      id: created.id,
      documentId: first.id,
      kind: 'note',
      color: 'blue',
      pageIndex: 1,
      anchorJson: created.anchorJson,
      note: 'keep unlocated',
      unlocated: false,
    })
    expect(cleared.unlocated).toBe(false)
    await browserPlatform.metadataAnnotationDelete(created.id)
    expect(await browserPlatform.metadataAnnotationsList(first.id)).toEqual([])
  })

  it('provides no-op/reject updater fallbacks in browserPlatform', async () => {
    expect(await browserPlatform.updaterCheck()).toBeNull()
    await expect(browserPlatform.updaterDownload()).rejects.toThrow(/browser/)
    await expect(browserPlatform.updaterInstallAndRestart()).rejects.toThrow(/browser/)
    const unsub = browserPlatform.onUpdaterProgress(() => {})
    expect(() => unsub()).not.toThrow()
  })

  it('supports mock EPUB fixtures and rejects unknown EPUBs in browserPlatform', async () => {
    clearBrowserMockEpubs()
    expect(browserPlatform.epubAssetUrl('/books/missing.epub', 'OEBPS/a.png')).toBeNull()
    await expect(browserPlatform.epubOpen('/books/missing.epub')).rejects.toThrow(/browser/)
    await expect(browserPlatform.epubReadChapter('/books/missing.epub', 0)).rejects.toThrow(
      /browser/,
    )

    registerBrowserMockEpub(
      '/books/demo.epub',
      {
        path: '/books/demo.epub',
        title: 'Demo EPUB',
        authors: ['Author'],
        language: 'en',
        identifier: 'id-1',
        coverHref: 'OEBPS/cover.png',
        spine: [
          {
            spineIndex: 0,
            idref: 'ch1',
            href: 'OEBPS/ch1.xhtml',
            mediaType: 'application/xhtml+xml',
            title: 'Ch 1',
          },
        ],
        toc: [
          { title: 'Ch 1', href: 'OEBPS/ch1.xhtml', spineIndex: 0, fragment: null, children: [] },
        ],
      },
      [
        {
          spineIndex: 0,
          href: 'OEBPS/ch1.xhtml',
          mediaType: 'application/xhtml+xml',
          xhtml: '<html><body><p>Hello</p></body></html>',
        },
      ],
      { 'OEBPS/cover.png': 'data:image/png;base64,AA==' },
    )
    try {
      const meta = await browserPlatform.epubOpen('/books/demo.epub')
      expect(meta.title).toBe('Demo EPUB')
      const ch = await browserPlatform.epubReadChapter('/books/demo.epub', 0)
      expect(ch.xhtml).toContain('Hello')
      expect(browserPlatform.epubAssetUrl('/books/demo.epub', 'OEBPS/cover.png')).toBe(
        'data:image/png;base64,AA==',
      )
    } finally {
      clearBrowserMockEpubs()
    }
  })
})
