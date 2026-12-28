// Binary split tree for the stage (workbench-ui-design §4.3): leaves hold
// card ids, internal nodes split row (left/right) or column (top/bottom)
// with a ratio clamped to 20–80%. Pure — unit-tested without the DOM.

export type SplitDir = 'row' | 'column'

export type DropSide = 'left' | 'right' | 'top' | 'bottom'

export interface LeafNode {
  type: 'leaf'
  cardId: string
}

export interface SplitNode {
  type: 'split'
  id: string
  dir: SplitDir
  ratio: number // fraction of space for child `a`, 0.2–0.8
  a: StageNode
  b: StageNode
}

export type StageNode = LeafNode | SplitNode

let splitCounter = 0
function nextSplitId(): string {
  return `split-${++splitCounter}`
}

export function leaf(cardId: string): LeafNode {
  return { type: 'leaf', cardId }
}

/** Direction rule (§4.3): width ≥ 1.1 × height ⇒ row (left/right split),
 * else column (top/bottom). */
export function chooseDirection(width: number, height: number): SplitDir {
  return width >= 1.1 * height ? 'row' : 'column'
}

export function clampRatio(r: number): number {
  return Math.min(0.8, Math.max(0.2, r))
}

/** Replaces the leaf for `targetId` with a 50/50 split of target + new card.
 * The existing card keeps side `a`; the new card takes side `b`. No-op when
 * the target isn't in the tree. */
export function insertSplit(
  tree: StageNode | null,
  targetId: string,
  newId: string,
  dir: SplitDir,
): StageNode | null {
  if (!tree) return leaf(newId)
  if (tree.type === 'leaf') {
    if (tree.cardId !== targetId) return tree
    return {
      type: 'split',
      id: nextSplitId(),
      dir,
      ratio: 0.5,
      a: leaf(targetId),
      b: leaf(newId),
    }
  }
  return {
    ...tree,
    a: insertSplit(tree.a, targetId, newId, dir) ?? tree.a,
    b: insertSplit(tree.b, targetId, newId, dir) ?? tree.b,
  }
}

/** Removes a leaf; its sibling takes over the parent split's space (the
 * split node collapses into the sibling subtree). Returns null when the
 * last leaf is removed. */
export function removeLeaf(tree: StageNode | null, cardId: string): StageNode | null {
  if (!tree) return null
  if (tree.type === 'leaf') return tree.cardId === cardId ? null : tree
  const a = removeLeaf(tree.a, cardId)
  const b = removeLeaf(tree.b, cardId)
  if (a === tree.a && b === tree.b) return tree // not found below
  if (!a) return b
  if (!b) return a
  return { ...tree, a, b }
}

/** Replaces one leaf's card with another (replace-open), keeping position. */
export function replaceLeaf(
  tree: StageNode | null,
  oldId: string,
  newId: string,
): StageNode | null {
  if (!tree) return null
  if (tree.type === 'leaf') {
    return tree.cardId === oldId ? leaf(newId) : tree
  }
  return { ...tree, a: replaceLeaf(tree.a, oldId, newId)!, b: replaceLeaf(tree.b, oldId, newId)! }
}

/** Swaps two distinct leaves in place while preserving every internal
 * SplitNode's `id`, `dir`, and `ratio`. Returns the original tree reference
 * unchanged when `tree` is null, `idA === idB`, or either leaf is absent. */
export function swapLeaves(tree: StageNode | null, idA: string, idB: string): StageNode | null {
  if (!tree || idA === idB) return tree
  const all = leaves(tree)
  if (!all.includes(idA) || !all.includes(idB)) return tree
  const visit = (node: StageNode): StageNode => {
    if (node.type === 'leaf') {
      if (node.cardId === idA) return leaf(idB)
      if (node.cardId === idB) return leaf(idA)
      return node
    }
    const a = visit(node.a)
    const b = visit(node.b)
    if (a === node.a && b === node.b) return node
    return { ...node, a, b }
  }
  return visit(tree)
}

function sideToDir(side: DropSide): SplitDir {
  return side === 'left' || side === 'right' ? 'row' : 'column'
}

function isBeforeSide(side: DropSide): boolean {
  return side === 'left' || side === 'top'
}

function isAlreadyAdjacentInOrder(
  node: StageNode,
  firstId: string,
  secondId: string,
  dir: SplitDir,
): boolean {
  if (node.type === 'leaf') return false
  if (
    node.dir === dir &&
    node.a.type === 'leaf' &&
    node.a.cardId === firstId &&
    node.b.type === 'leaf' &&
    node.b.cardId === secondId
  ) {
    return true
  }
  return (
    isAlreadyAdjacentInOrder(node.a, firstId, secondId, dir) ||
    isAlreadyAdjacentInOrder(node.b, firstId, secondId, dir)
  )
}

