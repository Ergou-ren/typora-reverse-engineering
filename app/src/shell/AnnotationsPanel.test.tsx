// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { AnnotationsPanel } from './AnnotationsPanel'
import { filterAnnotationsByColor, groupAnnotationsByPage } from './annotationsModel'
import type { CardManager } from './cardManager'
import type { CardAnnotationItem, CardEvent, CardInstance, CardLocation } from './types'
import { t } from '../i18n'
import { registerCommand } from '../commands/registry'

function makeFakeManager(initialFocused: CardInstance | null) {
  let focused = initialFocused
  const listeners = new Set<() => void>()
  const mgr = {
    get focused() {
      return focused
    },
    onChange(cb: () => void) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    setFocused(next: CardInstance | null) {
      focused = next
      for (const l of listeners) l()
    },
  }
  return mgr
}

function makeFakePdfCard(items: CardAnnotationItem[], onLocate?: (loc: CardLocation) => void) {
  let list = [...items]
  const listeners = new Set<(ev: CardEvent) => void>()
  const card: CardInstance & { setItems: (next: CardAnnotationItem[]) => void } = {
    kind: 'pdf',
    mount: () => {},
    unmount: () => {},
    focus: () => {},
    path: () => '/ws/paper.pdf',
    title: () => 'paper.pdf',
    dirty: () => false,
    dispose: () => {},
    annotations: () => list,
    locate: (loc) => onLocate?.(loc),
    onChange: (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    setItems(next) {
      list = [...next]
      for (const l of listeners) l({ type: 'annotations' })
    },
  }
  return card
}

describe('AnnotationsPanel', () => {
  let container: HTMLDivElement | null = null
  let root: Root | null = null

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    container?.remove()
    container = null
  })

  it('groups annotations by ascending page number', () => {
    const groups = groupAnnotationsByPage([
      { id: 'a2', kind: 'highlight', color: 'green', page: 5, quote: 'q2', note: '' },
      { id: 'a1', kind: 'note', color: 'yellow', page: 2, quote: 'q1', note: 'n1' },
      { id: 'a3', kind: 'highlight', color: 'pink', page: 2, quote: 'q3', note: '' },
    ])
    expect(groups.map((g) => g.page)).toEqual([2, 5])
    expect(groups[0].items.map((i) => i.id)).toEqual(['a1', 'a3'])
    expect(groups[1].items.map((i) => i.id)).toEqual(['a2'])
  })

  it('shows non-PDF hint when no PDF is focused and updates when focus switches to a PDF', () => {
    const mdCard: CardInstance = {
      kind: 'markdown',
      mount: () => {},
      unmount: () => {},
      focus: () => {},
      path: () => '/ws/note.md',
      title: () => 'note.md',
      dirty: () => false,
      dispose: () => {},
      onChange: () => () => {},
    }
    const locateSpy = vi.fn()
    const pdfCard = makeFakePdfCard(
      [
        {
          id: 'ann-1',
          kind: 'note',
          color: 'blue',
          page: 3,
          quote: 'Relocated excerpt',
          note: 'Check equation',
        },
        {
          id: 'ann-2',
          kind: 'highlight',
          color: 'yellow',
          page: 1,
          quote: 'Missing excerpt',
          note: '',
          unlocated: true,
        },
      ],
      locateSpy,
    )

    const mgr = makeFakeManager(mdCard)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    act(() => {
      root!.render(<AnnotationsPanel manager={mgr as unknown as CardManager} />)
    })
    expect(container.textContent).toContain(t('annotations.notPdf'))

    // Focus switches to PDF card -> grouped list appears
    act(() => {
      mgr.setFocused(pdfCard)
    })
    const headers = Array.from(container.querySelectorAll('.wb-annots-pagehdr')).map(
      (e) => e.textContent,
    )
    expect(headers).toEqual([
      t('annotations.pageHeader', { page: 1 }),
      t('annotations.pageHeader', { page: 3 }),
    ])
    expect(container.querySelector('.wb-annots-unlocated')?.textContent).toBe(
      t('annotations.unlocated'),
    )
    expect(container.querySelector('.wb-annots-note')?.textContent).toBe('Check equation')

    // Click item -> calls card.locate with page & annotationId
    const itemEl = container.querySelector<HTMLDivElement>('[data-annotation-id="ann-1"]')!
    act(() => {
      itemEl.click()
    })
    expect(locateSpy).toHaveBeenCalledWith({ page: 3, annotationId: 'ann-1' })

    // Live update when card emits annotations event (e.g. deleted all)
    act(() => {
      pdfCard.setItems([])
    })
    expect(container.textContent).toContain(t('annotations.empty'))
  })

  it('groups EPUB annotations by chapter title (with fallback) and locates with spineIndex, cfi, and annotationId', () => {
    const locateSpy = vi.fn()
    let list: CardAnnotationItem[] = [
      {
        id: 'epub-ann-2',
        kind: 'note',
        color: 'green',
        page: 4,
        spineIndex: 3,
        chapterTitle: '',
        cfi: 'epubcfi(/6/8!/4/2,/1:0,/1:12)',
        quote: 'Unlabeled chapter quote',
        note: 'Verify proof',
        unlocated: true,
      },
      {
        id: 'epub-ann-1',
        kind: 'highlight',
        color: 'yellow',
        page: 2,
        spineIndex: 1,
        chapterTitle: 'Chapter 2: Consensus',
        cfi: 'epubcfi(/6/4!/4/6,/1:4,/1:20)',
        quote: 'Raft leader election',
        note: '',
      },
    ]
    const listeners = new Set<(ev: CardEvent) => void>()
    const epubCard: CardInstance = {
      kind: 'epub',
      mount: () => {},
      unmount: () => {},
      focus: () => {},
      path: () => '/ws/book.epub',
      title: () => 'book.epub',
      dirty: () => false,
      dispose: () => {},
      annotations: () => list,
      locate: (loc) => locateSpy(loc),
      onChange: (cb) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    }

    const mgr = makeFakeManager(epubCard)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<AnnotationsPanel manager={mgr as unknown as CardManager} />)
    })

    const headers = Array.from(container.querySelectorAll('.wb-annots-pagehdr')).map(
      (e) => e.textContent,
    )
    expect(headers).toEqual([
      'Chapter 2: Consensus',
      t('annotations.chapterHeader', { chapter: 4 }),
    ])

    const item1 = container.querySelector<HTMLDivElement>('[data-annotation-id="epub-ann-1"]')!
    act(() => {
      item1.click()
    })
    expect(locateSpy).toHaveBeenCalledWith({
      spineIndex: 1,
      cfi: 'epubcfi(/6/4!/4/6,/1:4,/1:20)',
      annotationId: 'epub-ann-1',
    })

    const unlocatedBadge = container.querySelector<HTMLElement>('.wb-annots-unlocated')
    expect(unlocatedBadge?.textContent).toBe(t('annotations.unlocated'))
    expect(unlocatedBadge?.title).toBe(t('annotations.epubUnlocatedTip'))

    // Empty state for EPUB uses EPUB-specific text and omits the PDF-only import button.
    list = []
    act(() => {
      for (const l of listeners) l({ type: 'annotations' })
    })
    expect(container.textContent).toContain(t('annotations.epubEmpty'))
    expect(container.textContent).not.toContain(t('cmd.metadata.importAnnotations'))
  })

  it('supports 4-color filtering, filtered empty reset, chapter/page collapse, separate note footer, and auto-reset on card switch (Issue #288)', () => {
    const itemsA: CardAnnotationItem[] = [
      {
        id: 'a-1',
        kind: 'note',
        color: 'yellow',
        page: 1,
        spineIndex: 0,
        chapterTitle: 'Ch 1: Ownership',
        cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:8)',
        quote: 'Each value in Rust has an owner.',
        note: 'Zero GC pauses at runtime',
      },
      {
        id: 'a-2',
        kind: 'highlight',
        color: 'blue',
        page: 1,
        spineIndex: 0,
        chapterTitle: 'Ch 1: Ownership',
        cfi: 'epubcfi(/6/2!/4/4,/1:0,/1:10)',
        quote: 'Immutable borrows can alias freely.',
        note: '',
      },
      {
        id: 'a-3',
        kind: 'highlight',
        color: 'green',
        page: 2,
        spineIndex: 1,
        chapterTitle: 'Ch 2: Structs',
        cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:12)',
        quote: 'Impl blocks group methods cleanly.',
        note: '   ',
        unlocated: true,
      },
    ]
    expect(filterAnnotationsByColor(itemsA, null).map((i) => i.id)).toEqual(['a-1', 'a-2', 'a-3'])
    expect(filterAnnotationsByColor(itemsA, 'blue').map((i) => i.id)).toEqual(['a-2'])
    expect(filterAnnotationsByColor(itemsA, 'pink')).toEqual([])

    const cardA: CardInstance = {
      kind: 'epub',
      mount: () => {},
      unmount: () => {},
      focus: () => {},
      path: () => '/ws/rust.epub',
      title: () => 'rust.epub',
      dirty: () => false,
      dispose: () => {},
      annotations: () => itemsA,
      locate: vi.fn(),
      onChange: () => () => {},
    }
    const cardB = makeFakePdfCard([
      {
        id: 'b-1',
        kind: 'highlight',
        color: 'pink',
        page: 7,
        quote: 'PDF pink highlight',
        note: '',
      },
    ])

    const mgr = makeFakeManager(cardA)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root!.render(<AnnotationsPanel manager={mgr as unknown as CardManager} />)
    })

    // Toolbar total count + All active
    expect(container.querySelector('.wb-annots-count')?.textContent).toBe(
      t('annotations.count', { count: 3 }),
    )
    expect(container.querySelector('[data-filter-color="all"]')?.getAttribute('aria-pressed')).toBe(
      'true',
    )

    // Separate note footer renders ONLY for items with non-empty trimmed notes
    const card1 = container.querySelector('[data-annotation-id="a-1"]')!
    const card2 = container.querySelector('[data-annotation-id="a-2"]')!
    const card3 = container.querySelector('[data-annotation-id="a-3"]')!
    expect(card1.querySelector('.wb-annots-note-foot')).not.toBeNull()
    expect(card1.querySelector('.wb-annots-note')?.textContent).toBe('Zero GC pauses at runtime')
    expect(card2.querySelector('.wb-annots-note-foot')).toBeNull()
    expect(card2.querySelector('.wb-annots-jump-inline')).not.toBeNull()
    expect(card3.querySelector('.wb-annots-note-foot')).toBeNull()
    expect(card3.querySelector('.wb-annots-unlocated')?.textContent).toBe(
      t('annotations.unlocated'),
    )

    // Group eyebrow count pills & collapse/expand toggle
    const groupHdrs = container.querySelectorAll<HTMLButtonElement>('.wb-annots-group-hdr')
    expect(groupHdrs).toHaveLength(2)
    expect(groupHdrs[0].querySelector('.wb-annots-group-count')?.textContent).toBe('2')
    expect(groupHdrs[1].querySelector('.wb-annots-group-count')?.textContent).toBe('1')
    expect(groupHdrs[0].getAttribute('aria-expanded')).toBe('true')

    act(() => {
      groupHdrs[0].click()
    })
    expect(groupHdrs[0].getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('[data-annotation-id="a-1"]')).toBeNull()
    expect(container.querySelector('[data-annotation-id="a-3"]')).not.toBeNull()

    // Re-expand group 1
    act(() => {
      groupHdrs[0].click()
    })
    expect(container.querySelector('[data-annotation-id="a-1"]')).not.toBeNull()

    // Filter by blue -> shows 1 / 3 annotations
    const blueBtn = container.querySelector<HTMLButtonElement>('[data-filter-color="blue"]')!
    act(() => {
      blueBtn.click()
    })
    expect(blueBtn.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('.wb-annots-count')?.textContent).toBe(
      t('annotations.countFiltered', { shown: 1, total: 3 }),
    )
    expect(container.querySelectorAll('.wb-annots-item')).toHaveLength(1)
    expect(container.querySelector('[data-annotation-id="a-2"]')).not.toBeNull()

    // Filter by pink (0 matches) -> shows empty filter prompt + one-click reset
    const pinkBtn = container.querySelector<HTMLButtonElement>('[data-filter-color="pink"]')!
    act(() => {
      pinkBtn.click()
    })
    expect(container.querySelector('[data-annotations-empty="filtered"]')).not.toBeNull()
    expect(container.textContent).toContain(t('annotations.filterEmpty'))
    const resetBtn = container.querySelector<HTMLButtonElement>(
      '[data-annotations-action="clear-filter"]',
    )!
    act(() => {
      resetBtn.click()
    })
    expect(container.querySelectorAll('.wb-annots-item')).toHaveLength(3)

    // Set filter + collapse, then switch focused card -> both auto-reset cleanly
    const rootEl = container
    act(() => {
      blueBtn.click()
      rootEl.querySelectorAll<HTMLButtonElement>('.wb-annots-group-hdr')[0]?.click()
    })
    act(() => {
      mgr.setFocused(cardB)
    })
    expect(rootEl.querySelector('[data-filter-color="all"]')?.getAttribute('aria-pressed')).toBe(
      'true',
    )
    expect(rootEl.querySelector('[data-annotation-id="b-1"]')).not.toBeNull()
  })

  it('renders minimal left-aligned empty states (no giant EmptyState box) and dispatches ADR 0002 open/import commands (Issue #288)', () => {
    const openSpy = vi.fn(() => true)
    const importSpy = vi.fn(() => true)
    registerCommand({
      id: 'file.open',
      title: 'Open File',
      titleKey: 'cmd.file.open',
      scope: 'global',
      run: openSpy,
    })
    registerCommand({
      id: 'metadata.importAnnotations',
      title: 'Import Annotations',
      titleKey: 'cmd.metadata.importAnnotations',
      scope: 'global',
      run: importSpy,
    })

    const emptyPdf = makeFakePdfCard([])
    const mgr = makeFakeManager(null)
    const rootEl = document.createElement('div')
    container = rootEl
    document.body.appendChild(rootEl)
    root = createRoot(rootEl)
    act(() => {
      root!.render(<AnnotationsPanel manager={mgr as unknown as CardManager} />)
    })

    expect(rootEl.querySelector('.wb-emptystate')).toBeNull()
    expect(rootEl.querySelector('[data-annotations-empty="not-reader"]')).not.toBeNull()
    act(() => {
      rootEl.querySelector<HTMLButtonElement>('[data-annotations-action="open-file"]')!.click()
    })
    expect(openSpy).toHaveBeenCalledTimes(1)

    act(() => {
      mgr.setFocused(emptyPdf)
    })
    expect(rootEl.querySelector('.wb-emptystate')).toBeNull()
    expect(rootEl.querySelector('[data-annotations-empty="pdf"]')).not.toBeNull()
    act(() => {
      rootEl
        .querySelector<HTMLButtonElement>('[data-annotations-action="import-annotations"]')!
        .click()
    })
    expect(importSpy).toHaveBeenCalledTimes(1)
  })
})
