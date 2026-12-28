// @vitest-environment jsdom
// Unit & integration tests for Issue #198: Stage ↔ Stage card titlebar
// Pointer-Event drag-swap, 7px threshold, button/gutter/focus-mode/single-card
// guards, ADR 0002 Escape cancel, FLIP vs entrance-animation non-interference,
// and scroll/host preservation on both focused and non-focused cards.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Stage } from './Stage'
import { leaves } from './splitTree'
import { CardManager } from '../cardManager'
import { setUi } from '../uiStore'
import { registerModule, resetModulesForTests } from '../modules'
import { browserPlatform } from '../../platform/browser'
import { installDispatcher } from '../../commands/dispatcher'
import type { CardEvent, CardInstance } from '../types'
import {
  CARD_DRAG_THRESHOLD_PX,
  computeCardDropZone,
  computeRootEdgeZone,
  createStageCardDragController,
} from './cardDrag'
import { t } from '../../i18n'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Polyfill PointerEvent in jsdom if missing.
if (typeof globalThis.PointerEvent === 'undefined') {
  class PointerEventPolyfill extends MouseEvent {
    readonly pointerId: number
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init)
      this.pointerId = init.pointerId ?? 1
    }
  }
  ;(globalThis as unknown as { PointerEvent: unknown }).PointerEvent = PointerEventPolyfill
}

function makeFakeCard(
  idLabel: string,
  initialScrollTop: number,
): CardInstance & {
  scroller: HTMLDivElement
  focusCount: number
} {
  const listeners = new Set<(e: CardEvent) => void>()
  const root = document.createElement('div')
  root.className = 'wb-fake-card-root'
  const scroller = document.createElement('div')
  scroller.className = 'wb-editor-scroll'
  scroller.scrollTop = initialScrollTop
  root.appendChild(scroller)
  let focusCount = 0
  return {
    kind: 'markdown',
    scroller,
    get focusCount() {
      return focusCount
    },
    mount(container: HTMLElement) {
      container.appendChild(root)
    },
    unmount() {
      root.remove()
    },
    focus() {
      focusCount++
    },
    path() {
      return `/ws/${idLabel}.md`
    },
    title() {
      return `${idLabel}.md`
    },
    dirty() {
      return idLabel === 'a'
    },
    dispose() {
      root.remove()
    },
    onChange(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
}

function mockCardRect(
  el: HTMLElement,
  rect: { left: number; top: number; width: number; height: number },
) {
  el.getBoundingClientRect = () =>
    ({
      left: rect.left,
      top: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      width: rect.width,
      height: rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => ({}),
    }) as DOMRect
}

function firePointer(
  target: EventTarget,
  type: string,
  opts: { clientX?: number; clientY?: number; button?: number; pointerId?: number } = {},
): PointerEvent {
  const ev = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: opts.button ?? 0,
    clientX: opts.clientX ?? 0,
    clientY: opts.clientY ?? 0,
    pointerId: opts.pointerId ?? 1,
  })
  target.dispatchEvent(ev)
  return ev
}

