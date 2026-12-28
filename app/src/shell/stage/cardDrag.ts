// Pointer-Event Stage ↔ Stage card titlebar drag-dock & swap controller
// (Issues #198 & #290 — Scheme 3 frosted dashed new-card preview).
//
// Design invariants:
// - Pure Pointer Events (never HTML5 `draggable`), so Finder file/image drops
//   and split gutters never conflict.
// - 7px activation threshold so short clicks focus normally without dragging.
// - Zero per-frame React re-renders: floating ghost updates via direct DOM
//   `translate3d(...)`, drop preview overlay (`.wb-card-dock-preview`) mounts
//   as a single direct DOM node inside `.wb-stage-inner` and only updates when
//   the resolved drop target changes.
// - Escape cancel routes through ADR 0002 `registerKeyInterceptor` (never a
//   raw window keydown listener).
import { registerKeyInterceptor } from '../../commands/dispatcher'
import { t, type Key } from '../../i18n'
import type { DropSide } from './splitTree'

export const CARD_DRAG_THRESHOLD_PX = 7
export const CARD_EDGE_ZONE_RATIO = 0.26
export const STAGE_ROOT_EDGE_PX = 16

const INTERACTIVE_SELECTOR = 'button, a, input, select, textarea, [role="button"]'

export type CardDropZone = 'swap' | DropSide

export type StageDropTarget =
  | { kind: 'swap'; targetCardId: string }
  | { kind: 'split'; targetCardId: string; side: DropSide }
  | { kind: 'rootEdge'; side: DropSide }

export interface RectLike {
  left: number
  top: number
  width: number
  height: number
}

export interface StageCardDragOptions {
  /** Returns the `.wb-stage-inner` container element. */
  getStageRoot: () => HTMLElement | null
  /** Returns true when dragging is permitted (≥ 2 stage cards and not focus mode). */
  canDrag: () => boolean
  /** Invoked when a valid drag drops onto a swap, edge split, or root edge zone (Issue #290). */
  onDock?: (sourceCardId: string, target: StageDropTarget) => void
  /** Legacy swap-only callback retained for backward compatibility with existing callers/tests. */
  onSwap?: (sourceCardId: string, targetCardId: string) => void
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

interface ResolvedDrop {
  target: StageDropTarget
  key: string
  targetEl: HTMLElement | null
  previewRect: RectLike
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
  previewEl: HTMLDivElement | null
  sourceEl: HTMLElement | null
  drop: ResolvedDrop | null
}

/** Pure 5-zone hit test for a single target card (Issue #290):
 * - Outer 26% trapezoidal perimeter splits cleanly at the four corners by
 *   comparing normalized horizontal vs vertical edge distance → left/right/top/bottom.
 * - Center 48% × 48% box → `'swap'`. */
export function computeCardDropZone(
  rect: RectLike,
  clientX: number,
  clientY: number,
): CardDropZone {
  if (rect.width <= 0 || rect.height <= 0) return 'swap'
  const relX = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
  const relY = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height))
  const distLeft = relX
  const distRight = 1 - relX
  const distTop = relY
  const distBottom = 1 - relY
  const minX = Math.min(distLeft, distRight)
  const minY = Math.min(distTop, distBottom)
  if (minX >= CARD_EDGE_ZONE_RATIO && minY >= CARD_EDGE_ZONE_RATIO) {
    return 'swap'
  }
  if (minX < minY) {
    return distLeft <= distRight ? 'left' : 'right'
  }
  return distTop <= distBottom ? 'top' : 'bottom'
}

/** Pure root-edge cross-split hit test (Issue #290): active only when the
 * stage holds 3+ visible cards and the pointer lies within `16px` of the outer
 * perimeter of `.wb-stage-inner`. Corners partition cleanly by nearest edge. */
