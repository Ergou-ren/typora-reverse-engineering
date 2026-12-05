// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { sanitizeForAppDom } from './sanitize'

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
