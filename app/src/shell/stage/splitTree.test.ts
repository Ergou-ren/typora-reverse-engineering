import { describe, it, expect, beforeEach } from 'vitest'
import {
  leaf,
  insertSplit,
  removeLeaf,
  replaceLeaf,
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
