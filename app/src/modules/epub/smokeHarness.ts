// Dev-only WKWebView security smoke harness for Issue #148 (ADR 0016 §2.2).
// Mounted ONLY when `WORKBENCH_DEBUG_COMMANDS=1` and `WORKBENCH_OPEN` points to
// an `.epub` file before Task 2 (#149) registers the full EPUB reader card.
import { platform } from '../../platform'
import { sanitizeEpubChapter } from './sanitize'
import { mountEpubSandboxFrame, readCurrentPicaThemeVars } from './sandboxFrame'

export async function mountEpubSecuritySmokeHarness(epubPath: string): Promise<void> {
  const existing = document.querySelector('[data-epub-smoke-root]')
  existing?.remove()

  const overlay = document.createElement('div')
  overlay.setAttribute('data-epub-smoke-root', 'true')
  overlay.style.cssText =
    'position:fixed;inset:0;z-index:9999;display:flex;flex-direction:column;background:var(--bg,#fff);color:var(--ink,#111);font-family:var(--font-ui,system-ui,sans-serif);'

  const statusBar = document.createElement('div')
  statusBar.setAttribute('data-epub-smoke-status', 'true')
  statusBar.style.cssText =
    'padding:10px 16px;border-bottom:1px solid var(--rule,#ddd);font-size:13px;line-height:1.5;background:var(--surface-2,#f6f6f6);white-space:pre-wrap;'
  statusBar.textContent = 'EPUB_SMOKE_LOADING'

  const frameHost = document.createElement('div')
  frameHost.style.cssText = 'flex:1;display:flex;min-height:0;'

  overlay.append(statusBar, frameHost)
  document.body.appendChild(overlay)

  try {
    const meta = await platform.epubOpen(epubPath)
    const chapter = await platform.epubReadChapter(epubPath, 0)
    const sanitized = sanitizeEpubChapter(chapter.xhtml, {
      chapterHref: chapter.href,
      resolveAssetUrl: (entryPath) => platform.epubAssetUrl(epubPath, entryPath),
    })

    const handle = mountEpubSandboxFrame(frameHost, {
      chapter: sanitized,
      theme: readCurrentPicaThemeVars({ fontSizePx: 16 }),
      os: platform.os,
      title: meta.title,
    })
    handle.iframe.style.cssText = 'width:100%;height:100%;border:0;display:block;'

    const doc = await handle.ready
    // Give WKWebView time to finish loading wbepub: PNG + CSS resources.
    await new Promise((r) => setTimeout(r, 400))

    const hostWindow = window as unknown as Record<string, unknown>
    const frameWindow = handle.iframe.contentWindow as unknown as Record<string, unknown> | null
    const scriptExecuted = Boolean(
      hostWindow.__EPUB_XSS_CANARY__ || frameWindow?.__EPUB_XSS_CANARY__,
    )

    const localImg = doc.querySelector<HTMLImageElement>('img[data-smoke="local"]')
    const extImg = doc.querySelector<HTMLImageElement>('img[data-smoke="external"]')
    const styledProbe = doc.querySelector<HTMLElement>('[data-smoke="styled"]')
    const computedColor =
      styledProbe && handle.iframe.contentWindow
        ? handle.iframe.contentWindow.getComputedStyle(styledProbe).color
        : ''

    // Verify host can select & read text directly from iframe.contentDocument.
    const textNode = styledProbe?.firstChild
    let selectedText = ''
    if (textNode && handle.iframe.contentWindow) {
      const range = doc.createRange()
      range.selectNodeContents(textNode)
      const sel = handle.iframe.contentWindow.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
      selectedText = handle.getSelectionText()
    }

    const cspMeta = doc
      .querySelector('meta[http-equiv="Content-Security-Policy"]')
      ?.getAttribute('content')

    const report = {
      ok: true,
      title: meta.title,
      spineCount: meta.spine.length,
      tocCount: meta.toc.length,
      sandboxAttr: handle.iframe.getAttribute('sandbox'),
      cspHasScriptNone: Boolean(cspMeta?.includes("script-src 'none'")),
      scriptExecuted,
      localImgLoaded: Boolean(localImg && localImg.complete && localImg.naturalWidth > 0),
      localImgNaturalWidth: localImg?.naturalWidth ?? 0,
      externalImgHasSrc: Boolean(extImg?.getAttribute('src')),
      externalImgNaturalWidth: extImg?.naturalWidth ?? 0,
      localCssColor: computedColor,
      hostSelectionRead: selectedText,
    }
    statusBar.textContent = `EPUB_SMOKE_RESULT=${JSON.stringify(report)}`
  } catch (err) {
    statusBar.textContent = `EPUB_SMOKE_ERROR=${String(err)}`
  }
}
