import { describe, it, expect } from 'vitest'
import { parseSession, remapTree, treeRefs } from './model'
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
  it('preserves annotations homeTab and falls back on unknown values', () => {
    const s1 = parseSession(
      sessionJson({ sidebar: { open: true, panel: 'home', homeTab: 'annotations' } }),
    )
    expect(s1?.sidebar.homeTab).toBe('annotations')
    const s2 = parseSession(
      sessionJson({ sidebar: { open: true, panel: 'home', homeTab: 'unknown' } }),
    )
    expect(s2?.sidebar.homeTab).toBe('files')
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
