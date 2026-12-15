// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import {
  sanitizeEditorStyle,
  sanitizeExportStyle,
  sanitizeForAppDom,
  sanitizeForEditorHtml,
  sanitizeForHtmlExport,
} from './sanitize'
import { htmlExportSanitizer } from './exportRun'
import { runPipeline, type ExportDeps } from './pipeline'

describe('sanitizeForAppDom', () => {
  it('strips script tags', () => {
    expect(sanitizeForAppDom('<p>a</p><script>alert(1)</script>')).not.toContain('script')
  })
  it('strips on* handlers', () => {
    const out = sanitizeForAppDom('<img src="x" onerror="alert(1)">')
    expect(out).not.toContain('onerror')
    expect(out).not.toContain('alert')
  })
  it('strips svg scripts', () => {
    const out = sanitizeForAppDom('<svg><script>alert(1)</script><rect/></svg>')
    expect(out).not.toContain('script')
    expect(out).toContain('rect')
  })
  it('strips javascript: urls', () => {
    const out = sanitizeForAppDom('<a href="javascript:alert(1)">x</a>')
    expect(out).not.toContain('javascript:')
  })
  it('strips meta refresh and iframes', () => {
    expect(sanitizeForAppDom('<meta http-equiv="refresh" content="0;url=x">')).not.toContain('meta')
    expect(sanitizeForAppDom('<iframe src="https://evil"></iframe>')).not.toContain('iframe')
    expect(sanitizeForAppDom('<object data="x"></object><embed src="x">')).not.toMatch(
      /object|embed/,
    )
  })
  it('strips data: urls except images', () => {
    expect(
      sanitizeForAppDom('<a href="data:text/html,<script>alert(1)</script>">x</a>'),
    ).not.toContain('data:text')
    const img = sanitizeForAppDom('<img src="data:image/png;base64,AAAA">')
    expect(img).toContain('data:image/png;base64,AAAA')
  })
  it('keeps disabled checkboxes, strips other inputs', () => {
    const keep = sanitizeForAppDom('<input type="checkbox" disabled="" checked="">')
    expect(keep).toContain('checkbox')
    expect(sanitizeForAppDom('<input type="text" value="x">')).not.toContain('input')
    expect(sanitizeForAppDom('<input type="checkbox">')).not.toContain('input')
  })
  it('keeps ordinary export markup', () => {
    const html =
      '<h1>Title</h1><p>text <strong>bold</strong> <em>em</em> <code>code</code></p>' +
      '<table><thead><tr><th style="text-align: center">h</th></tr></thead><tbody><tr><td>c</td></tr></tbody></table>' +
      '<pre><code class="language-js"><span class="tok-keyword">const</span></code></pre>' +
      '<ul><li><input type="checkbox" disabled="" /> task</li></ul>'
    const out = sanitizeForAppDom(html)
    expect(out).toContain('<h1>Title</h1>')
    expect(out).toContain('tok-keyword')
    expect(out).toContain('text-align: center')
    expect(out).toContain('checkbox')
  })
  it('keeps KaTeX-shaped MathML/span markup', () => {
    const html =
      '<span class="katex"><span class="katex-mathml"><math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><mrow><mi>x</mi><mo>+</mo><mn>1</mn></mrow></semantics></math></span>' +
      '<span class="katex-html" aria-hidden="true"><span class="base"><span class="strut" style="height:0.5em"></span><span class="mord">x</span></span></span></span>'
    const out = sanitizeForAppDom(html)
    expect(out).toContain('<math')
    expect(out).toContain('<mrow>')
    expect(out).toContain('strut')
    expect(out).toContain('style=')
  })
  it('keeps Mermaid-shaped SVG', () => {
    const html =
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40" class="flowchart" role="graphics-document document">' +
      '<g class="nodes"><g class="node"><rect x="1" y="1" width="10" height="10" rx="2"></rect><text x="2" y="8">A</text></g></g>' +
      '<style>.node{fill:#fff}</style></svg>'
    const out = sanitizeForAppDom(html)
    expect(out).toContain('<svg')
    expect(out).toContain('<rect')
    expect(out).toContain('>A</text>')
    // style inside mermaid svg is stripped (we forbid style tags; diagram
    // styling is inline attributes in mermaid output)
  })
})

