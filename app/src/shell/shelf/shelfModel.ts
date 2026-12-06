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
