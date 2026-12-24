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
import type { CardContext } from '../../shell/types'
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

    // Pan blank viewport via Pointer Events
    const beforePan = card.getViewport()
    act(() => {
      viewport.dispatchEvent(makePointerEvent('pointerdown', { clientX: 20, clientY: 20 }))
    })
    act(() => {
      viewport.dispatchEvent(makePointerEvent('pointermove', { clientX: 80, clientY: 55 }))
    })
    act(() => {
      viewport.dispatchEvent(makePointerEvent('pointerup', { clientX: 80, clientY: 55 }))
    })
    expect(card.getViewport().x).toBe(beforePan.x + 60)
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
