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
