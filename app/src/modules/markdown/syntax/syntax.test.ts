// Spec cases for the shared syntax extensions (ADR 0006 §2.2). Parses with
// the same configuration the editor uses and asserts node presence/absence.
import { describe, it, expect } from 'vitest'
import { parser } from '@lezer/markdown'
import { GFM } from '@lezer/markdown'
import { workbenchSyntaxExtensions } from './index'
import type { Tree } from '@lezer/common'

const testParser = parser.configure([GFM, ...workbenchSyntaxExtensions])

function nodesOf(tree: Tree, name: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = []
  tree.iterate({
    enter(node) {
      if (node.name === name) out.push({ from: node.from, to: node.to })
    },
  })
  return out
}

function parse(doc: string): Tree {
  return testParser.parse(doc)
}

describe('InlineMath', () => {
  it('$x$ is inline math spanning the dollars', () => {
    const tree = parse('$x$')
    const nodes = nodesOf(tree, 'InlineMath')
    expect(nodes).toHaveLength(1)
    expect(nodes[0]).toEqual({ from: 0, to: 3 })
    expect(nodesOf(tree, 'InlineMathMark')).toHaveLength(2)
  })

  it('$5 and $10 is NOT math (closing followed by digit / opening rules)', () => {
    expect(nodesOf(parse('costs $5 and $10 total'), 'InlineMath')).toHaveLength(0)
  })

  it('$ x$ is not math (whitespace after opening)', () => {
    expect(nodesOf(parse('$ x$'), 'InlineMath')).toHaveLength(0)
  })

  it('$x $ is not math (whitespace before closing)', () => {
    expect(nodesOf(parse('$x $'), 'InlineMath')).toHaveLength(0)
  })

  it('$x$5 is not math (digit after closing)', () => {
    expect(nodesOf(parse('$x$5'), 'InlineMath')).toHaveLength(0)
  })

  it('\\$x$ is not math (escaped opening dollar)', () => {
    // the backslash escape means no opening delimiter
    expect(nodesOf(parse('\\$x$'), 'InlineMath')).toHaveLength(0)
  })

  it('two maths in one line both parse', () => {
    const nodes = nodesOf(parse('a $x$ b $y$'), 'InlineMath')
    expect(nodes).toHaveLength(2)
    expect(nodes[0]).toEqual({ from: 2, to: 5 })
    expect(nodes[1]).toEqual({ from: 8, to: 11 })
  })

  it('math inside a code span stays code', () => {
    expect(nodesOf(parse('`$x$`'), 'InlineMath')).toHaveLength(0)
  })

  it('unclosed $ is not math', () => {
    expect(nodesOf(parse('price $x and more'), 'InlineMath')).toHaveLength(0)
  })

  it('$$ inline is not inline math', () => {
    expect(nodesOf(parse('a $$x$$ b'), 'InlineMath')).toHaveLength(0)
  })

  it('no math across a newline inside a paragraph', () => {
    expect(nodesOf(parse('$x\ny$'), 'InlineMath')).toHaveLength(0)
  })
})

describe('BlockMath', () => {
  it('open + close produces one BlockMath with content', () => {
    const tree = parse('$$\nx^2\n$$')
    const nodes = nodesOf(tree, 'BlockMath')
    expect(nodes).toHaveLength(1)
    expect(nodesOf(tree, 'BlockMathContent')).toHaveLength(1)
    expect(nodesOf(tree, 'BlockMathMark')).toHaveLength(2)
  })

  it('unclosed block math runs to document end', () => {
    const tree = parse('$$\nx^2\nmore')
    expect(nodesOf(tree, 'BlockMath')).toHaveLength(1)
    expect(nodesOf(tree, 'BlockMathMark')).toHaveLength(1)
  })

  it('inline content inside block math is not inline math', () => {
    expect(nodesOf(parse('$$\n$x$\n$$'), 'InlineMath')).toHaveLength(0)
  })

  it('$$ with up to 3 spaces indent still opens', () => {
    expect(nodesOf(parse('   $$\nx\n   $$'), 'BlockMath')).toHaveLength(1)
  })

  it('$$ with trailing text is not block math', () => {
    expect(nodesOf(parse('$$ x\ny\n$$'), 'BlockMath')).toHaveLength(0)
  })
})

