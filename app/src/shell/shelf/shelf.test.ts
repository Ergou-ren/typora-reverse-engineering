import { describe, it, expect } from 'vitest'
import {
  collapse,
  swap,
  remove,
  overlapFor,
  thumbCenters,
  cropForThumb,
  dockMagnifyTransforms,
  computeSpineStackLayout,
  formatShelfSpineTitle,
  formatShelfPreviewSubtitle,
  SPINE_BELOW_GAP,
  SPINE_EXPANDED_HEIGHT,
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

describe('Scheme 7v5 layered spine geometry & labels (Issue #278)', () => {
  it('stacks compact bottom-over-top spines with increasing z-index and compresses large stacks cleanly', () => {
    const compact = computeSpineStackLayout(4, null, 700)
    expect(compact.slots).toHaveLength(4)
    expect(compact.slots.map((s) => s.zIndex)).toEqual([1, 2, 3, 4])
    expect(compact.slots.every((s) => !s.expanded)).toBe(true)
    expect(compact.totalHeight).toBeLessThan(110)

    const dense = computeSpineStackLayout(20, 5, 360)
    expect(dense.slots).toHaveLength(20)
    expect(dense.totalHeight).toBeLessThanOrEqual(360)
  })

  it('expands ONLY the selected spine at top z-index and leaves a breathing gap below it', () => {
    const mid = computeSpineStackLayout(4, 1, 700)
    expect(mid.slots[1].expanded).toBe(true)
    expect(mid.slots[1].height).toBe(SPINE_EXPANDED_HEIGHT)
    expect(mid.slots[1].zIndex).toBeGreaterThan(mid.slots[3].zIndex)
    expect(mid.slots[0].expanded).toBe(false)
    expect(mid.slots[2].expanded).toBe(false)
    expect(mid.slots[3].expanded).toBe(false)
    expect(mid.slots[2].top).toBe(mid.slots[1].top + mid.slots[1].height + SPINE_BELOW_GAP)

    const first = computeSpineStackLayout(3, 0, 700)
    expect(first.slots[0].top).toBe(0)
    expect(first.slots[1].top).toBe(SPINE_EXPANDED_HEIGHT + SPINE_BELOW_GAP)

    const last = computeSpineStackLayout(3, 2, 700)
    expect(last.slots[2].expanded).toBe(true)
    expect(last.slots[2].top).toBe(last.slots[1].top + last.step)
  })

  it('formats vertical spine titles and preview card footer subtitles cleanly', () => {
    expect(formatShelfSpineTitle('写作规范.md')).toBe('写作规范')
    expect(formatShelfSpineTitle('深入浅出 Rust.epub')).toBe('深入浅出 Rust')
    expect(formatShelfSpineTitle('prod-sg-01')).toBe('prod-sg-01')

    expect(
      formatShelfPreviewSubtitle({
        path: '/ws/pica/docs/写作规范.md',
        workspaceRoot: '/ws/pica',
        title: '写作规范.md',
        isSsh: false,
        sshTarget: null,
        fallbackLabel: '文档',
      }),
    ).toBe('docs/写作规范.md')
    expect(
      formatShelfPreviewSubtitle({
        path: null,
        workspaceRoot: '/ws/pica',
        title: 'prod-sg-01',
        isSsh: true,
        sshTarget: 'ops@10.24.0.18',
        fallbackLabel: 'SSH 终端',
      }),
    ).toBe('SSH · ops@10.24.0.18')
    expect(
      formatShelfPreviewSubtitle({
        path: null,
        workspaceRoot: null,
        title: '未命名',
        isSsh: false,
        sshTarget: null,
        fallbackLabel: '文档',
      }),
    ).toBe('文档')
  })
})
