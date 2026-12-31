// @vitest-environment jsdom
// Unit tests for pure left icon rail order model & localStorage fallback (Issue #322).
import { beforeEach, describe, expect, it } from 'vitest'
import {
  AGENT_ENGINE_STORAGE_KEY,
  computeRailDropSlot,
  DEFAULT_RAIL_ORDER,
  extractLegacyAgentEngine,
  mapLegacyRailPanelId,
  moveRailPanel,
  normalizeDualRailOrder,
  normalizeRailOrder,
  RAIL_ORDER_STORAGE_KEY,
  readStoredAgentEngine,
  readStoredDualRailOrder,
  readStoredRailOrder,
  reorderRailItems,
  resolveRailDragTarget,
  RIGHT_RAIL_ORDER_STORAGE_KEY,
  writeStoredAgentEngine,
  writeStoredDualRailOrder,
  writeStoredRailOrder,
  type RailItemRect,
  type RailPanelId,
} from './iconRailOrder'

describe('iconRailOrder pure model (Issues #322, #325 & #352)', () => {
  beforeEach(() => {
    window.localStorage.removeItem(RAIL_ORDER_STORAGE_KEY)
    window.localStorage.removeItem(RIGHT_RAIL_ORDER_STORAGE_KEY)
    window.localStorage.removeItem(AGENT_ENGINE_STORAGE_KEY)
  })

  it('normalizes empty, null, non-array, duplicate, unknown, partial, and legacy inputs', () => {
    const expectedAll = ['home', 'search', 'sessions', 'git', 'agent']
    expect(normalizeRailOrder(null)).toEqual(expectedAll)
    expect(normalizeRailOrder(undefined)).toEqual(expectedAll)
    expect(normalizeRailOrder('git')).toEqual(expectedAll)
    expect(normalizeRailOrder({})).toEqual(expectedAll)
    expect(normalizeRailOrder([])).toEqual(expectedAll)

    // Legacy 4-panel input auto-appends unified 'agent'
    expect(normalizeRailOrder(['home', 'search', 'sessions', 'git'])).toEqual(expectedAll)

    // Legacy 6-panel input collapses 'codex' + 'antigravity' into single deduplicated 'agent'
    expect(
      normalizeRailOrder(['home', 'search', 'sessions', 'git', 'codex', 'antigravity']),
    ).toEqual(expectedAll)
    expect(
      normalizeRailOrder(['sessions', 'git', 'antigravity', 'search', 'home', 'codex']),
    ).toEqual(['sessions', 'git', 'agent', 'search', 'home'])

    // Deduplicates, drops unknown values, appends missing canonical IDs in default order
    expect(normalizeRailOrder(['git', 'unknown', 'git', 42, 'search'])).toEqual([
      'git',
      'search',
      'home',
      'sessions',
      'agent',
    ])

    // Preserves valid full 5-panel permutation
    expect(normalizeRailOrder(['sessions', 'git', 'agent', 'search', 'home'])).toEqual([
      'sessions',
      'git',
      'agent',
      'search',
      'home',
    ])

    // Backward-compatible with legacy 4-panel custom order (appends 'agent')
    expect(normalizeRailOrder(['sessions', 'git', 'search', 'home'])).toEqual([
      'sessions',
      'git',
      'search',
      'home',
      'agent',
    ])
  })

  it('reorders items immutably, clamps bounds, and returns same reference on no-op or invalid ID', () => {
    const base: RailPanelId[] = [...DEFAULT_RAIL_ORDER]

    // Move forward (home -> index 2)
    const movedForward = reorderRailItems(base, 'home', 2)
    expect(movedForward).toEqual(['search', 'sessions', 'home', 'git', 'agent'])
    expect(base).toEqual(['home', 'search', 'sessions', 'git', 'agent']) // original untouched

    // Move backward (git -> index 0)
    expect(reorderRailItems(base, 'git', 0)).toEqual(['git', 'home', 'search', 'sessions', 'agent'])

    // Clamp negative & overflowing indices
    expect(reorderRailItems(base, 'sessions', -10)).toEqual([
      'sessions',
      'home',
      'search',
      'git',
      'agent',
    ])
    expect(reorderRailItems(base, 'home', 99)).toEqual([
      'search',
      'sessions',
      'git',
      'agent',
      'home',
    ])

    // Same-index no-op returns exact same array reference
    expect(reorderRailItems(base, 'search', 1)).toBe(base)
    expect(reorderRailItems(base, 'home', -5)).toBe(base)
    expect(reorderRailItems(base, 'agent', 99)).toBe(base)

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

  it('persists and recovers rail order and activeAgentEngine via localStorage cleanly (Issue #352)', () => {
    expect(readStoredRailOrder()).toEqual(['home', 'search', 'sessions', 'git', 'agent'])

    writeStoredRailOrder(['git', 'sessions', 'home', 'search', 'agent'])
    expect(readStoredRailOrder()).toEqual(['git', 'sessions', 'home', 'search', 'agent'])

    // Corrupt JSON gracefully falls back to default
    window.localStorage.setItem(RAIL_ORDER_STORAGE_KEY, '{corrupt')
    expect(readStoredRailOrder()).toEqual(['home', 'search', 'sessions', 'git', 'agent'])

    // Active agent engine storage round-trip & invalid fallback
    expect(readStoredAgentEngine()).toBe('antigravity')
    writeStoredAgentEngine('codex')
    expect(readStoredAgentEngine()).toBe('codex')
    window.localStorage.setItem(AGENT_ENGINE_STORAGE_KEY, 'unknown-engine')
    expect(readStoredAgentEngine()).toBe('antigravity')

    // Legacy panel ID helpers
    expect(mapLegacyRailPanelId('codex')).toBe('agent')
    expect(mapLegacyRailPanelId('antigravity')).toBe('agent')
    expect(mapLegacyRailPanelId('agent')).toBe('agent')
    expect(mapLegacyRailPanelId('bogus')).toBeNull()
    expect(extractLegacyAgentEngine('codex')).toBe('codex')
    expect(extractLegacyAgentEngine('antigravity')).toBe('antigravity')
    expect(extractLegacyAgentEngine('agent')).toBeNull()
  })

  it('normalizes dual-sidebar orders deduplicating across left/right and preserving right-docked legacy agents (Issues #325 & #352)', () => {
    // Legacy single-rail input (right undefined) keeps all 5 on left and empty right
    expect(normalizeDualRailOrder(['git', 'home'], undefined)).toEqual({
      left: ['git', 'home', 'search', 'sessions', 'agent'],
      right: [],
    })

    // Legacy 4-panel dual split automatically appends unified 'agent' to left
    expect(normalizeDualRailOrder(['home', 'search'], ['git', 'sessions'])).toEqual({
      left: ['home', 'search', 'agent'],
      right: ['git', 'sessions'],
    })

    // Legacy right-docked codex/antigravity stays docked on the right rail instead of jumping left!
    expect(
      normalizeDualRailOrder(['home', 'search', 'sessions', 'git', 'antigravity'], ['codex']),
    ).toEqual({
      left: ['home', 'search', 'sessions', 'git'],
      right: ['agent'],
    })
    expect(
      normalizeDualRailOrder(['home', 'search', 'sessions'], ['git', 'antigravity', 'codex']),
    ).toEqual({
      left: ['home', 'search', 'sessions'],
      right: ['git', 'agent'],
    })

    // Cross-side duplicate + unknown IDs + missing canonical IDs -> left wins duplicate, missing appended to left
    expect(normalizeDualRailOrder(['home', 'bogus'], ['home', 'git', 'nope', 'git'])).toEqual({
      left: ['home', 'search', 'sessions', 'agent'],
      right: ['git'],
    })

    // localStorage dual round-trip + legacy single-key compatibility
    window.localStorage.setItem(RAIL_ORDER_STORAGE_KEY, JSON.stringify(['search', 'home']))
    expect(readStoredDualRailOrder()).toEqual({
      left: ['search', 'home', 'sessions', 'git', 'agent'],
      right: [],
    })

    writeStoredDualRailOrder({
      left: ['home', 'search', 'agent'],
      right: ['git', 'sessions'],
    })
    expect(readStoredDualRailOrder()).toEqual({
      left: ['home', 'search', 'agent'],
      right: ['git', 'sessions'],
    })
  })

  it('moves panels across left/right sides and resolves cross-side vs same-side drag targets (Issue #325)', () => {
    const base = { left: [...DEFAULT_RAIL_ORDER] as RailPanelId[], right: [] as RailPanelId[] }

    // Left -> Right
    const dockedRight = moveRailPanel(base, 'git', 'right')
    expect(dockedRight).toEqual({
      left: ['home', 'search', 'sessions', 'agent'],
      right: ['git'],
    })

    // Second item Left -> Right at index 0
    const twoRight = moveRailPanel(dockedRight, 'sessions', 'right', 0)
    expect(twoRight).toEqual({
      left: ['home', 'search', 'agent'],
      right: ['sessions', 'git'],
    })

    // Same-side reorder on right
    const reorderedRight = moveRailPanel(twoRight, 'sessions', 'right', 1)
    expect(reorderedRight).toEqual({
      left: ['home', 'search', 'agent'],
      right: ['git', 'sessions'],
    })

    // Same-side no-op returns exact same reference
    expect(moveRailPanel(reorderedRight, 'git', 'right', 0)).toBe(reorderedRight)

    // Right -> Left
    const backLeft = moveRailPanel(reorderedRight, 'git', 'left', 1)
    expect(backLeft).toEqual({
      left: ['home', 'git', 'search', 'agent'],
      right: ['sessions'],
    })

    // Hit-test: dragging from left into right dock zone
    const bodyRect = { left: 0, right: 1200, width: 1200 }
    const leftRects: RailItemRect[] = [
      { id: 'home', top: 10, height: 30 },
      { id: 'search', top: 46, height: 30 },
      { id: 'sessions', top: 82, height: 30 },
    ]
    const rightRects: RailItemRect[] = [{ id: 'git', top: 10, height: 30 }]

    expect(
      resolveRailDragTarget({
        bodyRect,
        sourceSide: 'left',
        draggedId: 'sessions',
        clientX: 1120,
        clientY: 60,
        leftRects,
        rightRects,
      }),
    ).toEqual({
      kind: 'dock',
      side: 'right',
      insertIndex: 1,
      targetId: 'git',
      position: 'after',
    })

    // Dragging from right into left dock zone
    expect(
      resolveRailDragTarget({
        bodyRect,
        sourceSide: 'right',
        draggedId: 'git',
        clientX: 80,
        clientY: 12,
        leftRects,
        rightRects,
      }),
    ).toEqual({
      kind: 'dock',
      side: 'left',
      insertIndex: 0,
      targetId: 'home',
      position: 'before',
    })

    // Dragging vertically on left side resolves same-side reorder
    expect(
      resolveRailDragTarget({
        bodyRect,
        sourceSide: 'left',
        draggedId: 'home',
        clientX: 24,
        clientY: 68,
        leftRects,
        rightRects,
      }),
    ).toEqual({
      kind: 'reorder',
      side: 'left',
      insertIndex: 1,
      targetId: 'search',
      position: 'after',
    })

    // Mid-stage neutral zone: dragging across the center of the editor returns null
    // (must NOT flash or reorder source rail on release)
    expect(
      resolveRailDragTarget({
        bodyRect,
        sourceSide: 'left',
        draggedId: 'home',
        clientX: 520,
        clientY: 68,
        leftRects,
        rightRects,
      }),
    ).toBeNull()

    const twoRightRects: RailItemRect[] = [
      { id: 'git', top: 10, height: 30 },
      { id: 'sessions', top: 46, height: 30 },
    ]
    expect(
      resolveRailDragTarget({
        bodyRect,
        sourceSide: 'right',
        draggedId: 'git',
        clientX: 600,
        clientY: 68,
        leftRects,
        rightRects: twoRightRects,
      }),
    ).toBeNull()

    // Dragging vertically within the right rail corridor reorders right rail
    expect(
      resolveRailDragTarget({
        bodyRect,
        sourceSide: 'right',
        draggedId: 'git',
        clientX: 1175,
        clientY: 68,
        leftRects,
        rightRects: twoRightRects,
      }),
    ).toEqual({
      kind: 'reorder',
      side: 'right',
      insertIndex: 1,
      targetId: 'sessions',
      position: 'after',
    })
  })
})
