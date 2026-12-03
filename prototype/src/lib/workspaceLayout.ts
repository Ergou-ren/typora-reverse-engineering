import type { WorkspaceModuleId } from './workspaceModules'

export type WorkspaceSplitDirection = 'columns' | 'rows'

export interface WorkspaceLeafNode {
  type: 'leaf'
  id: string
  activeModule: WorkspaceModuleId
}

export interface WorkspaceSplitNode {
  type: 'split'
  id: string
  direction: WorkspaceSplitDirection
  children: [WorkspaceLayoutNode, WorkspaceLayoutNode]
}

export type WorkspaceLayoutNode = WorkspaceLeafNode | WorkspaceSplitNode

export interface WorkspaceLayoutState {
  root: WorkspaceLayoutNode
  focusedLeafId: string
}

export const defaultWorkspaceLayout: WorkspaceLayoutState = {
  root: { type: 'leaf', id: 'leaf-1', activeModule: 'markdown' },
  focusedLeafId: 'leaf-1',
}

export function collectLeaves(node: WorkspaceLayoutNode): WorkspaceLeafNode[] {
  return node.type === 'leaf' ? [node] : [...collectLeaves(node.children[0]), ...collectLeaves(node.children[1])]
}

export function firstLeaf(node: WorkspaceLayoutNode) {
  return collectLeaves(node)[0]
}

export function findLeaf(node: WorkspaceLayoutNode, leafId: string) {
  return collectLeaves(node).find((leaf) => leaf.id === leafId) ?? null
}

function nodeIds(node: WorkspaceLayoutNode): string[] {
  return node.type === 'leaf' ? [node.id] : [node.id, ...nodeIds(node.children[0]), ...nodeIds(node.children[1])]
}

function nextNodeId(node: WorkspaceLayoutNode, prefix: 'leaf' | 'split') {
  const ids = new Set(nodeIds(node))
  let index = 1
  while (ids.has(`${prefix}-${index}`)) index += 1
  return `${prefix}-${index}`
}

function mapNode(node: WorkspaceLayoutNode, transform: (node: WorkspaceLayoutNode) => WorkspaceLayoutNode): WorkspaceLayoutNode {
  const mapped = node.type === 'split'
    ? { ...node, children: [mapNode(node.children[0], transform), mapNode(node.children[1], transform)] as [WorkspaceLayoutNode, WorkspaceLayoutNode] }
    : node
  return transform(mapped)
}

function replaceLeaf(node: WorkspaceLayoutNode, leafId: string, replacement: (leaf: WorkspaceLeafNode) => WorkspaceLayoutNode): WorkspaceLayoutNode {
  return mapNode(node, (current) => current.type === 'leaf' && current.id === leafId ? replacement(current) : current)
}

function removeLeaf(node: WorkspaceLayoutNode, leafId: string): WorkspaceLayoutNode | null {
  if (node.type === 'leaf') return node.id === leafId ? null : node
  const left = removeLeaf(node.children[0], leafId)
  const right = removeLeaf(node.children[1], leafId)
  if (!left) return right
  if (!right) return left
  return { ...node, children: [left, right] }
}

function firstAlternative(excluded: WorkspaceModuleId, validModuleIds: readonly WorkspaceModuleId[]) {
  return validModuleIds.find((moduleId) => moduleId !== excluded) ?? excluded
}

function validModule(moduleId: unknown, validModuleIds: readonly WorkspaceModuleId[]): moduleId is WorkspaceModuleId {
  return typeof moduleId === 'string' && validModuleIds.includes(moduleId as WorkspaceModuleId)
}

function normalizeNode(value: unknown, validModuleIds: readonly WorkspaceModuleId[], ids: Set<string>): WorkspaceLayoutNode | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Partial<WorkspaceLayoutNode>
  if (typeof candidate.id !== 'string' || !candidate.id || ids.has(candidate.id)) return null
  ids.add(candidate.id)
  if (candidate.type === 'leaf') {
    return validModule((candidate as WorkspaceLeafNode).activeModule, validModuleIds)
      ? { type: 'leaf', id: candidate.id, activeModule: (candidate as WorkspaceLeafNode).activeModule }
      : null
  }
  if (candidate.type !== 'split' || (candidate.direction !== 'columns' && candidate.direction !== 'rows') || !Array.isArray(candidate.children) || candidate.children.length !== 2) return null
  const left = normalizeNode(candidate.children[0], validModuleIds, ids)
  const right = normalizeNode(candidate.children[1], validModuleIds, ids)
  if (!left || !right) return null
  return { type: 'split', id: candidate.id, direction: candidate.direction, children: [left, right] }
}