describe('Highlight', () => {
  it('==文字== is one Highlight with two marks', () => {
    const tree = parse('==文字==')
    expect(nodesOf(tree, 'Highlight')).toEqual([{ from: 0, to: 6 }])
    expect(nodesOf(tree, 'HighlightMark')).toHaveLength(2)
  })

  it('a == b == c is not highlight (same boundary rule as ~~)', () => {
    expect(nodesOf(parse('a == b == c'), 'Highlight')).toHaveLength(0)
  })

  it('whitespace next to either delimiter is not highlight', () => {
    expect(nodesOf(parse('== text=='), 'Highlight')).toHaveLength(0)
    expect(nodesOf(parse('==text =='), 'Highlight')).toHaveLength(0)
  })

  it('two highlights on one line both parse', () => {
    expect(nodesOf(parse('==a== ==b=='), 'Highlight')).toHaveLength(2)
  })

  it('nests with strong emphasis, emphasis, strikethrough and links', () => {
    for (const doc of [
      '**==x==**',
      '==**x**==',
      '*==x==*',
      '~~==x==~~',
      '==~~x~~==',
      '[==x==](u)',
    ]) {
      const tree = parse(doc)
      expect(nodesOf(tree, 'Highlight'), doc).toHaveLength(1)
      expect(nodesOf(tree, 'HighlightMark'), doc).toHaveLength(2)
    }
    expect(nodesOf(parse('**==x==**'), 'StrongEmphasis')).toHaveLength(1)
    expect(nodesOf(parse('==**x**=='), 'StrongEmphasis')).toHaveLength(1)
    expect(nodesOf(parse('~~==x==~~'), 'Strikethrough')).toHaveLength(1)
    expect(nodesOf(parse('[==x==](u)'), 'Link')).toHaveLength(1)
  })

  it('is not interpreted inside inline code', () => {
    const tree = parse('`==x==`')
    expect(nodesOf(tree, 'Highlight')).toHaveLength(0)
    expect(nodesOf(tree, 'InlineCode')).toHaveLength(1)
  })

  it('is not interpreted inside fenced code', () => {
    expect(nodesOf(parse('```\n==x==\n```'), 'Highlight')).toHaveLength(0)
  })

  it('an escaped opening delimiter is not highlight', () => {
    expect(nodesOf(parse('\\==x=='), 'Highlight')).toHaveLength(0)
  })
})

describe('Superscript and Subscript', () => {
  it('X^2^ is Superscript and H~2~O is Subscript', () => {
    const sup = parse('X^2^')
    expect(nodesOf(sup, 'Superscript')).toEqual([{ from: 1, to: 4 }])
    expect(nodesOf(sup, 'SuperscriptMark')).toHaveLength(2)
    const sub = parse('H~2~O')
    expect(nodesOf(sub, 'Subscript')).toEqual([{ from: 1, to: 4 }])
    expect(nodesOf(sub, 'SubscriptMark')).toHaveLength(2)
  })

  it('~~文字~~ stays strikethrough — subscript never takes the double tilde', () => {
    const tree = parse('~~text~~')
    expect(nodesOf(tree, 'Strikethrough')).toHaveLength(1)
    expect(nodesOf(tree, 'Subscript')).toHaveLength(0)
  })

  it('~~a~~ ~b~ keeps both constructs apart', () => {
    const tree = parse('~~a~~ ~b~')
    expect(nodesOf(tree, 'Strikethrough')).toHaveLength(1)
    expect(nodesOf(tree, 'Subscript')).toHaveLength(1)
  })

  it('a single unpaired ~ or ^ stays literal', () => {
    expect(nodesOf(parse('a~b'), 'Subscript')).toHaveLength(0)
    expect(nodesOf(parse('a^b'), 'Superscript')).toHaveLength(0)
  })

  it('superscript and subscript do not span spaces', () => {
    expect(nodesOf(parse('x^2 y^'), 'Superscript')).toHaveLength(0)
    expect(nodesOf(parse('H~2 O~'), 'Subscript')).toHaveLength(0)
  })

  it('are not interpreted inside inline code', () => {
    const tree = parse('`H~2~O` and `X^2^`')
    expect(nodesOf(tree, 'Subscript')).toHaveLength(0)
    expect(nodesOf(tree, 'Superscript')).toHaveLength(0)
  })

  it('nest inside highlight and strong emphasis', () => {
    const tree = parse('==H~2~O== and **X^2^**')
    expect(nodesOf(tree, 'Highlight')).toHaveLength(1)
    expect(nodesOf(tree, 'Subscript')).toHaveLength(1)
    expect(nodesOf(tree, 'StrongEmphasis')).toHaveLength(1)
    expect(nodesOf(tree, 'Superscript')).toHaveLength(1)
  })
})

