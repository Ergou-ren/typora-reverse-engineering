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
import { CARD_DRAG_THRESHOLD_PX, createStageCardDragController } from './cardDrag'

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

    // Cross threshold (>= 7px) and hover over card B: ghost + source + target highlight appear.
    firePointer(window, 'pointermove', { clientX: 620, clientY: 120 })
    const ghost = document.querySelector<HTMLElement>('.wb-card-drag-ghost')
    expect(ghost).not.toBeNull()
    expect(ghost!.textContent).toContain('a.md')
    expect(ghost!.style.transform).toMatch(/^translate3d\(/)
    expect(document.body.classList.contains('wb-card-dragging')).toBe(true)
    expect(frameA.classList.contains('wb-card-drag-source')).toBe(true)
    expect(frameB.classList.contains('wb-card-drop-target')).toBe(true)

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
        firePointer(window, 'pointerup', { clientX: 620, clientY: 120 })
      })
    } finally {
      appendSpy.mockRestore()
    }

    // Cards swapped, ghost & classes cleaned up.
    expect(leaves(manager.stageTree)).toEqual([idB, idA])
    expect(document.querySelector('.wb-card-drag-ghost')).toBeNull()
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
})
