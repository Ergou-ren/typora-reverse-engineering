// Sandboxed iframe base for EPUB chapter rendering (ADR 0016 §2.2, amended 2026-12-21).
//
// Defense-in-depth layers:
// - Layer 1 (sanitize.ts): DOMPurify + CSS sanitizer strip all `<script>`, `on*`,
//   `javascript:` URIs, external resources, and active elements before insertion.
// - Layer 2 (sandboxFrame.ts):
//   * Mounts `<iframe sandbox="allow-same-origin allow-scripts">` — NEVER
//     `allow-top-navigation`, `allow-popups`, `allow-forms`, `allow-modals`, or
//     `allow-downloads`. `allow-scripts` is required solely because macOS WKWebView's
//     `JSEventListener` drops parent-realm `contentDocument.addEventListener(...)`
//     callbacks when `SandboxScripts` is set on the target document.
//   * Injects a strict `<meta http-equiv="Content-Security-Policy">` as the very
//     first element inside `<head>` (`default-src 'none'; script-src 'none';
//     connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; ...`)
//     so WebKit/Chromium engine-level CSP still blocks 100% of book `<script>`,
//     inline `on*` handlers, `eval()`, and external network requests while allowing
//     host-realm event listeners (`click`, `keydown`, `scroll`, `mouseup`).
// - Layer 3 (wbepub.rs): Read-only `wbepub:` protocol only serves `image/*`,
//   `font/*`, and sanitized `text/css` — never JS/HTML/XHTML.
import type { PlatformOS } from '../../platform/types'
import type { EpubPaperTone } from '../../settings/store'
import type { SanitizedEpubChapter } from './sanitize'

export interface EpubThemeVars {
  bg: string
  ink: string
  inkSoft: string
  accent: string
  rule: string
  codeBg: string
  fontBody: string
  fontMono: string
  fontSizePx?: number
  lineHeight?: number
  maxWidthPx?: number
}

export type EpubLinkClick =
  | { kind: 'anchor'; fragment: string }
  | { kind: 'internal'; href: string; fragment: string | null }
  | { kind: 'external'; url: string }

export interface MountEpubSandboxOptions {
  chapter: SanitizedEpubChapter
  theme?: EpubThemeVars
  os?: PlatformOS
  title?: string
  onLinkClick?: (link: EpubLinkClick) => void
  onScroll?: (scrollFraction: number, scrollTop: number) => void
  /** Invoked when the iframe reloads after initial ready (e.g. WebKit reloads
   * an `<iframe srcdoc>` when its ancestor DOM host is re-adopted during a
   * stage card swap). Receives the new `contentDocument`. Return `true` if the
   * callback already restored scroll position (e.g. replayed a CFI jump). */
  onReload?: (doc: Document) => boolean | void
  /** Forward modifier/Escape shortcuts from the iframe document to the host
   * ADR 0002 dispatcher without hijacking native copy (`Mod-c`) or select-all. */
  forwardShortcuts?: boolean
}

export interface EpubSandboxFrameHandle {
  readonly iframe: HTMLIFrameElement
  /** Resolves with the loaded `iframe.contentDocument` once `srcdoc` finishes parsing. */
  readonly ready: Promise<Document>
  /** Live-updates Pica theme & typography variables inside the iframe without reloading. */
  updateTheme(vars: EpubThemeVars): void
  /** Reads the currently selected plain text inside the sandboxed iframe. */
  getSelectionText(): string
  /** Reads the normalized vertical scroll fraction `[0, 1]` of the chapter. */
  getScrollFraction(): number
  /** Scrolls the chapter to a normalized vertical fraction `[0, 1]`. */
  setScrollFraction(fraction: number): void
  /** Scrolls an anchor `#id` or `[name=...]` into view inside the chapter. */
  scrollToFragment(fragment: string): boolean
  /** Tears down listeners and removes the iframe from DOM. */
  destroy(): void
}