describe('FrontMatter', () => {
  it('closed with --- produces FrontMatter', () => {
    const tree = parse('---\ntitle: x\n---\nbody')
    expect(nodesOf(tree, 'FrontMatter')).toHaveLength(1)
    expect(nodesOf(tree, 'FrontMatterContent')).toHaveLength(1)
    expect(nodesOf(tree, 'FrontMatterMark')).toHaveLength(2)
  })

  it('closed with ... produces FrontMatter', () => {
    expect(nodesOf(parse('---\ntitle: x\n...\nbody'), 'FrontMatter')).toHaveLength(1)
  })

  it('unclosed is NOT front matter — falls back to normal parsing', () => {
    const tree = parse('---\ntitle: x\nbody')
    expect(nodesOf(tree, 'FrontMatter')).toHaveLength(0)
  })

  it('--- not on line 1 is not front matter', () => {
    expect(nodesOf(parse('text\n---\ntitle: x\n---'), 'FrontMatter')).toHaveLength(0)
  })

  it('--- with leading spaces on line 1 is not front matter', () => {
    expect(nodesOf(parse('  ---\ntitle: x\n---'), 'FrontMatter')).toHaveLength(0)
  })
})

describe('Emoji shortcode (ADR 0012 §2.2)', () => {
  it(':smile: spans both colons', () => {
    const nodes = nodesOf(parse(':smile:'), 'Emoji')
    expect(nodes).toHaveLength(1)
    expect(nodes[0]).toEqual({ from: 0, to: 7 })
  })

  it('digits, _, + and - are name characters', () => {
    for (const doc of [':+1:', ':a_b:', ':a-b:', ':100:']) {
      expect(nodesOf(parse(doc), 'Emoji')).toHaveLength(1)
    }
  })

  it('parses the shape even for names that are not in the table', () => {
    // Whether the name exists is decided by the name table, not the parser.
    expect(nodesOf(parse(':no_such_emoji:'), 'Emoji')).toHaveLength(1)
    expect(nodesOf(parse('10:30:45'), 'Emoji')).toEqual([{ from: 2, to: 6 }])
  })

  it('uppercase, spaces and empty names are not shortcodes', () => {
    expect(nodesOf(parse(':Smile:'), 'Emoji')).toHaveLength(0)
    expect(nodesOf(parse(':a b:'), 'Emoji')).toHaveLength(0)
    expect(nodesOf(parse('::'), 'Emoji')).toHaveLength(0)
  })

  it('an unclosed colon is not a shortcode', () => {
    expect(nodesOf(parse(':smile'), 'Emoji')).toHaveLength(0)
    expect(nodesOf(parse('a : b'), 'Emoji')).toHaveLength(0)
  })

  it('does not cross a line break', () => {
    expect(nodesOf(parse(':a\nb:'), 'Emoji')).toHaveLength(0)
  })

  it('two shortcodes on one line both parse', () => {
    const nodes = nodesOf(parse('a :smile: b :+1:'), 'Emoji')
    expect(nodes).toEqual([
      { from: 2, to: 9 },
      { from: 12, to: 16 },
    ])
  })

  it('is not interpreted inside inline code or a fenced code block', () => {
    expect(nodesOf(parse('`:smile:`'), 'Emoji')).toHaveLength(0)
    expect(nodesOf(parse('```\n:smile:\n```'), 'Emoji')).toHaveLength(0)
  })

  it('an escaped opening colon is not a shortcode', () => {
    expect(nodesOf(parse('\\:smile:'), 'Emoji')).toHaveLength(0)
  })

  it('nests inside emphasis and links', () => {
    const tree = parse('**:smile:** and [:+1:](https://x.y)')
    expect(nodesOf(tree, 'Emoji')).toHaveLength(2)
    expect(nodesOf(tree, 'StrongEmphasis')).toHaveLength(1)
    expect(nodesOf(tree, 'Link')).toHaveLength(1)
  })
})
