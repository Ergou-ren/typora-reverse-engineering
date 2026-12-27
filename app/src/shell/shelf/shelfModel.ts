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
