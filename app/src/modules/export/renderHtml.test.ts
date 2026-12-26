// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { renderHtml } from './renderHtml'
import { normalizeHtml } from './normalizeHtml'
import { setLocale, resetLocaleForTests } from '../../i18n'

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

describe('GFM alert export', () => {
  beforeAll(() => setLocale('en'))
  afterAll(() => resetLocaleForTests())
  it('NOTE alert emits the correct wrapper and title', () => {
    const r = renderHtml('> [!NOTE]\n> body text\n')
    expect(r.body).toBe(
      '<div class="markdown-alert markdown-alert-note">\n' +
        '<p class="markdown-alert-title">Note</p>\n' +
        '<p>body text</p>\n' +
        '</div>\n',
    )
  })

  it('TIP alert', () => {
    const r = renderHtml('> [!TIP]\n> tip content\n')
    expect(r.body).toContain('markdown-alert-tip')
    expect(r.body).toContain('<p class="markdown-alert-title">Tip</p>')
  })

  it('IMPORTANT alert', () => {
    const r = renderHtml('> [!IMPORTANT]\n> pay attention\n')
    expect(r.body).toContain('markdown-alert-important')
    expect(r.body).toContain('<p class="markdown-alert-title">Important</p>')
  })

  it('WARNING alert', () => {
    const r = renderHtml('> [!WARNING]\n> watch out\n')
    expect(r.body).toContain('markdown-alert-warning')
    expect(r.body).toContain('<p class="markdown-alert-title">Warning</p>')
  })

  it('CAUTION alert', () => {
    const r = renderHtml('> [!CAUTION]\n> be careful\n')
    expect(r.body).toContain('markdown-alert-caution')
    expect(r.body).toContain('<p class="markdown-alert-title">Caution</p>')
  })

  it('case-insensitive marker recognition', () => {
    const r = renderHtml('> [!warning]\n> lowercase\n')
    expect(r.body).toContain('markdown-alert-warning')
    expect(r.body).not.toContain('<blockquote>')
  })

  it('alert body supports inline formatting', () => {
    const r = renderHtml('> [!IMPORTANT]\n> **bold** and _italic_\n')
    expect(r.body).toContain('markdown-alert-important')
    expect(r.body).toContain('<strong>bold</strong>')
    expect(r.body).toContain('<em>italic</em>')
  })

  it('non-alert blockquote still uses blockquote tag', () => {
    const r = renderHtml('> plain blockquote\n')
    expect(r.body).toBe('<blockquote>\n<p>plain blockquote</p>\n</blockquote>\n')
    expect(r.body).not.toContain('markdown-alert')
  })

  it('non-standard marker [!INFO] renders as plain blockquote', () => {
    const r = renderHtml('> [!INFO]\n> body\n')
    expect(r.body).not.toContain('markdown-alert')
    expect(r.body).toContain('<blockquote>')
  })

  it('nested blockquote with [!NOTE] is not treated as an alert', () => {
    // Outer blockquote is plain; inner starts with [!NOTE] but nesting
    // disqualifies it.
    const r = renderHtml('> outer\n> > [!NOTE]\n> > inner\n')
    expect(r.body).not.toContain('markdown-alert')
    expect(r.body).toContain('<blockquote>')
  })
})

