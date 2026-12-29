// Pure SVG scoping and intrinsic-dimension helpers for Mermaid 12 output
// (ADR 0008, ADR 0022, Issue #311).
//
// 1. `scopeMermaidSvg`: rewrites the root `<svg id="...">` and all internal
//    element IDs (`<marker>`, `<clipPath>`, `<pattern>`, `<style>` selectors,
//    `url(#...)`, `href="#..."`) to a fresh per-mount ID so mounting the same
//    cached SVG in multiple places simultaneously (e.g. CodeMirror + Visual
//    Studio modal, Split mode, or multiple cards) never collides in WebKit.
// 2. `prepareFallbackSvg`: scopes the SVG and converts Mermaid 12's responsive
//    `width="100%"` / `style="max-width: ..."` into explicit pixel `width` and
//    `height` derived from `viewBox`, preventing 0x0 collapse inside pan/zoom
//    transformed containers in macOS WKWebView.

export interface PreparedMermaidSvg {
  html: string
  width: number
  height: number
}

const DEFAULT_FALLBACK_WIDTH = 640
const DEFAULT_FALLBACK_HEIGHT = 360

let mountScopeCounter = 0

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function nextMountScopeId(): string {
  mountScopeCounter += 1
  return `wbms${mountScopeCounter}`
}

/**
 * Rewrites all DOM IDs inside a Mermaid-rendered SVG string to a unique mount
 * scope so multiple mounted copies of the same cached SVG never share IDs.
 */
export function scopeMermaidSvg(svg: string, scopeId?: string): string {
  if (!svg || !/<svg\b/i.test(svg)) return svg
  const nextId = scopeId ?? nextMountScopeId()
  let out = svg

  const openMatch = out.match(/<svg\b[^>]*>/i)
  if (!openMatch) return out
  const openTag = openMatch[0]
  const rootIdMatch = openTag.match(/\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/i)
  const oldRootId = rootIdMatch ? (rootIdMatch[1] ?? rootIdMatch[2]) : null

  if (oldRootId) {
    if (oldRootId !== nextId) {
      // Rewrite root ID and all prefixed derivatives (e.g. `#wbmm2`, `id="wbmm2_pointEnd"`,
      // `url(#wbmm2_pointEnd)`) without accidentally matching `wbmm20` when rewriting `wbmm2`.
      const rootRe = new RegExp(`${escapeRegExp(oldRootId)}(?![A-Za-z0-9])`, 'g')
      out = out.replace(rootRe, nextId)
    }
  } else {
    // Inject a unique root ID when the input SVG had none.
    out = out.replace(/<svg\b/i, `<svg id="${nextId}"`)
  }

  // Rewrite any remaining internal IDs not already prefixed with `nextId`
  // (e.g. Mermaid 12 sequenceDiagram fixed marker IDs like `arrowhead`, `crosshead`).
  const localIds = new Set<string>()
  for (const m of out.matchAll(/\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
    const id = m[1] ?? m[2]
    if (!id || id === nextId || id.startsWith(`${nextId}_`) || id.startsWith(`${nextId}-`)) {
      continue
    }
    localIds.add(id)
  }

  for (const localId of localIds) {
    const scopedLocal = `${nextId}_${localId}`
    const esc = escapeRegExp(localId)
    out = out.replace(new RegExp(`(\\bid\\s*=\\s*)(["'])${esc}\\2`, 'gi'), `$1$2${scopedLocal}$2`)
    out = out.replace(
      new RegExp(`(url\\(\\s*)(["']?)#${esc}\\2(\\s*\\))`, 'gi'),
      `$1$2#${scopedLocal}$2$3`,
    )
    out = out.replace(
      new RegExp(`((?:xlink:)?href\\s*=\\s*)(["'])#${esc}\\2`, 'gi'),
      `$1$2#${scopedLocal}$2`,
    )
    out = out.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (styleBlock) =>
      styleBlock.replace(new RegExp(`#${esc}(?![A-Za-z0-9_-])`, 'g'), `#${scopedLocal}`),
    )
  }

  return out
}