export function computeRootEdgeZone(
  stageRect: RectLike,
  clientX: number,
  clientY: number,
  stageCardCount: number,
): { kind: 'rootEdge'; side: DropSide } | null {
  if (stageCardCount < 3 || stageRect.width <= 0 || stageRect.height <= 0) return null
  const right = stageRect.left + stageRect.width
  const bottom = stageRect.top + stageRect.height
  if (clientX < stageRect.left || clientX > right || clientY < stageRect.top || clientY > bottom) {
    return null
  }
  const distLeft = clientX - stageRect.left
  const distRight = right - clientX
  const distTop = clientY - stageRect.top
  const distBottom = bottom - clientY
  const minX = Math.min(distLeft, distRight)
  const minY = Math.min(distTop, distBottom)
  if (minX > STAGE_ROOT_EDGE_PX && minY > STAGE_ROOT_EDGE_PX) return null
  const side: DropSide =
    minX < minY
      ? distLeft <= distRight
        ? 'left'
        : 'right'
      : distTop <= distBottom
        ? 'top'
        : 'bottom'
  return { kind: 'rootEdge', side }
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

function dockHintKey(target: StageDropTarget): Key {
  if (target.kind === 'swap') return 'card.dock.swap'
  if (target.kind === 'rootEdge') {
    if (target.side === 'left') return 'card.dock.rootLeft'
    if (target.side === 'right') return 'card.dock.rootRight'
    if (target.side === 'top') return 'card.dock.rootTop'
    return 'card.dock.rootBottom'
  }
  if (target.side === 'left') return 'card.dock.splitLeft'
  if (target.side === 'right') return 'card.dock.splitRight'
  if (target.side === 'top') return 'card.dock.splitTop'
  return 'card.dock.splitBottom'
}

function computeSplitPreviewRect(
  stageRect: RectLike,
  cardRect: RectLike,
  side: DropSide,
): RectLike {
  const inset = 6
  const gap = 2
  const relLeft = cardRect.left - stageRect.left
  const relTop = cardRect.top - stageRect.top
  const w = Math.max(0, cardRect.width)
  const h = Math.max(0, cardRect.height)
  if (side === 'left') {
    return {
      left: relLeft + inset,
      top: relTop + inset,
      width: Math.max(24, w * 0.5 - inset - gap),
      height: Math.max(24, h - inset * 2),
    }
  }
  if (side === 'right') {
    return {
      left: relLeft + w * 0.5 + gap,
      top: relTop + inset,
      width: Math.max(24, w * 0.5 - inset - gap),
      height: Math.max(24, h - inset * 2),
    }
  }
  if (side === 'top') {
    return {
      left: relLeft + inset,
      top: relTop + inset,
      width: Math.max(24, w - inset * 2),
      height: Math.max(24, h * 0.5 - inset - gap),
    }
  }
  return {
    left: relLeft + inset,
    top: relTop + h * 0.5 + gap,
    width: Math.max(24, w - inset * 2),
    height: Math.max(24, h * 0.5 - inset - gap),
  }
}

function computeRootEdgePreviewRect(stageRect: RectLike, side: DropSide): RectLike {
  const inset = 8
  const w = Math.max(0, stageRect.width)
  const h = Math.max(0, stageRect.height)
  const stripFrac = 0.34
  if (side === 'left') {
    return {
      left: inset,
      top: inset,
      width: Math.max(48, Math.round(w * stripFrac)),
      height: Math.max(48, h - inset * 2),
    }
  }
  if (side === 'right') {
    const sw = Math.max(48, Math.round(w * stripFrac))
    return {
      left: Math.max(inset, w - sw - inset),
      top: inset,
      width: sw,
      height: Math.max(48, h - inset * 2),
    }
  }
  if (side === 'top') {
    return {
      left: inset,
      top: inset,
      width: Math.max(48, w - inset * 2),
      height: Math.max(48, Math.round(h * stripFrac)),
    }
  }
  const sh = Math.max(48, Math.round(h * stripFrac))
  return {
    left: inset,
    top: Math.max(inset, h - sh - inset),
    width: Math.max(48, w - inset * 2),
    height: sh,
  }
}

function computeSwapPreviewRect(stageRect: RectLike, cardRect: RectLike): RectLike {
  const inset = 8
  return {
    left: cardRect.left - stageRect.left + inset,
    top: cardRect.top - stageRect.top + inset,
    width: Math.max(24, cardRect.width - inset * 2),
    height: Math.max(24, cardRect.height - inset * 2),
  }
}

/** Builds Scheme 3 frosted dashed card preview overlay DOM (zero innerHTML). */
function createDockPreviewElement(titlebarEl: HTMLElement): HTMLDivElement {
  const preview = document.createElement('div')
  preview.className = 'wb-card-dock-preview'
  preview.setAttribute('aria-hidden', 'true')
  preview.hidden = true

  // Split / rootEdge card mockup chrome: micro-titlebar + skeleton prose lines
  const cardShell = document.createElement('div')
  cardShell.className = 'wb-card-dock-preview-card'

  const head = document.createElement('div')
  head.className = 'wb-card-dock-preview-head'

  const iconEl = titlebarEl.querySelector('.wb-card-icon')
  if (iconEl) {
    head.appendChild(iconEl.cloneNode(true))
  }
  const titleEl = titlebarEl.querySelector('.wb-card-title')
  const title = document.createElement('span')
  title.className = 'wb-card-dock-preview-title'
  title.textContent = titleEl?.textContent ?? ''
  head.appendChild(title)

  const hint = document.createElement('span')
  hint.className = 'wb-card-dock-preview-hint'
  head.appendChild(hint)

  const body = document.createElement('div')
  body.className = 'wb-card-dock-preview-body'
  for (const kind of ['h', 'l1', 'l2', 'l3']) {
    const line = document.createElement('span')
    line.className = `wb-card-dock-skel wb-card-dock-skel-${kind}`
    body.appendChild(line)
  }

  cardShell.appendChild(head)
  cardShell.appendChild(body)
  preview.appendChild(cardShell)

  // Swap center pill
  const swapPill = document.createElement('div')
  swapPill.className = 'wb-card-dock-swap-pill'
  swapPill.textContent = t('card.dock.swap')
  preview.appendChild(swapPill)

  return preview
}

function resolveDropTarget(
  stageRoot: HTMLElement | null,
  sourceCardId: string,
  clientX: number,
  clientY: number,
): ResolvedDrop | null {
  if (!stageRoot) return null
  const stageRect = stageRoot.getBoundingClientRect()
  const cards = Array.from(
    stageRoot.querySelectorAll<HTMLElement>('.wb-leaf > .wb-card[data-card-id]'),
  ).filter((el) => !el.closest('.wb-focus-hidden'))

  // 1. When 3+ cards are on stage, the outer 16px perimeter of the whole stage
  //    docks across existing splits as a full-span root edge.
  const rootEdge = computeRootEdgeZone(stageRect, clientX, clientY, cards.length)
  if (rootEdge) {
    return {
      target: rootEdge,
      key: `rootEdge:${rootEdge.side}`,
      targetEl: null,
      previewRect: computeRootEdgePreviewRect(stageRect, rootEdge.side),
    }
  }

  // 2. Otherwise hit-test individual non-source cards with 5-zone partition.
  for (const el of cards) {
    const id = el.dataset.cardId
    if (!id || id === sourceCardId) continue
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    if (
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    ) {
      const zone = computeCardDropZone(rect, clientX, clientY)
      if (zone === 'swap') {
        return {
          target: { kind: 'swap', targetCardId: id },
          key: `swap:${id}`,
          targetEl: el,
          previewRect: computeSwapPreviewRect(stageRect, rect),
        }
      }
      return {
        target: { kind: 'split', targetCardId: id, side: zone },
        key: `split:${id}:${zone}`,
        targetEl: null,
        previewRect: computeSplitPreviewRect(stageRect, rect, zone),
      }
    }
  }
  return null
}

export function createStageCardDragController(opts: StageCardDragOptions): StageCardDragController {
  let state: PendingDrag | null = null
  let unregisterKey: (() => void) | null = null

  const clearDrop = (drag: PendingDrag) => {
    if (drag.drop?.targetEl) {
      drag.drop.targetEl.classList.remove('wb-card-drop-target')
    }
    drag.drop = null
    if (drag.previewEl) {
      drag.previewEl.hidden = true
      drag.previewEl.removeAttribute('data-dock-kind')
      drag.previewEl.removeAttribute('data-dock-side')
      drag.previewEl.removeAttribute('data-dock-target')
    }
  }

  const applyDrop = (drag: PendingDrag, next: ResolvedDrop | null) => {
    if (!next) {
      if (drag.drop) clearDrop(drag)
      return
    }
    if (drag.drop && drag.drop.key === next.key) return
    if (drag.drop?.targetEl && drag.drop.targetEl !== next.targetEl) {
      drag.drop.targetEl.classList.remove('wb-card-drop-target')
    }
    drag.drop = next
    if (next.targetEl) {
      next.targetEl.classList.add('wb-card-drop-target')
    }
    const preview = drag.previewEl
    if (!preview) return
    const { target, previewRect } = next
    preview.hidden = false
    preview.dataset.dockKind = target.kind
    if (target.kind === 'swap') {
      preview.removeAttribute('data-dock-side')
      preview.dataset.dockTarget = target.targetCardId
      const pill = preview.querySelector<HTMLElement>('.wb-card-dock-swap-pill')
      if (pill) pill.textContent = t('card.dock.swap')
    } else {
      preview.dataset.dockSide = target.side
      if (target.kind === 'split') {
        preview.dataset.dockTarget = target.targetCardId
      } else {
        preview.removeAttribute('data-dock-target')
      }
      const hint = preview.querySelector<HTMLElement>('.wb-card-dock-preview-hint')
      if (hint) hint.textContent = t(dockHintKey(target))
    }
    preview.style.left = `${Math.round(previewRect.left)}px`
    preview.style.top = `${Math.round(previewRect.top)}px`
    preview.style.width = `${Math.round(previewRect.width)}px`
    preview.style.height = `${Math.round(previewRect.height)}px`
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
    clearDrop(drag)
    if (drag.sourceEl) {
      drag.sourceEl.classList.remove('wb-card-drag-source')
      drag.sourceEl = null
    }
    if (drag.ghostEl) {
      drag.ghostEl.remove()
      drag.ghostEl = null
    }
    if (drag.previewEl) {
      drag.previewEl.remove()
      drag.previewEl = null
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

    if (stageRoot) {
      const preview = createDockPreviewElement(drag.titlebarEl)
      drag.previewEl = preview
      stageRoot.appendChild(preview)
    }

    unregisterKey = registerKeyInterceptor((ev) => {
      if (ev.key === 'Escape') {
        cleanup()
        return true
      }
      return false
    })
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
    const next = resolveDropTarget(opts.getStageRoot(), drag.sourceCardId, ev.clientX, ev.clientY)
    applyDrop(drag, next)
  }

  const onPointerUp = (ev: PointerEvent) => {
    const drag = state
    if (!drag || ev.pointerId !== drag.pointerId) return
    const wasActive = drag.active
    let resolvedTarget: StageDropTarget | null = drag.drop?.target ?? null
    if (wasActive) {
      // Re-evaluate at the exact release coordinates in case the final move
      // and pointerup landed on different coordinates.
      const hit = resolveDropTarget(opts.getStageRoot(), drag.sourceCardId, ev.clientX, ev.clientY)
      resolvedTarget = hit?.target ?? null
    }
    const sourceId = drag.sourceCardId
    cleanup()
    if (!wasActive || !resolvedTarget || !opts.canDrag()) return
    if (opts.onDock) {
      opts.onDock(sourceId, resolvedTarget)
    } else if (resolvedTarget.kind === 'swap' && opts.onSwap) {
      opts.onSwap(sourceId, resolvedTarget.targetCardId)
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
        previewEl: null,
        sourceEl: null,
        drop: null,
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
