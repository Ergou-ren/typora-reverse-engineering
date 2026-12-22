// Unit tests for shared WikiLink Lezer AST parsing and pure resolver helpers
// (ADR 0017 §2.1, Issue #177).
import { describe, it, expect } from 'vitest'
import { parser } from '@lezer/markdown'
import { sharedMarkdownExtensions } from './parserConfig'
import {
  createWikiLinkLookup,
  extractAllHeadingsFromSource,
  findHeadingLine,
  parseWikiLinkRaw,
  relativeExportWikiHref,
  resolveWikiLinkTarget,
  shortestUniqueWikiTarget,
  slugifyHeading,
} from './wikilink'
import type { WorkspaceFile } from '../../shell/workspaceFiles'

const mdParser = parser.configure(sharedMarkdownExtensions)

function findWikiNodes(src: string): { text: string; children: string[] }[] {
  const tree = mdParser.parse(src)
  const out: { text: string; children: string[] }[] = []
  tree.iterate({
    enter(node) {
      if (node.name === 'WikiLink') {
        const kids: string[] = []
        for (let c = node.node.firstChild; c; c = c.nextSibling) {
          kids.push(`${c.name}:${src.slice(c.from, c.to)}`)
        }
        out.push({ text: src.slice(node.from, node.to), children: kids })
        return false
      }
    },
  })
  return out
}

describe('WikiLink shared Lezer grammar (ADR 0017 §2.1)', () => {
  it('parses all five valid single-line WikiLink forms with exact AST children', () => {
    const cases = [
      {
        src: 'See [[Design Doc]] now.',
        children: ['WikiLinkMark:[[', 'WikiLinkTarget:Design Doc', 'WikiLinkMark:]]'],
      },
      {
        src: 'See [[Design Doc|设计文档]].',
        children: [
          'WikiLinkMark:[[',
          'WikiLinkTarget:Design Doc',
          'WikiLinkMark:|',
          'WikiLinkAlias:设计文档',
          'WikiLinkMark:]]',
        ],
      },
      {
        src: 'See [[Design Doc#架构概览]].',
        children: [
          'WikiLinkMark:[[',
          'WikiLinkTarget:Design Doc',
          'WikiLinkMark:#',
          'WikiLinkHeading:架构概览',
          'WikiLinkMark:]]',
        ],
      },
      {
        src: 'See [[Design Doc#架构概览|概览]].',
        children: [
          'WikiLinkMark:[[',
          'WikiLinkTarget:Design Doc',
          'WikiLinkMark:#',
          'WikiLinkHeading:架构概览',
          'WikiLinkMark:|',
          'WikiLinkAlias:概览',
          'WikiLinkMark:]]',
        ],
      },
      {
        src: 'Jump to [[#本文件标题]] and [[#本文件标题|这里]].',
        children: [
          'WikiLinkMark:[[',
          'WikiLinkMark:#',
          'WikiLinkHeading:本文件标题',
          'WikiLinkMark:]]',
        ],
      },
    ]

    for (const c of cases) {
      const nodes = findWikiNodes(c.src)
      expect(nodes.length).toBeGreaterThanOrEqual(1)
      expect(nodes[0].children).toEqual(c.children)
    }
    expect(findWikiNodes('Jump to [[#本文件标题]] and [[#本文件标题|这里]].')).toHaveLength(2)
  })

  it('rejects empty targets, cross-line spans, embeds ![[...]], triple brackets, and code/math contexts', () => {
    expect(findWikiNodes('[[]] [[   ]] [[|alias]] [[#]] [[#|a]] [[note|]]')).toEqual([])
    expect(findWikiNodes('[[line1\nline2]]')).toEqual([])
    expect(findWikiNodes('![[embed-note]]')).toEqual([])
    expect(findWikiNodes('[[[triple]]]')).toEqual([])
    expect(findWikiNodes('`[[inline-code]]`')).toEqual([])
    expect(findWikiNodes('```md\n[[fenced-code]]\n```')).toEqual([])
    expect(findWikiNodes('$[[inline-math]]$')).toEqual([])
    expect(findWikiNodes('$$\n[[block-math]]\n$$')).toEqual([])
  })
})

