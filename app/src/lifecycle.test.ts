import { describe, it, expect } from 'vitest'
import { decideLeave } from './lifecycle'

describe('decideLeave', () => {
  it('clean document leaves regardless of choice', () => {
    expect(decideLeave(false, null, null)).toBe('leave')
    expect(decideLeave(false, 'cancel', null)).toBe('leave')
  })
  it('dirty + save → save first, then follow save outcome', () => {
    expect(decideLeave(true, 'save', null)).toBe('save-then-leave')
    expect(decideLeave(true, 'save', true)).toBe('leave')
    expect(decideLeave(true, 'save', false)).toBe('abort')
  })
  it('dirty + discard → leave', () => {
    expect(decideLeave(true, 'discard', null)).toBe('leave')
  })
  it('dirty + cancel → abort', () => {
    expect(decideLeave(true, 'cancel', null)).toBe('abort')
  })
})
