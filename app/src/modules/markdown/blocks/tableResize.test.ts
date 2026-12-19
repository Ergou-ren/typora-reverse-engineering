// @vitest-environment jsdom
// Integration tests for Issue #141: column/row drag-resize, CM6 HeightMap
// requestMeasure(), zero doc transactions during drag, updateDOM preservation,
// double-click column reset, toolbar one-click reset, structural index shifts,
// readOnly isolation, and MarkdownCard ADR 0005 SQLite sidecar persistence.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { history } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { workbenchSyntaxExtensions } from '../syntax/index'
import { blockLayerExtension } from './field'
import {
  getTableLayoutStore,
  createTableLayoutStore,
  tableLayoutStoreExtension,
} from './tableLayoutStore'
import { MarkdownCard } from '../card'
import { tableCommands } from '../tableCommands'
import type { CardContext } from '../../../shell/types'
import type { Platform } from '../../../platform/types'

const mountedViews: EditorView[] = []
const activeCards: MarkdownCard[] = []

afterEach(() => {
  vi.useRealTimers()
  while (activeCards.length > 0) {
    activeCards.pop()!.dispose()
  }
  while (mountedViews.length > 0) {
    mountedViews.pop()!.destroy()
  }
  document.body.innerHTML = ''
  document.body.classList.remove('wb-resizing-col', 'wb-resizing-row')
  vi.restoreAllMocks()
})

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON() {
      return {}
    },
  } as DOMRect
}

function makePointerEvent(
  type: string,
  opts: { clientX: number; clientY: number; button?: number },
): Event {
  const ev = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: opts.clientX,
    clientY: opts.clientY,
    button: opts.button ?? 0,
  })
  Object.defineProperty(ev, 'pointerId', { value: 1 })
  return ev
}

function mountHybridView(
  doc: string,
  opts?: { readOnly?: boolean; store?: ReturnType<typeof createTableLayoutStore> },
): EditorView {
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        history(),
        ...(opts?.readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []),
        ...(opts?.store ? [tableLayoutStoreExtension(opts.store)] : []),
        markdown({ base: markdownLanguage, extensions: [GFM, ...workbenchSyntaxExtensions] }),
        blockLayerExtension(),
      ],
    }),
  })
  view.dom.querySelectorAll<HTMLElement>('.wb-table-cell').forEach((el) => {
    el.tabIndex = 0
  })
  mountedViews.push(view)
  return view
}

function mockTableGeometry(
  table: HTMLElement,
  colWidths = [100, 120, 140],
  rowHeights = [36, 36, 36],
): void {
  const wrap = table.closest<HTMLElement>('.wb-table')!
  const scrollBox = table.closest<HTMLElement>('.wb-table-scroll')!
  const totalW = colWidths.reduce((a, b) => a + b, 0)
  const totalH = rowHeights.reduce((a, b) => a + b, 0)
  vi.spyOn(wrap, 'getBoundingClientRect').mockReturnValue(rect(40, 100, 500, totalH))
  vi.spyOn(scrollBox, 'getBoundingClientRect').mockReturnValue(rect(40, 100, 500, totalH))
  vi.spyOn(table, 'getBoundingClientRect').mockReturnValue(rect(40, 100, totalW, totalH))

  const trs = Array.from(table.querySelectorAll<HTMLElement>('tr'))
  let y = 100
  trs.forEach((tr, r) => {
    const h = rowHeights[r] ?? 36
    vi.spyOn(tr, 'getBoundingClientRect').mockReturnValue(rect(40, y, totalW, h))
    let x = 40
    Array.from(tr.querySelectorAll<HTMLElement>('.wb-table-cell')).forEach((cell, c) => {
      const w = colWidths[c] ?? 100
      vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(rect(x, y, w, h))
      x += w
    })
    y += h
  })
}

const SAMPLE_DOC = `Intro paragraph.

| Name | Role | Note |
| --- | --- | --- |
| Alice | Dev | alpha |
| Bob | Ops | beta |

Outro paragraph.
`

