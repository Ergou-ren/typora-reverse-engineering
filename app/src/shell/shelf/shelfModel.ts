// Shelf model (§5): pure, UI-free. The shelf is an ordered list of stashed
// card ids — index 0 is the FRONT (most recently collapsed). Positions are
// stable across swaps: a swapped-in card's slot is taken by the card that
// was swapped out.

export type ShelfState = string[]

/** Collapse puts the card at the front of the shelf. */
export function collapse(shelf: ShelfState, cardId: string): ShelfState {
  return [cardId, ...shelf.filter((id) => id !== cardId)]
}

/** Swap: the stage card takes the thumbnail's slot — shelf length and the
 * positions of all other cards are unchanged. */
export function swap(shelf: ShelfState, shelfCardId: string, stageCardId: string): ShelfState {
  const idx = shelf.indexOf(shelfCardId)
  if (idx < 0) return shelf
  const next = [...shelf]
  next[idx] = stageCardId
  return next
}

export function remove(shelf: ShelfState, cardId: string): ShelfState {
  return shelf.filter((id) => id !== cardId)
}

/**
 * Immutably reorders a card inside the shelf from `fromIdx` to `toIdx` (Issue #326).
 * Out-of-bounds `toIdx` is safely clamped to `[0, shelf.length - 1]`.
 * Invalid indices, non-finite inputs, single-item shelves, or no-op moves
 * return the original array reference unchanged.
 */
export function reorder(shelf: ShelfState, fromIdx: number, toIdx: number): ShelfState {
  if (shelf.length <= 1 || !Number.isFinite(fromIdx) || !Number.isFinite(toIdx)) {
    return shelf
  }
  const from = Math.trunc(fromIdx)
  if (from < 0 || from >= shelf.length) return shelf
  const to = Math.max(0, Math.min(shelf.length - 1, Math.trunc(toIdx)))
  if (from === to) return shelf
  const next = [...shelf]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return next
}

/** Overlap in px between adjacent thumbnails (§5.1): default 22px overlap
 * (each exposes 22px of its 44px height); grows up to 38px when the stack
 * would overflow the stage height. Never scrolls. */
export function overlapFor(count: number, stageHeight: number, thumbHeight = 44): number {
  if (count <= 1) return 22
  const fits = (overlap: number) => thumbHeight + (count - 1) * (thumbHeight - overlap)
  if (fits(22) <= stageHeight) return 22
  // solve thumbHeight + (n-1)*(thumbHeight - o) = stageHeight for o
  const o = thumbHeight - (stageHeight - thumbHeight) / (count - 1)
  return Math.min(38, Math.max(22, Math.round(o)))
}

/** Vertical center positions of thumbnails in a stack starting at y=0. */
export function thumbCenters(count: number, overlap: number, thumbHeight = 44): number[] {
  const step = thumbHeight - overlap
  return Array.from({ length: count }, (_, i) => i * step + thumbHeight / 2)
}

/** Snapshot crop math (§5.3): thumbnails scale by width, never stretch;
 * excess height is cropped. Returns the source rect (in snapshot px) that
 * the thumbnail should show. */
export function cropForThumb(
  snapW: number,
  snapH: number,
  thumbW: number,
  thumbH: number,
): { sx: number; sy: number; sw: number; sh: number; scale: number } {
  const scale = thumbW / snapW
  const visibleSrcH = Math.min(snapH, thumbH / scale)
  return { sx: 0, sy: 0, sw: snapW, sh: visibleSrcH, scale }
}

/** Dock magnify (§5.6): selected scales 1.32 and flattens; the two
 * neighbours scale 1.08 with tilt -12°; thumbnails below the selected one
 * shift down by overlap+8 so the selected is fully exposed. Pure geometry:
 * returns per-index transforms. */
export interface ThumbTransform {
  scale: number
  tiltDeg: number
  shiftY: number
  shiftX: number
}

