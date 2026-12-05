import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { unified } from 'unified'
import remarkParse from 'remark-parse'


const prototypeRoot = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({ root: prototypeRoot, server: { host: '127.0.0.1', strictPort: false }, logLevel: 'silent' })
const { serializeSpikeDocument, spikeDocumentFromMarkdown } = await vite.ssrLoadModule('/src/lib/singleParagraphTokenSpike.ts')

const cases = [
  {
    id: 'indented-code-three-space-blank-separator',
    markdown: '    code\n   \n    more',
    expectedTopLevel: ['codeBlock'],
    expectedKinds: [['code-line', 'code-line']],
    note: '0-3 spaces on a whitespace-only line still form a blank separator inside indented code.',
  },
  {
    id: 'indented-code-four-space-blank-separator',
    markdown: '    code\n    \n    more',
    expectedTopLevel: ['codeBlock'],
    expectedKinds: [['code-line', 'code-line']],
    note: 'Four-space whitespace-only separator is treated as blank continuation whitespace, not a text row.',
  },
  {
    id: 'indented-code-tab-blank-separator',
    markdown: '    code\n\t\n    more',
    expectedTopLevel: ['codeBlock'],
    expectedKinds: [['code-line', 'code-line']],
    note: 'Tab-only whitespace separator remains byte-preserving blank continuation whitespace.',
  },
  {
    id: 'indented-code-whitespace-separator-keeps-math-shaped-lines-literal',
    markdown: '    code\n   \n    $$\n    abc\n    $$',
    expectedTopLevel: ['codeBlock'],
    expectedKinds: [['code-line', 'code-line', 'code-line', 'code-line']],
    note: 'Math-shaped lines remain literal inside the grouped indented code block.',
  },
  {
    id: 'ordinary-paragraph-whitespace-separator',
    markdown: 'para\n   \nnext',
    expectedTopLevel: ['paragraph', 'paragraph'],
    note: 'Whitespace-only line separates two paragraphs without becoming a third text block.',
  },
  {
    id: 'paragraph-whitespace-separator-before-indented-code',
    markdown: 'para\n   \n    code',
    expectedTopLevel: ['paragraph', 'codeBlock'],
    note: 'A whitespace-only blank line allows indented code to start after a paragraph boundary.',
  },
  {
    id: 'fenced-code-whitespace-line-stays-literal',
    markdown: '```\n   \n```',
    expectedTopLevel: ['codeBlock'],
    expectedKinds: [['code-fence', 'code-line', 'code-fence']],
    note: 'Whitespace-only lines are literal content inside fenced code.',
  },
  {
    id: 'math-whitespace-line-stays-literal',
    markdown: '$$\n   \n$$',
    expectedTopLevel: ['mathBlock'],
    expectedKinds: [['math-fence', 'math-line', 'math-fence']],
    note: 'Whitespace-only lines are literal content inside display math.',
  },
  {
    id: 'yaml-whitespace-line-stays-literal',
    markdown: '---\n   \n---',
    expectedTopLevel: ['yamlBlock'],
    expectedKinds: [['yaml-fence', 'yaml-line', 'yaml-fence']],
    note: 'Whitespace-only lines are literal content inside YAML front matter.',
  },
  {
    id: 'html-whitespace-line-stays-literal',
    markdown: '<pre>\n   \n</pre>',
    expectedTopLevel: ['paragraph', 'paragraph', 'paragraph'],
    expectedKinds: [['text'], ['text'], ['text']],
    note: 'Whitespace-only lines remain editable literal lines inside HTML raw blocks.',
  },
  {
    id: 'table-whitespace-separator-ends-table',
    markdown: '| a |\n| - |\n   \nnext',
    expectedTopLevel: ['table', 'paragraph'],
    note: 'Whitespace-only blank line ends a table without becoming a row or text block.',
  },
  {
    id: 'list-whitespace-separator-ends-item',
    markdown: '- item\n   \nnext',
    expectedTopLevel: ['list', 'paragraph'],
    note: 'Whitespace-only blank line separates a list from the following paragraph.',
  },
  {
    id: 'quote-whitespace-separator-ends-quote',
    markdown: '> quote\n   \nnext',
    expectedTopLevel: ['paragraph', 'paragraph'],
    note: 'Whitespace-only blank line separates quote and paragraph blocks without a false text block.',
  },
]

function cloneSummary(markdown) {
  const doc = spikeDocumentFromMarkdown(markdown)
  const blocks = []
  doc.forEach((node) => {
    const kinds = []
    node.forEach((child) => kinds.push(child.attrs.kind ?? child.type.name))
    blocks.push({ type: node.type.name, kind: node.attrs.kind, kinds })
  })
  return { blocks, serialized: serializeSpikeDocument(doc), roundtrip: serializeSpikeDocument(doc) === markdown, childCount: doc.childCount }
}

function referenceSummary(markdown) {
  const ast = unified().use(remarkParse).parse(markdown)
  return ast.children.map((node) => ({ type: node.type, value: 'value' in node ? node.value : undefined }))
}

const results = cases.map((probeCase) => {
  const clone = cloneSummary(probeCase.markdown)
  const reference = referenceSummary(probeCase.markdown)
  const topLevelPass = clone.blocks.map((block) => block.type).join('|') === probeCase.expectedTopLevel.join('|')
  const kindsPass = !probeCase.expectedKinds || clone.blocks.map((block) => block.kinds.join('|')).join('||') === probeCase.expectedKinds.map((kinds) => kinds.join('|')).join('||')
  return {
    ...probeCase,
    reference,
    clone,
    pass: topLevelPass && kindsPass && clone.roundtrip,
  }
})

const output = {
  metadata: {
    probe: 'phase11-whitespace-only-blank-separators',
    semantics: 'CommonMark blank lines may contain spaces or tabs. remark-parse reference results show indented chunks separated by whitespace-only blank lines as one code value; clone preserves exact whitespace bytes rather than normalizing them.',
  },
  results,
}
await vite.close()
writeFileSync(resolve(prototypeRoot, '../evidence/whitespace-blank-probe.json'), JSON.stringify(output, null, 2))
const failed = results.filter((result) => !result.pass)
console.log(`whitespace blank probe: ${results.length - failed.length}/${results.length} pass`)
if (failed.length) throw new Error(`whitespace blank probe failures: ${failed.map((result) => result.id).join(', ')}`)