describe('resolveWikiLinkTarget & disambiguation (ADR 0017 §2.1)', () => {
  const wsFiles: WorkspaceFile[] = [
    { path: '/ws/intro.md', relPath: 'intro.md', name: 'intro.md' },
    { path: '/ws/docs/intro.md', relPath: 'docs/intro.md', name: 'intro.md' },
    { path: '/ws/docs/guide/intro.md', relPath: 'docs/guide/intro.md', name: 'intro.md' },
    { path: '/ws/docs/api.md', relPath: 'docs/api.md', name: 'api.md' },
    { path: '/ws/notes/架构.md', relPath: 'notes/架构.md', name: '架构.md' },
    { path: '/ws/readme.pdf', relPath: 'readme.pdf', name: 'readme.pdf' },
  ]

  it('resolves same-file [[#heading]] as self', () => {
    const parsed = parseWikiLinkRaw('[[#Section One]]')!
    const res = resolveWikiLinkTarget(parsed, {
      docPath: '/ws/docs/api.md',
      workspaceFiles: wsFiles,
      workspaceRoot: '/ws',
    })
    expect(res).toEqual({ status: 'self', heading: 'Section One' })
  })

  it('resolves unique basename case-insensitively and ignores non-Markdown files', () => {
    const api = resolveWikiLinkTarget(parseWikiLinkRaw('[[API#Auth]]')!, {
      docPath: '/ws/intro.md',
      workspaceFiles: wsFiles,
      workspaceRoot: '/ws',
    })
    expect(api.status).toBe('resolved')
    if (api.status === 'resolved') {
      expect(api.path).toBe('/ws/docs/api.md')
      expect(api.heading).toBe('Auth')
      expect(api.ambiguous).toBe(false)
    }

    const pdf = resolveWikiLinkTarget(parseWikiLinkRaw('[[readme]]')!, {
      docPath: '/ws/intro.md',
      workspaceFiles: wsFiles,
      workspaceRoot: '/ws',
    })
    expect(pdf.status).toBe('missing')
  })

  it('disambiguates duplicate basenames by same-dir -> shortest relPath -> lexicographical', () => {
    const fromDocs = resolveWikiLinkTarget(parseWikiLinkRaw('[[intro]]')!, {
      docPath: '/ws/docs/api.md',
      workspaceFiles: wsFiles,
      workspaceRoot: '/ws',
    })
    expect(fromDocs.status).toBe('resolved')
    if (fromDocs.status === 'resolved') {
      expect(fromDocs.path).toBe('/ws/docs/intro.md')
      expect(fromDocs.ambiguous).toBe(true)
      expect(fromDocs.candidates).toHaveLength(3)
    }

    const fromNotes = resolveWikiLinkTarget(parseWikiLinkRaw('[[intro]]')!, {
      docPath: '/ws/notes/架构.md',
      workspaceFiles: wsFiles,
      workspaceRoot: '/ws',
    })
    expect(fromNotes.status).toBe('resolved')
    if (fromNotes.status === 'resolved') {
      expect(fromNotes.path).toBe('/ws/intro.md')
      expect(fromNotes.ambiguous).toBe(true)
    }
  })

  it('resolves slash-containing targets relative to current doc first, then workspace root', () => {
    const byRoot = resolveWikiLinkTarget(parseWikiLinkRaw('[[docs/guide/intro]]')!, {
      docPath: '/ws/notes/架构.md',
      workspaceFiles: wsFiles,
      workspaceRoot: '/ws',
    })
    expect(byRoot.status).toBe('resolved')
    if (byRoot.status === 'resolved') {
      expect(byRoot.path).toBe('/ws/docs/guide/intro.md')
    }

    const byRel = resolveWikiLinkTarget(parseWikiLinkRaw('[[guide/intro]]')!, {
      docPath: '/ws/docs/api.md',
      workspaceFiles: wsFiles,
      workspaceRoot: '/ws',
    })
    expect(byRel.status).toBe('resolved')
    if (byRel.status === 'resolved') {
      expect(byRel.path).toBe('/ws/docs/guide/intro.md')
    }
  })

  it('computes safe suggestedPath for missing notes and blocks .. / absolute path traversal', () => {
    const missing = resolveWikiLinkTarget(parseWikiLinkRaw('[[New Idea]]')!, {
      docPath: '/ws/docs/api.md',
      workspaceFiles: wsFiles,
      workspaceRoot: '/ws',
    })
    expect(missing).toEqual({
      status: 'missing',
      suggestedPath: '/ws/docs/New Idea.md',
      displayName: 'New Idea.md',
      initialTitle: 'New Idea',
      unsafePath: false,
    })

    for (const bad of [
      '[[../outside]]',
      '[[docs/../../etc/passwd]]',
      '[[/etc/passwd]]',
      '[[C:/win]]',
      '[[docs/]]',
      '[[.]]',
      '[[docs/./note]]',
    ]) {
      const res = resolveWikiLinkTarget(parseWikiLinkRaw(bad)!, {
        docPath: '/ws/docs/api.md',
        workspaceFiles: wsFiles,
        workspaceRoot: '/ws',
      })
      expect(res.status).toBe('missing')
      if (res.status === 'missing') {
        expect(res.unsafePath).toBe(true)
        expect(res.suggestedPath).toBeNull()
      }
    }
  })

  it('computes shortestUniqueWikiTarget and round-trips cleanly from every workspace doc via resolver and O(1) lookup', () => {
    const mdFiles = wsFiles.filter((f) => f.name.endsWith('.md'))
    expect(shortestUniqueWikiTarget(wsFiles[3], mdFiles)).toBe('api')
    expect(shortestUniqueWikiTarget(wsFiles[0], mdFiles)).toBe('intro')
    expect(shortestUniqueWikiTarget(wsFiles[1], mdFiles)).toBe('docs/intro')
    expect(shortestUniqueWikiTarget(wsFiles[2], mdFiles)).toBe('docs/guide/intro')

    const lookup = createWikiLinkLookup(wsFiles, '/ws', 'mac')
    // Closed-loop check: every disambiguated target resolves back to the exact file from root and nested docs.
    for (const sourceDoc of ['/ws/intro.md', '/ws/docs/api.md', '/ws/notes/架构.md']) {
      for (const targetFile of [wsFiles[1], wsFiles[2], wsFiles[3]]) {
        const inserted = shortestUniqueWikiTarget(targetFile, mdFiles)
        const parsed = parseWikiLinkRaw(`[[${inserted}]]`)!
        const res = resolveWikiLinkTarget(parsed, {
          docPath: sourceDoc,
          workspaceFiles: wsFiles,
          workspaceRoot: '/ws',
          os: 'mac',
        })
        expect(res.status).toBe('resolved')
        if (res.status === 'resolved') {
          expect(res.path).toBe(targetFile.path)
        }
        expect(lookup.exists(parsed, sourceDoc)).toBe(true)
      }
    }

    expect(lookup.exists(parseWikiLinkRaw('[[#Local]]')!, '/ws/intro.md')).toBe(true)
    expect(lookup.exists(parseWikiLinkRaw('[[Nonexistent]]')!, '/ws/intro.md')).toBe(false)
    expect(lookup.exists(parseWikiLinkRaw('[[../outside]]')!, '/ws/docs/api.md')).toBe(false)
  })

  it('extracts H1-H6 headings skipping code/math and matches raw title or Unicode slug', () => {
    const md = [
      '# Top Title',
      '```md',
      '## Fake Heading In Code',
      '```',
      '$$',
      '## Fake Heading In Math',
      '$$',
      '## 架构与设计 Overview',
      'Setext Sub',
      '----------',
      '#### Deep Level Four',
    ].join('\n')

    const headings = extractAllHeadingsFromSource(md)
    expect(headings.map((h) => [h.level, h.title, h.line])).toEqual([
      [1, 'Top Title', 1],
      [2, '架构与设计 Overview', 8],
      [2, 'Setext Sub', 9],
      [4, 'Deep Level Four', 11],
    ])
    expect(findHeadingLine(headings, '架构与设计 overview')).toBe(8)
    expect(findHeadingLine(headings, slugifyHeading('架构与设计 Overview'))).toBe(8)
    expect(findHeadingLine(headings, 'deep-level-four')).toBe(11)
    expect(findHeadingLine(headings, 'Fake Heading In Code')).toBeNull()
  })

  it('computes relative HTML export hrefs with heading slugs', () => {
    expect(relativeExportWikiHref('/ws/docs/api.md', '/ws/notes/架构.md', '核心 流程')).toBe(
      '../notes/架构.html#核心-流程',
    )
    expect(relativeExportWikiHref('/ws/docs/api.md', '/ws/docs/intro.md', null)).toBe('intro.html')
  })
})
