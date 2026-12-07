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
      const type = node.getAttribute('type')
      const disabled = node.hasAttribute('disabled')
      if (type !== 'checkbox' || !disabled) node.remove()
    }
  })
  instance.addHook('afterSanitizeAttributes', (node) => {
    if (!(node instanceof Element)) return
    for (const attr of Array.from(node.attributes)) {
      const name = attr.name.toLowerCase()
      // eslint-disable-next-line no-control-regex -- intentional: strip control chars before scheme check
      const v = attr.value.trim().replace(/[\s-`\u0000-\u0020]+/g, '')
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
 * (default when `export.keepRawHtml` is false; ADR 0006 §2.3).
 *
 * Broader than `sanitizeForAppDom`: preserves harmless authoring HTML such as
 * tables, `<details>`/`<summary>`, `<img width/height>`, `<audio>`/`<video>`,
 * and KaTeX MathML, while stripping active content (`<script>`, `<iframe>`,
 * `<object>`, `<embed>`, `<form>`, `<meta>`, `<base>`, `<link>`, `on*` event
 * handlers, `javascript:` URLs, and non-image `data:` URLs).
 */
export function sanitizeForHtmlExport(html: string): string {
  return getPurify().sanitize(html, {
    USE_PROFILES: { html: true, svg: true, mathMl: true },
    FORBID_TAGS: [
      'script',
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
}
