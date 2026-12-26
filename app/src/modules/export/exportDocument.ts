// Pure document assembly for HTML export (ADR 0006 §2.3) — no DOM, no
// app imports. Everything here is unit-testable in Node.

/** HTML-unescapes the entities the renderer emits in code/pre content. */
export function unescapeHtml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Title fallback chain: front matter title → first H1 text → file stem →
 * "Untitled". */
export function exportTitle(
  frontMatterTitle: string | null,
  body: string,
  fileStem: string | null,
): string {
  if (frontMatterTitle && frontMatterTitle.trim()) return frontMatterTitle.trim()
  const h1 = /<h1(?:\s[^>]*)?>([\s\S]*?)<\/h1>/.exec(body)
  if (h1) {
    const text = unescapeHtml(h1[1].replace(/<[^>]+>/g, '')).trim()
    if (text) return text
  }
  if (fileStem && fileStem.trim()) return fileStem.trim()
  return 'Untitled'
}

export function buildExportDocument(opts: {
  body: string
  title: string
  css: string
  lang?: string
}): string {
  const lang = opts.lang ?? 'en'
  return (
    '<!doctype html>\n<html lang="' +
    escapeHtml(lang) +
    '">\n<head>\n<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    '<title>' +
    escapeHtml(opts.title) +
    '</title>\n' +
    '<style>\n' +
    opts.css +
    '\n</style>\n</head>\n<body>\n<article class="wb-export">\n' +
    opts.body +
    '</article>\n</body>\n</html>\n'
  )
}

/**
 * Rewrites KaTeX CSS font references: woff2 `url(...)`s become data URIs
 * from the provided map (keyed by font file name), woff/ttf srcs dropped.
 * A `src:` line typically chains several url()s with formats; after the
 * rewrite only embedded woff2 entries survive. Sources that end up empty
 * are removed entirely.
 */
export function rewriteKatexFontUrls(css: string, fontData: Map<string, string>): string {
  // Match url(fonts/NAME.woff2) or url("fonts/NAME.woff2") with optional format.
  return css.replace(
    /url\((['"]?)(?:\.\.\/)*fonts\/([^)'"]+?)\1\)(?:\s*format\((['"]?)(woff2|woff|truetype|ttf)\3\))?/g,
    (_whole, _q, file: string, _fq, fmt: string | undefined) => {
      const isWoff2 = file.endsWith('.woff2') || fmt === 'woff2'
      if (!isWoff2) return 'url("about:invalid")' // dropped below
      const data = fontData.get(file)
      if (!data) return 'url("about:invalid")'
      return `url(${data}) format("woff2")`
    },
  )
}

/** Drops empty src descriptors left over after non-woff2 formats were
 * removed: `src: url("about:invalid") ...` chains become a single woff2
 * entry or the whole src is removed when nothing valid remains. */
export function collapseFontSrcs(css: string): string {
  return css.replace(/src:([^;}]+)(;|(?=\}))/g, (_whole, srcs: string) => {
    const parts = srcs
      .split(/,(?=\s*url)/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0 && !p.includes('about:invalid'))
    if (parts.length === 0) return 'src:none;'
    return 'src:' + parts.join(',') + ';'
  })
}
