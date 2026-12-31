// @vitest-environment jsdom
// Unit & interactive tests for Issue #272 sidebar visual refactor:
// - Icon rail bottom Preferences gear invokes `app.preferences` via ADR 0002 command system
// - FileTreePanel differentiates amber dirty dot vs gray open-clean dot live on `dirty` events
//   and maps Markdown (M2), Table, Excalidraw, Mindmap, Reader (PDF/EPUB), and Folder icons
// - OutlinePanel supports local branch collapse/expand (chevron collapses without jumping;
//   row click jumps), renders H1–H6 monospace badges for Markdown, and gracefully omits badges
//   for non-Markdown cards while preserving right-aligned page numbers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import { installDispatcher } from '../commands/dispatcher'
import { getCommand, registerCommand } from '../commands/registry'
import { classifyFileIcon, createTreeModel } from './fileTree'
import { FileTreePanel } from './FileTreePanel'
import {
  DEFAULT_RAIL_ORDER,
  RAIL_ORDER_STORAGE_KEY,
  RIGHT_RAIL_ORDER_STORAGE_KEY,
} from './iconRailOrder'
import { OutlinePanel } from './OutlinePanel'
import { RightSidebar, Sidebar } from './Sidebar'
import type { CardManager } from './cardManager'
import type { CardEvent, CardInstance, CardLocation, StructureNode } from './types'
import { getUi, setUi, toggleRightSidebar } from './uiStore'
import type { WorkspaceController } from './workspaceController'

