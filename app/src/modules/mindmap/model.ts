// Pure data model, versioned `.mindmap` JSON schema (v1), immutable tree
// operations, cycle-proof reparenting, and bounded undo/redo history
// (ADR 0021 3A, Issue #208). Zero DOM, React, or external dependencies.

export const MINDMAP_VERSION = 1 as const
export const MINDMAP_MAX_DEPTH = 64
export const MINDMAP_MAX_NODES = 10_000
export const MINDMAP_HISTORY_LIMIT = 100
export const MINDMAP_MIN_ZOOM = 0.25
export const MINDMAP_MAX_ZOOM = 2.5
export const MINDMAP_FALLBACK_VIEWPORT_WIDTH = 800
export const MINDMAP_FALLBACK_VIEWPORT_HEIGHT = 560
export const MINDMAP_MIN_MEASURED_SIZE = 40

const WHEEL_ZOOM_MAX_ABS_DELTA = 18
const WHEEL_ZOOM_SENSITIVITY = 0.008

export type MindMapLayoutMode = 'right' | 'balanced'

export interface MindMapViewport {
  x: number
  y: number
  zoom: number
}

export interface MindMapBounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export interface MindMapNode {
  id: string
  text: string
  collapsed?: boolean
  note?: string
  children: MindMapNode[]
}

export interface MindMapDocument {
  version: typeof MINDMAP_VERSION
  layout: MindMapLayoutMode
  root: MindMapNode
  viewport?: MindMapViewport
}

export type ParseMindMapResult = { ok: true; doc: MindMapDocument } | { ok: false; error: string }

export interface TreeEditResult {
  doc: MindMapDocument
  selectedId: string
  changed: boolean
}

export interface MindMapHistoryEntry {
  doc: MindMapDocument
  selectedId: string
}

export interface MindMapHistory {
  past: MindMapHistoryEntry[]
  present: MindMapHistoryEntry
  future: MindMapHistoryEntry[]
  limit: number
}

export function clampMindMapZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1
  return Math.min(MINDMAP_MAX_ZOOM, Math.max(MINDMAP_MIN_ZOOM, zoom))
}

/**
 * Zooms a viewport strictly around the viewport's geometric center
 * `(viewportWidth / 2, viewportHeight / 2)` using exact floating-point math
 * (zero per-step `Math.round`), keeping the world coordinate at viewport center
 * invariant and preventing cumulative drift across repeated zoom-in/out steps.
 */
export function zoomViewportAroundCenter(
  viewport: MindMapViewport,
  targetZoom: number,
  viewportWidth: number,
  viewportHeight: number,
): MindMapViewport {
  const safeZoom =
    Number.isFinite(viewport.zoom) && viewport.zoom > 0 ? clampMindMapZoom(viewport.zoom) : 1
  const nextZoom = clampMindMapZoom(targetZoom)
  if (nextZoom === safeZoom) {
    return {
      x: viewport.x,
      y: viewport.y,
      zoom: safeZoom,
    }
  }
  const cx = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth / 2 : 0
  const cy = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight / 2 : 0
  const ratio = nextZoom / safeZoom
  return {
    x: cx - (cx - viewport.x) * ratio,
    y: cy - (cy - viewport.y) * ratio,
    zoom: nextZoom,
  }
}

/**
 * Computes the next target zoom for trackpad pinch (`ctrlKey`) or
 * `Cmd/Ctrl + wheel` gestures using smooth exponential scaling so tiny
 * fractional `deltaY` ticks never explode while discrete mouse wheel notches
 * remain bounded at ~1.15× per step.
 */
export function computeWheelZoomTarget(currentZoom: number, deltaY: number, deltaMode = 0): number {
  const safeZoom = clampMindMapZoom(currentZoom)
  if (!Number.isFinite(deltaY) || deltaY === 0) return safeZoom
  const pixelDelta = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 240 : deltaY
  const clampedDelta = Math.max(
    -WHEEL_ZOOM_MAX_ABS_DELTA,
    Math.min(WHEEL_ZOOM_MAX_ABS_DELTA, pixelDelta),
  )
  const factor = Math.exp(-clampedDelta * WHEEL_ZOOM_SENSITIVITY)
  return clampMindMapZoom(safeZoom * factor)
}

