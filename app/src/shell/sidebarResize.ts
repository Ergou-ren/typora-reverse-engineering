// Pure sidebar drag-resize & auto-collapse/expand state helpers (Issue #138).
// Kept pure and DOM-free so boundary rules are exhaustively unit-tested and
// shared between Sidebar.tsx and session/model.ts.

export const SIDEBAR_DEFAULT_WIDTH = 256
export const SIDEBAR_MIN_WIDTH = 160
export const SIDEBAR_COLLAPSE_THRESHOLD = 100
export const SIDEBAR_MAX_WIDTH = 480
export const STAGE_MIN_WIDTH = 360
export const SIDEBAR_KEY_STEP = 16

const ICON_RAIL_WIDTH = 44

/** Effective upper bound for the expanded sidebar width given the viewport.
 * Respects SIDEBAR_MAX_WIDTH, 45% of viewport width, and STAGE_MIN_WIDTH. */
export function maxSidebarWidth(viewportWidth?: number): number {
  if (typeof viewportWidth !== 'number' || !Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return SIDEBAR_MAX_WIDTH
  }
  const byRatio = Math.floor(viewportWidth * 0.45)
  const byStage = Math.floor(viewportWidth - ICON_RAIL_WIDTH - STAGE_MIN_WIDTH)
  return Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, byRatio, byStage))
}

/** Clamps a candidate sidebar width into [SIDEBAR_MIN_WIDTH, maxSidebarWidth].
 * Non-finite inputs safely fall back to SIDEBAR_DEFAULT_WIDTH (clamped). */
export function clampSidebarWidth(width: number, viewportWidth?: number): number {
  const max = maxSidebarWidth(viewportWidth)
  const candidate =
    typeof width === 'number' && Number.isFinite(width) ? width : SIDEBAR_DEFAULT_WIDTH
  return Math.round(Math.min(max, Math.max(SIDEBAR_MIN_WIDTH, candidate)))
}

/** Resolves a live pointer drag offset (rawWidth = pointerX - iconRailRight)
 * under the 100px collapse/expand threshold (Option A):
 * - rawWidth < 100 -> collapsed (`open: false`, `width: null` so caller keeps
 *   the pre-collapse expanded width intact for ⌘\ / icon-rail restore).
 * - rawWidth >= 100 -> expanded (`open: true`, width clamped to >= 160px). */
export function resolveSidebarDrag(
  rawWidth: number,
  viewportWidth?: number,
): { open: boolean; width: number | null } {
  if (typeof rawWidth !== 'number' || !Number.isFinite(rawWidth)) {
    return { open: true, width: clampSidebarWidth(SIDEBAR_DEFAULT_WIDTH, viewportWidth) }
  }
  if (rawWidth < SIDEBAR_COLLAPSE_THRESHOLD) {
    return { open: false, width: null }
  }
  return { open: true, width: clampSidebarWidth(rawWidth, viewportWidth) }
}
