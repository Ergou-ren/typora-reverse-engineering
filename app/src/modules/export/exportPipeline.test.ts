import { describe, it, expect } from 'vitest'
import { runPipeline, type ExportDeps } from './pipeline'
import {
  buildExportDocument,
  exportTitle,
  rewriteKatexFontUrls,
  collapseFontSrcs,
} from './exportDocument'
import { fencedLanguages, makeHighlightHook, loadLanguageSupports } from './highlight'
import { buildExportCss, transformExportTokens } from './exportCss'

function deps(overrides: Partial<ExportDeps> = {}): ExportDeps {
  return {
    highlight: () => null,
    renderMath: (tex, d) => `<math data-display="${d}">${tex}</math>`,
    docPath: '/docs/note.md',
    localImageUrl: (p) => `wbimg://localhost/${encodeURIComponent(p)}`,
    readLocalImage: async () => null,
    renderMermaid: async () => ({ ok: false, error: 'no renderer' }),
    ...overrides,
  }
}

describe('export pipeline', () => {
  it('html mode keeps destinations as written', async () => {
    const r = await runPipeline('![a](assets/pic.png)\n', 'html', deps())
    expect(r.body).toContain('src="assets/pic.png"')
  })

  it('embedded mode reads local images directly via readLocalImage (no wbimg fetch) and converts to data URIs', async () => {
    let localUrlCalled = false
    const seenPaths: string[] = []
    const r = await runPipeline(
      '![a](assets/pic.png)\n\n![b](<assets/my images/blue square.png>)\n\n![c](assets/my%20images/blue%20square.png)\n',
      'embedded',
      deps({
        localImageUrl: (p) => {
          localUrlCalled = true
          return `wbimg://localhost/${encodeURIComponent(p)}`
        },
        readLocalImage: async (imagePath) => {
          seenPaths.push(imagePath)
          if (imagePath === '/docs/assets/pic.png') {
            return { bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' }
          }
          if (imagePath === '/docs/assets/my images/blue square.png') {
            return { bytes: new Uint8Array([4, 5, 6]), mime: 'image/png' }
          }
          return null
        },
      }),
    )
    expect(localUrlCalled).toBe(false)
    expect(seenPaths).toEqual([
      '/docs/assets/pic.png',
      '/docs/assets/my images/blue square.png',
      '/docs/assets/my images/blue square.png',
    ])
    expect(r.body).toContain('src="data:image/png;base64,AQID"')
    expect(r.body).toContain('src="data:image/png;base64,BAUG"')
    expect(r.warnings).toEqual([])
  })

  it('embedded mode leaves https images as written without calling readLocalImage', async () => {
    let called = false
    const r = await runPipeline(
      '![a](https://x.y/p.png)\n',
      'embedded',
      deps({
        readLocalImage: async () => {
          called = true
          return null
        },
      }),
    )
    expect(called).toBe(false)
    expect(r.body).toContain('src="https://x.y/p.png"')
  })

  it('embedded failures keep destination and warn', async () => {
    const r = await runPipeline('![a](assets/missing.png)\n', 'embedded', deps())
    expect(r.body).toContain('src="assets/missing.png"')
    expect(r.warnings).toHaveLength(1)
    expect(r.warnings[0]).toContain('missing.png')
  })

  it('pdf mode uses the wbimg url for local images', async () => {
    const r = await runPipeline('![a](assets/pic.png)\n', 'pdf', deps())
    expect(r.body).toContain('wbimg')
    expect(r.body).toContain(encodeURIComponent('/docs/assets/pic.png'))
  })

  it('mermaid placeholders become svg on success', async () => {
    const r = await runPipeline(
      '```mermaid\ngraph TD;\n  A-->B;\n```\n',
      'html',
      deps({
        renderMermaid: async (src) => {
          expect(src).toBe('graph TD;\n  A-->B;\n')
          return { ok: true, svg: '<svg>SVG</svg>' }
        },
      }),
    )
    expect(r.body).toContain('<svg>SVG</svg>')
  })

  it('mermaid errors keep the pre and append the error', async () => {
    const r = await runPipeline('```mermaid\nbad\n```\n', 'html', deps())
    expect(r.body).toContain('<pre class="mermaid">bad\n</pre>')
    expect(r.body).toContain('mermaid-error')
    expect(r.body).toContain('no renderer')
  })

  it('identical mermaid blocks do not cross-replace', async () => {
    let n = 0
    const r = await runPipeline(
      '```mermaid\nx\n```\n\n```mermaid\nx\n```\n',
      'html',
      deps({
        renderMermaid: async () => ({ ok: true, svg: `<svg>${++n}</svg>` }),
      }),
    )
    expect(r.body).toContain('<svg>1</svg>')
    expect(r.body).toContain('<svg>2</svg>')
  })

  it('math renders through the hook with display modes', async () => {
    const r = await runPipeline('a $x$ b\n\n$$\ny\n$$\n', 'html', deps())
    expect(r.body).toContain('<math data-display="false">x</math>')
    expect(r.body).toContain('<math data-display="true">y</math>')
    expect(r.usesMath).toBe(true)
  })
})

describe('buildExportDocument / title', () => {
  it('assembles a complete document', () => {
    const html = buildExportDocument({ body: '<p>x</p>\n', title: 'T', css: 'body{}' })
    expect(html).toContain('<!doctype html>')
    expect(html).toContain('<meta charset="utf-8">')
    expect(html).toContain('<title>T</title>')
    expect(html).toContain('<style>\nbody{}\n</style>')
    expect(html).toContain('<article class="wb-export">\n<p>x</p>\n</article>')
  })
  it('escapes the title', () => {
    expect(buildExportDocument({ body: '', title: '<b>', css: '' })).toContain(
      '<title>&lt;b&gt;</title>',
    )
  })
  it('title fallback: front matter wins', () => {
    expect(exportTitle('FM', '<h1>H</h1>', 'stem')).toBe('FM')
  })
  it('title fallback: first h1 next', () => {
    expect(exportTitle(null, '<p>a</p><h1><em>He</em>ading</h1>', 'stem')).toBe('Heading')
  })
  it('title fallback: file stem then Untitled', () => {
    expect(exportTitle(null, '<p>x</p>', 'note')).toBe('note')
    expect(exportTitle(null, '<p>x</p>', null)).toBe('Untitled')
  })
})

describe('katex font url rewrite', () => {
  const css =
    '@font-face{font-family:KaTeX_Main;src:url(fonts/KaTeX_Main-Regular.woff2) format("woff2"),url(fonts/KaTeX_Main-Regular.woff) format("woff"),url(fonts/KaTeX_Main-Regular.ttf) format("truetype")}'
  it('replaces woff2 urls with data uris and drops other formats', () => {
    const out = collapseFontSrcs(
      rewriteKatexFontUrls(
        css,
        new Map([['KaTeX_Main-Regular.woff2', 'data:font/woff2;base64,AAA']]),
      ),
    )
    expect(out).toContain('url(data:font/woff2;base64,AAA) format("woff2")')
    expect(out).not.toContain('.woff)')
    expect(out).not.toContain('.ttf)')
  })
  it('missing fonts leave no broken src chain', () => {
    const out = collapseFontSrcs(rewriteKatexFontUrls(css, new Map()))
    expect(out).toContain('src:none;')
  })
})

describe('highlight prepass', () => {
  it('collects fenced languages', () => {
    expect(fencedLanguages('```js\nx\n```\n\n~~~python\ny\n~~~\n')).toEqual(['js', 'python'])
  })
  it('unknown languages produce null hook results', () => {
    const hook = makeHighlightHook(new Map())
    expect(hook('code', 'nosuchlang')).toBeNull()
  })
  it('js highlighting emits escaped tok spans', async () => {
    const supports = await loadLanguageSupports(['javascript'])
    expect(supports.size).toBe(1)
    const hook = makeHighlightHook(supports)
    const out = hook('const x = "<a>"\n', 'javascript')
    expect(out).not.toBeNull()
    expect(out).toContain('tok-keyword')
    expect(out).not.toContain('<a>')
    expect(out).toContain('&lt;a&gt;')
    expect(out).toMatch(/^<pre><code class="language-javascript">/)
  }, 15000)
})

describe('export css', () => {
  it('includes the design tokens so values cannot drift', async () => {
    const css = await buildExportCss(false)
    expect(css).toContain('--surface: #ffffff')
    expect(css).toContain('--accent: #2563eb')
    expect(css).toContain('.wb-export')
    expect(css).not.toContain('@font-face')
  })

  it('emits screen-only prefers-color-scheme: dark fallback with all warm dark tokens (Issue #83)', async () => {
    const css = await buildExportCss(false, { palette: 'warm' })
    const mediaMatch = css.match(
      /@media screen and \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme='light'\]\)\s*\{([\s\S]*?)\}\s*\}/,
    )
    expect(mediaMatch).toBeTruthy()
    const darkMediaBody = mediaMatch![1]

    for (const expected of [
      'color-scheme: dark;',
      '--paper: #26221c;',
      '--paper-raised: #2e2922;',
      '--ink: #e8e0d2;',
      '--ink-soft: #b3a892;',
      '--ink-2: #c5bba8;',
      '--rule: #453e33;',
      '--line-2: #595142;',
      '--code-bg: #332d24;',
      '--mark-bg: #6a5a20;',
      '--alert-note-bg: rgba(217, 149, 95, 0.1);',
      '--alert-note-border: #d9955f;',
      '--alert-note-title: #d9955f;',
      '--alert-tip-bg: rgba(168, 180, 106, 0.1);',
      '--alert-important-bg: rgba(176, 144, 212, 0.1);',
      '--alert-warning-bg: rgba(216, 160, 74, 0.1);',
      '--alert-caution-bg: rgba(242, 127, 112, 0.1);',
      '--footnote-ref: #7cb4d8;',
    ]) {
      expect(darkMediaBody).toContain(expected)
    }

    // Explicit [data-theme='dark'] stays screen-scoped so printing stays light.
    expect(css).toMatch(/@media screen\s*\{\s*\[data-theme='dark'\]\s*\{/)
    // <mark> inherits dark/light ink instead of UA black text on dark highlight.
    expect(css).toMatch(/\.wb-export mark\s*\{[^}]*color:\s*inherit;/)
    // Footnotes separator uses defined --rule token (not undefined --border).
    expect(css).not.toContain('var(--border)')
    expect(css).toMatch(/\.wb-export \.footnotes\s*\{[^}]*var\(--rule\)/)
  })

  it('PDF export CSS strips dark theme overrides and forces light tokens for dark app roots (warm palette)', async () => {
    const css = await buildExportCss(false, { followSystemDark: false, palette: 'warm' })
    expect(css).not.toContain('prefers-color-scheme: dark')
    expect(css).not.toContain('--mark-bg: #6a5a20')
    expect(css).not.toContain('--paper: #26221c')
    expect(css).not.toContain('--accent: #2563eb')
    expect(css).toContain(":root,\n:root[data-theme='dark'] {")
    expect(css).toContain('--mark-bg: #f2dc8f')
    expect(css).toContain('--paper: #f3efe7')
  })

  it('default pure palette HTML export emits Pure White base with True Black screen dark fallback and strips warm dark tokens (Issue #132)', async () => {
    const css = await buildExportCss(false)
    expect(css).toContain('--surface: #ffffff;')
    expect(css).toContain('--accent: #2563eb;')
    expect(css).not.toMatch(/\[data-palette=['"]pure['"]\]\s*\{/)
    expect(css).not.toContain('--paper: #26221c;')

    const mediaMatch =
      /@media screen and \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme='light'\]\)\s*\{([\s\S]*?)\}\s*\}/.exec(
        css,
      )
    expect(mediaMatch).toBeTruthy()
    const darkMediaBody = mediaMatch![1]
    for (const expected of [
      'color-scheme: dark;',
      '--paper: #0e0e11;',
      '--surface: #121215;',
      '--ink: #ededf0;',
      '--accent: #60a5fa;',
      '--codeblock-bg: #18181d;',
    ]) {
      expect(darkMediaBody).toContain(expected)
    }
    expect(darkMediaBody).not.toContain('--paper: #26221c;')
  })

  it('default pure palette PDF export keeps Pure White light tokens and overrides dark pure app roots (Issue #132)', async () => {
    const css = await buildExportCss(false, { followSystemDark: false })
    expect(css).not.toContain('prefers-color-scheme: dark')
    expect(css).not.toContain('--paper: #0e0e11;')
    expect(css).not.toContain('--paper: #26221c;')
    expect(css).toContain(":root[data-palette='pure'][data-theme='dark'],")
    expect(css).toContain('--surface: #ffffff;')
    expect(css).toContain('--accent: #2563eb;')
  })

  it('transformExportTokens handles double-quoted selectors and leaves comment :root untouched', () => {
    const sample = [
      '/* mentions :root in comment */',
      ':root { --paper: #fff; --mark-bg: #ff0; }',
      '[data-theme="dark"] { --paper: #111; --mark-bg: #550; }',
    ].join('\n')

    const htmlCss = transformExportTokens(sample, true)
    expect(htmlCss).toContain('@media screen and (prefers-color-scheme: dark)')
    expect(htmlCss).toContain('--mark-bg: #550;')
    expect(htmlCss).toContain('/* mentions :root in comment */')

    const pdfCss = transformExportTokens(sample, false)
    expect(pdfCss).toContain('/* mentions :root in comment */')
    expect(pdfCss).toContain(":root,\n:root[data-theme='dark'] { --paper: #fff; --mark-bg: #ff0; }")
    expect(pdfCss).not.toContain('--mark-bg: #550')
  })

  it('exported HTML document embeds dark media fallback for highlight, alerts, and footnotes', async () => {
    const md = [
      'Here is ==highlighted== text[^1].',
      '',
      '> [!NOTE]',
      '> Alert content.',
      '',
      '[^1]: Footnote body.',
    ].join('\n')
    const r = await runPipeline(md, 'html', deps())
    const css = await buildExportCss(r.usesMath)
    const doc = buildExportDocument({ body: r.body, title: 'Dark Test', css })

    expect(doc).toContain('<html lang="en">')
    expect(doc).toContain('@media screen and (prefers-color-scheme: dark)')
    expect(doc).toContain('<mark>highlighted</mark>')
    expect(doc).toContain('markdown-alert-note')
    expect(doc).toContain('class="footnotes"')
  })
})

