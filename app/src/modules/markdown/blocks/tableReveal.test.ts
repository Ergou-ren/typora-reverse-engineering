import { describe, it, expect } from 'vitest'
import { rendererForKind } from './registry'
import type { Block } from './registry'
import './table'

function block(from: number, to: number): Block {
  return { kind: 'table', from, to, lineFrom: from, lineTo: to, data: {} }
}

describe('table reveal policy', () => {
  const reveal = rendererForKind('table')!.reveal!
  it('empty caret inside does not reveal', () => {
    expect(reveal([{ from: 5, to: 5 }], block(0, 20))).toBe(false)
  })
  it('empty caret exactly at boundaries does not reveal', () => {
    expect(reveal([{ from: 0, to: 0 }], block(0, 20))).toBe(false)
    expect(reveal([{ from: 20, to: 20 }], block(0, 20))).toBe(false)
  })
  it('non-empty range inside reveals', () => {
    expect(reveal([{ from: 4, to: 8 }], block(0, 20))).toBe(true)
  })
  it('non-empty range extending outside does not reveal', () => {
    expect(reveal([{ from: 4, to: 25 }], block(0, 20))).toBe(false)
  })
})