export function dockMagnifyTransforms(
  count: number,
  selected: number | null,
  overlap: number,
): ThumbTransform[] {
  const base: ThumbTransform = { scale: 1, tiltDeg: -24, shiftY: 0, shiftX: 0 }
  if (selected === null || selected < 0 || selected >= count) {
    return Array.from({ length: count }, () => ({ ...base }))
  }
  return Array.from({ length: count }, (_, i) => {
    if (i === selected) {
      return { scale: 1.32, tiltDeg: 0, shiftY: 0, shiftX: 0 }
    }
    const near = Math.abs(i - selected) === 1
    const belowSelected = i > selected
    return {
      scale: near ? 1.08 : 1,
      tiltDeg: near ? -12 : -24,
      shiftY: belowSelected ? overlap + 8 : 0,
      shiftX: 0,
    }
  })
}

/** Fan out (§5.6): when the pointer enters the shelf the whole stack
 * spreads vertically from its center; tilt eases to -10°, spread keeps at
 * least 4px overlap between neighbours and never exceeds the stage height.
 * The selected thumbnail scales 1.24 and shifts 4px left. */
export function fanTransforms(
  count: number,
  selected: number | null,
  stageHeight: number,
  thumbHeight = 44,
): ThumbTransform[] {
  const base: ThumbTransform = { scale: 1, tiltDeg: -10, shiftY: 0, shiftX: 0 }
  const out = Array.from({ length: count }, () => ({ ...base }))
  if (count <= 1) {
    if (selected === 0) out[0] = { scale: 1.24, tiltDeg: -10, shiftY: 0, shiftX: -4 }
    return out
  }
  // spread step: default spacing is thumbHeight - overlap; fanning expands
  // towards (but never beyond) zero overlap, capped so the stack fits.
  const maxStep = Math.min(thumbHeight - 4, (stageHeight - thumbHeight) / (count - 1))
  const defaultStep = thumbHeight - 22 // matches the default 22px overlap
  const extra = Math.max(0, maxStep - defaultStep)
  if (extra > 0) {
    const center = (count - 1) / 2
    for (let i = 0; i < count; i++) {
      out[i].shiftY = (i - center) * extra
    }
  }
  if (selected !== null && selected >= 0 && selected < count) {
    out[selected] = {
      scale: 1.24,
      tiltDeg: -10,
      shiftY: out[selected].shiftY,
      shiftX: -4,
    }
  }
  return out
}

/** Pull out (§5.6): the selected thumbnail slides 30px left, scales 1.14
 * and flattens; the rest don't move. */
export function pulloutTransforms(count: number, selected: number | null): ThumbTransform[] {
  const base: ThumbTransform = { scale: 1, tiltDeg: -24, shiftY: 0, shiftX: 0 }
  return Array.from({ length: count }, (_, i) =>
    i === selected ? { scale: 1.14, tiltDeg: 0, shiftY: 0, shiftX: -30 } : { ...base },
  )
}

// ---- Scheme 7v5: layered paper-spine stack geometry & labels (Issue #278) ----

export const SPINE_COMPACT_HEIGHT = 42
export const SPINE_LAST_HEIGHT = 30
export const SPINE_SINGLE_HEIGHT = 34
export const SPINE_EXPANDED_HEIGHT = 104
export const SPINE_DEFAULT_STEP = 22
export const SPINE_MIN_STEP = 14
export const SPINE_BELOW_GAP = 4

export interface SpineSlotLayout {
  top: number
  height: number
  centerY: number
  zIndex: number
  expanded: boolean
  /** 0 = furthest back (top), 1 = frontmost compact layer — drives subtle paper tonal elevation. */
  depthRatio: number
}

export interface SpineStackLayout {
  slots: SpineSlotLayout[]
  totalHeight: number
  step: number
}

/**
 * Pure vertical layout for the Scheme 7v5 bottom-over-top layered spine stack.
 * - Unselected items stay compact (`SPINE_COMPACT_HEIGHT` / `SPINE_LAST_HEIGHT`)
 *   with bottom-over-top `zIndex = i + 1` and adaptive step compression so large
 *   stacks never overflow the viewport height.
 * - When `selected !== null`, ONLY that item expands to `SPINE_EXPANDED_HEIGHT`
 *   at the highest `zIndex` (`count + 20`), keeping a clean bottom-over-top lip
 *   on the item above and a `SPINE_BELOW_GAP` breathing gap before the item below.
 */