describe('Stage card titlebar drag-swap (Issue #198)', () => {
  let host: HTMLDivElement
  let root: Root
  let uninstallDispatcher: (() => void) | null = null
  const createdCards = new Map<string, ReturnType<typeof makeFakeCard>>()

  beforeEach(() => {
    setUi({ focusMode: false })
    resetModulesForTests()
    createdCards.clear()
    registerModule({
      id: 'test-markdown',
      fileExtensions: ['md'],
      definition: {
        id: 'test-markdown',
        cardKinds: [
          {
            kind: 'markdown',
            category: 'text',
            fileExtensions: ['md'],
            async create(_ctx, input) {
              const name = (input.path ?? '/ws/untitled.md').split('/').pop()!.replace(/\.md$/, '')
              const card = makeFakeCard(name, name === 'a' ? 240 : 480)
              createdCards.set(name, card)
              return card
            },
          },
        ],
      },
    })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    uninstallDispatcher = installDispatcher({
      getTable: () => [],
      getActiveScopes: () => ['global'],
      getContext: () => ({ editor: null, card: null }),
    })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    uninstallDispatcher?.()
    uninstallDispatcher = null
    host.remove()
    setUi({ focusMode: false })
    resetModulesForTests()
    document.body.classList.remove('wb-card-dragging')
    for (const g of Array.from(document.querySelectorAll('.wb-card-drag-ghost'))) g.remove()
  })

  async function mountTwoCardStage() {
    const manager = new CardManager({
      platform: {
        ...browserPlatform,
        canonicalizePath: async (p: string) => p,
        isPathGranted: async () => true,
        readTextFile: async () => 'content',
      },
      notify: () => {},
    })
    const cA = await manager.open('/ws/a.md')
    const cB = await manager.open('/ws/b.md')
    expect(cA).not.toBeNull()
    expect(cB).not.toBeNull()
    const idA = manager.cardId(cA!)
    const idB = manager.cardId(cB!)

    act(() => {
      root.render(<Stage manager={manager} />)
    })

    const frameA = host.querySelector<HTMLElement>(`.wb-card[data-card-id="${idA}"]`)!
    const frameB = host.querySelector<HTMLElement>(`.wb-card[data-card-id="${idB}"]`)!
    const barA = frameA.querySelector<HTMLElement>('.wb-card-titlebar')!
    const barB = frameB.querySelector<HTMLElement>('.wb-card-titlebar')!
    mockCardRect(frameA, { left: 0, top: 0, width: 500, height: 600 })
    mockCardRect(frameB, { left: 508, top: 0, width: 500, height: 600 })
    mockCardRect(barA, { left: 0, top: 0, width: 500, height: 34 })
    mockCardRect(barB, { left: 508, top: 0, width: 500, height: 34 })
    return { manager, cA: cA!, cB: cB!, idA, idB, frameA, frameB, barA, barB }
  }

  it('swaps two stage cards on drag >= 7px, shows ghost + drop highlight, cleans up, and preserves scroll & live hosts without replaying entrance zoom', async () => {
    const { manager, cA, cB, idA, idB, frameA, frameB, barA } = await mountTwoCardStage()
    const cardA = createdCards.get('a')!
    const cardB = createdCards.get('b')!
    const hostA = manager.hostFor(cA)!
    const hostB = manager.hostFor(cB)!

    // Set non-zero scroll offsets on BOTH cards (a is unfocused, b is focused).
    expect(manager.focused).toBe(cB)
    cardA.scroller.scrollTop = 240
    cardB.scroller.scrollTop = 480

    // Spy on frame animate calls AFTER initial mount to verify no scale(0.94) entrance replay.
    const animateCalls: Keyframe[][] = []
    for (const f of [frameA, frameB]) {
      f.animate = vi.fn((keyframes: Keyframe[] | PropertyIndexedKeyframes | null) => {
        if (Array.isArray(keyframes)) animateCalls.push(keyframes)
        return {
          playState: 'finished',
          cancel: () => {},
          finished: Promise.resolve(),
        } as unknown as Animation
      })
      f.getAnimations = () => []
    }

    // Start pointerdown on card A titlebar and move < 7px: no drag yet.
    firePointer(barA, 'pointerdown', { clientX: 100, clientY: 16 })
    firePointer(window, 'pointermove', { clientX: 105, clientY: 16 })
    expect(document.querySelector('.wb-card-drag-ghost')).toBeNull()
    expect(document.body.classList.contains('wb-card-dragging')).toBe(false)

    // Cross threshold (>= 7px) and hover over center of card B (swap zone):
    // ghost + source + target highlight + Scheme 3 swap preview appear.
    firePointer(window, 'pointermove', { clientX: 758, clientY: 300 })
    const ghost = document.querySelector<HTMLElement>('.wb-card-drag-ghost')
    expect(ghost).not.toBeNull()
    expect(ghost!.textContent).toContain('a.md')
    expect(ghost!.style.transform).toMatch(/^translate3d\(/)
    expect(document.body.classList.contains('wb-card-dragging')).toBe(true)
    expect(frameA.classList.contains('wb-card-drag-source')).toBe(true)
    expect(frameB.classList.contains('wb-card-drop-target')).toBe(true)
    const preview = host.querySelector<HTMLElement>('.wb-card-dock-preview')
    expect(preview).not.toBeNull()
    expect(preview!.hidden).toBe(false)
    expect(preview!.dataset.dockKind).toBe('swap')
    expect(preview!.textContent).toContain(t('card.dock.swap'))

    // Simulate WebKit scrollTop reset to 0 upon appendChild(host) to prove Stage restores it.
    const origAppend = HTMLElement.prototype.appendChild
    const appendSpy = vi.spyOn(HTMLElement.prototype, 'appendChild').mockImplementation(function (
      this: HTMLElement,
      child: Node,
    ) {
      const res = origAppend.call(this, child)
      if (child === hostA) cardA.scroller.scrollTop = 0
      if (child === hostB) cardB.scroller.scrollTop = 0
      return res
    })

    try {
      act(() => {
        firePointer(window, 'pointerup', { clientX: 758, clientY: 300 })
      })
    } finally {
      appendSpy.mockRestore()
    }

    // Cards swapped, ghost & preview & classes cleaned up.
    expect(leaves(manager.stageTree)).toEqual([idB, idA])
    expect(document.querySelector('.wb-card-drag-ghost')).toBeNull()
    expect(host.querySelector('.wb-card-dock-preview')).toBeNull()
    expect(document.body.classList.contains('wb-card-dragging')).toBe(false)
    expect(host.querySelector('.wb-card-drag-source')).toBeNull()
    expect(host.querySelector('.wb-card-drop-target')).toBeNull()

    // Live hosts preserved and BOTH focused (a) and non-focused (b) scrollTops restored!
    expect(manager.hostFor(cA)).toBe(hostA)
    expect(manager.hostFor(cB)).toBe(hostB)
    expect(cardA.scroller.scrollTop).toBe(240)
    expect(cardB.scroller.scrollTop).toBe(480)

    // Entrance scale(0.94) animation must NOT replay during a stage swap.
    const replayedScaleEntrance = animateCalls.some((frames) =>
      frames.some((k) => String(k.transform ?? '').includes('scale(0.94)')),
    )
    expect(replayedScaleEntrance).toBe(false)
  })

  it('does not swap on short click (< 7px), titlebar buttons, gutter, single card, or focus mode', async () => {
    const { manager, idA, idB, frameA, barA } = await mountTwoCardStage()

    // 1. Short click < 7px does not swap.
    firePointer(barA, 'pointerdown', { clientX: 80, clientY: 16 })
    firePointer(window, 'pointermove', { clientX: 80 + CARD_DRAG_THRESHOLD_PX - 2, clientY: 16 })
    act(() => {
      firePointer(window, 'pointerup', { clientX: 80 + CARD_DRAG_THRESHOLD_PX - 2, clientY: 16 })
    })
    expect(leaves(manager.stageTree)).toEqual([idA, idB])

    // 2. Pointerdown on titlebar close/collapse button does not start drag.
    act(() => {
      manager.focusCard(manager.byId(idA)!)
    })
    const closeBtn = frameA.querySelector<HTMLButtonElement>('.wb-card-close')!
    expect(closeBtn).not.toBeNull()
    firePointer(closeBtn, 'pointerdown', { clientX: 480, clientY: 16 })
    firePointer(window, 'pointermove', { clientX: 650, clientY: 120 })
    expect(document.querySelector('.wb-card-drag-ghost')).toBeNull()
    firePointer(window, 'pointerup', { clientX: 650, clientY: 120 })
    expect(leaves(manager.stageTree)).toEqual([idA, idB])

    // 3. Focus mode disables dragging completely.
    act(() => {
      setUi({ focusMode: true })
    })
    expect(barA.classList.contains('wb-draggable')).toBe(false)
    firePointer(barA, 'pointerdown', { clientX: 100, clientY: 16 })
    firePointer(window, 'pointermove', { clientX: 650, clientY: 120 })
    expect(document.querySelector('.wb-card-drag-ghost')).toBeNull()
    firePointer(window, 'pointerup', { clientX: 650, clientY: 120 })
    expect(leaves(manager.stageTree)).toEqual([idA, idB])

    // 4. Single card on stage disables dragging.
    act(() => {
      setUi({ focusMode: false })
    })
    await act(async () => {
      await manager.collapse(manager.byId(idB)!)
    })
    const soleBar = host.querySelector<HTMLElement>('.wb-card-titlebar')!
    expect(soleBar.classList.contains('wb-draggable')).toBe(false)
  })

  it('cancels drag cleanly on Escape (via ADR 0002 interceptor), pointercancel, window blur, and drop on source/outside', async () => {
    const { manager, idA, idB, barA } = await mountTwoCardStage()

    // 1. Escape cancels via ADR 0002 dispatcher (zero raw window keydown listeners added).
    const addListenerSpy = vi.spyOn(window, 'addEventListener')
    firePointer(barA, 'pointerdown', { clientX: 100, clientY: 16 })
    firePointer(window, 'pointermove', { clientX: 620, clientY: 120 })
    const keydownCalls = addListenerSpy.mock.calls.filter(([type]) => type === 'keydown')
    expect(keydownCalls).toHaveLength(0)
    addListenerSpy.mockRestore()
    expect(document.querySelector('.wb-card-drag-ghost')).not.toBeNull()
    const escEv = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    window.dispatchEvent(escEv)
    expect(escEv.defaultPrevented).toBe(true)
    expect(document.querySelector('.wb-card-drag-ghost')).toBeNull()
    expect(document.body.classList.contains('wb-card-dragging')).toBe(false)
    firePointer(window, 'pointerup', { clientX: 620, clientY: 120 })
    expect(leaves(manager.stageTree)).toEqual([idA, idB])

    // 2. pointercancel cleans up without swapping.
    firePointer(barA, 'pointerdown', { clientX: 100, clientY: 16 })
    firePointer(window, 'pointermove', { clientX: 620, clientY: 120 })
    expect(document.querySelector('.wb-card-drag-ghost')).not.toBeNull()
    firePointer(window, 'pointercancel', { clientX: 620, clientY: 120 })
    expect(document.querySelector('.wb-card-drag-ghost')).toBeNull()
    expect(leaves(manager.stageTree)).toEqual([idA, idB])

    // 3. window blur cleans up without swapping.
    firePointer(barA, 'pointerdown', { clientX: 100, clientY: 16 })
    firePointer(window, 'pointermove', { clientX: 620, clientY: 120 })
    expect(document.querySelector('.wb-card-drag-ghost')).not.toBeNull()
    window.dispatchEvent(new Event('blur'))
    expect(document.querySelector('.wb-card-drag-ghost')).toBeNull()
    expect(leaves(manager.stageTree)).toEqual([idA, idB])

    // 4. Dropping back on source card or outside stage cancels without swapping.
    firePointer(barA, 'pointerdown', { clientX: 100, clientY: 16 })
    firePointer(window, 'pointermove', { clientX: 620, clientY: 120 })
    firePointer(window, 'pointermove', { clientX: 120, clientY: 120 })
    firePointer(window, 'pointerup', { clientX: 120, clientY: 120 })
    expect(leaves(manager.stageTree)).toEqual([idA, idB])

    firePointer(barA, 'pointerdown', { clientX: 100, clientY: 16 })
    firePointer(window, 'pointermove', { clientX: 620, clientY: 120 })
    firePointer(window, 'pointerup', { clientX: -100, clientY: -100 })
    expect(leaves(manager.stageTree)).toEqual([idA, idB])

    // Verify controller ignores non-primary mouse buttons.
    const onSwap = vi.fn()
    const ctrl = createStageCardDragController({
      getStageRoot: () => host,
      canDrag: () => true,
      onSwap,
    })
    ctrl.handleTitlebarPointerDown(
      {
        button: 2,
        pointerId: 9,
        clientX: 100,
        clientY: 16,
        target: barA,
        currentTarget: barA,
      },
      idA,
    )
    firePointer(window, 'pointermove', { clientX: 620, clientY: 120, pointerId: 9 })
    expect(ctrl.isDragging()).toBe(false)
    ctrl.dispose()
  })

  it('pure computeCardDropZone partitions center 48% swap and four 26% trapezoidal edges with diagonal corners (Issue #290)', () => {
    const rect = { left: 100, top: 50, width: 400, height: 200 }
    // Center 48% -> swap
    expect(computeCardDropZone(rect, 300, 150)).toBe('swap')
    expect(computeCardDropZone(rect, 210, 105)).toBe('swap')
    // Pure four edges -> left/right/top/bottom
    expect(computeCardDropZone(rect, 140, 150)).toBe('left')
    expect(computeCardDropZone(rect, 460, 150)).toBe('right')
    expect(computeCardDropZone(rect, 300, 70)).toBe('top')
    expect(computeCardDropZone(rect, 300, 230)).toBe('bottom')
    // Top-left corner diagonal comparison: relX=0.05 vs relY=0.20 -> left; relX=0.20 vs relY=0.05 -> top
    expect(computeCardDropZone(rect, 120, 90)).toBe('left')
    expect(computeCardDropZone(rect, 180, 60)).toBe('top')
    // Bottom-right corner diagonal comparison: distRight=0.05 vs distBottom=0.20 -> right; distRight=0.20 vs distBottom=0.05 -> bottom
    expect(computeCardDropZone(rect, 480, 210)).toBe('right')
    expect(computeCardDropZone(rect, 420, 240)).toBe('bottom')
  })

  it('pure computeRootEdgeZone activates only for 3+ cards within 16px of stage outer edges (Issue #290)', () => {
    const stageRect = { left: 0, top: 0, width: 1000, height: 600 }
    // Inactive with < 3 cards
    expect(computeRootEdgeZone(stageRect, 8, 300, 2)).toBeNull()
    expect(computeRootEdgeZone(stageRect, 500, 592, 2)).toBeNull()
    // Active for 3+ cards within 16px of all 4 edges
    expect(computeRootEdgeZone(stageRect, 10, 300, 3)).toEqual({ kind: 'rootEdge', side: 'left' })
    expect(computeRootEdgeZone(stageRect, 990, 300, 3)).toEqual({ kind: 'rootEdge', side: 'right' })
    expect(computeRootEdgeZone(stageRect, 500, 10, 3)).toEqual({ kind: 'rootEdge', side: 'top' })
    expect(computeRootEdgeZone(stageRect, 500, 590, 3)).toEqual({
      kind: 'rootEdge',
      side: 'bottom',
    })
    // Inside > 16px or outside stage -> null
    expect(computeRootEdgeZone(stageRect, 50, 300, 3)).toBeNull()
    expect(computeRootEdgeZone(stageRect, -5, 300, 3)).toBeNull()
  })

  it('docks a 2-card row into a vertical split with Scheme 3 frosted dashed card preview and cleans up on drop/Escape (Issue #290)', async () => {
    const { manager, cA, cB, idA, idB, barA } = await mountTwoCardStage()
    const stageInner = host.querySelector<HTMLElement>('.wb-stage-inner')!
    mockCardRect(stageInner, { left: 0, top: 0, width: 1008, height: 600 })
    const hostA = manager.hostFor(cA)!
    const hostB = manager.hostFor(cB)!

    // Drag card A onto bottom edge of card B (y=540 inside 0..600 -> relY=0.90 -> bottom split)
    firePointer(barA, 'pointerdown', { clientX: 100, clientY: 16 })
    firePointer(window, 'pointermove', { clientX: 758, clientY: 540 })

    const preview = host.querySelector<HTMLElement>('.wb-card-dock-preview')!
    expect(preview).not.toBeNull()
    expect(preview.hidden).toBe(false)
    expect(preview.dataset.dockKind).toBe('split')
    expect(preview.dataset.dockSide).toBe('bottom')
    expect(preview.dataset.dockTarget).toBe(idB)
    expect(preview.querySelector('.wb-card-dock-preview-title')?.textContent).toBe('a.md')
    expect(preview.querySelector('.wb-card-dock-preview-hint')?.textContent).toBe(
      t('card.dock.splitBottom'),
    )
    expect(preview.querySelectorAll('.wb-card-dock-skel').length).toBe(4)

    // Move to top edge of card B -> preview updates in place without remounting
    firePointer(window, 'pointermove', { clientX: 758, clientY: 40 })
    expect(host.querySelector<HTMLElement>('.wb-card-dock-preview')).toBe(preview)
    expect(preview.dataset.dockSide).toBe('top')
    expect(preview.querySelector('.wb-card-dock-preview-hint')?.textContent).toBe(
      t('card.dock.splitTop'),
    )

    // Move back to bottom edge and release -> row [A, B] converts to column [B, A]
    firePointer(window, 'pointermove', { clientX: 758, clientY: 540 })
    act(() => {
      firePointer(window, 'pointerup', { clientX: 758, clientY: 540 })
    })

    expect(host.querySelector('.wb-card-dock-preview')).toBeNull()
    expect(manager.stageTree).toMatchObject({
      type: 'split',
      dir: 'column',
      ratio: 0.5,
      a: { type: 'leaf', cardId: idB },
      b: { type: 'leaf', cardId: idA },
    })
    expect(manager.focused).toBe(cA)
    expect(manager.hostFor(cA)).toBe(hostA)
    expect(manager.hostFor(cB)).toBe(hostB)
  })

  it('supports 3-card outer 16px stage rootEdge cross-split docking and Escape preview cleanup (Issue #290)', async () => {
    const manager = new CardManager({
      platform: {
        ...browserPlatform,
        canonicalizePath: async (p: string) => p,
        isPathGranted: async () => true,
        readTextFile: async () => 'content',
      },
      notify: () => {},
    })
    const cA = (await manager.open('/ws/a.md'))!
    const cB = (await manager.open('/ws/b.md'))!
    const cC = (await manager.open('/ws/c.md'))!
    const idA = manager.cardId(cA)
    const idB = manager.cardId(cB)
    const idC = manager.cardId(cC)

    act(() => {
      root.render(<Stage manager={manager} />)
    })

    const stageInner = host.querySelector<HTMLElement>('.wb-stage-inner')!
    const frameA = host.querySelector<HTMLElement>(`.wb-card[data-card-id="${idA}"]`)!
    const frameB = host.querySelector<HTMLElement>(`.wb-card[data-card-id="${idB}"]`)!
    const frameC = host.querySelector<HTMLElement>(`.wb-card[data-card-id="${idC}"]`)!
    const barC = frameC.querySelector<HTMLElement>('.wb-card-titlebar')!
    mockCardRect(stageInner, { left: 0, top: 0, width: 1000, height: 600 })
    mockCardRect(frameA, { left: 0, top: 0, width: 496, height: 600 })
    mockCardRect(frameB, { left: 504, top: 0, width: 496, height: 296 })
    mockCardRect(frameC, { left: 504, top: 304, width: 496, height: 296 })
    mockCardRect(barC, { left: 504, top: 304, width: 496, height: 34 })

    // Hover outer bottom 16px edge -> rootEdge bottom preview, then cancel with Escape
    firePointer(barC, 'pointerdown', { clientX: 600, clientY: 320 })
    firePointer(window, 'pointermove', { clientX: 500, clientY: 592 })
    const preview = host.querySelector<HTMLElement>('.wb-card-dock-preview')!
    expect(preview.hidden).toBe(false)
    expect(preview.dataset.dockKind).toBe('rootEdge')
    expect(preview.dataset.dockSide).toBe('bottom')
    expect(preview.querySelector('.wb-card-dock-preview-hint')?.textContent).toBe(
      t('card.dock.rootBottom'),
    )
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    expect(host.querySelector('.wb-card-dock-preview')).toBeNull()

    // Drag again and drop at outer bottom 16px edge -> full-width root bottom split
    firePointer(barC, 'pointerdown', { clientX: 600, clientY: 320 })
    firePointer(window, 'pointermove', { clientX: 500, clientY: 592 })
    act(() => {
      firePointer(window, 'pointerup', { clientX: 500, clientY: 592 })
    })
    expect(host.querySelector('.wb-card-dock-preview')).toBeNull()
    expect(manager.stageTree).toMatchObject({
      type: 'split',
      dir: 'column',
      ratio: 0.5,
      b: { type: 'leaf', cardId: idC },
    })
    expect(leaves(manager.stageTree)).toEqual([idA, idB, idC])
    expect(manager.focused).toBe(cC)
  })
})