function resolveViewportClampPadding(
  viewportWidth: number,
  viewportHeight: number,
): { width: number; height: number; edgePadX: number; edgePadTop: number; edgePadBottom: number } {
  const width =
    Number.isFinite(viewportWidth) && viewportWidth > 0
      ? viewportWidth
      : MINDMAP_FALLBACK_VIEWPORT_WIDTH
  const height =
    Number.isFinite(viewportHeight) && viewportHeight > 0
      ? viewportHeight
      : MINDMAP_FALLBACK_VIEWPORT_HEIGHT
  const edgePadX = Math.min(160, width * 0.22)
  const maxPadY = height * 0.42
  const edgePadY = Math.min(maxPadY, Math.max(76, Math.min(120, height * 0.22)))
  return { width, height, edgePadX, edgePadTop: edgePadY, edgePadBottom: edgePadY }
}

/**
 * Clamps pan/scroll viewport coordinates against the diagram's world bounds so
 * the mind map can never be scrolled or dragged out of view into empty void:
 * - When the scaled diagram fits inside the inner safe frame, the entire
 *   diagram stays within `[edgePadX, width - edgePadX] × [edgePadTop, height - edgePadBottom]`.
 * - When larger than the viewport, the user can scroll to every outer leaf
 *   (clearing both floating toolbars) with at most `edgePad` breathing room.
 */
export function clampMindMapViewport(
  viewport: MindMapViewport,
  bounds: MindMapBounds,
  viewportWidth: number,
  viewportHeight: number,
): MindMapViewport {
  const zoom =
    Number.isFinite(viewport.zoom) && viewport.zoom > 0 ? clampMindMapZoom(viewport.zoom) : 1
  if (
    !Number.isFinite(bounds.minX) ||
    !Number.isFinite(bounds.maxX) ||
    !Number.isFinite(bounds.minY) ||
    !Number.isFinite(bounds.maxY)
  ) {
    return { x: viewport.x, y: viewport.y, zoom }
  }
  const { width, height, edgePadX, edgePadTop, edgePadBottom } = resolveViewportClampPadding(
    viewportWidth,
    viewportHeight,
  )

  const aX = edgePadX - bounds.minX * zoom
  const bX = width - edgePadX - bounds.maxX * zoom
  const minVpX = Math.min(aX, bX)
  const maxVpX = Math.max(aX, bX)

  const aY = edgePadTop - bounds.minY * zoom
  const bY = height - edgePadBottom - bounds.maxY * zoom
  const minVpY = Math.min(aY, bY)
  const maxVpY = Math.max(aY, bY)

  const safeX = Number.isFinite(viewport.x) ? viewport.x : (minVpX + maxVpX) / 2
  const safeY = Number.isFinite(viewport.y) ? viewport.y : (minVpY + maxVpY) / 2

  return {
    x: Math.min(maxVpX, Math.max(minVpX, safeX)),
    y: Math.min(maxVpY, Math.max(minVpY, safeY)),
    zoom,
  }
}

/**
 * Visibility safety guard applied after center-anchored zooming: preserves the
 * exact floating-point viewport-center anchor (zero shift / zero round-trip
 * drift) whenever the diagram still intersects the safe inner viewport frame,
 * and clamps only if zooming would push the entire diagram past the safe edge.
 */
export function clampMindMapViewportForZoom(
  viewport: MindMapViewport,
  bounds: MindMapBounds,
  viewportWidth: number,
  viewportHeight: number,
): MindMapViewport {
  const zoom =
    Number.isFinite(viewport.zoom) && viewport.zoom > 0 ? clampMindMapZoom(viewport.zoom) : 1
  if (
    !Number.isFinite(bounds.minX) ||
    !Number.isFinite(bounds.maxX) ||
    !Number.isFinite(bounds.minY) ||
    !Number.isFinite(bounds.maxY)
  ) {
    return { x: viewport.x, y: viewport.y, zoom }
  }
  const { width, height, edgePadX, edgePadTop, edgePadBottom } = resolveViewportClampPadding(
    viewportWidth,
    viewportHeight,
  )

  const minVisX = edgePadX - bounds.maxX * zoom
  const maxVisX = width - edgePadX - bounds.minX * zoom
  const minVisY = edgePadTop - bounds.maxY * zoom
  const maxVisY = height - edgePadBottom - bounds.minY * zoom

  const safeX = Number.isFinite(viewport.x) ? viewport.x : (minVisX + maxVisX) / 2
  const safeY = Number.isFinite(viewport.y) ? viewport.y : (minVisY + maxVisY) / 2

  return {
    x: Math.min(maxVisX, Math.max(minVisX, safeX)),
    y: Math.min(maxVisY, Math.max(minVisY, safeY)),
    zoom,
  }
}

