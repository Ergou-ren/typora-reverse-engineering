// Pure sidebar drag-resize & auto-collapse/expand state helpers (Issues #138 & #325).
// Kept pure and DOM-free so boundary rules (including dual-sidebar stage
// protection) are exhaustively unit-tested and shared between Sidebar.tsx and
// session/model.ts.

export const SIDEBAR_DEFAULT_WIDTH = 256
export const SIDEBAR_MIN_WIDTH = 160
export const SIDEBAR_COLLAPSE_THRESHOLD = 100
export const SIDEBAR_MAX_WIDTH = 480
export const STAGE_MIN_WIDTH = 360
export const SIDEBAR_KEY_STEP = 16
export const ICON_RAIL_WIDTH = 44

/** Effective upper bound for one expanded sidebar given the viewport and any
 * horizontal space already occupied by the opposite sidebar (drawer + rail).
 * Respects SIDEBAR_MAX_WIDTH, 45% of viewport width, and STAGE_MIN_WIDTH. */
export function maxSidebarWidth(viewportWidth?: number, otherSidebarOccupied = 0): number {
  if (typeof viewportWidth !== 'number' || !Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return SIDEBAR_MAX_WIDTH
  }
  const extra =
    typeof otherSidebarOccupied === 'number' &&
    Number.isFinite(otherSidebarOccupied) &&
    otherSidebarOccupied > 0
      ? otherSidebarOccupied
      : 0
  const byRatio = Math.floor(viewportWidth * 0.45)
  const byStage = Math.floor(viewportWidth - ICON_RAIL_WIDTH - extra - STAGE_MIN_WIDTH)
  return Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, byRatio, byStage))
}

/** Clamps a candidate sidebar width into [SIDEBAR_MIN_WIDTH, maxSidebarWidth].
 * Non-finite inputs safely fall back to SIDEBAR_DEFAULT_WIDTH (clamped). */
export function clampSidebarWidth(
  width: number,
  viewportWidth?: number,
  otherSidebarOccupied = 0,
): number {
  const max = maxSidebarWidth(viewportWidth, otherSidebarOccupied)
  const candidate =
    typeof width === 'number' && Number.isFinite(width) ? width : SIDEBAR_DEFAULT_WIDTH
  return Math.round(Math.min(max, Math.max(SIDEBAR_MIN_WIDTH, candidate)))
}

/** Resolves a live pointer drag offset under the 100px collapse/expand
 * threshold (Option A):
 * - rawWidth < 100 -> collapsed (`open: false`, `width: null` so caller keeps
 *   the pre-collapse expanded width intact for ⌘\ / icon-rail restore).
 * - rawWidth >= 100 -> expanded (`open: true`, width clamped to >= 160px). */
export function resolveSidebarDrag(
  rawWidth: number,
  viewportWidth?: number,
  otherSidebarOccupied = 0,
): { open: boolean; width: number | null } {
  if (typeof rawWidth !== 'number' || !Number.isFinite(rawWidth)) {
    return {
      open: true,
      width: clampSidebarWidth(SIDEBAR_DEFAULT_WIDTH, viewportWidth, otherSidebarOccupied),
    }
  }
  if (rawWidth < SIDEBAR_COLLAPSE_THRESHOLD) {
    return { open: false, width: null }
  }
  return { open: true, width: clampSidebarWidth(rawWidth, viewportWidth, otherSidebarOccupied) }
}

export interface DualSidebarClampOptions {
  viewportWidth: number
  leftOpen: boolean
  rightOpen: boolean
  rightRailVisible: boolean
}

/**
 * Jointly clamps left & right expanded sidebar widths when the viewport resizes
 * so the main stage always retains at least `STAGE_MIN_WIDTH` whenever both
 * drawers are open simultaneously (Issue #325).
 */
export function clampDualSidebarWidths(
  leftWidth: number,
  rightWidth: number,
  opts: DualSidebarClampOptions,
): { leftWidth: number; rightWidth: number } {
  const { viewportWidth, leftOpen, rightOpen, rightRailVisible } = opts
  const rightRailW = rightRailVisible ? ICON_RAIL_WIDTH : 0
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return {
      leftWidth: clampSidebarWidth(leftWidth),
      rightWidth: clampSidebarWidth(rightWidth),
    }
  }
  if (leftOpen && rightOpen && rightRailVisible) {
    const budget = Math.max(
      SIDEBAR_MIN_WIDTH * 2,
      Math.floor(viewportWidth - ICON_RAIL_WIDTH - rightRailW - STAGE_MIN_WIDTH),
    )
    let lw = clampSidebarWidth(leftWidth, viewportWidth, rightRailW)
    let rw = clampSidebarWidth(rightWidth, viewportWidth, ICON_RAIL_WIDTH)
    if (lw + rw > budget) {
      const excess = lw + rw - budget
      const leftFlex = Math.max(0, lw - SIDEBAR_MIN_WIDTH)
      const rightFlex = Math.max(0, rw - SIDEBAR_MIN_WIDTH)
      const totalFlex = leftFlex + rightFlex
      if (totalFlex > 0) {
        const trimLeft = Math.min(leftFlex, Math.round((excess * leftFlex) / totalFlex))
        const trimRight = Math.min(rightFlex, excess - trimLeft)
        lw -= trimLeft
        rw -= trimRight
        const remaining = lw + rw - budget
        if (remaining > 0) {
          const extraLeft = Math.min(Math.max(0, lw - SIDEBAR_MIN_WIDTH), remaining)
          lw -= extraLeft
          rw -= Math.min(Math.max(0, rw - SIDEBAR_MIN_WIDTH), remaining - extraLeft)
        }
      }
    }
    return { leftWidth: lw, rightWidth: rw }
  }
  return {
    leftWidth: clampSidebarWidth(leftWidth, viewportWidth, rightRailW),
    rightWidth: clampSidebarWidth(rightWidth, viewportWidth, ICON_RAIL_WIDTH),
  }
}
