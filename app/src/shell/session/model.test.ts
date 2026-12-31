import { describe, it, expect } from 'vitest'
import { parseSession, remapTree, treeRefs } from './model'
import { captureSession } from './save'
import { getUi, setUi } from '../uiStore'
import type { CardManager } from '../cardManager'
import type { StageNode } from '../stage/splitTree'

const tree: StageNode = {
  type: 'split',
  id: 'split-1',
  dir: 'row',
  ratio: 0.4,
  a: { type: 'leaf', cardId: 'c1' },
  b: {
    type: 'split',
    id: 'split-2',
    dir: 'column',
    ratio: 0.5,
    a: { type: 'leaf', cardId: 'c2' },
    b: { type: 'leaf', cardId: 'c3' },
  },
}

function sessionJson(overrides: object = {}): string {
  return JSON.stringify({
    version: 1,
    workspaceRoot: '/ws',
    sidebar: { open: true, panel: 'home', homeTab: 'files' },
    stage: tree,
    shelf: ['c4'],
    focused: 'c2',
    cards: {
      c1: { path: '/ws/a.md', mode: 'hybrid', scrollTopLine: 5, selectionHead: 42 },
      c2: { path: '/ws/b.md', mode: 'source', scrollTopLine: 1, selectionHead: 0 },
    },
    ...overrides,
  })
}

