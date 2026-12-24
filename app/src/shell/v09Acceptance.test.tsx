// @vitest-environment jsdom
// v0.9 Data & Drawing cross-module integration acceptance suite (Issue #212,
// Parent #47, ADR 0019 / ADR 0020 / ADR 0021).
// Verifies 4-card coexistence (Markdown + CSV/Excel + Excalidraw + Mind Map),
// file tree / command palette / outline live sync, stage drag-swap (#198) &
// shelf hibernation preserving dirty edits, Excalidraw SVG embed + Mind Map
// Markdown interop + Cmd+Click jump-back + HTML export, formula `.xlsx` save
// guard, and ADR 0002 cross-module shortcut isolation.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { undo } from '@codemirror/commands'
import {
  browserPlatform,
  clearBrowserMockTables,
  registerBrowserMockTable,
} from '../platform/browser'
import type { Platform, WorkspaceFileEntry } from '../platform/types'
import { markdownModuleDefinition } from '../modules/markdown/module'
import { markdownCommands } from '../modules/markdown/commands'
import { tableModuleDefinition } from '../modules/table/module'
import { tableCommands } from '../modules/table/commands'
import { TableCard } from '../modules/table/card'
import { drawingModuleDefinition } from '../modules/drawing/module'
import { drawingCommands } from '../modules/drawing/commands'
import { DrawingCard } from '../modules/drawing/card'
import { classifyCanvasKey, shouldDispatcherSkipCanvasKey } from '../modules/drawing/keyPolicy'
import { createEmptyExcalidrawScene, type ExcalidrawSceneData } from '../modules/drawing/scene'
import type { DrawingSurfaceFactory, ExcalidrawSurfaceProps } from '../modules/drawing/surface'
import { mindmapModuleDefinition } from '../modules/mindmap/module'
import { mindmapCommands } from '../modules/mindmap/commands'
import { MindMapCard } from '../modules/mindmap/card'
import { markdownHeadingsToMindMap } from '../modules/mindmap/convert'
import { createDefaultMindMapDocument, serializeMindMapDocument } from '../modules/mindmap/model'
import { renderHtml } from '../modules/export/renderHtml'
import { coreDefaultBindings } from '../commands/defaults'
import { mergeBindings } from '../commands/keymap'
import { listCommands, registerCommand } from '../commands/registry'
import { installDispatcher, registerKeyInterceptor } from '../commands/dispatcher'
import { CardManager } from './cardManager'
import { isMarkdownCard } from './markdownGuard'
import { registerModule as registerShellModule, resetModulesForTests } from './modules'
import { OutlinePanel } from './OutlinePanel'
import { FileTreePanel } from './FileTreePanel'
import { WorkspaceController } from './workspaceController'
import { filterPaletteItems, type PaletteItem } from './palette/paletteModel'
import { leaves as stageLeaves } from './stage/splitTree'
import { getUi, setUi, type ConfirmDialogOptions } from './uiStore'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// jsdom lacks Range.prototype.getClientRects used by CM6 layout ticks.
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () =>
    ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList
}

