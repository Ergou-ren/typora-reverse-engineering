import { describe, expect, it } from 'vitest'
import { InlineTokenModel } from '../lib/inlineTokenModel'

describe('InlineTokenModel', () => {
  it('keeps strong delimiters as logical source positions while collapsing them visually', () => {
    const model = new InlineTokenModel('aa **bb** cc')

    expect(model.serializeSource()).toBe('aa **bb** cc')
    expect(model.renderCollapsed()).toBe('aa bb cc')
    expect(model.logicalPositionsForVisualOffset(3).map((position) => position.sourceOffset)).toEqual([3, 4, 5])
    expect(model.visualOffsetAt(3)).toBe(3)
    expect(model.visualOffsetAt(4)).toBe(3)
    expect(model.visualOffsetAt(5)).toBe(3)
    expect(model.visualOffsetAt(6)).toBe(4)
  })

  it('models right-arrow movement as one source stop per character, including delimiters', () => {
    const model = new InlineTokenModel('aa **bb** cc')
    let position = 0
    const stops = [position]

    for (let index = 0; index < 12; index += 1) {
      position = model.moveRight(position)
      stops.push(position)
    }

    expect(stops).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(model.positionAt(3).nextHidden).toBe(true)
    expect(model.positionAt(4).previousHidden).toBe(true)
    expect(model.positionAt(8).previousHidden).toBe(true)
  })

  it('expands only the active strong construct without changing source serialization', () => {
    const model = new InlineTokenModel('aa **bb** cc')
    const active = model.activeConstructsAt(5)

    expect(active).toHaveLength(1)
    expect(model.renderExpanded(active)).toBe('aa **bb** cc')
    expect(model.renderCollapsed()).toBe('aa bb cc')
    expect(model.serializeSource()).toBe('aa **bb** cc')
  })

  it('models link brackets and destination as hidden logical positions', () => {
    const model = new InlineTokenModel('[x](u)')

    expect(model.renderCollapsed()).toBe('x')
    expect(model.logicalPositionsForVisualOffset(0).map((position) => position.sourceOffset)).toEqual([0, 1])
    expect(model.logicalPositionsForVisualOffset(1).map((position) => position.sourceOffset)).toEqual([2, 3, 4, 5, 6])
    const active = model.activeConstructsAt(4)
    expect(model.renderExpanded(active)).toBe('[x](u)')
  })

  it('parses balanced parentheses inside inline link destinations', () => {
    const source = '[x](https://example.com/a(b))'
    const model = new InlineTokenModel(source)

    expect(model.constructs).toHaveLength(1)
    expect(model.constructs[0].type).toBe('link')
    expect(model.constructs[0].destination).toBe('https://example.com/a(b)')
    expect(model.renderCollapsed()).toBe('x')
    expect(model.serializeSource()).toBe(source)
  })

  it('rejects inline link destinations with unbalanced parentheses before a title', () => {
    const model = new InlineTokenModel('[x](a(b "tip")')

    expect(model.constructs.filter((construct) => construct.type === 'link')).toHaveLength(0)
    expect(model.serializeSource()).toBe('[x](a(b "tip")')
  })


  it('keeps delimiter ownership aligned after nested construct id ordering', () => {
    const model = new InlineTokenModel('**a *b* c**')
    const strong = model.constructs.find((construct) => construct.type === 'strong')
    const emphasis = model.constructs.find((construct) => construct.type === 'emphasis')

    expect(strong).toBeDefined()
    expect(emphasis).toBeDefined()
    expect(model.units[0].ownerConstructId).toBe(strong?.id)
    expect(model.units[10].ownerConstructId).toBe(strong?.id)
    expect(model.units[4].ownerConstructId).toBe(emphasis?.id)
    expect(model.units[6].ownerConstructId).toBe(emphasis?.id)
  })

  it('parses inline link titles while preserving their canonical source', () => {
    for (const source of [
      '[x](https://example.com "title")',
      "[x](https://example.com 'title')",
      '[x](https://example.com (title))',
    ]) {
      const model = new InlineTokenModel(source)
      expect(model.constructs).toHaveLength(1)
      expect(model.constructs[0].type).toBe('link')
      expect(model.constructs[0].destination).toBe('https://example.com')
      expect(model.constructs[0].title).toBe('title')
      expect(model.renderCollapsed()).toBe('x')
      expect(model.serializeSource()).toBe(source)
    }
  })

  it('parses escaped boundary tildes inside merged strikethrough as one construct', () => {
    for (const [source, visible] of [
      ['~~\\~ one and two~~', '~ one and two'],
      ['~~one and two\\~~~', 'one and two~'],
      ['~~one and \\~\\~\\~~~', 'one and ~~~'],
    ]) {
      const model = new InlineTokenModel(source)
      expect(model.constructs.filter((construct) => construct.type === 'strikethrough')).toHaveLength(1)
      expect(model.renderCollapsed()).toBe(visible)
      expect(model.serializeSource()).toBe(source)
    }
  })

  it('spans inline code across a soft line ending', () => {
    const model = new InlineTokenModel('`abc\ndef`')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['inlineCode'])
    expect(model.serializeSource()).toBe('`abc\ndef`')
  })

  it('models inline code backticks as hidden logical positions', () => {
    const model = new InlineTokenModel('a `bc` d')

    expect(model.renderCollapsed()).toBe('a bc d')
    expect(model.visualOffsetAt(2)).toBe(2)
    expect(model.visualOffsetAt(3)).toBe(2)
    expect(model.activeConstructsAt(3)).toHaveLength(1)
    expect(model.renderExpanded(model.activeConstructsAt(3))).toBe('a `bc` d')
  })

  it('models HTML br markers as hidden logical syntax positions', () => {
    const model = new InlineTokenModel('x<br />y')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['htmlBreak'])
    expect(model.renderCollapsed()).toBe('xy')
    expect(model.serializeSource()).toBe('x<br />y')
    expect(model.units.filter((unit) => !unit.visibleWhenCollapsed)).toHaveLength(6)
    expect(model.renderExpanded(model.activeConstructsAt(3))).toBe('x<br />y')
    const compact = new InlineTokenModel('x<br>y')
    expect(compact.constructs.map((construct) => construct.type)).toEqual(['htmlBreak'])
    expect(compact.units.filter((unit) => !unit.visibleWhenCollapsed)).toHaveLength(4)
    expect(new InlineTokenModel('x<br\n>y').constructs.map((construct) => construct.type)).not.toContain('htmlBreak')
    expect(new InlineTokenModel('x\\<br />y').constructs.map((construct) => construct.type)).not.toContain('htmlBreak')
    expect(new InlineTokenModel('x\\\\<br />y').constructs.map((construct) => construct.type)).toContain('htmlBreak')
  })

  it('models adjacent HTML br markers as independent hidden constructs', () => {
    const model = new InlineTokenModel('x<br /><br />y')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['htmlBreak', 'htmlBreak'])
    expect(model.units.filter((unit) => !unit.visibleWhenCollapsed)).toHaveLength(12)
    expect(model.renderCollapsed()).toBe('xy')
    expect(model.serializeSource()).toBe('x<br /><br />y')
  })

  it('keeps HTML br offsets aligned after non-BMP characters', () => {
    const model = new InlineTokenModel('😀x<br>y')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['htmlBreak'])
    expect(model.renderCollapsed()).toBe('😀xy')
    expect(model.serializeSource()).toBe('😀x<br>y')
    expect(model.units.filter((unit) => !unit.visibleWhenCollapsed)).toHaveLength(4)
    expect(model.units).toHaveLength('😀x<br>y'.length)
  })

  it('keeps emphasis delimiter positions aligned after non-BMP characters', () => {
    const model = new InlineTokenModel('😀**x**')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['strong'])
    expect(model.renderCollapsed()).toBe('😀x')
    expect(model.serializeSource()).toBe('😀**x**')
  })

  it('does not tokenize HTML br markers in bare URLs, HTML syntax, or indented code', () => {
    const cases = [
      'https://example.com/<br>',
      '<div title="<br>">x',
      '<!-- <br> -->x',
    ]

    for (const source of cases) {
      const model = new InlineTokenModel(source)
      expect(model.constructs.map((construct) => construct.type)).not.toContain('htmlBreak')
      expect(model.renderCollapsed()).toBe(source)
      expect(model.serializeSource()).toBe(source)
    }
  })

  it('tokenizes HTML br after an inline-code comment opener', () => {
    const model = new InlineTokenModel('`<!--` <br>after')
    expect(model.constructs.map((construct) => construct.type)).toContain('htmlBreak')
    expect(model.renderCollapsed()).toBe('<!-- after')
    expect(model.serializeSource()).toBe('`<!--` <br>after')
  })

  it('tokenizes HTML br in a four-space paragraph continuation', () => {
    const source = 'paragraph\n    x<br>y'
    const model = new InlineTokenModel(source)
    expect(model.constructs.map((construct) => construct.type)).toContain('htmlBreak')
    expect(model.serializeSource()).toBe(source)
  })

  it('does not tokenize HTML br markers inside inline code', () => {
    const model = new InlineTokenModel('`<br />`')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['inlineCode'])
    expect(model.renderCollapsed()).toBe('<br />')
    expect(model.serializeSource()).toBe('`<br />`')
  })

  it('does not tokenize HTML br markers inside image alt text', () => {
    const model = new InlineTokenModel('![x<br />y](u)')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['image'])
    expect(model.renderCollapsed()).toBe('x<br />y')
    expect(model.serializeSource()).toBe('![x<br />y](u)')
  })

  it('does not tokenize HTML br markers inside footnote labels', () => {
    const model = new InlineTokenModel('[^x<br />y]')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['footnoteReference'])
    expect(model.renderCollapsed()).toBe('x<br />y')
    expect(model.serializeSource()).toBe('[^x<br />y]')
  })

  it('keeps strong active across an HTML br marker', () => {
    const model = new InlineTokenModel('**ab<br />cd**')

    expect(model.constructs.map((construct) => construct.type)).toEqual(expect.arrayContaining(['strong', 'htmlBreak']))
    expect(model.renderCollapsed()).toBe('abcd')
    expect(model.serializeSource()).toBe('**ab<br />cd**')
  })

  it('matches code spans by equal backtick-run length', () => {
    const model = new InlineTokenModel('``co`de`` and `x``')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['inlineCode'])
    expect(model.renderCollapsed()).toBe('co`de and `x``')
    expect(model.serializeSource()).toBe('``co`de`` and `x``')
  })

  it('hides one stripped boundary space inside multi-backtick code spans', () => {
    const model = new InlineTokenModel('`` ` ``')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['inlineCode'])
    expect(model.renderCollapsed()).toBe('`')
    expect(model.serializeSource()).toBe('`` ` ``')
  })

  it('represents nested emphasis inside strong with inherited construct identity', () => {
    const model = new InlineTokenModel('**bold *it* end**')

    expect(model.constructs.map((construct) => construct.type)).toEqual(expect.arrayContaining(['strong', 'emphasis']))
    expect(model.renderCollapsed()).toBe('bold it end')
    expect(model.units.filter((unit) => !unit.visibleWhenCollapsed)).toHaveLength(6)
    expect(model.units.some((unit) => unit.constructIds.length === 2)).toBe(true)
    expect(model.serializeSource()).toBe('**bold *it* end**')
  })

  it('uses one delimiter from a longer run when the closer is shorter', () => {
    const model = new InlineTokenModel('**xy*')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['emphasis'])
    expect(model.renderCollapsed()).toBe('*xy')
    expect(model.serializeSource()).toBe('**xy*')
  })

  it('applies underscore intraword flanking restrictions', () => {
    expect(new InlineTokenModel('a_b_c').constructs).toEqual([])
    expect(new InlineTokenModel('foo_bar_').constructs).toEqual([])
    expect(new InlineTokenModel('_bar_').constructs.map((construct) => construct.type)).toEqual(['emphasis'])
  })

  it('allows star emphasis at an intraword word boundary', () => {
    const model = new InlineTokenModel('foo*bar*')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['emphasis'])
    expect(model.renderCollapsed()).toBe('foobar')
    expect(model.serializeSource()).toBe('foo*bar*')
  })

  it('nests strong and emphasis for triple delimiter runs', () => {
    const model = new InlineTokenModel('***both***')

    expect(model.constructs.map((construct) => construct.type)).toEqual(expect.arrayContaining(['strong', 'emphasis']))
    expect(model.renderCollapsed()).toBe('both')
    expect(model.units.filter((unit) => !unit.visibleWhenCollapsed)).toHaveLength(6)
    expect(model.units.some((unit) => unit.constructIds.length === 2)).toBe(true)
  })

  it('matches emphasis delimiters across opaque link content', () => {
    const model = new InlineTokenModel('*[x](u)*')

    expect(model.constructs.map((construct) => construct.type)).toEqual(expect.arrayContaining(['emphasis', 'link']))
    expect(model.renderCollapsed()).toBe('x')
    expect(model.serializeSource()).toBe('*[x](u)*')
  })

  it('matches CommonMark overlapping delimiter-run examples', () => {
    const outerNested = new InlineTokenModel('*foo**bar**baz*')
    expect(outerNested.constructs.map((construct) => construct.type)).toEqual(expect.arrayContaining(['emphasis', 'strong']))
    expect(outerNested.renderCollapsed()).toBe('foobarbaz')

    const singleOuter = new InlineTokenModel('*foo**bar*')
    expect(singleOuter.constructs.map((construct) => construct.type)).toEqual(['emphasis'])
    expect(singleOuter.renderCollapsed()).toBe('foo**bar')

    const closedTriple = new InlineTokenModel('*foo**bar***')
    expect(closedTriple.constructs.map((construct) => construct.type)).toEqual(expect.arrayContaining(['emphasis', 'strong']))
    expect(closedTriple.renderCollapsed()).toBe('foobar')
  })

  it('handles dual-use delimiter runs without crossing nested structure incorrectly', () => {
    const strongOuter = new InlineTokenModel('**foo*bar*baz**')
    expect(strongOuter.constructs.map((construct) => construct.type)).toEqual(expect.arrayContaining(['strong', 'emphasis']))
    expect(strongOuter.renderCollapsed()).toBe('foobarbaz')

    const mixed = new InlineTokenModel('*foo _bar* baz_')
    expect(mixed.constructs.map((construct) => construct.type)).toEqual(['emphasis'])
    expect(mixed.renderCollapsed()).toBe('foo _bar baz_')

    const nestedOpaque = new InlineTokenModel('*foo __bar *baz bim__ bam*')
    expect(nestedOpaque.constructs.map((construct) => construct.type)).toEqual(expect.arrayContaining(['emphasis', 'strong']))
    expect(nestedOpaque.renderCollapsed()).toBe('foo bar *baz bim bam')
  })

  it('treats malformed inline syntax as ordinary visible text', () => {
    const model = new InlineTokenModel('aa **bb cc [x](u v)')

    expect(model.constructs).toEqual([])
    expect(model.renderCollapsed()).toBe('aa **bb cc [x](u v)')
    expect(model.serializeSource()).toBe('aa **bb cc [x](u v)')
  })

  it('stores link destinations as construct metadata', () => {
    const model = new InlineTokenModel('[label](docs/guide.md)')

    expect(model.constructs).toEqual([expect.objectContaining({ type: 'link', destination: 'docs/guide.md' })])
  })

  it('models strikethrough and highlight delimiters as hidden logical positions', () => {
    const model = new InlineTokenModel('a ~~gone~~ b ==marked== c')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['strikethrough', 'highlight'])
    expect(model.renderCollapsed()).toBe('a gone b marked c')
    expect(model.units.filter((unit) => !unit.visibleWhenCollapsed)).toHaveLength(8)
    expect(model.serializeSource()).toBe('a ~~gone~~ b ==marked== c')
  })

  it('models underline HTML tags as hidden logical positions', () => {
    const model = new InlineTokenModel('a <u>under **bold**</u> z')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['underline', 'strong'])
    expect(model.renderCollapsed()).toBe('a under bold z')
    expect(model.serializeSource()).toBe('a <u>under **bold**</u> z')
  })

  it('allows strong emphasis nested inside strikethrough', () => {
    const model = new InlineTokenModel('~~gone **bold** end~~')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['strikethrough', 'strong'])
    expect(model.renderCollapsed()).toBe('gone bold end')
    expect(model.units.some((unit) => unit.constructIds.length === 2)).toBe(true)
    expect(model.serializeSource()).toBe('~~gone **bold** end~~')
  })

  it('matches one-tilde and two-tilde strikethrough delimiter pairs', () => {
    const model = new InlineTokenModel('~one~ and ~~two~~')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['strikethrough', 'strikethrough'])
    expect(model.renderCollapsed()).toBe('one and two')
    expect(model.serializeSource()).toBe('~one~ and ~~two~~')
  })

  it('rejects mismatched and three-or-more tilde strikethrough runs', () => {
    expect(new InlineTokenModel('~~one~').constructs).toEqual([])
    expect(new InlineTokenModel('~~~not~~~').constructs).toEqual([])
    expect(new InlineTokenModel('~~one~').renderCollapsed()).toBe('~~one~')
    expect(new InlineTokenModel('~~~not~~~').renderCollapsed()).toBe('~~~not~~~')
  })

  it('nests equal-length strikethrough delimiter pairs independently', () => {
    const model = new InlineTokenModel('~outer ~~inner~~ outer~')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['strikethrough', 'strikethrough'])
    expect(model.renderCollapsed()).toBe('outer inner outer')
    expect(model.units.some((unit) => unit.constructIds.length === 2)).toBe(true)
    expect(model.serializeSource()).toBe('~outer ~~inner~~ outer~')
  })

  it('does not use escaped tildes as strikethrough delimiters', () => {
    const model = new InlineTokenModel('\\~not a strike~')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['escape'])
    expect(model.renderCollapsed()).toBe('~not a strike~')
    expect(model.serializeSource()).toBe('\\~not a strike~')
  })

  it('matches strikethrough delimiters across opaque link content', () => {
    const model = new InlineTokenModel('~~[x](u)~~')

    expect(model.constructs.map((construct) => construct.type)).toEqual(expect.arrayContaining(['strikethrough', 'link']))
    expect(model.renderCollapsed()).toBe('x')
    expect(model.serializeSource()).toBe('~~[x](u)~~')
  })

  it('models inline math dollar delimiters as hidden logical positions', () => {
    const model = new InlineTokenModel('a $x^2$ b $$\\int_0^1 x$$ c')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['mathInline', 'mathInline'])
    expect(model.renderCollapsed()).toBe('a x^2 b \\int_0^1 x c')
    expect(model.units.filter((unit) => !unit.visibleWhenCollapsed)).toHaveLength(6)
    expect(model.serializeSource()).toBe('a $x^2$ b $$\\int_0^1 x$$ c')
  })

  it('rejects inline math with boundary whitespace, currency ambiguity, or escaped delimiters', () => {
    expect(new InlineTokenModel('$ x$').constructs).toEqual([])
    expect(new InlineTokenModel('$x $').constructs).toEqual([])
    expect(new InlineTokenModel('$2 and $3').constructs).toEqual([])
    expect(new InlineTokenModel('\\$x$').constructs.map((construct) => construct.type)).toEqual(['escape'])
  })

  it('does not activate math inside inline code spans', () => {
    const model = new InlineTokenModel('`$x$` and $y$')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['inlineCode', 'mathInline'])
    expect(model.renderCollapsed()).toBe('$x$ and y')
  })

  it('models URI and email autolinks as link constructs with hidden angle brackets', () => {
    const uri = new InlineTokenModel('see <https://example.com/a?x=1>')
    const email = new InlineTokenModel('mail <user@example.com>')

    expect(uri.constructs).toEqual([expect.objectContaining({ type: 'link', destination: 'https://example.com/a?x=1' })])
    expect(uri.renderCollapsed()).toBe('see https://example.com/a?x=1')
    expect(uri.serializeSource()).toBe('see <https://example.com/a?x=1>')
    expect(email.constructs).toEqual([expect.objectContaining({ type: 'link', destination: 'mailto:user@example.com' })])
    expect(email.renderCollapsed()).toBe('mail user@example.com')
  })

  it('does not treat ordinary angle-bracket text as an autolink', () => {
    const model = new InlineTokenModel('1 < 2 and <not a link>')

    expect(model.constructs).toEqual([])
    expect(model.renderCollapsed()).toBe('1 < 2 and <not a link>')
  })

  it('models escaped punctuation with hidden backslashes and no inline construct activation', () => {
    const model = new InlineTokenModel('\\*literal\\* and \\[x\\](u)')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['escape', 'escape', 'escape', 'escape'])
    expect(model.renderCollapsed()).toBe('*literal* and [x](u)')
    expect(model.serializeSource()).toBe('\\*literal\\* and \\[x\\](u)')
  })

  it('does not treat escaped delimiters as construct closers', () => {
    const model = new InlineTokenModel('**bold \\*still bold**')

    expect(model.constructs.map((construct) => construct.type)).toContain('strong')
    expect(model.renderCollapsed()).toBe('bold *still bold')
    expect(model.serializeSource()).toBe('**bold \\*still bold**')
  })

  it('keeps backslashes before non-punctuation characters visible', () => {
    const model = new InlineTokenModel('\\a plain')

    expect(model.constructs).toEqual([])
    expect(model.renderCollapsed()).toBe('\\a plain')
  })

  it('models named and numeric entities while preserving canonical source', () => {
    const model = new InlineTokenModel('A &amp; &#169; &#x1F600; B')

    expect(model.constructs.filter((construct) => construct.type === 'entity').map((construct) => construct.destination)).toEqual(['&', '©', '😀'])
    expect(model.serializeSource()).toBe('A &amp; &#169; &#x1F600; B')
  })

  it('leaves invalid escaped and code-span entities literal', () => {
    for (const source of ['A &notanentity; B', 'A \\&amp; B', '`A &amp; B`']) {
      const model = new InlineTokenModel(source)
      expect(model.constructs.filter((construct) => construct.type === 'entity')).toHaveLength(0)
      expect(model.serializeSource()).toBe(source)
    }
  })

  it('models bare HTTP autolinks without hidden delimiters and strips trailing punctuation', () => {
    const model = new InlineTokenModel('see https://example.com/a?x=1, next')

    expect(model.constructs).toEqual([expect.objectContaining({ type: 'link', destination: 'https://example.com/a?x=1' })])
    expect(model.renderCollapsed()).toBe('see https://example.com/a?x=1, next')
    expect(model.units.filter((unit) => !unit.visibleWhenCollapsed)).toHaveLength(0)
    expect(model.serializeSource()).toBe('see https://example.com/a?x=1, next')
  })

  it('models Typora bare www and email autolinks with expanded destinations', () => {
    const www = new InlineTokenModel('see www.example.com/a?x=1')
    const email = new InlineTokenModel('mail a@example.com')

    expect(www.constructs).toEqual([expect.objectContaining({ type: 'link', destination: 'http://www.example.com/a?x=1' })])
    expect(www.renderCollapsed()).toBe('see www.example.com/a?x=1')
    expect(email.constructs).toEqual([expect.objectContaining({ type: 'link', destination: 'mailto:a@example.com' })])
    expect(email.renderCollapsed()).toBe('mail a@example.com')
  })

  it('follows Typora bare autolink boundary rules', () => {
    for (const [source, destination, rendered] of [
      ['xhttps://example.com', 'https://example.com', 'xhttps://example.com'],
      ['xwww.example.com', 'http://www.example.com', 'xwww.example.com'],
      ['WWW.EXAMPLE.COM', 'http://WWW.EXAMPLE.COM', 'WWW.EXAMPLE.COM'],
      ['HTTPS://EXAMPLE.COM/A', 'HTTPS://EXAMPLE.COM/A', 'HTTPS://EXAMPLE.COM/A'],
      ['(https://example.com)', 'https://example.com', '(https://example.com)'],
      ['[https://example.com]', 'https://example.com', '[https://example.com]'],
      ['https://example.com/a(b)', 'https://example.com/a(b)', 'https://example.com/a(b)'],
      ['https://example.com/你好', 'https://example.com/', 'https://example.com/你好'],
      ['a@example.com/x', 'mailto:a@example.com', 'a@example.com/x'],
      ['a@example.com?x=1', 'mailto:a@example.com', 'a@example.com?x=1'],
      ['https://example.com\'', 'https://example.com', 'https://example.com\''],
      ['https://example.com"', 'https://example.com', 'https://example.com"'],
    ]) {
      const model = new InlineTokenModel(source)
      expect(model.constructs).toEqual([expect.objectContaining({ type: 'link', destination })])
      expect(model.renderCollapsed()).toBe(rendered)
      expect(model.serializeSource()).toBe(source)
    }

    for (const source of ['ftp://example.com/a', 'a@example', 'www.x']) {
      expect(new InlineTokenModel(source).constructs).toEqual([])
    }
  })

  it('models subscript and superscript markers with hidden single delimiters', () => {
    const model = new InlineTokenModel('H~2~O and X^2^')

    expect(model.constructs.map((construct) => construct.type)).toEqual(['subscript', 'superscript'])
    expect(model.renderCollapsed()).toBe('H2O and X2')
    expect(model.units.filter((unit) => !unit.visibleWhenCollapsed)).toHaveLength(4)
    expect(model.serializeSource()).toBe('H~2~O and X^2^')
  })

  it('keeps double tildes as strikethrough rather than nested subscripts', () => {
    const model = new InlineTokenModel('~~gone~~')

    expect(model.constructs).toEqual([expect.objectContaining({ type: 'strikethrough' })])
    expect(model.constructs.some((construct) => construct.type === 'subscript')).toBe(false)
  })

  it('models known emoji shortcodes with hidden colons and canonical shortcode source', () => {
    const model = new InlineTokenModel('hey :smile: and :unknown:')

    expect(model.constructs).toEqual([expect.objectContaining({ type: 'emoji', destination: 'smile' })])
    expect(model.renderCollapsed()).toBe('hey smile and :unknown:')
    expect(model.units.filter((unit) => !unit.visibleWhenCollapsed)).toHaveLength(2)
    expect(model.serializeSource()).toBe('hey :smile: and :unknown:')
  })

  it('models footnote references with hidden brackets and normalized labels', () => {
    const model = new InlineTokenModel('alpha[^note  one] beta')

    expect(model.constructs).toEqual([expect.objectContaining({ type: 'footnoteReference', destination: 'note one' })])
    expect(model.renderCollapsed()).toBe('alphanote  one beta')
    expect(model.units.filter((unit) => !unit.visibleWhenCollapsed)).toHaveLength(3)
    expect(model.serializeSource()).toBe('alpha[^note  one] beta')
  })

  it('does not activate escaped or code-span footnote references', () => {
    const escaped = new InlineTokenModel('\\[^note]')
    const code = new InlineTokenModel('`[^note]` and [^real]')

    expect(escaped.constructs.map((construct) => construct.type)).toEqual(['escape'])
    expect(code.constructs.map((construct) => construct.type)).toEqual(['inlineCode', 'footnoteReference'])
    expect(code.renderCollapsed()).toBe('[^note] and real')
  })

  it('resolves full reference links through normalized document definitions', () => {
    const references = new Map([['docs guide', 'docs/guide.md']])
    const model = new InlineTokenModel('see [label][Docs   Guide] now', '', references)

    expect(model.constructs).toEqual([expect.objectContaining({ type: 'link', destination: 'docs/guide.md' })])
    expect(model.renderCollapsed()).toBe('see label now')
    expect(model.serializeSource()).toBe('see [label][Docs   Guide] now')
  })

  it('resolves collapsed reference links but leaves Typora-unsupported shortcut references literal', () => {
    const references = new Map([['docs guide', { destination: 'docs/guide.md', title: 'Guide' }], ['home', { destination: '/' }]])
    const collapsed = new InlineTokenModel('see [Docs Guide][]', '', references)
    const shortcut = new InlineTokenModel('go [Home] now', '', references)

    expect(collapsed.constructs).toEqual([expect.objectContaining({ type: 'link', destination: 'docs/guide.md', title: 'Guide' })])
    expect(collapsed.renderCollapsed()).toBe('see Docs Guide')
    expect(collapsed.serializeSource()).toBe('see [Docs Guide][]')
    expect(shortcut.constructs).toEqual([])
    expect(shortcut.renderCollapsed()).toBe('go [Home] now')
  })

  it('leaves unresolved reference links as literal text', () => {
    const model = new InlineTokenModel('see [label][missing]', '', new Map())

    expect(model.constructs).toEqual([])
    expect(model.renderCollapsed()).toBe('see [label][missing]')
  })

  it('leaves Typora-unsupported reference-style images literal', () => {
    const references = new Map([['pixel', 'assets/pixel.png'], ['logo', 'assets/logo.png'], ['icon', 'assets/icon.png']])

    for (const source of ['![alt][Pixel]', '![Logo][]', '![Icon]']) {
      const model = new InlineTokenModel(source, '', references)
      expect(model.constructs).toEqual([])
      expect(model.renderCollapsed()).toBe(source)
      expect(model.serializeSource()).toBe(source)
    }
  })

  it('models image alt text as visible content and image target as hidden metadata', () => {
    const model = new InlineTokenModel('![alt](assets/pixel.png)')

    expect(model.constructs).toEqual([expect.objectContaining({ type: 'image', destination: 'assets/pixel.png' })])
    expect(model.renderCollapsed()).toBe('alt')
    expect(model.renderExpanded(model.constructs.map((construct) => construct.id))).toBe('![alt](assets/pixel.png)')
    expect(model.serializeSource()).toBe('![alt](assets/pixel.png)')
  })

  it('accepts Typora-compatible raw-space, angle-bracketed, and titled image destinations', () => {
    const rawSpace = new InlineTokenModel('![alt](assets/my image.png)')
    const angled = new InlineTokenModel('![alt](<assets/my image.png>)')
    const titled = new InlineTokenModel('![alt](assets/red.png "title here")')

    expect(rawSpace.constructs).toEqual([expect.objectContaining({ type: 'image', destination: 'assets/my image.png' })])
    expect(rawSpace.serializeSource()).toBe('![alt](assets/my image.png)')
    expect(angled.constructs).toEqual([expect.objectContaining({ type: 'image', destination: 'assets/my image.png' })])
    expect(angled.serializeSource()).toBe('![alt](<assets/my image.png>)')

    const angledParenTitled = new InlineTokenModel('![logo](<a(b.png> "title")')
    expect(angledParenTitled.constructs).toEqual([expect.objectContaining({ type: 'image', destination: 'a(b.png', title: 'title' })])
    expect(angledParenTitled.serializeSource()).toBe('![logo](<a(b.png> "title")')
    expect(titled.constructs).toEqual([expect.objectContaining({ type: 'image', destination: 'assets/red.png' })])
    expect(titled.serializeSource()).toBe('![alt](assets/red.png "title here")')
    expect(titled.renderCollapsed()).toBe('alt')

    for (const source of [
      "![alt](assets/red.png 'title here')",
      '![alt](assets/red.png (title here))',
    ]) {
      const model = new InlineTokenModel(source)
      expect(model.constructs).toEqual([expect.objectContaining({ type: 'image', destination: 'assets/red.png', title: 'title here' })])
      expect(model.renderCollapsed()).toBe('alt')
      expect(model.serializeSource()).toBe(source)
    }
  })

})
