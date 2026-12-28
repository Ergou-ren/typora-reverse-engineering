import { describe, it, expect, beforeEach } from 'vitest'
import {
  leaf,
  insertSplit,
  removeLeaf,
  replaceLeaf,
  swapLeaves,
  moveLeafToSplit,
  moveLeafToRootEdge,
  setRatio,
  leaves,
  chooseDirection,
  clampRatio,
  neighborOf,
  resetSplitIdsForTests,
} from './splitTree'

beforeEach(() => resetSplitIdsForTests())

describe('chooseDirection', () => {
  it('width ≥ 1.1×height ⇒ row, else column', () => {
    expect(chooseDirection(1100, 1000)).toBe('row')
    expect(chooseDirection(1099, 1000)).toBe('column')
    expect(chooseDirection(500, 500)).toBe('column')
  })
})

describe('insertSplit', () => {
  it('empty tree ⇒ single leaf', () => {
    const t = insertSplit(null, 'x', 'a', 'row')
    expect(t).toEqual(leaf('a'))
  })
  it('splits the target leaf 50/50, target keeps side a', () => {
    let t = insertSplit(null, 'x', 'a', 'row')
    t = insertSplit(t, 'a', 'b', 'row')
    expect(t).toMatchObject({
      type: 'split',
      dir: 'row',
      ratio: 0.5,
      a: { cardId: 'a' },
      b: { cardId: 'b' },
    })
    expect(leaves(t)).toEqual(['a', 'b'])
  })
  it('splits nested targets in place', () => {
    let t = insertSplit(null, 'x', 'a', 'row')
    t = insertSplit(t, 'a', 'b', 'row')
    t = insertSplit(t, 'b', 'c', 'column')
    expect(leaves(t)).toEqual(['a', 'b', 'c'])
    const inner = (t as any).b
    expect(inner.dir).toBe('column')
  })
})

describe('removeLeaf', () => {
  it('sibling takes over the parent space (split collapses)', () => {
    let t = insertSplit(null, 'x', 'a', 'row')
    t = insertSplit(t, 'a', 'b', 'row')
    t = insertSplit(t, 'b', 'c', 'column')
    t = removeLeaf(t, 'b')
    expect(leaves(t)).toEqual(['a', 'c'])
    // the inner split is gone — c sits directly under the root split
    expect((t as any).b).toEqual(leaf('c'))
  })
  it('last leaf ⇒ null (empty stage)', () => {
    let t = insertSplit(null, 'x', 'a', 'row')
    t = removeLeaf(t, 'a')
    expect(t).toBeNull()
  })
})

describe('replaceLeaf / setRatio / neighborOf', () => {
  it('replace keeps the position', () => {
    let t = insertSplit(null, 'x', 'a', 'row')
    t = insertSplit(t, 'a', 'b', 'row')
    t = replaceLeaf(t, 'a', 'z')
    expect(leaves(t)).toEqual(['z', 'b'])
  })
  it('ratio clamps to 20–80%', () => {
    expect(clampRatio(0.05)).toBe(0.2)
    expect(clampRatio(0.95)).toBe(0.8)
    let t = insertSplit(null, 'x', 'a', 'row')
    t = insertSplit(t, 'a', 'b', 'row')
    const splitId = (t as any).id
    t = setRatio(t, splitId, 0.9)
    expect((t as any).ratio).toBe(0.8)
    t = setRatio(t, splitId, 0.3)
    expect((t as any).ratio).toBe(0.3)
  })
  it('neighbor prefers the previous leaf in visual order', () => {
    let t = insertSplit(null, 'x', 'a', 'row')
    t = insertSplit(t, 'a', 'b', 'row')
    t = insertSplit(t, 'b', 'c', 'column')
    expect(neighborOf(t, 'c')).toBe('b')
    expect(neighborOf(t, 'a')).toBe('b')
    expect(neighborOf(t, 'zzz')).toBeNull()
  })
})

describe('swapLeaves (Issue #198)', () => {
  it('swaps two leaves in a 2-card split while preserving split id, dir, and ratio', () => {
    let t = insertSplit(null, 'x', 'a', 'row')
    t = insertSplit(t, 'a', 'b', 'row')
    const rootId = (t as any).id
    t = setRatio(t, rootId, 0.35)
    const swapped = swapLeaves(t, 'a', 'b')
    expect(swapped).not.toBe(t)
    expect(leaves(swapped)).toEqual(['b', 'a'])
    expect((swapped as any).id).toBe(rootId)
    expect((swapped as any).dir).toBe('row')
    expect((swapped as any).ratio).toBe(0.35)
  })

  it('swaps non-adjacent leaves across a nested 3-card tree preserving every split node', () => {
    let t = insertSplit(null, 'x', 'a', 'row')
    t = insertSplit(t, 'a', 'b', 'row')
    const rootId = (t as any).id
    t = setRatio(t, rootId, 0.4)
    t = insertSplit(t, 'b', 'c', 'column')
    const innerId = (t as any).b.id
    t = setRatio(t, innerId, 0.7)

    const swapped = swapLeaves(t, 'a', 'c')
    expect(leaves(swapped)).toEqual(['c', 'b', 'a'])
    expect((swapped as any).id).toBe(rootId)
    expect((swapped as any).dir).toBe('row')
    expect((swapped as any).ratio).toBe(0.4)
    expect((swapped as any).b.id).toBe(innerId)
    expect((swapped as any).b.dir).toBe('column')
    expect((swapped as any).b.ratio).toBe(0.7)
  })

  it('returns the original tree reference unchanged on null, identical ids, or missing ids', () => {
    expect(swapLeaves(null, 'a', 'b')).toBeNull()
    let t = insertSplit(null, 'x', 'a', 'row')
    t = insertSplit(t, 'a', 'b', 'row')
    expect(swapLeaves(t, 'a', 'a')).toBe(t)
    expect(swapLeaves(t, 'a', 'missing')).toBe(t)
    expect(swapLeaves(t, 'missing', 'b')).toBe(t)
  })
})

