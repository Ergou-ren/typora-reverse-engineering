// Lazily imported inline HTML renderer (ADR 0013 §2.1 & §2.2, Issue #56).
// Renders inner Markdown (e.g. `<sup>**粗**</sup>`) via the shared export
// renderer (same approach as `cellRender.ts`), then filters through
// `sanitizeForEditorHtml` with `mode: 'inline'` and `images.ts` resolution.
//
// Results are memoized in a bounded LRU cache so keystrokes and cursor moves
// do not re-parse Markdown and re-run DOMPurify for every unchanged inline
// HTML span in the viewport.
import { renderHtml } from '../export/renderHtml'
import { sanitizeForEditorHtml } from '../export/sanitize'
import { resolveImageSrc } from './images'
import type { EmojiNames } from './emoji'

const MAX_CACHE_ENTRIES = 512
const renderCache = new Map<string, string>()
const objectIds = new WeakMap<object, number>()
let nextObjectId = 1

function idOf(obj: object | null): number {
  if (!obj) return 0
  let id = objectIds.get(obj)
  if (id === undefined) {
    id = nextObjectId++
    objectIds.set(obj, id)
  }
  return id
}

/** Clears the inline HTML LRU cache (primarily for unit tests). */
export function clearInlineHtmlCache(): void {
  renderCache.clear()
}

// Matches any `<img>` in sanitized output whose `src` attribute was stripped
// (e.g. `http://`, disallowed scheme, or unresolvable relative path). Returning
// `''` tells `hybrid.ts` to keep the raw source visible instead of rendering an
// invisible empty `<img>` (ADR 0013 §2.1).
const IMG_WITHOUT_SRC_RE = /<img\b(?![^>]*\bsrc=)[^>]*>/i

const IMG_TAG_RE = /<img\b/i

export function renderInlineHtml(
  raw: string,
  voidTag: boolean,
  docPath: string | null,
  localImageUrl: (path: string) => string | null,
  emojiNames: EmojiNames | null,
): string {
  // Include `localImageUrl` identity only when an `<img>` tag is present so
  // non-image spans hit the cache even if a caller passes an inline closure.
  const imgFnId = IMG_TAG_RE.test(raw) ? idOf(localImageUrl) : 0
  const key = `${voidTag ? 1 : 0}\0${docPath ?? ''}\0${idOf(emojiNames)}\0${imgFnId}\0${raw}`
  const cached = renderCache.get(key)
  if (cached !== undefined) {
    renderCache.delete(key)
    renderCache.set(key, cached)
    return cached
  }

  const resolveImgSrc = (rawSrc: string): string | null => {
    const resolved = resolveImageSrc(rawSrc, docPath)
    if (resolved.kind === 'remote') return resolved.url
    if (resolved.kind === 'local') return localImageUrl(resolved.path)
    return null
  }

  let html: string
  if (voidTag) {
    html = raw
  } else {
    html = renderHtml(raw, { emojiNames }).body.replace(/\n$/, '')
    // Inline-only display: unwrap one enclosing paragraph emitted by renderHtml.
    const m = /^<p>([\s\S]*)<\/p>$/.exec(html)
    if (m) html = m[1]
  }

  const sanitized = sanitizeForEditorHtml(html, { mode: 'inline', resolveImgSrc })
  const result = IMG_WITHOUT_SRC_RE.test(sanitized) ? '' : sanitized

  if (renderCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = renderCache.keys().next().value
    if (oldest !== undefined) renderCache.delete(oldest)
  }
  renderCache.set(key, result)
  return result
}
