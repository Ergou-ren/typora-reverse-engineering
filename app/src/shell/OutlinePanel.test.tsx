// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from '@codemirror/state'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { OutlinePanel } from './OutlinePanel'
import { computeTopVisibleLine, type OutlineViewLike } from './outlineSync'
import { resetLocaleForTests, setLocale } from '../i18n'
import type { CardManager } from './cardManager'
import type { CardEvent, CardInstance, StructureNode } from './types'

interface MockEditorEnv {
  scroller: HTMLDivElement
  view: OutlineViewLike & { dom: HTMLDivElement; contentDOM: HTMLDivElement }
  setTopLine: (line: number) => void
  setCursorLine: (line: number) => void
  setThrowOnMeasure: (shouldThrow: boolean) => void
}

function makeMockEditorEnv(totalLines: number, initialLine = 1): MockEditorEnv {
  const lines = Array.from({ length: totalLines }, (_, i) => `Line ${i + 1}`)
  const doc = Text.of(lines)
  const scroller = document.createElement('div')
  scroller.className = 'wb-editor-scroll'
  Object.defineProperty(scroller, 'scrollHeight', { value: totalLines * 24, configurable: true })
  Object.defineProperty(scroller, 'clientHeight', { value: 400, configurable: true })
  scroller.style.overflowY = 'auto'

  const dom = document.createElement('div')
  const contentDOM = document.createElement('div')
  dom.appendChild(contentDOM)
  scroller.appendChild(dom)
  document.body.appendChild(scroller)

  let topLine = initialLine
  let cursorHead = doc.line(initialLine).from
  let throwOnMeasure = false

  vi.spyOn(scroller, 'getBoundingClientRect').mockImplementation(
    () =>
      ({
        top: 80,
        left: 0,
        right: 800,
        bottom: 480,
        width: 800,
        height: 400,
        x: 0,
        y: 80,
        toJSON: () => ({}),
      }) as DOMRect,
  )
  vi.spyOn(contentDOM, 'getBoundingClientRect').mockImplementation(
    () =>
      ({
        top: 80 - (topLine - 1) * 24,
        left: 0,
        right: 800,
        bottom: 80 + totalLines * 24,
        width: 800,
        height: totalLines * 24,
        x: 0,
        y: 80 - (topLine - 1) * 24,
        toJSON: () => ({}),
      }) as DOMRect,
  )

  const view: OutlineViewLike & { dom: HTMLDivElement; contentDOM: HTMLDivElement } = {
    dom,
    contentDOM,
    get documentTop() {
      return 80 - (topLine - 1) * 24
    },
    get state() {
      return {
        doc,
        selection: { main: { head: cursorHead } },
      }
    },
    lineBlockAtHeight(height: number) {
      if (throwOnMeasure) throw new Error('layout not ready')
      const lineNum = Math.min(totalLines, Math.max(1, Math.floor(height / 24) + 1))
      return { from: doc.line(lineNum).from }
    },
  }

  return {
    scroller,
    view,
    setTopLine: (line: number) => {
      topLine = line
      scroller.scrollTop = Math.max(0, (line - 1) * 24)
    },
    setCursorLine: (line: number) => {
      const clamped = Math.min(totalLines, Math.max(1, line))
      cursorHead = doc.line(clamped).from
    },
    setThrowOnMeasure: (flag: boolean) => {
      throwOnMeasure = flag
    },
  }
}

function makeMarkdownCard(opts: {
  headings: StructureNode[]
  env: MockEditorEnv
  mode?: 'hybrid' | 'source' | 'split'
  previewEnv?: MockEditorEnv
}) {
  const listeners = new Set<(e: CardEvent) => void>()
  const locate = vi.fn()
  const card = {
    kind: 'markdown' as const,
    mode: opts.mode ?? 'hybrid',
    view: opts.env.view,
    previewView: opts.previewEnv?.view ?? null,
    title: () => 'doc.md',
    path: () => '/ws/doc.md',
    dirty: () => false,
    structure: () => opts.headings,
    locate,
    onChange: (fn: (e: CardEvent) => void) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    emit: (type: CardEvent['type']) => {
      for (const l of listeners) l({ type })
    },
  }
  return {
    card: card as unknown as CardInstance & { emit: (t: CardEvent['type']) => void },
    locate,
  }
}

