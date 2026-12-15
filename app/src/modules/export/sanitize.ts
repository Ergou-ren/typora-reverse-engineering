// Sanitization for every place document-derived HTML enters the app's own
// DOM (the privileged webview — Tauri IPC lives here). CSP already blocks
// inline scripts; this is the second line of defense. DOMPurify is used
// under its Apache-2.0 license option.
//
// Import-shape note: in a browser/jsdom context the dompurify default
// export is a ready instance; in plain Node it is the factory. The instance
// is therefore created lazily on first use so merely importing this module
// (e.g. from the table renderer in Node tests) never crashes.
import createDOMPurify from 'dompurify'
import {
  EDITOR_ALL_HTML_TAGS,
  EDITOR_ALLOWED_STYLE_PROPS,
  EDITOR_HTML_ALLOWED_ATTR,
  EDITOR_INLINE_HTML_TAG_LIST,
} from './editorHtmlAllowlist'

export interface EditorHtmlSanitizeOptions {
  /** 'inline' limits tags to ADR 0013 inline tags; 'all' (default) allows both
   * inline and block tags from ADR 0013 §2.1. */
  mode?: 'inline' | 'all'
  /** Resolves `<img src>` (e.g. via `images.ts` + `platform.localImageUrl`).
   * Returning `null` strips the `src` attribute. When omitted, only `https://`
   * URLs survive. */
  resolveImgSrc?: (rawSrc: string) => string | null
}

// Synchronous hook context set only while `sanitizeForEditorHtml`,
// `sanitizeForHtmlExport`, or `sanitizeForRichPaste` is running so other entry
// points stay isolated.
let activeEditorOpts: EditorHtmlSanitizeOptions | null = null
let activeHtmlExport = false
let activeRichPaste = false

const DANGEROUS_STYLE_FN_RE = /\b(?:url|expression|image-set|cross-fade)\s*\(/i
// eslint-disable-next-line no-control-regex -- intentional: reject control chars in CSS/URLs
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
// eslint-disable-next-line no-control-regex -- intentional: strip whitespace & ASCII control chars (incl. DEL) before scheme checks
const STRIP_SCHEME_NOISE_RE = /[\s\u0000-\u0020\u007f]+/g

const VALID_CSS_PROP_RE = /^(?:--[a-z0-9-]+|[a-z-]+)$/
const EXPORT_FORBID_STYLE_PROPS = new Set(['z-index'])
const EXPORT_FORBID_POSITION_RE = /^(?:fixed|(?:-[a-z0-9]+-)?sticky)\b/i
const EXPORT_FORBID_DISPLAY_RE = /^none\b/i
const EXPORT_FORBID_VISIBILITY_RE = /^(?:hidden|collapse)\b/i

/**
 * Filters a `style` attribute value for default standalone HTML export
 * (ADR 0006 §2.3, revised 2026-12-14). Rejects non-standard/escaped property
 * names, drops layout-hijacking / page-hiding declarations
 * (`position: fixed|sticky|-webkit-sticky`, `z-index`, `display: none`,
 * `visibility: hidden|collapse`) and dangerous functions (`url()`,
 * `expression()`, etc.) while keeping benign authoring & KaTeX layout styles.
 */
export function sanitizeExportStyle(raw: string): string {
  const withoutComments = raw.replace(/\/\*[\s\S]*?\*\//g, '')
  const kept: string[] = []
  for (const part of withoutComments.split(';')) {
    const colon = part.indexOf(':')
    if (colon < 0) continue
    const prop = part.slice(0, colon).trim().toLowerCase()
    const val = part.slice(colon + 1).trim()
    if (!VALID_CSS_PROP_RE.test(prop) || !val) continue
    if (
      CONTROL_CHAR_RE.test(val) ||
      val.includes('\\') ||
      val.includes('{') ||
      val.includes('}') ||
      val.includes('@') ||
      DANGEROUS_STYLE_FN_RE.test(val)
    ) {
      continue
    }
    if (EXPORT_FORBID_STYLE_PROPS.has(prop)) continue
    if (prop === 'position' && EXPORT_FORBID_POSITION_RE.test(val)) continue
    if (prop === 'display' && EXPORT_FORBID_DISPLAY_RE.test(val)) continue
    if (prop === 'visibility' && EXPORT_FORBID_VISIBILITY_RE.test(val)) continue
    kept.push(`${prop}: ${val}`)
  }
  return kept.join('; ')
}

/**
 * Filters a `style` attribute value to ADR 0013 §2.1's 10 allowed properties.
 * Strips CSS comments first and rejects backslashes (CSS escapes), braces,
 * control characters, `@` rules, and `url(...)` / `expression(...)` functions.
 */
export function sanitizeEditorStyle(raw: string): string {
  const withoutComments = raw.replace(/\/\*[\s\S]*?\*\//g, '')
  const kept: string[] = []
  for (const part of withoutComments.split(';')) {
    const colon = part.indexOf(':')
    if (colon < 0) continue
    const prop = part.slice(0, colon).trim().toLowerCase()
    if (!EDITOR_ALLOWED_STYLE_PROPS.has(prop)) continue
    const val = part.slice(colon + 1).trim()
    if (!val) continue
    if (
      CONTROL_CHAR_RE.test(val) ||
      val.includes('\\') ||
      val.includes('{') ||
      val.includes('}') ||
      val.includes('@') ||
      DANGEROUS_STYLE_FN_RE.test(val)
    ) {
      continue
    }
    kept.push(`${prop}: ${val}`)
  }
  return kept.join('; ')
}

function sanitizeEditorHref(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null
  const cleaned = trimmed.replace(STRIP_SCHEME_NOISE_RE, '')
  // 2+ chars before `:` matches links.ts so Windows drive letters (`C:/...`) are not schemes.
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]+):/.exec(cleaned)
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase()
    if (scheme !== 'http' && scheme !== 'https') return null
  }
  return trimmed
}

