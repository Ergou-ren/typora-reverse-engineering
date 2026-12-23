// Pointer-Event Stage ↔ Stage card titlebar drag-swap controller (Issue #198).
//
// Design invariants:
// - Pure Pointer Events (never HTML5 `draggable`), so Finder file/image drops
//   and split gutters never conflict.
// - 7px activation threshold so short clicks focus normally without dragging.
// - Zero per-frame React re-renders: floating ghost updates via direct DOM
//   `translate3d(...)`, drop target highlight toggles via `classList`.
// - Escape cancel routes through ADR 0002 `registerKeyInterceptor` (never a
//   raw window keydown listener).
import { registerKeyInterceptor } from '../../commands/dispatcher'

export const CARD_DRAG_THRESHOLD_PX = 7

const INTERACTIVE_SELECTOR = 'button, a, input, select, textarea, [role="button"]'

export interface StageCardDragOptions {
  /** Returns the `.wb-stage-inner` container element. */
  getStageRoot: () => HTMLElement | null
  /** Returns true when dragging is permitted (≥ 2 stage cards and not focus mode). */
  canDrag: () => boolean
  /** Invoked when a valid drag drops onto another stage card. */
  onSwap: (sourceCardId: string, targetCardId: string) => void
}

export interface StageCardDragController {
  /** Attach to `.wb-card-titlebar` `onPointerDown`. */
  handleTitlebarPointerDown(
    event: {
      button: number
      pointerId: number
      clientX: number
      clientY: number
      target: EventTarget | null
      currentTarget: EventTarget | null
    },
    sourceCardId: string,
  ): void
  /** Whether a drag has crossed the threshold and is currently active. */
  isDragging(): boolean
  /** Cancels any pending or active drag and removes all listeners/DOM overlays. */
  cancel(): void
  /** Alias for `cancel()` on Stage unmount. */
  dispose(): void
}

interface PendingDrag {
  sourceCardId: string
  pointerId: number
  startX: number
  startY: number
  offsetX: number
  offsetY: number
  ghostWidth: number
  titlebarEl: HTMLElement
  active: boolean
  ghostEl: HTMLDivElement | null
  sourceEl: HTMLElement | null
  targetCardId: string | null
  targetEl: HTMLElement | null
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false
  return Boolean((target as Element).closest(INTERACTIVE_SELECTOR))
}

function createGhostElement(titlebarEl: HTMLElement, width: number): HTMLDivElement {
  const ghost = document.createElement('div')
  ghost.className = 'wb-card-drag-ghost'
  ghost.setAttribute('aria-hidden', 'true')
  ghost.style.width = `${width}px`

  const iconEl = titlebarEl.querySelector('.wb-card-icon')
  if (iconEl) {
    ghost.appendChild(iconEl.cloneNode(true))
  }
  const titleEl = titlebarEl.querySelector('.wb-card-title')
  const label = document.createElement('span')
  label.className = 'wb-card-drag-ghost-title'
  label.textContent = titleEl?.textContent ?? ''
  ghost.appendChild(label)

  const dirtyEl = titlebarEl.querySelector('.wb-card-dirtydot')
  if (dirtyEl) {
    const dot = document.createElement('span')
    dot.className = 'wb-card-dirtydot'
    ghost.appendChild(dot)
  }

  return ghost
}

function hitTestStageCard(
  stageRoot: HTMLElement | null,
  sourceCardId: string,
  clientX: number,
  clientY: number,
): { id: string; el: HTMLElement } | null {
  if (!stageRoot) return null
  const cards = stageRoot.querySelectorAll<HTMLElement>('.wb-leaf > .wb-card[data-card-id]')
  for (let i = 0; i < cards.length; i++) {
    const el = cards[i]
    const id = el.dataset.cardId
    if (!id || id === sourceCardId) continue
    if (el.closest('.wb-focus-hidden')) continue
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    if (
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    ) {
      return { id, el }
    }
  }
  return null
}