describe('footnote export', () => {
  it('inline ref renders as superscript link', () => {
    const r = renderHtml('Text[^1] here.\n\n[^1]: The note.\n')
    expect(r.body).toContain('<sup class="footnote-ref"><a href="#fn-1" id="fnref-1">1</a></sup>')
  })

  it('definition renders in a footnotes section at end', () => {
    const r = renderHtml('Text[^1] here.\n\n[^1]: The note.\n')
    expect(r.body).toContain('<section class="footnotes">')
    expect(r.body).toContain('<li id="fn-1">')
    expect(r.body).toContain('The note.')
    expect(r.body).toContain('<a href="#fnref-1" class="footnote-backref">↩</a>')
  })

  it('numbering follows first-occurrence order of refs, not definition order', () => {
    // [^b] appears first in body text, so it gets number 1
    const r = renderHtml('First[^b] then[^a].\n\n[^a]: Alpha.\n[^b]: Beta.\n')
    expect(r.body).toContain('<a href="#fn-b" id="fnref-b">1</a>')
    expect(r.body).toContain('<a href="#fn-a" id="fnref-a">2</a>')
    // Beta is ref 1, so it comes first in the footnote list
    const betaPos = r.body.indexOf('Beta.')
    const alphaPos = r.body.indexOf('Alpha.')
    expect(betaPos).toBeLessThan(alphaPos)
  })

  it('keeps one number and a unique return target per occurrence of a shared footnote', () => {
    const { body } = renderHtml(
      'First[^x] and another note[^x-2].\n\nAgain[^X].\n\n[^x]: Content.\n[^x-2]: Other.\n',
    )
    const doc = new DOMParser().parseFromString(body, 'text/html')
    const refs = [...doc.querySelectorAll('.footnote-ref a[href="#fn-x"]')]
    expect(refs.map((ref) => ref.textContent)).toEqual(['1', '1'])
    expect(refs[0].id).toBe('fnref-x')
    expect(new Set(refs.map((ref) => ref.id)).size).toBe(2)
    expect(doc.querySelectorAll('[id="fn-x"]')).toHaveLength(1)
    const back = [...doc.querySelectorAll('#fn-x .footnote-backref')]
    expect(back.map((link) => link.getAttribute('href'))).toEqual(refs.map((ref) => '#' + ref.id))
    expect(back.map((link) => link.textContent)).toEqual(['↩1', '↩2'])
    for (const link of doc.querySelectorAll('.footnote-backref')) {
      const id = link.getAttribute('href')!.slice(1)
      expect(doc.querySelectorAll(`[id="${id}"]`)).toHaveLength(1)
    }
    expect(doc.querySelector('#fn-x-2 .footnote-backref')?.textContent).toBe('↩')
  })

  it.each(['First[^a] then[^b]', 'First[^b] then[^a]'])(
    'links back to references inside other footnotes in either number order: %s',
    (text) => {
      const { body } = renderHtml(text + '\n\n[^a]: Note A.\n\n[^b]: See [^A].\n')
      const doc = new DOMParser().parseFromString(body, 'text/html')
      const refs = [...doc.querySelectorAll('.footnote-ref a[href="#fn-a"]')]
      expect(refs).toHaveLength(2)
      expect(refs[1].closest('li')?.id).toBe('fn-b')
      expect(refs[1].textContent).toBe(refs[0].textContent)
      const returns = [...doc.querySelectorAll('#fn-a .footnote-backref')]
      expect(returns.map((el) => el.getAttribute('href'))).toEqual(refs.map((ref) => '#' + ref.id))
      expect(returns.map((el) => el.textContent)).toEqual(['↩1', '↩2'])
    },
  )

  it('definition written before ref still gets the right number', () => {
    // Definition first, ref second — number is 1 because it's the only ref
    const r = renderHtml('[^note]: Content.\n\nSee footnote[^note].\n')
    expect(r.body).toContain('<a href="#fn-note" id="fnref-note">1</a>')
    expect(r.body).toContain('<li id="fn-note">')
  })

  it('undefined ref renders as plain text', () => {
    const r = renderHtml('Text[^missing] here.\n')
    // No definition → plain text, no footnote-ref superscript
    expect(r.body).toContain('[^missing]')
    expect(r.body).not.toContain('<sup class="footnote-ref">')
    expect(r.body).not.toContain('<section class="footnotes">')
  })

  it('definition with no corresponding ref is omitted from the section', () => {
    const r = renderHtml('No refs here.\n\n[^unused]: This is unused.\n')
    // No refs → no section
    expect(r.body).not.toContain('<section class="footnotes">')
  })

  it('inline formatting inside definition body is rendered', () => {
    const r = renderHtml('Text[^1].\n\n[^1]: With **bold** and `code`.\n')
    expect(r.body).toContain('<strong>bold</strong>')
    expect(r.body).toContain('<code>code</code>')
  })

  it('multiple footnotes produce ordered list with correct ids', () => {
    const r = renderHtml('A[^a] B[^b] C[^c].\n\n[^a]: First.\n[^b]: Second.\n[^c]: Third.\n')
    const aIdx = r.body.indexOf('id="fn-a"')
    const bIdx = r.body.indexOf('id="fn-b"')
    const cIdx = r.body.indexOf('id="fn-c"')
    expect(aIdx).toBeLessThan(bIdx)
    expect(bIdx).toBeLessThan(cIdx)
  })

  it('case-insensitive id matching: [^Note] and [^note] are the same ref', () => {
    const r = renderHtml('[^Note] and [^note].\n\n[^note]: Content.\n')
    // Both should link to fn-note (normalized)
    expect(r.body).toContain('<a href="#fn-note"')
    // Only one definition in the footnote section
    const matches = [...r.body.matchAll(/id="fn-note"/g)]
    expect(matches.length).toBe(1)
  })
})