function sanitizeEditorImgSrc(
  raw: string,
  resolveImgSrc?: (rawSrc: string) => string | null,
): string | null {
  const trimmed = raw.trim()
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null
  if (resolveImgSrc) {
    const resolved = resolveImgSrc(trimmed)
    if (!resolved) return null
    const r = resolved.trim()
    if (CONTROL_CHAR_RE.test(r)) return null
    // Defense-in-depth: only allow https: remote URLs or our own wbimg: protocol.
    if (/^(?:https|wbimg):\/\//i.test(r)) return r
    return null
  }
  if (/^https:\/\//i.test(trimmed)) return trimmed.replace(/ /g, '%20')
  return null
}

interface Sanitizer {
  sanitize(html: string, config: object): string
  addHook(entry: string, cb: (node: Node) => void): void
}

let purify: Sanitizer | null = null

// URL-bearing attributes where `file:` must be restricted to `<img src>` only
// (avoids stripping harmless text attributes like `id="file:notes"` or
// `alt="file:diagram"`).
const URL_ATTRS = new Set([
  'href',
  'src',
  'srcset',
  'poster',
  'cite',
  'background',
  'data',
  'action',
  'formaction',
  'xlink:href',
])

function getPurify(): Sanitizer {
  if (purify) return purify
  const imp = createDOMPurify as unknown as Sanitizer & ((win?: Window) => Sanitizer)
  const instance: Sanitizer =
    typeof imp.sanitize === 'function'
      ? imp
      : imp(typeof window !== 'undefined' ? window : undefined)
  // Strip input elements that are not disabled checkboxes, and enforce
  // data: URLs limited to images. Hooks run per node during sanitization.
  instance.addHook('uponSanitizeElement', (node) => {
    if (node instanceof Element && node.tagName === 'INPUT') {
      const type = node.getAttribute('type')?.toLowerCase()
      const disabled = node.hasAttribute('disabled')
      if (type !== 'checkbox' || (!activeRichPaste && !disabled)) node.remove()
    }
  })
  instance.addHook('afterSanitizeAttributes', (node) => {
    if (!(node instanceof Element)) return
    for (const attr of Array.from(node.attributes)) {
      const name = attr.name.toLowerCase()
      const v = attr.value.trim().replace(STRIP_SCHEME_NOISE_RE, '')
      if (/^javascript:/i.test(v)) node.removeAttribute(attr.name)
      else if (/^data:/i.test(v) && !/^data:image\//i.test(v)) node.removeAttribute(attr.name)
      else if (
        URL_ATTRS.has(name) &&
        /^file:/i.test(v) &&
        !(node.tagName === 'IMG' && name === 'src')
      ) {
        node.removeAttribute(attr.name)
      }
    }
    if (activeEditorOpts !== null) {
      if (node.hasAttribute('style')) {
        const cleanStyle = sanitizeEditorStyle(node.getAttribute('style') ?? '')
        if (cleanStyle) node.setAttribute('style', cleanStyle)
        else node.removeAttribute('style')
      }
      if (node.hasAttribute('href')) {
        const cleanHref =
          node.tagName === 'A' ? sanitizeEditorHref(node.getAttribute('href') ?? '') : null
        if (cleanHref !== null) node.setAttribute('href', cleanHref)
        else node.removeAttribute('href')
      }
      if (node.hasAttribute('src')) {
        const cleanSrc =
          node.tagName === 'IMG'
            ? sanitizeEditorImgSrc(node.getAttribute('src') ?? '', activeEditorOpts.resolveImgSrc)
            : null
        if (cleanSrc !== null) node.setAttribute('src', cleanSrc)
        else node.removeAttribute('src')
      }
    } else if (activeHtmlExport && node.hasAttribute('style')) {
      const cleanStyle = sanitizeExportStyle(node.getAttribute('style') ?? '')
      if (cleanStyle) node.setAttribute('style', cleanStyle)
      else node.removeAttribute('style')
    }
  })
  purify = instance
  return instance
}

/**
 * Sanitizes export/table-cell HTML for insertion into the app DOM.
 * Allows HTML + SVG + MathML (KaTeX output, Mermaid SVG); forbids scripts,
 * foreign active content, forms (except disabled checkboxes), and all
 * javascript:/data: URLs except data:image/*.
 */
export function sanitizeForAppDom(html: string): string {
  return getPurify().sanitize(html, {
    USE_PROFILES: { html: true, svg: true, mathMl: true },
    FORBID_TAGS: [
      'script',
      'style',
      'iframe',
      'frame',
      'frameset',
      'object',
      'embed',
      'form',
      'meta',
      'base',
      'link',
      'button',
      'select',
      'textarea',
      'audio',
      'video',
    ],
    FORBID_ATTR: ['srcdoc', 'formaction', 'xlink:href', 'action'],
    // DOMPurify's default URI allowlist strips unknown protocols — wbimg:
    // is our own webview image protocol (PDF-mode images) and must pass.
    ALLOWED_URI_REGEXP:
      /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|wbimg):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i,
    // input is allowed only as a disabled checkbox (task lists) — enforced
    // by the hook above.
    ADD_ATTR: ['disabled', 'checked', 'type'],
    ALLOW_DATA_ATTR: false,
  })
}

/**
 * Sanitizes HTML written to standalone `.html` files for viewing in a browser
 * (default when `export.keepRawHtml` is false; ADR 0006 §2.3, revised 2026-12-14).
 *
 * Broader than `sanitizeForAppDom`: preserves harmless authoring HTML such as
 * tables, `<details>`/`<summary>`, `<img width/height>`, `<audio>`/`<video>`,
 * `<svg>`, and KaTeX MathML/styles, while stripping document `<style>` blocks,
 * layout-hijacking inline `style` declarations (`position: fixed|sticky`,
 * `z-index`, `display: none`, `visibility: hidden|collapse`, `url()`), and
 * active content (`<script>`, `<iframe>`, `<object>`, `<embed>`, `<form>`,
 * `<meta>`, `<base>`, `<link>`, `on*`, `javascript:`, non-image `data:`).
 * Trusted Mermaid SVGs (which may carry `<style>`) are spliced afterwards.
 */
export function sanitizeForHtmlExport(html: string): string {
  activeHtmlExport = true
  try {
    return getPurify().sanitize(html, {
      USE_PROFILES: { html: true, svg: true, mathMl: true },
      FORBID_TAGS: [
        'script',
        'style',
        'iframe',
        'frame',
        'frameset',
        'object',
        'embed',
        'applet',
        'form',
        'meta',
        'base',
        'link',
      ],
      FORBID_ATTR: ['srcdoc', 'formaction', 'xlink:href', 'action'],
      // DOMPurify's default URI allowlist strips `file:`; allow `file://` here
      // (narrowed to `<img src>` by `afterSanitizeAttributes` above) so local
      // Markdown `![x](file:///...)` images survive non-embedded HTML export
      // without re-enabling `javascript:` or other active schemes.
      ALLOWED_URI_REGEXP:
        /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix):|file:\/\/|[^a-z]|[a-z+.-]+(?:[^a-z+.:-]|$))/i,
      ADD_ATTR: ['disabled', 'checked', 'type', 'open', 'controls'],
    })
  } finally {
    activeHtmlExport = false
  }
}

