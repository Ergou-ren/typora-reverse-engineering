// @vitest-environment jsdom
// Unit & shell integration tests for MindMap <-> Markdown one-way interop,
// offline SVG/PNG export, `.mindmap` local links, and single-step undo
// (ADR 0021 3A, Issue #211).
import { undo } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { browserPlatform } from '../../platform/browser'
import type { Platform } from '../../platform/types'
import { CardManager } from '../../shell/cardManager'
import { registerModule, resetModulesForTests } from '../../shell/modules'
import type { CardContext } from '../../shell/types'
import { MarkdownCard } from '../markdown/card'
import { markdownModuleDefinition } from '../markdown/module'
import { resolveImageSrc } from '../markdown/images'
import { linkDestAtPos, parseMarkdownLinkTarget } from '../markdown/links'
import { MindMapCard } from './card'
import { mindmapCommands } from './commands'
import {
  DEFAULT_MINDMAP_SVG_PALETTE,
  escapeMarkdownInline,
  extractMarkdownHeadings,
  formatMindMapEmbedMarkdown,
  formatMindMapExportFileName,
  markdownHeadingsToMindMap,
  mindMapFileStem,
  mindMapToMarkdownOutline,
  renderMindMapToSvg,
} from './convert'
import { addChild, createDefaultMindMapDocument, toggleCollapse } from './model'
import { mindmapModuleDefinition } from './module'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// CodeMirror 6 calls `Range.prototype.getClientRects` during layout measurement in jsdom.
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null }) as unknown as DOMRectList
}
if (typeof Range !== 'undefined' && !Range.prototype.getBoundingClientRect) {
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0)
}

function makePlatform(overrides: Partial<Platform> = {}): Platform {
  return {
    ...browserPlatform,
    ...overrides,
  }
}

afterEach(() => {
  resetModulesForTests()
  document.body.innerHTML = ''
})

describe('Markdown headings -> MindMap one-way converter', () => {
  it('uses a single H1 as root, attaches H2-H6 hierarchically, and skips fenced code & YAML frontmatter', () => {
    const md = [
      '---',
      'title: Ignored Frontmatter',
      '# Not a heading inside YAML',
      '---',
      '',
      '# System Architecture ###',
      '',
      '```markdown',
      '# Fake Heading in Backticks',
      '## Fake Subheading',
      '```',
      '',
      '~~~sh',
      '# Fake shell comment heading',
      '~~~',
      '',
      '## Storage Layer',
      '### SQLite Index',
      '### Atomic Writes',
      '## Renderer',
      '#### Skipped H3 -> H4 Child',
    ].join('\n')

    const headings = extractMarkdownHeadings(md)
    expect(headings).toEqual([
      { level: 1, text: 'System Architecture' },
      { level: 2, text: 'Storage Layer' },
      { level: 3, text: 'SQLite Index' },
      { level: 3, text: 'Atomic Writes' },
      { level: 2, text: 'Renderer' },
      { level: 4, text: 'Skipped H3 -> H4 Child' },
    ])

    const { doc, headingCount } = markdownHeadingsToMindMap(md, 'Fallback Doc')
    expect(headingCount).toBe(6)
    expect(doc.version).toBe(1)
    expect(doc.root.text).toBe('System Architecture')
    expect(doc.root.children.map((c) => c.text)).toEqual(['Storage Layer', 'Renderer'])
    expect(doc.root.children[0].children.map((c) => c.text)).toEqual([
      'SQLite Index',
      'Atomic Writes',
    ])
    expect(doc.root.children[1].children.map((c) => c.text)).toEqual(['Skipped H3 -> H4 Child'])
  })

  it('uses fallbackTitle as root for multiple H1s, no H1s, or empty documents', () => {
    // Multiple H1s
    const multiH1 = '# Part One\n## Detail A\n# Part Two\n## Detail B\n'
    const rMulti = markdownHeadingsToMindMap(multiH1, 'Book Outline')
    expect(rMulti.headingCount).toBe(4)
    expect(rMulti.doc.root.text).toBe('Book Outline')
    expect(rMulti.doc.root.children.map((c) => c.text)).toEqual(['Part One', 'Part Two'])
    expect(rMulti.doc.root.children[0].children[0].text).toBe('Detail A')

    // No H1 (starts at H2, skips to H4)
    const noH1 = '## Overview\n#### Deep Note\n## Next Steps\n'
    const rNoH1 = markdownHeadingsToMindMap(noH1, 'Notes')
    expect(rNoH1.doc.root.text).toBe('Notes')
    expect(rNoH1.doc.root.children.map((c) => c.text)).toEqual(['Overview', 'Next Steps'])
    expect(rNoH1.doc.root.children[0].children[0].text).toBe('Deep Note')

    // Empty / headingless document
    const rEmpty = markdownHeadingsToMindMap('Just plain paragraphs.\nNo headings here.', 'Scratch')
    expect(rEmpty.headingCount).toBe(0)
    expect(rEmpty.doc.root.text).toBe('Scratch')
    expect(rEmpty.doc.root.children).toEqual([])
  })
})