describe('highlight, superscript and subscript export (ADR 0012 §2.2)', () => {
  it('==文字== renders as <mark>', () => {
    expect(renderHtml('==文字==\n').body).toBe('<p><mark>文字</mark></p>\n')
  })

  it('X^2^ renders as <sup> and H~2~O as <sub>', () => {
    expect(renderHtml('X^2^\n').body).toBe('<p>X<sup>2</sup></p>\n')
    expect(renderHtml('H~2~O\n').body).toBe('<p>H<sub>2</sub>O</p>\n')
  })

  it('two highlights on one line both render', () => {
    expect(renderHtml('==a== ==b==\n').body).toBe('<p><mark>a</mark> <mark>b</mark></p>\n')
  })

  it('nests with strong emphasis and links', () => {
    expect(renderHtml('**==x==**\n').body).toBe('<p><strong><mark>x</mark></strong></p>\n')
    expect(renderHtml('[==a==](u)\n').body).toBe('<p><a href="u"><mark>a</mark></a></p>\n')
    expect(renderHtml('==**x**==\n').body).toBe('<p><mark><strong>x</strong></mark></p>\n')
  })

  it('strikethrough is unchanged', () => {
    expect(renderHtml('~~s~~\n').body).toBe('<p><del>s</del></p>\n')
    expect(renderHtml('~~a~~ ~b~\n').body).toBe('<p><del>a</del> <sub>b</sub></p>\n')
  })

  it('is not interpreted inside code', () => {
    expect(renderHtml('`==x==`\n').body).toBe('<p><code>==x==</code></p>\n')
    expect(renderHtml('```\n==x==\n```\n').body).toBe('<pre><code>==x==\n</code></pre>\n')
  })

  it('stays literal when the delimiters do not qualify', () => {
    expect(renderHtml('a == b == c\n').body).toBe('<p>a == b == c</p>\n')
    expect(renderHtml('x^2 y^\n').body).toBe('<p>x^2 y^</p>\n')
    expect(renderHtml('\\==x==\n').body).toBe('<p>==x==</p>\n')
  })
})

describe('emoji shortcode export (ADR 0012 §2.2)', () => {
  const names = new Map([
    ['smile', '😄'],
    ['+1', '👍'],
    ['warning', '⚠️'],
  ])
  const body = (source: string, opts: Parameters<typeof renderHtml>[1] = {}) =>
    renderHtml(source, { emojiNames: names, ...opts }).body

  it('known names become the emoji character', () => {
    expect(body('a :smile: b\n')).toBe('<p>a 😄 b</p>\n')
    expect(body(':+1: :warning:\n')).toBe('<p>👍 ⚠️</p>\n')
  })

  it('an empty table entry does not delete the shortcode', () => {
    expect(renderHtml(':smile:\n', { emojiNames: new Map([['smile', '']]) }).body).toBe(
      '<p>:smile:</p>\n',
    )
  })

  it('unknown names stay as written, without markup', () => {
    expect(body('a :nope: b\n')).toBe('<p>a :nope: b</p>\n')
    // Name table absent: every shortcode stays literal.
    expect(renderHtml('a :smile: b\n').body).toBe('<p>a :smile: b</p>\n')
    expect(renderHtml(':smile:\n', { emojiNames: null }).body).toBe('<p>:smile:</p>\n')
  })

  it('a clock time is not a shortcode', () => {
    expect(body('at 10:30:45 today\n')).toBe('<p>at 10:30:45 today</p>\n')
  })

  it('is not interpreted inside inline code or code blocks', () => {
    expect(body('`:smile:`\n')).toBe('<p><code>:smile:</code></p>\n')
    expect(body('```\n:smile:\n```\n')).toBe('<pre><code>:smile:\n</code></pre>\n')
    expect(body('    :smile:\n')).toBe('<pre><code>:smile:\n</code></pre>\n')
  })

  it('nests inside emphasis, links, headings and highlight', () => {
    expect(body('**:smile:**\n')).toBe('<p><strong>😄</strong></p>\n')
    expect(body('[x :smile:](u)\n')).toBe('<p><a href="u">x 😄</a></p>\n')
    expect(body('# :smile:\n')).toBe('<h1>😄</h1>\n')
    expect(body('a ==:smile:== b\n')).toBe('<p>a <mark>😄</mark> b</p>\n')
  })

  it('table cells are rendered too', () => {
    const table = '| a | b |\n| --- | --- |\n| :smile: | :nope: |\n'
    const html = body(table)
    expect(html).toContain('<td>😄</td>')
    expect(html).toContain('<td>:nope:</td>')
  })

  it('links, URLs and image paths are left alone', () => {
    expect(body('[a](https://x.y/:smile:)\n')).toBe('<p><a href="https://x.y/:smile:">a</a></p>\n')
    expect(body('![:smile:](a.png)\n')).toBe('<p><img src="a.png" alt=":smile:" /></p>\n')
  })

  it('an escaped opening colon is not a shortcode', () => {
    expect(body('\\:smile:\n')).toBe('<p>:smile:</p>\n')
  })

  it('escapes raw HTML in the escaping context', () => {
    expect(body(':smile: <b>x</b>\n', { rawHtml: 'escape' })).toBe(
      '<p>😄 &lt;b&gt;x&lt;/b&gt;</p>\n',
    )
  })
})

