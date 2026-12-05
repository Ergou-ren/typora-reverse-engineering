// Builds the export document CSS: design tokens + export styles, plus
// KaTeX CSS with embedded woff2 fonts when the document uses math.
import tokensCss from '../../tokens.css?raw'
import exportCssText from './export.css?raw'
import { rewriteKatexFontUrls, collapseFontSrcs } from './exportDocument'

// Vite emits these font assets; at export time we fetch and base64 them.
const fontUrls = import.meta.glob('../../../node_modules/katex/dist/fonts/*.woff2', {
  query: '?url',
  import: 'default',
  eager: true,
}) as Record<string, string>

async function loadFontData(): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  await Promise.all(
    Object.entries(fontUrls).map(async ([path, url]) => {
      const name = /[^/]+\.woff2$/.exec(path)?.[0]
      if (!name) return
      try {
        const res = await fetch(url)
        const buf = new Uint8Array(await res.arrayBuffer())
        let binary = ''
        const CHUNK = 8192
        for (let i = 0; i < buf.length; i += CHUNK) {
          binary += String.fromCharCode(...buf.subarray(i, i + CHUNK))
        }
        out.set(name, `data:font/woff2;base64,${btoa(binary)}`)
      } catch {
        // Font fetch failure — the URL rewrite drops the src, degrading to
        // system fonts rather than breaking the export.
      }
    }),
  )
  return out
}

let katexCssCache: Promise<string> | null = null

/** KaTeX CSS with woff2 fonts embedded as data URIs. Loaded and rewritten
 * once per session. */
export function loadKatexCss(): Promise<string> {
  if (!katexCssCache) {
    katexCssCache = (async () => {
      const [cssModule, fontData] = await Promise.all([
        import('katex/dist/katex.min.css?raw'),
        loadFontData(),
      ])
      return collapseFontSrcs(rewriteKatexFontUrls(cssModule.default, fontData))
    })()
  }
  return katexCssCache
}

/** The full export CSS. `usesMath` pulls in KaTeX styles. */
export async function buildExportCss(usesMath: boolean): Promise<string> {
  let css = tokensCss + '\n' + exportCssText
  if (usesMath) css += '\n' + (await loadKatexCss())
  return css
}
