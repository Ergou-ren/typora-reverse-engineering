// Pure O(N) automatic tree layout engine for MindMapCard (ADR 0021 §2.2,
// Issue #208). Zero DOM reflows during layout; supports `right` and `balanced`
// layouts, collapsed subtree folding with descendant counts, guaranteed
// non-overlapping bounding boxes, cubic Bézier connectors, and spatial arrow
// navigation.
import { countDescendants, findParent, type MindMapDocument, type MindMapNode } from './model'

export type NodeSide = 'center' | 'right' | 'left'
export type NavDirection = 'up' | 'down' | 'left' | 'right'

export interface LayoutNode {
  id: string
  parentId: string | null
  depth: number
  side: NodeSide
  x: number
  y: number
  width: number
  height: number
  collapsed: boolean
  hiddenDescendantCount: number
  text: string
  lines: string[]
  childCount: number
}

export interface LayoutEdge {
  id: string
  fromId: string
  toId: string
  side: 'right' | 'left'
  path: string
  x1: number
  y1: number
  x2: number
  y2: number
}

export interface LayoutBounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
  width: number
  height: number
}

export interface LayoutResult {
  nodes: LayoutNode[]
  nodeMap: Map<string, LayoutNode>
  edges: LayoutEdge[]
  bounds: LayoutBounds
}

const ROOT_MIN_WIDTH = 124
const ROOT_MAX_WIDTH = 280
const ROOT_FONT_SIZE = 15
const ROOT_LINE_HEIGHT = 22
const ROOT_PAD_X = 20
const ROOT_PAD_Y = 12

const NODE_MIN_WIDTH = 88
const NODE_MAX_WIDTH = 240
const NODE_FONT_SIZE = 13
const NODE_LINE_HEIGHT = 20
const NODE_PAD_X = 14
const NODE_PAD_Y = 8

const H_GAP = 56
const V_GAP = 16

function charAdvanceEm(code: number): number {
  // CJK Unified Ideographs, punctuation, fullwidth forms, Kana, Hangul
  if (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xffef)
  ) {
    return 1.02
  }
  if (code === 0x20 || code === 0x09) return 0.32
  if (code >= 0x41 && code <= 0x5a) return 0.68 // uppercase Latin
  if (code >= 0x30 && code <= 0x39) return 0.58 // digits
  if (code >= 0x61 && code <= 0x7a) return 0.54 // lowercase Latin
  return 0.56
}

function measureTextLines(
  rawText: string,
  fontSize: number,
  maxContentWidth: number,
): { lines: string[]; maxLineWidth: number } {
  const text = rawText.length > 0 ? rawText : ' '
  const paragraphs = text.split('\n')
  const lines: string[] = []
  let maxLineWidth = 0

  for (const para of paragraphs) {
    if (para.length === 0) {
      lines.push('')
      continue
    }
    let current = ''
    let width = 0
    for (let i = 0; i < para.length; i++) {
      const ch = para[i]
      const chW = charAdvanceEm(para.charCodeAt(i)) * fontSize
      if (current.length > 0 && width + chW > maxContentWidth) {
        lines.push(current)
        if (width > maxLineWidth) maxLineWidth = width
        current = ch
        width = chW
      } else {
        current += ch
        width += chW
      }
    }
    if (current.length > 0) {
      lines.push(current)
      if (width > maxLineWidth) maxLineWidth = width
    }
  }

  return { lines: lines.length > 0 ? lines : [' '], maxLineWidth }
}

interface MeasuredSubtree {
  node: MindMapNode
  parentId: string | null
  depth: number
  width: number
  height: number
  lines: string[]
  collapsed: boolean
  hiddenDescendantCount: number
  children: MeasuredSubtree[]
  span: number
}

function measureNodeBox(
  node: MindMapNode,
  depth: number,
): { width: number; height: number; lines: string[] } {
  const isRoot = depth === 0
  const minW = isRoot ? ROOT_MIN_WIDTH : NODE_MIN_WIDTH
  const maxW = isRoot ? ROOT_MAX_WIDTH : NODE_MAX_WIDTH
  const fontSize = isRoot ? ROOT_FONT_SIZE : NODE_FONT_SIZE
  const lineHeight = isRoot ? ROOT_LINE_HEIGHT : NODE_LINE_HEIGHT
  const padX = isRoot ? ROOT_PAD_X : NODE_PAD_X
  const padY = isRoot ? ROOT_PAD_Y : NODE_PAD_Y
  const badgeExtra = node.collapsed && node.children.length > 0 ? 14 : 0
  const maxContentWidth = maxW - padX * 2 - badgeExtra

  const { lines, maxLineWidth } = measureTextLines(node.text, fontSize, maxContentWidth)
  const width = Math.ceil(Math.min(maxW, Math.max(minW, maxLineWidth + padX * 2 + badgeExtra)))
  const height = Math.ceil(lines.length * lineHeight + padY * 2)
  return { width, height, lines }
}

