// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import { t } from '../i18n'
import { browserPlatform } from '../platform/browser'
import type { MdBacklinkItem, Platform } from '../platform/types'
import { BacklinksPanel } from './BacklinksPanel'
import { Sidebar } from './Sidebar'
import type { CardManager } from './cardManager'
import type { CardEvent, CardInstance, CardLocation } from './types'
import { getUi, setUi } from './uiStore'
import type { WorkspaceController } from './workspaceController'
import {
  extractLiveDocSnapshot,
  resetWorkspaceIndexForTest,
  setLiveOverlay,
  syncWorkspaceIndex,
} from './workspaceIndex'

function makeFakeCard(opts: {
  kind: string
  path: string | null
  title?: string
  onLocate?: (loc: CardLocation) => void
}) {
  let cardPath = opts.path
  const listeners = new Set<(ev: CardEvent) => void>()
  const card: CardInstance & { setPath: (next: string | null) => void } = {
    kind: opts.kind,
    mount: () => {},
    unmount: () => {},
    focus: () => {},
    path: () => cardPath,
    title: () => opts.title ?? (cardPath ? (cardPath.split('/').pop() ?? cardPath) : 'Untitled'),
    dirty: () => false,
    dispose: () => {},
    locate: (loc) => opts.onLocate?.(loc),
    onChange: (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    setPath(next) {
      cardPath = next
      for (const l of listeners) l({ type: 'path' })
    },
  }
  return card
}

function makeFakeManager(initialFocused: CardInstance | null) {
  let focused = initialFocused
  const changeListeners = new Set<() => void>()
  const cardEventListeners = new Set<(card: CardInstance, ev: CardEvent) => void>()
  const openSpy = vi.fn(async (_path: string): Promise<CardInstance | null> => null)
  const mgr = {
    cards: initialFocused ? [initialFocused] : ([] as CardInstance[]),
    get focused() {
      return focused
    },
    onChange(cb: () => void) {
      changeListeners.add(cb)
      return () => changeListeners.delete(cb)
    },
    onCardEvent(cb: (card: CardInstance, ev: CardEvent) => void) {
      cardEventListeners.add(cb)
      return () => cardEventListeners.delete(cb)
    },
    open: openSpy,
    openUntitled: vi.fn(async () => null),
    openKind: vi.fn(async () => null),
    setFocused(next: CardInstance | null) {
      focused = next
      mgr.cards = next ? [next] : []
      for (const l of changeListeners) l()
    },
  }
  return { mgr, openSpy }
}

function makeMockPlatform(backlinks: MdBacklinkItem[]): Platform {
  return {
    ...browserPlatform,
    os: 'mac',
    mdIndexSyncWorkspace: vi.fn(async (wsRoot: string) => ({
      workspaceRoot: wsRoot,
      totalFiles: 2,
      indexedFiles: 2,
      skippedFiles: 0,
      removedFiles: 0,
      durationMs: 1,
    })),
    mdIndexFiles: vi.fn(async () => [
      { path: '/ws/a.md', relPath: 'a.md', title: 'Alpha', headings: ['Alpha'] },
      { path: '/ws/b.md', relPath: 'b.md', title: 'Beta', headings: ['Beta'] },
    ]),
    mdIndexBacklinks: vi.fn(async () => backlinks),
    mdIndexTasks: vi.fn(async () => ({ tasks: [], countsByDate: {} })),
  }
}

describe('BacklinksPanel', () => {
  let container: HTMLDivElement | null = null
  let root: Root | null = null

  beforeEach(() => {
    resetWorkspaceIndexForTest()
    setUi({ workspaceRoot: '/ws', homeTab: 'backlinks', sidebarPanel: 'home', sidebarOpen: true })
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    container?.remove()
    container = null
    resetWorkspaceIndexForTest()
  })

  function mount(node: React.ReactNode) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => root!.render(node))
  }

  it('renders empty states for non-Markdown, untitled, and unlinked Markdown cards', async () => {
    const plat = makeMockPlatform([])
    await syncWorkspaceIndex('/ws', plat)

    const pdfCard = makeFakeCard({ kind: 'pdf', path: '/ws/paper.pdf' })
    const { mgr } = makeFakeManager(pdfCard)
    mount(<BacklinksPanel manager={mgr as unknown as CardManager} />)
    expect(container!.textContent).toContain(t('backlinks.notMarkdown'))

    const untitledMd = makeFakeCard({ kind: 'markdown', path: null })
    act(() => mgr.setFocused(untitledMd))
    expect(container!.textContent).toContain(t('backlinks.unsavedDoc'))

    const savedMd = makeFakeCard({ kind: 'markdown', path: '/ws/b.md' })
    await act(async () => {
      mgr.setFocused(savedMd)
      await Promise.resolve()
    })
    expect(container!.textContent).toContain(t('backlinks.empty'))
  })

  it('groups SQLite + Live Overlay backlinks and navigates with locate({ line, flash: true }) on click', async () => {
    const plat = makeMockPlatform([
      {
        sourcePath: '/ws/a.md',
        sourceTitle: 'Alpha',
        line: 4,
        col: 5,
        targetRaw: 'b',
        heading: '',
        alias: '',
        kind: 'wikilink',
        context: 'See [[b]] for architecture details.',
      },
      {
        sourcePath: '/ws/a.md',
        sourceTitle: 'Alpha',
        line: 9,
        col: 1,
        targetRaw: 'b.md',
        heading: '',
        alias: 'Beta',
        kind: 'markdown',
        context: 'Also read [Beta](b.md).',
      },
    ])
    await syncWorkspaceIndex('/ws', plat)

    const bCard = makeFakeCard({ kind: 'markdown', path: '/ws/b.md' })
    const locateSpy = vi.fn()
    const aCard = makeFakeCard({ kind: 'markdown', path: '/ws/a.md', onLocate: locateSpy })
    const { mgr, openSpy } = makeFakeManager(bCard)
    openSpy.mockResolvedValue(aCard)

    await act(async () => {
      mount(<BacklinksPanel manager={mgr as unknown as CardManager} />)
      await Promise.resolve()
    })

    const groups = container!.querySelectorAll('.wb-backlinks-group')
    expect(groups).toHaveLength(1)
    expect(groups[0].querySelector('.wb-backlinks-doc-title')?.textContent).toBe('Alpha')
    expect(groups[0].querySelector('.wb-backlinks-count')?.textContent).toBe('2')

    const items = container!.querySelectorAll<HTMLButtonElement>('.wb-backlinks-item')
    expect(items).toHaveLength(2)
    expect(items[0].getAttribute('data-kind')).toBe('wikilink')
    expect(items[1].getAttribute('data-kind')).toBe('markdown')
    // Wikilink rows omit noisy link-kind pills; Markdown links keep a subtle suffix
    expect(items[0].querySelector('.wb-backlinks-kind')).toBeNull()
    expect(items[1].querySelector('.wb-backlinks-kind')?.getAttribute('data-kind')).toBe('markdown')
    // Inline C1 highlight pills wrap referenced targets via pure React nodes
    expect(items[0].querySelector('.wb-backlinks-hl')?.textContent).toBe('[[b]]')
    expect(items[1].querySelector('.wb-backlinks-hl')?.textContent).toBe('[Beta](b.md)')
    expect(items[0].querySelector('.wb-backlinks-line')?.textContent).toBe('L4')
    expect(items[1].querySelector('.wb-backlinks-line')?.textContent).toBe('L9')
    // Source card header includes M2 icon and collapses/expands citations locally
    const groupHdr = groups[0].querySelector<HTMLButtonElement>('.wb-backlinks-group-hdr')!
    expect(groupHdr.querySelector('.wb-md-badge-icon')).not.toBeNull()
    expect(groupHdr.getAttribute('aria-expanded')).toBe('true')
    act(() => groupHdr.click())
    expect(groupHdr.getAttribute('aria-expanded')).toBe('false')
    expect(groups[0].querySelectorAll('.wb-backlinks-item')).toHaveLength(0)
    act(() => groupHdr.click())
    expect(groupHdr.getAttribute('aria-expanded')).toBe('true')
    expect(groups[0].querySelectorAll('.wb-backlinks-item')).toHaveLength(2)

    // Click second backlink item -> opens /ws/a.md and calls locate({ line: 9, flash: true })
    const refreshedItems = container!.querySelectorAll<HTMLButtonElement>('.wb-backlinks-item')
    await act(async () => {
      refreshedItems[1].click()
      await Promise.resolve()
    })
    expect(openSpy).toHaveBeenCalledWith('/ws/a.md')
    expect(locateSpy).toHaveBeenCalledWith({ line: 9, flash: true })

    // Live overlay from an unsaved card immediately adds a 2nd group
    act(() => {
      setLiveOverlay(
        '/ws/c.md',
        extractLiveDocSnapshot({
          source: '# Unsaved Gamma\nLive mention [[b]] right here.',
          sourcePath: '/ws/c.md',
          workspaceRoot: '/ws',
        }),
      )
    })

    const updatedGroups = container!.querySelectorAll('.wb-backlinks-group')
    expect(updatedGroups).toHaveLength(2)
    expect(updatedGroups[1].querySelector('.wb-backlinks-doc-title')?.textContent).toBe(
      'Unsaved Gamma',
    )
  })
})