describe('MindMap -> Markdown outline & offline SVG serialization', () => {
  it('exports nested Markdown outline in list and headings styles with proper special character escaping', () => {
    let doc = createDefaultMindMapDocument('Roadmap *v0.9* [Draft]', 'right')
    doc = addChild(doc, 'root', 'Track A: `CSV` & <Excel>', 'a').doc
    doc = addChild(doc, 'a', '# Formula Guard\nLine 2', 'a1').doc
    doc = addChild(doc, 'root', 'Track C: Mind Map', 'c').doc

    expect(escapeMarkdownInline('a *b* [c] <d>')).toBe('a \\*b\\* \\[c\\] \\<d\\>')

    const listMd = mindMapToMarkdownOutline(doc, 'list')
    expect(listMd).toBe(
      [
        '# Roadmap \\*v0.9\\* \\[Draft\\]',
        '',
        '- Track A: \\`CSV\\` & \\<Excel\\>',
        '  - \\# Formula Guard Line 2',
        '- Track C: Mind Map',
        '',
      ].join('\n'),
    )

    const headingMd = mindMapToMarkdownOutline(doc, 'headings')
    expect(headingMd).toContain('# Roadmap \\*v0.9\\* \\[Draft\\]')
    expect(headingMd).toContain('## Track A: \\`CSV\\` & \\<Excel\\>')
    expect(headingMd).toContain('### \\# Formula Guard Line 2')
    expect(headingMd).toContain('## Track C: Mind Map')
  })

  it('renders standalone offline SVG with valid viewBox, XML-escaped text, collapsed badge, and zero scripts/external URLs', () => {
    let doc = createDefaultMindMapDocument('Pica <v0.9> & "MindMap"', 'balanced')
    doc = addChild(doc, 'root', 'Visible Branch', 'b1').doc
    doc = addChild(doc, 'root', 'Collapsed Parent', 'b2').doc
    doc = addChild(doc, 'b2', 'Hidden Child 1', 'h1').doc
    doc = addChild(doc, 'b2', 'Hidden Child 2', 'h2').doc
    doc = toggleCollapse(doc, 'b2').doc

    const { svg, width, height } = renderMindMapToSvg(doc, DEFAULT_MINDMAP_SVG_PALETTE)
    expect(width).toBeGreaterThan(100)
    expect(height).toBeGreaterThan(60)
    expect(svg.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true)
    expect(svg).toMatch(
      /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="-?\d+ -?\d+ \d+ \d+"/,
    )
    expect(svg).toContain('Pica &lt;v0.9&gt; &amp; &quot;MindMap&quot;')
    expect(svg).toContain('Visible Branch')
    expect(svg).toContain('Collapsed Parent')
    expect(svg).toContain('+2')
    expect(svg).not.toContain('Hidden Child 1')
    expect(svg).not.toMatch(/<script/i)
    expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org)/i)
  })

  it('formats filenames and embed snippets cleanly', () => {
    expect(mindMapFileStem('/ws/maps/plan.mindmap', 'untitled')).toBe('plan')
    expect(mindMapFileStem(null, 'untitled')).toBe('untitled')
    expect(formatMindMapExportFileName('/ws/maps/plan.mindmap', 'svg', 'untitled')).toBe('plan.svg')
    expect(formatMindMapExportFileName('/ws/maps/plan.mindmap', 'png', 'untitled')).toBe('plan.png')
    expect(
      formatMindMapEmbedMarkdown({
        svgRelPath: 'assets/plan.svg',
        altText: 'plan',
        sourceRelPath: 'maps/plan.mindmap',
        editLinkLabel: 'Edit Mind Map',
      }),
    ).toBe('![plan](assets/plan.svg)\n\n[Edit Mind Map](maps/plan.mindmap)')
  })
})