/**
 * Strict allowlist sanitizer for HTML rendered inside the editor webview
 * (ADR 0013 §2.1 & §2.2). Unlike `sanitizeForAppDom` (forbid-list), this uses
 * DOMPurify's `ALLOWED_TAGS` / `ALLOWED_ATTR` allowlist plus hooks restricting
 * `style`, `<a href>`, and `<img src>`.
 */
export function sanitizeForEditorHtml(html: string, opts: EditorHtmlSanitizeOptions = {}): string {
  const allowedTags = opts.mode === 'inline' ? EDITOR_INLINE_HTML_TAG_LIST : EDITOR_ALL_HTML_TAGS
  activeEditorOpts = opts
  try {
    return getPurify().sanitize(html, {
      ALLOWED_TAGS: [...allowedTags],
      ALLOWED_ATTR: [...EDITOR_HTML_ALLOWED_ATTR],
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
      // Allow http(s), file:// (narrowed strictly to <img src> via resolveImgSrc
      // -> wbimg:// + Rust path grants; <a href="file://..."> is stripped by
      // sanitizeEditorHref and URL_ATTRS), and relative/POSIX paths (ADR 0013 §2.1).
      ALLOWED_URI_REGEXP: /^(?:https?:|file:\/\/|[^a-z]|[a-z+.-]+(?:[^a-z+.:-]|$))/i,
    })
  } finally {
    activeEditorOpts = null
  }
}