describe('reference links, reference images, and raw-space image paths (ADR 0012 §2.4, R10)', () => {
  it('resolves reference links and images with definitions after refs, mixed case, and collapsed whitespace', () => {
    const md = [
      '[Full][MY  ID], [Col][], [Short], ![Alt][IMG], ![ColImg][], ![ShortImg]',
      '',
      '[my id]: https://example.com/full "Full Title"',
      '[COL]: https://example.com/col',
      '[short]: https://example.com/short',
      '[img]: assets/red.png "Red"',
      '[colimg]: <assets/my image.png>',
      '[SHORTIMG]: assets/other.webp',
    ].join('\n')
    const html = renderHtml(md).body
    expect(html).toContain('<a href="https://example.com/full" title="Full Title">Full</a>')
    expect(html).toContain('<a href="https://example.com/col">Col</a>')
    expect(html).toContain('<a href="https://example.com/short">Short</a>')
    expect(html).toContain('<img src="assets/red.png" alt="Alt" title="Red" />')
    expect(html).toContain('<img src="assets/my%20image.png" alt="ColImg" />')
    expect(html).toContain('<img src="assets/other.webp" alt="ShortImg" />')
  })

  it('renders undefined reference links and images as plain text', () => {
    const html = renderHtml('[text][missing] [lonely] ![alt][noimg]\n').body
    expect(html).toBe('<p>[text][missing] [lonely] ![alt][noimg]</p>\n')
  })

  it('encodes spaces as %20 for unbracketed raw-space image paths (R10I-06)', () => {
    expect(renderHtml('![raw](assets/my image.png)\n').body).toBe(
      '<p><img src="assets/my%20image.png" alt="raw" /></p>\n',
    )
    expect(renderHtml('![pic](assets/photo (1).JPG)\n').body).toBe(
      '<p><img src="assets/photo%20(1).JPG" alt="pic" /></p>\n',
    )
  })

  it('does not apply raw-space path rule to links, quoted paths, or non-image extensions', () => {
    expect(renderHtml('[link](assets/my image.png)\n').body).toBe(
      '<p>[link](assets/my image.png)</p>\n',
    )
    expect(renderHtml('![alt](assets/my image.png "title")\n').body).toBe(
      '<p>![alt](assets/my image.png "title")</p>\n',
    )
    expect(renderHtml('![alt](assets/my doc.txt)\n').body).toBe(
      '<p>![alt](assets/my doc.txt)</p>\n',
    )
  })

  it('does not confuse empty inline image ![]() with a reference definition', () => {
    const html = renderHtml('![alt]()\n\n[alt]: assets/red.png\n').body
    expect(html).toBe('<p><img src="" alt="alt" /></p>\n')
  })
})