function clampZoom(zoom: number): number {
  return clampMindMapZoom(zoom)
}

export function cloneNode(node: MindMapNode): MindMapNode {
  const out: MindMapNode = {
    id: node.id,
    text: node.text,
    children: node.children.map(cloneNode),
  }
  if (node.collapsed) out.collapsed = true
  if (typeof node.note === 'string' && node.note.length > 0) out.note = node.note
  return out
}

export function cloneDocument(doc: MindMapDocument): MindMapDocument {
  const out: MindMapDocument = {
    version: MINDMAP_VERSION,
    layout: doc.layout,
    root: cloneNode(doc.root),
  }
  if (doc.viewport) {
    out.viewport = {
      x: doc.viewport.x,
      y: doc.viewport.y,
      zoom: clampZoom(doc.viewport.zoom),
    }
  }
  return out
}

export function createDefaultMindMapDocument(
  rootText: string,
  layout: MindMapLayoutMode = 'right',
): MindMapDocument {
  return {
    version: MINDMAP_VERSION,
    layout,
    root: {
      id: 'root',
      text: rootText,
      collapsed: false,
      children: [],
    },
  }
}

export function collectNodeIds(root: MindMapNode, out = new Set<string>()): Set<string> {
  out.add(root.id)
  for (const child of root.children) {
    collectNodeIds(child, out)
  }
  return out
}

export function generateNodeId(root: MindMapNode, prefix = 'n'): string {
  const used = collectNodeIds(root)
  let seq = used.size + 1
  while (used.has(`${prefix}-${seq}`)) {
    seq += 1
  }
  return `${prefix}-${seq}`
}

export function findNode(root: MindMapNode, id: string): MindMapNode | null {
  if (root.id === id) return root
  for (const child of root.children) {
    const found = findNode(child, id)
    if (found) return found
  }
  return null
}

export function findParent(
  root: MindMapNode,
  targetId: string,
): { parent: MindMapNode; index: number } | null {
  for (let i = 0; i < root.children.length; i++) {
    if (root.children[i].id === targetId) {
      return { parent: root, index: i }
    }
    const nested = findParent(root.children[i], targetId)
    if (nested) return nested
  }
  return null
}

export function getAncestorIds(root: MindMapNode, targetId: string): string[] | null {
  if (root.id === targetId) return []
  for (const child of root.children) {
    const sub = getAncestorIds(child, targetId)
    if (sub !== null) {
      return [root.id, ...sub]
    }
  }
  return null
}

export function isDescendant(root: MindMapNode, ancestorId: string, candidateId: string): boolean {
  const ancestor = findNode(root, ancestorId)
  if (!ancestor || ancestorId === candidateId) return false
  return findNode(ancestor, candidateId) !== null
}

export function countDescendants(node: MindMapNode): number {
  let count = 0
  for (const child of node.children) {
    count += 1 + countDescendants(child)
  }
  return count
}

export function countNodes(root: MindMapNode): number {
  return 1 + countDescendants(root)
}

function parseViewport(raw: unknown): MindMapViewport | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const v = raw as Record<string, unknown>
  if (
    typeof v.x === 'number' &&
    Number.isFinite(v.x) &&
    typeof v.y === 'number' &&
    Number.isFinite(v.y) &&
    typeof v.zoom === 'number' &&
    Number.isFinite(v.zoom)
  ) {
    return { x: v.x, y: v.y, zoom: clampZoom(v.zoom) }
  }
  return undefined
}

