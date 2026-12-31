// @vitest-environment jsdom
// Unit tests for pure left icon rail order model & localStorage fallback (Issue #322).
import { beforeEach, describe, expect, it } from 'vitest'
import {
  computeRailDropSlot,
  DEFAULT_RAIL_ORDER,
  normalizeRailOrder,
  RAIL_ORDER_STORAGE_KEY,
  readStoredRailOrder,
  reorderRailItems,
  writeStoredRailOrder,
  type RailItemRect,
  type RailPanelId,
} from './iconRailOrder'

describe('iconRailOrder pure model (Issue #322)', () => {
  beforeEach(() => {
    window.localStorage.removeItem(RAIL_ORDER_STORAGE_KEY)
  })

  it('normalizes empty, null, non-array, duplicate, unknown, and partial inputs', () => {
    expect(normalizeRailOrder(null)).toEqual(['home', 'search', 'sessions', 'git', 'codex'])
    expect(normalizeRailOrder(undefined)).toEqual(['home', 'search', 'sessions', 'git', 'codex'])
    expect(normalizeRailOrder('git')).toEqual(['home', 'search', 'sessions', 'git', 'codex'])
    expect(normalizeRailOrder({})).toEqual(['home', 'search', 'sessions', 'git', 'codex'])
    expect(normalizeRailOrder([])).toEqual(['home', 'search', 'sessions', 'git', 'codex'])

    // Deduplicates, drops unknown values, appends missing canonical IDs in default order
    expect(normalizeRailOrder(['git', 'unknown', 'git', 42, 'search'])).toEqual([
      'git',
      'search',
      'home',
      'sessions',
      'codex',
    ])

    // Backward-compatible with legacy 4-panel order (appends newly added 'codex')
    expect(normalizeRailOrder(['sessions', 'git', 'search', 'home'])).toEqual([
      'sessions',
      'git',
      'search',
      'home',
      'codex',
    ])
  })

  it('reorders items immutably, clamps bounds, and returns same reference on no-op or invalid ID', () => {
    const base: RailPanelId[] = [...DEFAULT_RAIL_ORDER]

    // Move forward (home -> index 2)
    const movedForward = reorderRailItems(base, 'home', 2)
    expect(movedForward).toEqual(['search', 'sessions', 'home', 'git', 'codex'])
    expect(base).toEqual(['home', 'search', 'sessions', 'git', 'codex']) // original untouched

    // Move backward (git -> index 0)
    expect(reorderRailItems(base, 'git', 0)).toEqual(['git', 'home', 'search', 'sessions', 'codex'])

    // Clamp negative & overflowing indices
    expect(reorderRailItems(base, 'sessions', -10)).toEqual([
      'sessions',
      'home',
      'search',
      'git',
      'codex',
    ])
    expect(reorderRailItems(base, 'home', 99)).toEqual([
      'search',
      'sessions',
      'git',
      'codex',
      'home',
    ])

    // Same-index no-op returns exact same array reference
    expect(reorderRailItems(base, 'search', 1)).toBe(base)
    expect(reorderRailItems(base, 'home', -5)).toBe(base)
    expect(reorderRailItems(base, 'codex', 99)).toBe(base)

    // Invalid ID or non-finite index returns exact same array reference
    expect(reorderRailItems(base, 'bogus' as RailPanelId, 0)).toBe(base)
    expect(reorderRailItems(base, 'home', Number.NaN)).toBe(base)
  })

  it('computes vertical drop slots accurately without flickering on own slot', () => {
    const rects: RailItemRect[] = [
      { id: 'home', top: 10, height: 30 }, // mid 25
      { id: 'search', top: 46, height: 30 }, // mid 61
      { id: 'sessions', top: 82, height: 30 }, // mid 97
      { id: 'git', top: 118, height: 30 }, // mid 133
    ]

    // Hovering own slot -> null (no-op)
    expect(computeRailDropSlot(rects, 'home', 12)).toBeNull()
    expect(computeRailDropSlot(rects, 'home', 50)).toBeNull()

    // Dragging `home` down past `search` midpoint -> after `search`, insertIndex 1
    expect(computeRailDropSlot(rects, 'home', 65)).toEqual({
      insertIndex: 1,
      targetId: 'search',
      position: 'after',
    })

    // Dragging `home` past `git` midpoint -> after `git`, insertIndex 3
    expect(computeRailDropSlot(rects, 'home', 160)).toEqual({
      insertIndex: 3,
      targetId: 'git',
      position: 'after',
    })

    // Dragging `git` up past `sessions` midpoint -> before `sessions`, insertIndex 2
    expect(computeRailDropSlot(rects, 'git', 90)).toEqual({
      insertIndex: 2,
      targetId: 'sessions',
      position: 'before',
    })

    // Dragging `git` above `home` midpoint -> before `home`, insertIndex 0
    expect(computeRailDropSlot(rects, 'git', 5)).toEqual({
      insertIndex: 0,
      targetId: 'home',
      position: 'before',
    })
  })

  it('persists and recovers rail order via localStorage cleanly', () => {
    expect(readStoredRailOrder()).toEqual(['home', 'search', 'sessions', 'git', 'codex'])

    writeStoredRailOrder(['git', 'sessions', 'home', 'search', 'codex'])
    expect(readStoredRailOrder()).toEqual(['git', 'sessions', 'home', 'search', 'codex'])

    // Corrupt JSON gracefully falls back to default
    window.localStorage.setItem(RAIL_ORDER_STORAGE_KEY, '{corrupt')
    expect(readStoredRailOrder()).toEqual(['home', 'search', 'sessions', 'git', 'codex'])
  })
})
