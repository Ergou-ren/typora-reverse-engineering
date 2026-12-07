// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { browserPlatform } from './browser'
import { tauriPlatform } from './tauri'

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
  })
})
