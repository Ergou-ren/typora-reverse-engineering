// @vitest-environment jsdom
// Integration tests for MindMapCard, ADR 0002 keyboard isolation, IME guard,
// Pointer Events drag-to-reparent, pan/zoom, outline locate, and lifecycle
// (ADR 0021, Issue #208).
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installDispatcher } from '../../commands/dispatcher'
import { mergeBindings } from '../../commands/keymap'
import { registerCommand } from '../../commands/registry'
import type { Binding, Command, Scope } from '../../commands/types'
import { browserPlatform } from '../../platform/browser'
import type { Platform } from '../../platform/types'
import { resetAgentHandoffForTest } from '../../shell/agentHandoff'
import { getAntigravityState, resetAntigravityStoreForTest } from '../../shell/antigravityStore'
import type { CardContext } from '../../shell/types'
import { getUi, setUi } from '../../shell/uiStore'
import { buildMindMapExpandRequest, buildMindMapOutlineRequest } from './agentHandoff'
import { MindMapCard } from './card'
import { mindmapCommands } from './commands'
import { addChild, createDefaultMindMapDocument, findNode, toggleCollapse } from './model'
import { mindmapModuleDefinition } from './module'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeCtx(overrides: Partial<Platform> = {}): {
  ctx: CardContext
  notified: Array<{ level: string; message: string }>
} {
  const notified: Array<{ level: string; message: string }> = []
  const platform: Platform = {
    ...browserPlatform,
    ...overrides,
  }
  const ctx: CardContext = {
    platform,
    notify: (level, message) => notified.push({ level, message }),
  }
  return { ctx, notified }
}

function mountFocusedCard(card: MindMapCard): { frame: HTMLDivElement; body: HTMLDivElement } {
  const frame = document.createElement('div')
  frame.className = 'wb-card focused'
  const body = document.createElement('div')
  frame.appendChild(body)
  document.body.appendChild(frame)
  act(() => {
    card.mount(body)
    card.focus()
  })
  return { frame, body }
}

function flushRender(): void {
  act(() => {
    // React 19 createRoot batches updates inside act()
  })
}

function dispatchKey(
  target: EventTarget,
  key: string,
  init: Partial<KeyboardEventInit> = {},
): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  })
  act(() => {
    target.dispatchEvent(ev)
  })
  return ev
}

function makePointerEvent(
  type: string,
  init: { clientX: number; clientY: number; button?: number; pointerId?: number },
): Event {
  // jsdom lacks PointerEvent constructor; MouseEvent with pointerId works for React onPointer*
  const ev = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX,
    clientY: init.clientY,
    button: init.button ?? 0,
  })
  Object.defineProperty(ev, 'pointerId', { value: init.pointerId ?? 1 })
  return ev
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('MindMapCard ADR 0002 keyboard flow & Ctrl-Tab isolation', () => {
  it('routes Tab, Enter, Space, arrows, /, Delete, Cmd+Z/Shift+Cmd+Z, and zoom via dispatcher without conflicting with Ctrl+Tab', () => {
    const { ctx } = makeCtx()
    let doc = createDefaultMindMapDocument('Root', 'right')
    doc = addChild(doc, 'root', 'Alpha', 'a').doc
    doc = addChild(doc, 'root', 'Beta', 'b').doc
    const card = new MindMapCard(ctx, { path: '/ws/map.mindmap' }, { initialDoc: doc })
    mountFocusedCard(card)

    const shelfNext = vi.fn(() => true)
    const shelfCmd: Command = {
      id: 'shelf.next',
      title: 'Next Card',
      scope: 'global',
      run: shelfNext,
    }
    registerCommand(shelfCmd)
    const { commands, bindings } = mindmapCommands()
    for (const c of commands) registerCommand(c)

    const coreBindings: Binding[] = [{ key: 'Ctrl-Tab', command: 'shelf.next' }]
    const allCommands = [shelfCmd, ...commands]
    const { table } = mergeBindings({
      core: coreBindings,
      modules: bindings,
      user: [],
      os: 'mac',
      commandIds: new Set(allCommands.map((c) => c.id)),
      commandScopes: new Map(allCommands.map((c) => [c.id, c.scope])),
    })

    const scopes: Scope[] = ['card:mindmap', 'global']
    const cleanup = installDispatcher({
      getTable: () => table,
      getActiveScopes: () => scopes,
      getContext: () => ({ editor: null, card }),
      getOS: () => 'mac',
    })

    try {
      const rootEl = document.querySelector<HTMLElement>('.wb-mindmap-root')!
      expect(rootEl).toBeTruthy()
      expect(rootEl.getAttribute('tabindex')).toBe('-1')

      // 1. Ctrl+Tab MUST invoke global shelf.next and NOT add a mind map child
      dispatchKey(rootEl, 'Tab', { ctrlKey: true })
      expect(shelfNext).toHaveBeenCalledTimes(1)
      expect(card.getDocument().root.children).toHaveLength(2)

      // 2. Plain Tab adds a child under root and enters inline editing
      dispatchKey(rootEl, 'Tab')
      expect(card.getDocument().root.children).toHaveLength(3)
      expect(card.isEditingNode()).toBe(true)
      const createdId = card.getSelectedNodeId()
      const input = document.querySelector<HTMLInputElement>('.wb-mindmap-node-input')!
      expect(input).toBeTruthy()

      // 3. IME isComposing guard: Enter during IME composition must NOT commit/close edit
      act(() => {
        input.dispatchEvent(new Event('compositionstart', { bubbles: true }))
      })
      dispatchKey(input, 'Enter', { isComposing: true })
      expect(card.isEditingNode()).toBe(true)

      // Finish composition, change value, press Enter -> commits text
      act(() => {
        input.dispatchEvent(new Event('compositionend', { bubbles: true }))
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
        setter.call(input, 'Gamma')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      dispatchKey(input, 'Enter')
      expect(card.isEditingNode()).toBe(false)
      expect(findNode(card.getDocument().root, createdId)?.text).toBe('Gamma')

      // 4. Space enters edit mode; Escape cancels and restores original text
      dispatchKey(rootEl, ' ')
      expect(card.isEditingNode()).toBe(true)
      const editInput = document.querySelector<HTMLInputElement>('.wb-mindmap-node-input')!
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
        setter.call(editInput, 'Discarded')
        editInput.dispatchEvent(new Event('input', { bubbles: true }))
      })
      dispatchKey(editInput, 'Escape')
      expect(card.isEditingNode()).toBe(false)
      expect(findNode(card.getDocument().root, createdId)?.text).toBe('Gamma')

      // 5. Enter on non-root node adds a sibling right after it
      dispatchKey(rootEl, 'Enter')
      expect(card.getDocument().root.children).toHaveLength(4)
      const siblingId = card.getSelectedNodeId()
      const sibInput = document.querySelector<HTMLInputElement>('.wb-mindmap-node-input')!
      dispatchKey(sibInput, 'Enter')
      expect(card.isEditingNode()).toBe(false)

      // 6. Delete removes non-root node
      dispatchKey(rootEl, 'Delete')
      expect(findNode(card.getDocument().root, siblingId)).toBeNull()
      expect(card.getDocument().root.children).toHaveLength(3)

      // 7. Cmd+Z undoes deletion; Shift+Cmd+Z redoes it
      dispatchKey(rootEl, 'z', { metaKey: true })
      expect(findNode(card.getDocument().root, siblingId)).not.toBeNull()
      dispatchKey(rootEl, 'z', { metaKey: true, shiftKey: true })
      expect(findNode(card.getDocument().root, siblingId)).toBeNull()

      // 8. Arrow navigation + root delete protection + collapse toggle `/`
      dispatchKey(rootEl, 'ArrowLeft')
      expect(card.getSelectedNodeId()).toBe('root')
      dispatchKey(rootEl, 'Backspace') // root cannot be deleted
      expect(card.getDocument().root.id).toBe('root')

      dispatchKey(rootEl, 'ArrowRight')
      expect(card.getSelectedNodeId()).toBe('a')
      dispatchKey(rootEl, 'ArrowDown')
      expect(card.getSelectedNodeId()).toBe('b')
      dispatchKey(rootEl, 'Tab') // give `b` a child so `/` can collapse it
      const bChildInput = document.querySelector<HTMLInputElement>('.wb-mindmap-node-input')!
      dispatchKey(bChildInput, 'Enter')
      dispatchKey(rootEl, 'ArrowLeft')
      expect(card.getSelectedNodeId()).toBe('b')
      dispatchKey(rootEl, '/')
      expect(findNode(card.getDocument().root, 'b')?.collapsed).toBe(true)

      // 9. Zoom shortcuts Cmd+= / Cmd+- / Cmd+0
      const z0 = card.getViewport().zoom
      dispatchKey(rootEl, '=', { metaKey: true })
      expect(card.getViewport().zoom).toBeGreaterThan(z0)
      dispatchKey(rootEl, '-', { metaKey: true })
      expect(card.getViewport().zoom).toBeCloseTo(z0, 2)
      dispatchKey(rootEl, '0', { metaKey: true })
      expect(card.getViewport().zoom).toBeGreaterThan(0)
    } finally {
      cleanup()
      act(() => {
        card.dispose()
      })
    }
  })
})

