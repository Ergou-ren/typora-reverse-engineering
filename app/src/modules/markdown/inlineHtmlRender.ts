// Lazily imported inline HTML renderer (ADR 0013 §2.1 & §2.2, Issue #56).
// Renders inner Markdown (e.g. `<sup>**粗**</sup>`) via the shared export
// renderer (same approach as `cellRender.ts`), then filters through
// `sanitizeForEditorHtml` with `mode: 'inline'` and `images.ts` resolution.
import { renderHtml } from '../export/renderHtml'
import { sanitizeForEditorHtml } from '../export/sanitize'
import { resolveImageSrc } from './images'
import type { EmojiNames } from './emoji'

export function renderInlineHtml(
  raw: string,
  voidTag: boolean,
  docPath: string | null,
  localImageUrl: (path: string) => string | null,
  emojiNames: EmojiNames | null,
): string {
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

  return sanitizeForEditorHtml(html, { mode: 'inline', resolveImgSrc })
}
