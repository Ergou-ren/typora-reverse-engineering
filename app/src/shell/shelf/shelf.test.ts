import { describe, it, expect } from 'vitest'
import {
  collapse,
  swap,
  remove,
  overlapFor,
  thumbCenters,
  cropForThumb,
  dockMagnifyTransforms,
} from './shelfModel'
import { reducer, initialSwitcher } from './tabSwitcher'

describe('shelf model', () => {
  it('collapse puts the card at the front, deduping', () => {
    expect(collapse([], 'a')).toEqual(['a'])
    expect(collapse(['a'], 'b')).toEqual(['b', 'a'])
    expect(collapse(['a', 'b'], 'a')).toEqual(['a', 'b'])
  })
  it('swap keeps the shelf length and slot positions', () => {
    expect(swap(['a', 'b', 'c'], 'b', 'X')).toEqual(['a', 'X', 'c'])
    expect(swap(['a'], 'a', 'X')).toEqual(['X'])
    // unknown card is a no-op
    expect(swap(['a'], 'zzz', 'X')).toEqual(['a'])
  })
  it('remove drops the card preserving order', () => {
    expect(remove(['a', 'b', 'c'], 'b')).toEqual(['a', 'c'])
  })
})

describe('overlapFor', () => {
  it('defaults to 22px overlap', () => {
    expect(overlapFor(3, 800)).toBe(22)
  })
  it('grows up to 38px when overflowing the stage height', () => {
    // 20 thumbs of 44px: 22px overlap => 44 + 19*22 = 462 fits in 800;
    // with height 300 it must grow
    const o = overlapFor(20, 300)
    expect(o).toBeGreaterThan(22)
    expect(o).toBeLessThanOrEqual(38)
    // extreme case clamps at 38
    expect(overlapFor(100, 200)).toBe(38)
  })
  it('single thumb uses the default', () => {
    expect(overlapFor(1, 100)).toBe(22)
  })
})

describe('thumbCenters', () => {
  it('spaces by (height - overlap)', () => {
    expect(thumbCenters(3, 22)).toEqual([22, 44, 66])
  })
})

describe('cropForThumb', () => {
  it('scales by width and crops height, never stretches', () => {
    const c = cropForThumb(860, 600, 62, 44)
    expect(c.scale).toBeCloseTo(62 / 860)
    expect(c.sw).toBe(860)
    // visible source height = thumbH / scale = 44 * 860/62 ~ 610 -> clamped to 600
    expect(c.sh).toBeCloseTo(Math.min(600, 44 / (62 / 860)))
  })
  it('short snapshots crop less', () => {
    const c = cropForThumb(860, 200, 62, 44)
    expect(c.sh).toBeLessThanOrEqual(200)
  })
})

describe('dockMagnifyTransforms', () => {
  it('selected flattens and scales 1.32', () => {
    const t = dockMagnifyTransforms(4, 1, 22)
    expect(t[1].scale).toBeCloseTo(1.32)
    expect(t[1].tiltDeg).toBe(0)
  })
  it('neighbours scale 1.08 with -12deg; non-neighbours unchanged', () => {
    const t = dockMagnifyTransforms(5, 2, 22)
    expect(t[1].scale).toBeCloseTo(1.08)
    expect(t[1].tiltDeg).toBe(-12)
    expect(t[3].scale).toBeCloseTo(1.08)
    expect(t[0].scale).toBe(1)
    expect(t[4].scale).toBe(1)
  })
  it('thumbs below the selected shift down by overlap+8', () => {
    const t = dockMagnifyTransforms(4, 0, 22)
    expect(t[1].shiftY).toBe(30)
    expect(t[2].shiftY).toBe(30)
    expect(t[0].shiftY).toBe(0)
  })
  it('null selection leaves everything at base', () => {
    const t = dockMagnifyTransforms(3, null, 22)
    for (const x of t) {
      expect(x.scale).toBe(1)
      expect(x.tiltDeg).toBe(-24)
      expect(x.shiftY).toBe(0)
    }
  })
})

describe('⌃Tab switcher reducer', () => {
  const start = { backwards: false }
  it('empty shelf does not activate', () => {
    const r = reducer(initialSwitcher, { type: 'start', shelfCount: 0, backwards: false })
    expect(r.result.kind).toBe('inactive')
  })
  it('start selects the first; shift-start the last', () => {
    expect(
      reducer(initialSwitcher, { type: 'start', shelfCount: 3, backwards: false }).result,
    ).toEqual({
      kind: 'active',
      selected: 0,
    })
    expect(
      reducer(initialSwitcher, { type: 'start', shelfCount: 3, backwards: true }).result,
    ).toEqual({
      kind: 'active',
      selected: 2,
    })
  })
  it('tab cycles forward with wraparound', () => {
    let s = reducer(initialSwitcher, { type: 'start', shelfCount: 2, ...start }).state
    s = reducer(s, { type: 'tab', backwards: false, shelfCount: 2 }).state
    expect(s.selected).toBe(1)
    const r = reducer(s, { type: 'tab', backwards: false, shelfCount: 2 })
    expect(r.result).toEqual({ kind: 'active', selected: 0 })
  })
  it('shift-tab goes backward with wraparound', () => {
    let s = reducer(initialSwitcher, { type: 'start', shelfCount: 3, backwards: false }).state
    const r = reducer(s, { type: 'tab', backwards: true, shelfCount: 3 })
    expect(r.result).toEqual({ kind: 'active', selected: 2 })
  })
  it('release commits the current selection', () => {
    let s = reducer(initialSwitcher, { type: 'start', shelfCount: 3, backwards: false }).state
    s = reducer(s, { type: 'tab', backwards: false, shelfCount: 3 }).state
    const r = reducer(s, { type: 'release' })
    expect(r.result).toEqual({ kind: 'commit', selected: 1 })
    expect(r.state.active).toBe(false)
  })
  it('esc and blur cancel without committing', () => {
    let s = reducer(initialSwitcher, { type: 'start', shelfCount: 3, backwards: false }).state
    expect(reducer(s, { type: 'escape' }).result).toEqual({ kind: 'cancel' })
    expect(reducer(s, { type: 'blur' }).result).toEqual({ kind: 'cancel' })
  })
  it('release when inactive is a no-op', () => {
    expect(reducer(initialSwitcher, { type: 'release' }).result.kind).toBe('inactive')
  })
})