describe('TableWidget drag-resize & reset (Issue #141)', () => {
  it('resizes column width via pointer drag (64–800px), emits zero doc transactions, and calls requestMeasure()', () => {
    const view = mountHybridView(SAMPLE_DOC)
    const table = view.dom.querySelector<HTMLElement>('.wb-table-grid')!
    const col0 = table.querySelectorAll<HTMLElement>('colgroup col')[0]
    const initialWidth = parseFloat(col0.style.width)
    const initialTotal = parseFloat(table.style.width)
    mockTableGeometry(table, [initialWidth, 120, 140])

    const dispatchSpy = vi.spyOn(view, 'dispatch')
    const measureSpy = vi.spyOn(view, 'requestMeasure')

    const headerCell0 = table.querySelector<HTMLElement>('[data-row="0"][data-col="0"]')!
    const rightEdgeX = 40 + initialWidth - 2

    headerCell0.dispatchEvent(
      makePointerEvent('pointerdown', { clientX: rightEdgeX, clientY: 118 }),
    )
    expect(document.body.classList.contains('wb-resizing-col')).toBe(true)

    // Drag +120px wider
    window.dispatchEvent(
      makePointerEvent('pointermove', { clientX: rightEdgeX + 120, clientY: 118 }),
    )
    const expectedWidth = Math.min(800, Math.max(64, Math.round(initialWidth + 120)))
    expect(col0.style.width).toBe(`${expectedWidth}px`)
    expect(table.style.width).toBe(`${Math.round(initialTotal - initialWidth + expectedWidth)}px`)

    // Clamp at 800px max
    window.dispatchEvent(
      makePointerEvent('pointermove', { clientX: rightEdgeX + 2000, clientY: 118 }),
    )
    expect(col0.style.width).toBe('800px')

    // Drag back to +100px and release
    window.dispatchEvent(
      makePointerEvent('pointermove', { clientX: rightEdgeX + 100, clientY: 118 }),
    )
    window.dispatchEvent(makePointerEvent('pointerup', { clientX: rightEdgeX + 100, clientY: 118 }))

    expect(document.body.classList.contains('wb-resizing-col')).toBe(false)
    expect(dispatchSpy).not.toHaveBeenCalled()
    expect(measureSpy).toHaveBeenCalled()
    expect(getTableLayoutStore(view).get('h:name|role|note#0')?.cols?.['0']).toBe(
      Math.round(initialWidth + 100),
    )

    // Reset button inside `.wb-table-tb-reset-slot` is now visible!
    const resetSlot = view.dom.querySelector<HTMLElement>('.wb-table-tb-reset-slot')!
    expect(resetSlot.hidden).toBe(false)
  })

  it('resizes row height via pointer drag (32–400px), emits zero doc transactions, and syncs CM6 HeightMap', () => {
    const view = mountHybridView(SAMPLE_DOC)
    const table = view.dom.querySelector<HTMLElement>('.wb-table-grid')!
    mockTableGeometry(table, [100, 120, 140], [36, 36, 36])

    const dispatchSpy = vi.spyOn(view, 'dispatch')
    const measureSpy = vi.spyOn(view, 'requestMeasure')

    const row1 = table.querySelectorAll<HTMLElement>('tr')[1]
    const cell10 = table.querySelector<HTMLElement>('[data-row="1"][data-col="0"]')!
    // Bottom edge of row 1 is top(100) + row0(36) + row1(36) = 172; avoid col right edge (x = 80).
    cell10.dispatchEvent(makePointerEvent('pointerdown', { clientX: 80, clientY: 170 }))
    expect(document.body.classList.contains('wb-resizing-row')).toBe(true)

    window.dispatchEvent(makePointerEvent('pointermove', { clientX: 80, clientY: 220 }))
    expect(row1.style.height).toBe('86px')
    expect(cell10.style.height).toBe('86px')

    // Clamp at 32px min
    window.dispatchEvent(makePointerEvent('pointermove', { clientX: 80, clientY: 50 }))
    expect(row1.style.height).toBe('32px')

    // Release at 90px
    window.dispatchEvent(makePointerEvent('pointermove', { clientX: 80, clientY: 224 }))
    window.dispatchEvent(makePointerEvent('pointerup', { clientX: 80, clientY: 224 }))

    expect(document.body.classList.contains('wb-resizing-row')).toBe(false)
    expect(dispatchSpy).not.toHaveBeenCalled()
    expect(measureSpy).toHaveBeenCalled()
    expect(getTableLayoutStore(view).get('h:name|role|note#0')?.rows?.['1']).toBe(90)
  })

  it('preserves manually resized column width when typing in cells and re-keys cleanly on header edit', () => {
    const view = mountHybridView(SAMPLE_DOC)
    const store = getTableLayoutStore(view)
    store.setColWidth('h:name|role|note#0', 0, 320)

    const table = view.dom.querySelector<HTMLElement>('.wb-table-grid')!
    const cols = table.querySelectorAll<HTMLElement>('colgroup col')
    expect(cols[0].style.width).toBe('320px')
    const col1Before = parseFloat(cols[1].style.width)

    // Edit body cell (1, 1) with long text -> col 1 auto-expands, col 0 stays 320px
    const cell11 = table.querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!
    cell11.textContent = 'Senior Principal Infrastructure Engineer'
    cell11.dispatchEvent(new Event('input', { bubbles: true }))

    const colsAfterBody = view.dom.querySelectorAll<HTMLElement>('.wb-table-grid colgroup col')
    expect(colsAfterBody[0].style.width).toBe('320px')
    expect(parseFloat(colsAfterBody[1].style.width)).toBeGreaterThan(col1Before)

    // Edit header cell (0, 0): re-keys override from `h:name|role|note#0` -> `h:member|role|note#0`
    const header0 = table.querySelector<HTMLElement>('[data-row="0"][data-col="0"]')!
    header0.textContent = 'Member'
    header0.dispatchEvent(new Event('input', { bubbles: true }))

    expect(store.get('h:name|role|note#0')).toBeUndefined()
    expect(store.get('h:member|role|note#0')?.cols?.['0']).toBe(320)
    expect(
      view.dom.querySelectorAll<HTMLElement>('.wb-table-grid colgroup col')[0].style.width,
    ).toBe('320px')
  })

  it('resets a single column on double-click and resets all sizes via toolbar button', () => {
    const view = mountHybridView(SAMPLE_DOC)
    const store = getTableLayoutStore(view)
    store.setColWidth('h:name|role|note#0', 0, 300)
    store.setColWidth('h:name|role|note#0', 2, 420)
    store.setRowHeight('h:name|role|note#0', 1, 84)

    const table = view.dom.querySelector<HTMLElement>('.wb-table-grid')!
    mockTableGeometry(table, [300, 120, 420], [36, 84, 36])

    // Double-click column 0 right border -> only col 0 resets, col 2 & row 1 remain
    const header0 = table.querySelector<HTMLElement>('[data-row="0"][data-col="0"]')!
    header0.dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: 338, clientY: 118 }),
    )
    expect(store.get('h:name|role|note#0')).toEqual({
      cols: { '2': 420 },
      rows: { '1': 84 },
    })
    expect(
      parseFloat(table.querySelectorAll<HTMLElement>('colgroup col')[0].style.width),
    ).toBeLessThan(300)
    expect(table.querySelectorAll<HTMLElement>('colgroup col')[2].style.width).toBe('420px')

    // Click toolbar reset button -> clears all overrides and hides the slot
    const resetBtn = view.dom.querySelector<HTMLButtonElement>('[data-action="resetSizes"]')!
    const resetSlot = view.dom.querySelector<HTMLElement>('.wb-table-tb-reset-slot')!
    expect(resetSlot.hidden).toBe(false)
    resetBtn.click()
    expect(store.get('h:name|role|note#0')).toBeUndefined()
    expect(resetSlot.hidden).toBe(true)
    expect(table.querySelectorAll<HTMLElement>('tr')[1].style.height).toBe('')
  })

  it('resets a single column via two rapid pointerdown clicks even when dblclick is suppressed (WebKit)', () => {
    const view = mountHybridView(SAMPLE_DOC)
    const store = getTableLayoutStore(view)
    store.setColWidth('h:name|role|note#0', 0, 300)
    store.setRowHeight('h:name|role|note#0', 1, 84)

    const table = view.dom.querySelector<HTMLElement>('.wb-table-grid')!
    mockTableGeometry(table, [300, 120, 140], [36, 84, 36])

    const header0 = table.querySelector<HTMLElement>('[data-row="0"][data-col="0"]')!
    header0.dispatchEvent(makePointerEvent('pointerdown', { clientX: 338, clientY: 118 }))
    window.dispatchEvent(makePointerEvent('pointerup', { clientX: 338, clientY: 118 }))
    header0.dispatchEvent(makePointerEvent('pointerdown', { clientX: 338, clientY: 118 }))
    window.dispatchEvent(makePointerEvent('pointerup', { clientX: 338, clientY: 118 }))

    expect(store.get('h:name|role|note#0')).toEqual({ rows: { '1': 84 } })
    expect(
      parseFloat(table.querySelectorAll<HTMLElement>('colgroup col')[0].style.width),
    ).toBeLessThan(300)
  })

  it('shifts column/row override indices across structural commands', () => {
    const view = mountHybridView(SAMPLE_DOC)
    const store = getTableLayoutStore(view)
    store.setColWidth('h:name|role|note#0', 2, 360)
    store.setRowHeight('h:name|role|note#0', 2, 88)

    // Focus cell (1, 0) and insert column right -> col 2 shifts to col 3, key updates
    const cell10 = view.dom.querySelector<HTMLElement>('[data-row="1"][data-col="0"]')!
    cell10.focus()
    const insertColRight = tableCommands().find((c) => c.id === 'table.insertColumnRight')!
    expect(insertColRight.run({ editor: view } as never)).toBe(true)

    expect(store.get('h:name||role|note#0')).toEqual({
      cols: { '3': 360 },
      rows: { '2': 88 },
    })
    const cols = view.dom.querySelectorAll<HTMLElement>('.wb-table-grid colgroup col')
    expect(cols[3].style.width).toBe('360px')
  })

  it('applies persisted sizes in readOnly preview without rendering resize guide or toolbar', () => {
    const store = createTableLayoutStore()
    store.setColWidth('h:name|role|note#0', 0, 280)
    store.setRowHeight('h:name|role|note#0', 1, 76)

    const view = mountHybridView(SAMPLE_DOC, { readOnly: true, store })
    const wrap = view.dom.querySelector<HTMLElement>('.wb-table')!
    expect(wrap.classList.contains('wb-table-readonly')).toBe(true)
    expect(wrap.querySelector('.wb-table-toolbar')).toBeNull()
    expect(wrap.querySelector('.wb-table-resize-guide')).toBeNull()
    expect(wrap.querySelectorAll<HTMLElement>('colgroup col')[0].style.width).toBe('280px')
    expect(wrap.querySelectorAll<HTMLElement>('tr')[1].style.height).toBe('76px')
  })
})