const DEFAULT_THEME_VARS: EpubThemeVars = {
  bg: '#ffffff',
  ink: '#1a1a1a',
  inkSoft: '#595959',
  accent: '#3e6387',
  rule: '#e5e7eb',
  codeBg: '#f6f8fa',
  fontBody: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", sans-serif',
  fontMono: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSizePx: 15,
  lineHeight: 1.75,
  maxWidthPx: 720,
}

/**
 * Builds the strict `<meta http-equiv="Content-Security-Policy">` directive
 * injected into the sandboxed EPUB chapter `srcdoc` (ADR 0016 §2.2).
 */
export function buildSandboxCsp(os: PlatformOS = 'mac'): string {
  const assetOrigin = os === 'windows' ? 'wbepub: http://wbepub.localhost' : 'wbepub:'
  return [
    "default-src 'none'",
    "script-src 'none'",
    "connect-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `img-src ${assetOrigin} data:`,
    `style-src 'unsafe-inline' ${assetOrigin}`,
    `font-src ${assetOrigin} data:`,
  ].join('; ')
}

function escapeHtmlAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeStyleText(css: string): string {
  // Prevent a crafted `</style>` sequence inside CSS from breaking out of `<style>`.
  return css.replace(/<\/style/gi, '<\\/style')
}

function themeVarsToCss(vars: EpubThemeVars): string {
  const fontSize = vars.fontSizePx ?? DEFAULT_THEME_VARS.fontSizePx ?? 15
  const lineHeight = vars.lineHeight ?? DEFAULT_THEME_VARS.lineHeight ?? 1.75
  const maxWidth = vars.maxWidthPx ?? DEFAULT_THEME_VARS.maxWidthPx ?? 720
  return [
    ':root {',
    `  --pica-epub-bg: ${vars.bg};`,
    `  --pica-epub-ink: ${vars.ink};`,
    `  --pica-epub-ink-soft: ${vars.inkSoft};`,
    `  --pica-epub-accent: ${vars.accent};`,
    `  --pica-epub-rule: ${vars.rule};`,
    `  --pica-epub-code-bg: ${vars.codeBg};`,
    `  --pica-epub-font-body: ${vars.fontBody};`,
    `  --pica-epub-font-mono: ${vars.fontMono};`,
    `  --pica-epub-font-size: ${fontSize}px;`,
    `  --pica-epub-line-height: ${lineHeight};`,
    `  --pica-epub-max-width: ${maxWidth}px;`,
    '}',
    'html, body {',
    '  margin: 0;',
    '  padding: 0;',
    '  background: var(--pica-epub-bg);',
    '  color: var(--pica-epub-ink);',
    '  font-family: var(--pica-epub-font-body);',
    '  font-size: var(--pica-epub-font-size);',
    '  line-height: var(--pica-epub-line-height);',
    '  -webkit-font-smoothing: antialiased;',
    '}',
    'body {',
    '  max-width: var(--pica-epub-max-width);',
    '  margin: 0 auto;',
    '  padding: 24px 28px 48px;',
    '  box-sizing: border-box;',
    '  overflow-wrap: break-word;',
    '}',
    'a { color: var(--pica-epub-accent); }',
    'img, svg { max-width: 100%; height: auto; }',
    'pre, code { font-family: var(--pica-epub-font-mono); background: var(--pica-epub-code-bg); }',
    'hr, table, th, td { border-color: var(--pica-epub-rule); }',
    'blockquote { color: var(--pica-epub-ink-soft); border-left: 3px solid var(--pica-epub-rule); margin-left: 0; padding-left: 1em; }',
    'mark.pica-epub-find-hit { background: rgba(250, 204, 21, 0.35); color: inherit; border-radius: 2px; padding: 0 1px; }',
    'mark.pica-epub-find-hit.is-active { background: var(--pica-epub-accent); color: var(--pica-epub-bg); }',
  ].join('\n')
}

/**
 * Reads active Pica theme variables from the host `document.documentElement`
 * computed styles, falling back cleanly in headless/jsdom tests.
 *
 * Uses `--epub-tone-<tone>-*` → `--epub-*` → `--surface` (never `--paper`,
 * which is cool gray `#f5f5f7` in Pure Light) so the EPUB reader aligns with
 * Markdown's paper surface by default and hot-switches across the 4 tones
 * (Issue #292).
 */