function measureSubtree(
  node: MindMapNode,
  parentId: string | null,
  depth: number,
): MeasuredSubtree {
  const { width, height, lines } = measureNodeBox(node, depth)
  const collapsed = Boolean(node.collapsed && node.children.length > 0)
  const hiddenDescendantCount = collapsed ? countDescendants(node) : 0
  const children: MeasuredSubtree[] = []

  if (!collapsed) {
    for (const child of node.children) {
      children.push(measureSubtree(child, node.id, depth + 1))
    }
  }

  let childrenSpan = 0
  if (children.length > 0) {
    for (let i = 0; i < children.length; i++) {
      childrenSpan += children[i].span
    }
    childrenSpan += (children.length - 1) * V_GAP
  }

  const span = Math.max(height, childrenSpan)
  return {
    node,
    parentId,
    depth,
    width,
    height,
    lines,
    collapsed,
    hiddenDescendantCount,
    children,
    span,
  }
}

function totalGroupSpan(items: readonly MeasuredSubtree[]): number {
  if (items.length === 0) return 0
  let sum = 0
  for (let i = 0; i < items.length; i++) sum += items[i].span
  return sum + (items.length - 1) * V_GAP
}

/**
 * Splits root's direct children into right & left groups for `balanced` layout,
 * preserving relative order within each side while balancing vertical spans.
 */
function partitionBalancedChildren(children: readonly MeasuredSubtree[]): {
  right: MeasuredSubtree[]
  left: MeasuredSubtree[]
} {
  const right: MeasuredSubtree[] = []
  const left: MeasuredSubtree[] = []
  let rightSpan = 0
  let leftSpan = 0

  for (const child of children) {
    if (rightSpan <= leftSpan) {
      right.push(child)
      rightSpan += child.span + V_GAP
    } else {
      left.push(child)
      leftSpan += child.span + V_GAP
    }
  }
  return { right, left }
}

function buildBezierEdge(from: LayoutNode, to: LayoutNode, side: 'right' | 'left'): LayoutEdge {
  const x1 = side === 'right' ? from.x + from.width : from.x
  const y1 = from.y + from.height / 2
  const x2 = side === 'right' ? to.x : to.x + to.width
  const y2 = to.y + to.height / 2
  const dx = Math.abs(x2 - x1)
  const ctrlOffset = Math.max(24, dx * 0.5)
  const cx1 = side === 'right' ? x1 + ctrlOffset : x1 - ctrlOffset
  const cx2 = side === 'right' ? x2 - ctrlOffset : x2 + ctrlOffset
  const path = `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`
  return {
    id: `${from.id}->${to.id}`,
    fromId: from.id,
    toId: to.id,
    side,
    path,
    x1,
    y1,
    x2,
    y2,
  }
}

/**
 * Pure O(N) layout computation for the entire mind map tree.
 * Single post-order measure pass + single pre-order placement pass.
 */
