import { describe, expect, it } from 'vitest'
import { parseSourceBlocks, preserveMarkdownSource } from '../lib/sourcePreservation'

describe('preserveMarkdownSource', () => {
  it('returns identical input byte-for-byte', () => {
    const original = '# Title\n\nAlpha\n'
    const result = preserveMarkdownSource(original, original)

    expect(result.markdown).toBe(original)
    expect(result.stats.exact).toBe(true)
    expect(result.stats.reusedBlocks).toBe(2)
  })

  it('returns original bytes when serializer output is semantically equivalent', () => {
    const original = 'Title\n=====\n\nAlpha\n'
    const serialized = '# Title\n\nAlpha\n\n'
    const result = preserveMarkdownSource(original, serialized)

    expect(result.markdown).toBe(original)
    expect(result.stats.exact).toBe(true)
    expect(result.stats.reusedBlocks).toBe(2)
  })

  it('reuses exact unchanged blocks around a localized edit', () => {
    const original = 'Title\n=====\n\nAlpha *unchanged*.\n\nGamma **bold**.\n'
    const serialized = '# Title\n\nAlpha *unchanged*.\n\nGamma **bold** changed.\n'
    const result = preserveMarkdownSource(original, serialized)

    expect(result.markdown).toBe(
      'Title\n=====\n\nAlpha *unchanged*.\n\nGamma **bold** changed.\n',
    )
    expect(result.markdown).toContain('Title\n=====')
    expect(result.stats.reusedBlocks).toBe(2)
    expect(result.stats.reserializedBlocks).toBe(1)
    expect(result.stats.exact).toBe(false)
  })

  it('serializes inserted blocks while preserving surrounding source', () => {
    const original = 'Alpha\n\nGamma\n'
    const serialized = 'Alpha\n\nBeta inserted\n\nGamma\n'
    const result = preserveMarkdownSource(original, serialized)

    expect(result.markdown).toBe(serialized)
    expect(result.stats.reusedBlocks).toBe(2)
    expect(result.stats.reserializedBlocks).toBe(1)
  })

  it('parses tables and math as positioned top-level blocks', () => {
    const markdown = '| A |\n| - |\n| x |\n\n$$\na+b\n$$\n'
    const blocks = parseSourceBlocks(markdown)

    expect(blocks.map((block) => block.node.type)).toEqual(['table', 'math'])
    expect(blocks.every((block) => block.source.length > 0)).toBe(true)
  })
})