/**
 * Parses and defensively validates a `.mindmap` v1 JSON document.
 * Guards against malformed JSON, wrong schema version, missing root,
 * non-array children, circular references, excessive depth (> 64),
 * excessive node counts (> 10,000), and duplicate/missing node IDs.
 */
export function parseMindMapDocument(raw: string): ParseMindMapResult {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { ok: false, error: 'Empty mind map file' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Invalid JSON',
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Mind map JSON root must be an object' }
  }
  const obj = parsed as Record<string, unknown>
  if (obj.version !== MINDMAP_VERSION) {
    return {
      ok: false,
      error: `Unsupported mind map version: ${String(obj.version)}`,
    }
  }
  if (!obj.root || typeof obj.root !== 'object' || Array.isArray(obj.root)) {
    return { ok: false, error: 'Missing valid "root" node' }
  }

  const layout: MindMapLayoutMode = obj.layout === 'balanced' ? 'balanced' : 'right'
  const viewport = parseViewport(obj.viewport)
  const seenIds = new Set<string>()
  const visiting = new Set<object>()
  let nodeCount = 0
  let nextAutoId = 1

  const allocUniqueId = (preferred: unknown, isRoot: boolean): string => {
    const rawId = typeof preferred === 'string' ? preferred.trim() : ''
    if (rawId.length > 0 && !seenIds.has(rawId)) {
      seenIds.add(rawId)
      return rawId
    }
    if (isRoot && !seenIds.has('root')) {
      seenIds.add('root')
      return 'root'
    }
    while (seenIds.has(`n-${nextAutoId}`)) {
      nextAutoId += 1
    }
    const assigned = `n-${nextAutoId}`
    nextAutoId += 1
    seenIds.add(assigned)
    return assigned
  }

  const normalizeNode = (candidate: unknown, depth: number): MindMapNode | string => {
    if (depth > MINDMAP_MAX_DEPTH) {
      return `Mind map exceeds maximum depth (${MINDMAP_MAX_DEPTH})`
    }
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      return 'Mind map node must be an object'
    }
    if (visiting.has(candidate)) {
      return 'Mind map contains a circular reference'
    }
    nodeCount += 1
    if (nodeCount > MINDMAP_MAX_NODES) {
      return `Mind map exceeds maximum node count (${MINDMAP_MAX_NODES})`
    }

    const rec = candidate as Record<string, unknown>
    if (rec.text !== undefined && typeof rec.text !== 'string') {
      return 'Mind map node "text" must be a string'
    }
    if (rec.children !== undefined && !Array.isArray(rec.children)) {
      return 'Mind map node "children" must be an array'
    }

    visiting.add(candidate)
    const id = allocUniqueId(rec.id, depth === 0)
    const text = typeof rec.text === 'string' ? rec.text : ''
    const children: MindMapNode[] = []
    if (Array.isArray(rec.children)) {
      for (const rawChild of rec.children) {
        const res = normalizeNode(rawChild, depth + 1)
        if (typeof res === 'string') {
          visiting.delete(candidate)
          return res
        }
        children.push(res)
      }
    }
    visiting.delete(candidate)

    const out: MindMapNode = {
      id,
      text,
      children,
    }
    if (rec.collapsed === true && children.length > 0) {
      out.collapsed = true
    }
    if (typeof rec.note === 'string' && rec.note.length > 0) {
      out.note = rec.note
    }
    return out
  }

  const rootRes = normalizeNode(obj.root, 0)
  if (typeof rootRes === 'string') {
    return { ok: false, error: rootRes }
  }

  const doc: MindMapDocument = {
    version: MINDMAP_VERSION,
    layout,
    root: rootRes,
    ...(viewport ? { viewport } : {}),
  }
  return { ok: true, doc }
}

/**
 * Serializes a `.mindmap` v1 document into stable, human-readable JSON.
 * By default omits transient `viewport` unless `includeViewport` is true, or
 * includes it when present on `doc` so saved camera state round-trips cleanly.
 */
