// EPUB XHTML & CSS security sanitizer (ADR 0016 §2.2, Issue #148).
//
// Defense layer 1 (paired with `<iframe sandbox="allow-same-origin">` + strict
// `<meta http-equiv="Content-Security-Policy">` in `sandboxFrame.ts`):
// - Strips all active/dangerous HTML elements (`<script>`, `<iframe>`, `<object>`,
//   `<embed>`, `<applet>`, `<base>`, `<form>`, `<meta>`, `<noscript>`, `<foreignObject>`),
//   all `on*` event attributes, and `javascript:` / `vbscript:` / `data:text/html` URIs.
// - Resolves relative archive asset references (`<img src>`, SVG `<image href>`,
//   `<link rel="stylesheet">`, CSS `url(...)`) to canonical ZIP entry paths and
//   rewrites them via `resolveAssetUrl` (`wbepub:`).
// - Strips all remote `http://`, `https://`, and protocol-relative `//` resource
//   requests (`<img>`, `<link>`, CSS `@import` / `url(...)`) to prevent tracking.
// - Marks internal anchors, cross-chapter links, and external hyperlinks with
//   `data-epub-link` attributes so the host intercepts clicks safely.
import createDOMPurify from 'dompurify'

export interface SanitizeEpubCssOptions {
  /** Normalized ZIP entry path of the XHTML chapter or CSS file containing the CSS. */
  baseEntryPath: string
  /** Converts a normalized ZIP entry path to a `wbepub:` URL (or null to drop). */
  resolveAssetUrl: (entryPath: string) => string | null
}

export interface SanitizeEpubChapterOptions {
  /** Normalized ZIP entry path of the chapter XHTML (e.g. `OEBPS/text/ch1.xhtml`). */
  chapterHref: string
  /** Converts a normalized ZIP entry path to a `wbepub:` URL (or null to drop). */
  resolveAssetUrl: (entryPath: string) => string | null
}

export interface SanitizedEpubChapter {
  title: string
  bodyHtml: string
  stylesheetUrls: string[]
  inlineStyles: string[]
}

interface PurifyLike {
  sanitize(dirty: string, cfg: Record<string, unknown>): DocumentFragment
}

let epubPurify: PurifyLike | null = null

function getEpubPurify(): PurifyLike {
  if (epubPurify) return epubPurify
  const mod = createDOMPurify as unknown as ((win: Window) => PurifyLike) & PurifyLike
  // Create a dedicated DOMPurify instance when possible so we never share hooks
  // with `modules/export/sanitize.ts`.
  const instance = typeof mod === 'function' && typeof window !== 'undefined' ? mod(window) : mod
  epubPurify = instance
  return instance
}

// eslint-disable-next-line no-control-regex -- intentional: strip control chars before scheme inspection
const STRIP_SCHEME_NOISE_RE = /[\s\u0000-\u0020\u007f]+/g

const FORBID_TAGS = [
  'script',
  'noscript',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'base',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'option',
  'meta',
  'link',
  'style',
  'audio',
  'video',
  'source',
  'track',
  'portal',
  'foreignObject',
  'foreignobject',
]

const FORBID_ATTR = ['formaction', 'srcdoc', 'srcset', 'ping', 'xlink:actuate', 'xlink:show']

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,/i
const SAFE_DATA_FONT_RE = /^data:font\/(?:woff|woff2|ttf|otf);base64,/i
const EXTERNAL_HTTP_RE = /^https?:\/\//i

function normalizeSchemeCheck(raw: string): string {
  return raw.trim().replace(STRIP_SCHEME_NOISE_RE, '').toLowerCase()
}

function hasDisallowedScheme(raw: string): boolean {
  const norm = normalizeSchemeCheck(raw)
  if (norm.startsWith('//')) return true
  const colon = norm.indexOf(':')
  if (colon === -1) return false
  const slash = norm.indexOf('/')
  const hash = norm.indexOf('#')
  const query = norm.indexOf('?')
  const firstSep = [slash, hash, query]
    .filter((n) => n !== -1)
    .reduce((a, b) => Math.min(a, b), Infinity)
  return colon < firstSep
}