describe('MindMapCard pointer drag-to-reparent, pan/zoom, outline locate & lifecycle', () => {
  it('uses pure Pointer Events (zero HTML5 draggable) to reparent nodes and blocks cycle drops', () => {
    const { ctx } = makeCtx()
    let doc = createDefaultMindMapDocument('Root', 'right')
    doc = addChild(doc, 'root', 'Branch A', 'a').doc
    doc = addChild(doc, 'a', 'Child A1', 'a1').doc
    doc = addChild(doc, 'root', 'Branch B', 'b').doc
    const card = new MindMapCard(ctx, { path: '/ws/drag.mindmap' }, { initialDoc: doc })
    mountFocusedCard(card)

    // Ensure zero HTML5 draggable attributes
    expect(document.querySelectorAll('[draggable="true"]')).toHaveLength(0)

    const viewport = document.querySelector<HTMLElement>('[data-testid="mindmap-viewport"]')!
    const vp = card.getViewport()
    const layout = card.getLayout()
    const nodeA = layout.nodeMap.get('a')!
    const nodeA1 = layout.nodeMap.get('a1')!
    const nodeB = layout.nodeMap.get('b')!

    const worldToClient = (wx: number, wy: number) => ({
      clientX: wx * vp.zoom + vp.x,
      clientY: wy * vp.zoom + vp.y,
    })

    const aEl = document.querySelector<HTMLElement>('[data-node-id="a"]')!
    const startA = worldToClient(nodeA.x + nodeA.width / 2, nodeA.y + nodeA.height / 2)
    const overA1 = worldToClient(nodeA1.x + nodeA1.width / 2, nodeA1.y + nodeA1.height / 2)
    const overB = worldToClient(nodeB.x + nodeB.width / 2, nodeB.y + nodeB.height / 2)

    // Attempt invalid cycle drop: drag `a` onto its own child `a1` -> must NOT reparent
    act(() => {
      aEl.dispatchEvent(makePointerEvent('pointerdown', startA))
    })
    act(() => {
      viewport.dispatchEvent(makePointerEvent('pointermove', overA1))
    })
    expect(
      document.querySelector('[data-node-id="a1"]')?.classList.contains('is-drop-target'),
    ).toBe(false)
    act(() => {
      viewport.dispatchEvent(makePointerEvent('pointerup', overA1))
    })
    expect(card.getDocument().root.children.map((c) => c.id)).toEqual(['a', 'b'])

    // Valid drop: drag `a` onto `b` -> `a` becomes child of `b` with `a1` intact
    const aEl2 = document.querySelector<HTMLElement>('[data-node-id="a"]')!
    act(() => {
      aEl2.dispatchEvent(makePointerEvent('pointerdown', startA))
    })
    act(() => {
      viewport.dispatchEvent(makePointerEvent('pointermove', overB))
    })
    expect(document.querySelector('[data-node-id="b"]')?.classList.contains('is-drop-target')).toBe(
      true,
    )
    act(() => {
      viewport.dispatchEvent(makePointerEvent('pointerup', overB))
    })
    expect(card.getDocument().root.children.map((c) => c.id)).toEqual(['b'])
    expect(findNode(card.getDocument().root, 'b')?.children.map((c) => c.id)).toEqual(['a'])
    expect(findNode(card.getDocument().root, 'a1')?.text).toBe('Child A1')

    // Pan blank viewport via Pointer Events (within valid clamped bounds)
    const beforePan = card.getViewport()
    act(() => {
      viewport.dispatchEvent(makePointerEvent('pointerdown', { clientX: 80, clientY: 20 }))
    })
    act(() => {
      viewport.dispatchEvent(makePointerEvent('pointermove', { clientX: 20, clientY: 55 }))
    })
    act(() => {
      viewport.dispatchEvent(makePointerEvent('pointerup', { clientX: 20, clientY: 55 }))
    })
    expect(card.getViewport().x).toBe(beforePan.x - 60)
    expect(card.getViewport().y).toBe(beforePan.y + 35)

    act(() => {
      card.dispose()
    })
  })

  it('exposes sidebar structure() and locate({ nodeId }) auto-expands collapsed ancestors and centers viewport', () => {
    const { ctx } = makeCtx()
    let doc = createDefaultMindMapDocument('Root', 'right')
    doc = addChild(doc, 'root', 'Group', 'g').doc
    doc = addChild(doc, 'g', 'Nested', 'n').doc
    doc = addChild(doc, 'n', 'Deep Leaf', 'leaf').doc
    doc = toggleCollapse(doc, 'n').doc
    doc = toggleCollapse(doc, 'g').doc

    const card = new MindMapCard(ctx, { path: '/ws/outline.mindmap' }, { initialDoc: doc })
    mountFocusedCard(card)

    const tree = card.structure()
    expect(tree).toHaveLength(1)
    expect(tree[0].nodeId).toBe('root')
    expect(tree[0].children?.[0].nodeId).toBe('g')
    expect(tree[0].children?.[0].children?.[0].children?.[0].nodeId).toBe('leaf')

    // Deep leaf is initially hidden behind collapsed ancestors
    expect(card.getLayout().nodeMap.has('leaf')).toBe(false)

    // Locating `leaf` auto-expands `g` and `n`, selects `leaf`, and centers viewport
    act(() => {
      card.locate({ nodeId: 'leaf' })
    })
    expect(card.getSelectedNodeId()).toBe('leaf')
    expect(findNode(card.getDocument().root, 'g')?.collapsed).toBeUndefined()
    expect(findNode(card.getDocument().root, 'n')?.collapsed).toBeUndefined()
    expect(card.getLayout().nodeMap.has('leaf')).toBe(true)

    act(() => {
      card.dispose()
    })
  })

  it('tracks dirty(), saves atomically with exact dialog path on saveAs(), preserves full state across suspend/resume, and renders corrupt error UI', async () => {
    const writes: Array<{ path: string; text: string }> = []
    const { ctx } = makeCtx({
      saveExportDialog: vi.fn(async () => '/outside/granted/ideas.mindmap'),
      writeTextFile: vi.fn(async (path: string, text: string) => {
        writes.push({ path, text })
      }),
    })

    const card = new MindMapCard(ctx, { path: null })
    mountFocusedCard(card)
    const bar = document.createElement('div')
    document.body.appendChild(bar)
    const unmountBar = card.mountBottomBar(bar)

    expect(card.dirty()).toBe(false)
    act(() => {
      card.addChildNode()
    })
    flushRender()
    expect(card.dirty()).toBe(true)

    // save() on untitled delegates to saveAs() and preserves exact dialog-returned path
    const saved = await card.save()
    expect(saved).toBe(true)
    expect(card.path()).toBe('/outside/granted/ideas.mindmap')
    expect(card.dirty()).toBe(false)
    expect(writes).toHaveLength(1)
    expect(writes[0].path).toBe('/outside/granted/ideas.mindmap')
    expect(JSON.parse(writes[0].text).version).toBe(1)

    // Mutate + pan, suspend, and resume -> preserves tree, undo stack, selectedId, viewport, dirty
    act(() => {
      card.addSiblingNode()
      card.zoomIn()
    })
    const beforeSuspendViewport = card.getViewport()
    const beforeSuspendSelected = card.getSelectedNodeId()
    let snapshotState: unknown
    act(() => {
      snapshotState = card.suspend()
    })

    const restored = new MindMapCard(ctx, { path: '/outside/granted/ideas.mindmap' })
    mountFocusedCard(restored)
    act(() => {
      restored.resume(snapshotState)
    })
    expect(restored.dirty()).toBe(true)
    expect(restored.getSelectedNodeId()).toBe(beforeSuspendSelected)
    expect(restored.getViewport()).toEqual(beforeSuspendViewport)
    // Undo stack survived suspend/resume
    act(() => {
      expect(restored.undo()).toBe(true)
    })
    expect(restored.dirty()).toBe(false)

    unmountBar()
    act(() => {
      card.dispose()
      restored.dispose()
    })

    // Corrupt `.mindmap` renders clean error state without throwing
    const mod = mindmapModuleDefinition()
    const kindDef = mod.cardKinds![0]
    expect(kindDef.category).toBe('canvas')
    expect(kindDef.fileExtensions).toEqual(['mindmap'])

    const corruptCtx = makeCtx({
      readTextFile: vi.fn(async () => '{not valid mindmap json'),
    }).ctx
    const corruptCard = await kindDef.create(corruptCtx, { path: '/ws/broken.mindmap' })
    const host = document.createElement('div')
    document.body.appendChild(host)
    act(() => {
      corruptCard.mount(host)
    })
    expect(host.querySelector('.wb-mindmap-error')).toBeTruthy()
    expect(corruptCard.structure?.()).toEqual([])
    corruptCard.dispose()
  })
})