describe('MindMap C2 Shell closed-loop: SVG embed + single undo, .mindmap links, standalone exports & commands', () => {
  it.each(['plan', '公用#02', '组件图 (v2)', '进度 50% (v%23)'])(
    'reopens the original map from the generated link for %s',
    async (stem) => {
      const mdPath = '/ws/notes.md'
      const source = `/ws/maps/${stem}.mindmap`
      const platform = makePlatform({
        readTextFile: async (path) =>
          path === mdPath ? '' : JSON.stringify(createDefaultMindMapDocument('Plan Map', 'right')),
        importImage: async (_, __, fileName) => `assets/${fileName}`,
      })
      registerModule({
        id: 'markdown',
        fileExtensions: ['md'],
        definition: markdownModuleDefinition(),
      })
      registerModule({
        id: 'mindmap',
        fileExtensions: ['mindmap'],
        definition: mindmapModuleDefinition(),
      })
      const manager = new CardManager({ platform, notify: vi.fn() })
      try {
        const md = (await manager.open(mdPath, { mode: 'replace' })) as MarkdownCard
        const map = (await manager.open(source, { mode: 'split' })) as MindMapCard
        expect(await map.exportSvgToMarkdown()).toBe(true)
        const state = md.view.state
        const hit = linkDestAtPos(state, state.doc.toString().indexOf('.mindmap'))
        expect(hit?.source).toBe('inline')
        const target = await parseMarkdownLinkTarget(hit!.rawDest, mdPath, 'mac')
        expect(target).toEqual({ kind: 'mindmap', path: source })
        const url = syntaxTree(state)
          .topNode.getChild('Paragraph')!
          .getChild('Image')!
          .getChild('URL')!
        const dest = state.sliceDoc(url.from, url.to)
        expect(dest).not.toContain('#')
        expect(resolveImageSrc(dest, mdPath)).toEqual({
          kind: 'local',
          path: `/ws/assets/${stem}.svg`,
        })

        await manager.collapse(map)
        expect(manager.isStashed(map)).toBe(true)
        if (target.kind !== 'mindmap') throw new Error('Missing source link')
        await manager.openLink(target)
        expect(manager.isStashed(map)).toBe(false)
        expect(manager.focused).toBe(map)
        expect(undo(md.view)).toBe(true)
        expect(md.view.state.doc.toString()).toBe('')
      } finally {
        act(() => {
          for (const card of manager.cards) card.dispose()
        })
      }
    },
  )

  it('embeds SVG into Markdown with single-step undo, opens .mindmap links, and exports standalone SVG/PNG/Markdown outline', async () => {
    const importedAssets = new Map<string, Uint8Array>()
    const writtenText = new Map<string, string>()
    const writtenBin = new Map<string, Uint8Array>()
    let dialogReturn: string | null = '/outside/granted/export.svg'

    const platform = makePlatform({
      importImage: vi.fn(
        async (_docPath: string, bytes: Uint8Array, fileName: string | null, _mime: string) => {
          const rel = `assets/${fileName ?? 'image.svg'}`
          importedAssets.set(rel, bytes)
          return rel
        },
      ),
      saveExportDialog: vi.fn(async () => dialogReturn),
      writeTextFile: vi.fn(async (p: string, text: string) => {
        writtenText.set(p, text)
      }),
      writeBinaryFile: vi.fn(async (p: string, bytes: Uint8Array) => {
        writtenBin.set(p, bytes)
      }),
      readTextFile: vi.fn(async (p: string) => {
        if (p === '/ws/notes.md') return '# Notes\n\nBody text.\n'
        if (p === '/ws/maps/plan.mindmap') {
          return JSON.stringify(createDefaultMindMapDocument('Plan Map', 'right'))
        }
        throw new Error(`Access denied: ${p}`)
      }),
    })

    registerModule({
      id: 'markdown',
      fileExtensions: ['md', 'markdown'],
      definition: markdownModuleDefinition(),
    })
    const fakePngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])
    registerModule({
      id: 'mindmap',
      fileExtensions: ['mindmap'],
      definition: mindmapModuleDefinition({
        svgToPngBytes: vi.fn(async () => fakePngBytes),
      }),
    })

    const notices: Array<{ level: string; message: string }> = []
    const manager = new CardManager({
      platform,
      notify: (level, message) => notices.push({ level, message }),
    })

    const mdCard = (await manager.open('/ws/notes.md', { mode: 'replace' })) as MarkdownCard
    expect(mdCard).toBeTruthy()
    const mmCard = (await manager.open('/ws/maps/plan.mindmap', { mode: 'split' })) as MindMapCard
    expect(mmCard).toBeTruthy()

    // 1. Export SVG & Insert into Markdown -> writes assets/plan.svg & inserts snippet
    const okEmbed = await mmCard.exportSvgToMarkdown()
    expect(okEmbed).toBe(true)
    const svgBytes = importedAssets.get('assets/plan.svg')
    expect(svgBytes).toBeTruthy()
    const svgText = new TextDecoder().decode(svgBytes!)
    expect(svgText).toContain('<svg')
    expect(svgText).toContain('Plan Map')

    const mdAfterInsert = mdCard.view.state.doc.toString()
    expect(mdAfterInsert).toContain('![plan](assets/plan.svg)')
    expect(mdAfterInsert).toMatch(/\[(Edit Mind Map|编辑导图)\]\(maps\/plan\.mindmap\)/)

    // Single-step undo reverts the entire mind map embed cleanly
    undo(mdCard.view)
    expect(mdCard.view.state.doc.toString()).toBe('# Notes\n\nBody text.\n')

    // 2. `.mindmap` link parsing & opening via CardManager (restores from Shelf too)
    const parsedLink = await parseMarkdownLinkTarget('maps/plan.mindmap', '/ws/notes.md', 'mac')
    expect(parsedLink).toEqual({ kind: 'mindmap', path: '/ws/maps/plan.mindmap' })

    // Stash mmCard into shelf, then open via openLink -> restores & focuses mmCard
    await manager.collapse(mmCard)
    expect(manager.isStashed(mmCard)).toBe(true)
    await manager.openLink({ path: '/ws/maps/plan.mindmap' })
    expect(manager.isStashed(mmCard)).toBe(false)
    expect(manager.focused).toBe(mmCard)

    // Unauthorized `.mindmap` path is rejected without crashing
    const beforeCards = manager.cards.length
    await manager.openLink({ path: '/etc/secret.mindmap' })
    expect(manager.cards.length).toBe(beforeCards)

    // 3. Standalone SVG & PNG export preserve exact dialog-returned `chosen` path
    dialogReturn = '/outside/granted/custom-diagram.svg'
    expect(await mmCard.exportSvgToFile()).toBe(true)
    expect(writtenText.get('/outside/granted/custom-diagram.svg')).toContain('Plan Map')

    dialogReturn = '/outside/granted/custom-diagram.png'
    expect(await mmCard.exportPngToFile()).toBe(true)
    expect(writtenBin.get('/outside/granted/custom-diagram.png')).toEqual(fakePngBytes)

    // 4. One-way export to Markdown outline opens a NEW untitled Markdown card without modifying notes.md
    const countBeforeMdExport = manager.cards.length
    expect(await mmCard.exportToMarkdownOutline()).toBe(true)
    expect(manager.cards.length).toBe(countBeforeMdExport + 1)
    const exportedMdCard = manager.focused as MarkdownCard
    expect(exportedMdCard.kind).toBe('markdown')
    expect(exportedMdCard.path()).toBeNull()
    expect(exportedMdCard.view.state.doc.toString()).toContain('# Plan Map')
    expect(mdCard.view.state.doc.toString()).toBe('# Notes\n\nBody text.\n')

    // 5. Guards when no Markdown card or untitled Markdown card is open
    const noMdNotices: Array<{ level: string; message: string }> = []
    const standaloneCtx: CardContext = {
      platform,
      notify: (level, message) => noMdNotices.push({ level, message }),
      lastMarkdownCardPath: () => undefined,
    }
    const standalone = new MindMapCard(standaloneCtx, { path: null })
    expect(await standalone.exportSvgToMarkdown()).toBe(false)
    expect(noMdNotices.some((n) => n.level === 'warning')).toBe(true)

    const untitledMdCtx: CardContext = {
      platform,
      notify: (level, message) => noMdNotices.push({ level, message }),
      lastMarkdownCardPath: () => null,
    }
    const standalone2 = new MindMapCard(untitledMdCtx, { path: null })
    expect(await standalone2.exportSvgToMarkdown()).toBe(false)

    // 6. Commands descriptor check (all 5 new commands registered with pinyin keywords)
    const fromMdSpy = vi.fn()
    const { commands } = mindmapCommands({ fromMarkdown: fromMdSpy })
    const cmdIds = commands.map((c) => c.id)
    expect(cmdIds).toContain('mindmap.fromMarkdown')
    expect(cmdIds).toContain('mindmap.exportMarkdown')
    expect(cmdIds).toContain('mindmap.exportSvgToMarkdown')
    expect(cmdIds).toContain('mindmap.exportSvg')
    expect(cmdIds).toContain('mindmap.exportPng')
    const fromMdCmd = commands.find((c) => c.id === 'mindmap.fromMarkdown')!
    expect(fromMdCmd.palette).toBe(true)
    expect(fromMdCmd.run({ editor: null, card: null })).toBe(true)
    expect(fromMdSpy).toHaveBeenCalledTimes(1)

    act(() => {
      standalone.dispose()
      standalone2.dispose()
      for (const c of [...manager.cards]) c.dispose()
    })
  })
})
