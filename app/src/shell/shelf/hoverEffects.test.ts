import { describe, it, expect } from 'vitest'
import { fanTransforms, pulloutTransforms } from './shelfModel'

describe('fanTransforms (§5.6)', () => {
  it('spreads symmetrically from the center', () => {
    const t = fanTransforms(5, null, 800)
    expect(t[0].shiftY).toBeLessThan(0) // top moves up
    expect(t[4].shiftY).toBeGreaterThan(0) // bottom moves down
    expect(t[2].shiftY).toBeCloseTo(0) // center stays
    expect(Math.abs(t[0].shiftY)).toBeCloseTo(Math.abs(t[4].shiftY))
  })
  it('never exceeds the stage height (min 4px overlap)', () => {
    const t = fanTransforms(20, null, 300)
    const step = 44 - 4 // max spread step
    expect(Math.abs(t[19].shiftY - t[0].shiftY)).toBeLessThanOrEqual(step * 19 + 1)
  })
  it('tilt eases to -10 for all', () => {
    for (const tr of fanTransforms(4, null, 800)) expect(tr.tiltDeg).toBe(-10)
  })
  it('selected scales 1.24 and shifts left 4px', () => {
    const t = fanTransforms(3, 1, 800)
    expect(t[1].scale).toBe(1.24)
    expect(t[1].shiftX).toBe(-4)
    expect(t[0].scale).toBe(1)
  })
})

describe('pulloutTransforms (§5.6)', () => {
  it('selected slides 30px left, scales 1.14, flattens; others untouched', () => {
    const t = pulloutTransforms(4, 2)
    expect(t[2]).toEqual({ scale: 1.14, tiltDeg: 0, shiftY: 0, shiftX: -30 })
    expect(t[0]).toEqual({ scale: 1, tiltDeg: -24, shiftY: 0, shiftX: 0 })
    expect(t[1].shiftX).toBe(0)
    expect(t[3].shiftX).toBe(0)
  })
  it('no selection → all base', () => {
    for (const tr of pulloutTransforms(3, null)) expect(tr.shiftX).toBe(0)
  })
})