export function serializeMindMapDocument(
  doc: MindMapDocument,
  opts?: { includeViewport?: boolean },
): string {
  const includeViewport = opts?.includeViewport ?? Boolean(doc.viewport)
  const cleanNode = (node: MindMapNode): Record<string, unknown> => {
    const out: Record<string, unknown> = {
      id: node.id,
      text: node.text,
      collapsed: Boolean(node.collapsed && node.children.length > 0),
    }
    if (typeof node.note === 'string' && node.note.length > 0) {
      out.note = node.note
    }
    out.children = node.children.map(cleanNode)
    return out
  }

  const payload: Record<string, unknown> = {
    version: MINDMAP_VERSION,
    layout: doc.layout,
    root: cleanNode(doc.root),
  }
  if (includeViewport && doc.viewport) {
    payload.viewport = {
      x: Math.round(doc.viewport.x * 100) / 100,
      y: Math.round(doc.viewport.y * 100) / 100,
      zoom: Math.round(clampZoom(doc.viewport.zoom) * 1000) / 1000,
    }
  }
  return `${JSON.stringify(payload, null, 2)}\n`
}

/** Computes a deterministic structural signature excluding transient viewport pan/zoom. */
export function documentContentSignature(doc: MindMapDocument): string {
  return serializeMindMapDocument(doc, { includeViewport: false })
}

function mapTree(node: MindMapNode, fn: (n: MindMapNode) => MindMapNode): MindMapNode {
  const nextChildren = node.children.map((c) => mapTree(c, fn))
  let childrenChanged = nextChildren.length !== node.children.length
  if (!childrenChanged) {
    for (let i = 0; i < nextChildren.length; i++) {
      if (nextChildren[i] !== node.children[i]) {
        childrenChanged = true
        break
      }
    }
  }
  const base = childrenChanged ? { ...node, children: nextChildren } : node
  return fn(base)
}

export function addChild(
  doc: MindMapDocument,
  parentId: string,
  text: string,
  explicitId?: string,
): TreeEditResult {
  const parent = findNode(doc.root, parentId)
  if (!parent) return { doc, selectedId: parentId, changed: false }
  const ancestors = getAncestorIds(doc.root, parentId)
  if (!ancestors || ancestors.length + 1 > MINDMAP_MAX_DEPTH) {
    return { doc, selectedId: parentId, changed: false }
  }
  if (countNodes(doc.root) >= MINDMAP_MAX_NODES) {
    return { doc, selectedId: parentId, changed: false }
  }
  const newId =
    explicitId && !findNode(doc.root, explicitId) ? explicitId : generateNodeId(doc.root)
  const newNode: MindMapNode = { id: newId, text, children: [] }
  const nextRoot = mapTree(doc.root, (n) => {
    if (n.id !== parentId) return n
    const next: MindMapNode = {
      ...n,
      children: [...n.children, newNode],
    }
    delete next.collapsed
    return next
  })
  return {
    doc: { ...doc, root: nextRoot },
    selectedId: newId,
    changed: true,
  }
}

/**
 * Inserts a sibling immediately after `nodeId`. When `nodeId` is the root node,
 * degrades cleanly to adding a child under root (ADR 0021 §2.2).
 */
export function addSibling(
  doc: MindMapDocument,
  nodeId: string,
  text: string,
  explicitId?: string,
): TreeEditResult {
  if (nodeId === doc.root.id) {
    return addChild(doc, doc.root.id, text, explicitId)
  }
  const parentInfo = findParent(doc.root, nodeId)
  if (!parentInfo) return { doc, selectedId: nodeId, changed: false }
  if (countNodes(doc.root) >= MINDMAP_MAX_NODES) {
    return { doc, selectedId: nodeId, changed: false }
  }
  const newId =
    explicitId && !findNode(doc.root, explicitId) ? explicitId : generateNodeId(doc.root)
  const newNode: MindMapNode = { id: newId, text, children: [] }
  const nextRoot = mapTree(doc.root, (n) => {
    if (n.id !== parentInfo.parent.id) return n
    const nextChildren = [...n.children]
    nextChildren.splice(parentInfo.index + 1, 0, newNode)
    return { ...n, children: nextChildren }
  })
  return {
    doc: { ...doc, root: nextRoot },
    selectedId: newId,
    changed: true,
  }
}