/**
 * Resolves a relative archive reference (e.g. `../images/fig%201.png#top`)
 * against `baseEntryPath` (e.g. `OEBPS/text/ch1.xhtml`) into a normalized ZIP
 * entry path (`OEBPS/images/fig 1.png`). Returns `null` for external URLs,
 * protocol-relative URLs, backslashes, NUL bytes, absolute paths, or `..` root
 * escapes.
 */
export function resolveEpubEntryPath(baseEntryPath: string, relativeRef: string): string | null {
  const trimmed = relativeRef.trim()
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('\\')) return null
  if (hasDisallowedScheme(trimmed)) return null

  const withoutFrag = trimmed.split('#', 1)[0] ?? ''
  const pathPart = withoutFrag.split('?', 1)[0] ?? ''
  if (!pathPart || pathPart.startsWith('/')) return null

  let decoded: string
  try {
    decoded = decodeURIComponent(pathPart)
  } catch {
    decoded = pathPart
  }
  if (!decoded || decoded.includes('\0') || decoded.includes('\\') || decoded.startsWith('/')) {
    return null
  }

  const baseDir = baseEntryPath.includes('/')
    ? baseEntryPath.slice(0, baseEntryPath.lastIndexOf('/'))
    : ''
  const stack = baseDir ? baseDir.split('/').filter(Boolean) : []

  for (const seg of decoded.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (stack.length === 0) return null
      stack.pop()
    } else {
      stack.push(seg)
    }
  }
  return stack.length > 0 ? stack.join('/') : null
}

/**
 * Splits a relative chapter link `path#fragment` into its normalized archive
 * entry path and optional fragment.
 */
export function resolveEpubInternalLink(
  baseEntryPath: string,
  href: string,
): { entryPath: string; fragment: string | null } | null {
  const trimmed = href.trim()
  if (!trimmed || trimmed.startsWith('#')) return null
  const hashIdx = trimmed.indexOf('#')
  const rawPath = hashIdx === -1 ? trimmed : trimmed.slice(0, hashIdx)
  const rawFrag = hashIdx === -1 ? '' : trimmed.slice(hashIdx + 1)
  const entryPath = resolveEpubEntryPath(baseEntryPath, rawPath)
  if (!entryPath) return null
  return { entryPath, fragment: rawFrag || null }
}

/**
 * Sanitizes EPUB CSS (`<style>` blocks and inline `style="..."` attributes):
 * - Strips comments, `@import` rules, `expression(...)`, `-moz-binding`, `behavior`,
 *   and `javascript:` / `vbscript:` references;
 * - Strips remote `url(http://...)` / `url(https://...)` / `url(//...)`;
 * - Rewrites relative `url(...)` assets to `wbepub:` via `resolveAssetUrl`.
 */
