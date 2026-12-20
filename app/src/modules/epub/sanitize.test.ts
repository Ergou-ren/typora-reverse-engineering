// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import {
  resolveEpubEntryPath,
  resolveEpubInternalLink,
  sanitizeEpubChapter,
  sanitizeEpubCss,
} from './sanitize'

const mockResolveAsset = (entryPath: string) =>
  `wbepub://localhost/%2Fbooks%2Fdemo.epub/${encodeURIComponent(entryPath)}`

describe('EPUB path resolution & traversal defense', () => {
  it('resolves relative paths including ../ and percent-encoded segments', () => {
    expect(resolveEpubEntryPath('OEBPS/text/ch1.xhtml', '../images/fig%201.png#top')).toBe(
      'OEBPS/images/fig 1.png',
    )
    expect(resolveEpubEntryPath('OEBPS/text/ch1.xhtml', './local.css?v=1')).toBe(
      'OEBPS/text/local.css',
    )
    expect(resolveEpubInternalLink('OEBPS/text/ch1.xhtml', 'ch2.xhtml#sec-2')).toEqual({
      entryPath: 'OEBPS/text/ch2.xhtml',
      fragment: 'sec-2',
    })
  })

  it('rejects root escapes, absolute paths, backslashes, NUL bytes, and external schemes', () => {
    for (const bad of [
      '../../../etc/passwd',
      '/etc/passwd',
      '..\\secret.png',
      'a\0b.png',
      'https://evil.example/a.png',
      'http://evil.example/a.png',
      '//evil.example/a.png',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
    ]) {
      expect(resolveEpubEntryPath('OEBPS/text/ch1.xhtml', bad)).toBeNull()
    }
  })
})