describe('MindMapCard Scheme 3 visual hierarchy, full-path highlight & quick "+" add-child (Issue #307)', () => {
  it('assigns 4-level data-depth attributes and highlights the full root-to-selected C1 path', () => {
    const { ctx } = makeCtx()
    let doc = createDefaultMindMapDocument('Pica', 'right')
    doc = addChild(doc, 'root', 'Markdown', 'l1a').doc
    doc = addChild(doc, 'l1a', 'Single Model', 'l2a').doc
    doc = addChild(doc, 'l2a', 'Hybrid Mode', 'l3a').doc
    doc = addChild(doc, 'l3a', 'Deep Leaf', 'l4a').doc
    doc = addChild(doc, 'root', 'Other Branch', 'l1b').doc
    doc = addChild(doc, 'l1b', 'Other Child', 'l2b').doc

    const card = new MindMapCard(ctx, { path: '/ws/scheme3.mindmap' }, { initialDoc: doc })
    mountFocusedCard(card)

    // 4-tier depth attributes (0, 1, 2, 3+ clamped to data-depth="3")
    expect(document.querySelector('[data-node-id="root"]')?.getAttribute('data-depth')).toBe('0')
    expect(document.querySelector('[data-node-id="l1a"]')?.getAttribute('data-depth')).toBe('1')
    expect(document.querySelector('[data-node-id="l2a"]')?.getAttribute('data-depth')).toBe('2')
    expect(document.querySelector('[data-node-id="l3a"]')?.getAttribute('data-depth')).toBe('3')
    expect(document.querySelector('[data-node-id="l4a"]')?.getAttribute('data-depth')).toBe('3')

    // Select depth-3 leaf `l3a` -> full root -> l1a -> l2a -> l3a edges are highlighted, sibling branch is not
    act(() => {
      card.locate({ nodeId: 'l3a' })
    })
    const highlightedTargets = Array.from(
      document.querySelectorAll<SVGPathElement>('.wb-mindmap-edge.is-highlighted'),
    ).map((p) => p.getAttribute('data-edge-to'))
    expect(highlightedTargets.sort()).toEqual(['l1a', 'l2a', 'l3a'])
    expect(highlightedTargets).not.toContain('l1b')
    expect(highlightedTargets).not.toContain('l2b')
    expect(highlightedTargets).not.toContain('l4a')

    act(() => {
      card.dispose()
    })
  })

  it('quick "+" button creates a child directly on unselected or collapsed nodes, enters inline edit, and never triggers drag/pan', () => {
    const { ctx } = makeCtx()
    let doc = createDefaultMindMapDocument('Pica', 'balanced')
    doc = addChild(doc, 'root', 'Right Branch', 'r1').doc
    doc = addChild(doc, 'root', 'Left Branch', 'l1').doc
    doc = addChild(doc, 'l1', 'Existing Child', 'l1c1').doc
    doc = toggleCollapse(doc, 'l1').doc

    const card = new MindMapCard(ctx, { path: '/ws/quick-add.mindmap' }, { initialDoc: doc })
    mountFocusedCard(card)

    // Initially `root` is selected; `r1` and collapsed `l1` are NOT selected
    expect(card.getSelectedNodeId()).toBe('root')

    // Balanced layout places left-branch actions on `.is-left` and right/root actions on `.is-right`
    const rootActions = document.querySelector('[data-node-id="root"] .wb-mindmap-node-actions')
    const rightActions = document.querySelector('[data-node-id="r1"] .wb-mindmap-node-actions')
    const leftActions = document.querySelector('[data-node-id="l1"] .wb-mindmap-node-actions')
    expect(rootActions?.classList.contains('is-right')).toBe(true)
    expect(rightActions?.classList.contains('is-right')).toBe(true)
    expect(leftActions?.classList.contains('is-left')).toBe(true)

    // Pointer interaction on `+` button MUST NOT start node dragging or viewport panning
    const viewport = document.querySelector<HTMLElement>('[data-testid="mindmap-viewport"]')!
    const beforeVp = card.getViewport()
    const rightPlusBtn = document.querySelector<HTMLButtonElement>('[data-add-child-node="r1"]')!
    expect(rightPlusBtn.getAttribute('aria-label')).toBeTruthy()
    act(() => {
      rightPlusBtn.dispatchEvent(makePointerEvent('pointerdown', { clientX: 100, clientY: 100 }))
      viewport.dispatchEvent(makePointerEvent('pointermove', { clientX: 180, clientY: 150 }))
      viewport.dispatchEvent(makePointerEvent('pointerup', { clientX: 180, clientY: 150 }))
    })
    expect(document.querySelector('[data-node-id="r1"]')?.classList.contains('is-dragging')).toBe(
      false,
    )
    expect(card.getViewport()).toEqual(beforeVp)
    // Selection was not accidentally changed by pointerdown on the `+` button
    expect(card.getSelectedNodeId()).toBe('root')

    // Clicking `+` on unselected `r1` directly adds a child under `r1`, selects it, and opens inline edit
    act(() => {
      rightPlusBtn.click()
    })
    const r1Node = findNode(card.getDocument().root, 'r1')!
    expect(r1Node.children).toHaveLength(1)
    expect(card.getSelectedNodeId()).toBe(r1Node.children[0].id)
    expect(card.isEditingNode()).toBe(true)
    expect(document.querySelector<HTMLInputElement>('.wb-mindmap-node-input')).toBeTruthy()

    // Clicking `+` on collapsed `l1` auto-expands `l1`, appends a new child, selects it, and enters inline edit
    const leftPlusBtn = document.querySelector<HTMLButtonElement>('[data-add-child-node="l1"]')!
    act(() => {
      leftPlusBtn.click()
    })
    const l1Node = findNode(card.getDocument().root, 'l1')!
    expect(l1Node.collapsed).toBeUndefined()
    expect(l1Node.children).toHaveLength(2)
    expect(card.getSelectedNodeId()).toBe(l1Node.children[1].id)
    expect(card.isEditingNode()).toBe(true)

    // Bottom bar renders metadata on the left and frameless text actions on the right
    const bar = document.createElement('div')
    document.body.appendChild(bar)
    const unmountBar = card.mountBottomBar(bar)
    const children = Array.from(bar.children)
    expect(children[0].className).toBe('wb-mindmap-bar-meta')
    expect(bar.querySelector('.wb-mindmap-bar-dot')).toBeTruthy()
    expect(bar.querySelector('[data-action="embed-markdown"]')).toBeTruthy()
    expect(bar.querySelector('[data-action="export-markdown"]')).toBeTruthy()
    expect(bar.querySelector('[data-action="export-svg"]')).toBeTruthy()
    expect(bar.querySelector('[data-action="export-png"]')).toBeTruthy()

    unmountBar()
    act(() => {
      card.dispose()
    })
  })
})