describe('moveLeafToSplit & moveLeafToRootEdge (Issue #290)', () => {
  it('converts a 2-card horizontal row split into vertical column split (top/bottom) and flips row order', () => {
    let t = insertSplit(null, 'x', 'a', 'row')
    t = insertSplit(t, 'a', 'b', 'row')
    // Drag a to bottom of b -> column [b, a]
    const bottom = moveLeafToSplit(t, 'a', 'b', 'bottom')
    expect(bottom).toMatchObject({
      type: 'split',
      dir: 'column',
      ratio: 0.5,
      a: { type: 'leaf', cardId: 'b' },
      b: { type: 'leaf', cardId: 'a' },
    })
    // Drag a to top of b -> column [a, b]
    const top = moveLeafToSplit(t, 'a', 'b', 'top')
    expect(top).toMatchObject({
      type: 'split',
      dir: 'column',
      ratio: 0.5,
      a: { type: 'leaf', cardId: 'a' },
      b: { type: 'leaf', cardId: 'b' },
    })
    // Drag a to right of b -> row [b, a]
    const right = moveLeafToSplit(t, 'a', 'b', 'right')
    expect(right).toMatchObject({
      type: 'split',
      dir: 'row',
      ratio: 0.5,
      a: { type: 'leaf', cardId: 'b' },
      b: { type: 'leaf', cardId: 'a' },
    })
  })

  it('returns the original tree reference unchanged (no-op) when moveLeafToSplit matches current adjacent layout or invalid inputs', () => {
    expect(moveLeafToSplit(null, 'a', 'b', 'left')).toBeNull()
    let t = insertSplit(null, 'x', 'a', 'row')
    t = insertSplit(t, 'a', 'b', 'row')
    // [a | b]: placing a on left of b or b on right of a is already equivalent
    expect(moveLeafToSplit(t, 'a', 'b', 'left')).toBe(t)
    expect(moveLeafToSplit(t, 'b', 'a', 'right')).toBe(t)
    expect(moveLeafToSplit(t, 'a', 'a', 'bottom')).toBe(t)
    expect(moveLeafToSplit(t, 'a', 'missing', 'bottom')).toBe(t)
    expect(moveLeafToSplit(t, 'missing', 'b', 'bottom')).toBe(t)
  })

  it('collapses old parent split in a 3-card nested tree without leaving empty splits', () => {
    let t = insertSplit(null, 'x', 'a', 'row')
    t = insertSplit(t, 'a', 'b', 'row')
    t = insertSplit(t, 'b', 'c', 'column')
    // Tree is row(a, column(b, c)). Move c to top of a -> row(column(c, a), b).
    const next = moveLeafToSplit(t, 'c', 'a', 'top')
    expect(leaves(next)).toEqual(['c', 'a', 'b'])
    expect(next).toMatchObject({
      type: 'split',
      dir: 'row',
      a: {
        type: 'split',
        dir: 'column',
        ratio: 0.5,
        a: { type: 'leaf', cardId: 'c' },
        b: { type: 'leaf', cardId: 'a' },
      },
      b: { type: 'leaf', cardId: 'b' },
    })
  })

  it('moveLeafToRootEdge docks a leaf across existing splits at all 4 root edges and no-ops when already at that edge', () => {
    expect(moveLeafToRootEdge(null, 'a', 'bottom')).toBeNull()
    const single = leaf('a')
    expect(moveLeafToRootEdge(single, 'a', 'bottom')).toBe(single)

    let t = insertSplit(null, 'x', 'a', 'row')
    t = insertSplit(t, 'a', 'b', 'row')
    t = insertSplit(t, 'b', 'c', 'column')
    // Root is row(a, column(b, c)): a is already root left edge -> no-op
    expect(moveLeafToRootEdge(t, 'a', 'left')).toBe(t)
    expect(moveLeafToRootEdge(t, 'missing', 'bottom')).toBe(t)

    // Dock c to full-width bottom root edge -> column(row(a, b), c)
    const dockedBottom = moveLeafToRootEdge(t, 'c', 'bottom')
    expect(leaves(dockedBottom)).toEqual(['a', 'b', 'c'])
    expect(dockedBottom).toMatchObject({
      type: 'split',
      dir: 'column',
      ratio: 0.5,
      a: {
        type: 'split',
        dir: 'row',
        a: { type: 'leaf', cardId: 'a' },
        b: { type: 'leaf', cardId: 'b' },
      },
      b: { type: 'leaf', cardId: 'c' },
    })
    // Docking c to bottom again is now an exact root no-op
    expect(moveLeafToRootEdge(dockedBottom, 'c', 'bottom')).toBe(dockedBottom)

    // Dock c to full-height right root edge -> row(row(a, b), c)
    const dockedRight = moveLeafToRootEdge(dockedBottom, 'c', 'right')
    expect(dockedRight).toMatchObject({
      type: 'split',
      dir: 'row',
      ratio: 0.5,
      b: { type: 'leaf', cardId: 'c' },
    })
    expect(leaves(dockedRight)).toEqual(['a', 'b', 'c'])
  })
})