describe('EPUB CSS sanitizer', () => {
  it('strips @import, external url(), javascript:, expression(), and rewrites relative url()', () => {
    const dirty = `
      /* comment */
      @import url("https://evil.example/remote.css");
      @import "https://evil.example/remote2.css";
      @font-face {
        font-family: BookSerif;
        src: url('../fonts/serif.woff2') format('woff2'), url('https://evil.example/track.woff2');
      }
      body {
        background-image: url("../images/bg%201.png");
        list-style-image: url(//evil.example/pixel.gif);
        width: expression(alert(1));
        color: #222;
      }
    `
    const clean = sanitizeEpubCss(dirty, {
      baseEntryPath: 'OEBPS/styles/main.css',
      resolveAssetUrl: mockResolveAsset,
    })

    expect(clean).not.toMatch(/@import/i)
    expect(clean).not.toContain('evil.example')
    expect(clean).not.toMatch(/expression\s*\(/i)
    expect(clean).toContain('wbepub://localhost/%2Fbooks%2Fdemo.epub/OEBPS%2Ffonts%2Fserif.woff2')
    expect(clean).toContain('wbepub://localhost/%2Fbooks%2Fdemo.epub/OEBPS%2Fimages%2Fbg%201.png')
    expect(clean).toContain('color: #222')
  })
})

describe('EPUB XHTML chapter sanitizer', () => {
  it('strips active scripts, event handlers, dangerous tags, meta refresh, and javascript: links', () => {
    const dirty = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <title>Security Test Chapter</title>
  <meta http-equiv="refresh" content="0;url=https://evil.example"/>
  <link rel="stylesheet" href="../styles/book.css"/>
  <link rel="stylesheet" href="https://evil.example/remote.css"/>
  <style>
    @import url("https://evil.example/bad.css");
    p.lead { color: #333; background: url('../images/dot.png'); }
  </style>
</head>
<body>
  <h1>章节标题</h1>
  <script>window.__EPUB_XSS__ = true;</script>
  <img src="../images/ok%20pic.png" onerror="window.__EPUB_XSS__ = true" alt="ok"/>
  <img src="https://evil.example/tracker.png" srcset="https://evil.example/2x.png 2x" alt="ext"/>
  <svg onload="window.__EPUB_XSS__ = true" viewBox="0 0 10 10">
    <image href="../images/vec.png"/>
    <image href="https://evil.example/svg-ext.png"/>
    <use id="use-local" href="#shape1"/>
    <use id="use-ext" href="https://evil.example/sprite.svg#x"/>
  </svg>
  <iframe src="https://evil.example/frame.html"></iframe>
  <object data="https://evil.example/x.swf"></object>
  <embed src="https://evil.example/x.swf"/>
  <form action="https://evil.example/steal"><input type="text"/></form>
  <a id="js-link" href="javascript:alert(1)">bad link</a>
  <a id="anchor-link" href="#sec-1">anchor</a>
  <a id="internal-link" href="ch2.xhtml#part-2">next chapter</a>
  <a id="external-link" href="https://example.org/docs">external</a>
  <p style="background: url('https://evil.example/px.png'); color: green;">安全正文</p>
</body>
</html>`

    const res = sanitizeEpubChapter(dirty, {
      chapterHref: 'OEBPS/text/ch1.xhtml',
      resolveAssetUrl: mockResolveAsset,
    })

    expect(res.title).toBe('Security Test Chapter')
    expect(res.stylesheetUrls).toEqual([
      'wbepub://localhost/%2Fbooks%2Fdemo.epub/OEBPS%2Fstyles%2Fbook.css',
    ])
    expect(res.inlineStyles).toHaveLength(1)
    expect(res.inlineStyles[0]).not.toContain('evil.example')
    expect(res.inlineStyles[0]).toContain(
      'wbepub://localhost/%2Fbooks%2Fdemo.epub/OEBPS%2Fimages%2Fdot.png',
    )

    const host = document.createElement('div')
    host.innerHTML = res.bodyHtml

    expect(host.querySelector('script')).toBeNull()
    expect(host.querySelector('iframe')).toBeNull()
    expect(host.querySelector('object')).toBeNull()
    expect(host.querySelector('embed')).toBeNull()
    expect(host.querySelector('form')).toBeNull()
    expect(host.querySelector('meta')).toBeNull()
    expect(res.bodyHtml).not.toMatch(/onerror|onload|javascript:/i)
    expect(res.bodyHtml).not.toContain('evil.example/tracker.png')
    expect(res.bodyHtml).not.toContain('evil.example/svg-ext.png')
    expect(res.bodyHtml).not.toContain('evil.example/px.png')

    const imgs = host.querySelectorAll('img')
    expect(imgs[0].getAttribute('src')).toBe(
      'wbepub://localhost/%2Fbooks%2Fdemo.epub/OEBPS%2Fimages%2Fok%20pic.png',
    )
    expect(imgs[0].hasAttribute('onerror')).toBe(false)
    expect(imgs[1].hasAttribute('src')).toBe(false)
    expect(imgs[1].hasAttribute('srcset')).toBe(false)

    const svgImages = host.querySelectorAll('svg image')
    expect(svgImages[0].getAttribute('href')).toBe(
      'wbepub://localhost/%2Fbooks%2Fdemo.epub/OEBPS%2Fimages%2Fvec.png',
    )
    expect(svgImages[1].hasAttribute('href')).toBe(false)
    expect(res.bodyHtml).not.toContain('sprite.svg')
    expect(host.querySelector('#use-ext')?.getAttribute('href') ?? null).toBeNull()

    expect(host.querySelector('#js-link')?.hasAttribute('href')).toBe(false)
    expect(host.querySelector('#anchor-link')?.getAttribute('data-epub-link')).toBe('anchor')
    expect(host.querySelector('#anchor-link')?.getAttribute('data-epub-fragment')).toBe('sec-1')

    const internal = host.querySelector('#internal-link')!
    expect(internal.getAttribute('data-epub-link')).toBe('internal')
    expect(internal.getAttribute('data-epub-href')).toBe('OEBPS/text/ch2.xhtml')
    expect(internal.getAttribute('data-epub-fragment')).toBe('part-2')

    const ext = host.querySelector('#external-link')!
    expect(ext.getAttribute('data-epub-link')).toBe('external')
    expect(ext.getAttribute('data-epub-external-url')).toBe('https://example.org/docs')
    expect(ext.getAttribute('rel')).toBe('noopener noreferrer')
  })
})
