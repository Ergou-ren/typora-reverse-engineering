// Pure dual-sidebar icon rail order model & safe localStorage fallback
// (Issues #322 & #325). Pure functions — zero DOM/React dependencies in core
// order & docking math so every normalization, cross-side move, reorder, and
// hit-test edge case is unit-tested cleanly.

export const DEFAULT_RAIL_ORDER = ['home', 'search', 'sessions', 'git', 'agent'] as const

export type RailPanelId = (typeof DEFAULT_RAIL_ORDER)[number]
export type SidebarPanelId = RailPanelId
export type SidebarSide = 'left' | 'right'
export type AgentEngineId = 'antigravity' | 'codex'

export interface DualRailOrder {
  left: RailPanelId[]
  right: RailPanelId[]
}

export const RAIL_ORDER_STORAGE_KEY = 'pica.sidebar.railOrder'
export const RIGHT_RAIL_ORDER_STORAGE_KEY = 'pica.sidebar.rightRailOrder'
export const AGENT_ENGINE_STORAGE_KEY = 'pica.sidebar.activeAgentEngine'
export const RAIL_DRAG_THRESHOLD_PX = 6

const VALID_RAIL_IDS = new Set<string>(DEFAULT_RAIL_ORDER)

export function isRailPanelId(value: unknown): value is RailPanelId {
  return typeof value === 'string' && VALID_RAIL_IDS.has(value)
}

export function isAgentEngineId(value: unknown): value is AgentEngineId {
  return value === 'antigravity' || value === 'codex'
}

/**
 * Extracts a legacy Agent engine ID (`'antigravity' | 'codex'`) from a stored
 * rail or panel entry before the unified `'agent'` entry migration (Issue #352).
 */
export function extractLegacyAgentEngine(value: unknown): AgentEngineId | null {
  return isAgentEngineId(value) ? value : null
}

/**
 * Maps any current or legacy (`'codex' | 'antigravity'`) rail panel ID to a
 * canonical `RailPanelId`, or `null` if unknown.
 */
export function mapLegacyRailPanelId(value: unknown): RailPanelId | null {
  if (isRailPanelId(value)) return value
  if (value === 'codex' || value === 'antigravity') return 'agent'
  return null
}

/**
 * Validates any stored/untrusted single-rail order input:
 * - Maps legacy `'codex'` / `'antigravity'` entries to `'agent'`;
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
      const mapped = mapLegacyRailPanelId(item)
      if (mapped && !seen.has(mapped)) {
        seen.add(mapped)
        out.push(mapped)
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

/**
 * Normalizes a dual-sidebar (`left` + `right`) layout:
 * - Maps legacy `'codex'` / `'antigravity'` entries to `'agent'`;
 * - Preserves right-docked legacy Agent placement (when `rightInput` had a legacy
 *   `'codex'` / `'antigravity'` and `leftInput` does not already explicitly contain `'agent'`,
 *   `'agent'` stays docked on the right in its original slot);
 * - Filters out non-strings and unknown panel IDs on both sides;
 * - Strictly deduplicates across BOTH sides (`left ∩ right = ∅`);
 * - Appends any missing canonical panel IDs from `DEFAULT_RAIL_ORDER` to `left`
 *   in canonical order (100% backward-compatible with legacy single-rail inputs
 *   where `rightInput` is `undefined`).
 */
export function normalizeDualRailOrder(
  leftInput: unknown,
  rightInput: unknown = [],
): DualRailOrder {
  const left: RailPanelId[] = []
  const right: RailPanelId[] = []
  const seen = new Set<RailPanelId>()

  const leftHasExplicitAgent = Array.isArray(leftInput) && leftInput.includes('agent')
  const rightHasLegacyAgent =
    Array.isArray(rightInput) &&
    rightInput.some((item) => item === 'codex' || item === 'antigravity')
  const deferLegacyAgentToRight = rightHasLegacyAgent && !leftHasExplicitAgent

  if (Array.isArray(leftInput)) {
    for (const item of leftInput) {
      if (deferLegacyAgentToRight && (item === 'codex' || item === 'antigravity')) {
        continue
      }
      const mapped = mapLegacyRailPanelId(item)
      if (mapped && !seen.has(mapped)) {
        seen.add(mapped)
        left.push(mapped)
      }
    }
  }
  if (Array.isArray(rightInput)) {
    for (const item of rightInput) {
      const mapped = mapLegacyRailPanelId(item)
      if (mapped && !seen.has(mapped)) {
        seen.add(mapped)
        right.push(mapped)
      }
    }
  }
  for (const id of DEFAULT_RAIL_ORDER) {
    if (!seen.has(id)) {
      seen.add(id)
      left.push(id)
    }
  }
  return { left, right }
}

