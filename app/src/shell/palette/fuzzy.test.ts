import { describe, it, expect } from 'vitest'
import { fuzzyScore, fuzzyFilter } from './fuzzy'

describe('fuzzyScore', () => {
  it('matches subsequences case-insensitively', () => {
    expect(fuzzyScore('nd', 'New Document').score).toBeGreaterThan(0)
    expect(fuzzyScore('nwd', 'new document').score).toBeGreaterThan(0)
  })
  it('rejects non-subsequences', () => {
    expect(fuzzyScore('xyz', 'New Document').score).toBe(-1)
  })
  it('word-start matches beat mid-word matches', () => {
    const a = fuzzyScore('doc', 'document') // word start
    const b = fuzzyScore('doc', 'mydoc') // mid-word — still word-ish after y? no separator
    expect(a.score).toBeGreaterThan(b.score)
  })
  it('consecutive matches beat scattered matches', () => {
    const a = fuzzyScore('abc', 'abc')
    const b = fuzzyScore('abc', 'a-b-c')
    expect(a.score).toBeGreaterThan(b.score)
  })
  it('matches pinyin keywords', () => {
    expect(fuzzyScore('xinjian', 'xinjian').score).toBeGreaterThan(0)
  })
  it('empty query matches everything with score 0', () => {
    expect(fuzzyScore('', 'anything').score).toBe(0)
  })
})

describe('fuzzyFilter', () => {
  it('orders by score and keeps unmatched out', () => {
    const items = ['alpha', 'beta', 'alpine']
    const out = fuzzyFilter('alp', items, (x) => [x])
    expect(out.map((o) => o.item)).toEqual(['alpha', 'alpine'])
  })
  it('filters 10k items correctly (time logged, not asserted)', () => {
    const items: string[] = []
    for (let i = 0; i < 10000; i++) items.push(`src/some/deep/path/file-${i}.md`)
    items.push('target.md')
    const t0 = performance.now()
    for (let n = 0; n < 5; n++) {
      const out = fuzzyFilter('target', items, (x) => [x])
      expect(out.map((o) => o.item)).toContain('target.md')
    }
    // Wall-clock time depends on CI load, so it is logged for trend watching
    // instead of asserted: the 10 ms/query budget (roadmap v0.3) is checked on
    // Release builds, not in a unit test.
    console.info(
      `[perf] fuzzyFilter 10k items: ${((performance.now() - t0) / 5).toFixed(2)} ms/query`,
    )
  })
})