describe('MarkdownCard ADR 0005 sidecar persistence for table layouts (Issue #141)', () => {
  function makePlatformWithMetadata(overrides: Partial<Platform> = {}) {
    const readingStates = new Map<string, unknown>()
    const resolvedCalls: { path: string; kind: string }[] = []
    const setCalls: { id: string; json: unknown }[] = []
    const base = {
      kind: 'browser' as const,
      os: 'mac' as const,
      readTextFile: async () => '',
      writeTextFile: async () => {},
      readClipboardText: async () => null,
      writeClipboardText: async () => true,
      openMarkdownDialog: async () => null,
      saveMarkdownDialog: async () => '/docs/saved.md',
      saveExportDialog: async () => null,
      startupElapsedMs: async () => 0,
      devConfig: async () => ({}),
      readKeybindings: async () => ({ path: '/kb.json', text: null }),
      openKeybindingsFile: async () => '/kb.json',
      setMenu: async () => {},
      setMenuItemChecked: async () => {},
      onMenuCommand: () => () => {},
      localImageUrl: () => null,
      setDocumentState: async () => {},
      confirmUnsaved: async () => 'cancel' as const,
      finishLeave: async () => {},
      onCloseRequested: () => () => {},
      beginRecoverySession: async () => 'sess-1',
      endRecoverySession: async () => {},
      writeRecovery: async () => {},
      importImage: async () => 'assets/x.png',
      deleteRecovery: async () => {},
      listOrphanedRecovery: async () => [],
      readRecovery: async () => ({ text: '', path: null }),
      confirmRecovery: async () => 'later' as const,
      onWindowBlur: () => () => {},
      metadataResolveDocument: async (path: string, kind: string) => {
        resolvedCalls.push({ path, kind })
        return { id: `doc:${path}`, possiblyOutdated: false }
      },
      metadataReadingStateGet: async (id: string) => readingStates.get(id) ?? null,
      metadataReadingStateSet: async (id: string, json: unknown) => {
        readingStates.set(id, json)
        setCalls.push({ id, json })
      },
    }
    return {
      platform: Object.assign(base, overrides) as unknown as Platform,
      readingStates,
      resolvedCalls,
      setCalls,
    }
  }

  function makeCard(platform: Platform, input: { path: string | null; text: string }) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const ctx: CardContext = { platform, notify: () => {} }
    const card = new MarkdownCard(ctx, input as never)
    card.mount(host)
    activeCards.push(card)
    return card
  }

  it('restores saved table layouts on open, debounces writes with shallow merge, and never mutates .md text', async () => {
    vi.useFakeTimers()
    const { platform, readingStates, resolvedCalls, setCalls } = makePlatformWithMetadata()
    readingStates.set('doc:/docs/spec.md', {
      futureField: 'keep-me',
      version: 1,
      tableLayouts: {
        'h:name|role|note#0': {
          cols: { '0': 250 },
          rows: { '1': 72 },
        },
      },
    })

    const card = makeCard(platform, { path: '/docs/spec.md', text: SAMPLE_DOC })
    await Promise.resolve()
    await Promise.resolve()

    expect(resolvedCalls).toEqual([{ path: '/docs/spec.md', kind: 'markdown' }])
    const cols = card.view.dom.querySelectorAll<HTMLElement>('.wb-table-grid colgroup col')
    expect(cols[0].style.width).toBe('250px')
    expect(card.view.dom.querySelectorAll<HTMLElement>('.wb-table-grid tr')[1].style.height).toBe(
      '72px',
    )

    // Mutate layout -> debounced 300ms write preserving `futureField`
    getTableLayoutStore(card.view).setColWidth('h:name|role|note#0', 2, 410)
    expect(setCalls).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(310)
    expect(setCalls).toHaveLength(1)
    expect(setCalls[0]).toEqual({
      id: 'doc:/docs/spec.md',
      json: {
        futureField: 'keep-me',
        version: 1,
        tableLayouts: {
          'h:name|role|note#0': {
            cols: { '0': 250, '2': 410 },
            rows: { '1': 72 },
          },
        },
      },
    })
    // Markdown source text is strictly untouched
    expect(card.view.state.doc.toString()).toBe(SAMPLE_DOC)
    expect(card.dirty()).toBe(false)
  })

  it('keeps untitled doc layouts in memory and persists on Save As', async () => {
    const { platform, resolvedCalls, setCalls } = makePlatformWithMetadata()
    const card = makeCard(platform, { path: null, text: SAMPLE_DOC })

    getTableLayoutStore(card.view).setColWidth('h:name|role|note#0', 1, 330)
    expect(resolvedCalls).toHaveLength(0)
    expect(setCalls).toHaveLength(0)

    const ok = await card.saveTo('/docs/newly-saved.md')
    expect(ok).toBe(true)
    await Promise.resolve()
    await Promise.resolve()

    expect(resolvedCalls).toContainEqual({ path: '/docs/newly-saved.md', kind: 'markdown' })
    expect(setCalls).toHaveLength(1)
    expect(setCalls[0].id).toBe('doc:/docs/newly-saved.md')
    expect(setCalls[0].json).toEqual({
      version: 1,
      tableLayouts: {
        'h:name|role|note#0': { cols: { '1': 330 } },
      },
    })
  })

  it('degrades silently to pure in-memory mode when metadata service fails', async () => {
    vi.useFakeTimers()
    const notifications: string[] = []
    const { platform } = makePlatformWithMetadata({
      metadataResolveDocument: async () => {
        throw new Error('sqlite unavailable')
      },
    })
    const host = document.createElement('div')
    document.body.appendChild(host)
    const card = new MarkdownCard({ platform, notify: (_lvl, msg) => notifications.push(msg) }, {
      path: '/docs/offline.md',
      text: SAMPLE_DOC,
    } as never)
    card.mount(host)
    activeCards.push(card)

    await Promise.resolve()
    getTableLayoutStore(card.view).setColWidth('h:name|role|note#0', 0, 290)
    await vi.advanceTimersByTimeAsync(350)

    expect(
      card.view.dom.querySelectorAll<HTMLElement>('.wb-table-grid colgroup col')[0].style.width,
    ).toBe('290px')
    expect(notifications).toEqual([])
  })

  it('shares table layout state across main and split preview views', () => {
    const { platform } = makePlatformWithMetadata()
    const card = makeCard(platform, { path: null, text: SAMPLE_DOC })
    card.setMode('split')
    expect(card.previewView).not.toBeNull()

    // Dragging in split preview updates the shared store immediately
    getTableLayoutStore(card.previewView!).setColWidth('h:name|role|note#0', 0, 310)
    expect(getTableLayoutStore(card.view).get('h:name|role|note#0')?.cols?.['0']).toBe(310)
    expect(
      card.previewView!.dom.querySelectorAll<HTMLElement>('.wb-table-grid colgroup col')[0].style
        .width,
    ).toBe('310px')
  })
})
