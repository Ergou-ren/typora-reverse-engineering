// @vitest-environment jsdom
// Unit & shell closed-loop integration tests for Issue #210 (ADR 0020 2A):
// - Offline SVG/PNG export & sibling `assets/<name>.svg` Markdown embedding
// - Single-step `⌘Z` undo in MarkdownCard, untitled/empty/no-MD safety guards
// - Markdown `.excalidraw` link resolution & `CardManager.openLink` jump-back
//   (including Shelf swap-in & path-grant enforcement)
// - ADR 0006 HTML export (standalone & embedded SVG) + bilingual command registry
import { describe, it, expect, afterEach, vi } from 'vitest'
import { undo } from '@codemirror/commands'
import type { Platform } from '../../platform/types'
import { browserPlatform } from '../../platform/browser'
import { CardManager } from '../../shell/cardManager'
import { registerModule, resetModulesForTests } from '../../shell/modules'
import { markdownModuleDefinition } from '../markdown/module'
import type { MarkdownCard } from '../markdown/card'
import { parseMarkdownLinkTarget } from '../markdown/links'
import { runPipeline } from '../export/pipeline'
import { drawingModuleDefinition } from './module'
import { drawingCommands } from './commands'
import type { DrawingCard } from './card'
import type { DrawingSurfaceFactory } from './surface'
import {
  drawingFileStem,
  formatDrawingEmbedMarkdown,
  formatDrawingExportFileName,
  serializeSvgElement,
} from './embed'

const TEST_MD_PATH = '/ws/notes/architecture.md'
const TEST_DRAWING_PATH = '/ws/diagrams/system flow.excalidraw'
const SAMPLE_SVG =
  '<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><rect width="120" height="60" fill="#dbeafe"/></svg>\n'
const SAMPLE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])

const cardsToDispose: Array<{ dispose(): void }> = []

afterEach(() => {
  while (cardsToDispose.length > 0) {
    cardsToDispose.pop()!.dispose()
  }
  resetModulesForTests()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function makeFakeSurface(): DrawingSurfaceFactory {
  return (container, props) => {
    const el = document.createElement('div')
    el.className = 'excalidraw'
    container.replaceChildren(el)
    props.onApiReady({})
    return {
      updateProps() {},
      async exportBitmap() {
        return null
      },
      async exportSvg(scene) {
        if (!scene.elements.some((x) => x.isDeleted !== true)) return null
        return SAMPLE_SVG
      },
      async exportPng(scene) {
        if (!scene.elements.some((x) => x.isDeleted !== true)) return null
        return SAMPLE_PNG
      },
      unmount() {
        container.replaceChildren()
      },
    }
  }
}

describe('drawing/embed pure formatters (Issue #210)', () => {
  it('computes export file names for named and untitled drawings', () => {
    expect(drawingFileStem('/ws/diagrams/arch.excalidraw', 'mac')).toBe('arch')
    expect(formatDrawingExportFileName('/ws/diagrams/arch.excalidraw', 'svg', 'mac')).toBe(
      'arch.svg',
    )
    expect(formatDrawingExportFileName('C:\\ws\\arch.EXCALIDRAW', 'png', 'windows')).toBe(
      'arch.png',
    )
    const fixed = new Date(2026, 11, 24, 9, 5, 7)
    expect(formatDrawingExportFileName(null, 'svg', 'mac', fixed)).toBe(
      'drawing-20261224-090507.svg',
    )
  })

  it('formats standard CommonMark image + relative .excalidraw source link with safe escaping', () => {
    const named = formatDrawingEmbedMarkdown({
      svgRelPath: 'assets/system flow.svg',
      drawingPath: TEST_DRAWING_PATH,
      targetMarkdownPath: TEST_MD_PATH,
      editLinkLabel: '编辑原图',
      os: 'mac',
    })
    expect(named).toBe(
      '![system flow](<assets/system flow.svg>)\n[编辑原图](<../diagrams/system flow.excalidraw>)',
    )

    const untitled = formatDrawingEmbedMarkdown({
      svgRelPath: 'assets/drawing-20261224-090507.svg',
      drawingPath: null,
      targetMarkdownPath: TEST_MD_PATH,
      editLinkLabel: 'Edit Drawing',
      os: 'mac',
    })
    expect(untitled).toBe('![](assets/drawing-20261224-090507.svg)')
  })

  it('serializes SVG element with xmlns and XML declaration', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 10 10')
    const out = serializeSvgElement(svg)
    expect(out).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\n/)
    expect(out).toContain('xmlns="http://www.w3.org/2000/svg"')
    expect(out).toContain('viewBox="0 0 10 10"')
  })

  it('registers all 4 drawing commands with bilingual keys and pinyin keywords', () => {
    const { commands } = drawingCommands({
      openNewDrawing: vi.fn(),
      exportSvgToMarkdown: vi.fn(),
      exportSvg: vi.fn(),
      exportPng: vi.fn(),
    })
    const ids = commands.map((c) => c.id)
    expect(ids).toEqual([
      'drawing.new',
      'drawing.exportSvgToMarkdown',
      'drawing.exportSvg',
      'drawing.exportPng',
    ])
    for (const cmd of commands) {
      expect(cmd.palette).toBe(true)
      expect(cmd.titleKey).toBeTruthy()
      expect(cmd.keywords).toContain('huatu')
      expect(cmd.keywords).toContain('excalidraw')
    }
  })
})