describe('parseSession', () => {
  it('parses a valid legacy session without kind as markdown', () => {
    const s = parseSession(sessionJson())
    expect(s?.workspaceRoot).toBe('/ws')
    expect(s?.focused).toBe('c2')
    expect(s?.cards.c1.kind).toBe('markdown')
    expect(s?.cards.c2.kind).toBe('markdown')
    expect(s?.cards.c1.mode).toBe('hybrid')
    expect(s?.cards.c2.mode).toBe('source')
    expect(s?.cards.c1.scrollTopLine).toBe(5)
  })
  it('preserves explicit non-markdown card kinds', () => {
    const s = parseSession(
      sessionJson({
        cards: {
          c1: { kind: 'markdown', path: '/ws/a.md', mode: 'source', scrollTopLine: 3 },
          c2: { kind: 'fake', path: '/ws/demo.fake' },
        },
      }),
    )
    expect(s?.cards.c1).toEqual({
      kind: 'markdown',
      path: '/ws/a.md',
      mode: 'source',
      scrollTopLine: 3,
      selectionHead: 0,
    })
    expect(s?.cards.c2).toEqual({
      kind: 'fake',
      path: '/ws/demo.fake',
    })
  })
  it('rejects wrong version', () => {
    expect(parseSession(sessionJson({ version: 2 }))).toBeNull()
  })
  it('rejects corrupt json', () => {
    expect(parseSession('{{{')).toBeNull()
  })
  it('drops cards without a path but keeps others', () => {
    const s = parseSession(
      sessionJson({
        cards: {
          c1: { path: '/x.md', mode: 'hybrid', scrollTopLine: 1, selectionHead: 0 },
          bad: { mode: 'hybrid' },
        },
      }),
    )
    expect(Object.keys(s!.cards)).toEqual(['c1'])
  })
  it('clamps ratios outside 20-80%', () => {
    const bad = JSON.parse(sessionJson())
    bad.stage.ratio = 0.05
    const s = parseSession(JSON.stringify(bad))
    expect(s).not.toBeNull()
    expect((s!.stage as { ratio: number }).ratio).toBe(0.2)
  })
  it('preserves annotations and backlinks homeTab and falls back on unknown values', () => {
    const s1 = parseSession(
      sessionJson({ sidebar: { open: true, panel: 'home', homeTab: 'annotations' } }),
    )
    expect(s1?.sidebar.homeTab).toBe('annotations')
    const s2 = parseSession(
      sessionJson({ sidebar: { open: true, panel: 'home', homeTab: 'backlinks' } }),
    )
    expect(s2?.sidebar.homeTab).toBe('backlinks')
    const s3 = parseSession(
      sessionJson({ sidebar: { open: true, panel: 'home', homeTab: 'unknown' } }),
    )
    expect(s3?.sidebar.homeTab).toBe('files')
  })
  it('preserves sidebar panel sessions and falls back on unknown panel values (Issue #163)', () => {
    const s1 = parseSession(
      sessionJson({ sidebar: { open: true, panel: 'sessions', homeTab: 'files' } }),
    )
    expect(s1?.sidebar.panel).toBe('sessions')
    const s2 = parseSession(
      sessionJson({ sidebar: { open: true, panel: 'invalid-panel', homeTab: 'files' } }),
    )
    expect(s2?.sidebar.panel).toBe('home')
  })
  it('parses markdown split mode and clamps splitRatio while keeping legacy sessions valid', () => {
    const s = parseSession(
      sessionJson({
        cards: {
          c1: { kind: 'markdown', path: '/ws/a.md', mode: 'split', splitRatio: 0.35 },
          c2: { kind: 'markdown', path: '/ws/b.md', mode: 'split', splitRatio: 0.95 },
          c3: { kind: 'markdown', path: '/ws/c.md', mode: 'split', splitRatio: 0.05 },
        },
      }),
    )
    expect(s?.cards.c1.mode).toBe('split')
    expect(s?.cards.c1.splitRatio).toBe(0.35)
    expect(s?.cards.c1.splitLayout).toBe('left-right')
    expect(s?.cards.c2.splitRatio).toBe(0.8)
    expect(s?.cards.c3.splitRatio).toBe(0.2)
  })
  it('parses all 4 splitLayout values and falls back invalid/legacy values to left-right', () => {
    const s = parseSession(
      sessionJson({
        cards: {
          lr: { kind: 'markdown', path: '/ws/1.md', mode: 'split', splitLayout: 'left-right' },
          tb: { kind: 'markdown', path: '/ws/2.md', mode: 'split', splitLayout: 'top-bottom' },
          rl: { kind: 'markdown', path: '/ws/3.md', mode: 'split', splitLayout: 'right-left' },
          bt: { kind: 'markdown', path: '/ws/4.md', mode: 'hybrid', splitLayout: 'bottom-top' },
          bad: { kind: 'markdown', path: '/ws/5.md', mode: 'split', splitLayout: 'diagonal' },
          legacy: { kind: 'markdown', path: '/ws/6.md', mode: 'split' },
        },
      }),
    )
    expect(s?.cards.lr.splitLayout).toBe('left-right')
    expect(s?.cards.tb.splitLayout).toBe('top-bottom')
    expect(s?.cards.rl.splitLayout).toBe('right-left')
    expect(s?.cards.bt.splitLayout).toBe('bottom-top')
    expect(s?.cards.bad.splitLayout).toBe('left-right')
    expect(s?.cards.legacy.splitLayout).toBe('left-right')
  })
  it('parses, clamps, and captures sidebar.width while keeping legacy sessions compatible (Issue #138)', () => {
    const legacy = parseSession(sessionJson())
    expect(legacy?.sidebar.width).toBe(256)

    const valid = parseSession(
      sessionJson({ sidebar: { open: true, panel: 'home', homeTab: 'files', width: 340 } }),
    )
    expect(valid?.sidebar.width).toBe(340)

    const tooSmall = parseSession(
      sessionJson({ sidebar: { open: true, panel: 'home', homeTab: 'files', width: 80 } }),
    )
    expect(tooSmall?.sidebar.width).toBe(160)

    const tooLarge = parseSession(
      sessionJson({ sidebar: { open: true, panel: 'home', homeTab: 'files', width: 999 } }),
    )
    expect(tooLarge?.sidebar.width).toBe(480)

    const invalid = parseSession(
      sessionJson({ sidebar: { open: true, panel: 'home', homeTab: 'files', width: 'wide' } }),
    )
    expect(invalid?.sidebar.width).toBe(256)

    const prev = getUi().sidebarWidth
    try {
      setUi({ sidebarWidth: 332 })
      const fakeManager = {
        cards: [],
        tree: null,
        shelf: [],
        focused: null,
      } as unknown as CardManager
      const captured = captureSession(fakeManager, { x: 0, y: 0, w: 1200, h: 800 })
      expect(captured.sidebar.width).toBe(332)
    } finally {
      setUi({ sidebarWidth: prev })
    }
  })

  it('parses, normalizes, and captures sidebar.railOrder while keeping legacy sessions compatible (Issues #322 & #352)', () => {
    const legacy = parseSession(sessionJson())
    expect(legacy?.sidebar.railOrder).toEqual(['home', 'search', 'sessions', 'git', 'agent'])

    const custom = parseSession(
      sessionJson({
        sidebar: {
          open: true,
          panel: 'antigravity',
          homeTab: 'files',
          railOrder: ['git', 'sessions', 'codex', 'antigravity', 'home', 'search'],
        },
      }),
    )
    expect(custom?.sidebar.panel).toBe('agent')
    expect(custom?.sidebar.activeAgentEngine).toBe('antigravity')
    expect(custom?.sidebar.railOrder).toEqual(['git', 'sessions', 'agent', 'home', 'search'])

    const customCodex = parseSession(
      sessionJson({
        sidebar: {
          open: true,
          panel: 'codex',
          homeTab: 'files',
          railOrder: ['git', 'sessions', 'home', 'search'],
        },
      }),
    )
    expect(customCodex?.sidebar.panel).toBe('agent')
    expect(customCodex?.sidebar.activeAgentEngine).toBe('codex')
    expect(customCodex?.sidebar.railOrder).toEqual(['git', 'sessions', 'home', 'search', 'agent'])

    const dirty = parseSession(
      sessionJson({
        sidebar: {
          open: true,
          panel: 'home',
          homeTab: 'files',
          railOrder: ['sessions', 'bogus', 'sessions'],
        },
      }),
    )
    expect(dirty?.sidebar.railOrder).toEqual(['sessions', 'home', 'search', 'git', 'agent'])

    const prevOrder = getUi().sidebarRailOrder
    try {
      setUi({ sidebarRailOrder: ['git', 'home', 'sessions', 'search', 'agent'] })
      const fakeManager = {
        cards: [],
        tree: null,
        shelf: [],
        focused: null,
      } as unknown as CardManager
      const captured = captureSession(fakeManager, { x: 0, y: 0, w: 1200, h: 800 })
      expect(captured.sidebar.railOrder).toEqual(['git', 'home', 'sessions', 'search', 'agent'])

      const roundTripped = parseSession(JSON.stringify(captured))
      expect(roundTripped?.sidebar.railOrder).toEqual([
        'git',
        'home',
        'sessions',
        'search',
        'agent',
      ])
    } finally {
      setUi({ sidebarRailOrder: prevOrder })
    }
  })

  it('persists, restores, and sanitizes dual-sidebar rightRailOrder/rightPanel/rightOpen/rightWidth & legacy agent migration (Issues #325 & #352)', () => {
    // Legacy session without right fields -> right sidebar hidden
    const legacy = parseSession(sessionJson())
    expect(legacy?.sidebar.rightRailOrder).toEqual([])
    expect(legacy?.sidebar.rightOpen).toBe(false)
    expect(legacy?.sidebar.rightPanel).toBeNull()
    expect(legacy?.sidebar.rightWidth).toBe(256)
    expect(legacy?.sidebar.activeAgentEngine).toBe('antigravity')

    // Legacy right-docked codex session migrates cleanly to right-docked 'agent' + activeAgentEngine='codex'
    const legacyRightCodex = parseSession(
      sessionJson({
        sidebar: {
          open: true,
          panel: 'home',
          homeTab: 'files',
          railOrder: ['home', 'search', 'sessions', 'git', 'antigravity'],
          rightRailOrder: ['codex'],
          rightOpen: true,
          rightPanel: 'codex',
          rightWidth: 300,
        },
      }),
    )
    expect(legacyRightCodex?.sidebar.railOrder).toEqual(['home', 'search', 'sessions', 'git'])
    expect(legacyRightCodex?.sidebar.rightRailOrder).toEqual(['agent'])
    expect(legacyRightCodex?.sidebar.rightPanel).toBe('agent')
    expect(legacyRightCodex?.sidebar.activeAgentEngine).toBe('codex')

    // Custom dual-sidebar session (legacy 4-panel left+right auto-appends unified 'agent' to left)
    const dual = parseSession(
      sessionJson({
        sidebar: {
          open: true,
          panel: 'home',
          homeTab: 'files',
          railOrder: ['home', 'search'],
          rightRailOrder: ['git', 'sessions'],
          rightOpen: true,
          rightPanel: 'sessions',
          rightWidth: 320,
        },
      }),
    )
    expect(dual?.sidebar.railOrder).toEqual(['home', 'search', 'agent'])
    expect(dual?.sidebar.rightRailOrder).toEqual(['git', 'sessions'])
    expect(dual?.sidebar.rightOpen).toBe(true)
    expect(dual?.sidebar.rightPanel).toBe('sessions')
    expect(dual?.sidebar.rightWidth).toBe(320)

    // Sanitization: duplicate across sides, invalid rightPanel, out-of-range rightWidth, invalid activeAgentEngine
    const sanitized = parseSession(
      sessionJson({
        sidebar: {
          open: true,
          panel: 'git',
          homeTab: 'files',
          leftRailOrder: ['home', 'search'],
          rightRailOrder: ['home', 'git', 'unknown'],
          rightOpen: true,
          rightPanel: 'home',
          rightWidth: 999,
          activeAgentEngine: 'invalid-engine',
        },
      }),
    )
    expect(sanitized?.sidebar.railOrder).toEqual(['home', 'search', 'sessions', 'agent'])
    expect(sanitized?.sidebar.rightRailOrder).toEqual(['git'])
    expect(sanitized?.sidebar.panel).toBe('home') // 'git' moved to right, fell back to left[0]
    expect(sanitized?.sidebar.rightPanel).toBe('git')
    expect(sanitized?.sidebar.rightWidth).toBe(480)
    expect(sanitized?.sidebar.activeAgentEngine).toBe('antigravity')

    // Round-trip via captureSession including activeAgentEngine
    const prevUi = getUi()
    try {
      setUi({
        sidebarRailOrder: ['home', 'search', 'agent'],
        rightRailOrder: ['git', 'sessions'],
        rightSidebarOpen: true,
        rightSidebarPanel: 'git',
        rightSidebarWidth: 312,
        activeAgentEngine: 'codex',
      })
      const fakeManager = {
        cards: [],
        tree: null,
        shelf: [],
        focused: null,
      } as unknown as CardManager
      const captured = captureSession(fakeManager, { x: 0, y: 0, w: 1400, h: 900 })
      expect(captured.sidebar.railOrder).toEqual(['home', 'search', 'agent'])
      expect(captured.sidebar.rightRailOrder).toEqual(['git', 'sessions'])
      expect(captured.sidebar.rightOpen).toBe(true)
      expect(captured.sidebar.rightPanel).toBe('git')
      expect(captured.sidebar.rightWidth).toBe(312)
      expect(captured.sidebar.activeAgentEngine).toBe('codex')

      const reparsed = parseSession(JSON.stringify(captured))
      expect(reparsed?.sidebar.rightRailOrder).toEqual(['git', 'sessions'])
      expect(reparsed?.sidebar.rightOpen).toBe(true)
      expect(reparsed?.sidebar.rightPanel).toBe('git')
      expect(reparsed?.sidebar.rightWidth).toBe(312)
      expect(reparsed?.sidebar.activeAgentEngine).toBe('codex')
    } finally {
      setUi({
        sidebarRailOrder: prevUi.sidebarRailOrder,
        rightRailOrder: prevUi.rightRailOrder,
        rightSidebarOpen: prevUi.rightSidebarOpen,
        rightSidebarPanel: prevUi.rightSidebarPanel,
        rightSidebarWidth: prevUi.rightSidebarWidth,
        activeAgentEngine: prevUi.activeAgentEngine,
      })
    }
  })

  it('parses, normalizes, and captures shelfDock while keeping legacy sessions compatible (Issue #326)', () => {
    const legacy = parseSession(sessionJson())
    expect(legacy?.shelfDock).toEqual({
      dock: 'right',
      edgeOffsetRatio: 0.5,
      floatingPos: { xRatio: 0.5, yRatio: 0.5 },
    })

    const dockedTop = parseSession(
      sessionJson({
        shelfDock: {
          dock: 'top',
          edgeOffsetRatio: 0.35,
          floatingPos: { xRatio: 0.2, yRatio: 0.8 },
        },
      }),
    )
    expect(dockedTop?.shelfDock).toEqual({
      dock: 'top',
      edgeOffsetRatio: 0.35,
      floatingPos: { xRatio: 0.2, yRatio: 0.8 },
    })

    const invalid = parseSession(
      sessionJson({
        shelfDock: {
          dock: 'bogus-edge',
          edgeOffsetRatio: -9,
          floatingPos: { xRatio: 42, yRatio: 'bad' },
        },
      }),
    )
    expect(invalid?.shelfDock).toEqual({
      dock: 'right',
      edgeOffsetRatio: 0,
      floatingPos: { xRatio: 1, yRatio: 0.5 },
    })

    const prevDock = getUi().shelfDock
    try {
      setUi({
        shelfDock: {
          dock: 'floating',
          edgeOffsetRatio: 0.5,
          floatingPos: { xRatio: 0.42, yRatio: 0.64 },
        },
      })
      const fakeManager = {
        cards: [],
        tree: null,
        shelf: [],
        focused: null,
      } as unknown as CardManager
      const captured = captureSession(fakeManager, { x: 0, y: 0, w: 1200, h: 800 })
      expect(captured.shelfDock).toEqual({
        dock: 'floating',
        edgeOffsetRatio: 0.5,
        floatingPos: { xRatio: 0.42, yRatio: 0.64 },
      })
      const roundTripped = parseSession(JSON.stringify(captured))
      expect(roundTripped?.shelfDock).toEqual(captured.shelfDock)
    } finally {
      setUi({ shelfDock: prevDock })
    }
  })
})

describe('treeRefs', () => {
  it('lists leaf refs in order', () => {
    expect(treeRefs(tree)).toEqual(['c1', 'c2', 'c3'])
  })
})

describe('remapTree', () => {
  it('maps ids and keeps structure when nothing drops', () => {
    const out = remapTree(tree, (r) => `new-${r}`)
    expect(treeRefs(out)).toEqual(['new-c1', 'new-c2', 'new-c3'])
    expect((out as { ratio: number }).ratio).toBe(0.4)
  })
  it('drops missing leaves and collapses the parent split', () => {
    const out = remapTree(tree, (r) => (r === 'c3' ? null : `new-${r}`))
    // c3 gone ⇒ inner split collapses to just c2's leaf
    expect(treeRefs(out)).toEqual(['new-c1', 'new-c2'])
    const root = out as Extract<StageNode, { type: 'split' }>
    expect(root.b.type).toBe('leaf')
  })
  it('returns null when everything drops', () => {
    expect(remapTree(tree, () => null)).toBeNull()
  })
})