export function createStageCardDragController(opts: StageCardDragOptions): StageCardDragController {
  let state: PendingDrag | null = null
  let unregisterKey: (() => void) | null = null

  const clearTarget = (drag: PendingDrag) => {
    if (drag.targetEl) {
      drag.targetEl.classList.remove('wb-card-drop-target')
      drag.targetEl = null
    }
    drag.targetCardId = null
  }

  const positionGhost = (drag: PendingDrag, clientX: number, clientY: number) => {
    if (!drag.ghostEl) return
    const x = Math.round(clientX - drag.offsetX)
    const y = Math.round(clientY - drag.offsetY)
    drag.ghostEl.style.transform = `translate3d(${x}px, ${y}px, 0)`
  }

  const cleanup = () => {
    const drag = state
    state = null
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', onPointerUp)
    window.removeEventListener('pointercancel', onPointerCancel)
    window.removeEventListener('blur', onWindowBlur)
    if (unregisterKey) {
      unregisterKey()
      unregisterKey = null
    }
    if (!drag) return
    clearTarget(drag)
    if (drag.sourceEl) {
      drag.sourceEl.classList.remove('wb-card-drag-source')
      drag.sourceEl = null
    }
    if (drag.ghostEl) {
      drag.ghostEl.remove()
      drag.ghostEl = null
    }
    document.body.classList.remove('wb-card-dragging')
  }

  const activate = (drag: PendingDrag, clientX: number, clientY: number) => {
    drag.active = true
    document.body.classList.add('wb-card-dragging')
    const stageRoot = opts.getStageRoot()
    const sourceEl = stageRoot?.querySelector<HTMLElement>(
      `.wb-leaf > .wb-card[data-card-id="${drag.sourceCardId}"]`,
    )
    if (sourceEl) {
      drag.sourceEl = sourceEl
      sourceEl.classList.add('wb-card-drag-source')
    }
    const ghost = createGhostElement(drag.titlebarEl, drag.ghostWidth)
    drag.ghostEl = ghost
    positionGhost(drag, clientX, clientY)
    document.body.appendChild(ghost)

    unregisterKey = registerKeyInterceptor((ev) => {
      if (ev.key === 'Escape') {
        cleanup()
        return true
      }
      return false
    })
  }

  const updateTarget = (drag: PendingDrag, clientX: number, clientY: number) => {
    const hit = hitTestStageCard(opts.getStageRoot(), drag.sourceCardId, clientX, clientY)
    const nextId = hit?.id ?? null
    if (nextId === drag.targetCardId) return
    clearTarget(drag)
    if (hit) {
      drag.targetCardId = hit.id
      drag.targetEl = hit.el
      hit.el.classList.add('wb-card-drop-target')
    }
  }

  const onPointerMove = (ev: PointerEvent) => {
    const drag = state
    if (!drag || ev.pointerId !== drag.pointerId) return
    if (!drag.active) {
      const dist = Math.hypot(ev.clientX - drag.startX, ev.clientY - drag.startY)
      if (dist < CARD_DRAG_THRESHOLD_PX) return
      if (!opts.canDrag()) {
        cleanup()
        return
      }
      activate(drag, ev.clientX, ev.clientY)
    }
    ev.preventDefault()
    positionGhost(drag, ev.clientX, ev.clientY)
    updateTarget(drag, ev.clientX, ev.clientY)
  }

  const onPointerUp = (ev: PointerEvent) => {
    const drag = state
    if (!drag || ev.pointerId !== drag.pointerId) return
    const wasActive = drag.active
    let targetId = drag.targetCardId
    if (wasActive) {
      // Re-evaluate at the exact release coordinates in case the final move
      // and pointerup landed on different coordinates.
      const hit = hitTestStageCard(opts.getStageRoot(), drag.sourceCardId, ev.clientX, ev.clientY)
      targetId = hit?.id ?? null
    }
    const sourceId = drag.sourceCardId
    cleanup()
    if (wasActive && targetId && targetId !== sourceId && opts.canDrag()) {
      opts.onSwap(sourceId, targetId)
    }
  }

  const onPointerCancel = (ev: PointerEvent) => {
    if (!state || ev.pointerId !== state.pointerId) return
    cleanup()
  }

  const onWindowBlur = () => {
    if (!state) return
    cleanup()
  }

  return {
    handleTitlebarPointerDown(event, sourceCardId) {
      if (event.button !== 0) return
      if (!opts.canDrag()) return
      if (isInteractiveTarget(event.target)) return
      const titlebarEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
      if (!titlebarEl) return

      cleanup()
      const rect = titlebarEl.getBoundingClientRect()
      const ghostWidth = Math.round(Math.min(320, Math.max(180, rect.width || 220)))
      const rawOffsetX = rect.width > 0 ? event.clientX - rect.left : ghostWidth / 2
      const offsetX = Math.min(ghostWidth - 16, Math.max(16, rawOffsetX))
      const offsetY =
        rect.height > 0 ? Math.min(rect.height, Math.max(8, event.clientY - rect.top)) : 17

      state = {
        sourceCardId,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        offsetX,
        offsetY,
        ghostWidth,
        titlebarEl,
        active: false,
        ghostEl: null,
        sourceEl: null,
        targetCardId: null,
        targetEl: null,
      }

      window.addEventListener('pointermove', onPointerMove)
      window.addEventListener('pointerup', onPointerUp)
      window.addEventListener('pointercancel', onPointerCancel)
      window.addEventListener('blur', onWindowBlur)
    },
    isDragging() {
      return Boolean(state?.active)
    },
    cancel() {
      cleanup()
    },
    dispose() {
      cleanup()
    },
  }
}