describe('pipeline-specific preservation', () => {
  it('keeps mermaid placeholder pres with class', () => {
    const out = sanitizeForAppDom('<pre class="mermaid">graph TD; A--&gt;B</pre>')
    expect(out).toContain('class="mermaid"')
    expect(out).toContain('graph TD')
  })
  it('keeps wbimg: image URLs (PDF-mode local images)', () => {
    const out = sanitizeForAppDom('<img src="wbimg://localhost/%2Ftmp%2Fx.png">')
    expect(out).toContain('wbimg://')
  })
  it('keeps data:image but strips style elements from documents', () => {
    expect(sanitizeForAppDom('<style>body{}</style><p>x</p>')).not.toContain('<style>')
  })
})

describe('sanitizeForHtmlExport (A6 default HTML export)', () => {
  it('strips scripts, event handlers, javascript: links, iframe/object/embed, and non-image data URLs', () => {
    const dirty =
      '<p>safe</p>' +
      '<script>document.title="HACKED"</script>' +
      '<img src="x" onerror="document.title=\'HACKED\'">' +
      '<a href="javascript:alert(1)" onclick="alert(2)">bad link</a>' +
      '<a href="data:text/html,<script>alert(3)</script>">bad data</a>' +
      '<iframe src="https://evil.example"></iframe>' +
      '<object data="evil.swf"></object>' +
      '<embed src="evil.swf">' +
      '<svg><script>alert(4)</script><rect width="10" height="10"/></svg>'
    const out = sanitizeForHtmlExport(dirty)
    expect(out).toContain('<p>safe</p>')
    expect(out).not.toMatch(/<script/i)
    expect(out).not.toMatch(/onerror|onclick/i)
    expect(out).not.toMatch(/javascript:/i)
    expect(out).not.toContain('data:text/html')
    expect(out).not.toMatch(/<iframe|<object|<embed/i)
    expect(out).toContain('<rect')
  })

  it('preserves common benign HTML (tables, details/summary, img dimensions, data:image, media)', () => {
    const benign =
      '<details open><summary>More info</summary><p>Hidden body</p></details>' +
      '<table><thead><tr><th colspan="2">H</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>' +
      '<img src="assets/red.png" width="240" height="120" alt="red">' +
      '<img src="data:image/png;base64,AQID" width="32" height="32">' +
      '<audio controls src="clip.mp3"></audio>' +
      '<video controls width="320" src="demo.mp4"></video>'
    const out = sanitizeForHtmlExport(benign)
    expect(out).toContain('<details open')
    expect(out).toContain('<summary>More info</summary>')
    expect(out).toContain('colspan="2"')
    expect(out).toContain('width="240"')
    expect(out).toContain('height="120"')
    expect(out).toContain('src="assets/red.png"')
    expect(out).toContain('src="data:image/png;base64,AQID"')
    expect(out).toContain('<audio')
    expect(out).toContain('<video')
  })

  it('htmlExportSanitizer toggles sanitization off when export.keepRawHtml is enabled', async () => {
    const src =
      '<img src=x onerror="document.title=\'HACKED\'">\n\n<script>document.title="HACKED"</script>\n'
    const baseDeps: ExportDeps = {
      highlight: () => null,
      renderMath: (tex) => tex,
      docPath: '/docs/a.md',
      localImageUrl: () => null,
      readLocalImage: async () => null,
      renderMermaid: async () => ({ ok: false }),
    }

    const sanitized = await runPipeline(src, 'html', {
      ...baseDeps,
      sanitizeBody: htmlExportSanitizer(false),
    })
    expect(sanitized.body).not.toContain('<script>')
    expect(sanitized.body).not.toContain('onerror')

    const raw = await runPipeline(src, 'html', {
      ...baseDeps,
      sanitizeBody: htmlExportSanitizer(true),
    })
    expect(raw.body).toContain('<script>document.title="HACKED"</script>')
    expect(raw.body).toContain('onerror=')
  })

  it('preserves Markdown file: image URLs in default HTML export while stripping javascript: and non-img file: links', async () => {
    const src =
      '![x](file:///tmp/pic.png)\n\n[bad](javascript:alert(1))\n\n[local](file:///etc/passwd)\n'
    const baseDeps: ExportDeps = {
      highlight: () => null,
      renderMath: (tex) => tex,
      docPath: '/docs/a.md',
      localImageUrl: () => null,
      readLocalImage: async () => null,
      renderMermaid: async () => ({ ok: false }),
    }

    const out = await runPipeline(src, 'html', {
      ...baseDeps,
      sanitizeBody: htmlExportSanitizer(false),
    })
    expect(out.body).toContain('<img src="file:///tmp/pic.png" alt="x">')
    expect(out.body).not.toMatch(/javascript:/i)
    expect(out.body).not.toContain('file:///etc/passwd')

    // Privileged app DOM sanitizer continues to reject file: images.
    expect(sanitizeForAppDom('<img src="file:///tmp/pic.png" alt="x">')).not.toContain('file:///')
  })

  it('keeps non-URL attributes starting with file: while stripping file: hrefs', () => {
    const html =
      '<h2 id="file:notes">Notes</h2>' +
      '<img src="assets/a.png" alt="file:diagram">' +
      '<a href="file:///etc/passwd">secret</a>'
    const out = sanitizeForHtmlExport(html)
    expect(out).toContain('id="file:notes"')
    expect(out).toContain('alt="file:diagram"')
    expect(out).not.toContain('file:///etc/passwd')
  })

  it('preserves matrix: links while stripping javascript: links', () => {
    const html =
      '<a href="matrix:r/room:example.org">Matrix room</a>' +
      '<a href="javascript:alert(1)">bad</a>'
    const out = sanitizeForHtmlExport(html)
    expect(out).toContain('href="matrix:r/room:example.org"')
    expect(out).not.toMatch(/javascript:/i)
  })

  it('neutralizes entity-encoded, DEL, and whitespace-obfuscated javascript: links in HTML export', () => {
    const dirty =
      '<a href="java&#x73;cript:alert(1)">e1</a>' +
      '<a href="&#106;avascript:alert(1)">e2</a>' +
      '<a href="  JaVa\t\nScRiPt:alert(1)">e3</a>' +
      '<a href="java\u007fscript:alert(1)">e4</a>' +
      '<kbd>Ctrl</kbd><sup><strong>bold</strong></sup><br>'
    const out = sanitizeForHtmlExport(dirty)
    expect(out).not.toMatch(/javascript:/i)
    expect(out).not.toContain('alert(1)')
    expect(out).toContain('<kbd>Ctrl</kbd>')
    expect(out).toContain('<sup><strong>bold</strong></sup>')
    expect(out).toContain('<br>')
    expect(sanitizeForAppDom('<a href="java\u007fscript:alert(1)">e5</a>')).not.toContain(
      'alert(1)',
    )
  })

  it('strips document <style> tags and dangerous inline styles while preserving KaTeX, benign styles, and Mermaid SVG <style> (ADR 0006 §2.3 / Issue #87)', async () => {
    // sanitizeExportStyle strips layout-hijacking / hiding / url() declarations
    // while keeping harmless authoring and KaTeX layout properties.
    expect(
      sanitizeExportStyle(
        'color: #a65a2e; position: fixed; z-index: 9999; display: none; visibility: hidden; background-image: url(https://evil/x.png); height: 0.9474em; top: -3.113em; vertical-align: -0.0833em',
      ),
    ).toBe('color: #a65a2e; height: 0.9474em; top: -3.113em; vertical-align: -0.0833em')
    expect(sanitizeExportStyle('position: sticky !important; display: none !important')).toBe('')
    expect(
      sanitizeExportStyle('position: -webkit-sticky; position: -webkit-sticky !important'),
    ).toBe('')
    // Backslash CSS escapes in property names must not bypass the blocklist.
    expect(
      sanitizeExportStyle(
        'po\\73 ition: fixed; z-\\69 ndex: 9999; dis\\70 lay: none; vis\\69 bility: hidden; color: #a65a2e',
      ),
    ).toBe('color: #a65a2e')
    expect(sanitizeExportStyle('po/**/sition: fixed; color: green; margin-right: 0.05em')).toBe(
      'color: green; margin-right: 0.05em',
    )
    expect(sanitizeExportStyle('--custom-accent: #a65a2e; position: relative; width: 50%')).toBe(
      '--custom-accent: #a65a2e; position: relative; width: 50%',
    )
    expect(
      sanitizeForHtmlExport(
        '<span style="po\\73 ition: fixed; z-\\69 ndex: 9999; dis\\70 lay: none; position: -webkit-sticky">safe</span>',
      ),
    ).toBe('<span>safe</span>')

    // Document <style> is stripped, benign inline styles survive, and spoofing
    // class="katex" cannot bypass inline style filtering.
    const dirty =
      '<style>body{display:none}</style>' +
      '<p>visible</p>' +
      '<span style="color: #a65a2e; position: fixed; z-index: 9999">safe</span>' +
      '<div class="katex"><span style="position: fixed; z-index: 9999; height: 1em">math</span></div>'
    const out = sanitizeForHtmlExport(dirty)
    expect(out).not.toMatch(/<style/i)
    expect(out).not.toContain('display:none')
    expect(out).toContain('<p>visible</p>')
    expect(out).toContain('color: #a65a2e')
    expect(out).not.toMatch(/position\s*:\s*fixed/i)
    expect(out).not.toMatch(/z-index/i)
    expect(out).toContain('height: 1em')

    // Full pipeline: document <style> is stripped BEFORE trusted Mermaid SVG
    // (which carries its own <style>) is spliced in, so Mermaid keeps styling.
    const md = '<style>body{display:none}</style>\n\n```mermaid\ngraph TD; A-->B\n```\n'
    const baseDeps: ExportDeps = {
      highlight: () => null,
      renderMath: (tex) => tex,
      docPath: '/docs/a.md',
      localImageUrl: () => null,
      readLocalImage: async () => null,
      renderMermaid: async () => ({
        ok: true,
        svg: '<svg class="mermaid"><style>.node{fill:#fff}</style><rect/></svg>',
      }),
    }
    const exported = await runPipeline(md, 'html', {
      ...baseDeps,
      sanitizeBody: htmlExportSanitizer(false),
    })
    expect(exported.body).not.toContain('body{display:none}')
    expect(exported.body).toContain('<svg class="mermaid"><style>.node{fill:#fff}</style>')

    // export.keepRawHtml=true still passes raw <style> through untouched.
    const raw = await runPipeline(md, 'html', {
      ...baseDeps,
      sanitizeBody: htmlExportSanitizer(true),
    })
    expect(raw.body).toContain('<style>body{display:none}</style>')
  })
})