export function readCurrentPicaThemeVars(
  overrides?: Partial<EpubThemeVars>,
  paperTone?: EpubPaperTone,
): EpubThemeVars {
  const cs =
    typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
      ? window.getComputedStyle(document.documentElement)
      : null
  const rawTone =
    paperTone ??
    (typeof document !== 'undefined' ? document.documentElement.dataset.epubTone : undefined)
  const tone: EpubPaperTone =
    rawTone === 'ivory' || rawTone === 'warm' || rawTone === 'sage' ? rawTone : 'default'
  const pickFirst = (cssVars: readonly string[], fallback: string): string => {
    for (const cssVar of cssVars) {
      const v = cs?.getPropertyValue(cssVar)?.trim()
      if (v) return v
    }
    return fallback
  }
  return {
    bg:
      overrides?.bg ??
      pickFirst([`--epub-tone-${tone}-bg`, '--epub-bg', '--surface'], DEFAULT_THEME_VARS.bg),
    ink:
      overrides?.ink ??
      pickFirst([`--epub-tone-${tone}-ink`, '--epub-ink', '--ink'], DEFAULT_THEME_VARS.ink),
    inkSoft:
      overrides?.inkSoft ??
      pickFirst(
        [`--epub-tone-${tone}-ink-soft`, '--epub-ink-soft', '--ink-soft'],
        DEFAULT_THEME_VARS.inkSoft,
      ),
    accent: overrides?.accent ?? pickFirst(['--accent'], DEFAULT_THEME_VARS.accent),
    rule:
      overrides?.rule ??
      pickFirst([`--epub-tone-${tone}-rule`, '--epub-rule', '--rule'], DEFAULT_THEME_VARS.rule),
    codeBg:
      overrides?.codeBg ??
      pickFirst(
        [`--epub-tone-${tone}-code-bg`, '--epub-code-bg', '--code-bg'],
        DEFAULT_THEME_VARS.codeBg,
      ),
    fontBody: overrides?.fontBody ?? pickFirst(['--doc-font'], DEFAULT_THEME_VARS.fontBody),
    fontMono: overrides?.fontMono ?? pickFirst(['--mono-font'], DEFAULT_THEME_VARS.fontMono),
    fontSizePx: overrides?.fontSizePx ?? DEFAULT_THEME_VARS.fontSizePx,
    lineHeight: overrides?.lineHeight ?? DEFAULT_THEME_VARS.lineHeight,
    maxWidthPx: overrides?.maxWidthPx ?? DEFAULT_THEME_VARS.maxWidthPx,
  }
}

/**
 * Builds the complete HTML `srcdoc` payload for `<iframe sandbox="allow-same-origin">`.
 */
export function buildSandboxSrcdoc(
  chapter: SanitizedEpubChapter,
  options?: { theme?: EpubThemeVars; os?: PlatformOS },
): string {
  const csp = buildSandboxCsp(options?.os ?? 'mac')
  const theme = options?.theme ?? readCurrentPicaThemeVars()
  const linksHtml = chapter.stylesheetUrls
    .map((url) => `<link rel="stylesheet" href="${escapeHtmlAttr(url)}">`)
    .join('\n')
  const bookStylesHtml = chapter.inlineStyles
    .map((css) => `<style data-epub-book-style="true">${escapeStyleText(css)}</style>`)
    .join('\n')

  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    `<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttr(csp)}">`,
    '<meta charset="utf-8">',
    `<style data-pica-epub-theme="true">${escapeStyleText(themeVarsToCss(theme))}</style>`,
    linksHtml,
    bookStylesHtml,
    '</head>',
    `<body>${chapter.bodyHtml}</body>`,
    '</html>',
  ].join('\n')
}

/**
 * Mounts a strictly script-free sandboxed `<iframe>` (`sandbox="allow-same-origin"`)
 * into `container` and wires host link interception & live theme updates.
 */
