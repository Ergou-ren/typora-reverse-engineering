// Pure left icon rail order model & safe localStorage fallback (Issue #322).
// Pure functions — zero DOM/React dependencies in core order math so every
// normalization, reorder, and drop-slot edge case is unit-tested cleanly.

export const DEFAULT_RAIL_ORDER = ['home', 'search', 'sessions', 'git', 'codex'] as const

export type RailPanelId = (typeof DEFAULT_RAIL_ORDER)[number]
export type SidebarPanelId = RailPanelId

export const RAIL_ORDER_STORAGE_KEY = 'pica.sidebar.railOrder'
export const RAIL_DRAG_THRESHOLD_PX = 6

const VALID_RAIL_IDS = new Set<string>(DEFAULT_RAIL_ORDER)

export function isRailPanelId(value: unknown): value is RailPanelId {
  return typeof value === 'string' && VALID_RAIL_IDS.has(value)
}

/**
 * Validates any stored/untrusted rail order input:
 * - Filters out non-strings and unknown panel IDs;
 * - Deduplicates preserving first occurrence;
 * - Appends any missing canonical IDs from `DEFAULT_RAIL_ORDER` in default order
 *   (forward-compatible whenever new rail panels are added).
 */
export function normalizeRailOrder(input: unknown): RailPanelId[] {
  const out: RailPanelId[] = []
  const seen = new Set<RailPanelId>()
  if (Array.isArray(input)) {
    for (const item of input) {
      if (isRailPanelId(item) && !seen.has(item)) {
        seen.add(item)
        out.push(item)
      }
    }
  }
  for (const id of DEFAULT_RAIL_ORDER) {
    if (!seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  return out
}

export function railOrdersEqual(a: readonly RailPanelId[], b: readonly RailPanelId[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

/**
 * Immutably moves `fromId` to `toIndex` within `order`.
 * Out-of-bounds indices are safely clamped to `[0, order.length - 1]`.
 * Unknown `fromId`, non-finite `toIndex`, or same-index moves return the
 * original array reference unchanged (no-op).
 */
export function reorderRailItems(
  order: readonly RailPanelId[],
  fromId: RailPanelId,
  toIndex: number,
): RailPanelId[] {
  const fromIndex = order.indexOf(fromId)
  if (fromIndex === -1 || !Number.isFinite(toIndex) || order.length <= 1) {
    return order as RailPanelId[]
  }
  const clamped = Math.max(0, Math.min(order.length - 1, Math.trunc(toIndex)))
  if (clamped === fromIndex) {
    return order as RailPanelId[]
  }
  const next = [...order]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(clamped, 0, moved)
  return next
}

export interface RailItemRect {
  id: RailPanelId
  top: number
  height: number
}

export interface RailDropSlot {
  /** Final destination index to pass to `reorderRailItems`. */
  insertIndex: number
  /** Neighbor button that displays the horizontal C1 drop indicator line. */
  targetId: RailPanelId
  /** Indicator edge relative to `targetId`. */
  position: 'before' | 'after'
}

/**
 * Resolves the active drop slot from the vertical pointer coordinate `clientY`
 * against the ordered rail button rectangles. Returns `null` when hovering the
 * dragged button's own slot (no-op).
 */
export function computeRailDropSlot(
  itemRects: readonly RailItemRect[],
  draggedId: RailPanelId,
  clientY: number,
): RailDropSlot | null {
  const fromIndex = itemRects.findIndex((r) => r.id === draggedId)
  if (fromIndex === -1 || itemRects.length <= 1 || !Number.isFinite(clientY)) {
    return null
  }
  let rawSlot = 0
  for (let i = 0; i < itemRects.length; i++) {
    const midY = itemRects[i].top + itemRects[i].height / 2
    if (clientY >= midY) {
      rawSlot = i + 1
    } else {
      break
    }
  }
  // Dropping immediately before or after the dragged item's own slot is a no-op.
  if (rawSlot === fromIndex || rawSlot === fromIndex + 1) {
    return null
  }
  if (rawSlot < fromIndex) {
    return {
      insertIndex: rawSlot,
      targetId: itemRects[rawSlot].id,
      position: 'before',
    }
  }
  return {
    insertIndex: rawSlot - 1,
    targetId: itemRects[rawSlot - 1].id,
    position: 'after',
  }
}

function safeLocalStorage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null
    const ls = window.localStorage
    if (!ls || typeof ls.getItem !== 'function' || typeof ls.setItem !== 'function') return null
    return ls
  } catch {
    return null
  }
}

/** Reads persisted rail order from `localStorage`, always returning a normalized array. */
export function readStoredRailOrder(): RailPanelId[] {
  const ls = safeLocalStorage()
  if (!ls) return [...DEFAULT_RAIL_ORDER]
  try {
    const raw = ls.getItem(RAIL_ORDER_STORAGE_KEY)
    if (!raw) return [...DEFAULT_RAIL_ORDER]
    return normalizeRailOrder(JSON.parse(raw))
  } catch {
    return [...DEFAULT_RAIL_ORDER]
  }
}

/** Writes normalized rail order to `localStorage` (best-effort, never throws). */
export function writeStoredRailOrder(order: readonly RailPanelId[]): void {
  const ls = safeLocalStorage()
  if (!ls) return
  try {
    ls.setItem(RAIL_ORDER_STORAGE_KEY, JSON.stringify(normalizeRailOrder(order)))
  } catch {
    /* ignore restricted storage / quota errors */
  }
}