export function computeMindMapLayout(doc: MindMapDocument): LayoutResult {
  const measuredRoot = measureSubtree(doc.root, null, 0)
  const nodes: LayoutNode[] = []
  const nodeMap = new Map<string, LayoutNode>()
  const edges: LayoutEdge[] = []

  const rootLayout: LayoutNode = {
    id: measuredRoot.node.id,
    parentId: null,
    depth: 0,
    side: 'center',
    x: -Math.round(measuredRoot.width / 2),
    y: -Math.round(measuredRoot.height / 2),
    width: measuredRoot.width,
    height: measuredRoot.height,
    collapsed: measuredRoot.collapsed,
    hiddenDescendantCount: measuredRoot.hiddenDescendantCount,
    text: measuredRoot.node.text,
    lines: measuredRoot.lines,
    childCount: measuredRoot.node.children.length,
  }
  nodes.push(rootLayout)
  nodeMap.set(rootLayout.id, rootLayout)

  const placeChildren = (
    parentLayout: LayoutNode,
    children: readonly MeasuredSubtree[],
    side: 'right' | 'left',
  ): void => {
    if (children.length === 0) return
    const groupSpan = totalGroupSpan(children)
    const parentCenterY = parentLayout.y + parentLayout.height / 2
    let cursorY = parentCenterY - groupSpan / 2

    for (const child of children) {
      const childCenterY = cursorY + child.span / 2
      const x =
        side === 'right'
          ? parentLayout.x + parentLayout.width + H_GAP
          : parentLayout.x - H_GAP - child.width
      const y = Math.round(childCenterY - child.height / 2)

      const childLayout: LayoutNode = {
        id: child.node.id,
        parentId: parentLayout.id,
        depth: child.depth,
        side,
        x,
        y,
        width: child.width,
        height: child.height,
        collapsed: child.collapsed,
        hiddenDescendantCount: child.hiddenDescendantCount,
        text: child.node.text,
        lines: child.lines,
        childCount: child.node.children.length,
      }
      nodes.push(childLayout)
      nodeMap.set(childLayout.id, childLayout)
      edges.push(buildBezierEdge(parentLayout, childLayout, side))

      if (child.children.length > 0) {
        placeChildren(childLayout, child.children, side)
      }
      cursorY += child.span + V_GAP
    }
  }

  if (doc.layout === 'balanced') {
    const { right, left } = partitionBalancedChildren(measuredRoot.children)
    placeChildren(rootLayout, right, 'right')
    placeChildren(rootLayout, left, 'left')
  } else {
    placeChildren(rootLayout, measuredRoot.children, 'right')
  }

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const n of nodes) {
    if (n.x < minX) minX = n.x
    if (n.y < minY) minY = n.y
    if (n.x + n.width > maxX) maxX = n.x + n.width
    if (n.y + n.height > maxY) maxY = n.y + n.height
  }

  return {
    nodes,
    nodeMap,
    edges,
    bounds: {
      minX,
      minY,
      maxX,
      maxY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    },
  }
}

/**
 * Spatial keyboard navigation across visible nodes in both `right` and
 * `balanced` layouts.
 */
export function findNavigationTarget(
  layout: LayoutResult,
  doc: MindMapDocument,
  currentId: string,
  direction: NavDirection,
): string | null {
  const current = layout.nodeMap.get(currentId)
  if (!current) return doc.root.id

  const visibleChildrenOf = (parentId: string, sideFilter?: 'right' | 'left'): LayoutNode[] =>
    layout.nodes
      .filter((n) => n.parentId === parentId && (sideFilter === undefined || n.side === sideFilter))
      .sort((a, b) => a.y - b.y)

  if (direction === 'right') {
    if (current.side === 'left') {
      return current.parentId
    }
    const children = visibleChildrenOf(current.id, 'right')
    return children.length > 0 ? children[0].id : null
  }

  if (direction === 'left') {
    if (current.side === 'right') {
      return current.parentId
    }
    const children = visibleChildrenOf(current.id, 'left')
    return children.length > 0 ? children[0].id : null
  }

  // Up / Down: navigate siblings on the same side first, then fall back to the
  // nearest visible node at the same depth & side vertically.
  if (current.parentId === null) {
    // From root, Up/Down picks first/last visible direct child if any
    const direct = visibleChildrenOf(current.id)
    if (direct.length === 0) return null
    return direction === 'up' ? direct[0].id : direct[direct.length - 1].id
  }

  const sameSideSiblings = visibleChildrenOf(
    current.parentId,
    current.side === 'center' ? undefined : current.side,
  )
  const idx = sameSideSiblings.findIndex((s) => s.id === current.id)
  if (idx !== -1) {
    const nextIdx = direction === 'up' ? idx - 1 : idx + 1
    if (nextIdx >= 0 && nextIdx < sameSideSiblings.length) {
      return sameSideSiblings[nextIdx].id
    }
  }

  // Fallback: nearest visible node at the same depth & side vertically
  const currentCenterY = current.y + current.height / 2
  const sameDepth = layout.nodes
    .filter(
      (n) =>
        n.id !== current.id &&
        n.depth === current.depth &&
        n.side === current.side &&
        (direction === 'up'
          ? n.y + n.height / 2 < currentCenterY
          : n.y + n.height / 2 > currentCenterY),
    )
    .sort((a, b) =>
      direction === 'up'
        ? b.y + b.height / 2 - (a.y + a.height / 2)
        : a.y + a.height / 2 - (b.y + b.height / 2),
    )
  if (sameDepth.length > 0) return sameDepth[0].id

  // Final fallback: parent info check for degenerate single-child branches
  const parentInfo = findParent(doc.root, current.id)
  return parentInfo ? null : null
}