export function updateText(doc: MindMapDocument, nodeId: string, text: string): TreeEditResult {
  const existing = findNode(doc.root, nodeId)
  if (!existing || existing.text === text) {
    return { doc, selectedId: nodeId, changed: false }
  }
  const nextRoot = mapTree(doc.root, (n) => (n.id === nodeId ? { ...n, text } : n))
  return {
    doc: { ...doc, root: nextRoot },
    selectedId: nodeId,
    changed: true,
  }
}

/** Deletes a non-root node and its entire subtree; root is protected. */
export function deleteNode(doc: MindMapDocument, nodeId: string): TreeEditResult {
  if (nodeId === doc.root.id) {
    return { doc, selectedId: doc.root.id, changed: false }
  }
  const parentInfo = findParent(doc.root, nodeId)
  if (!parentInfo) {
    return { doc, selectedId: doc.root.id, changed: false }
  }
  const siblings = parentInfo.parent.children
  const fallbackSelected =
    siblings[parentInfo.index - 1]?.id ?? siblings[parentInfo.index + 1]?.id ?? parentInfo.parent.id

  const nextRoot = mapTree(doc.root, (n) => {
    if (n.id !== parentInfo.parent.id) return n
    const remaining = n.children.filter((c) => c.id !== nodeId)
    const next: MindMapNode = { ...n, children: remaining }
    if (remaining.length === 0) delete next.collapsed
    return next
  })
  return {
    doc: { ...doc, root: nextRoot },
    selectedId: fallbackSelected,
    changed: true,
  }
}

export function toggleCollapse(doc: MindMapDocument, nodeId: string): TreeEditResult {
  const target = findNode(doc.root, nodeId)
  if (!target || target.children.length === 0) {
    return { doc, selectedId: nodeId, changed: false }
  }
  const nextCollapsed = !target.collapsed
  const nextRoot = mapTree(doc.root, (n) => {
    if (n.id !== nodeId) return n
    if (nextCollapsed) return { ...n, collapsed: true }
    const next: MindMapNode = { ...n }
    delete next.collapsed
    return next
  })
  return {
    doc: { ...doc, root: nextRoot },
    selectedId: nodeId,
    changed: true,
  }
}

/** Expands every collapsed ancestor of `targetId` so it becomes visible on canvas. */
export function expandAncestors(doc: MindMapDocument, targetId: string): TreeEditResult {
  const ancestors = getAncestorIds(doc.root, targetId)
  if (!ancestors || ancestors.length === 0) {
    return { doc, selectedId: targetId, changed: false }
  }
  const ancestorSet = new Set(ancestors)
  let changed = false
  const nextRoot = mapTree(doc.root, (n) => {
    if (!ancestorSet.has(n.id) || !n.collapsed) return n
    changed = true
    const next: MindMapNode = { ...n }
    delete next.collapsed
    return next
  })
  return {
    doc: changed ? { ...doc, root: nextRoot } : doc,
    selectedId: targetId,
    changed,
  }
}

export function setLayout(
  doc: MindMapDocument,
  layout: MindMapLayoutMode,
  selectedId: string,
): TreeEditResult {
  if (doc.layout === layout) return { doc, selectedId, changed: false }
  return {
    doc: { ...doc, layout },
    selectedId,
    changed: true,
  }
}

/**
 * Moves a non-root node under `newParentId` (optionally at `insertIndex`).
 * Strictly rejects reparenting root, reparenting onto self, or reparenting onto
 * any descendant of `nodeId` (cycle-proof).
 */