/**
 * Sanitizes clipboard HTML before Turndown converts it to Markdown text
 * (ADR 0013 §2.3). Output NEVER enters the live app DOM — it only feeds
 * Turndown's detached parser so plain Markdown is inserted into CodeMirror.
 *
 * Strips scripts, styles, iframes, comments, Office conditional blocks, event
 * handlers, and `javascript:` / non-image `data:` URLs while preserving
 * structural/formatting tags, checkboxes (even without `disabled`), and
 * `<img src>` attributes so remote `https:`, `data:image/*`, and skipped local
 * images can be classified accurately.
 */
export function sanitizeForRichPaste(html: string): string {
  // Strip Word/Office conditional comment blocks (`<!--[if ...]>...<![endif]-->`)
  // and stray HTML comments before DOMPurify parses them.
  const preCleaned = html.replace(/<!--[\s\S]*?-->/g, '')
  activeRichPaste = true
  try {
    return getPurify().sanitize(preCleaned, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: [
        'script',
        'style',
        'iframe',
        'frame',
        'frameset',
        'object',
        'embed',
        'applet',
        'form',
        'meta',
        'base',
        'link',
        'noscript',
        'template',
        'button',
        'select',
        'textarea',
        'audio',
        'video',
        'svg',
        'math',
      ],
      FORBID_ATTR: ['srcdoc', 'formaction', 'xlink:href', 'action', 'id'],
      ALLOW_DATA_ATTR: false,
      ADD_ATTR: [
        'disabled',
        'checked',
        'type',
        'align',
        'colspan',
        'rowspan',
        'start',
        'class',
        'style',
        'role',
        'aria-checked',
        'data-language',
        'data-checked',
        'data-type',
      ],
      // Allow http(s), mailto, data:image/*, and file:// (narrowed strictly to
      // `<img src>` by `afterSanitizeAttributes` above so skipped local Word
      // images are counted for the user status notice).
      ALLOWED_URI_REGEXP:
        /^(?:(?:https?|mailto):|data:image\/|file:\/\/|[^a-z]|[a-z+.-]+(?:[^a-z+.:-]|$))/i,
    })
  } finally {
    activeRichPaste = false
  }
}