describe('MindMapCard viewport-center zoom anchoring, smooth pinch & deferred fit (Issue #319)', () => {
  function mockRect(
    el: HTMLElement,
    rect: { left: number; top: number; width: number; height: number },
  ): void {
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
      ...rect,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => ({}),
    } as DOMRect)
  }

  it('anchors ctrlKey/metaKey wheel zoom and zoom buttons strictly at viewport center regardless of cursor corner and preserves < 0.5px round-trip precision', () => {
    const { ctx } = makeCtx()
    let doc = createDefaultMindMapDocument('Center Anchor', 'balanced')
    doc = addChild(doc, 'root', 'Left Branch', 'l1').doc
    doc = addChild(doc, 'root', 'Right Branch', 'r1').doc
    doc = {
      ...doc,
      viewport: { x: 420.25, y: 275.75, zoom: 1 },
    }
    const card = new MindMapCard(ctx, { path: '/ws/zoom-center.mindmap' }, { initialDoc: doc })
    mountFocusedCard(card)

    const rootEl = document.querySelector<HTMLElement>('.wb-mindmap-root')!
    const viewport = document.querySelector<HTMLElement>('[data-testid="mindmap-viewport"]')!
    // Deliberately give rootEl and viewport different rects to confirm viewport is measured directly
    mockRect(rootEl, { left: 0, top: 0, width: 1200, height: 800 })
    const vpWidth = 920
    const vpHeight = 620
    mockRect(viewport, { left: 240, top: 64, width: vpWidth, height: vpHeight })

    const worldCenter = () => {
      const vp = card.getViewport()
      return {
        wx: (vpWidth / 2 - vp.x) / vp.zoom,
        wy: (vpHeight / 2 - vp.y) / vp.zoom,
      }
    }
    const initialVp = card.getViewport()
    const initialCenter = worldCenter()

    // 1. Trackpad pinch (ctrlKey) with cursor at TOP-LEFT corner (left, top)
    const pinchTopLeft = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      deltaY: -1.5,
      clientX: 240,
      clientY: 64,
    })
    act(() => {
      viewport.dispatchEvent(pinchTopLeft)
    })
    expect(pinchTopLeft.defaultPrevented).toBe(true)
    const afterPinch1 = card.getViewport()
    // Smooth tiny pinch delta must NOT explode by 1.1x
    expect(afterPinch1.zoom).toBeGreaterThan(1)
    expect(afterPinch1.zoom).toBeLessThan(1.03)
    expect(worldCenter().wx).toBeCloseTo(initialCenter.wx, 6)
    expect(worldCenter().wy).toBeCloseTo(initialCenter.wy, 6)

    // 2. Trackpad pinch (ctrlKey) with cursor at BOTTOM-RIGHT corner (left+width, top+height)
    const pinchBottomRight = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      deltaY: -2,
      clientX: 240 + vpWidth,
      clientY: 64 + vpHeight,
    })
    act(() => {
      viewport.dispatchEvent(pinchBottomRight)
    })
    expect(pinchBottomRight.defaultPrevented).toBe(true)
    expect(card.getViewport().zoom).toBeGreaterThan(afterPinch1.zoom)
    expect(card.getViewport().zoom).toBeLessThan(1.06)
    expect(worldCenter().wx).toBeCloseTo(initialCenter.wx, 6)
    expect(worldCenter().wy).toBeCloseTo(initialCenter.wy, 6)

    // 3. Cmd + wheel (metaKey) with cursor near top-right corner
    const metaWheelIn = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      metaKey: true,
      deltaY: -100,
      clientX: 1150,
      clientY: 70,
    })
    act(() => {
      viewport.dispatchEvent(metaWheelIn)
    })
    expect(metaWheelIn.defaultPrevented).toBe(true)
    expect(worldCenter().wx).toBeCloseTo(initialCenter.wx, 6)
    expect(worldCenter().wy).toBeCloseTo(initialCenter.wy, 6)

    // Undo the 3 wheel zoom steps with matching positive deltas -> zero cumulative drift
    act(() => {
      viewport.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          metaKey: true,
          deltaY: 100,
          clientX: 240,
          clientY: 64,
        }),
      )
      viewport.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          deltaY: 2,
          clientX: 240,
          clientY: 64,
        }),
      )
      viewport.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          deltaY: 1.5,
          clientX: 240,
          clientY: 64,
        }),
      )
    })
    expect(card.getViewport().zoom).toBeCloseTo(initialVp.zoom, 6)
    expect(Math.abs(card.getViewport().x - initialVp.x)).toBeLessThan(0.5)
    expect(Math.abs(card.getViewport().y - initialVp.y)).toBeLessThan(0.5)

    // 4. Repeated zoom-in then zoom-out via toolbar buttons keeps viewport center invariant (< 0.5px drift)
    const zoomInBtn = document.querySelector<HTMLButtonElement>('[data-action="zoom-in"]')!
    const zoomOutBtn = document.querySelector<HTMLButtonElement>('[data-action="zoom-out"]')!
    for (let i = 0; i < 6; i++) {
      act(() => {
        zoomInBtn.click()
      })
      expect(worldCenter().wx).toBeCloseTo(initialCenter.wx, 6)
      expect(worldCenter().wy).toBeCloseTo(initialCenter.wy, 6)
    }
    for (let i = 0; i < 6; i++) {
      act(() => {
        zoomOutBtn.click()
      })
      expect(worldCenter().wx).toBeCloseTo(initialCenter.wx, 6)
      expect(worldCenter().wy).toBeCloseTo(initialCenter.wy, 6)
    }
    expect(card.getViewport().zoom).toBeCloseTo(initialVp.zoom, 6)
    expect(Math.abs(card.getViewport().x - initialVp.x)).toBeLessThan(0.5)
    expect(Math.abs(card.getViewport().y - initialVp.y)).toBeLessThan(0.5)

    // 5. Regular non-zoom wheel pans smoothly (within clamped bounds) and prevents default native scroll
    const beforePan = card.getViewport()
    const panWheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaX: -24,
      deltaY: -18,
    })
    act(() => {
      viewport.dispatchEvent(panWheel)
    })
    expect(panWheel.defaultPrevented).toBe(true)
    expect(card.getViewport().x).toBeCloseTo(beforePan.x + 24, 6)
    expect(card.getViewport().y).toBeCloseTo(beforePan.y + 18, 6)

    act(() => {
      card.dispose()
    })
  })

  it('clamps aggressive wheel scroll and pointer drag so small and zoomed-in diagrams never leave the visible viewport (Issue #319)', () => {
    const { ctx } = makeCtx()
    const vpWidth = 960
    const vpHeight = 640
    const edgePadX = Math.min(160, vpWidth * 0.22)
    const edgePadY = Math.max(76, Math.min(120, vpHeight * 0.22))

    // Case A: small diagram (fits inside viewport)
    let smallDoc = createDefaultMindMapDocument('Small Map', 'balanced')
    smallDoc = addChild(smallDoc, 'root', 'Left', 'l1').doc
    smallDoc = addChild(smallDoc, 'root', 'Right', 'r1').doc
    const smallCard = new MindMapCard(
      ctx,
      { path: '/ws/small-clamp.mindmap' },
      { initialDoc: smallDoc },
    )
    mountFocusedCard(smallCard)
    const smallViewport = document.querySelector<HTMLElement>('[data-testid="mindmap-viewport"]')!
    mockRect(smallViewport, { left: 0, top: 0, width: vpWidth, height: vpHeight })
    act(() => {
      smallCard.zoomFit()
    })

    // Aggressive wheel scroll in all 4 directions
    for (const [dx, dy] of [
      [50_000, 50_000],
      [-50_000, -50_000],
      [50_000, -50_000],
      [-50_000, 50_000],
    ]) {
      act(() => {
        smallViewport.dispatchEvent(
          new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: dx, deltaY: dy }),
        )
      })
      const vp = smallCard.getViewport()
      const b = smallCard.getLayout().bounds
      expect(b.minX * vp.zoom + vp.x).toBeGreaterThanOrEqual(edgePadX - 1e-6)
      expect(b.maxX * vp.zoom + vp.x).toBeLessThanOrEqual(vpWidth - edgePadX + 1e-6)
      expect(b.minY * vp.zoom + vp.y).toBeGreaterThanOrEqual(edgePadY - 1e-6)
      expect(b.maxY * vp.zoom + vp.y).toBeLessThanOrEqual(vpHeight - edgePadY + 1e-6)
    }

    // Aggressive pointer drag (+5000px, -5000px)
    act(() => {
      smallViewport.dispatchEvent(makePointerEvent('pointerdown', { clientX: 200, clientY: 200 }))
    })
    act(() => {
      smallViewport.dispatchEvent(
        makePointerEvent('pointermove', { clientX: 5200, clientY: -4800 }),
      )
    })
    act(() => {
      smallViewport.dispatchEvent(makePointerEvent('pointerup', { clientX: 5200, clientY: -4800 }))
    })
    {
      const vp = smallCard.getViewport()
      const b = smallCard.getLayout().bounds
      expect(b.minX * vp.zoom + vp.x).toBeGreaterThanOrEqual(edgePadX - 1e-6)
      expect(b.maxX * vp.zoom + vp.x).toBeLessThanOrEqual(vpWidth - edgePadX + 1e-6)
      expect(b.minY * vp.zoom + vp.y).toBeGreaterThanOrEqual(edgePadY - 1e-6)
      expect(b.maxY * vp.zoom + vp.y).toBeLessThanOrEqual(vpHeight - edgePadY + 1e-6)
    }
    act(() => {
      smallCard.dispose()
    })

    // Case B: large zoomed-in diagram (larger than viewport)
    let largeDoc = createDefaultMindMapDocument('Large Map Root', 'right')
    for (let i = 1; i <= 8; i++) {
      largeDoc = addChild(largeDoc, 'root', `Branch ${i}`, `b${i}`).doc
      largeDoc = addChild(largeDoc, `b${i}`, `Leaf ${i}.1`, `b${i}-1`).doc
      largeDoc = addChild(largeDoc, `b${i}-1`, `Deep Leaf ${i}.1.1`, `b${i}-2`).doc
    }
    const largeCard = new MindMapCard(
      ctx,
      { path: '/ws/large-clamp.mindmap' },
      { initialDoc: largeDoc },
    )
    mountFocusedCard(largeCard)
    const largeViewport = document.querySelector<HTMLElement>('[data-testid="mindmap-viewport"]')!
    mockRect(largeViewport, { left: 0, top: 0, width: vpWidth, height: vpHeight })
    act(() => {
      largeCard.zoomFit()
      for (let i = 0; i < 8; i++) largeCard.zoomIn()
    })

    const largeBounds = largeCard.getLayout().bounds
    const zoomed = largeCard.getViewport().zoom
    expect(largeBounds.width * zoomed).toBeGreaterThan(vpWidth)
    expect(largeBounds.height * zoomed).toBeGreaterThan(vpHeight)

    // Scroll aggressively toward top-left -> minX/minY reaches edgePad clearance, never into empty void
    act(() => {
      largeViewport.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaX: -50_000,
          deltaY: -50_000,
        }),
      )
    })
    const topLeftVp = largeCard.getViewport()
    expect(largeBounds.minX * topLeftVp.zoom + topLeftVp.x).toBeCloseTo(edgePadX, 4)
    expect(largeBounds.minY * topLeftVp.zoom + topLeftVp.y).toBeCloseTo(edgePadY, 4)

    // Scroll aggressively toward bottom-right -> maxX/maxY reaches viewport - edgePad, never into empty void
    act(() => {
      largeViewport.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaX: 50_000,
          deltaY: 50_000,
        }),
      )
    })
    const bottomRightVp = largeCard.getViewport()
    expect(largeBounds.maxX * bottomRightVp.zoom + bottomRightVp.x).toBeCloseTo(
      vpWidth - edgePadX,
      4,
    )
    expect(largeBounds.maxY * bottomRightVp.zoom + bottomRightVp.y).toBeCloseTo(
      vpHeight - edgePadY,
      4,
    )

    // Pointer drag aggressively (+5000px) also stays strictly within bounds
    act(() => {
      largeViewport.dispatchEvent(makePointerEvent('pointerdown', { clientX: 100, clientY: 100 }))
    })
    act(() => {
      largeViewport.dispatchEvent(makePointerEvent('pointermove', { clientX: 5100, clientY: 5100 }))
    })
    act(() => {
      largeViewport.dispatchEvent(makePointerEvent('pointerup', { clientX: 5100, clientY: 5100 }))
    })
    const afterDragVp = largeCard.getViewport()
    expect(largeBounds.minX * afterDragVp.zoom + afterDragVp.x).toBeCloseTo(edgePadX, 4)
    expect(largeBounds.minY * afterDragVp.zoom + afterDragVp.y).toBeCloseTo(edgePadY, 4)

    act(() => {
      largeCard.dispose()
    })
  })

  it('re-fits initial viewport once real non-zero dimensions arrive via ResizeObserver, unless user already interacted', () => {
    let resizeCallbacks: ResizeObserverCallback[] = []
    const originalRO = globalThis.ResizeObserver
    class MockResizeObserver {
      private readonly cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb
        resizeCallbacks.push(cb)
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {
        resizeCallbacks = resizeCallbacks.filter((fn) => fn !== this.cb)
      }
    }
    ;(globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver =
      MockResizeObserver as unknown as typeof ResizeObserver

    try {
      const { ctx } = makeCtx()
      let doc = createDefaultMindMapDocument('Deferred Fit', 'right')
      doc = addChild(doc, 'root', 'Branch A', 'a').doc

      // Case 1: mounts at 0x0, then receives real 1100x700 viewport dimensions -> re-centers once
      const card1 = new MindMapCard(ctx, { path: '/ws/deferred.mindmap' }, { initialDoc: doc })
      mountFocusedCard(card1)
      const vp1 = document.querySelector<HTMLElement>('[data-testid="mindmap-viewport"]')!
      const beforeFit = card1.getViewport()
      mockRect(vp1, { left: 0, top: 0, width: 1100, height: 700 })
      act(() => {
        for (const cb of [...resizeCallbacks]) {
          cb([], {} as ResizeObserver)
        }
      })
      const afterFit = card1.getViewport()
      expect(afterFit.x).not.toBe(beforeFit.x)
      const bounds = card1.getLayout().bounds
      const boundsCenterX = bounds.minX + bounds.width / 2
      const boundsCenterY = bounds.minY + bounds.height / 2
      expect(afterFit.x + boundsCenterX * afterFit.zoom).toBeCloseTo(1100 / 2, 4)
      expect(afterFit.y + boundsCenterY * afterFit.zoom).toBeCloseTo(700 / 2, 4)

      act(() => {
        card1.dispose()
      })

      // Case 2: user manually zooms before ResizeObserver fires -> deferred fit is cancelled
      resizeCallbacks = []
      const card2 = new MindMapCard(ctx, { path: '/ws/manual.mindmap' }, { initialDoc: doc })
      mountFocusedCard(card2)
      const vp2 = document.querySelector<HTMLElement>('[data-testid="mindmap-viewport"]')!
      act(() => {
        card2.zoomIn()
      })
      const manualVp = card2.getViewport()
      mockRect(vp2, { left: 0, top: 0, width: 1100, height: 700 })
      act(() => {
        for (const cb of [...resizeCallbacks]) {
          cb([], {} as ResizeObserver)
        }
      })
      expect(card2.getViewport()).toEqual(manualVp)

      act(() => {
        card2.dispose()
      })
    } finally {
      ;(globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver = originalRO
    }
  })

  it('provides MindMap toolbar "Ask Agent" dropdown, expands selected node (with root fallback), generates Markdown outline, and runs ADR 0002 commands (Issue #340)', async () => {
    resetAgentHandoffForTest()
    resetAntigravityStoreForTest()
    setUi({ workspaceRoot: '/ws', sidebarOpen: false, sidebarPanel: 'home' })

    const { ctx, notified } = makeCtx()
    let doc = createDefaultMindMapDocument('工作台架构', 'right')
    doc = addChild(doc, 'root', 'ACP 协议', 'acp').doc
    doc = addChild(doc, 'acp', '权限审批', 'perm').doc

    // Pure request builders reuse convert.ts Markdown outline serialization.
    const expandBuilt = buildMindMapExpandRequest(
      { doc, selectedId: 'acp', filePath: '/ws/docs/arch.mindmap' },
      '/ws',
    )
    expect(expandBuilt.fellBackToRoot).toBe(false)
    expect(expandBuilt.breadcrumb).toBe('工作台架构 → ACP 协议')
    expect(expandBuilt.request.contexts?.[0]).toMatchObject({
      kind: 'diagram',
      relPath: 'docs/arch.mindmap',
    })
    expect(expandBuilt.request.contexts?.[0]?.snippet).toContain('# 工作台架构')
    expect(expandBuilt.request.contexts?.[0]?.snippet).toContain('- ACP 协议')
    expect(expandBuilt.request.prompt).toContain('ACP 协议')

    const fallbackBuilt = buildMindMapExpandRequest(
      { doc, selectedId: 'missing-id', filePath: '/ws/docs/arch.mindmap' },
      '/ws',
    )
    expect(fallbackBuilt.fellBackToRoot).toBe(true)
    expect(fallbackBuilt.targetNode.id).toBe('root')
    expect(fallbackBuilt.breadcrumb).toBe('工作台架构')

    const outlineReq = buildMindMapOutlineRequest({ doc, filePath: '/ws/docs/arch.mindmap' }, '/ws')
    expect(outlineReq.contexts?.[0]?.snippet).toContain('# 工作台架构')
    expect(outlineReq.prompt).toContain('工作台架构')

    // Mount live MindMapCard and test toolbar dropdown open/close + both actions.
    const card = new MindMapCard(ctx, { path: '/ws/docs/arch.mindmap' }, { initialDoc: doc })
    mountFocusedCard(card)

    // Select child node 'acp'
    act(() => {
      document
        .querySelector<HTMLElement>('[data-node-id="acp"]')
        ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    })
    flushRender()

    const trigger = document.querySelector<HTMLButtonElement>('[data-action="agent-collab"]')!
    expect(trigger).toBeTruthy()
    expect(document.querySelector('[data-testid="mindmap-agent-menu"]')).toBeNull()

    // Click opens pure-paper dropdown menu; Escape closes it cleanly.
    act(() => {
      trigger.click()
    })
    const menu = document.querySelector<HTMLElement>('[data-testid="mindmap-agent-menu"]')!
    expect(menu).toBeTruthy()
    act(() => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.querySelector('[data-testid="mindmap-agent-menu"]')).toBeNull()

    // Reopen and click "Expand Selected Node" -> sends structured outline + selected node path.
    act(() => {
      trigger.click()
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-action="agent-expand-node"]')!.click()
      await Promise.resolve()
    })
    expect(document.querySelector('[data-testid="mindmap-agent-menu"]')).toBeNull()
    expect(getUi().sidebarOpen).toBe(true)
    expect(getUi().sidebarPanel).toBe('agent')
    expect(getUi().activeAgentEngine).toBe('antigravity')
    expect(getAntigravityState().composerAttachments).toEqual([{ relPath: 'docs/arch.mindmap' }])
    expect(getAntigravityState().composerDraft).toContain('ACP 协议')
    expect(getAntigravityState().composerDraft).toContain('# 工作台架构')

    // Reopen and click "Generate Markdown Article Outline" -> sends full outline prompt.
    resetAntigravityStoreForTest()
    act(() => {
      trigger.click()
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-action="agent-generate-outline"]')!.click()
      await Promise.resolve()
    })
    expect(getAntigravityState().composerAttachments).toEqual([{ relPath: 'docs/arch.mindmap' }])
    expect(getAntigravityState().composerDraft).toContain('工作台架构')
    expect(getAntigravityState().composerDraft).toContain('- ACP 协议')

    // ADR 0002 commands execute cleanly against the focused MindMapCard.
    const { commands } = mindmapCommands()
    const expandCmd = commands.find((c) => c.id === 'mindmap.agentExpandNode')
    const outlineCmd = commands.find((c) => c.id === 'mindmap.agentGenerateOutline')
    expect(expandCmd?.palette).toBe(true)
    expect(outlineCmd?.palette).toBe(true)

    resetAntigravityStoreForTest()
    // Simulate invalid selectedId fallback to root via ADR 0002 command.
    ;(
      card as unknown as { history: { present: { selectedId: string } } }
    ).history.present.selectedId = 'deleted-node'
    await act(async () => {
      expect(expandCmd!.run({ card, editor: null })).toBe(true)
      await Promise.resolve()
    })
    expect(notified.some((n) => n.level === 'info')).toBe(true)
    expect(getAntigravityState().composerDraft).toContain('工作台架构')

    resetAntigravityStoreForTest()
    await act(async () => {
      expect(outlineCmd!.run({ card, editor: null })).toBe(true)
      await Promise.resolve()
    })
    expect(getAntigravityState().composerDraft).toContain('# 工作台架构')

    act(() => {
      card.dispose()
    })
    resetAntigravityStoreForTest()
    resetAgentHandoffForTest()
  })
})
