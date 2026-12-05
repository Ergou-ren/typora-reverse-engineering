import { describe, expect, it } from 'vitest'
import { documentStructureFingerprint, serializeSpikeDocument, spikeDocumentFromMarkdown, tokenizedStructureFingerprint } from '../lib/singleParagraphTokenSpike'

function blockSummary(markdown: string) {
  const doc = spikeDocumentFromMarkdown(markdown)
  const summary: Array<{ type: string, kinds: string[] }> = []
  doc.forEach((node) => {
    if (node.type.name === 'paragraph') {
      summary.push({ type: node.type.name, kinds: [node.attrs.kind] })
      return
    }
    const kinds: string[] = []
    node.forEach((child) => kinds.push(child.attrs.kind ?? child.type.name))
    summary.push({ type: node.type.name, kinds })
  })
  return summary
}

describe('spike document block structure', () => {
  it('parses standalone display math fences into a real math block', () => {
    const markdown = 'before\n\n$$\n\\int_0^1 x\\,dx\n$$\n\nafter'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(blockSummary(markdown)).toEqual([
      { type: 'paragraph', kinds: ['paragraph'] },
      { type: 'mathBlock', kinds: ['math-fence', 'math-line', 'math-fence'] },
      { type: 'paragraph', kinds: ['paragraph'] },
    ])
    expect(serializeSpikeDocument(doc)).toBe(markdown)
  })

  it('keeps inline double-dollar math inside an ordinary paragraph', () => {
    const markdown = 'inline $$x^2$$ math'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(blockSummary(markdown)).toEqual([{ type: 'paragraph', kinds: ['paragraph'] }])
    expect(serializeSpikeDocument(doc)).toBe(markdown)
  })

  it('parses footnote definitions as editable content-bearing blocks', () => {
    const markdown = 'Text[^1].\n\n[^1]: Footnote *content*'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(blockSummary(markdown)).toEqual([
      { type: 'paragraph', kinds: ['paragraph'] },
      { type: 'paragraph', kinds: ['footnote-definition'] },
    ])
    expect(serializeSpikeDocument(doc)).toBe(markdown)
  })

  it('does not treat footnote definitions as link reference definitions', () => {
    const markdown = '[^1]: Footnote\n\n[1]'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(serializeSpikeDocument(doc)).toBe(markdown)
    let linkMarks = 0
    doc.descendants((node) => {
      linkMarks += node.marks.filter((mark) => mark.type.name === 'link').length
      return true
    })
    expect(linkMarks).toBe(0)
  })

  it('parses document-start YAML front matter as a real editable block', () => {
    const markdown = '---\ntitle: Test\ntags: alpha\n---\n\n# after'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(blockSummary(markdown)).toEqual([
      { type: 'yamlBlock', kinds: ['yaml-fence', 'yaml-line', 'yaml-line', 'yaml-fence'] },
      { type: 'paragraph', kinds: ['heading'] },
    ])
    expect(serializeSpikeDocument(doc)).toBe(markdown)
  })

  it('preserves an empty YAML front matter block after typed creation', () => {
    const markdown = '---\n\n---\n\n'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(blockSummary(markdown)).toEqual([
      { type: 'yamlBlock', kinds: ['yaml-fence', 'yaml-line', 'yaml-fence'] },
      { type: 'paragraph', kinds: ['paragraph'] },
    ])
    expect(serializeSpikeDocument(doc)).toBe(markdown)
  })

  it('preserves inline token source in indented list continuation paragraphs', () => {
    const markdown = '- item\n\n  para **bold** [x](u)'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(serializeSpikeDocument(doc)).toBe(markdown)
    const strongText: string[] = []
    let linkMarks = 0
    doc.descendants((node) => {
      if (node.isText && node.marks.some((mark) => mark.type.name === 'strong')) strongText.push(node.text ?? '')
      linkMarks += node.marks.filter((mark) => mark.type.name === 'link').length
      return true
    })
    expect(strongText).toEqual(['bold'])
    expect(linkMarks).toBe(1)
  })

  it('spans inline emphasis across softbreak paragraph lines', () => {
    const markdown = '**abc\ndef**'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(serializeSpikeDocument(doc)).toBe(markdown)
    const strongText: string[] = []
    doc.descendants((node) => {
      if (node.isText && node.marks.some((mark) => mark.type.name === 'strong')) strongText.push(node.text ?? '')
      return true
    })
    expect(strongText).toEqual(['abc', 'def'])
  })

  it('keeps inline markup literal inside simple HTML raw blocks', () => {
    const markdown = '<pre>\n**abc**\n</pre>'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(serializeSpikeDocument(doc)).toBe(markdown)
    let strongMarks = 0
    doc.descendants((node) => {
      strongMarks += node.marks.filter((mark) => mark.type.name === 'strong').length
      return true
    })
    expect(strongMarks).toBe(0)
  })

  it('spans inline strong across a one-space indented soft continuation', () => {
    const markdown = '**abc\n def**'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(serializeSpikeDocument(doc)).toBe(markdown)
    const strongText: string[] = []
    doc.descendants((node) => {
      if (node.isText && node.marks.some((mark) => mark.type.name === 'strong')) strongText.push(node.text ?? '')
      return true
    })
    expect(strongText).toEqual(['abc', ' def'])
  })

  it('keeps an existing four-tilde fence intact when a later blank-line template is marked transient', () => {
    const markdown = '~~~~\ncode\n~~~~\n\n~~~~'
    const doc = spikeDocumentFromMarkdown(markdown, { transientStrikeTemplateLineIndex: 4 })

    expect(doc.firstChild?.type.name).toBe('codeBlock')
    expect(doc.lastChild?.attrs.kind).toBe('paragraph')
    expect(serializeSpikeDocument(doc)).toBe(markdown)
  })

  it('parses four tildes as a fence unless marked as a transient strike template', () => {
    const markdown = '~~~~'
    const doc = spikeDocumentFromMarkdown(markdown)
    const transient = spikeDocumentFromMarkdown(markdown, { transientStrikeTemplateLineIndex: 0 })

    expect(blockSummary(markdown)).toEqual([{ type: 'codeBlock', kinds: ['code-fence'] }])
    expect(serializeSpikeDocument(doc)).toBe(markdown)
    expect(transient.firstChild?.attrs.kind).toBe('paragraph')
    expect(serializeSpikeDocument(transient)).toBe(markdown)
  })

  it('parses spaced star runs as thematic breaks', () => {
    const markdown = '* * *'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(blockSummary(markdown)).toEqual([{ type: 'paragraph', kinds: ['thematic-break'] }])
    expect(serializeSpikeDocument(doc)).toBe(markdown)
  })

  it('keeps a four-star strong template with trailing space editable', () => {
    const markdown = '**** '
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(blockSummary(markdown)).toEqual([{ type: 'paragraph', kinds: ['paragraph'] }])
    expect(serializeSpikeDocument(doc)).toBe(markdown)
  })

  it('preserves an unclosed display math block as math lines', () => {
    const markdown = '$$\n\\alpha+\\beta\nstill math'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(blockSummary(markdown)).toEqual([
      { type: 'mathBlock', kinds: ['math-fence', 'math-line', 'math-line'] },
    ])
    expect(serializeSpikeDocument(doc)).toBe(markdown)
  })

  it('parses strong across a table-cell br softbreak marker', () => {
    const markdown = '| A |\n| --- |\n| x**ab<br />cd** |'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(serializeSpikeDocument(doc)).toBe(markdown)
    const strongText: string[] = []
    doc.descendants((node) => {
      if (node.isText && node.marks.some((mark) => mark.type.name === 'strong')) strongText.push(node.text ?? '')
      return true
    })
    expect(strongText.join('')).toBe('abcd')
  })

  it('keeps the document structure fingerprint stable for HTML breaks', () => {
    const markdown = 'x<br />y'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(documentStructureFingerprint(doc)).toBe(tokenizedStructureFingerprint(markdown))
  })

  it('parses consecutive quote markers as one nested quote prefix', () => {
    const markdown = '>> nested quote'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(blockSummary(markdown)).toEqual([{ type: 'paragraph', kinds: ['quote'] }])
    expect(serializeSpikeDocument(doc)).toBe(markdown)
  })

  it('keeps nested quote fence content inline markup literal', () => {
    const markdown = '> ~~~\n>> ~~~\n> **inside**\n> ~~~'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(serializeSpikeDocument(doc)).toBe(markdown)
    let strongNodes = 0
    doc.descendants((node) => {
      strongNodes += node.marks.filter((mark) => mark.type.name === 'strong').length
      return true
    })
    expect(strongNodes).toBe(0)
  })

  it('parses top-level indented code lines as literal code content', () => {
    const markdown = 'before\n\n    code<br>line\n    next **literal**\n\nafter'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(blockSummary(markdown)).toEqual([
      { type: 'paragraph', kinds: ['paragraph'] },
      { type: 'codeBlock', kinds: ['code-line', 'code-line'] },
      { type: 'paragraph', kinds: ['paragraph'] },
    ])
    expect(serializeSpikeDocument(doc)).toBe(markdown)
    let htmlBreaks = 0
    doc.descendants((node) => {
      htmlBreaks += node.attrs.constructTypes?.filter((type: string) => type === 'htmlBreak').length ?? 0
      return true
    })
    expect(htmlBreaks).toBe(0)
  })

  it('keeps extra-indented lines inside the same indented code block', () => {
    const markdown = '    first\n      indented\n    next **literal**'
    expect(blockSummary(markdown)).toEqual([
      { type: 'codeBlock', kinds: ['code-line', 'code-line', 'code-line'] },
    ])
    expect(serializeSpikeDocument(spikeDocumentFromMarkdown(markdown))).toBe(markdown)
  })

  it('groups blank-line-separated indented chunks into one code block', () => {
    const markdown = '    code\n\n    $$\n    abc\n    $$'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(blockSummary(markdown)).toEqual([
      { type: 'codeBlock', kinds: ['code-line', 'code-line', 'code-line', 'code-line'] },
    ])
    expect(serializeSpikeDocument(doc)).toBe(markdown)
    expect(doc.childCount).toBe(1)
  })

  it('groups indented code across whitespace-only blank separator lines', () => {
    for (const separator of ['   ', '    ', '\t']) {
      const markdown = `    code\n${separator}\n    more`
      const doc = spikeDocumentFromMarkdown(markdown)

      expect(blockSummary(markdown)).toEqual([
        { type: 'codeBlock', kinds: ['code-line', 'code-line'] },
      ])
      expect(serializeSpikeDocument(doc)).toBe(markdown)
      expect(doc.childCount).toBe(1)
    }
  })

  it('keeps math-shaped indented continuation literal after a whitespace-only separator', () => {
    const markdown = '    code\n   \n    $$\n    abc\n    $$'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(blockSummary(markdown)).toEqual([
      { type: 'codeBlock', kinds: ['code-line', 'code-line', 'code-line', 'code-line'] },
    ])
    expect(serializeSpikeDocument(doc)).toBe(markdown)
    expect(doc.childCount).toBe(1)
  })

  it('does not create a text block for whitespace-only paragraph separators', () => {
    const markdown = 'para\n   \nnext'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(blockSummary(markdown)).toEqual([
      { type: 'paragraph', kinds: ['paragraph'] },
      { type: 'paragraph', kinds: ['paragraph'] },
    ])
    expect(serializeSpikeDocument(doc)).toBe(markdown)
  })

  it('keeps whitespace-only lines literal inside fenced code', () => {
    const markdown = '```\n   \n```'

    expect(blockSummary(markdown)).toEqual([
      { type: 'codeBlock', kinds: ['code-fence', 'code-line', 'code-fence'] },
    ])
    expect(serializeSpikeDocument(spikeDocumentFromMarkdown(markdown))).toBe(markdown)
  })

  it('keeps whitespace-only lines literal inside math yaml and html raw containers', () => {
    const cases = [
      { markdown: '$$\n   \n$$', expected: [{ type: 'mathBlock', kinds: ['math-fence', 'math-line', 'math-fence'] }] },
      { markdown: '---\n   \n---', expected: [{ type: 'yamlBlock', kinds: ['yaml-fence', 'yaml-line', 'yaml-fence'] }] },
      { markdown: '<pre>\n   \n</pre>', expected: [
        { type: 'paragraph', kinds: ['html-line'] },
        { type: 'paragraph', kinds: ['html-line'] },
        { type: 'paragraph', kinds: ['html-line'] },
      ] },
    ]

    for (const { markdown, expected } of cases) {
      expect(blockSummary(markdown)).toEqual(expected)
      expect(serializeSpikeDocument(spikeDocumentFromMarkdown(markdown))).toBe(markdown)
    }
  })

  it('treats whitespace-only lines as separators near tables lists and quotes', () => {
    const cases = [
      { markdown: '| a |\n| - |\n   \nnext', expected: [
        { type: 'table', kinds: ['tableRow', 'table-separator'] },
        { type: 'paragraph', kinds: ['paragraph'] },
      ] },
      { markdown: '- item\n   \nnext', expected: [
        { type: 'list', kinds: ['listItem'] },
        { type: 'paragraph', kinds: ['paragraph'] },
      ] },
      { markdown: '> quote\n   \nnext', expected: [
        { type: 'paragraph', kinds: ['quote'] },
        { type: 'paragraph', kinds: ['paragraph'] },
      ] },
    ]

    for (const { markdown, expected } of cases) {
      expect(blockSummary(markdown)).toEqual(expected)
      expect(serializeSpikeDocument(spikeDocumentFromMarkdown(markdown))).toBe(markdown)
    }
  })

  it('exits indented code grouping at an unindented block boundary', () => {
    const markdown = '    code\n\nplain\n\n    more'

    expect(blockSummary(markdown)).toEqual([
      { type: 'codeBlock', kinds: ['code-line'] },
      { type: 'paragraph', kinds: ['paragraph'] },
      { type: 'codeBlock', kinds: ['code-line'] },
    ])
    expect(serializeSpikeDocument(spikeDocumentFromMarkdown(markdown))).toBe(markdown)
  })

  it('parses top-level tab-indented lines as literal code content', () => {
    const markdown = 'before\n\n\tcode<br>line\n\tafter **literal**\n\nafter'
    expect(blockSummary(markdown)).toEqual([
      { type: 'paragraph', kinds: ['paragraph'] },
      { type: 'codeBlock', kinds: ['code-line', 'code-line'] },
      { type: 'paragraph', kinds: ['paragraph'] },
    ])
    expect(serializeSpikeDocument(spikeDocumentFromMarkdown(markdown))).toBe(markdown)
  })

  it('does not treat a single-newline paragraph continuation as indented code', () => {
    const markdown = 'paragraph\n    continuation'
    expect(blockSummary(markdown)).toEqual([{ type: 'paragraph', kinds: ['paragraph'] }, { type: 'paragraph', kinds: ['paragraph'] }])
    expect(serializeSpikeDocument(spikeDocumentFromMarkdown(markdown))).toBe(markdown)
  })

  it('keeps list-like fenced code text inside the code block', () => {
    const markdown = '```\n- not a list\n1. not ordered\n```'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(blockSummary(markdown)).toEqual([
      { type: 'codeBlock', kinds: ['code-fence', 'code-line', 'code-line', 'code-fence'] },
    ])
    expect(serializeSpikeDocument(doc)).toBe(markdown)
  })


  it('keeps mismatched fence markers and list-like content inside fenced code', () => {
    const markdown = '````\n~~~\n9. literal\n`````'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(blockSummary(markdown)).toEqual([
      { type: 'codeBlock', kinds: ['code-fence', 'code-line', 'code-line', 'code-fence'] },
    ])
    expect(serializeSpikeDocument(doc)).toBe(markdown)
  })

  it('does not close paragraph inline strong with fenced code content', () => {
    const markdown = '**abc\n~~~\ndef**\n~~~'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(serializeSpikeDocument(doc)).toBe(markdown)
    let strongMarks = 0
    doc.descendants((node) => {
      strongMarks += node.marks.filter((mark) => mark.type.name === 'strong').length
      return true
    })
    expect(strongMarks).toBe(0)
  })

  it('does not close quote inline strong with fenced code content', () => {
    const markdown = '> **abc\n> ~~~\n> def**\n> ~~~'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(serializeSpikeDocument(doc)).toBe(markdown)
    let strongMarks = 0
    doc.descendants((node) => {
      strongMarks += node.marks.filter((mark) => mark.type.name === 'strong').length
      return true
    })
    expect(strongMarks).toBe(0)
  })

  it('treats fence markers with trailing info text as code content while open', () => {
    const markdown = '1. abc\n   ~~~\n   ~~~info\n   raw\n   ~~~~\n9. next'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(serializeSpikeDocument(doc)).toBe(markdown)
    let sawInfoCodeLine = false
    doc.descendants((node) => {
      if (node.attrs.kind === 'code-line' && node.textContent.includes('~~~info')) sawInfoCodeLine = true
      return true
    })
    expect(sawInfoCodeLine).toBe(true)
  })

  it('does not close a fence with a much deeper indented marker', () => {
    const markdown = '1. abc\n   ~~~\n         ~~~\n   raw\n   ~~~\n9. next'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(serializeSpikeDocument(doc)).toBe(markdown)
    let sawDeepCodeLine = false
    doc.descendants((node) => {
      if (node.attrs.kind === 'code-line' && node.textContent.includes('         ~~~')) sawDeepCodeLine = true
      return true
    })
    expect(sawDeepCodeLine).toBe(true)
  })

  it('preserves an indented quote line inside a list item', () => {
    const markdown = '- parent\n  > quote'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(serializeSpikeDocument(doc)).toBe(markdown)
    let sawQuote = false
    doc.descendants((node) => {
      if (node.type.name === 'paragraph' && node.attrs.kind === 'quote') sawQuote = true
      return true
    })
    expect(sawQuote).toBe(true)
  })

  it('spans inline strong across quote softbreak lines', () => {
    const markdown = '> **abc\n> def**'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(serializeSpikeDocument(doc)).toBe(markdown)
    const strongText: string[] = []
    doc.descendants((node) => {
      if (node.isText && node.marks.some((mark) => mark.type.name === 'strong')) strongText.push(node.text ?? '')
      return true
    })
    expect(strongText).toEqual(['abc', 'def'])
  })

  it('preserves a link split across a list continuation boundary', () => {
    const markdown = '- [abc\n  ](u) tail'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(serializeSpikeDocument(doc)).toBe(markdown)
  })

  it('spans inline strong from a list item into an indented continuation', () => {
    const markdown = '- **abc\n  def**'
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(serializeSpikeDocument(doc)).toBe(markdown)
    const strongText: string[] = []
    doc.descendants((node) => {
      if (node.isText && node.marks.some((mark) => mark.type.name === 'strong')) strongText.push(node.text ?? '')
      return true
    })
    expect(strongText).toEqual(['abc', 'def'])
  })

  it('preserves an empty indented quote marker inside a list item', () => {
    const markdown = '- parent\n  > '
    const doc = spikeDocumentFromMarkdown(markdown)

    expect(serializeSpikeDocument(doc)).toBe(markdown)
    let quote: { prefix?: string, text?: string } | null = null
    doc.descendants((node) => {
      if (node.type.name === 'paragraph' && node.attrs.kind === 'quote') quote = { prefix: node.attrs.prefix, text: node.textContent }
      return true
    })
    expect(quote).toEqual({ prefix: '  > ', text: '' })
  })
})
