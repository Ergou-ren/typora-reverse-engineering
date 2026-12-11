// Rendered table-cell content (phase 2) — lazily imported on first use so
// the export renderer + entities + DOMPurify stay out of the startup chunk.
import { renderHtml } from '../../export/renderHtml'
import { sanitizeForAppDom } from '../../export/sanitize'
import { mathToString } from '../mathrender'
import { loadedEmojiNames } from '../emoji'

function escapeTex(tex: string): string {
  return tex.replace(/&/g, '&amp;').replace(/</g, '&lt;')
}

/** Renders cell text to sanitized inline HTML: markdown inline formatting,
 * math when KaTeX is loaded, raw HTML escaped. */
export function renderCellHtml(text: string): string {
  if (text.trim() === '') return ''
  let body = renderHtml(text, {
    rawHtml: 'escape',
    emojiNames: loadedEmojiNames(),
    renderMath: (tex, displayMode) => {
      const html = mathToString(tex, displayMode)
      if (html !== null) return html
      return displayMode
        ? `<div class="math display">${escapeTex(tex)}</div>`
        : `<span class="math inline">${escapeTex(tex)}</span>`
    },
  }).body
  // Inline-only display: strip one wrapping paragraph.
  const m = body.match(/^<p>([\s\S]*)<\/p>\n?$/)
  if (m) body = m[1]
  return sanitizeForAppDom(body)
}