describe('Sidebar adaptive top-half tabs (ADR 0017 §2.4)', () => {
  let container: HTMLDivElement | null = null
  let root: Root | null = null

  beforeEach(() => {
    resetWorkspaceIndexForTest()
    setUi({ workspaceRoot: '/ws', homeTab: 'backlinks', sidebarPanel: 'home', sidebarOpen: true })
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    container?.remove()
    container = null
    resetWorkspaceIndexForTest()
  })

  it('switches 3rd tab smoothly between Backlinks (Markdown), Annotations (PDF/EPUB), and 2 tabs (other)', () => {
    const mdCard = makeFakeCard({ kind: 'markdown', path: '/ws/b.md' })
    const pdfCard = makeFakeCard({ kind: 'pdf', path: '/ws/paper.pdf' })
    const epubCard = makeFakeCard({ kind: 'epub', path: '/ws/book.epub' })
    const termCard = makeFakeCard({ kind: 'terminal', path: null })
    const { mgr } = makeFakeManager(mdCard)
    const fakeController = {
      tree: {
        root: '/ws',
        rows: () => [],
        entries: () => [],
        isExpanded: () => false,
        toggle: async () => {},
        subscribe: () => () => {},
      },
      openFolder: async () => {},
    } as unknown as WorkspaceController

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() =>
      root!.render(<Sidebar controller={fakeController} manager={mgr as unknown as CardManager} />),
    )

    const tabLabels = () =>
      Array.from(container!.querySelectorAll('.wb-hometabs button')).map((b) => b.textContent)

    // Markdown focused -> Files / Outline / Backlinks
    expect(tabLabels()).toEqual([t('sidebar.files'), t('sidebar.outline'), t('sidebar.backlinks')])
    expect(container!.querySelector('.wb-hometabs button.active')?.textContent).toBe(
      t('sidebar.backlinks'),
    )

    // Switch to PDF -> adapts to Files / Outline / Annotations and syncs homeTab
    act(() => mgr.setFocused(pdfCard))
    expect(tabLabels()).toEqual([
      t('sidebar.files'),
      t('sidebar.outline'),
      t('sidebar.annotations'),
    ])
    expect(container!.querySelector('.wb-hometabs button.active')?.textContent).toBe(
      t('sidebar.annotations'),
    )
    expect(getUi().homeTab).toBe('annotations')

    // Switch to EPUB -> stays Annotations
    act(() => mgr.setFocused(epubCard))
    expect(tabLabels()).toEqual([
      t('sidebar.files'),
      t('sidebar.outline'),
      t('sidebar.annotations'),
    ])

    // Switch back to Markdown -> adapts back to Backlinks
    act(() => mgr.setFocused(mdCard))
    expect(tabLabels()).toEqual([t('sidebar.files'), t('sidebar.outline'), t('sidebar.backlinks')])
    expect(getUi().homeTab).toBe('backlinks')

    // Switch to Terminal -> keeps compact 2 tabs (Files / Outline) without clobbering homeTab
    act(() => mgr.setFocused(termCard))
    expect(tabLabels()).toEqual([t('sidebar.files'), t('sidebar.outline')])
    expect(container!.querySelector('.wb-hometabs button.active')?.textContent).toBe(
      t('sidebar.files'),
    )
    expect(getUi().homeTab).toBe('backlinks')
  })
})