describe('WikiLink HTML export (ADR 0017 §2.1, Issue #177)', () => {
  it('renders resolved cross-doc WikiLinks as clean <a> tags and unresolved as <span> without raw [[...]]', () => {
    const src = 'See [[Guide#Setup|Install Guide]] and [[Missing Note]].\n'
    const resolved = renderHtml(src, {
      resolveWikiLink: (parsed) =>
        parsed.target === 'Guide'
          ? { href: 'docs/Guide.html#setup', label: parsed.displayText }
          : { href: null, label: parsed.displayText },
    }).body
    expect(resolved).toBe(
      '<p>See <a class="wb-wikilink" href="docs/Guide.html#setup">Install Guide</a> and <span class="wb-wikilink-unresolved">Missing Note</span>.</p>\n',
    )
    expect(resolved).not.toContain('[[')
  })

  it('renders same-file [[#Heading]] as in-page anchor and adds matching id to headings', () => {
    const src = '# 架构 设计\n\nJump to [[#架构 设计|概览]].\n'
    const html = renderHtml(src).body
    expect(html).toContain('<h1 id="架构-设计">架构 设计</h1>')
    expect(html).toContain(
      '<a class="wb-wikilink" href="#%E6%9E%B6%E6%9E%84-%E8%AE%BE%E8%AE%A1">概览</a>',
    )
  })

  it('escapes HTML special characters and rejects dangerous javascript: hrefs in WikiLinks', () => {
    const xss = renderHtml('[[<img src=x onerror=alert(1)>]]\n').body
    expect(xss).toBe(
      '<p><span class="wb-wikilink-unresolved">&lt;img src=x onerror=alert(1)&gt;</span></p>\n',
    )

    const badHref = renderHtml('[[Evil|Click]]\n', {
      resolveWikiLink: () => ({ href: 'javascript:alert(1)', label: 'Click' }),
    }).body
    expect(badHref).toBe('<p><span class="wb-wikilink-unresolved">Click</span></p>\n')

    const protoRel = renderHtml('[[Evil|ProtoRel]]\n', {
      resolveWikiLink: () => ({ href: '//evil.example/x.html', label: 'ProtoRel' }),
    }).body
    expect(protoRel).toBe('<p><span class="wb-wikilink-unresolved">ProtoRel</span></p>\n')
  })
})

describe('Real tab first-line indent export & IndentedCode disambiguation (ADR 0012 §2.5, Issue #191)', () => {
  it('renders leading \\t prose and blockquote paragraphs as <p class="wb-indent"> instead of code blocks', () => {
    expect(renderHtml('\t中文首行缩进段落\n').body).toBe(
      '<p class="wb-indent">中文首行缩进段落</p>\n',
    )
    expect(renderHtml('\t**粗体**与`行内代码`\n').body).toBe(
      '<p class="wb-indent"><strong>粗体</strong>与<code>行内代码</code></p>\n',
    )
    expect(renderHtml('\t\t双倍缩进段落\n').body).toBe(
      '<p class="wb-indent" style="text-indent: 4em">双倍缩进段落</p>\n',
    )
    expect(renderHtml('> \t引用块内首行缩进\n').body).toBe(
      '<blockquote>\n<p class="wb-indent">引用块内首行缩进</p>\n</blockquote>\n',
    )
    expect(renderHtml('> [!NOTE]\n> \t提示块内缩进\n').body).toContain(
      '<p class="wb-indent">提示块内缩进</p>',
    )
  })

  it('exports imported paragraph indents just like real tabs without altering other text (#233)', () => {
    for (const text of ['中文', '**English**']) {
      for (const tabs of ['\t', '\t\t']) {
        expect(renderHtml('\u200b' + tabs + text).body).toBe(renderHtml(tabs + text).body)
      }
    }
    for (const text of ['\u200b正文', '句中\u200b\t空白', '左\t右']) {
      expect(renderHtml(text).body).toBe('<p>' + text + '</p>\n')
    }
    expect(renderHtml('~~~\n\u200b\tcode\n~~~').body).toBe(
      '<pre><code>\u200b\tcode\n</code></pre>\n',
    )
  })

  it('preserves 4-space indented code blocks and list-item continuation paragraphs', () => {
    expect(renderHtml('    const a = 1\n    const b = 2\n').body).toBe(
      '<pre><code>const a = 1\nconst b = 2\n</code></pre>\n',
    )
    expect(renderHtml('    first\n\tsecond\n').body).toBe(
      '<pre><code>first\nsecond\n</code></pre>\n',
    )
    const listHtml = renderHtml('  - foo\n\n\tbar\n').body
    expect(listHtml).toContain('<p>foo</p>')
    expect(listHtml).toContain('<p>bar</p>')
    expect(listHtml).not.toContain('wb-indent')
    expect(renderHtml('普通无缩进段落\n').body).toBe('<p>普通无缩进段落</p>\n')
  })
})