function makeMockDrawingSurface(onMount?: (props: ExcalidrawSurfaceProps) => void): {
  factory: DrawingSurfaceFactory
  latestProps: () => ExcalidrawSurfaceProps | null
} {
  let latest: ExcalidrawSurfaceProps | null = null
  const factory: DrawingSurfaceFactory = (_container, props) => {
    latest = props
    onMount?.(props)
    return {
      updateProps: (next) => {
        if (latest) latest = { ...latest, ...next }
      },
      exportBitmap: async () => null,
      exportSvg: async (_scene, theme) =>
        `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" data-theme="${theme}" width="320" height="180"><rect width="320" height="180"/></svg>\n`,
      exportPng: async () => new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      unmount: () => {},
    }
  }
  return { factory, latestProps: () => latest }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

function registerSampleXlsxTable(): void {
  registerBrowserMockTable('/ws/data/metrics.xlsx', {
    format: 'xlsx',
    sheets: [
      {
        name: 'Summary',
        rows: [
          ['Metric', 'Q1', 'Total'],
          ['Users', '120', '240'],
          ['Revenue', '50', '100'],
        ],
        hasFormulas: true,
        formulaCount: 2,
      },
      {
        name: 'RawData',
        rows: [
          ['Key', 'Value'],
          ['alpha', '42'],
        ],
        hasFormulas: false,
        formulaCount: 0,
      },
    ],
  })
}

function makeSampleScene(): ExcalidrawSceneData {
  const base = createEmptyExcalidrawScene()
  return {
    ...base,
    elements: [
      {
        id: 'frame-1',
        type: 'frame',
        name: 'System Architecture',
        x: 0,
        y: 0,
        width: 400,
        height: 240,
        version: 1,
        versionNonce: 101,
        isDeleted: false,
      },
      {
        id: 'rect-1',
        type: 'rectangle',
        x: 40,
        y: 40,
        width: 120,
        height: 60,
        version: 1,
        versionNonce: 102,
        isDeleted: false,
      },
    ],
  }
}

function makeSampleMindMapJson(): string {
  const doc = createDefaultMindMapDocument('Release v0.9')
  doc.root.children = [
    { id: 'n-table', text: 'CSV & Excel', children: [] },
    { id: 'n-draw', text: 'Excalidraw Canvas', children: [] },
    { id: 'n-mind', text: 'Mind Map Engine', children: [] },
  ]
  return serializeMindMapDocument(doc)
}

function makeWorkspaceEntries(): WorkspaceFileEntry[] {
  return [
    { path: '/ws/notes.md', relPath: 'notes.md', name: 'notes.md' },
    { path: '/ws/data/metrics.xlsx', relPath: 'data/metrics.xlsx', name: 'metrics.xlsx' },
    {
      path: '/ws/diagrams/arch.excalidraw',
      relPath: 'diagrams/arch.excalidraw',
      name: 'arch.excalidraw',
    },
    { path: '/ws/maps/plan.mindmap', relPath: 'maps/plan.mindmap', name: 'plan.mindmap' },
  ]
}

describe('v0.9 cross-module integration acceptance (Issue #212, Parent #47)', () => {
  let host: HTMLDivElement
  let outlineHost: HTMLDivElement
  let treeHost: HTMLDivElement
  let outlineRoot: Root | null = null
  let treeRoot: Root | null = null

  beforeEach(() => {
    host = document.createElement('div')
    outlineHost = document.createElement('div')
    treeHost = document.createElement('div')
    document.body.appendChild(host)
    document.body.appendChild(outlineHost)
    document.body.appendChild(treeHost)
    clearBrowserMockTables()
    resetModulesForTests()
    setUi({ workspaceRoot: '/ws' })
  })

  afterEach(() => {
    if (outlineRoot) {
      act(() => outlineRoot!.unmount())
      outlineRoot = null
    }
    if (treeRoot) {
      act(() => treeRoot!.unmount())
      treeRoot = null
    }
    clearBrowserMockTables()
    setUi({ workspaceRoot: null })
    host.remove()
    outlineHost.remove()
    treeHost.remove()
  })

  function buildPlatformAndModules(
    confirmDialog?: (opts: ConfirmDialogOptions) => Promise<boolean>,
  ) {
    registerSampleXlsxTable()
    const filesText = new Map<string, string>([
      [
        '/ws/notes.md',
        '---\ntitle: v0.9 Spec\n---\n\n# Architecture\n\n## Data Layer\n\n```md\n# Ignored Fence Heading\n```\n\n## Drawing Layer\n\n### Export Flow\n',
      ],
      ['/ws/diagrams/arch.excalidraw', JSON.stringify(makeSampleScene())],
      ['/ws/maps/plan.mindmap', makeSampleMindMapJson()],
    ])
    const importedAssets: Array<{ docPath: string; fileName: string | null; bytes: Uint8Array }> =
      []
    const tableSaveCalls: string[] = []
    const tableSaveAsCalls: string[] = []

    const mockSurface = makeMockDrawingSurface()

    const plat: Platform = {
      ...browserPlatform,
      os: 'mac',
      isPathGranted: async () => true,
      readTextFile: async (p) => {
        const text = filesText.get(p)
        if (text === undefined) throw new Error(`File not found: ${p}`)
        return text
      },
      writeTextFile: async (p, content) => {
        filesText.set(p, content)
      },
      listDir: async (dir) => {
        if (dir === '/ws') {
          return [
            { name: 'notes.md', path: '/ws/notes.md', isDir: false },
            { name: 'data', path: '/ws/data', isDir: true },
            { name: 'diagrams', path: '/ws/diagrams', isDir: true },
            { name: 'maps', path: '/ws/maps', isDir: true },
          ]
        }
        if (dir === '/ws/data') {
          return [{ name: 'metrics.xlsx', path: '/ws/data/metrics.xlsx', isDir: false }]
        }
        if (dir === '/ws/diagrams') {
          return [
            {
              name: 'arch.excalidraw',
              path: '/ws/diagrams/arch.excalidraw',
              isDir: false,
            },
          ]
        }
        if (dir === '/ws/maps') {
          return [{ name: 'plan.mindmap', path: '/ws/maps/plan.mindmap', isDir: false }]
        }
        return []
      },
      importImage: async (docPath, bytes, fileName) => {
        importedAssets.push({ docPath, fileName, bytes })
        return `assets/${fileName}`
      },
      tableSave: async (sessionId) => {
        tableSaveCalls.push(sessionId)
        return browserPlatform.tableSave(sessionId)
      },
      tableSaveAs: async (sessionId, destPath, format) => {
        tableSaveAsCalls.push(destPath)
        return browserPlatform.tableSaveAs(sessionId, destPath, format)
      },
      saveExportDialog: async (suggested) => `/ws/exports/${suggested}`,
      snapshotRect: async () => new Uint8Array(),
    }

    registerShellModule({
      id: 'markdown',
      fileExtensions: ['md', 'markdown'],
      definition: markdownModuleDefinition(),
    })
    registerShellModule({
      id: 'table',
      fileExtensions: ['csv', 'tsv', 'xlsx', 'xls', 'ods'],
      definition: tableModuleDefinition(confirmDialog ? { confirmDialog } : {}),
    })
    registerShellModule({
      id: 'drawing',
      fileExtensions: ['excalidraw'],
      definition: drawingModuleDefinition({ mountSurface: mockSurface.factory }),
    })
    registerShellModule({
      id: 'mindmap',
      fileExtensions: ['mindmap'],
      definition: mindmapModuleDefinition(),
    })

    return { plat, filesText, importedAssets, tableSaveCalls, tableSaveAsCalls, mockSurface }
  }

  it('coexists all 4 card kinds with live FileTree, OutlinePanel, Command Palette sync, and formula .xlsx save guard', async () => {
    const confirmDialogs: ConfirmDialogOptions[] = []
    const { plat, tableSaveCalls, tableSaveAsCalls } = buildPlatformAndModules(async (opts) => {
      confirmDialogs.push(opts)
      return true
    })
    const manager = new CardManager({
      platform: plat,
      notify: vi.fn(),
    })
    const controller = new WorkspaceController({
      platform: plat,
      manager,
      notify: vi.fn(),
      fileExtensions: () => ['md', 'xlsx', 'csv', 'excalidraw', 'mindmap'],
    })
    await controller.setRoot('/ws')
    await controller.tree.toggle('/ws/data')
    await controller.tree.toggle('/ws/diagrams')
    await controller.tree.toggle('/ws/maps')

    const mdCard = await manager.open('/ws/notes.md', { mode: 'split' })
    const tblCard = await manager.open('/ws/data/metrics.xlsx', { mode: 'split' })
    const drwCard = await manager.open('/ws/diagrams/arch.excalidraw', { mode: 'split' })
    const mmCard = await manager.open('/ws/maps/plan.mindmap', { mode: 'split' })

    expect(mdCard?.kind).toBe('markdown')
    expect(tblCard?.kind).toBe('table')
    expect(drwCard?.kind).toBe('drawing')
    expect(mmCard?.kind).toBe('mindmap')

    // Mount all 4 cards into DOM containers so card-level listeners & virtual DOM initialize.
    const mounts: HTMLDivElement[] = []
    await act(async () => {
      for (const card of [mdCard!, tblCard!, drwCard!, mmCard!]) {
        const el = document.createElement('div')
        host.appendChild(el)
        card.mount(el)
        mounts.push(el)
      }
      await flushMicrotasks()
    })

    // 1. FileTreePanel renders all 4 files across directories
    treeRoot = createRoot(treeHost)
    await act(async () => {
      treeRoot!.render(<FileTreePanel controller={controller} manager={manager} />)
    })
    expect(treeHost.textContent).toContain('notes.md')
    expect(treeHost.textContent).toContain('metrics.xlsx')
    expect(treeHost.textContent).toContain('arch.excalidraw')
    expect(treeHost.textContent).toContain('plan.mindmap')

    // 2. OutlinePanel live-switches structure when focusing each of the 4 cards
    const unsubOutlineSync = manager.onChange(() => {
      setUi({ treeVersion: getUi().treeVersion + 1 })
    })
    outlineRoot = createRoot(outlineHost)
    await act(async () => {
      manager.focusCard(mdCard!)
      outlineRoot!.render(<OutlinePanel manager={manager} />)
    })
    expect(outlineHost.textContent).toContain('Architecture')
    expect(outlineHost.textContent).toContain('Data Layer')

    await act(async () => {
      manager.focusCard(tblCard!)
    })
    expect(outlineHost.textContent).toContain('Summary')
    expect(outlineHost.textContent).toContain('RawData')

    await act(async () => {
      manager.focusCard(drwCard!)
    })
    expect(outlineHost.textContent).toContain('System Architecture')

    await act(async () => {
      manager.focusCard(mmCard!)
    })
    expect(outlineHost.textContent).toContain('Release v0.9')
    expect(outlineHost.textContent).toContain('CSV & Excel')
    unsubOutlineSync()

    // 3. Command palette ⌘K fuzzy + pinyin filtering covers all 4 modules and files
    const mdCmds = markdownCommands({
      getMode: () => 'hybrid',
      onToggleMode: () => {},
    })
    const allCommands = [
      ...mdCmds.commands,
      ...tableCommands().commands,
      ...drawingCommands().commands,
      ...mindmapCommands().commands,
    ]
    const paletteItems: PaletteItem[] = [
      ...makeWorkspaceEntries().map((f) => ({
        id: `file:${f.path}`,
        group: 'files' as const,
        title: f.name,
        detail: f.relPath,
        keywords: [f.relPath],
        action: { kind: 'openFile' as const, path: f.path, mode: 'split' as const },
      })),
      ...allCommands
        .filter((c) => c.palette)
        .map((c) => ({
          id: `cmd:${c.id}`,
          group: 'create' as const,
          title: c.title,
          keywords: c.keywords ?? [],
          action: { kind: 'command' as const, commandId: c.id },
        })),
    ]
    expect(
      filterPaletteItems('biaoge', paletteItems).some((i) => i.id === 'cmd:table.newCsv'),
    ).toBe(true)
    expect(filterPaletteItems('huatu', paletteItems).some((i) => i.id === 'cmd:drawing.new')).toBe(
      true,
    )
    expect(filterPaletteItems('naotu', paletteItems).some((i) => i.id === 'cmd:mindmap.new')).toBe(
      true,
    )
    expect(
      filterPaletteItems('metrics.xlsx', paletteItems).some(
        (i) => i.id === 'file:/ws/data/metrics.xlsx',
      ),
    ).toBe(true)

    // 4. Formula `.xlsx` save guard blocks silent overwrite and routes through danger confirm -> tableSaveAs
    const tableCard = tblCard as TableCard
    // Edit a cell via formula bar to make workbook dirty
    const formulaInput = mounts[1].querySelector<HTMLInputElement>('.wb-sheet-formulainput')
    expect(formulaInput).not.toBeNull()
    formulaInput!.value = '999'
    formulaInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushMicrotasks()
    expect(tableCard.dirty()).toBe(true)

    const saved = await tableCard.save()
    expect(saved).toBe(true)
    expect(confirmDialogs).toHaveLength(1)
    expect(confirmDialogs[0].tone).toBe('danger')
    expect(tableSaveCalls).toHaveLength(0) // Never silently overwrites original formula workbook
    expect(tableSaveAsCalls).toHaveLength(1)
    expect(tableSaveAsCalls[0]).toBe('/ws/exports/metrics-values.xlsx')

    await act(async () => {
      for (const c of manager.cards) c.dispose()
      controller.dispose()
    })
  })

  it('preserves dirty edits across stage drag-swap (#198) and shelf hibernation/resume for Table, Drawing, and MindMap cards', async () => {
    const { plat, mockSurface } = buildPlatformAndModules()
    const manager = new CardManager({ platform: plat, notify: vi.fn() })

    const tblCard = (await manager.open('/ws/data/metrics.xlsx', { mode: 'split' })) as TableCard
    const drwCard = (await manager.open('/ws/diagrams/arch.excalidraw', {
      mode: 'split',
    })) as DrawingCard
    const mmCard = (await manager.open('/ws/maps/plan.mindmap', { mode: 'split' })) as MindMapCard

    const stageMounts: HTMLDivElement[] = []
    await act(async () => {
      for (const c of [tblCard, drwCard, mmCard]) {
        const el = document.createElement('div')
        host.appendChild(el)
        c.mount(el)
        stageMounts.push(el)
      }
      await flushMicrotasks()
    })

    // Make all 3 cards dirty with unsaved edits
    const formulaInput = stageMounts[0].querySelector<HTMLInputElement>('.wb-sheet-formulainput')!
    formulaInput.value = 'UnsavedCellValue'
    formulaInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushMicrotasks()
    expect(tblCard.dirty()).toBe(true)

    const props = mockSurface.latestProps()!
    props.onSceneChange(
      [
        ...makeSampleScene().elements,
        {
          id: 'unsaved-arrow',
          type: 'arrow',
          x: 200,
          y: 120,
          version: 2,
          versionNonce: 999,
          isDeleted: false,
        },
      ],
      { scrollX: -120, scrollY: -80, zoom: { value: 1.25 } },
      {},
    )
    expect(drwCard.dirty()).toBe(true)

    await act(async () => {
      expect(mmCard.addChildNode()).toBe(true)
    })
    expect(mmCard.dirty()).toBe(true)
    const beforeNodeCount = mmCard.structure().flatMap((n) => [n, ...(n.children ?? [])]).length

    // 1. Stage drag-swap (#198): swap TableCard and MindMapCard positions
    const beforeOrder = stageLeaves(manager.stageTree!)
    const tblId = manager.cardId(tblCard)
    const mmId = manager.cardId(mmCard)
    expect(manager.swapStageCards(tblId, mmId)).toBe(true)
    const afterOrder = stageLeaves(manager.stageTree!)
    expect(afterOrder.indexOf(tblId)).toBe(beforeOrder.indexOf(mmId))
    expect(afterOrder.indexOf(mmId)).toBe(beforeOrder.indexOf(tblId))
    expect(tblCard.dirty()).toBe(true)
    expect(drwCard.dirty()).toBe(true)
    expect(mmCard.dirty()).toBe(true)

    // 2. Collapse & explicitly hibernate TableCard, DrawingCard, MindMapCard; verify resume keeps dirty state
    const drwId = manager.cardId(drwCard)
    await manager.collapse(tblCard)
    await manager.collapse(drwCard)
    expect(manager.suspendCard(tblCard)).toBe(true)
    expect(manager.suspendCard(drwCard)).toBe(true)
    expect(manager.isSuspended(tblCard)).toBe(true)
    expect(manager.isSuspended(drwCard)).toBe(true)

    // Swap DrawingCard back in (outgoing MindMapCard goes to shelf), hibernate MindMapCard, then restore both
    await manager.swapIn(drwId, { skipOutgoingSnapshot: true })
    expect(manager.isSuspended(drwCard)).toBe(false)
    expect(drwCard.dirty()).toBe(true)

    expect(manager.suspendCard(mmCard)).toBe(true)
    expect(manager.isSuspended(mmCard)).toBe(true)

    await manager.swapIn(mmId, { skipOutgoingSnapshot: true })
    expect(manager.isSuspended(mmCard)).toBe(false)
    expect(mmCard.dirty()).toBe(true)
    const afterNodeCount = mmCard.structure().flatMap((n) => [n, ...(n.children ?? [])]).length
    expect(afterNodeCount).toBe(beforeNodeCount)

    await manager.swapIn(tblId, { skipOutgoingSnapshot: true })
    expect(manager.isSuspended(tblCard)).toBe(false)
    expect(tblCard.dirty()).toBe(true)
    const resumedEl = document.createElement('div')
    host.appendChild(resumedEl)
    tblCard.mount(resumedEl)
    await act(async () => {
      await flushMicrotasks()
    })
    expect(resumedEl.querySelector('[data-row="0"][data-col="0"]')?.textContent).toBe(
      'UnsavedCellValue',
    )

    await act(async () => {
      for (const c of manager.cards) c.dispose()
    })
  })

  it('completes Excalidraw SVG embed, MindMap Markdown one-way interop, Cmd+Click jump-back, and ADR 0006 HTML export', async () => {
    const { plat, importedAssets } = buildPlatformAndModules()
    const manager = new CardManager({ platform: plat, notify: vi.fn() })

    const mdCard = await manager.open('/ws/notes.md', { mode: 'split' })
    const drwCard = (await manager.open('/ws/diagrams/arch.excalidraw', {
      mode: 'split',
    })) as DrawingCard
    const mmCard = (await manager.open('/ws/maps/plan.mindmap', { mode: 'split' })) as MindMapCard

    expect(isMarkdownCard(mdCard)).toBe(true)
    if (!isMarkdownCard(mdCard)) return

    await act(async () => {
      for (const c of [mdCard, drwCard, mmCard]) {
        const el = document.createElement('div')
        host.appendChild(el)
        c.mount(el)
      }
      await flushMicrotasks()
    })
    const originalMdText = mdCard.view.state.doc.toString()

    // 1. Excalidraw -> export SVG -> insert into active Markdown card + single-step Cmd+Z undo
    const drwEmbedded = await drwCard.exportSvgToMarkdown()
    expect(drwEmbedded).toBe(true)
    expect(importedAssets.some((a) => a.fileName === 'arch.svg')).toBe(true)
    const afterDrawMd = mdCard.view.state.doc.toString()
    expect(afterDrawMd).toContain('![arch](assets/arch.svg)')
    expect(afterDrawMd).toContain('(diagrams/arch.excalidraw)')

    // Single-step Cmd+Z undo reverts the Excalidraw insertion cleanly
    expect(undo(mdCard.view)).toBe(true)
    expect(mdCard.view.state.doc.toString()).toBe(originalMdText)

    // Re-insert both Excalidraw SVG and Mind Map SVG into Markdown
    expect(await drwCard.exportSvgToMarkdown()).toBe(true)
    expect(await mmCard.exportSvgToMarkdown()).toBe(true)
    expect(importedAssets.some((a) => a.fileName === 'plan.svg')).toBe(true)
    const combinedMd = mdCard.view.state.doc.toString()
    expect(combinedMd).toContain('![arch](assets/arch.svg)')
    expect(combinedMd).toContain('![plan](assets/plan.svg)')
    expect(combinedMd).toContain('(maps/plan.mindmap)')

    // 2. ADR 0006 HTML export renders standard <img> for both SVGs with zero proprietary dialect
    const exportedHtml = renderHtml(combinedMd)
    expect(exportedHtml.body).toContain('src="assets/arch.svg"')
    expect(exportedHtml.body).toContain('src="assets/plan.svg"')
    expect(exportedHtml.body).not.toContain('![[')

    // 3. Markdown headings -> Mind Map one-way generation (skips frontmatter & fenced code blocks, zero .md mutation)
    const beforeMd = mdCard.view.state.doc.toString()
    const generated = markdownHeadingsToMindMap(beforeMd, 'Fallback')
    expect(generated.headingCount).toBe(4) // Architecture, Data Layer, Drawing Layer, Export Flow
    expect(generated.doc.root.text).toBe('Architecture')
    expect(JSON.stringify(generated.doc)).not.toContain('Ignored Fence Heading')
    expect(mdCard.view.state.doc.toString()).toBe(beforeMd)

    // 4. Mind Map -> Markdown outline exports to a brand-new untitled Markdown card without overwriting notes.md
    const countBeforeOutline = manager.cards.length
    expect(await mmCard.exportToMarkdownOutline()).toBe(true)
    expect(manager.cards.length).toBe(countBeforeOutline + 1)
    expect(mdCard.view.state.doc.toString()).toBe(beforeMd)

    // 5. Shelf both source cards and verify Cmd+Click jump-back wakes & focuses each via CardManager.openLink
    await manager.collapse(drwCard)
    await manager.collapse(mmCard)
    expect(manager.shelf).toContain(manager.cardId(drwCard))
    expect(manager.shelf).toContain(manager.cardId(mmCard))

    await manager.openLink({
      path: '/ws/diagrams/arch.excalidraw',
    })
    expect(manager.focused).toBe(drwCard)

    await manager.openLink({
      path: '/ws/maps/plan.mindmap',
    })
    expect(manager.focused).toBe(mmCard)

    await act(async () => {
      for (const c of manager.cards) c.dispose()
    })
  })

  it('enforces ADR 0002 cross-module shortcut isolation with zero global binding conflicts', () => {
    // 1. Merging core + markdown + table + drawing + mindmap default bindings produces 0 conflicts
    const allModules = [
      markdownCommands({
        getMode: () => 'hybrid',
        onToggleMode: () => {},
      }),
      tableCommands(),
      drawingCommands(),
      mindmapCommands(),
    ]
    for (const mod of allModules) {
      for (const cmd of mod.commands) registerCommand(cmd)
    }
    const commandIds = new Set<string>()
    const commandScopes = new Map<string, ReturnType<typeof listCommands>[number]['scope']>()
    for (const c of listCommands()) {
      commandIds.add(c.id)
      commandScopes.set(c.id, c.scope)
    }
    for (const b of coreDefaultBindings) {
      if (!commandIds.has(b.command)) {
        commandIds.add(b.command)
        commandScopes.set(b.command, b.scope ?? 'global')
      }
    }
    const merged = mergeBindings({
      core: coreDefaultBindings,
      modules: allModules.flatMap((m) => m.bindings),
      user: [],
      os: 'mac',
      commandIds,
      commandScopes,
    })
    expect(merged.warnings).toEqual([])
    expect(listCommands().some((c) => c.id === 'table.newCsv')).toBe(true)
    expect(listCommands().some((c) => c.id === 'drawing.new')).toBe(true)
    expect(listCommands().some((c) => c.id === 'mindmap.new')).toBe(true)

    // 2. Excalidraw canvas policy: single-letter tool keys & Mod+Z stay in canvas; global workbench keys stay in Pica
    for (const key of ['r', 'v', 'a', 't', 'o', 'd']) {
      expect(
        classifyCanvasKey(
          { key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false },
          'mac',
        ),
      ).toBe('canvas')
      expect(
        shouldDispatcherSkipCanvasKey(
          { key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false },
          'mac',
        ),
      ).toBe(true)
    }
    expect(
      classifyCanvasKey(
        { key: 'z', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false },
        'mac',
      ),
    ).toBe('canvas')
    for (const globalKey of ['k', '.', '\\', 'w', 's']) {
      expect(
        classifyCanvasKey(
          { key: globalKey, ctrlKey: false, metaKey: true, altKey: false, shiftKey: false },
          'mac',
        ),
      ).toBe('pica')
    }
    expect(
      classifyCanvasKey(
        { key: 'Tab', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false },
        'mac',
      ),
    ).toBe('pica')

    // 3. MindMap Tab / Enter bindings live in `card:mindmap` scope and never collide with Ctrl+Tab or global Mod+K/Mod+./Mod+W
    const mmTabBinding = merged.table.find(
      (entry) => entry.scope === 'card:mindmap' && entry.key === 'Tab',
    )
    expect(mmTabBinding?.command).toBe('mindmap.addChild')

    // When a text <input> (such as TableCard's formula bar or MindMap's inline node editor)
    // is focused, unmodified Tab / letter keys are yielded to native input editing while
    // global Mod+K remains interceptable.
    const input = document.createElement('input')
    host.appendChild(input)
    let intercepted = 0
    const uninstall = installDispatcher({
      getOS: () => 'mac',
      getTable: () => merged.table,
      getActiveScopes: () => ['global', 'card:table'],
      getContext: () => ({ editor: null, card: null }),
    })
    const unsub = registerKeyInterceptor(() => {
      intercepted++
      return true
    })
    const globalCmdK = new KeyboardEvent('keydown', {
      key: 'k',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    })
    input.dispatchEvent(globalCmdK)
    expect(intercepted).toBe(1)
    unsub()
    uninstall()
  })
})