export function sanitizeEpubCss(css: string, options: SanitizeEpubCssOptions): string {
  if (!css) return ''
  // 1. Strip CSS comments so obfuscated tokens cannot evade filters.
  let out = css.replace(/\/\*[\s\S]*?\*\//g, '')
  // 2. Strip all @import rules (both `url(...)` and string forms, with optional media queries).
  out = out.replace(/@import\b[^;}\n]*(?:;|$)/gim, '')
  // 3. Neutralize legacy active CSS features.
  out = out.replace(/expression\s*\(/gi, 'blocked_(')
  out = out.replace(/-moz-binding\s*:[^;}\n]*(?:;|$)/gi, '')
  out = out.replace(/\bbehavior\s*:[^;}\n]*(?:;|$)/gi, '')
  // 4. Rewrite or strip every url(...) occurrence.
  out = out.replace(/url\(\s*([^)]*?)\s*\)/gi, (_full, rawInner: string) => {
    const unquoted = rawInner
      .trim()
      .replace(/^(['"])([\s\S]*)\1$/, '$2')
      .trim()
    if (!unquoted) return 'none'
    const norm = normalizeSchemeCheck(unquoted)
    if (SAFE_DATA_IMAGE_RE.test(norm) || SAFE_DATA_FONT_RE.test(norm)) {
      return `url("${unquoted.replace(/"/g, '%22')}")`
    }
    if (hasDisallowedScheme(unquoted)) {
      return 'none'
    }
    const entryPath = resolveEpubEntryPath(options.baseEntryPath, unquoted)
    if (!entryPath) return 'none'
    const assetUrl = options.resolveAssetUrl(entryPath)
    if (!assetUrl) return 'none'
    return `url("${assetUrl.replace(/"/g, '%22')}")`
  })
  // 5. Final guard against any residual javascript: / vbscript: tokens.
  out = out.replace(/(?:javascript|vbscript)\s*:/gi, 'blocked:')
  return out.trim()
}

function parseChapterDocument(xhtml: string): Document {
  const parser = new DOMParser()
  // Try strict XHTML parsing first so self-closing tags like `<div/>` stay well-formed;
  // fall back to HTML parser for non-strict EPUB 2 markup.
  const xmlDoc = parser.parseFromString(xhtml, 'application/xhtml+xml')
  const hasError = xmlDoc.getElementsByTagName('parsererror').length > 0
  if (!hasError && xmlDoc.documentElement) {
    return xmlDoc
  }
  return parser.parseFromString(xhtml, 'text/html')
}

function sanitizeImageRef(
  rawSrc: string,
  chapterHref: string,
  resolveAssetUrl: (entryPath: string) => string | null,
): string | null {
  const trimmed = rawSrc.trim()
  if (!trimmed) return null
  const norm = normalizeSchemeCheck(trimmed)
  if (SAFE_DATA_IMAGE_RE.test(norm)) return trimmed
  if (hasDisallowedScheme(trimmed)) return null
  const entryPath = resolveEpubEntryPath(chapterHref, trimmed)
  if (!entryPath) return null
  return resolveAssetUrl(entryPath)
}

/**
 * Sanitizes an EPUB chapter's XHTML into safe body markup + sanitized stylesheets
 * ready for injection into `<iframe sandbox="allow-same-origin">`.
 */
export function sanitizeEpubChapter(
  xhtml: string,
  options: SanitizeEpubChapterOptions,
): SanitizedEpubChapter {
  const { chapterHref, resolveAssetUrl } = options
  const parsed = parseChapterDocument(xhtml)

  const title = parsed.querySelector('title')?.textContent?.trim() ?? ''

  // Collect and rewrite linked stylesheets from <head> (and anywhere in doc) before DOMPurify strips <link>.
  const stylesheetUrls: string[] = []
  const seenStylesheets = new Set<string>()
  for (const link of Array.from(parsed.querySelectorAll('link'))) {
    const rel = (link.getAttribute('rel') ?? '').toLowerCase()
    if (!rel.split(/\s+/).includes('stylesheet')) continue
    const rawHref = link.getAttribute('href') ?? ''
    const entryPath = resolveEpubEntryPath(chapterHref, rawHref)
    if (!entryPath) continue
    const assetUrl = resolveAssetUrl(entryPath)
    if (assetUrl && !seenStylesheets.has(assetUrl)) {
      seenStylesheets.add(assetUrl)
      stylesheetUrls.push(assetUrl)
    }
  }

  // Extract and sanitize all <style> blocks before DOMPurify strips <style>.
  const inlineStyles: string[] = []
  for (const styleEl of Array.from(parsed.querySelectorAll('style'))) {
    const clean = sanitizeEpubCss(styleEl.textContent ?? '', {
      baseEntryPath: chapterHref,
      resolveAssetUrl,
    })
    if (clean) inlineStyles.push(clean)
  }

  // Extract raw body HTML (strip <style>/<link>/<script> nodes first to avoid XML/HTML edge cases).
  const bodyEl = parsed.querySelector('body') ?? parsed.documentElement
  const rawBodyHtml = bodyEl ? bodyEl.innerHTML : xhtml

  const purify = getEpubPurify()
  const fragment = purify.sanitize(rawBodyHtml, {
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS,
    FORBID_ATTR,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    USE_PROFILES: { html: true, svg: true, svgFilters: false },
  })

  // Post-sanitize DOM pass: rewrite local assets to `wbepub:`, strip external resources,
  // sanitize inline `style="..."`, and annotate hyperlinks for host interception.
  const elements = Array.from(fragment.querySelectorAll('*'))
  for (const el of elements) {
    const tag = el.localName.toLowerCase()

    // Defense-in-depth: strip any residual event handler attributes.
    for (const attr of Array.from(el.attributes)) {
      if (attr.name.toLowerCase().startsWith('on')) {
        el.removeAttribute(attr.name)
      }
    }

    if (el.hasAttribute('style')) {
      const cleanStyle = sanitizeEpubCss(el.getAttribute('style') ?? '', {
        baseEntryPath: chapterHref,
        resolveAssetUrl,
      })
      if (cleanStyle) el.setAttribute('style', cleanStyle)
      else el.removeAttribute('style')
    }

    if (tag === 'img') {
      el.removeAttribute('srcset')
      el.removeAttribute('longdesc')
      const rawSrc = el.getAttribute('src')
      if (rawSrc !== null) {
        const cleanSrc = sanitizeImageRef(rawSrc, chapterHref, resolveAssetUrl)
        if (cleanSrc) el.setAttribute('src', cleanSrc)
        else el.removeAttribute('src')
      }
      continue
    }

    if (tag === 'image') {
      // SVG <image href="..." / xlink:href="...">
      const rawHref = el.getAttribute('href') ?? el.getAttribute('xlink:href')
      el.removeAttribute('href')
      el.removeAttribute('xlink:href')
      if (rawHref !== null) {
        const cleanHref = sanitizeImageRef(rawHref, chapterHref, resolveAssetUrl)
        if (cleanHref) el.setAttribute('href', cleanHref)
      }
      continue
    }

    if (tag === 'use') {
      // SVG <use>: allow same-document `#id` references only; strip external/cross-file hrefs.
      const rawHref = el.getAttribute('href') ?? el.getAttribute('xlink:href')
      el.removeAttribute('href')
      el.removeAttribute('xlink:href')
      if (rawHref !== null && rawHref.trim().startsWith('#')) {
        el.setAttribute('href', rawHref.trim())
      }
      continue
    }

    if (tag === 'a') {
      const rawHref = el.getAttribute('href')
      if (rawHref === null) continue
      const trimmed = rawHref.trim()
      const norm = normalizeSchemeCheck(trimmed)
      if (!trimmed) {
        el.removeAttribute('href')
      } else if (trimmed.startsWith('#')) {
        const frag = trimmed.slice(1)
        el.setAttribute('href', `#${frag}`)
        el.setAttribute('data-epub-link', 'anchor')
        el.setAttribute('data-epub-fragment', frag)
      } else if (EXTERNAL_HTTP_RE.test(norm)) {
        el.setAttribute('href', trimmed)
        el.setAttribute('data-epub-link', 'external')
        el.setAttribute('data-epub-external-url', trimmed)
        el.setAttribute('rel', 'noopener noreferrer')
      } else {
        const internal = resolveEpubInternalLink(chapterHref, trimmed)
        if (internal) {
          el.setAttribute('href', internal.fragment ? `#${internal.fragment}` : '#')
          el.setAttribute('data-epub-link', 'internal')
          el.setAttribute('data-epub-href', internal.entryPath)
          if (internal.fragment) {
            el.setAttribute('data-epub-fragment', internal.fragment)
          }
        } else {
          el.removeAttribute('href')
        }
      }
    }
  }

  const container = document.createElement('div')
  container.appendChild(fragment)
  return {
    title,
    bodyHtml: container.innerHTML,
    stylesheetUrls,
    inlineStyles,
  }
}
