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
