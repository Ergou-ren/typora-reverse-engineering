// No-script sandboxed iframe base for EPUB chapter rendering (ADR 0016 §2.2, Issue #148).
//
// Defense layer 2:
// - Always mounts `<iframe sandbox="allow-same-origin">` — NEVER `allow-scripts`,
//   `allow-top-navigation`, `allow-popups`, or `allow-forms`.
// - Always injects a strict `<meta http-equiv="Content-Security-Policy">` as the
//   very first element inside `<head>` (`default-src 'none'; script-src 'none'; ...`).
// - Synchronizes Pica's active theme CSS variables (Warm Paper / Pure White /
//   Ink Dark / True Black) + typography scale into the iframe document.
// - Host code retains direct `iframe.contentDocument` access for text selection,
//   highlights, CFI anchoring, and link click interception without running any
//   script inside the book document.
import type { PlatformOS } from '../../platform/types'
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
}

export interface EpubSandboxFrameHandle {
  readonly iframe: HTMLIFrameElement
  /** Resolves with the loaded `iframe.contentDocument` once `srcdoc` finishes parsing. */
  readonly ready: Promise<Document>
  /** Live-updates Pica theme & typography variables inside the iframe without reloading. */
  updateTheme(vars: EpubThemeVars): void
  /** Reads the currently selected plain text inside the sandboxed iframe. */
  getSelectionText(): string
  /** Tears down listeners and removes the iframe from DOM. */
  destroy(): void
}

const DEFAULT_THEME_VARS: EpubThemeVars = {
  bg: '#ffffff',
  ink: '#1a1a1a',
  inkSoft: '#595959',
  accent: '#0969da',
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
  ].join('\n')
}

/**
 * Reads active Pica theme variables from the host `document.documentElement`
 * computed styles, falling back cleanly in headless/jsdom tests.
 */
export function readCurrentPicaThemeVars(overrides?: Partial<EpubThemeVars>): EpubThemeVars {
  const cs =
    typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
      ? window.getComputedStyle(document.documentElement)
      : null
  const pick = (cssVar: string, fallback: string): string => {
    const v = cs?.getPropertyValue(cssVar)?.trim()
    return v || fallback
  }
  return {
    bg: overrides?.bg ?? pick('--bg', DEFAULT_THEME_VARS.bg),
    ink: overrides?.ink ?? pick('--ink', DEFAULT_THEME_VARS.ink),
    inkSoft: overrides?.inkSoft ?? pick('--ink-soft', DEFAULT_THEME_VARS.inkSoft),
    accent: overrides?.accent ?? pick('--accent', DEFAULT_THEME_VARS.accent),
    rule: overrides?.rule ?? pick('--rule', DEFAULT_THEME_VARS.rule),
    codeBg: overrides?.codeBg ?? pick('--code-bg', DEFAULT_THEME_VARS.codeBg),
    fontBody: overrides?.fontBody ?? pick('--font-body', DEFAULT_THEME_VARS.fontBody),
    fontMono: overrides?.fontMono ?? pick('--font-mono', DEFAULT_THEME_VARS.fontMono),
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
  // Hard security invariant (ADR 0016 §2.2): ONLY `allow-same-origin`, NEVER `allow-scripts`.
  iframe.setAttribute('sandbox', 'allow-same-origin')
  iframe.setAttribute('referrerpolicy', 'no-referrer')
  if (options.title || options.chapter.title) {
    iframe.title = options.title ?? options.chapter.title
  }

  let destroyed = false
  let boundDoc: Document | null = null

  const onDocClick = (event: MouseEvent) => {
    const target = event.target as Element | null
    const anchor = target?.closest?.('a[data-epub-link]') as HTMLAnchorElement | null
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

  const bindDocument = (doc: Document) => {
    if (boundDoc === doc) return
    boundDoc?.removeEventListener('click', onDocClick)
    boundDoc = doc
    doc.addEventListener('click', onDocClick)
  }

  const srcdoc = buildSandboxSrcdoc(options.chapter, {
    theme: options.theme,
    os: options.os,
  })

  const ready = new Promise<Document>((resolve, reject) => {
    const onLoad = () => {
      iframe.removeEventListener('load', onLoad)
      if (destroyed) return
      const doc = iframe.contentDocument
      if (!doc) {
        reject(new Error('EPUB sandbox iframe contentDocument is unavailable'))
        return
      }
      bindDocument(doc)
      resolve(doc)
    }
    iframe.addEventListener('load', onLoad)
  })

  iframe.srcdoc = srcdoc
  container.appendChild(iframe)

  return {
    iframe,
    ready,
    updateTheme(vars: EpubThemeVars) {
      if (destroyed) return
      const doc = iframe.contentDocument
      const styleEl = doc?.querySelector('style[data-pica-epub-theme]')
      if (styleEl) {
        styleEl.textContent = themeVarsToCss(vars)
      }
    },
    getSelectionText(): string {
      if (destroyed) return ''
      return iframe.contentWindow?.getSelection?.()?.toString() ?? ''
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      boundDoc?.removeEventListener('click', onDocClick)
      boundDoc = null
      iframe.remove()
    },
  }
}