describe('sanitize ordering (PDF path)', () => {
  it('mermaid svg keeps its style while document styles are stripped', async () => {
    const src = '# t\n\n<style>evil{}</style>\n\n```mermaid\ngraph TD; A-->B\n```\n'
    const d = deps({
      sanitizeBody: (html) =>
        // mimic the real sanitizer's style stripping for this test
        html.replace(/<style>[\s\S]*?<\/style>/g, ''),
      renderMermaid: async () => ({
        ok: true,
        svg: '<svg><style>.node{fill:red}</style><rect/></svg>',
      }),
    })
    const result = await runPipeline(src, 'pdf', d)
    // document style stripped by the sanitize pass…
    expect(result.body).not.toContain('evil')
    // …but the trusted mermaid svg spliced afterwards keeps its style
    expect(result.body).toContain('.node{fill:red}')
    expect(result.body).toContain('<rect/>')
  })
  it('without sanitizeBody the body passes through raw (html export)', async () => {
    const result = await runPipeline('<style>x{}</style>\n', 'html', deps())
    expect(result.body).toContain('<style>')
  })
})

describe('embedded export with reference images and raw-space image paths (Issue #55)', () => {
  it('embeds local images referenced via definition or raw-space path', async () => {
    const readPaths: string[] = []
    const d = deps({
      docPath: '/docs/note.md',
      readLocalImage: async (imagePath) => {
        readPaths.push(imagePath)
        return { bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' }
      },
    })
    const md = ['![raw](assets/my image.png)', '', '![ref][IMG]', '', '[img]: assets/red.png'].join(
      '\n',
    )
    const result = await runPipeline(md, 'embedded', d)
    expect(readPaths).toEqual(['/docs/assets/my image.png', '/docs/assets/red.png'])
    expect(result.warnings).toEqual([])
    expect(result.body).toContain('src="data:image/png;base64,AQID" alt="raw"')
    expect(result.body).toContain('src="data:image/png;base64,AQID" alt="ref"')
  })
})

describe('block HTML export image resolution (Issue #57)', () => {
  it('embeds local <img src> inside HTML blocks and inline HTML in embedded mode', async () => {
    const readPaths: string[] = []
    const d = deps({
      docPath: '/docs/note.md',
      readLocalImage: async (imagePath) => {
        readPaths.push(imagePath)
        return { bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' }
      },
    })
    const md = [
      '<img src="assets/red.png" width="200" alt="red">',
      '',
      '<div align="center">',
      '<img src="assets/my image.png" width="50%">',
      '</div>',
      '',
      '<script>const s = "<img src=\\"assets/ignored.png\\">"</script>',
      '',
    ].join('\n')
    const embedded = await runPipeline(md, 'embedded', d)
    expect(readPaths).toEqual(['/docs/assets/red.png', '/docs/assets/my image.png'])
    expect(embedded.warnings).toEqual([])
    expect(embedded.body).toContain('<img src="data:image/png;base64,AQID" width="200" alt="red">')
    expect(embedded.body).toContain('<img src="data:image/png;base64,AQID" width="50%">')
    expect(embedded.body).toContain('assets/ignored.png')

    // PDF mode rewrites local HTML <img> to wbimg://.
    const pdf = await runPipeline(md, 'pdf', d)
    expect(pdf.body).toContain(encodeURIComponent('/docs/assets/red.png'))
    expect(pdf.body).toContain(encodeURIComponent('/docs/assets/my image.png'))

    // Normal HTML mode leaves relative paths untouched.
    const html = await runPipeline(md, 'html', d)
    expect(html.body).toContain('<img src="assets/red.png" width="200" alt="red">')
  })

  it('does not rewrite <img src> appearing inside quoted attribute values of other HTML tags', async () => {
    const readPaths: string[] = []
    const d = deps({
      docPath: '/docs/note.md',
      readLocalImage: async (imagePath) => {
        readPaths.push(imagePath)
        return { bytes: new Uint8Array([7, 8, 9]), mime: 'image/png' }
      },
    })
    const md =
      '<div title="<img src=\'assets/ignored.png\'>"><img src="assets/real.png" width="120"></div>\n'

    const embedded = await runPipeline(md, 'embedded', d)
    expect(readPaths).toEqual(['/docs/assets/real.png'])
    expect(embedded.warnings).toEqual([])
    expect(embedded.body).toContain('title="<img src=\'assets/ignored.png\'>"')
    expect(embedded.body).toContain('src="data:image/png;base64,BwgJ"')

    const pdf = await runPipeline(md, 'pdf', d)
    expect(pdf.body).toContain('title="<img src=\'assets/ignored.png\'>"')
    expect(pdf.body).toContain(encodeURIComponent('/docs/assets/real.png'))
    expect(pdf.body).not.toContain(encodeURIComponent('/docs/assets/ignored.png'))
  })
})
