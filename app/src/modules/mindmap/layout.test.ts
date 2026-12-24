// Unit tests & 500-node performance benchmark for the pure O(N) mind map
// layout engine (ADR 0021 §2.2, Issue #208).
import { describe, expect, it } from 'vitest'
import { computeMindMapLayout, findNavigationTarget, type LayoutNode } from './layout'
import {
  addChild,
  countNodes,
  createDefaultMindMapDocument,
  toggleCollapse,
  type MindMapDocument,
  type MindMapNode,
} from './model'

function boxesOverlap(a: LayoutNode, b: LayoutNode): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

function assertNoOverlaps(nodes: readonly LayoutNode[]): void {
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      expect(
        boxesOverlap(nodes[i], nodes[j]),
        `Overlap between ${nodes[i].id} and ${nodes[j].id}`,
      ).toBe(false)
    }
  }
}

function buildSyntheticTree(totalNodes: number, layout: 'right' | 'balanced'): MindMapDocument {
  let id = 1
  const makeNode = (text: string): MindMapNode => ({
    id: `n-${id++}`,
    text,
    children: [],
  })
  const root: MindMapNode = { id: 'root', text: '500-Node Benchmark Root', children: [] }
  const queue: MindMapNode[] = [root]
  let created = 1

  while (created < totalNodes && queue.length > 0) {
    const parent = queue.shift()!
    const fanout = parent === root ? 10 : 4
    for (let i = 0; i < fanout && created < totalNodes; i++) {
      const text =
        created % 3 === 0
          ? `中文长分支节点说明示例 ${created} — 自动换行布局验证`
          : `Branch Topic Node ${created}`
      const child = makeNode(text)
      parent.children.push(child)
      queue.push(child)
      created += 1
    }
  }
  return { version: 1, layout, root }
}

describe('mindmap pure O(N) layout engine', () => {
  it('lays out right and balanced trees with zero node overlaps including long CJK/English labels', () => {
    for (const mode of ['right', 'balanced'] as const) {
      let doc = createDefaultMindMapDocument('中心主题 Central Topic', mode)
      doc = addChild(
        doc,
        'root',
        '这是一段非常长的中文节点文本用来验证自动换行不会导致节点与兄弟分支重叠',
        'c1',
      ).doc
      doc = addChild(
        doc,
        'root',
        'Branch Two with long English description wrapping across multiple lines',
        'c2',
      ).doc
      doc = addChild(doc, 'root', 'Branch Three', 'c3').doc
      doc = addChild(doc, 'root', 'Branch Four', 'c4').doc
      doc = addChild(doc, 'c1', 'Sub 1.1', 'c1-1').doc
      doc = addChild(doc, 'c1', 'Sub 1.2', 'c1-2').doc
      doc = addChild(doc, 'c2', 'Sub 2.1', 'c2-1').doc
      doc = addChild(doc, 'c2', 'Sub 2.2', 'c2-2').doc
      doc = addChild(doc, 'c2-1', 'Deep 2.1.1', 'c2-1-1').doc

      const result = computeMindMapLayout(doc)
      expect(result.nodes).toHaveLength(10)
      expect(result.edges).toHaveLength(9)
      assertNoOverlaps(result.nodes)

      const root = result.nodeMap.get('root')!
      if (mode === 'right') {
        expect(
          result.nodes.filter((n) => n.id !== 'root').every((n) => n.x > root.x + root.width),
        ).toBe(true)
      } else {
        const leftNodes = result.nodes.filter((n) => n.side === 'left')
        const rightNodes = result.nodes.filter((n) => n.side === 'right')
        expect(leftNodes.length).toBeGreaterThan(0)
        expect(rightNodes.length).toBeGreaterThan(0)
        expect(leftNodes.every((n) => n.x + n.width < root.x)).toBe(true)
        expect(rightNodes.every((n) => n.x > root.x + root.width)).toBe(true)
      }

      // Every edge uses a valid cubic Bézier path
      for (const edge of result.edges) {
        expect(edge.path).toMatch(/^M -?\d+(?:\.\d+)? -?\d+(?:\.\d+)? C /)
      }
    }
  })

  it('hides collapsed subtrees and computes exact hiddenDescendantCount badges', () => {
    let doc = createDefaultMindMapDocument('Root', 'right')
    doc = addChild(doc, 'root', 'Parent', 'p1').doc
    doc = addChild(doc, 'p1', 'Child A', 'c1').doc
    doc = addChild(doc, 'p1', 'Child B', 'c2').doc
    doc = addChild(doc, 'c1', 'Grandchild', 'g1').doc
    doc = toggleCollapse(doc, 'p1').doc

    const result = computeMindMapLayout(doc)
    expect(result.nodes.map((n) => n.id)).toEqual(['root', 'p1'])
    const p1 = result.nodeMap.get('p1')!
    expect(p1.collapsed).toBe(true)
    expect(p1.hiddenDescendantCount).toBe(3)
    assertNoOverlaps(result.nodes)
  })

  it('navigates spatially with arrow keys across right and balanced layouts', () => {
    let doc = createDefaultMindMapDocument('Root', 'balanced')
    doc = addChild(doc, 'root', 'Right 1', 'r1').doc
    doc = addChild(doc, 'root', 'Left 1', 'l1').doc
    doc = addChild(doc, 'root', 'Right 2', 'r2').doc
    doc = addChild(doc, 'r1', 'R1 Child', 'r1a').doc
    doc = addChild(doc, 'l1', 'L1 Child', 'l1a').doc

    const layout = computeMindMapLayout(doc)
    expect(layout.nodeMap.get('r1')?.side).toBe('right')
    expect(layout.nodeMap.get('l1')?.side).toBe('left')

    // From root: Right goes to right branch, Left goes to left branch
    expect(findNavigationTarget(layout, doc, 'root', 'right')).toBe('r1')
    expect(findNavigationTarget(layout, doc, 'root', 'left')).toBe('l1')

    // Right side: Right descends, Left returns to parent, Down/Up traverse siblings
    expect(findNavigationTarget(layout, doc, 'r1', 'right')).toBe('r1a')
    expect(findNavigationTarget(layout, doc, 'r1a', 'left')).toBe('r1')
    expect(findNavigationTarget(layout, doc, 'r1', 'down')).toBe('r2')
    expect(findNavigationTarget(layout, doc, 'r2', 'up')).toBe('r1')

    // Left side: Left descends, Right returns to parent
    expect(findNavigationTarget(layout, doc, 'l1', 'left')).toBe('l1a')
    expect(findNavigationTarget(layout, doc, 'l1a', 'right')).toBe('l1')
  })

  it('computes a 500-node layout in < 16 ms with zero overlaps', () => {
    const doc = buildSyntheticTree(500, 'balanced')
    expect(countNodes(doc.root)).toBe(500)

    // Warm up JIT once before measuring
    computeMindMapLayout(doc)

    const t0 = performance.now()
    const result = computeMindMapLayout(doc)
    const elapsedMs = performance.now() - t0

    expect(result.nodes).toHaveLength(500)
    expect(result.edges).toHaveLength(499)
    expect(elapsedMs).toBeLessThan(16)
    assertNoOverlaps(result.nodes)
  })
})
