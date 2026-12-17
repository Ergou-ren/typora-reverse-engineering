// Builds the export document CSS: design tokens + export styles, plus
// KaTeX CSS with embedded woff2 fonts when the document uses math.
import tokensCss from '../../tokens.css?raw'
import exportCssText from './export.css?raw'
import { rewriteKatexFontUrls, collapseFontSrcs } from './exportDocument'
import type { ThemePalette } from '../../settings/store'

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

const PURE_DARK_BLOCK_RE = /\[data-palette=['"]pure['"]\]\[data-theme=['"]dark['"]\]\s*\{([^}]*)\}/g
const PURE_LIGHT_BLOCK_RE = /\[data-palette=['"]pure['"]\]\s*\{([^}]*)\}/g
const DARK_THEME_BLOCK_RE = /\[data-theme=['"]dark['"]\]\s*\{([^}]*)\}/g

export interface ExportCssOptions {
  /** When true (default, HTML export), keep `[data-theme='dark']` scoped to
   *  `@media screen` and emit `@media screen and (prefers-color-scheme: dark)`
   *  for `:root:not([data-theme='light'])` derived from `tokens.css`.
   *  When false (PDF export), strip dark overrides and extend `:root` to
   *  `:root, :root[data-theme='dark']` so printing from a dark app stays light. */
  followSystemDark?: boolean
  /** Active color palette to emit (`'pure'` default or `'warm'` for Warm Paper).
   *  Only the selected palette's light/dark tokens are emitted. */
  palette?: ThemePalette
}

/** Adapts raw `tokens.css` for HTML or PDF export without duplicating values. */
export function transformExportTokens(
  rawTokens: string,
  followSystemDarkOrOpts: boolean | ExportCssOptions = true,
): string {
  const opts: ExportCssOptions =
    typeof followSystemDarkOrOpts === 'boolean'
      ? { followSystemDark: followSystemDarkOrOpts }
      : followSystemDarkOrOpts
  const followSystemDark = opts.followSystemDark ?? true
  const palette: ThemePalette = opts.palette ?? 'pure'

  const pureDarkDecls: string[] = []
  const pureLightDecls: string[] = []
  const warmDarkDecls: string[] = []

  // Strip themed blocks in specificity order (compound selector first).
  let base = rawTokens.replace(PURE_DARK_BLOCK_RE, (_m, body: string) => {
    const trimmed = body.trim()
    if (trimmed) pureDarkDecls.push(trimmed)
    return ''
  })
  base = base.replace(PURE_LIGHT_BLOCK_RE, (_m, body: string) => {
    const trimmed = body.trim()
    if (trimmed) pureLightDecls.push(trimmed)
    return ''
  })
  base = base.replace(DARK_THEME_BLOCK_RE, (_m, body: string) => {
    const trimmed = body.trim()
    if (trimmed) warmDarkDecls.push(trimmed)
    return ''
  })

  if (palette === 'pure' && pureLightDecls.length > 0) {
    base = `${base.trimEnd()}\n\n:root {\n  ${pureLightDecls.join('\n  ')}\n}\n`
  }

  if (!followSystemDark) {
    return base.replace(
      /:root(?=\s*\{)/g,
      ":root[data-palette='pure'][data-theme='dark'],\n:root,\n:root[data-theme='dark']",
    )
  }

  const darkDecls = palette === 'pure' && pureDarkDecls.length > 0 ? pureDarkDecls : warmDarkDecls
  if (darkDecls.length === 0) return base

  const screenDarkBlock =
    '@media screen {\n' +
    "  [data-theme='dark'] {\n" +
    '    color-scheme: dark;\n' +
    darkDecls.map((d) => '    ' + d).join('\n') +
    '\n  }\n' +
    '}'

  const mediaBlock =
    '@media screen and (prefers-color-scheme: dark) {\n' +
    "  :root:not([data-theme='light']) {\n" +
    '    color-scheme: dark;\n' +
    darkDecls.map((d) => '    ' + d).join('\n') +
    '\n  }\n' +
    '}'

  return `${base.trimEnd()}\n\n${screenDarkBlock}\n${mediaBlock}`
}

/** The full export CSS. `usesMath` pulls in KaTeX styles. */
export async function buildExportCss(usesMath: boolean, opts?: ExportCssOptions): Promise<string> {
  const followSystemDark = opts?.followSystemDark ?? true
  const palette = opts?.palette ?? 'pure'
  let css = transformExportTokens(tokensCss, { followSystemDark, palette }) + '\n' + exportCssText
  if (usesMath) css += '\n' + (await loadKatexCss())
  return css
}