describe('Shell closed-loop: Excalidraw SVG embed -> Markdown -> undo -> Cmd+click jump-back -> ADR 0006 export (Issue #210)', () => {
  it('enforces guards, inserts assets/<name>.svg + source link with single-step undo, jumps back from Shelf, and exports cleanly via ADR 0006', async () => {
    const granted = new Set<string>([TEST_MD_PATH, TEST_DRAWING_PATH])
    const importedImages: Array<{
      docPath: string
      bytes: Uint8Array
      fileName: string | null
      mime: string
    }> = []
    const writtenText: Array<{ path: string; text: string }> = []
    const writtenBinary: Array<{ path: string; bytes: Uint8Array }> = []

    const drawingJson = JSON.stringify({
      type: 'excalidraw',
      version: 2,
      source: 'pica',
      elements: [
        { id: 'rect-1', type: 'rectangle', version: 1, versionNonce: 10, isDeleted: false },
      ],
      appState: { viewBackgroundColor: '#ffffff' },
      files: {},
    })

    const platform: Platform = {
      ...browserPlatform,
      canonicalizePath: vi.fn(async (p: string) => p),
      isPathGranted: vi.fn(async (p: string) => granted.has(p)),
      readTextFile: vi.fn(async (p: string) => {
        if (p === TEST_MD_PATH) return '# 架构笔记\n\n'
        if (p === TEST_DRAWING_PATH) return drawingJson
        throw new Error(`not found: ${p}`)
      }),
      writeTextFile: vi.fn(async (path: string, text: string) => {
        writtenText.push({ path, text })
      }),
      writeBinaryFile: vi.fn(async (path: string, bytes: Uint8Array) => {
        writtenBinary.push({ path, bytes })
      }),
      importImage: vi.fn(async (docPath, bytes, fileName, mime) => {
        importedImages.push({ docPath, bytes, fileName, mime })
        return `assets/${fileName}`
      }),
      readDocImage: vi.fn(async () => ({
        bytes: new TextEncoder().encode(SAMPLE_SVG),
        mime: 'image/svg+xml',
      })),
      saveExportDialog: vi.fn(async (suggested: string) => `/ws/exports/${suggested}`),
    }

    const notify = vi.fn()
    resetModulesForTests()
    registerModule({
      id: 'markdown',
      fileExtensions: ['md', 'markdown'],
      definition: markdownModuleDefinition(),
    })
    registerModule({
      id: 'drawing',
      fileExtensions: ['excalidraw'],
      definition: drawingModuleDefinition({ mountSurface: makeFakeSurface() }),
    })

    const manager = new CardManager({ platform, notify })

    // 1. Open DrawingCard with NO open Markdown card -> warning & zero writes.
    const drawingCard = (await manager.open(TEST_DRAWING_PATH)) as DrawingCard
    cardsToDispose.push(drawingCard)
    expect(await drawingCard.exportSvgToMarkdown()).toBe(false)
    expect(notify).toHaveBeenCalledWith('warning', expect.any(String))
    expect(importedImages).toHaveLength(0)

    // 2. Open an UNTITLED Markdown card -> refuses unauthorized write & warns.
    notify.mockClear()
    const untitledMd = (await manager.openUntitled('# 草稿\n')) as MarkdownCard
    cardsToDispose.push(untitledMd)
    manager.focusCard(drawingCard)
    expect(await drawingCard.exportSvgToMarkdown()).toBe(false)
    expect(notify).toHaveBeenCalledWith('warning', expect.any(String))
    expect(importedImages).toHaveLength(0)

    // 3. Open saved Markdown card, re-focus DrawingCard, click bottom-bar button to embed SVG!
    notify.mockClear()
    const mdCard = (await manager.open(TEST_MD_PATH)) as MarkdownCard
    cardsToDispose.push(mdCard)
    manager.focusCard(drawingCard)

    const bottomBar = document.createElement('div')
    document.body.appendChild(bottomBar)
    const cleanupBar = drawingCard.mountBottomBar(bottomBar)
    const embedBtn = bottomBar.querySelector<HTMLButtonElement>(
      'button[data-action="export-svg-to-md"]',
    )!
    expect(embedBtn).not.toBeNull()
    embedBtn.click()
    await new Promise((r) => setTimeout(r, 0))

    expect(importedImages).toHaveLength(1)
    expect(importedImages[0].docPath).toBe(TEST_MD_PATH)
    expect(importedImages[0].fileName).toBe('system flow.svg')
    expect(importedImages[0].mime).toBe('image/svg+xml')
    expect(new TextDecoder().decode(importedImages[0].bytes)).toContain('<svg')

    const mdText = mdCard.view.state.doc.toString()
    expect(mdText).toContain('![system flow](<assets/system flow.svg>)')
    expect(mdText).toMatch(
      /\[(编辑原图|Edit Drawing)\]\(<\.\.\/diagrams\/system flow\.excalidraw>\)/,
    )

    // Single-step Cmd+Z undo reverts the entire embedded block cleanly.
    expect(undo(mdCard.view)).toBe(true)
    expect(mdCard.view.state.doc.toString()).toBe('# 架构笔记\n\n')

    // 4. Parse the inserted `.excalidraw` link and verify CardManager.openLink restores DrawingCard from Shelf.
    const parsedLink = await parseMarkdownLinkTarget(
      '<../diagrams/system flow.excalidraw>',
      TEST_MD_PATH,
      'mac',
    )
    expect(parsedLink).toEqual({ kind: 'drawing', path: TEST_DRAWING_PATH })

    // Unauthorized `.excalidraw` link must be blocked.
    notify.mockClear()
    await manager.openLink({ path: '/secret/ungranted.excalidraw' })
    expect(notify).toHaveBeenCalledWith('error', expect.any(String))

    // Stash DrawingCard to Shelf, then openLink jumps back and restores it to Stage!
    manager.focusCard(drawingCard)
    await manager.collapse(drawingCard)
    expect(manager.isStashed(drawingCard)).toBe(true)

    await manager.openLink({ path: TEST_DRAWING_PATH })
    expect(manager.isStashed(drawingCard)).toBe(false)
    expect(manager.focused).toBe(drawingCard)

    // 5. Standalone SVG and PNG exports write via platform.writeTextFile / platform.writeBinaryFile.
    expect(await drawingCard.exportSvgToFile()).toBe(true)
    expect(writtenText.at(-1)?.path).toBe('/ws/exports/system flow.svg')
    expect(writtenText.at(-1)?.text).toContain('<svg')

    expect(await drawingCard.exportPngToFile()).toBe(true)
    expect(writtenBinary.at(-1)?.path).toBe('/ws/exports/system flow.png')
    expect(writtenBinary.at(-1)?.bytes).toEqual(SAMPLE_PNG)

    // 6. ADR 0006 HTML (standalone & embedded) and PDF export render the inserted SVG cleanly.
    const exportDeps = {
      docPath: TEST_MD_PATH,
      highlight: () => null,
      renderMath: (tex: string) => tex,
      localImageUrl: (p: string) => `wbimg://localhost/${encodeURIComponent(p)}`,
      readLocalImage: (imgPath: string) => platform.readDocImage(TEST_MD_PATH, imgPath),
      renderMermaid: async () => ({ ok: false, error: 'unused' }),
    }
    const standalone = await runPipeline(mdText, 'html', exportDeps)
    expect(standalone.body).toContain('<img src="assets/system%20flow.svg" alt="system flow"')

    const embedded = await runPipeline(mdText, 'embedded', exportDeps)
    expect(embedded.body).toContain('data:image/svg+xml;base64,')
    expect(embedded.warnings).toEqual([])

    const pdf = await runPipeline(mdText, 'pdf', exportDeps)
    expect(pdf.body).toContain('wbimg://localhost/')
    expect(pdf.body).toContain('system%20flow.svg')

    cleanupBar()
  })
})
