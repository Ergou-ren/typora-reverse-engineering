import { describe, it, expect, vi } from 'vitest'
import { Text } from '@codemirror/state'
import {
  extractMarkdownPreviewBlocks,
  parseInlineSegments,
  MAX_PREVIEW_SCAN_LINES,
  type PreviewLineDoc,
} from './markdownPreview'

function docFrom(md: string): Text {
  return Text.of(md.split('\n'))
}

describe('extractMarkdownPreviewBlocks (Issue #282)', () => {
  it('skips valid YAML frontmatter (--- ... --- and --- ... ...) when starting from line 1', () => {
    const md = [
      '---',
      'title: Pica Design Spec',
      'tags:',
      '  - architecture',
      '  - shelf',
      '---',
      '',
      '# Architecture Overview',
      'Body paragraph after frontmatter.',
    ].join('\n')
    const blocks = extractMarkdownPreviewBlocks(docFrom(md))
    expect(blocks[0]).toEqual({
      kind: 'heading',
      level: 1,
      segments: [{ kind: 'text', text: 'Architecture Overview' }],
    })
    expect(blocks[1]).toEqual({
      kind: 'paragraph',
      segments: [{ kind: 'text', text: 'Body paragraph after frontmatter.' }],
    })

    const dotClosed = ['---', 'author: team', '...', '## Section'].join('\n')
    const blocks2 = extractMarkdownPreviewBlocks(docFrom(dotClosed))
    expect(blocks2).toEqual([
      { kind: 'heading', level: 2, segments: [{ kind: 'text', text: 'Section' }] },
    ])
  })

  it('preserves leading horizontal rule when not valid YAML frontmatter', () => {
    const md = ['---', '', '# Real Title'].join('\n')
    const blocks = extractMarkdownPreviewBlocks(docFrom(md))
    expect(blocks[0]).toEqual({ kind: 'hr' })
    expect(blocks[1]).toEqual({
      kind: 'heading',
      level: 1,
      segments: [{ kind: 'text', text: 'Real Title' }],
    })
  })

  it('parses headings H1-H6, quotes, lists, tasks, tables, horizontal rules, and fenced code blocks', () => {
    const md = [
      '# Heading 1 #',
      '## Heading 2',
      '###### Heading 6',
      '> First quote line',
      '> second quote line',
      '- [x] Completed task',
      '- [ ] Pending task',
      '- Bullet item',
      '1. Ordered item',
      '***',
      '| Feature | Status |',
      '| --- | :---: |',
      '| Preview | **Ready** |',
      '| Cache | `None` |',
      '```ts',
      'const count = 42',
      'export function run() { return count }',
      '```',
    ].join('\n')

    const blocks = extractMarkdownPreviewBlocks(docFrom(md), { maxBlocks: 20 })
    expect(blocks.map((b) => b.kind)).toEqual([
      'heading',
      'heading',
      'heading',
      'quote',
      'task',
      'task',
      'list',
      'list',
      'hr',
      'table',
      'code',
    ])
    expect(blocks[0]).toMatchObject({ kind: 'heading', level: 1 })
    expect(blocks[2]).toMatchObject({ kind: 'heading', level: 6 })
    expect(blocks[3]).toEqual({
      kind: 'quote',
      segments: [{ kind: 'text', text: 'First quote line second quote line' }],
    })
    expect(blocks[4]).toMatchObject({ kind: 'task', checked: true })
    expect(blocks[5]).toMatchObject({ kind: 'task', checked: false })
    expect(blocks[6]).toMatchObject({ kind: 'list', ordered: false, marker: '•' })
    expect(blocks[7]).toMatchObject({ kind: 'list', ordered: true, marker: '1.' })
    expect(blocks[9]).toEqual({
      kind: 'table',
      headers: ['Feature', 'Status'],
      rows: [
        ['Preview', 'Ready'],
        ['Cache', 'None'],
      ],
    })
    expect(blocks[10]).toEqual({
      kind: 'code',
      lang: 'ts',
      lines: ['const count = 42', 'export function run() { return count }'],
      truncated: false,
    })
  })

  it('handles tilde fences, unclosed fences, and caps code block lines cleanly', () => {
    const md = [
      '~~~rust',
      'fn a() {}',
      'fn b() {}',
      'fn c() {}',
      'fn d() {}',
      'fn e() {}',
      'fn f() {}',
      'fn g() {}',
    ].join('\n')
    const blocks = extractMarkdownPreviewBlocks(docFrom(md))
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toEqual({
      kind: 'code',
      lang: 'rust',
      lines: ['fn a() {}', 'fn b() {}', 'fn c() {}', 'fn d() {}', 'fn e() {}'],
      truncated: true,
    })
  })

  it('cleans inline Markdown markers while preserving snake_case identifiers', () => {
    const segs = parseInlineSegments(
      'Read **bold**, *italic*, ~~old~~, `foo_bar()`, [docs](https://example.com), [[Guide|API]], ![logo](img.png) and keep snake_case_var.',
    )
    expect(segs).toEqual([
      { kind: 'text', text: 'Read ' },
      { kind: 'strong', text: 'bold' },
      { kind: 'text', text: ', ' },
      { kind: 'em', text: 'italic' },
      { kind: 'text', text: ', ' },
      { kind: 'strike', text: 'old' },
      { kind: 'text', text: ', ' },
      { kind: 'code', text: 'foo_bar()' },
      { kind: 'text', text: ', ' },
      { kind: 'link', text: 'docs' },
      { kind: 'text', text: ', ' },
      { kind: 'link', text: 'API' },
      { kind: 'text', text: ', logo and keep snake_case_var.' },
    ])
  })

  it('starts extraction near restored scrollTopLine and handles mid-code-block and near-EOF gracefully', () => {
    const lines: string[] = []
    for (let i = 1; i <= 40; i++) lines.push(`Line ${i} intro`)
    lines.push('```python') // line 41
    lines.push('def greet(name):') // line 42
    lines.push('    return f"hi {name}"') // line 43
    lines.push('print(greet("pica"))') // line 44
    lines.push('```') // line 45
    lines.push('') // line 46
    lines.push('## After Code') // line 47
    lines.push('Next paragraph here.') // line 48
    lines.push('') // line 49
    lines.push('') // line 50

    const doc = Text.of(lines)

    // Starting inside a language-tagged fenced code block (line 43) recovers `python` fence
    const midCode = extractMarkdownPreviewBlocks(doc, { startLine: 43 })
    expect(midCode[0]).toEqual({
      kind: 'code',
      lang: 'python',
      lines: ['    return f"hi {name}"', 'print(greet("pica"))'],
      truncated: false,
    })
    expect(midCode[1]).toEqual({
      kind: 'heading',
      level: 2,
      segments: [{ kind: 'text', text: 'After Code' }],
    })

    // Starting on trailing blank lines near EOF falls back gracefully instead of returning empty
    const nearEof = extractMarkdownPreviewBlocks(doc, { startLine: 50 })
    expect(nearEof.length).toBeGreaterThan(0)
    expect(nearEof.some((b) => b.kind === 'heading')).toBe(true)
  })

  it('handles starting inside a distant untagged fenced code block when a closing fence appears', () => {
    const lines: string[] = ['```']
    for (let i = 0; i < 20; i++) lines.push(`const x${i} = ${i}`)
    lines.push('```') // line 22
    lines.push('')
    lines.push('## Resumed Heading')

    const blocks = extractMarkdownPreviewBlocks(Text.of(lines), { startLine: 19 })
    expect(blocks[0]).toEqual({
      kind: 'code',
      lang: '',
      lines: ['const x17 = 17', 'const x18 = 18', 'const x19 = 19'],
      truncated: false,
    })
    expect(blocks[1]).toEqual({
      kind: 'heading',
      level: 2,
      segments: [{ kind: 'text', text: 'Resumed Heading' }],
    })
  })

  it('enforces strict O(1) line and char caps on a 50,000-line doc and never calls toString()', () => {
    const lineSpy = vi.fn((n: number) => ({
      text: n === 1 ? '# Huge Document' : `Paragraph line ${n} with short sample text.`,
    }))
    const toStringSpy = vi.fn(() => {
      throw new Error('doc.toString() must never be called')
    })
    const hugeDoc: PreviewLineDoc & { toString: () => string } = {
      lines: 50_000,
      line: lineSpy,
      toString: toStringSpy,
    }

    const blocks = extractMarkdownPreviewBlocks(hugeDoc)
    expect(blocks.length).toBeGreaterThan(0)
    expect(toStringSpy).not.toHaveBeenCalled()
    expect(lineSpy.mock.calls.length).toBeLessThanOrEqual(MAX_PREVIEW_SCAN_LINES)

    // Also verify character cap stops early on very long lines
    const longLineSpy = vi.fn((n: number) => ({ text: `${n}: ${'x'.repeat(600)}` }))
    const longDoc: PreviewLineDoc = { lines: 1000, line: longLineSpy }
    extractMarkdownPreviewBlocks(longDoc)
    expect(longLineSpy.mock.calls.length).toBeLessThanOrEqual(3)
  })

  it('returns empty array for empty, whitespace-only, or frontmatter-only documents', () => {
    expect(extractMarkdownPreviewBlocks(null)).toEqual([])
    expect(extractMarkdownPreviewBlocks(docFrom(''))).toEqual([])
    expect(extractMarkdownPreviewBlocks(docFrom('   \n\t\n  '))).toEqual([])
    expect(extractMarkdownPreviewBlocks(docFrom('---\ntitle: Empty\n---\n\n   '))).toEqual([])
  })
})