export function railOrdersEqual(a: readonly RailPanelId[], b: readonly RailPanelId[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export function dualRailOrdersEqual(a: DualRailOrder, b: DualRailOrder): boolean {
  return railOrdersEqual(a.left, b.left) && railOrdersEqual(a.right, b.right)
}

/** Resolves which sidebar currently hosts `panelId` (`'left'` fallback). */
export function resolvePanelSide(layout: DualRailOrder, panelId: RailPanelId): SidebarSide {
  return layout.right.includes(panelId) ? 'right' : 'left'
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

/**
 * Immutably moves `panelId` either within its current side or across sides
 * (`left <-> right`) to `targetIndex` (appending when omitted).
 * Guarantees a valid, duplicate-free `DualRailOrder` and returns the original
 * `layout` reference on no-op or invalid panel ID.
 */
export function moveRailPanel(
  layout: DualRailOrder,
  panelId: RailPanelId,
  targetSide: SidebarSide,
  targetIndex?: number,
): DualRailOrder {
  if (!isRailPanelId(panelId)) return layout
  const inLeft = layout.left.includes(panelId)
  const inRight = layout.right.includes(panelId)
  if (!inLeft && !inRight) return layout

  const sourceSide: SidebarSide = inRight ? 'right' : 'left'
  if (sourceSide === targetSide) {
    const list = targetSide === 'left' ? layout.left : layout.right
    const destIdx =
      targetIndex === undefined || !Number.isFinite(targetIndex)
        ? list.length - 1
        : Math.trunc(targetIndex)
    const reordered = reorderRailItems(list, panelId, destIdx)
    if (reordered === list) return layout
    return targetSide === 'left'
      ? { left: reordered, right: [...layout.right] }
      : { left: [...layout.left], right: reordered }
  }

  const nextLeft = layout.left.filter((id) => id !== panelId)
  const nextRight = layout.right.filter((id) => id !== panelId)
  const dest = targetSide === 'left' ? nextLeft : nextRight
  const rawIdx =
    targetIndex === undefined || !Number.isFinite(targetIndex)
      ? dest.length
      : Math.trunc(targetIndex)
  const clamped = Math.max(0, Math.min(dest.length, rawIdx))
  dest.splice(clamped, 0, panelId)
  return { left: nextLeft, right: nextRight }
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

export type RailDragTarget =
  | {
      kind: 'reorder'
      side: SidebarSide
      insertIndex: number
      targetId: RailPanelId
      position: 'before' | 'after'
    }
  | {
      kind: 'dock'
      side: SidebarSide
      insertIndex: number
      /** Optional exact neighbor slot when hovering directly over the opposite icon rail. */
      targetId: RailPanelId | null
      position: 'before' | 'after' | null
    }

/**
 * Resolves the active drop slot from the vertical pointer coordinate `clientY`
 * against the ordered rail button rectangles on the same side. Returns `null`
 * when hovering the dragged button's own slot (no-op).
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

/**
 * Computes insertion index & visual indicator when docking an icon from the
 * opposite side into `destRects`. Appends at the end when `destRects` is empty.
 */
function computeCrossSideDockSlot(
  destRects: readonly RailItemRect[],
  clientY: number,
): { insertIndex: number; targetId: RailPanelId | null; position: 'before' | 'after' | null } {
  if (destRects.length === 0 || !Number.isFinite(clientY)) {
    return { insertIndex: destRects.length, targetId: null, position: null }
  }
  let rawSlot = 0
  for (let i = 0; i < destRects.length; i++) {
    const midY = destRects[i].top + destRects[i].height / 2
    if (clientY >= midY) {
      rawSlot = i + 1
    } else {
      break
    }
  }
  if (rawSlot < destRects.length) {
    return {
      insertIndex: rawSlot,
      targetId: destRects[rawSlot].id,
      position: 'before',
    }
  }
  return {
    insertIndex: destRects.length,
    targetId: destRects[destRects.length - 1].id,
    position: 'after',
  }
}

export interface RailDragHitTestInput {
  bodyRect: { left: number; right: number; width: number }
  sourceSide: SidebarSide
  draggedId: RailPanelId
  clientX: number
  clientY: number
  leftRects: readonly RailItemRect[]
  rightRects: readonly RailItemRect[]
}

/**
 * Pure unified hit-test for both same-side vertical icon rail reordering and
 * cross-side (`left <-> right`) docking across `.wb-body` (Issue #325).
 * Same-side reordering is restricted to a horizontal corridor near the source
 * rail so dragging across the middle of the stage stays neutral (`null`).
 */
export function resolveRailDragTarget(input: RailDragHitTestInput): RailDragTarget | null {
  const { bodyRect, sourceSide, draggedId, clientX, clientY, leftRects, rightRects } = input
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY) || bodyRect.width <= 0) {
    return null
  }
  const dockZoneW = Math.min(280, Math.max(140, bodyRect.width * 0.28))
  const reorderZoneW = Math.min(96, Math.max(64, bodyRect.width * 0.12))

  if (sourceSide === 'left') {
    if (clientX >= bodyRect.right - dockZoneW) {
      const slot = computeCrossSideDockSlot(rightRects, clientY)
      return {
        kind: 'dock',
        side: 'right',
        insertIndex: slot.insertIndex,
        targetId: slot.targetId,
        position: slot.position,
      }
    }
    if (clientX > bodyRect.left + reorderZoneW) {
      return null
    }
    const sameSide = computeRailDropSlot(leftRects, draggedId, clientY)
    if (!sameSide) return null
    return { kind: 'reorder', side: 'left', ...sameSide }
  }

  // sourceSide === 'right'
  if (clientX <= bodyRect.left + dockZoneW) {
    const slot = computeCrossSideDockSlot(leftRects, clientY)
    return {
      kind: 'dock',
      side: 'left',
      insertIndex: slot.insertIndex,
      targetId: slot.targetId,
      position: slot.position,
    }
  }
  if (clientX < bodyRect.right - reorderZoneW) {
    return null
  }
  const sameSide = computeRailDropSlot(rightRects, draggedId, clientY)
  if (!sameSide) return null
  return { kind: 'reorder', side: 'right', ...sameSide }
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

/** Reads persisted single/left rail order from `localStorage` (legacy helper). */
export function readStoredRailOrder(): RailPanelId[] {
  return readStoredDualRailOrder().left
}

/** Writes normalized single-rail order to `localStorage` (legacy helper). */
export function writeStoredRailOrder(order: readonly RailPanelId[]): void {
  writeStoredDualRailOrder({ left: normalizeRailOrder(order), right: [] })
}

/** Reads persisted dual-sidebar rail order from `localStorage` (100% backward compatible). */
export function readStoredDualRailOrder(): DualRailOrder {
  const ls = safeLocalStorage()
  if (!ls) return { left: [...DEFAULT_RAIL_ORDER], right: [] }
  let leftRaw: unknown = undefined
  let rightRaw: unknown = undefined
  try {
    const l = ls.getItem(RAIL_ORDER_STORAGE_KEY)
    if (l) leftRaw = JSON.parse(l)
  } catch {
    leftRaw = undefined
  }
  try {
    const r = ls.getItem(RIGHT_RAIL_ORDER_STORAGE_KEY)
    if (r) rightRaw = JSON.parse(r)
  } catch {
    rightRaw = undefined
  }
  return normalizeDualRailOrder(leftRaw, rightRaw)
}

/** Writes normalized dual-sidebar rail orders to `localStorage` (best-effort, never throws). */
export function writeStoredDualRailOrder(order: DualRailOrder): void {
  const ls = safeLocalStorage()
  if (!ls) return
  const normalized = normalizeDualRailOrder(order.left, order.right)
  try {
    ls.setItem(RAIL_ORDER_STORAGE_KEY, JSON.stringify(normalized.left))
    ls.setItem(RIGHT_RAIL_ORDER_STORAGE_KEY, JSON.stringify(normalized.right))
  } catch {
    /* ignore restricted storage / quota errors */
  }
}

/** Reads persisted active Agent engine from `localStorage`, defaulting to `'antigravity'`. */
export function readStoredAgentEngine(): AgentEngineId {
  const ls = safeLocalStorage()
  if (!ls) return 'antigravity'
  try {
    const raw = ls.getItem(AGENT_ENGINE_STORAGE_KEY)
    if (isAgentEngineId(raw)) return raw
  } catch {
    /* ignore storage errors */
  }
  return 'antigravity'
}

/** Writes active Agent engine to `localStorage` (best-effort, never throws). */
export function writeStoredAgentEngine(engine: AgentEngineId): void {
  if (!isAgentEngineId(engine)) return
  const ls = safeLocalStorage()
  if (!ls) return
  try {
    ls.setItem(AGENT_ENGINE_STORAGE_KEY, engine)
  } catch {
    /* ignore restricted storage / quota errors */
  }
}