export function computeSpineStackLayout(
  count: number,
  selected: number | null,
  stageHeight: number,
): SpineStackLayout {
  if (count <= 0) return { slots: [], totalHeight: 0, step: SPINE_DEFAULT_STEP }
  const sel = selected !== null && selected >= 0 && selected < count ? selected : null

  const maxStackH = Math.max(180, stageHeight - 72)
  const extraForSelected =
    sel === null
      ? 0
      : SPINE_EXPANDED_HEIGHT -
        (sel === count - 1 ? SPINE_LAST_HEIGHT : SPINE_DEFAULT_STEP) +
        (sel < count - 1 ? SPINE_BELOW_GAP : 0)

  let step = SPINE_DEFAULT_STEP
  if (count > 1) {
    const baseHeight = (count - 1) * SPINE_DEFAULT_STEP + SPINE_LAST_HEIGHT + extraForSelected
    if (baseHeight > maxStackH) {
      const available = Math.max((count - 1) * 8, maxStackH - SPINE_LAST_HEIGHT - extraForSelected)
      step = Math.max(8, Math.min(SPINE_DEFAULT_STEP, Math.floor(available / (count - 1))))
    }
  }

  const slots: SpineSlotLayout[] = []
  let y = 0
  for (let i = 0; i < count; i++) {
    const isLast = i === count - 1
    const expanded = sel === i
    const height = expanded
      ? SPINE_EXPANDED_HEIGHT
      : count === 1
        ? SPINE_SINGLE_HEIGHT
        : isLast
          ? SPINE_LAST_HEIGHT
          : Math.max(SPINE_LAST_HEIGHT, Math.min(SPINE_COMPACT_HEIGHT, step * 2))
    const top = y
    slots.push({
      top,
      height,
      centerY: top + height / 2,
      zIndex: expanded ? count + 20 : i + 1,
      expanded,
      depthRatio: count <= 1 ? 1 : i / (count - 1),
    })

    if (!isLast) {
      if (expanded) {
        y = top + height + SPINE_BELOW_GAP
      } else {
        y = top + step
      }
    }
  }

  const last = slots[slots.length - 1]
  const totalHeight = Math.max(...slots.map((s) => s.top + s.height), last.top + last.height)
  return { slots, totalHeight, step }
}

const KNOWN_EXT_RE = /\.(?:md|markdown|pdf|epub|csv|tsv|xlsx|xls|ods|excalidraw|mindmap)$/i

/** Strips common document extensions for compact vertical-rl spine labels. */
export function formatShelfSpineTitle(title: string): string {
  const trimmed = title.trim()
  if (!trimmed) return ''
  const stripped = trimmed.replace(KNOWN_EXT_RE, '').trim()
  return stripped || trimmed
}