function parsePxNumber(raw: string | undefined): number | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (trimmed.endsWith('%')) return null
  const m = trimmed.match(/^([\d.]+)(?:px)?$/i)
  if (!m) return null
  const n = Number(m[1])
  return Number.isFinite(n) && n > 0 ? Math.ceil(n) : null
}

function extractIntrinsicSize(openTag: string): { width: number; height: number } {
  const vbMatch = openTag.match(
    /\bviewBox\s*=\s*["']\s*[-+]?[\d.]+(?:[\s,]+)[-+]?[\d.]+(?:[\s,]+)([\d.]+)(?:[\s,]+)([\d.]+)\s*["']/i,
  )
  if (vbMatch) {
    const w = Number(vbMatch[1])
    const h = Number(vbMatch[2])
    if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
      return { width: Math.ceil(w), height: Math.ceil(h) }
    }
  }

  const widthAttr = openTag.match(/\bwidth\s*=\s*(?:"([^"]+)"|'([^']+)')/i)
  const heightAttr = openTag.match(/\bheight\s*=\s*(?:"([^"]+)"|'([^']+)')/i)
  const attrW = parsePxNumber(widthAttr?.[1] ?? widthAttr?.[2])
  const attrH = parsePxNumber(heightAttr?.[1] ?? heightAttr?.[2])
  if (attrW && attrH) return { width: attrW, height: attrH }

  const styleMatch = openTag.match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i)
  const styleText = styleMatch ? (styleMatch[1] ?? styleMatch[2] ?? '') : ''
  const maxWMatch = styleText.match(/\bmax-width\s*:\s*([\d.]+)px/i)
  const maxW = maxWMatch ? Math.ceil(Number(maxWMatch[1])) : null
  if (maxW && maxW > 0) {
    return {
      width: maxW,
      height: attrH ?? Math.max(120, Math.ceil(maxW * 0.6)),
    }
  }

  return {
    width: attrW ?? DEFAULT_FALLBACK_WIDTH,
    height: attrH ?? DEFAULT_FALLBACK_HEIGHT,
  }
}

/**
 * Prepares a Mermaid-rendered SVG for mounting inside the Visual Studio
 * pan/zoom fallback canvas: scopes all DOM IDs and sets explicit pixel
 * `width`/`height` (removing `width="100%"` and `max-width` caps).
 */
export function prepareFallbackSvg(svg: string, scopeId?: string): PreparedMermaidSvg {
  const scoped = scopeMermaidSvg(svg, scopeId)
  const openMatch = scoped.match(/<svg\b([^>]*)>/i)
  if (!openMatch) {
    return {
      html: scoped,
      width: DEFAULT_FALLBACK_WIDTH,
      height: DEFAULT_FALLBACK_HEIGHT,
    }
  }

  const fullOpen = openMatch[0]
  const rawAttrs = openMatch[1]
  const { width, height } = extractIntrinsicSize(fullOpen)

  // Strip percentage/old width & height attributes and `max-width` / percentage `width` in style
  let attrs = rawAttrs
    .replace(/\s+\bwidth\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
    .replace(/\s+\bheight\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
    .replace(/\s+\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (_m, dq: string, sq: string) => {
      const content = dq ?? sq ?? ''
      const cleaned = content
        .split(';')
        .map((part) => part.trim())
        .filter((part) => {
          if (!part) return false
          if (/^max-width\s*:/i.test(part)) return false
          if (/^width\s*:\s*[\d.]+%/i.test(part)) return false
          if (/^height\s*:\s*[\d.]+%/i.test(part)) return false
          return true
        })
        .join('; ')
      return cleaned ? ` style="${cleaned}"` : ''
    })

  attrs = `${attrs} width="${width}" height="${height}"`
  const nextOpen = `<svg${attrs}>`
  const html =
    scoped.slice(0, openMatch.index!) + nextOpen + scoped.slice(openMatch.index! + fullOpen.length)
  return { html, width, height }
}