export function normalizeWorkspaceLayout(value: unknown, validModuleIds: readonly WorkspaceModuleId[]): WorkspaceLayoutState | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Partial<WorkspaceLayoutState>
  const ids = new Set<string>()
  const root = normalizeNode(candidate.root, validModuleIds, ids)
  if (!root) return null
  const leaves = collectLeaves(root)
  const seenModules = new Set<WorkspaceModuleId>()
  for (const leaf of leaves) {
    if (seenModules.has(leaf.activeModule)) leaf.activeModule = firstAlternative(leaf.activeModule, validModuleIds.filter((id) => !seenModules.has(id)))
    seenModules.add(leaf.activeModule)
  }
  const focusedLeafId = typeof candidate.focusedLeafId === 'string' && leaves.some((leaf) => leaf.id === candidate.focusedLeafId)
    ? candidate.focusedLeafId
    : leaves[0].id
  return { root, focusedLeafId }
}

export function parseWorkspaceLayout(serialized: string | null, validModuleIds: readonly WorkspaceModuleId[]) {
  if (!serialized) return null
  try {
    return normalizeWorkspaceLayout(JSON.parse(serialized), validModuleIds)
  } catch {
    return null
  }
}

export function focusWorkspacePane(layout: WorkspaceLayoutState, leafId: string): WorkspaceLayoutState {
  return findLeaf(layout.root, leafId) ? { ...layout, focusedLeafId: leafId } : layout
}

export function splitLeafInLayout(
  layout: WorkspaceLayoutState,
  leafId: string,
  direction: WorkspaceSplitDirection,
  validModuleIds: readonly WorkspaceModuleId[],
): WorkspaceLayoutState {
  const target = findLeaf(layout.root, leafId)
  if (!target) return layout
  const leafIdForSplit = nextNodeId(layout.root, 'leaf')
  const splitId = nextNodeId(layout.root, 'split')
  const secondModule = target.activeModule !== 'todo' && validModuleIds.includes('todo') ? 'todo' : firstAlternative(target.activeModule, validModuleIds)
  const root = replaceLeaf(layout.root, leafId, (leaf) => ({
    type: 'split',
    id: splitId,
    direction,
    children: [
      leaf,
      { type: 'leaf', id: leafIdForSplit, activeModule: secondModule },
    ],
  }))
  return { root, focusedLeafId: leafIdForSplit }
}

export function closeLeafInLayout(layout: WorkspaceLayoutState, leafId: string): WorkspaceLayoutState {
  const rootFirstLeaf = firstLeaf(layout.root)
  if (leafId === rootFirstLeaf.id || !findLeaf(layout.root, leafId)) return layout
  const root = removeLeaf(layout.root, leafId)
  if (!root) return layout
  const focusedLeafId = findLeaf(root, layout.focusedLeafId) ? layout.focusedLeafId : firstLeaf(root).id
  return { root, focusedLeafId }
}

export function setWorkspaceLayoutMode(
  layout: WorkspaceLayoutState,
  mode: 'single' | 'split',
  direction: WorkspaceSplitDirection = 'columns',
  validModuleIds: readonly WorkspaceModuleId[] = ['markdown', 'todo'],
): WorkspaceLayoutState {
  if (mode === 'split') return splitLeafInLayout(layout, layout.focusedLeafId, direction, validModuleIds)
  const activeModule = firstLeaf(layout.root).activeModule
  return { root: { type: 'leaf', id: 'leaf-1', activeModule }, focusedLeafId: 'leaf-1' }
}

export function activateModuleInLayout(
  layout: WorkspaceLayoutState,
  moduleId: WorkspaceModuleId,
  pinnedModuleIds: readonly WorkspaceModuleId[],
  targetLeafId?: string,
): WorkspaceLayoutState {
  const focused = (targetLeafId ? findLeaf(layout.root, targetLeafId) : null) ?? findLeaf(layout.root, layout.focusedLeafId) ?? firstLeaf(layout.root)
  let root = layout.root

  if (pinnedModuleIds.includes(moduleId)) {
    const pinnedLeaf = firstLeaf(root)
    if (pinnedLeaf.activeModule === moduleId) return layout
    const displaced = pinnedLeaf.activeModule
    root = replaceLeaf(root, pinnedLeaf.id, (leaf) => ({ ...leaf, activeModule: moduleId }))
    if (focused.id !== pinnedLeaf.id) root = replaceLeaf(root, focused.id, (leaf) => ({ ...leaf, activeModule: displaced }))
    return { ...layout, root }
  }

  const duplicate = collectLeaves(root).find((leaf) => leaf.id !== focused.id && leaf.activeModule === moduleId)
  const displaced = focused.activeModule
  root = replaceLeaf(root, focused.id, (leaf) => ({ ...leaf, activeModule: moduleId }))
  if (duplicate) root = replaceLeaf(root, duplicate.id, (leaf) => ({ ...leaf, activeModule: displaced }))
  return { ...layout, root }
}
