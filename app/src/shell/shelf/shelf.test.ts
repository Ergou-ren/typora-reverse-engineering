import { describe, it, expect } from 'vitest'
import {
  collapse,
  swap,
  remove,
  reorder,
  overlapFor,
  thumbCenters,
  cropForThumb,
  dockMagnifyTransforms,
  computeSpineStackLayout,
  computeShelfReorderSlot,
  computeShelfContainerPosition,
  computeShelfSnapTarget,
  computeShelfPreviewPosition,
  isPointerNearDockEdge,
  normalizeShelfDockState,
  shelfDockStatesEqual,
  shelfOrientationFor,
  formatShelfSpineTitle,
  formatShelfPreviewSubtitle,
  DEFAULT_SHELF_DOCK_STATE,
  SHELF_EDGE_SNAP_PX,
  SHELF_FLOATING_HANDLE_HEIGHT,
  SHELF_FLOATING_THICKNESS,
  SHELF_SPINE_THICKNESS,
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

describe('Shelf reorder, 4-edge docking & floating island geometry (Issue #326)', () => {
  it('reorders shelf immutably, clamps out-of-bounds target, and returns same ref on no-op/invalid', () => {
    const base = ['a', 'b', 'c', 'd']
    expect(reorder(base, 0, 2)).toEqual(['b', 'c', 'a', 'd'])
    expect(reorder(base, 3, 1)).toEqual(['a', 'd', 'b', 'c'])
    expect(reorder(base, 0, 99)).toEqual(['b', 'c', 'd', 'a'])
    expect(reorder(base, 3, -5)).toEqual(['d', 'a', 'b', 'c'])
    expect(base).toEqual(['a', 'b', 'c', 'd'])

    expect(reorder(base, 1, 1)).toBe(base)
    expect(reorder(base, -1, 2)).toBe(base)
    expect(reorder(base, 4, 1)).toBe(base)
    expect(reorder(base, Number.NaN, 1)).toBe(base)
    expect(reorder(['only'], 0, 0)).toBeDefined()
    const single = ['only']
    expect(reorder(single, 0, 1)).toBe(single)
  })

  it('resolves reorder drop slots along compact 22px overlapping spines without jitter', () => {
    // 4 compact spines: step=22, last=30 -> total=96 (midpoints: 11, 33, 55, 81)
    const layout = computeSpineStackLayout(4, null, 600)
    expect(layout.totalHeight).toBe(96)

    // Dragging index 0 onto itself (rawSlot 0 or 1) is a no-op
    expect(computeShelfReorderSlot(layout, 0, 5)).toBeNull()
    expect(computeShelfReorderSlot(layout, 0, 20)).toBeNull()

    // Past slot 1 midpoint (33) -> moves index 0 to index 1, indicator at slot 2 top (44)
    expect(computeShelfReorderSlot(layout, 0, 40)).toEqual({
      insertIndex: 1,
      rawSlot: 2,
      indicatorOffset: 44,
    })
    // Past last midpoint (81) -> moves index 0 to index 3, indicator at totalHeight (96)
    expect(computeShelfReorderSlot(layout, 0, 90)).toEqual({
      insertIndex: 3,
      rawSlot: 4,
      indicatorOffset: 96,
    })
    // Dragging index 3 before slot 0 midpoint (11) -> moves index 3 to index 0, indicator at 0
    expect(computeShelfReorderSlot(layout, 3, 4)).toEqual({
      insertIndex: 0,
      rawSlot: 0,
      indicatorOffset: 0,
    })
  })

  it('normalizes untrusted ShelfDockState inputs safely and defaults to right', () => {
    expect(normalizeShelfDockState(undefined)).toEqual(DEFAULT_SHELF_DOCK_STATE)
    expect(normalizeShelfDockState(null)).toEqual(DEFAULT_SHELF_DOCK_STATE)
    expect(
      normalizeShelfDockState({
        dock: 'diagonal',
        edgeOffsetRatio: Number.NaN,
        floatingPos: { xRatio: 5, yRatio: -3 },
      }),
    ).toEqual({
      dock: 'right',
      edgeOffsetRatio: 0.5,
      floatingPos: { xRatio: 1, yRatio: 0 },
    })
    expect(
      normalizeShelfDockState({
        dock: 'bottom',
        edgeOffsetRatio: 0.25,
        floatingPos: { xRatio: 0.3, yRatio: 0.7 },
      }),
    ).toEqual({
      dock: 'bottom',
      edgeOffsetRatio: 0.25,
      floatingPos: { xRatio: 0.3, yRatio: 0.7 },
    })
    expect(shelfOrientationFor('right')).toBe('vertical')
    expect(shelfOrientationFor('left')).toBe('vertical')
    expect(shelfOrientationFor('floating')).toBe('vertical')
    expect(shelfOrientationFor('top')).toBe('horizontal')
    expect(shelfOrientationFor('bottom')).toBe('horizontal')
    expect(
      shelfDockStatesEqual(DEFAULT_SHELF_DOCK_STATE, normalizeShelfDockState({ dock: 'right' })),
    ).toBe(true)
  })

  it('computes 1:1 compact 4-edge & floating container positions and clamps on stage resize', () => {
    const compact = computeSpineStackLayout(4, null, 600)
    expect(compact.totalHeight).toBe(96)

    const right = computeShelfContainerPosition({
      dockState: { dock: 'right', edgeOffsetRatio: 0.5, floatingPos: { xRatio: 0.5, yRatio: 0.5 } },
      stageWidth: 1000,
      stageHeight: 600,
      stackMainLength: compact.totalHeight,
      thickness: SHELF_SPINE_THICKNESS,
    })
    expect(right).toEqual({
      left: 975,
      top: 252,
      width: 25,
      height: 96,
      orientation: 'vertical',
    })

    const top = computeShelfContainerPosition({
      dockState: { dock: 'top', edgeOffsetRatio: 0.5, floatingPos: { xRatio: 0.5, yRatio: 0.5 } },
      stageWidth: 1000,
      stageHeight: 600,
      stackMainLength: compact.totalHeight,
      thickness: SHELF_SPINE_THICKNESS,
    })
    expect(top).toEqual({
      left: 452,
      top: 0,
      width: 96,
      height: 25,
      orientation: 'horizontal',
    })

    // Resized smaller stage clamps floating island strictly inside visible bounds
    const clampedFloat = computeShelfContainerPosition({
      dockState: {
        dock: 'floating',
        edgeOffsetRatio: 0.5,
        floatingPos: { xRatio: 1, yRatio: 1 },
      },
      stageWidth: 400,
      stageHeight: 300,
      stackMainLength: compact.totalHeight,
      thickness: SHELF_FLOATING_THICKNESS,
      handleHeight: SHELF_FLOATING_HANDLE_HEIGHT,
    })
    expect(clampedFloat.left + clampedFloat.width).toBeLessThanOrEqual(400)
    expect(clampedFloat.top + clampedFloat.height).toBeLessThanOrEqual(300)
    expect(clampedFloat.width).toBe(26)
    expect(clampedFloat.height).toBe(96 + SHELF_FLOATING_HANDLE_HEIGHT)

    // Leading-edge anchor keeps top/left completely stationary (0px handle jump)
    // when hovering/expanding any spine on right/left/top/bottom edges.
    const expanded0 = computeSpineStackLayout(4, 0, 600)
    const expanded1 = computeSpineStackLayout(4, 1, 600)
    for (const edge of ['right', 'left'] as const) {
      const dockState = {
        dock: edge,
        edgeOffsetRatio: 0.5,
        floatingPos: { xRatio: 0.5, yRatio: 0.5 },
      }
      const boxCompact = computeShelfContainerPosition({
        dockState,
        stageWidth: 1000,
        stageHeight: 600,
        stackMainLength: compact.totalHeight,
        compactMainLength: compact.totalHeight,
        thickness: SHELF_SPINE_THICKNESS,
      })
      const boxExp0 = computeShelfContainerPosition({
        dockState,
        stageWidth: 1000,
        stageHeight: 600,
        stackMainLength: expanded0.totalHeight,
        compactMainLength: compact.totalHeight,
        thickness: 41,
      })
      const boxExp1 = computeShelfContainerPosition({
        dockState,
        stageWidth: 1000,
        stageHeight: 600,
        stackMainLength: expanded1.totalHeight,
        compactMainLength: compact.totalHeight,
        thickness: 41,
      })
      expect(boxExp0.top).toBe(boxCompact.top)
      expect(boxExp1.top).toBe(boxCompact.top)
    }

    const hCompact = computeSpineStackLayout(4, null, 1000)
    const hExpanded0 = computeSpineStackLayout(4, 0, 1000)
    const hExpanded1 = computeSpineStackLayout(4, 1, 1000)
    for (const edge of ['top', 'bottom'] as const) {
      const dockState = {
        dock: edge,
        edgeOffsetRatio: 0.5,
        floatingPos: { xRatio: 0.5, yRatio: 0.5 },
      }
      const boxCompact = computeShelfContainerPosition({
        dockState,
        stageWidth: 1000,
        stageHeight: 600,
        stackMainLength: hCompact.totalHeight,
        compactMainLength: hCompact.totalHeight,
        thickness: SHELF_SPINE_THICKNESS,
      })
      const boxExp0 = computeShelfContainerPosition({
        dockState,
        stageWidth: 1000,
        stageHeight: 600,
        stackMainLength: hExpanded0.totalHeight,
        compactMainLength: hCompact.totalHeight,
        thickness: 36,
      })
      const boxExp1 = computeShelfContainerPosition({
        dockState,
        stageWidth: 1000,
        stageHeight: 600,
        stackMainLength: hExpanded1.totalHeight,
        compactMainLength: hCompact.totalHeight,
        thickness: 36,
      })
      expect(boxExp0.left).toBe(boxCompact.left)
      expect(boxExp1.left).toBe(boxCompact.left)
    }
  })

  it('snaps within <= 48px of all 4 edges and parks in-place as floating when > 48px away', () => {
    const baseOpts = { stageWidth: 1000, stageHeight: 600, compactMainLength: 96 }

    // Exactly at 48px from left edge -> snaps to left
    const leftSnap = computeShelfSnapTarget({
      ...baseOpts,
      pointerX: SHELF_EDGE_SNAP_PX,
      pointerY: 300,
      shelfRect: { left: 48, top: 250, width: 26, height: 108 },
    })
    expect(leftSnap.dock).toBe('left')
    expect(leftSnap.previewRect).not.toBeNull()
    expect(leftSnap.previewRect!.left).toBe(0)

    // 49px away from all edges -> stays floating with null previewRect
    const floatCenter = computeShelfSnapTarget({
      ...baseOpts,
      pointerX: 480,
      pointerY: 300,
      shelfRect: { left: 467, top: 246, width: 26, height: 108 },
    })
    expect(floatCenter.dock).toBe('floating')
    expect(floatCenter.previewRect).toBeNull()
    expect(floatCenter.floatingPos.xRatio).toBeGreaterThan(0.4)
    expect(floatCenter.floatingPos.xRatio).toBeLessThan(0.6)

    // Just outside 48px threshold (49px from left) -> floating
    const justOutside = computeShelfSnapTarget({
      ...baseOpts,
      pointerX: 60,
      pointerY: 300,
      shelfRect: { left: SHELF_EDGE_SNAP_PX + 1, top: 246, width: 26, height: 108 },
    })
    expect(justOutside.dock).toBe('floating')
    expect(justOutside.previewRect).toBeNull()

    // Top, bottom, right edges
    expect(
      computeShelfSnapTarget({
        ...baseOpts,
        pointerX: 500,
        pointerY: 30,
        shelfRect: { left: 487, top: 20, width: 26, height: 108 },
      }).dock,
    ).toBe('top')
    expect(
      computeShelfSnapTarget({
        ...baseOpts,
        pointerX: 500,
        pointerY: 575,
        shelfRect: { left: 487, top: 480, width: 26, height: 108 },
      }).dock,
    ).toBe('bottom')
    expect(
      computeShelfSnapTarget({
        ...baseOpts,
        pointerX: 970,
        pointerY: 300,
        shelfRect: { left: 955, top: 246, width: 26, height: 108 },
      }).dock,
    ).toBe('right')
  })

  it('positions Pure White preview card inward for all 5 dock states and clamps strictly inside stage', () => {
    const rightPos = computeShelfPreviewPosition({
      dock: 'right',
      anchorRect: { left: 959, top: 240, width: 41, height: 104 },
      stageWidth: 1000,
      stageHeight: 600,
    })
    expect(rightPos.placement).toBe('left')
    expect(rightPos.left + 344).toBeLessThanOrEqual(959)

    const leftPos = computeShelfPreviewPosition({
      dock: 'left',
      anchorRect: { left: 0, top: 240, width: 41, height: 104 },
      stageWidth: 1000,
      stageHeight: 600,
    })
    expect(leftPos.placement).toBe('right')
    expect(leftPos.left).toBeGreaterThanOrEqual(51)

    const topPos = computeShelfPreviewPosition({
      dock: 'top',
      anchorRect: { left: 450, top: 0, width: 104, height: 36 },
      stageWidth: 1000,
      stageHeight: 600,
    })
    expect(topPos.placement).toBe('bottom')
    expect(topPos.top).toBeGreaterThanOrEqual(46)

    const bottomPos = computeShelfPreviewPosition({
      dock: 'bottom',
      anchorRect: { left: 450, top: 564, width: 104, height: 36 },
      stageWidth: 1000,
      stageHeight: 600,
    })
    expect(bottomPos.placement).toBe('top')
    expect(bottomPos.top + 286).toBeLessThanOrEqual(564)

    // Floating on left half -> opens right; floating on right half -> opens left
    const floatLeftHalf = computeShelfPreviewPosition({
      dock: 'floating',
      anchorRect: { left: 180, top: 240, width: 41, height: 104 },
      stageWidth: 1000,
      stageHeight: 600,
    })
    expect(floatLeftHalf.placement).toBe('right')

    const floatRightHalf = computeShelfPreviewPosition({
      dock: 'floating',
      anchorRect: { left: 720, top: 240, width: 41, height: 104 },
      stageWidth: 1000,
      stageHeight: 600,
    })
    expect(floatRightHalf.placement).toBe('left')

    // Clamped inside narrow/short viewport
    const clamped = computeShelfPreviewPosition({
      dock: 'top',
      anchorRect: { left: 5, top: 0, width: 104, height: 36 },
      stageWidth: 400,
      stageHeight: 350,
    })
    expect(clamped.left).toBeGreaterThanOrEqual(12)
    expect(clamped.left + clamped.width).toBeLessThanOrEqual(400 - 12)
    expect(clamped.top).toBeGreaterThanOrEqual(12)
    expect(clamped.top + 286).toBeLessThanOrEqual(350 - 12)

    // Narrow stage with both sidebars open (stageWidth = 380px & 360px):
    // preview card automatically shrinks width so it NEVER overlaps the right/left/floating spine stack
    const narrowRight = computeShelfPreviewPosition({
      dock: 'right',
      anchorRect: { left: 380 - 41, top: 200, width: 41, height: 104 },
      stageWidth: 380,
      stageHeight: 600,
    })
    expect(narrowRight.placement).toBe('left')
    expect(narrowRight.left).toBe(12)
    expect(narrowRight.width).toBe(317)
    expect(narrowRight.left + narrowRight.width).toBeLessThanOrEqual(380 - 41 - 10)

    const minDualSidebarRight = computeShelfPreviewPosition({
      dock: 'right',
      anchorRect: { left: 360 - 41, top: 200, width: 41, height: 104 },
      stageWidth: 360,
      stageHeight: 600,
    })
    expect(minDualSidebarRight.width).toBe(297)
    expect(minDualSidebarRight.left + minDualSidebarRight.width).toBeLessThanOrEqual(360 - 41 - 10)

    const narrowLeft = computeShelfPreviewPosition({
      dock: 'left',
      anchorRect: { left: 0, top: 200, width: 41, height: 104 },
      stageWidth: 380,
      stageHeight: 600,
    })
    expect(narrowLeft.placement).toBe('right')
    expect(narrowLeft.left).toBe(51)
    expect(narrowLeft.width).toBe(317)
    expect(narrowLeft.left + narrowLeft.width).toBeLessThanOrEqual(380 - 12)

    const narrowFloat = computeShelfPreviewPosition({
      dock: 'floating',
      anchorRect: { left: 260, top: 200, width: 41, height: 104 },
      stageWidth: 380,
      stageHeight: 600,
    })
    expect(narrowFloat.placement).toBe('left')
    expect(narrowFloat.left + narrowFloat.width).toBeLessThanOrEqual(260 - 10)
  })

  it('checks edge proximity per docked edge and returns false for floating', () => {
    expect(isPointerNearDockEdge('right', 990, 300, 1000, 600, 14)).toBe(true)
    expect(isPointerNearDockEdge('right', 900, 300, 1000, 600, 14)).toBe(false)
    expect(isPointerNearDockEdge('left', 10, 300, 1000, 600, 14)).toBe(true)
    expect(isPointerNearDockEdge('top', 500, 12, 1000, 600, 14)).toBe(true)
    expect(isPointerNearDockEdge('bottom', 500, 590, 1000, 600, 14)).toBe(true)
    expect(isPointerNearDockEdge('floating', 995, 300, 1000, 600, 14)).toBe(false)
  })
})