describe('sanitizeForEditorHtml (ADR 0013 §2.1–§2.2)', () => {
  it('allows ADR 0013 inline tags in inline mode and strips block/disallowed tags', () => {
    const inline =
      '<kbd>Ctrl</kbd>+<kbd>C</kbd> H<sub>2</sub>O X<sup>2</sup> <mark>hi</mark> ' +
      '<span style="color: red">s</span> <b>b</b> <strong>st</strong> <i>i</i> <em>em</em> ' +
      '<u>u</u> <s>s</s> <del>d</del> <ins>in</ins> <small>sm</small> <abbr title="Hyper">HTML</abbr> ' +
      '<code>c</code> <q>q</q> <cite>ci</cite> <var>x</var> <samp>out</samp> <br><wbr>' +
      '<a href="https://example.com" title="Ex">link</a>'
    const out = sanitizeForEditorHtml(inline, { mode: 'inline' })
    for (const tag of [
      '<kbd>',
      '<sub>',
      '<sup>',
      '<mark>',
      '<span',
      '<b>',
      '<strong>',
      '<i>',
      '<em>',
      '<u>',
      '<s>',
      '<del>',
      '<ins>',
      '<small>',
      '<abbr',
      '<code>',
      '<q>',
      '<cite>',
      '<var>',
      '<samp>',
      '<br>',
      '<wbr>',
      '<a ',
    ]) {
      expect(out).toContain(tag)
    }
    // Block tags and media/active tags are excluded in inline mode.
    const blocked = sanitizeForEditorHtml(
      '<div>d</div><details><summary>s</summary></details><video src="a.mp4"></video><audio src="a.mp3"></audio>',
      { mode: 'inline' },
    )
    expect(blocked).not.toMatch(/<(?:div|details|summary|video|audio)\b/i)
  })

  it('allows ADR 0013 block tags in default all mode while still stripping video/audio/iframe/svg/style/script', () => {
    const html =
      '<details open><summary>More</summary><p align="center">Body</p></details>' +
      '<table><tr><th colspan="2" rowspan="1">H</th></tr></table>' +
      '<video src="a.mp4"></video><audio src="a.mp3"></audio><iframe src="https://evil"></iframe>' +
      '<svg onload="alert(1)"><rect/></svg><style>body{display:none}</style><script>alert(1)</script>'
    const out = sanitizeForEditorHtml(html)
    expect(out).toContain('<details open="">')
    expect(out).toContain('<summary>More</summary>')
    expect(out).toContain('colspan="2"')
    expect(out).not.toMatch(/<(?:video|audio|iframe|svg|rect|style|script)\b/i)
    expect(out).not.toContain('alert(1)')
    expect(out).not.toContain('display:none')
  })

  it('strips disallowed attributes (id, class, data-*, aria-*, on*)', () => {
    const out = sanitizeForEditorHtml(
      '<span id="x" class="evil" data-foo="bar" aria-label="a" onclick="alert(1)" title="ok">hi</span>',
      { mode: 'inline' },
    )
    expect(out).toBe('<span title="ok">hi</span>')
  })

  it('filters style to the 10 allowed CSS properties and blocks position/z-index/transform/url/escapes', () => {
    expect(
      sanitizeEditorStyle(
        'color: red; position: fixed; top: 0; z-index: 9999; transform: scale(5); font-weight: 700',
      ),
    ).toBe('color: red; font-weight: 700')
    expect(sanitizeEditorStyle('background-color: url(https://evil.example/a.png)')).toBe('')
    expect(
      sanitizeEditorStyle("background-color: transparent url('https://evil.example/pixel.gif')"),
    ).toBe('')
    expect(sanitizeEditorStyle('background-color: #fff3b0')).toBe('background-color: #fff3b0')
    expect(sanitizeEditorStyle('background-color: u/**/rl(https://evil.example/a.png)')).toBe('')
    expect(sanitizeEditorStyle('background-color: \\75rl(https://evil.example/a.png)')).toBe('')
    expect(sanitizeEditorStyle('po/**/sition: fixed; width: 50%; max-width: 300px')).toBe(
      'width: 50%; max-width: 300px',
    )
    expect(sanitizeEditorStyle('color: red; background-color: expression(alert(1))')).toBe(
      'color: red',
    )

    // Empty filtered style removes the attribute completely.
    const out = sanitizeForEditorHtml('<span style="position:fixed;z-index:999">hi</span>', {
      mode: 'inline',
    })
    expect(out).toBe('<span>hi</span>')
  })

  it('neutralizes all ADR 0013 §2.2 malicious XSS vectors', () => {
    const attacks = [
      '<script>alert(1)</script>',
      '<SCRIPT>alert(1)</SCRIPT>',
      '<span><script>alert(1)</script>safe</span>',
      '<img src="x" onerror="alert(1)">',
      '<img src="https://example.com/a.png" onload="alert(1)">',
      '<a href="javascript:alert(1)">js1</a>',
      '<a href="JaVaScRiPt:alert(1)">js2</a>',
      '<a href="  javascript:\t\nalert(1)">js3</a>',
      '<a href="java\u007fscript:alert(1)">js_del</a>',
      '<a href="java&#x73;cript:alert(1)">js4</a>',
      '<a href="&#106;avascript:alert(1)">js5</a>',
      '<a href="data:text/html,<script>alert(1)</script>">data</a>',
      '<a href="vbscript:msgbox(1)">vbs</a>',
      '<a href="file:///etc/passwd">file</a>',
      '<svg onload="alert(1)"><script>alert(1)</script></svg>',
      '<style>body{display:none}</style>',
      '<span style="position:fixed;inset:0">cover</span>',
    ]
    for (const input of attacks) {
      const out = sanitizeForEditorHtml(input, { mode: 'inline' })
      expect(out).not.toMatch(/<script|<svg|<style/i)
      expect(out).not.toMatch(/\bon[a-z]+\s*=/i)
      expect(out).not.toMatch(/javascript:|vbscript:|data:|file:/i)
      expect(out).not.toMatch(/position\s*:/i)
    }
  })

  it('enforces <img src> resolution and blocks http: and raw smuggled wbimg: URLs', () => {
    // Without resolveImgSrc: only https:// survives.
    expect(
      sanitizeForEditorHtml('<img src="https://example.com/my img.png" width="48">', {
        mode: 'inline',
      }),
    ).toBe('<img src="https://example.com/my%20img.png" width="48">')
    expect(
      sanitizeForEditorHtml('<img src="http://evil.example/a.png" alt="x">', { mode: 'inline' }),
    ).toBe('<img alt="x">')
    expect(
      sanitizeForEditorHtml('<img src="wbimg://localhost/%2Fetc%2Fpasswd" alt="x">', {
        mode: 'inline',
      }),
    ).toBe('<img alt="x">')

    // With resolveImgSrc: local paths rewrite to wbimg://, unsupported schemes stripped.
    const resolveImgSrc = (raw: string) =>
      raw === 'assets/red.png' ? 'wbimg://localhost/%2Fdocs%2Fassets%2Fred.png' : null
    expect(
      sanitizeForEditorHtml('<img src="assets/red.png" width="60" alt="red">', {
        mode: 'inline',
        resolveImgSrc,
      }),
    ).toBe('<img src="wbimg://localhost/%2Fdocs%2Fassets%2Fred.png" width="60" alt="red">')
    expect(
      sanitizeForEditorHtml('<img src="wbimg://localhost/%2Fetc%2Fpasswd" alt="bad">', {
        mode: 'inline',
        resolveImgSrc,
      }),
    ).toBe('<img alt="bad">')
    // Owner decision (ADR 0013 §2.1): `<img src="file://...">` passes through
    // `resolveImgSrc` to `wbimg://` (still gated by Rust path grants), while
    // `<a href="file://...">` and unresolved `file://` images are stripped.
    expect(
      sanitizeForEditorHtml('<img src="file:///Users/me/a.png" alt="file">', {
        mode: 'inline',
        resolveImgSrc: (raw) =>
          raw === 'file:///Users/me/a.png' ? 'wbimg://localhost/%2FUsers%2Fme%2Fa.png' : null,
      }),
    ).toBe('<img src="wbimg://localhost/%2FUsers%2Fme%2Fa.png" alt="file">')
    expect(
      sanitizeForEditorHtml('<img src="file:///Users/me/a.png" alt="file">', { mode: 'inline' }),
    ).toBe('<img alt="file">')
    expect(
      sanitizeForEditorHtml('<a href="file:///etc/passwd">secret</a>', {
        mode: 'inline',
        resolveImgSrc: () => 'wbimg://localhost/%2Fetc%2Fpasswd',
      }),
    ).toBe('<a>secret</a>')
  })

  it('does not leak editor hooks into sanitizeForAppDom or sanitizeForHtmlExport', () => {
    sanitizeForEditorHtml('<span style="position:fixed">x</span>', { mode: 'inline' })
    const appOut = sanitizeForAppDom('<span class="katex" style="height:0.5em">x</span>')
    expect(appOut).toContain('class="katex"')
    expect(appOut).toContain('height:0.5em')
    const expOut = sanitizeForHtmlExport('<video controls src="a.mp4"></video>')
    expect(expOut).toContain('<video')
  })
})