describe('computeTopVisibleLine & OutlinePanel active sync (Issue #284)', () => {
  let root: Root | null = null
  let container: HTMLDivElement

  beforeEach(() => {
    setLocale('en')
    container = document.createElement('div')
    document.body.appendChild(container)
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(16)
      return 1
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  })

  afterEach(() => {
    if (root) act(() => root!.unmount())
    root = null
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    resetLocaleForTests()
  })

  function mount(card: CardInstance | null) {
    const manager = { focused: card } as unknown as CardManager
    act(() => {
      root = createRoot(container)
      root.render(<OutlinePanel manager={manager} />)
    })
  }

  function currentRowTitle(): string | null {
    return (
      container.querySelector('.wb-outlinerow.current .wb-outlinerow-title')?.textContent ?? null
    )
  }

  function outlineRows(): HTMLElement[] {
    return Array.from(container.querySelectorAll<HTMLElement>('.wb-outlinerow'))
  }

  it('uses CM6 lineBlockAtHeight instead of elementFromPoint and preserves state on geometry errors', () => {
    const env = makeMockEditorEnv(120, 42)
    const efp = vi.fn(() => null)
    Object.defineProperty(document, 'elementFromPoint', { value: efp, configurable: true })

    // topOffset=24 shifts 1 line down (24px per line) from line 42 -> line 43
    expect(computeTopVisibleLine(env.view, env.scroller, 24)).toBe(43)
    expect(efp).not.toHaveBeenCalled()

    // When geometry throws, returns null instead of falling back to line 1 (H1)
    env.setThrowOnMeasure(true)
    expect(computeTopVisibleLine(env.view, env.scroller, 24)).toBeNull()
  })

  it('highlights clicked middle/bottom/short-doc headings immediately and never rebounds during programmatic smooth scroll', () => {
    const headings: StructureNode[] = [
      { title: 'Introduction', level: 1, line: 1 },
      { title: 'Architecture', level: 2, line: 45 },
      { title: 'Conclusion', level: 2, line: 110 },
    ]
    const env = makeMockEditorEnv(120, 1)
    const { card, locate } = makeMarkdownCard({ headings, env })
    mount(card)

    expect(currentRowTitle()).toBe('Introduction')

    // 1. Click middle heading: highlights immediately & ignores smooth-scroll top-line landing above it
    act(() => {
      outlineRows()[1].click()
    })
    expect(locate).toHaveBeenCalledWith({ line: 45 })
    expect(currentRowTitle()).toBe('Architecture')

    // Simulate locate()'s centered smooth scroll where viewport top stops at line 28 (under Introduction)
    act(() => {
      env.setTopLine(12)
      env.scroller.dispatchEvent(new Event('scroll'))
      env.setTopLine(28)
      env.scroller.dispatchEvent(new Event('scroll'))
    })
    expect(currentRowTitle()).toBe('Architecture')

    // 2. Click bottom heading (clamped by maxScrollTop): stays pinned on Conclusion
    act(() => {
      outlineRows()[2].click()
    })
    expect(locate).toHaveBeenCalledWith({ line: 110 })
    expect(currentRowTitle()).toBe('Conclusion')

    act(() => {
      env.setTopLine(80)
      env.scroller.dispatchEvent(new Event('scroll'))
    })
    expect(currentRowTitle()).toBe('Conclusion')

    // 3. Real user wheel unlocks Click-Pin and resumes scroll tracking
    act(() => {
      env.setTopLine(50)
      env.scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 }))
      env.scroller.dispatchEvent(new Event('scroll'))
    })
    expect(currentRowTitle()).toBe('Architecture')

    // 4. Short document (no scrolling at all): clicking last heading stays highlighted
    const shortHeadings: StructureNode[] = [
      { title: 'Short H1', level: 1, line: 1 },
      { title: 'Short H2', level: 2, line: 8 },
    ]
    const shortEnv = makeMockEditorEnv(12, 1)
    const shortCard = makeMarkdownCard({ headings: shortHeadings, env: shortEnv }).card
    act(() => {
      root!.render(<OutlinePanel manager={{ focused: shortCard } as unknown as CardManager} />)
    })
    expect(currentRowTitle()).toBe('Short H1')
    act(() => {
      outlineRows()[1].click()
    })
    expect(currentRowTitle()).toBe('Short H2')
    act(() => {
      shortEnv.setTopLine(1)
      shortEnv.scroller.dispatchEvent(new Event('scroll'))
    })
    expect(currentRowTitle()).toBe('Short H2')
  })

  it('unlocks Click-Pin on editor pointerdown and navigation keys and follows cursor section', () => {
    const headings: StructureNode[] = [
      { title: 'Alpha', level: 1, line: 1 },
      { title: 'Beta', level: 2, line: 30 },
      { title: 'Gamma', level: 2, line: 60 },
    ]
    const env = makeMockEditorEnv(80, 1)
    const { card } = makeMarkdownCard({ headings, env })
    mount(card)

    // Pin to Gamma
    act(() => {
      outlineRows()[2].click()
    })
    expect(currentRowTitle()).toBe('Gamma')

    // Typing a normal character does not break Click-Pin
    act(() => {
      env.setCursorLine(5)
      env.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
    })
    expect(currentRowTitle()).toBe('Gamma')

    // Pointer click inside editor contentDOM unlocks and syncs to cursor section (Alpha)
    act(() => {
      env.setCursorLine(5)
      env.view.contentDOM.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(currentRowTitle()).toBe('Alpha')

    // ArrowDown navigation into Beta section updates highlight via cursor line
    act(() => {
      env.setCursorLine(35)
      env.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    expect(currentRowTitle()).toBe('Beta')
  })

  it('tracks previewView scroll container in Markdown split mode', () => {
    const headings: StructureNode[] = [
      { title: 'Part 1', level: 1, line: 1 },
      { title: 'Part 2', level: 2, line: 40 },
      { title: 'Part 3', level: 2, line: 80 },
    ]
    const sourceEnv = makeMockEditorEnv(100, 1)
    const previewEnv = makeMockEditorEnv(100, 1)
    const { card } = makeMarkdownCard({
      headings,
      env: sourceEnv,
      mode: 'split',
      previewEnv,
    })
    mount(card)

    expect(currentRowTitle()).toBe('Part 1')

    // Scrolling the right preview pane updates the outline highlight
    act(() => {
      previewEnv.setTopLine(82)
      previewEnv.scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: 300 }))
      previewEnv.scroller.dispatchEvent(new Event('scroll'))
    })
    expect(currentRowTitle()).toBe('Part 3')
  })

  it('syncs PDF getPageNumber() and preserves same-page sub-item click highlight until real page flip', () => {
    const listeners = new Set<(e: CardEvent) => void>()
    let page = 1
    const locate = vi.fn((loc: { page?: number }) => {
      if (loc.page !== undefined) {
        page = loc.page
        for (const l of listeners) l({ type: 'structure' })
      }
    })
    const pdfCard = {
      kind: 'pdf' as const,
      title: () => 'book.pdf',
      path: () => '/ws/book.pdf',
      dirty: () => false,
      getPageNumber: () => page,
      locate,
      structure: (): StructureNode[] => [
        { title: 'Chapter 1', page: 1 },
        { title: 'Section 2.1', page: 5 },
        { title: 'Section 2.2 (same page)', page: 5 },
        { title: 'Chapter 3', page: 10 },
      ],
      onChange: (fn: (e: CardEvent) => void) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    } as unknown as CardInstance

    mount(pdfCard)
    expect(currentRowTitle()).toBe('Chapter 1')

    // Click the second outline entry on page 5: stays highlighted on Section 2.2 (not jumping to 2.1)
    act(() => {
      outlineRows()[2].click()
    })
    expect(locate).toHaveBeenCalledWith({ page: 5 })
    expect(currentRowTitle()).toBe('Section 2.2 (same page)')

    // Real page flip to page 11 clears the pin and matches Chapter 3 (page <= 11)
    act(() => {
      page = 11
      for (const l of listeners) l({ type: 'structure' })
    })
    expect(currentRowTitle()).toBe('Chapter 3')
  })

  it('keeps EPUB same-spine fragment, Table sheet, and MindMap node clicks highlighted consistently', () => {
    // 1. EPUB with two fragments inside spine 1
    const epubListeners = new Set<(e: CardEvent) => void>()
    let spine = 0
    const epubCard = {
      kind: 'epub' as const,
      title: () => 'guide.epub',
      path: () => '/ws/guide.epub',
      dirty: () => false,
      getCurrentSpineIndex: () => spine,
      locate: vi.fn((loc: { spineIndex?: number }) => {
        if (loc.spineIndex !== undefined) {
          spine = loc.spineIndex
          for (const l of epubListeners) l({ type: 'structure' })
        }
      }),
      structure: (): StructureNode[] => [
        { title: 'Cover', spineIndex: 0 },
        { title: 'Ch 1 Start', spineIndex: 1, fragment: 's1' },
        { title: 'Ch 1 Deep Dive', spineIndex: 1, fragment: 's2' },
        { title: 'Ch 2', spineIndex: 2 },
      ],
      onChange: (fn: (e: CardEvent) => void) => {
        epubListeners.add(fn)
        return () => epubListeners.delete(fn)
      },
    } as unknown as CardInstance

    mount(epubCard)
    expect(currentRowTitle()).toBe('Cover')

    act(() => {
      outlineRows()[2].click()
    })
    expect(currentRowTitle()).toBe('Ch 1 Deep Dive')

    // Flipping to spine 2 clears fragment pin and highlights Ch 2
    act(() => {
      spine = 2
      for (const l of epubListeners) l({ type: 'structure' })
    })
    expect(currentRowTitle()).toBe('Ch 2')

    // 2. Table sheet click & external switch
    const tableListeners = new Set<(e: CardEvent) => void>()
    let sheet = 0
    const tableCard = {
      kind: 'table' as const,
      title: () => 'metrics.xlsx',
      path: () => '/ws/metrics.xlsx',
      dirty: () => false,
      getActiveSheetIndex: () => sheet,
      locate: vi.fn((loc: { sheetIndex?: number }) => {
        if (loc.sheetIndex !== undefined) {
          sheet = loc.sheetIndex
          for (const l of tableListeners) l({ type: 'structure' })
        }
      }),
      structure: (): StructureNode[] => [
        { title: 'Summary', sheetIndex: 0 },
        { title: 'Raw Data', sheetIndex: 1 },
      ],
      onChange: (fn: (e: CardEvent) => void) => {
        tableListeners.add(fn)
        return () => tableListeners.delete(fn)
      },
    } as unknown as CardInstance

    act(() => {
      root!.render(<OutlinePanel manager={{ focused: tableCard } as unknown as CardManager} />)
    })
    expect(currentRowTitle()).toBe('Summary')
    act(() => {
      outlineRows()[1].click()
    })
    expect(currentRowTitle()).toBe('Raw Data')

    // 3. MindMap node click
    const mmListeners = new Set<(e: CardEvent) => void>()
    let nodeId = 'root'
    const mmCard = {
      kind: 'mindmap' as const,
      title: () => 'plan.mindmap',
      path: () => '/ws/plan.mindmap',
      dirty: () => false,
      getSelectedNodeId: () => nodeId,
      locate: vi.fn((loc: { nodeId?: string }) => {
        if (loc.nodeId !== undefined) {
          nodeId = loc.nodeId
          for (const l of mmListeners) l({ type: 'structure' })
        }
      }),
      structure: (): StructureNode[] => [
        { title: 'Root', nodeId: 'root', children: [{ title: 'Branch A', nodeId: 'a' }] },
      ],
      onChange: (fn: (e: CardEvent) => void) => {
        mmListeners.add(fn)
        return () => mmListeners.delete(fn)
      },
    } as unknown as CardInstance

    act(() => {
      root!.render(<OutlinePanel manager={{ focused: mmCard } as unknown as CardManager} />)
    })
    expect(currentRowTitle()).toBe('Root')
    act(() => {
      outlineRows()[1].click()
    })
    expect(currentRowTitle()).toBe('Branch A')
  })
})
