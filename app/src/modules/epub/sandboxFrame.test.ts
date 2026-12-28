// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  buildSandboxCsp,
  buildSandboxSrcdoc,
  mountEpubSandboxFrame,
  readCurrentPicaThemeVars,
  type EpubLinkClick,
} from './sandboxFrame'
import { sanitizeEpubChapter } from './sanitize'

afterEach(() => {
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('data-epub-tone')
  document.documentElement.style.cssText = ''
})

describe('EPUB sandbox iframe + strict <meta CSP> (ADR 0016 §2.2)', () => {
  it('builds strict no-script CSP directives per platform', () => {
    const macCsp = buildSandboxCsp('mac')
    expect(macCsp).toContain("default-src 'none'")
    expect(macCsp).toContain("script-src 'none'")
    expect(macCsp).toContain("connect-src 'none'")
    expect(macCsp).toContain("object-src 'none'")
    expect(macCsp).toContain("base-uri 'none'")
    expect(macCsp).toContain("form-action 'none'")
    expect(macCsp).toContain('img-src wbepub: data:')
    expect(macCsp).toContain("style-src 'unsafe-inline' wbepub:")
    expect(macCsp).toContain('font-src wbepub: data:')
    expect(macCsp).not.toContain('allow-scripts')
    expect(macCsp).not.toContain('unsafe-eval')

    const winCsp = buildSandboxCsp('windows')
    expect(winCsp).toContain('http://wbepub.localhost')
    expect(winCsp).toContain("script-src 'none'")
    expect(winCsp).toContain("base-uri 'none'")
    expect(winCsp).toContain("form-action 'none'")
  })

  it('mounts iframe with restricted sandbox + strict <meta CSP script-src none> and wires host listeners', () => {
    const chapter = sanitizeEpubChapter(
      '<html><body><h1>测试章节</h1><p>中文排版内容</p><a href="ch2.xhtml#top">下一章</a></body></html>',
      {
        chapterHref: 'OEBPS/text/ch1.xhtml',
        resolveAssetUrl: (p) => `wbepub://localhost/%2Fbook.epub/${encodeURIComponent(p)}`,
      },
    )

    const srcdoc = buildSandboxSrcdoc(chapter, { os: 'mac' })
    expect(srcdoc).toContain('<meta http-equiv="Content-Security-Policy"')
    expect(srcdoc).toContain('script-src &#39;none&#39;'.replace(/&#39;/g, "'"))
    expect(srcdoc).toContain('data-pica-epub-theme="true"')
    expect(srcdoc).toContain('中文排版内容')

    const clicks: EpubLinkClick[] = []
    const container = document.createElement('div')
    document.body.appendChild(container)
    const handle = mountEpubSandboxFrame(container, {
      chapter,
      os: 'mac',
      onLinkClick: (link) => clicks.push(link),
    })

    expect(handle.iframe.getAttribute('sandbox')).toBe('allow-same-origin allow-scripts')
    expect(handle.iframe.getAttribute('sandbox')).not.toContain('allow-top-navigation')
    expect(handle.iframe.getAttribute('sandbox')).not.toContain('allow-forms')
    expect(handle.iframe.getAttribute('sandbox')).not.toContain('allow-popups')
    expect(handle.iframe.getAttribute('sandbox')).not.toContain('allow-modals')
    expect(handle.iframe.getAttribute('sandbox')).not.toContain('allow-downloads')
    expect(handle.iframe.getAttribute('referrerpolicy')).toBe('no-referrer')

    // Simulate parsed contentDocument in jsdom so we verify host link interception & live theme update.
    const doc = handle.iframe.contentDocument!
    doc.open()
    doc.write(handle.iframe.srcdoc)
    doc.close()
    handle.iframe.dispatchEvent(new Event('load'))

    const cspMeta = doc.querySelector('meta[http-equiv="Content-Security-Policy"]')
    expect(cspMeta).not.toBeNull()
    expect(cspMeta?.getAttribute('content')).toContain("script-src 'none'")
    expect(doc.body.textContent).toContain('中文排版内容')

    // Click internal link -> intercepted by host callback, default prevented.
    const link = doc.querySelector<HTMLAnchorElement>('a[data-epub-link="internal"]')!
    const clickEv = new MouseEvent('click', { bubbles: true, cancelable: true })
    link.dispatchEvent(clickEv)
    expect(clickEv.defaultPrevented).toBe(true)
    expect(clicks).toEqual([{ kind: 'internal', href: 'OEBPS/text/ch2.xhtml', fragment: 'top' }])

    // Live theme update mutates CSS variables inside iframe without reload.
    handle.updateTheme({
      bg: '#000000',
      ink: '#f0f0f0',
      inkSoft: '#a0a0a0',
      accent: '#58a6ff',
      rule: '#30363d',
      codeBg: '#161b22',
      fontBody: 'sans-serif',
      fontMono: 'monospace',
      fontSizePx: 16,
    })
    const themeStyle = doc.querySelector('style[data-pica-epub-theme]')!
    expect(themeStyle.textContent).toContain('--pica-epub-bg: #000000')
    expect(themeStyle.textContent).toContain('--pica-epub-font-size: 16px')

    // Host can read selection text from iframe window.
    const win = handle.iframe.contentWindow!
    vi.spyOn(win, 'getSelection').mockReturnValue({
      toString: () => '中文排版内容',
    } as Selection)
    expect(handle.getSelectionText()).toBe('中文排版内容')

    handle.destroy()
    expect(container.querySelector('iframe')).toBeNull()
  })

  it('re-binds listeners, live theme, scrollFraction, and calls onReload when iframe reloads after DOM adoption (Issue #198)', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const chapter = sanitizeEpubChapter(
      '<html><body><p>Scrollable chapter</p><a href="ch3.xhtml">Next</a></body></html>',
      {
        chapterHref: 'OEBPS/text/ch1.xhtml',
        resolveAssetUrl: (p) => `wbepub://localhost/%2Fbook.epub/${encodeURIComponent(p)}`,
      },
    )
    const clicks: EpubLinkClick[] = []
    const reloads: Document[] = []
    const handle = mountEpubSandboxFrame(container, {
      chapter,
      os: 'mac',
      onLinkClick: (link) => clicks.push(link),
      onReload: (doc) => {
        reloads.push(doc)
      },
    })

    // First load
    const doc1 = handle.iframe.contentDocument!
    doc1.open()
    doc1.write(handle.iframe.srcdoc)
    doc1.close()
    handle.iframe.dispatchEvent(new Event('load'))
    await handle.ready
    expect(reloads).toHaveLength(0)

    // Apply a live theme update and set a non-zero scroll fraction.
    handle.updateTheme({
      bg: '#101010',
      ink: '#eeeeee',
      inkSoft: '#999999',
      accent: '#58a6ff',
      rule: '#333333',
      codeBg: '#202020',
      fontBody: 'sans-serif',
      fontMono: 'monospace',
      fontSizePx: 18,
    })
    handle.setScrollFraction(0.5)

    // Simulate WebKit reloading the iframe with a fresh Document upon appendChild(host).
    const doc2 = document.implementation.createHTMLDocument('reloaded')
    doc2.open()
    doc2.write(handle.iframe.srcdoc)
    doc2.close()
    const scrollEl = doc2.documentElement
    Object.defineProperty(scrollEl, 'scrollHeight', { value: 2000, configurable: true })
    Object.defineProperty(scrollEl, 'clientHeight', { value: 1000, configurable: true })
    Object.defineProperty(handle.iframe, 'contentDocument', { value: doc2, configurable: true })

    handle.iframe.dispatchEvent(new Event('load'))

    expect(reloads).toEqual([doc2])
    // Live theme re-applied onto the reloaded document.
    expect(doc2.querySelector('style[data-pica-epub-theme]')?.textContent).toContain(
      '--pica-epub-bg: #101010',
    )
    expect(doc2.querySelector('style[data-pica-epub-theme]')?.textContent).toContain(
      '--pica-epub-font-size: 18px',
    )
    // Scroll fraction restored on the reloaded document.
    expect(scrollEl.scrollTop).toBe(500)
    // Link click interception & shortcut forwarding remain active on the reloaded document.
    const link2 = doc2.querySelector<HTMLAnchorElement>('a[data-epub-link="internal"]')!
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true })
    link2.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
    expect(clicks).toEqual([{ kind: 'internal', href: 'OEBPS/text/ch3.xhtml', fragment: null }])

    handle.destroy()
  })

  it('skips stale scrollFraction overwrite when onReload returns true (#202)', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const chapter = sanitizeEpubChapter('<html><body><p>Target paragraph</p></body></html>', {
      chapterHref: 'OEBPS/text/ch1.xhtml',
      resolveAssetUrl: (p) => `wbepub://localhost/%2Fbook.epub/${encodeURIComponent(p)}`,
    })
    const handle = mountEpubSandboxFrame(container, {
      chapter,
      os: 'mac',
      onReload: (doc) => {
        doc.documentElement.scrollTop = 120
        return true
      },
    })

    const doc1 = handle.iframe.contentDocument!
    doc1.open()
    doc1.write(handle.iframe.srcdoc)
    doc1.close()
    handle.iframe.dispatchEvent(new Event('load'))
    await handle.ready

    handle.setScrollFraction(0.8)

    const doc2 = document.implementation.createHTMLDocument('reloaded-cfi')
    doc2.open()
    doc2.write(handle.iframe.srcdoc)
    doc2.close()
    Object.defineProperty(doc2.documentElement, 'scrollHeight', { value: 2000, configurable: true })
    Object.defineProperty(doc2.documentElement, 'clientHeight', { value: 1000, configurable: true })
    Object.defineProperty(handle.iframe, 'contentDocument', { value: doc2, configurable: true })

    handle.iframe.dispatchEvent(new Event('load'))
    expect(doc2.documentElement.scrollTop).toBe(120)

    handle.destroy()
  })

  it('resolves --epub-bg / --surface (never --paper) and switches paper tone variables cleanly (Issue #292)', () => {
    const rootStyle = document.documentElement.style
    rootStyle.setProperty('--paper', '#f5f5f7')
    rootStyle.setProperty('--surface', '#ffffff')
    rootStyle.setProperty('--ink', '#1c1c21')

    // Even when --paper is cool gray, default EPUB background resolves to --surface (#ffffff)
    expect(readCurrentPicaThemeVars().bg).toBe('#ffffff')

    // Tone-specific tokens take precedence over --epub-bg / --surface
    rootStyle.setProperty('--epub-bg', '#ffffff')
    rootStyle.setProperty('--epub-tone-default-bg', '#ffffff')
    rootStyle.setProperty('--epub-tone-default-ink', '#1c1c21')
    rootStyle.setProperty('--epub-tone-warm-bg', '#faf7f1')
    rootStyle.setProperty('--epub-tone-warm-ink', '#26231f')
    rootStyle.setProperty('--epub-tone-warm-ink-soft', '#61584d')
    rootStyle.setProperty('--epub-tone-warm-code-bg', '#f1ece2')
    rootStyle.setProperty('--epub-tone-warm-rule', '#e2dacb')
    rootStyle.setProperty('--epub-tone-sage-bg', '#f1f6f1')
    rootStyle.setProperty('--epub-tone-sage-ink', '#1f2922')

    expect(readCurrentPicaThemeVars(undefined, 'default').bg).toBe('#ffffff')
    const warmVars = readCurrentPicaThemeVars(undefined, 'warm')
    expect(warmVars.bg).toBe('#faf7f1')
    expect(warmVars.ink).toBe('#26231f')
    expect(warmVars.inkSoft).toBe('#61584d')
    expect(warmVars.codeBg).toBe('#f1ece2')
    expect(warmVars.rule).toBe('#e2dacb')

    document.documentElement.dataset.epubTone = 'sage'
    const sageVars = readCurrentPicaThemeVars()
    expect(sageVars.bg).toBe('#f1f6f1')
    expect(sageVars.ink).toBe('#1f2922')
  })
})