function splitLeafAtSide(
  node: StageNode,
  targetId: string,
  sourceId: string,
  side: DropSide,
): StageNode {
  if (node.type === 'leaf') {
    if (node.cardId !== targetId) return node
    const before = isBeforeSide(side)
    return {
      type: 'split',
      id: nextSplitId(),
      dir: sideToDir(side),
      ratio: 0.5,
      a: before ? leaf(sourceId) : leaf(targetId),
      b: before ? leaf(targetId) : leaf(sourceId),
    }
  }
  const a = splitLeafAtSide(node.a, targetId, sourceId, side)
  const b = splitLeafAtSide(node.b, targetId, sourceId, side)
  if (a === node.a && b === node.b) return node
  return { ...node, a, b }
}

/** Moves an existing stage leaf `sourceId` to a new 50/50 split on `side` of
 * `targetId` (Issue #290). Safely removes `sourceId` first (collapsing its old
 * parent split so no empty branches remain), then splits `targetId`. Returns
 * the original tree reference unchanged when invalid, identical, or already in
 * the equivalent adjacent split layout. */
export function moveLeafToSplit(
  tree: StageNode | null,
  sourceId: string,
  targetId: string,
  side: DropSide,
): StageNode | null {
  if (!tree || sourceId === targetId) return tree
  const all = leaves(tree)
  if (!all.includes(sourceId) || !all.includes(targetId)) return tree
  const dir = sideToDir(side)
  const before = isBeforeSide(side)
  const firstId = before ? sourceId : targetId
  const secondId = before ? targetId : sourceId
  if (isAlreadyAdjacentInOrder(tree, firstId, secondId, dir)) return tree
  const withoutSource = removeLeaf(tree, sourceId)
  if (!withoutSource) return tree
  return splitLeafAtSide(withoutSource, targetId, sourceId, side)
}

/** Moves an existing stage leaf `sourceId` to span the full outer edge (`side`)
 * of the entire stage root (Issue #290, for 3+ card cross-split docking).
 * Returns the original tree reference unchanged when `< 2` leaves, missing, or
 * already docked at that exact root edge. */
export function moveLeafToRootEdge(
  tree: StageNode | null,
  sourceId: string,
  side: DropSide,
): StageNode | null {
  if (!tree) return tree
  const all = leaves(tree)
  if (all.length < 2 || !all.includes(sourceId)) return tree
  const dir = sideToDir(side)
  const before = isBeforeSide(side)
  if (tree.type === 'split' && tree.dir === dir) {
    const edgeChild = before ? tree.a : tree.b
    if (edgeChild.type === 'leaf' && edgeChild.cardId === sourceId) return tree
  }
  const rest = removeLeaf(tree, sourceId)
  if (!rest) return tree
  return {
    type: 'split',
    id: nextSplitId(),
    dir,
    ratio: 0.5,
    a: before ? leaf(sourceId) : rest,
    b: before ? rest : leaf(sourceId),
  }
}

/** Sets a split's ratio, clamped 20–80%. */
export function setRatio(tree: StageNode | null, splitId: string, ratio: number): StageNode | null {
  if (!tree || tree.type === 'leaf') return tree
  if (tree.id === splitId) return { ...tree, ratio: clampRatio(ratio) }
  return { ...tree, a: setRatio(tree.a, splitId, ratio)!, b: setRatio(tree.b, splitId, ratio)! }
}

/** Leaf card ids in visual order (depth-first, a before b). */
export function leaves(tree: StageNode | null): string[] {
  if (!tree) return []
  if (tree.type === 'leaf') return [tree.cardId]
  return [...leaves(tree.a), ...leaves(tree.b)]
}

/** Whether the card is on stage. */
export function hasLeaf(tree: StageNode | null, cardId: string): boolean {
  return leaves(tree).includes(cardId)
}

/** The leaf nearest to `cardId` after it would be removed — for focus
 * handover: prefer the preceding sibling in visual order, else the next. */
export function neighborOf(tree: StageNode | null, cardId: string): string | null {
  const ls = leaves(tree)
  const i = ls.indexOf(cardId)
  if (i < 0) return null
  if (i > 0) return ls[i - 1]
  if (ls.length > 1) return ls[1]
  return null
}

/** Test hook: deterministic split ids. */
export function resetSplitIdsForTests(): void {
  splitCounter = 0
}