export function mountEpubSandboxFrame(
  container: HTMLElement,
  options: MountEpubSandboxOptions,
): EpubSandboxFrameHandle {
  const iframe = document.createElement('iframe')
  iframe.className = 'wb-epub-frame'
  // ADR 0016 §2.2 (Option A amendment): `allow-scripts` is required on macOS WKWebView
  // so host-realm `contentDocument.addEventListener` callbacks are not dropped by WebKit,
  // while `<meta CSP script-src 'none'>` + DOMPurify + `wbepub:` MIME allowlist block
  // all book script execution and `sandbox` keeps navigation/forms/popups/modals disabled.
  iframe.setAttribute('sandbox', 'allow-same-origin allow-scripts')
  iframe.setAttribute('referrerpolicy', 'no-referrer')
  if (options.title || options.chapter.title) {
    iframe.title = options.title ?? options.chapter.title
  }

  let destroyed = false
  let boundDoc: Document | null = null
  let boundWin: Window | null = null
  let currentTheme: EpubThemeVars | null = options.theme ?? null
  let lastScrollFraction = 0

  const applyThemeToDoc = (doc: Document | null, vars: EpubThemeVars | null) => {
    if (!doc || !vars) return
    const styleEl = doc.querySelector('style[data-pica-epub-theme]')
    if (styleEl) {
      styleEl.textContent = themeVarsToCss(vars)
    }
  }

  const applyScrollFractionToDoc = (doc: Document | null, fraction: number) => {
    const clamped = Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0))
    const el = doc?.scrollingElement ?? doc?.documentElement ?? doc?.body
    if (!el) return
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
    el.scrollTop = Math.round(maxScroll * clamped)
  }

  const readScrollFraction = (): number => {
    const doc = iframe.contentDocument
    const el = doc?.scrollingElement ?? doc?.documentElement ?? doc?.body
    if (!el) return 0
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
    if (maxScroll <= 0) return 0
    return Math.min(1, Math.max(0, el.scrollTop / maxScroll))
  }

  const onDocScroll = () => {
    if (destroyed) return
    const frac = readScrollFraction()
    lastScrollFraction = frac
    if (!options.onScroll) return
    const doc = iframe.contentDocument
    const el = doc?.scrollingElement ?? doc?.documentElement ?? doc?.body
    options.onScroll(frac, el?.scrollTop ?? 0)
  }

  const onDocKeyDown = (event: KeyboardEvent) => {
    if (destroyed || options.forwardShortcuts === false) return
    if (event.defaultPrevented || event.isComposing) return
    const lowerKey = event.key.toLowerCase()
    const primaryMod = event.metaKey || event.ctrlKey
    // Preserve native clipboard copy & select-all inside the EPUB iframe.
    if (primaryMod && !event.altKey && !event.shiftKey && (lowerKey === 'c' || lowerKey === 'a')) {
      return
    }
    const shouldForward = event.metaKey || event.ctrlKey || event.altKey || event.key === 'Escape'
    if (!shouldForward) return

    const forwarded = new KeyboardEvent('keydown', {
      key: event.key,
      code: event.code,
      keyCode: event.keyCode,
      which: event.which,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      repeat: event.repeat,
      bubbles: true,
      cancelable: true,
    })
    iframe.dispatchEvent(forwarded)
    if (forwarded.defaultPrevented) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  const onDocClick = (event: MouseEvent) => {
    const rawTarget = event.target as (Node & { closest?: Element['closest'] }) | null
    const targetEl =
      rawTarget && typeof rawTarget.closest === 'function'
        ? rawTarget
        : (rawTarget?.parentElement ?? null)
    const anchor = targetEl?.closest?.('a[data-epub-link]') as HTMLAnchorElement | null
    if (!anchor) return
    event.preventDefault()
    event.stopPropagation()
    const kind = anchor.getAttribute('data-epub-link')
    if (kind === 'anchor') {
      const fragment = anchor.getAttribute('data-epub-fragment') ?? ''
      options.onLinkClick?.({ kind: 'anchor', fragment })
    } else if (kind === 'internal') {
      const href = anchor.getAttribute('data-epub-href') ?? ''
      const fragment = anchor.getAttribute('data-epub-fragment')
      if (href) options.onLinkClick?.({ kind: 'internal', href, fragment })
    } else if (kind === 'external') {
      const url = anchor.getAttribute('data-epub-external-url') ?? ''
      if (url) options.onLinkClick?.({ kind: 'external', url })
    }
  }

  const unbindDocument = () => {
    boundDoc?.removeEventListener('click', onDocClick)
    boundDoc?.removeEventListener('keydown', onDocKeyDown)
    boundDoc?.removeEventListener('scroll', onDocScroll)
    boundWin?.removeEventListener('scroll', onDocScroll)
    boundDoc = null
    boundWin = null
  }

  const bindDocument = (doc: Document) => {
    if (boundDoc === doc) return
    unbindDocument()
    boundDoc = doc
    boundWin = iframe.contentWindow
    doc.addEventListener('click', onDocClick)
    doc.addEventListener('keydown', onDocKeyDown)
    doc.addEventListener('scroll', onDocScroll, { passive: true })
    boundWin?.addEventListener('scroll', onDocScroll, { passive: true })
  }

  const srcdoc = buildSandboxSrcdoc(options.chapter, {
    theme: options.theme,
    os: options.os,
  })

  let initialResolved = false
  let onLoadHandler: (() => void) | null = null

  const ready = new Promise<Document>((resolve, reject) => {
    onLoadHandler = () => {
      if (destroyed) return
      const doc = iframe.contentDocument
      if (!doc) {
        if (!initialResolved) {
          initialResolved = true
          reject(new Error('EPUB sandbox iframe contentDocument is unavailable'))
        }
        return
      }
      const isReloadedDoc = initialResolved && boundDoc !== doc
      bindDocument(doc)
      applyThemeToDoc(doc, currentTheme)
      if (!initialResolved) {
        initialResolved = true
        resolve(doc)
      } else if (isReloadedDoc) {
        // Subsequent load with a new Document (e.g. WebKit reloaded the srcdoc
        // iframe after host DOM re-adoption during a stage card swap): restore
        // live theme, host annotation/find hooks, and scroll offset unless the
        // host callback already replayed a target jump (e.g. CFI/fragment).
        const scrollHandled = options.onReload?.(doc) === true
        if (!scrollHandled && lastScrollFraction > 0) {
          const targetFraction = lastScrollFraction
          applyScrollFractionToDoc(doc, targetFraction)
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
              if (!destroyed && iframe.contentDocument === doc) {
                applyScrollFractionToDoc(doc, targetFraction)
              }
            })
          }
        }
      }
    }
    iframe.addEventListener('load', onLoadHandler)
  })

  iframe.srcdoc = srcdoc
  container.appendChild(iframe)

  return {
    iframe,
    ready,
    updateTheme(vars: EpubThemeVars) {
      if (destroyed) return
      currentTheme = vars
      applyThemeToDoc(iframe.contentDocument, vars)
    },
    getSelectionText(): string {
      if (destroyed) return ''
      return iframe.contentWindow?.getSelection?.()?.toString() ?? ''
    },
    getScrollFraction(): number {
      if (destroyed) return 0
      return readScrollFraction()
    },
    setScrollFraction(fraction: number) {
      if (destroyed) return
      const clamped = Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0))
      lastScrollFraction = clamped
      applyScrollFractionToDoc(iframe.contentDocument, clamped)
    },
    scrollToFragment(fragment: string): boolean {
      if (destroyed || !fragment) return false
      const doc = iframe.contentDocument
      if (!doc) return false
      let decoded = fragment
      try {
        decoded = decodeURIComponent(fragment)
      } catch {
        // use raw fragment
      }
      const target =
        doc.getElementById(decoded) ??
        doc.getElementById(fragment) ??
        doc.querySelector(
          `[name="${CSS.escape ? CSS.escape(decoded) : decoded.replace(/"/g, '\\"')}"]`,
        )
      if (target && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ block: 'start', behavior: 'smooth' })
        return true
      }
      return false
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      if (onLoadHandler) {
        iframe.removeEventListener('load', onLoadHandler)
        onLoadHandler = null
      }
      unbindDocument()
      iframe.remove()
    },
  }
}