function makeMutableCard(opts: {
  kind: string
  path: string | null
  dirty?: boolean
  structure?: StructureNode[]
  onLocate?: (loc: CardLocation) => void
  mode?: 'hybrid' | 'source'
}) {
  let isDirty = opts.dirty ?? false
  const listeners = new Set<(ev: CardEvent) => void>()
  const card: CardInstance & {
    mode?: 'hybrid' | 'source'
    view?: { dom: HTMLElement }
    setDirty: (next: boolean) => void
  } = {
    kind: opts.kind,
    mode: opts.mode ?? (opts.kind === 'markdown' ? 'hybrid' : undefined),
    view: opts.kind === 'markdown' ? { dom: document.createElement('div') } : undefined,
    mount: () => {},
    unmount: () => {},
    focus: () => {},
    path: () => opts.path,
    title: () => (opts.path ? (opts.path.split('/').pop() ?? opts.path) : 'Untitled'),
    dirty: () => isDirty,
    dispose: () => {},
    structure: () => opts.structure ?? [],
    locate: (loc) => opts.onLocate?.(loc),
    onChange: (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    setDirty(next) {
      isDirty = next
      for (const l of listeners) l({ type: 'dirty' })
    },
  }
  return card
}

function makeFakeManager(initialCards: CardInstance[], initialFocused: CardInstance | null) {
  let focused = initialFocused
  const changeListeners = new Set<() => void>()
  const cardEventListeners = new Set<(card: CardInstance, ev: CardEvent) => void>()
  const wireCard = (c: CardInstance) =>
    c.onChange((ev) => {
      for (const l of cardEventListeners) l(c, ev)
    })
  for (const c of initialCards) wireCard(c)

  const mgr = {
    cards: [...initialCards],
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
    open: vi.fn(async () => null),
    openUntitled: vi.fn(async () => null),
    openKind: vi.fn(async () => null),
    openCalendar: vi.fn(async () => null),
    openDailyNote: vi.fn(async () => null),
    setFocused(next: CardInstance | null) {
      focused = next
      for (const l of changeListeners) l()
    },
  }
  return mgr
}

describe('Sidebar refactor (Issue #272)', () => {
  let host: HTMLDivElement
  let root: Root | null = null
  let priorPrefsCmd: ReturnType<typeof getCommand>

  beforeEach(() => {
    priorPrefsCmd = getCommand('app.preferences')
    host = document.createElement('div')
    document.body.appendChild(host)
    setUi({
      workspaceRoot: '/ws',
      sidebarOpen: true,
      sidebarPanel: 'home',
      sidebarRailOrder: [...DEFAULT_RAIL_ORDER],
      rightRailOrder: [],
      rightSidebarOpen: false,
      rightSidebarPanel: null,
      homeTab: 'files',
      treeVersion: 0,
    })
    window.localStorage.removeItem(RAIL_ORDER_STORAGE_KEY)
    window.localStorage.removeItem(RIGHT_RAIL_ORDER_STORAGE_KEY)
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    host.remove()
    if (priorPrefsCmd) registerCommand(priorPrefsCmd)
  })

  it('invokes app.preferences via command system from bottom-left rail gear button', async () => {
    const prefsSpy = vi.fn(() => true)
    registerCommand({
      id: 'app.preferences',
      title: 'Preferences',
      scope: 'global',
      run: prefsSpy,
    })

    const tree = createTreeModel(async () => [], '/ws')
    const controller = { tree, openFolder: async () => {} } as unknown as WorkspaceController
    const termCard = makeMutableCard({ kind: 'terminal', path: null })
    const mgr = makeFakeManager([termCard], termCard)

    root = createRoot(host)
    act(() => {
      root!.render(<Sidebar controller={controller} manager={mgr as unknown as CardManager} />)
    })

    const prefsBtn = host.querySelector<HTMLButtonElement>('[data-rail-action="preferences"]')
    expect(prefsBtn).not.toBeNull()
    await act(async () => {
      prefsBtn!.click()
      await Promise.resolve()
    })
    expect(prefsSpy).toHaveBeenCalledTimes(1)

    // Terminal running badge renders soft green dot with accessible aria-label & count
    const badge = host.querySelector('.wb-railbadge')
    expect(badge).not.toBeNull()
    expect(badge?.getAttribute('data-count')).toBe('1')
    expect(badge?.getAttribute('aria-label')).toContain('1')
  })

  it('maps FileTree icons across all file types and live-updates amber dirty vs gray open-clean dots', async () => {
    expect(classifyFileIcon('notes.md')).toBe('markdown')
    expect(classifyFileIcon('guide.markdown')).toBe('markdown')
    expect(classifyFileIcon('metrics.csv')).toBe('table')
    expect(classifyFileIcon('report.xlsx')).toBe('table')
    expect(classifyFileIcon('sheet.ods')).toBe('table')
    expect(classifyFileIcon('arch.excalidraw')).toBe('drawing')
    expect(classifyFileIcon('plan.mindmap')).toBe('mindmap')
    expect(classifyFileIcon('paper.pdf')).toBe('reader')
    expect(classifyFileIcon('book.epub')).toBe('reader')
    expect(classifyFileIcon('config.json')).toBe('other')

    const entries = [
      { path: '/ws/docs', name: 'docs', isDir: true },
      { path: '/ws/readme.md', name: 'readme.md', isDir: false },
      { path: '/ws/clean.md', name: 'clean.md', isDir: false },
      { path: '/ws/data.xlsx', name: 'data.xlsx', isDir: false },
      { path: '/ws/sketch.excalidraw', name: 'sketch.excalidraw', isDir: false },
      { path: '/ws/idea.mindmap', name: 'idea.mindmap', isDir: false },
      { path: '/ws/manual.pdf', name: 'manual.pdf', isDir: false },
    ]
    const tree = createTreeModel(async (p) => (p === '/ws' ? entries : []), '/ws')
    await tree.refreshDir('/ws')
    const controller = { tree, openFolder: async () => {} } as unknown as WorkspaceController

    const dirtyCard = makeMutableCard({ kind: 'markdown', path: '/ws/readme.md', dirty: true })
    const cleanCard = makeMutableCard({ kind: 'markdown', path: '/ws/clean.md', dirty: false })
    const mgr = makeFakeManager([dirtyCard, cleanCard], dirtyCard)

    root = createRoot(host)
    act(() => {
      root!.render(
        <FileTreePanel controller={controller} manager={mgr as unknown as CardManager} />,
      )
    })

    expect(host.querySelector('[data-filetype="folder"]')).not.toBeNull()
    expect(host.querySelector('[data-filetype="markdown"] .wb-md-badge-icon')).not.toBeNull()
    expect(host.querySelector('[data-filetype="table"]')).not.toBeNull()
    expect(host.querySelector('[data-filetype="drawing"]')).not.toBeNull()
    expect(host.querySelector('[data-filetype="mindmap"]')).not.toBeNull()
    expect(host.querySelector('[data-filetype="reader"]')).not.toBeNull()

    const rows = Array.from(host.querySelectorAll('.wb-treerow'))
    const readmeRow = rows.find((r) => r.textContent?.includes('readme.md'))!
    const cleanRow = rows.find((r) => r.textContent?.includes('clean.md'))!
    const dataRow = rows.find((r) => r.textContent?.includes('data.xlsx'))!

    expect(readmeRow.classList.contains('focused')).toBe(true)
    expect(readmeRow.querySelector('.wb-treedot')?.getAttribute('data-status')).toBe('dirty')
    expect(cleanRow.querySelector('.wb-treedot')?.getAttribute('data-status')).toBe('open')
    expect(dataRow.querySelector('.wb-treedot')).toBeNull()

    // Saving readme.md flips its dot live from dirty (amber) to open (gray)
    act(() => dirtyCard.setDirty(false))
    expect(readmeRow.querySelector('.wb-treedot')?.getAttribute('data-status')).toBe('open')

    // Editing clean.md flips its dot live from open (gray) to dirty (amber)
    act(() => cleanCard.setDirty(true))
    expect(cleanRow.querySelector('.wb-treedot')?.getAttribute('data-status')).toBe('dirty')
  })

  it('supports OutlinePanel local collapse/expand without jumping, H1–H6 badges, and non-MD page fallback', () => {
    const locateSpy = vi.fn()
    const mdCard = makeMutableCard({
      kind: 'markdown',
      path: '/ws/arch.md',
      onLocate: locateSpy,
      structure: [
        { title: 'Architecture', level: 1, line: 1 },
        { title: 'Editor Model', level: 2, line: 5 },
        { title: 'Viewport Decorations', level: 3, line: 9 },
        { title: 'Deep Detail', level: 4, line: 12 },
        { title: 'Security Layer', level: 2, line: 20 },
      ],
    })
    const mgr = makeFakeManager([mdCard], mdCard)

    root = createRoot(host)
    act(() => {
      root!.render(<OutlinePanel manager={mgr as unknown as CardManager} />)
    })

    // Renders H1–H4 monospace badges for Markdown headings
    const badges = Array.from(host.querySelectorAll('.wb-outline-badge')).map((b) => b.textContent)
    expect(badges).toEqual(['H1', 'H2', 'H3', 'H4', 'H2'])
    expect(host.querySelectorAll('.wb-outlinerow')).toHaveLength(5)

    // Clicking chevron on "Editor Model" (H2) collapses H3 & H4 WITHOUT calling locate()
    const rows = Array.from(host.querySelectorAll('.wb-outlinerow'))
    const editorModelRow = rows.find((r) => r.textContent?.includes('Editor Model'))!
    const caretBtn = editorModelRow.querySelector<HTMLButtonElement>('.wb-outline-caret')!
    expect(caretBtn.getAttribute('aria-expanded')).toBe('true')
    act(() => caretBtn.click())

    expect(locateSpy).not.toHaveBeenCalled()
    expect(caretBtn.getAttribute('aria-expanded')).toBe('false')
    const collapsedTitles = Array.from(host.querySelectorAll('.wb-outlinerow-title')).map(
      (el) => el.textContent,
    )
    expect(collapsedTitles).toEqual(['Architecture', 'Editor Model', 'Security Layer'])

    // Clicking heading row text DOES jump via locate()
    act(() => {
      const secRow = Array.from(host.querySelectorAll<HTMLElement>('.wb-outlinerow')).find((r) =>
        r.textContent?.includes('Security Layer'),
      )!
      secRow.click()
    })
    expect(locateSpy).toHaveBeenCalledWith({ line: 20 })

    // Expanding "Editor Model" restores H3 & H4
    act(() => caretBtn.click())
    expect(host.querySelectorAll('.wb-outlinerow')).toHaveLength(5)

    // Non-Markdown PDF card gracefully omits H1–H6 badges and preserves right-aligned page numbers
    const pdfLocate = vi.fn()
    const pdfCard = makeMutableCard({
      kind: 'pdf',
      path: '/ws/paper.pdf',
      onLocate: pdfLocate,
      structure: [
        {
          title: 'Chapter 1',
          page: 1,
          children: [{ title: '1.1 Overview', page: 3 }],
        },
      ],
    })
    act(() => {
      mgr.setFocused(pdfCard)
      root!.render(<OutlinePanel manager={mgr as unknown as CardManager} />)
    })

    expect(host.querySelectorAll('.wb-outline-badge')).toHaveLength(0)
    const pages = Array.from(host.querySelectorAll('.wb-outlinerow-page')).map(
      (el) => el.textContent,
    )
    expect(pages).toEqual(['1', '3'])
    act(() => {
      host.querySelectorAll<HTMLElement>('.wb-outlinerow')[1].click()
    })
    expect(pdfLocate).toHaveBeenCalledWith({ page: 3 })
  })

  it('reorders left icon rail via Pointer Events (>= 6px threshold), suppresses trailing click, pins bottom tools, cancels on Escape/pointercancel, and restores persisted order (Issue #322)', () => {
    const makePointer = (
      type: string,
      opts: { clientX?: number; clientY: number; button?: number; pointerId?: number },
    ) => {
      const ev = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: opts.clientX ?? 22,
        clientY: opts.clientY,
        button: opts.button ?? 0,
      })
      Object.defineProperty(ev, 'pointerId', { value: opts.pointerId ?? 1 })
      return ev
    }

    const tree = createTreeModel(async () => [], '/ws')
    const controller = { tree, openFolder: async () => {} } as unknown as WorkspaceController
    const mgr = makeFakeManager([], null)

    root = createRoot(host)
    act(() => {
      root!.render(<Sidebar controller={controller} manager={mgr as unknown as CardManager} />)
    })

    const rail = host.querySelector<HTMLElement>('.wb-iconrail')!
    const getPanelOrder = () =>
      Array.from(rail.querySelectorAll<HTMLButtonElement>('[data-rail-panel]')).map((b) =>
        b.getAttribute('data-rail-panel'),
      )

    const mockRailRects = () => {
      const btns = Array.from(rail.querySelectorAll<HTMLButtonElement>('[data-rail-panel]'))
      btns.forEach((btn, idx) => {
        const top = 10 + idx * 36
        vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue({
          left: 7,
          top,
          width: 30,
          height: 30,
          right: 37,
          bottom: top + 30,
          x: 7,
          y: top,
          toJSON: () => ({}),
        } as DOMRect)
      })
    }

    // Zero HTML5 draggable attributes anywhere in the icon rail
    expect(rail.querySelectorAll('[draggable="true"]')).toHaveLength(0)
    expect(getPanelOrder()).toEqual(['home', 'search', 'sessions', 'git', 'codex', 'antigravity'])
    // Bottom utility container remains last child in the rail
    expect(rail.lastElementChild?.classList.contains('wb-iconrail-bottom')).toBe(true)

    // 1. Short click (< 6px vertical move) keeps normal panel switch/toggle behavior
    mockRailRects()
    const searchBtn = rail.querySelector<HTMLButtonElement>('[data-rail-panel="search"]')!
    act(() => {
      searchBtn.dispatchEvent(makePointer('pointerdown', { clientY: 60 }))
      window.dispatchEvent(makePointer('pointermove', { clientY: 63 }))
      window.dispatchEvent(makePointer('pointerup', { clientY: 63 }))
      searchBtn.click()
    })
    expect(getUi().sidebarPanel).toBe('search')
    expect(getUi().sidebarOpen).toBe(true)
    expect(getPanelOrder()).toEqual(['home', 'search', 'sessions', 'git', 'codex', 'antigravity'])

    // 2. Dragging `git` upward past `home` (>= 6px) shows ghost + C1 indicator, reorders DOM,
    //    persists to localStorage, keeps bottom tools pinned, and suppresses trailing click
    mockRailRects()
    const gitBtn = rail.querySelector<HTMLButtonElement>('[data-rail-panel="git"]')!
    act(() => {
      gitBtn.dispatchEvent(makePointer('pointerdown', { clientY: 132 }))
      window.dispatchEvent(makePointer('pointermove', { clientY: 14 }))
    })
    expect(document.body.classList.contains('wb-rail-dragging')).toBe(true)
    expect(document.querySelector('.wb-rail-drag-ghost')).not.toBeNull()
    expect(gitBtn.classList.contains('wb-rail-drag-source')).toBe(true)
    expect(
      rail.querySelector('[data-rail-panel="home"]')?.classList.contains('wb-rail-drop-before'),
    ).toBe(true)

    act(() => {
      window.dispatchEvent(makePointer('pointerup', { clientY: 14 }))
      // Browser synthetic click immediately after pointerup MUST be suppressed
      gitBtn.click()
    })
    expect(document.body.classList.contains('wb-rail-dragging')).toBe(false)
    expect(document.querySelector('.wb-rail-drag-ghost')).toBeNull()
    expect(getPanelOrder()).toEqual(['git', 'home', 'search', 'sessions', 'codex', 'antigravity'])
    // Active panel and sidebarOpen MUST remain untouched (still 'search', open)
    expect(getUi().sidebarPanel).toBe('search')
    expect(getUi().sidebarOpen).toBe(true)
    expect(rail.lastElementChild?.classList.contains('wb-iconrail-bottom')).toBe(true)
    expect(JSON.parse(window.localStorage.getItem(RAIL_ORDER_STORAGE_KEY) ?? '[]')).toEqual([
      'git',
      'home',
      'search',
      'sessions',
      'codex',
      'antigravity',
    ])

    // 3. Escape routed via ADR 0002 dispatcher cancels active drag cleanly without mutating order
    const uninstall = installDispatcher({
      getTable: () => [],
      getActiveScopes: () => ['global'],
      getContext: () => ({ editor: null, card: null }),
      getOS: () => 'mac',
    })
    try {
      mockRailRects()
      const sessionsBtn = rail.querySelector<HTMLButtonElement>('[data-rail-panel="sessions"]')!
      act(() => {
        sessionsBtn.dispatchEvent(makePointer('pointerdown', { clientY: 132 }))
        window.dispatchEvent(makePointer('pointermove', { clientY: 14 }))
      })
      expect(document.querySelector('.wb-rail-drag-ghost')).not.toBeNull()
      act(() => {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        )
      })
      expect(document.querySelector('.wb-rail-drag-ghost')).toBeNull()
      expect(document.body.classList.contains('wb-rail-dragging')).toBe(false)
      expect(getPanelOrder()).toEqual(['git', 'home', 'search', 'sessions', 'codex', 'antigravity'])
    } finally {
      uninstall()
    }

    // 4. pointercancel also reverts cleanly without mutating order
    mockRailRects()
    const homeBtn = rail.querySelector<HTMLButtonElement>('[data-rail-panel="home"]')!
    act(() => {
      homeBtn.dispatchEvent(makePointer('pointerdown', { clientY: 60 }))
      window.dispatchEvent(makePointer('pointermove', { clientY: 140 }))
      window.dispatchEvent(makePointer('pointercancel', { clientY: 140 }))
    })
    expect(document.querySelector('.wb-rail-drag-ghost')).toBeNull()
    expect(getPanelOrder()).toEqual(['git', 'home', 'search', 'sessions', 'codex', 'antigravity'])

    // 5. Restoring persisted custom order updates DOM immediately
    act(() => {
      setUi({
        sidebarRailOrder: ['sessions', 'git', 'codex', 'antigravity', 'search', 'home'],
      })
    })
    expect(getPanelOrder()).toEqual(['sessions', 'git', 'codex', 'antigravity', 'search', 'home'])
  })

  it('supports cross-side left<->right Pointer drag docking, simultaneous dual open/collapse, context menu move, Escape cancel, and 0px auto-hide when right is empty (Issue #325)', async () => {
    const makePointer = (
      type: string,
      opts: { clientX: number; clientY: number; button?: number; pointerId?: number },
    ) => {
      const ev = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: opts.clientX,
        clientY: opts.clientY,
        button: opts.button ?? 0,
      })
      Object.defineProperty(ev, 'pointerId', { value: opts.pointerId ?? 1 })
      return ev
    }

    const tree = createTreeModel(async () => [], '/ws')
    const controller = { tree, openFolder: async () => {} } as unknown as WorkspaceController
    const mgr = makeFakeManager([], null)

    root = createRoot(host)
    act(() => {
      root!.render(
        <div className="wb-body">
          <Sidebar controller={controller} manager={mgr as unknown as CardManager} />
          <div className="wb-stage" />
          <RightSidebar controller={controller} manager={mgr as unknown as CardManager} />
        </div>,
      )
    })

    const body = host.querySelector<HTMLElement>('.wb-body')!
    vi.spyOn(body, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 1200,
      bottom: 800,
      width: 1200,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect)

    // Initially right sidebar renders 0 DOM nodes (auto-hidden)
    expect(host.querySelector('[data-rail-side="right"]')).toBeNull()
    expect(host.querySelector('[data-sidebar-side="right"]')).toBeNull()

    // 1. Drag `git` from left rail across stage to right dock hotzone (clientX = 1120)
    const gitBtn = host.querySelector<HTMLButtonElement>(
      '[data-rail-side="left"] [data-rail-panel="git"]',
    )!
    vi.spyOn(gitBtn, 'getBoundingClientRect').mockReturnValue({
      left: 7,
      top: 118,
      width: 30,
      height: 30,
      right: 37,
      bottom: 148,
      x: 7,
      y: 118,
      toJSON: () => ({}),
    } as DOMRect)

    act(() => {
      gitBtn.dispatchEvent(makePointer('pointerdown', { clientX: 22, clientY: 132 }))
      window.dispatchEvent(makePointer('pointermove', { clientX: 1120, clientY: 200 }))
    })
    expect(host.querySelector('.wb-rail-dock-overlay[data-dock-side="right"]')).not.toBeNull()
    expect(document.querySelector('.wb-rail-drag-ghost.is-docking')).not.toBeNull()

    act(() => {
      window.dispatchEvent(makePointer('pointerup', { clientX: 1120, clientY: 200 }))
      // Trailing click must be suppressed so left sidebar is NOT toggled/switched
      gitBtn.click()
    })
    expect(host.querySelector('.wb-rail-dock-overlay')).toBeNull()
    expect(document.querySelector('.wb-rail-drag-ghost')).toBeNull()
    expect(getUi().sidebarRailOrder).toEqual(['home', 'search', 'sessions', 'codex', 'antigravity'])
    expect(getUi().rightRailOrder).toEqual(['git'])
    // Both left (`home`) AND right (`git`) drawers are open simultaneously!
    expect(getUi().sidebarOpen).toBe(true)
    expect(getUi().sidebarPanel).toBe('home')
    expect(getUi().rightSidebarOpen).toBe(true)
    expect(getUi().rightSidebarPanel).toBe('git')
    expect(host.querySelector('[data-rail-side="right"] [data-rail-panel="git"]')).not.toBeNull()
    // Bottom utility area remains pinned exclusively to left rail
    expect(host.querySelector('[data-rail-side="left"] .wb-iconrail-bottom')).not.toBeNull()
    expect(host.querySelector('[data-rail-side="right"] .wb-iconrail-bottom')).toBeNull()

    // 2. Right-click context menu on left `sessions` -> "Move to Right Sidebar"
    const leftSessionsBtn = host.querySelector<HTMLButtonElement>(
      '[data-rail-side="left"] [data-rail-panel="sessions"]',
    )!
    act(() => {
      leftSessionsBtn.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 24,
          clientY: 96,
        }),
      )
    })
    const moveToRightItem = host.querySelector<HTMLButtonElement>(
      '[role="menu"] [data-rail-menu-action="move-to-right"]',
    )
    expect(moveToRightItem).not.toBeNull()
    act(() => {
      moveToRightItem!.click()
    })
    expect(getUi().rightRailOrder).toEqual(['git', 'sessions'])
    expect(getUi().rightSidebarPanel).toBe('sessions')
    expect(getUi().rightSidebarOpen).toBe(true)

    // 3. Clicking active right rail button collapses right drawer independently without affecting left
    const rightSessionsBtn = host.querySelector<HTMLButtonElement>(
      '[data-rail-side="right"] [data-rail-panel="sessions"]',
    )!
    act(() => {
      rightSessionsBtn.click()
    })
    expect(getUi().rightSidebarOpen).toBe(false)
    expect(getUi().sidebarOpen).toBe(true)

    // toggleRightSidebar() expands right drawer again
    act(() => {
      toggleRightSidebar()
    })
    expect(getUi().rightSidebarOpen).toBe(true)

    // 4. Escape via ADR 0002 dispatcher cancels cross-side drag without mutating layout
    const uninstall = installDispatcher({
      getTable: () => [],
      getActiveScopes: () => ['global'],
      getContext: () => ({ editor: null, card: null }),
      getOS: () => 'mac',
    })
    try {
      const rightGitBtn = host.querySelector<HTMLButtonElement>(
        '[data-rail-side="right"] [data-rail-panel="git"]',
      )!
      vi.spyOn(rightGitBtn, 'getBoundingClientRect').mockReturnValue({
        left: 1163,
        top: 10,
        width: 30,
        height: 30,
        right: 1193,
        bottom: 40,
        x: 1163,
        y: 10,
        toJSON: () => ({}),
      } as DOMRect)
      act(() => {
        rightGitBtn.dispatchEvent(makePointer('pointerdown', { clientX: 1178, clientY: 25 }))
        window.dispatchEvent(makePointer('pointermove', { clientX: 80, clientY: 40 }))
      })
      expect(host.querySelector('.wb-rail-dock-overlay[data-dock-side="left"]')).not.toBeNull()
      act(() => {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        )
      })
      expect(host.querySelector('.wb-rail-dock-overlay')).toBeNull()
      expect(getUi().rightRailOrder).toEqual(['git', 'sessions'])
    } finally {
      uninstall()
    }

    // 5. Dropping in mid-stage neutral zone must NOT reorder source rail or dock to opposite side
    const leftSearchBtn = host.querySelector<HTMLButtonElement>(
      '[data-rail-side="left"] [data-rail-panel="search"]',
    )!
    vi.spyOn(leftSearchBtn, 'getBoundingClientRect').mockReturnValue({
      left: 7,
      top: 46,
      width: 30,
      height: 30,
      right: 37,
      bottom: 76,
      x: 7,
      y: 46,
      toJSON: () => ({}),
    } as DOMRect)
    const orderBeforeMidDrop = [...getUi().sidebarRailOrder]
    act(() => {
      leftSearchBtn.dispatchEvent(makePointer('pointerdown', { clientX: 22, clientY: 60 }))
      window.dispatchEvent(makePointer('pointermove', { clientX: 560, clientY: 14 }))
    })
    expect(host.querySelector('.wb-rail-dock-overlay')).toBeNull()
    expect(host.querySelector('.wb-rail-drop-before, .wb-rail-drop-after')).toBeNull()
    act(() => {
      window.dispatchEvent(makePointer('pointerup', { clientX: 560, clientY: 14 }))
    })
    expect(getUi().sidebarRailOrder).toEqual(orderBeforeMidDrop)

    // 6. Moving all remaining left panels to right unmounts hidden left drawer body (zero double-mount)
    act(() => {
      setUi({
        sidebarRailOrder: [],
        rightRailOrder: ['home', 'search', 'sessions', 'git', 'codex', 'antigravity'],
      })
    })
    expect(
      host.querySelector('[data-sidebar-side="left"] .wb-sidebar-inner')?.children,
    ).toHaveLength(0)
    act(() => {
      setUi({
        sidebarRailOrder: ['home', 'search', 'codex', 'antigravity'],
        rightRailOrder: ['git', 'sessions'],
        sidebarOpen: true,
        rightSidebarOpen: true,
      })
    })

    // 7. Drag `git` back from right to left, then move `sessions` back via right context menu -> right auto-hides!
    const rightGitBtn2 = host.querySelector<HTMLButtonElement>(
      '[data-rail-side="right"] [data-rail-panel="git"]',
    )!
    act(() => {
      rightGitBtn2.dispatchEvent(makePointer('pointerdown', { clientX: 1178, clientY: 25 }))
      window.dispatchEvent(makePointer('pointermove', { clientX: 60, clientY: 20 }))
      window.dispatchEvent(makePointer('pointerup', { clientX: 60, clientY: 20 }))
    })
    expect(getUi().rightRailOrder).toEqual(['sessions'])

    const rightSessionsBtn2 = host.querySelector<HTMLButtonElement>(
      '[data-rail-side="right"] [data-rail-panel="sessions"]',
    )!
    act(() => {
      rightSessionsBtn2.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 1170,
          clientY: 24,
        }),
      )
    })
    const moveToLeftItem = host.querySelector<HTMLButtonElement>(
      '[role="menu"] [data-rail-menu-action="move-to-left"]',
    )
    expect(moveToLeftItem).not.toBeNull()
    act(() => {
      moveToLeftItem!.click()
    })
    expect(getUi().rightRailOrder).toEqual([])
    expect(getUi().rightSidebarOpen).toBe(false)
    expect(host.querySelector('[data-rail-side="right"]')).toBeNull()
    expect(host.querySelector('[data-sidebar-side="right"]')).toBeNull()
    await act(async () => {
      await Promise.resolve()
    })
  })
})