export function reparentNode(
  doc: MindMapDocument,
  nodeId: string,
  newParentId: string,
  insertIndex?: number,
): TreeEditResult {
  if (nodeId === doc.root.id || nodeId === newParentId) {
    return { doc, selectedId: nodeId, changed: false }
  }
  const moving = findNode(doc.root, nodeId)
  const targetParent = findNode(doc.root, newParentId)
  const oldParentInfo = findParent(doc.root, nodeId)
  if (!moving || !targetParent || !oldParentInfo) {
    return { doc, selectedId: nodeId, changed: false }
  }
  if (isDescendant(doc.root, nodeId, newParentId)) {
    return { doc, selectedId: nodeId, changed: false }
  }

  // Depth guard: check subtree height + target depth <= MINDMAP_MAX_DEPTH
  const subtreeHeight = (n: MindMapNode): number =>
    n.children.length === 0 ? 0 : 1 + Math.max(...n.children.map(subtreeHeight))
  const targetAncestors = getAncestorIds(doc.root, newParentId)
  if (!targetAncestors || targetAncestors.length + 1 + subtreeHeight(moving) > MINDMAP_MAX_DEPTH) {
    return { doc, selectedId: nodeId, changed: false }
  }

  // Same parent reorder or no-op check
  if (oldParentInfo.parent.id === newParentId) {
    const siblings = oldParentInfo.parent.children
    const rawTargetIdx =
      insertIndex === undefined
        ? siblings.length - 1
        : Math.max(0, Math.min(siblings.length, insertIndex))
    const adjustedIdx =
      insertIndex !== undefined && rawTargetIdx > oldParentInfo.index
        ? rawTargetIdx - 1
        : Math.min(siblings.length - 1, rawTargetIdx)
    if (adjustedIdx === oldParentInfo.index) {
      return { doc, selectedId: nodeId, changed: false }
    }
    const nextRoot = mapTree(doc.root, (n) => {
      if (n.id !== newParentId) return n
      const without = n.children.filter((c) => c.id !== nodeId)
      without.splice(adjustedIdx, 0, moving)
      return { ...n, children: without }
    })
    return {
      doc: { ...doc, root: nextRoot },
      selectedId: nodeId,
      changed: true,
    }
  }

  // Move across parents: remove from oldParent and insert into newParent
  const detachedRoot = mapTree(doc.root, (n) => {
    if (n.id !== oldParentInfo.parent.id) return n
    const remaining = n.children.filter((c) => c.id !== nodeId)
    const next: MindMapNode = { ...n, children: remaining }
    if (remaining.length === 0) delete next.collapsed
    return next
  })

  const attachedRoot = mapTree(detachedRoot, (n) => {
    if (n.id !== newParentId) return n
    const nextChildren = [...n.children]
    const idx =
      insertIndex === undefined
        ? nextChildren.length
        : Math.max(0, Math.min(nextChildren.length, insertIndex))
    nextChildren.splice(idx, 0, moving)
    const next: MindMapNode = { ...n, children: nextChildren }
    delete next.collapsed
    return next
  })

  return {
    doc: { ...doc, root: attachedRoot },
    selectedId: nodeId,
    changed: true,
  }
}

export function createHistory(
  initialDoc: MindMapDocument,
  initialSelectedId: string,
  limit = MINDMAP_HISTORY_LIMIT,
): MindMapHistory {
  return {
    past: [],
    present: {
      doc: cloneDocument(initialDoc),
      selectedId: initialSelectedId,
    },
    future: [],
    limit: Math.max(1, limit),
  }
}

export function pushHistory(
  history: MindMapHistory,
  nextDoc: MindMapDocument,
  nextSelectedId: string,
): MindMapHistory {
  const nextPast = [...history.past, history.present]
  if (nextPast.length > history.limit) {
    nextPast.splice(0, nextPast.length - history.limit)
  }
  return {
    past: nextPast,
    present: {
      doc: cloneDocument(nextDoc),
      selectedId: nextSelectedId,
    },
    future: [],
    limit: history.limit,
  }
}

export function canUndo(history: MindMapHistory): boolean {
  return history.past.length > 0
}

export function canRedo(history: MindMapHistory): boolean {
  return history.future.length > 0
}

export function undoHistory(history: MindMapHistory): MindMapHistory {
  if (history.past.length === 0) return history
  const prev = history.past[history.past.length - 1]
  return {
    past: history.past.slice(0, -1),
    present: prev,
    future: [history.present, ...history.future].slice(0, history.limit),
    limit: history.limit,
  }
}

export function redoHistory(history: MindMapHistory): MindMapHistory {
  if (history.future.length === 0) return history
  const next = history.future[0]
  return {
    past: [...history.past, history.present].slice(-history.limit),
    present: next,
    future: history.future.slice(1),
    limit: history.limit,
  }
}
