// Fuzzy matching for the command palette (§7.1): subsequence match with
// bonuses for word starts and consecutive characters, case-insensitive.
// Pure — unit-tested, including a 10k-file throughput benchmark.

export interface FuzzyScore {
  /** Higher is better; -1 means no match. */
  score: number
  /** Matched character indices in the target (for highlighting). */
  indices: number[]
}

function isWordStart(text: string, i: number): boolean {
  if (i === 0) return true
  const prev = text[i - 1]
  return prev === ' ' || prev === '/' || prev === '-' || prev === '_' || prev === '.'
}

/** Scores `query` against a single target string. -1 if not a subsequence. */
export function fuzzyScore(query: string, target: string): FuzzyScore {
  if (!query) return { score: 0, indices: [] }
  const q = query.toLowerCase()
  const t = target.toLowerCase()
  const indices: number[] = []
  let qi = 0
  let score = 0
  let consecutive = 0
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      indices.push(ti)
      score += 1
      if (isWordStart(t, ti)) score += 3
      if (consecutive > 0) score += 2 * consecutive
      consecutive++
      qi++
    } else {
      consecutive = 0
    }
  }
  if (qi < q.length) return { score: -1, indices: [] }
  // Shorter targets rank higher on ties; leading matches rank higher.
  score -= indices.length > 0 ? indices[0] * 0.01 : 0
  score -= (t.length - q.length) * 0.005
  return { score, indices }
}

/** Best score over several candidate strings (title, keywords, relPath). */
export function fuzzyScoreAny(query: string, targets: (string | undefined)[]): FuzzyScore {
  let best: FuzzyScore = { score: -1, indices: [] }
  for (const target of targets) {
    if (!target) continue
    const s = fuzzyScore(query, target)
    if (s.score > best.score) best = s
  }
  return best
}

export interface ScoredItem<T> {
  item: T
  score: number
  indices: number[]
}

/** Scores and filters items, best first; ties broken by original order. */
export function fuzzyFilter<T>(
  query: string,
  items: T[],
  targets: (item: T) => (string | undefined)[],
): ScoredItem<T>[] {
  if (!query) return items.map((item) => ({ item, score: 0, indices: [] }))
  const out: ScoredItem<T>[] = []
  for (let i = 0; i < items.length; i++) {
    const s = fuzzyScoreAny(query, targets(items[i]))
    if (s.score >= 0) out.push({ item: items[i], score: s.score, indices: s.indices })
  }
  out.sort((a, b) => b.score - a.score)
  return out
}