/** Formats concise footer metadata for the Pure White preview card. */
export function formatShelfPreviewSubtitle(opts: {
  path: string | null
  workspaceRoot: string | null
  title: string
  isSsh: boolean
  sshTarget: string | null
  fallbackLabel: string
}): string {
  if (opts.isSsh) {
    return `SSH · ${opts.sshTarget || opts.title}`
  }
  if (opts.path) {
    const normPath = opts.path.replace(/\\/g, '/')
    if (opts.workspaceRoot) {
      const normRoot = opts.workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '')
      if (normRoot && normPath.startsWith(`${normRoot}/`)) {
        return normPath.slice(normRoot.length + 1)
      }
    }
    const parts = normPath.split('/').filter(Boolean)
    if (parts.length >= 2) {
      return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`
    }
    return parts[0] ?? opts.title
  }
  return opts.fallbackLabel
}

// ---- Shelf 4-edge docking, floating island & reorder geometry (Issue #326) ----

export type ShelfDockEdge = 'right' | 'left' | 'top' | 'bottom'
export type ShelfDockMode = ShelfDockEdge | 'floating'
export type ShelfOrientation = 'vertical' | 'horizontal'

export interface ShelfDockState {
  dock: ShelfDockMode
  /** Normalized offset along the docked edge in `[0, 1]` (`0.5` = centered). */
  edgeOffsetRatio: number
  /** Normalized top-left coordinates in `[0, 1]` inside the stage for `floating`. */
  floatingPos: { xRatio: number; yRatio: number }
}

export const SHELF_DOCK_STORAGE_KEY = 'pica.shelf.dockState'
export const SHELF_REORDER_THRESHOLD_PX = 6
export const SHELF_DETACH_THRESHOLD_PX = 26
export const SHELF_EDGE_SNAP_PX = 48
export const SHELF_SPINE_THICKNESS = 25
export const SHELF_FLOATING_THICKNESS = 26
export const SHELF_VERTICAL_EXPANDED_THICKNESS = 41
export const SHELF_HORIZONTAL_EXPANDED_THICKNESS = 36
export const SHELF_FLOATING_HANDLE_HEIGHT = 12
export const SHELF_STAGE_INSET = 8
export const SHELF_PREVIEW_WIDTH = 344
export const SHELF_PREVIEW_MIN_WIDTH = 200
export const SHELF_PREVIEW_HEIGHT = 286
export const SHELF_PREVIEW_GAP = 10

export const DEFAULT_SHELF_DOCK_STATE: ShelfDockState = {
  dock: 'right',
  edgeOffsetRatio: 0.5,
  floatingPos: { xRatio: 0.5, yRatio: 0.5 },
}

const VALID_DOCK_MODES = new Set<string>(['right', 'left', 'top', 'bottom', 'floating'])

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.max(min, Math.min(max, value))
}

function clamp01(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return clamp(value, 0, 1)
}

export function isShelfDockMode(value: unknown): value is ShelfDockMode {
  return typeof value === 'string' && VALID_DOCK_MODES.has(value)
}

export function shelfOrientationFor(dock: ShelfDockMode): ShelfOrientation {
  return dock === 'top' || dock === 'bottom' ? 'horizontal' : 'vertical'
}

/**
 * Validates and normalizes untrusted `ShelfDockState` inputs from `session.json`
 * or `localStorage`, safely falling back to `'right'` / centered defaults for
 * missing fields, unknown dock modes, NaN, or out-of-range ratios.
 */
export function normalizeShelfDockState(input: unknown): ShelfDockState {
  if (!input || typeof input !== 'object') {
    return {
      dock: DEFAULT_SHELF_DOCK_STATE.dock,
      edgeOffsetRatio: DEFAULT_SHELF_DOCK_STATE.edgeOffsetRatio,
      floatingPos: { ...DEFAULT_SHELF_DOCK_STATE.floatingPos },
    }
  }
  const raw = input as Record<string, unknown>
  const dock: ShelfDockMode = isShelfDockMode(raw.dock) ? raw.dock : DEFAULT_SHELF_DOCK_STATE.dock
  const edgeOffsetRatio = clamp01(raw.edgeOffsetRatio, DEFAULT_SHELF_DOCK_STATE.edgeOffsetRatio)
  const fp =
    raw.floatingPos && typeof raw.floatingPos === 'object'
      ? (raw.floatingPos as Record<string, unknown>)
      : raw
  const xRatio = clamp01(fp.xRatio, DEFAULT_SHELF_DOCK_STATE.floatingPos.xRatio)
  const yRatio = clamp01(fp.yRatio, DEFAULT_SHELF_DOCK_STATE.floatingPos.yRatio)
  return {
    dock,
    edgeOffsetRatio,
    floatingPos: { xRatio, yRatio },
  }
}

export function shelfDockStatesEqual(a: ShelfDockState, b: ShelfDockState): boolean {
  return (
    a.dock === b.dock &&
    Math.abs(a.edgeOffsetRatio - b.edgeOffsetRatio) < 1e-6 &&
    Math.abs(a.floatingPos.xRatio - b.floatingPos.xRatio) < 1e-6 &&
    Math.abs(a.floatingPos.yRatio - b.floatingPos.yRatio) < 1e-6
  )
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

export function readStoredShelfDockState(): ShelfDockState {
  const ls = safeLocalStorage()
  if (!ls) return normalizeShelfDockState(undefined)
  try {
    const raw = ls.getItem(SHELF_DOCK_STORAGE_KEY)
    if (!raw) return normalizeShelfDockState(undefined)
    return normalizeShelfDockState(JSON.parse(raw))
  } catch {
    return normalizeShelfDockState(undefined)
  }
}

export function writeStoredShelfDockState(dockState: ShelfDockState): void {
  const ls = safeLocalStorage()
  if (!ls) return
  try {
    ls.setItem(SHELF_DOCK_STORAGE_KEY, JSON.stringify(normalizeShelfDockState(dockState)))
  } catch {
    /* ignore restricted storage / quota errors */
  }
}

export interface ShelfReorderSlot {
  /** Destination index to pass to `reorder(shelf, fromIndex, insertIndex)`. */
  insertIndex: number
  /** Raw boundary slot in `[0, count]` before/after existing spines. */
  rawSlot: number
  /** Offset in px along the stack main axis where the 2px C1 insertion line sits. */
  indicatorOffset: number
}

/**
 * Resolves the target reorder slot along the compact layered spine stack from
 * a pointer coordinate relative to the stack origin (`pointerOffset`).
 * Uses each spine's exposed strip midpoint so overlapping 22px steps feel crisp.
 * Returns `null` when dropping onto the dragged card's own slot (no-op).
 */
export function computeShelfReorderSlot(
  layout: SpineStackLayout,
  fromIndex: number,
  pointerOffset: number,
): ShelfReorderSlot | null {
  const count = layout.slots.length
  if (count <= 1 || fromIndex < 0 || fromIndex >= count || !Number.isFinite(pointerOffset)) {
    return null
  }
  let rawSlot = 0
  for (let i = 0; i < count; i++) {
    const slot = layout.slots[i]
    const exposedSpan = i < count - 1 ? layout.step : slot.height
    const mid = slot.top + exposedSpan / 2
    if (pointerOffset >= mid) {
      rawSlot = i + 1
    } else {
      break
    }
  }
  if (rawSlot === fromIndex || rawSlot === fromIndex + 1) {
    return null
  }
  const insertIndex = rawSlot < fromIndex ? rawSlot : rawSlot - 1
  const indicatorOffset =
    rawSlot <= 0 ? 0 : rawSlot >= count ? layout.totalHeight : layout.slots[rawSlot].top
  return { insertIndex, rawSlot, indicatorOffset }
}

export interface ShelfContainerRect {
  left: number
  top: number
  width: number
  height: number
  orientation: ShelfOrientation
}

function clampWithinStage(pos: number, size: number, stageSpan: number, inset: number): number {
  if (stageSpan <= size + inset * 2) {
    return clamp(pos, 0, Math.max(0, stageSpan - size))
  }
  return clamp(pos, inset, stageSpan - size - inset)
}

/**
 * Computes the stage-local bounding box of the Shelf container for any of the
 * 5 dock modes (`right` / `left` / `top` / `bottom` / `floating`), clamped
 * strictly inside the stage viewport so resizing never pushes it off-screen.
 */
export function computeShelfContainerPosition(opts: {
  dockState: ShelfDockState
  stageWidth: number
  stageHeight: number
  stackMainLength: number
  compactMainLength?: number
  thickness: number
  compactThickness?: number
  handleHeight?: number
  inset?: number
}): ShelfContainerRect {
  const inset = opts.inset ?? SHELF_STAGE_INSET
  const stageW = Math.max(1, opts.stageWidth)
  const stageH = Math.max(1, opts.stageHeight)
  const { dock, edgeOffsetRatio, floatingPos } = opts.dockState
  const orientation = shelfOrientationFor(dock)
  const compactMain = opts.compactMainLength ?? opts.stackMainLength

  if (dock === 'right' || dock === 'left') {
    const width = opts.thickness
    const height = opts.stackMainLength
    const availH = Math.max(0, stageH - compactMain - inset * 2)
    // Anchor to the compact leading top edge so hovering/expanding a spine grows
    // downward and keeps the top 3-dot drag handle completely stationary (0px jump).
    const rawTop = inset + edgeOffsetRatio * availH
    const top = clampWithinStage(rawTop, height, stageH, inset)
    const left = dock === 'left' ? 0 : Math.max(0, stageW - width)
    return { left, top, width, height, orientation }
  }

  if (dock === 'top' || dock === 'bottom') {
    const width = opts.stackMainLength
    const height = opts.thickness
    const availW = Math.max(0, stageW - compactMain - inset * 2)
    // Anchor to the compact leading left edge so hovering/expanding a spine grows
    // rightward and keeps the left 3-dot drag handle completely stationary (0px jump).
    const rawLeft = inset + edgeOffsetRatio * availW
    const left = clampWithinStage(rawLeft, width, stageW, inset)
    const top = dock === 'top' ? 0 : Math.max(0, stageH - height)
    return { left, top, width, height, orientation }
  }

  const handleH = opts.handleHeight ?? SHELF_FLOATING_HANDLE_HEIGHT
  const width = opts.thickness
  const height = opts.stackMainLength + handleH
  const compactW = opts.compactThickness ?? SHELF_FLOATING_THICKNESS
  const compactH = compactMain + handleH
  const availW = Math.max(0, stageW - compactW - inset * 2)
  const availH = Math.max(0, stageH - compactH - inset * 2)
  const rawLeft = inset + floatingPos.xRatio * availW
  const rawTop = inset + floatingPos.yRatio * availH
  return {
    left: clampWithinStage(rawLeft, width, stageW, inset),
    top: clampWithinStage(rawTop, height, stageH, inset),
    width,
    height,
    orientation,
  }
}

export interface ShelfSnapResult {
  dock: ShelfDockMode
  edgeOffsetRatio: number
  floatingPos: { xRatio: number; yRatio: number }
  /** Stage-local dashed snap preview zone when within `<= threshold` of an edge; null when floating. */
  previewRect: { left: number; top: number; width: number; height: number } | null
}

/**
 * Evaluates 4-edge snap proximity (`<= 48px`) vs in-place floating (`> 48px`)
 * in stage-local coordinates. Checks both pointer distance and dragged shelf
 * edge distance against all 4 stage boundaries.
 */
export function computeShelfSnapTarget(opts: {
  pointerX: number
  pointerY: number
  shelfRect: { left: number; top: number; width: number; height: number }
  stageWidth: number
  stageHeight: number
  compactMainLength: number
  compactHorizontalLength?: number
  threshold?: number
  inset?: number
}): ShelfSnapResult {
  const threshold = opts.threshold ?? SHELF_EDGE_SNAP_PX
  const inset = opts.inset ?? SHELF_STAGE_INSET
  const stageW = Math.max(1, opts.stageWidth)
  const stageH = Math.max(1, opts.stageHeight)
  const { shelfRect, pointerX, pointerY, compactMainLength } = opts
  const compactHorizontalLen = opts.compactHorizontalLength ?? compactMainLength

  const distRight = Math.max(
    0,
    Math.min(stageW - pointerX, stageW - (shelfRect.left + shelfRect.width)),
  )
  const distLeft = Math.max(0, Math.min(pointerX, shelfRect.left))
  const distTop = Math.max(0, Math.min(pointerY, shelfRect.top))
  const distBottom = Math.max(
    0,
    Math.min(stageH - pointerY, stageH - (shelfRect.top + shelfRect.height)),
  )

  const candidates: readonly { edge: ShelfDockEdge; dist: number }[] = [
    { edge: 'right', dist: distRight },
    { edge: 'left', dist: distLeft },
    { edge: 'top', dist: distTop },
    { edge: 'bottom', dist: distBottom },
  ]
  let best = candidates[0]
  for (let i = 1; i < candidates.length; i++) {
    if (candidates[i].dist < best.dist) best = candidates[i]
  }

  const floatH = compactMainLength + SHELF_FLOATING_HANDLE_HEIGHT
  const availFloatW = Math.max(0, stageW - SHELF_FLOATING_THICKNESS - inset * 2)
  const availFloatH = Math.max(0, stageH - floatH - inset * 2)
  const floatingPos = {
    xRatio: availFloatW > 0 ? clamp((shelfRect.left - inset) / availFloatW, 0, 1) : 0.5,
    yRatio: availFloatH > 0 ? clamp((shelfRect.top - inset) / availFloatH, 0, 1) : 0.5,
  }

  if (best.dist <= threshold) {
    const previewDepth = 32
    const isVertEdge = best.edge === 'left' || best.edge === 'right'
    const edgeCompactLen = isVertEdge ? compactMainLength : compactHorizontalLen
    const previewSpan = Math.min(
      isVertEdge ? stageH - inset * 2 : stageW - inset * 2,
      edgeCompactLen + 20,
    )
    if (isVertEdge) {
      const centerY = shelfRect.top + shelfRect.height / 2
      const availH = Math.max(0, stageH - compactMainLength - inset * 2)
      const edgeOffsetRatio =
        availH > 0 ? clamp((centerY - compactMainLength / 2 - inset) / availH, 0, 1) : 0.5
      const top = clampWithinStage(centerY - previewSpan / 2, previewSpan, stageH, inset)
      return {
        dock: best.edge,
        edgeOffsetRatio,
        floatingPos,
        previewRect: {
          left: best.edge === 'left' ? 0 : Math.max(0, stageW - previewDepth),
          top,
          width: previewDepth,
          height: Math.max(24, previewSpan),
        },
      }
    }
    const centerX = shelfRect.left + shelfRect.width / 2
    const availW = Math.max(0, stageW - compactHorizontalLen - inset * 2)
    const edgeOffsetRatio =
      availW > 0 ? clamp((centerX - compactHorizontalLen / 2 - inset) / availW, 0, 1) : 0.5
    const left = clampWithinStage(centerX - previewSpan / 2, previewSpan, stageW, inset)
    return {
      dock: best.edge,
      edgeOffsetRatio,
      floatingPos,
      previewRect: {
        left,
        top: best.edge === 'top' ? 0 : Math.max(0, stageH - previewDepth),
        width: Math.max(24, previewSpan),
        height: previewDepth,
      },
    }
  }

  return {
    dock: 'floating',
    edgeOffsetRatio: 0.5,
    floatingPos,
    previewRect: null,
  }
}

export type ShelfPreviewPlacement = 'left' | 'right' | 'bottom' | 'top'

export interface ShelfPreviewPosition {
  placement: ShelfPreviewPlacement
  left: number
  top: number
  width: number
}

/**
 * Computes the Pure White preview card position and responsive width in
 * stage-local coordinates:
 * - `right` -> opens left (`left + width <= anchorRect.left - gap`)
 * - `left` -> opens right (`left >= anchorRect.left + anchorRect.width + gap`)
 * - `top` -> opens downward
 * - `bottom` -> opens upward
 * - `floating` -> opens toward whichever horizontal side of the stage has more room
 * On narrow stages (e.g. both sidebars open at 360px–410px stage width), width
 * shrinks smoothly from `344px` down so the preview card never overlaps the
 * docked/floating spine stack or overflows the stage bounds.
 */
export function computeShelfPreviewPosition(opts: {
  dock: ShelfDockMode
  anchorRect: { left: number; top: number; width: number; height: number }
  stageWidth: number
  stageHeight: number
  previewWidth?: number
  previewHeight?: number
  gap?: number
  margin?: number
}): ShelfPreviewPosition {
  const previewW = opts.previewWidth ?? SHELF_PREVIEW_WIDTH
  const previewH = opts.previewHeight ?? SHELF_PREVIEW_HEIGHT
  const gap = opts.gap ?? SHELF_PREVIEW_GAP
  const margin = opts.margin ?? 12
  const stageW = Math.max(1, opts.stageWidth)
  const stageH = Math.max(1, opts.stageHeight)
  const minPreviewW = Math.min(previewW, SHELF_PREVIEW_MIN_WIDTH)
  const { dock, anchorRect } = opts

  let placement: ShelfPreviewPlacement
  if (dock === 'right') {
    placement = 'left'
  } else if (dock === 'left') {
    placement = 'right'
  } else if (dock === 'top') {
    placement = 'bottom'
  } else if (dock === 'bottom') {
    placement = 'top'
  } else {
    const spaceLeft = anchorRect.left
    const spaceRight = stageW - (anchorRect.left + anchorRect.width)
    placement = spaceLeft >= spaceRight ? 'left' : 'right'
  }

  let width = previewW
  let left: number
  let top: number

  if (placement === 'left') {
    const maxRight = Math.max(0, anchorRect.left - gap)
    const availableSpace = Math.max(0, maxRight - margin)
    if (availableSpace >= minPreviewW) {
      width = Math.min(previewW, availableSpace)
      left = maxRight - width
    } else {
      const tightMargin = Math.min(margin, Math.max(0, maxRight - minPreviewW))
      const tightAvail = Math.max(0, maxRight - tightMargin)
      width = Math.min(previewW, Math.max(0, tightAvail))
      left = Math.max(0, maxRight - width)
    }
    const rawTop = anchorRect.top + anchorRect.height / 2 - previewH / 2
    top = clampWithinStage(rawTop, previewH, stageH, margin)
  } else if (placement === 'right') {
    const minLeft = anchorRect.left + anchorRect.width + gap
    const availableSpace = Math.max(0, stageW - margin - minLeft)
    if (availableSpace >= minPreviewW) {
      width = Math.min(previewW, availableSpace)
      left = minLeft
    } else {
      const tightMargin = Math.min(margin, Math.max(0, stageW - minLeft - minPreviewW))
      const tightAvail = Math.max(0, stageW - tightMargin - minLeft)
      width = Math.min(previewW, Math.max(0, tightAvail))
      left = minLeft
    }
    const rawTop = anchorRect.top + anchorRect.height / 2 - previewH / 2
    top = clampWithinStage(rawTop, previewH, stageH, margin)
  } else {
    const availableW = Math.max(0, stageW - margin * 2)
    width =
      availableW >= minPreviewW
        ? Math.min(previewW, availableW)
        : Math.min(previewW, Math.max(0, stageW))
    const rawLeft = anchorRect.left + anchorRect.width / 2 - width / 2
    left = clampWithinStage(rawLeft, width, stageW, margin)
    const rawTop =
      placement === 'bottom'
        ? anchorRect.top + anchorRect.height + gap
        : anchorRect.top - gap - previewH
    top = clampWithinStage(rawTop, previewH, stageH, margin)
  }

  return { placement, left, top, width }
}

/**
 * Checks whether a stage-local pointer lies within `thresholdPx` of the
 * shelf's currently docked edge (used for `autoHide` 14px reveal and
 * `floatAvoid` 24px restore). Always false for `floating`.
 */
export function isPointerNearDockEdge(
  dock: ShelfDockMode,
  pointerX: number,
  pointerY: number,
  stageWidth: number,
  stageHeight: number,
  thresholdPx: number,
): boolean {
  if (dock === 'floating') return false
  const pad = 4
  if (dock === 'right') {
    return (
      pointerX >= stageWidth - thresholdPx &&
      pointerX <= stageWidth + pad &&
      pointerY >= -pad &&
      pointerY <= stageHeight + pad
    )
  }
  if (dock === 'left') {
    return (
      pointerX >= -pad &&
      pointerX <= thresholdPx &&
      pointerY >= -pad &&
      pointerY <= stageHeight + pad
    )
  }
  if (dock === 'top') {
    return (
      pointerY >= -pad &&
      pointerY <= thresholdPx &&
      pointerX >= -pad &&
      pointerX <= stageWidth + pad
    )
  }
  return (
    pointerY >= stageHeight - thresholdPx &&
    pointerY <= stageHeight + pad &&
    pointerX >= -pad &&
    pointerX <= stageWidth + pad
  )
}
