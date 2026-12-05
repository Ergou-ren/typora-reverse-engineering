import { describe, it, expect } from 'vitest'
import { renderHtml } from './renderHtml'
import { normalizeHtml } from './normalizeHtml'

describe('renderHtml — workbench extensions', () => {
  it('inline math falls back to a math span without renderMath', () => {
    const r = renderHtml('a $x^2$ b\n')
    expect(r.body).toBe('<p>a <span class="math inline">x^2</span> b</p>\n')
    expect(r.usesMath).toBe(true)
  })
  it('block math falls back to a math div', () => {
    const r = renderHtml('$$\nx^2\n$$\n')
    expect(r.body).toBe('<div class="math display">x^2</div>\n')
    expect(r.usesMath).toBe(true)
  })
  it('renderMath hook is used for inline and block math', () => {
    const r = renderHtml('a $x$ b\n\n$$\ny\n$$\n', {
      renderMath: (tex, display) => `<M${display ? 'D' : 'I'}>${tex}</M${display ? 'D' : 'I'}>`,
    })
    expect(r.body).toContain('<MI>x</MI>')
    expect(r.body).toContain('<MD>y</MD>\n')
  })
  it('$5 and $10 is not math', () => {
    const r = renderHtml('costs $5 and $10 total\n')
    expect(r.body).toBe('<p>costs $5 and $10 total</p>\n')
    expect(r.usesMath).toBe(false)
  })
  it('front matter is omitted and title extracted', () => {
    const r = renderHtml('---\ntitle: My Doc\nauthor: x\n---\n\nbody\n')
    expect(r.body).toBe('<p>body</p>\n')
    expect(r.title).toBe('My Doc')
  })
  it('title quotes are stripped', () => {
    expect(renderHtml('---\ntitle: "quoted"\n---\n\nx\n').title).toBe('quoted')
    expect(renderHtml("---\ntitle: 'single'\n---\n\nx\n").title).toBe('single')
  })
  it('no front matter ⇒ no title', () => {
    expect(renderHtml('# hi\n').title).toBeNull()
  })
  it('front matter closed with ... works', () => {
    const r = renderHtml('---\ntitle: T\n...\n\nbody\n')
    expect(r.title).toBe('T')
    expect(r.body).toBe('<p>body</p>\n')
  })
  it('mermaid fence becomes a pre.mermaid placeholder and sets the flag', () => {
    const r = renderHtml('```mermaid\ngraph TD;\n  A-->B;\n```\n')
    expect(r.body).toBe('<pre class="mermaid">graph TD;\n  A--&gt;B;\n</pre>\n')
    expect(r.usesMermaid).toBe(true)
  })
  it('non-mermaid fences are code', () => {
    const r = renderHtml('```js\n1 < 2\n```\n')
    expect(r.body).toBe('<pre><code class="language-js">1 &lt; 2\n</code></pre>\n')
    expect(r.usesMermaid).toBe(false)
  })
  it('resolveImage hook rewrites image destinations', () => {
    const r = renderHtml('![a](img/pic.png)\n', { resolveImage: (d) => 'wbimg:' + d })
    expect(r.body).toBe('<p><img src="wbimg:img/pic.png" alt="a" /></p>\n')
  })
  it('highlight hook output replaces the default pre', () => {
    const r = renderHtml('```js\ncode\n```\n', {
      highlight: (code, lang) => `<pre data-lang="${lang}">${code}</pre>`,
    })
    expect(r.body).toBe('<pre data-lang="js">code\n</pre>\n')
  })
  it('highlight hook returning null falls back to default rendering', () => {
    const r = renderHtml('```js\ncode\n```\n', { highlight: () => null })
    expect(r.body).toBe('<pre><code class="language-js">code\n</code></pre>\n')
  })
  it('raw HTML blocks pass through unescaped', () => {
    expect(renderHtml('<div class="x">\nhi & bye\n</div>\n').body).toBe(
      '<div class="x">\nhi & bye\n</div>\n',
    )
  })
  it('raw inline HTML passes through unescaped', () => {
    expect(renderHtml('a <b>x</b> c\n').body).toBe('<p>a <b>x</b> c</p>\n')
  })
  it('unresolved reference links render as literal text', () => {
    expect(renderHtml('[a *b*][missing]\n').body).toBe('<p>[a <em>b</em>][missing]</p>\n')
  })
  it('resolved reference links use the definition', () => {
    expect(renderHtml('[a][b]\n\n[b]: /url "t"\n').body).toBe(
      '<p><a href="/url" title="t">a</a></p>\n',
    )
  })
  it('reference matching is case-insensitive and whitespace-collapsed', () => {
    expect(renderHtml('[a][FOO  bar]\n\n[foo bar]: /url\n').body).toBe(
      '<p><a href="/url">a</a></p>\n',
    )
  })
})

describe('normalizeHtml', () => {
  it('equates attribute order and void forms', () => {
    expect(normalizeHtml('<input type="checkbox" disabled="">')).toBe(
      normalizeHtml('<input disabled type="checkbox" />'),
    )
  })
  it('equates entity-encoded and literal text', () => {
    expect(normalizeHtml('<p>&ouml;</p>')).toBe(normalizeHtml('<p>ö</p>'))
  })
  it('drops block-level whitespace but keeps inline spaces', () => {
    expect(normalizeHtml('<ul>\n<li>x</li>\n</ul>')).toBe(normalizeHtml('<ul><li>x</li></ul>'))
    expect(normalizeHtml('<em>a</em> <em>b</em>')).not.toBe(normalizeHtml('<em>a</em><em>b</em>'))
  })
  it('keeps whitespace inside pre', () => {
    expect(normalizeHtml('<pre><code>a\n\n</code></pre>')).not.toBe(
      normalizeHtml('<pre><code>a</code></pre>'),
    )
  })
  it('real content differences do not pass', () => {
    expect(normalizeHtml('<p>a</p>')).not.toBe(normalizeHtml('<p>b</p>'))
  })
})

describe('rawHtml option', () => {
  it('pass is the default — html passes through', () => {
    expect(renderHtml('<div>\nx\n</div>\n').body).toContain('<div>')
  })
  it('escape renders html blocks as text', () => {
    const out = renderHtml('<div>\nx\n</div>\n', { rawHtml: 'escape' }).body
    expect(out).toContain('&lt;div&gt;')
    expect(out).not.toContain('<div>')
  })
  it('escape renders inline html as text', () => {
    const out = renderHtml('a <b>c</b> d\n', { rawHtml: 'escape' }).body
    expect(out).toContain('&lt;b&gt;c&lt;/b&gt;')
    expect(out).not.toContain('<b>')
  })
})
