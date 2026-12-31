// Interactive SVG + DOM mind map canvas component (ADR 0021 3A, Issue #208).
// Pure Pointer Events drag-to-reparent (zero HTML5 `draggable`), zero
// window keydown listeners (all canvas commands flow through ADR 0002).
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { registerKeyInterceptor } from '../../commands/dispatcher'
import { t } from '../../i18n'
import type { LayoutNode, LayoutResult } from './layout'
import {
  MINDMAP_FALLBACK_VIEWPORT_HEIGHT,
  MINDMAP_FALLBACK_VIEWPORT_WIDTH,
  MINDMAP_MIN_MEASURED_SIZE,
  clampMindMapViewport,
  clampMindMapViewportForZoom,
  computeWheelZoomTarget,
  zoomViewportAroundCenter,
  type MindMapLayoutMode,
  type MindMapViewport,
} from './model'

export interface MindMapCanvasViewProps {
  layout: LayoutResult
  selectedId: string
  editingId: string | null
  editingInitialText: string
  layoutMode: MindMapLayoutMode
  viewport: MindMapViewport
  canUndo: boolean
  canRedo: boolean
  canDropTarget: (draggedId: string, candidateParentId: string) => boolean
  onSelectNode: (nodeId: string) => void
  onStartEdit: (nodeId: string) => void
  onCommitEdit: (nodeId: string, text: string) => void
  onCancelEdit: () => void
  onToggleCollapse: (nodeId: string) => void
  onReparent: (draggedId: string, targetParentId: string) => void
  onViewportChange: (next: MindMapViewport) => void
  onAddChild: (parentId?: string) => void
  onAddSibling: () => void
  onToggleLayout: () => void
  onUndo: () => void
  onRedo: () => void
  onZoomIn: () => void
  onZoomOut: () => void
  onZoomFit: () => void
  onAgentExpandNode?: () => void
  onAgentGenerateOutline?: () => void
  onFocusRoot: () => void
}

interface DragState {
  nodeId: string
  text: string
  startX: number
  startY: number
  curX: number
  curY: number
  worldX: number
  worldY: number
  active: boolean
  dropTargetId: string | null
}

interface PanState {
  startX: number
  startY: number
  originX: number
  originY: number
}

const DRAG_THRESHOLD_PX = 6

function findNodeAtWorldPoint(
  nodes: readonly LayoutNode[],
  wx: number,
  wy: number,
  excludeId: string,
): LayoutNode | null {
  const hitPad = 8
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i]
    if (n.id === excludeId) continue
    if (
      wx >= n.x - hitPad &&
      wx <= n.x + n.width + hitPad &&
      wy >= n.y - hitPad &&
      wy <= n.y + n.height + hitPad
    ) {
      return n
    }
  }
  return null
}

interface InlineNodeInputProps {
  initialText: string
  onCommit: (text: string) => void
  onCancel: () => void
}

function InlineNodeInput({ initialText, onCommit, onCancel }: InlineNodeInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const isComposingRef = useRef(false)
  const settledRef = useRef(false)
  const [draft, setDraft] = useState(initialText)

  useEffect(() => {
    const el = inputRef.current
    if (el) {
      el.focus({ preventScroll: true })
      el.select()
    }
  }, [])

  const commit = (val: string) => {
    if (settledRef.current) return
    settledRef.current = true
    onCommit(val)
  }

  const cancel = () => {
    if (settledRef.current) return
    settledRef.current = true
    onCancel()
  }

  return (
    <input
      ref={inputRef}
      type="text"
      className="wb-mindmap-node-input"
      aria-label={t('mindmap.editNodeInput')}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onCompositionStart={() => {
        isComposingRef.current = true
      }}
      onCompositionEnd={() => {
        isComposingRef.current = false
      }}
      onKeyDown={(e) => {
        if (isComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
          return
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault()
          e.stopPropagation()
          commit(draft)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          cancel()
        }
      }}
      onBlur={() => commit(draft)}
    />
  )
}

export function MindMapCanvasView(props: MindMapCanvasViewProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const agentMenuWrapRef = useRef<HTMLDivElement | null>(null)
  const agentTriggerRef = useRef<HTMLButtonElement | null>(null)
  const agentItemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const [panState, setPanState] = useState<PanState | null>(null)
  const [dragState, setDragState] = useState<DragState | null>(null)
  const [agentMenuOpen, setAgentMenuOpen] = useState(false)
  const [agentMenuActiveIdx, setAgentMenuActiveIdx] = useState(0)

  const selectedNodeLabel =
    props.layout.nodeMap.get(props.selectedId)?.text?.trim() ||
    props.layout.nodes[0]?.text?.trim() ||
    t('mindmap.untitledNode')

  useEffect(() => {
    if (!agentMenuOpen) return
    const onPointerDown = (ev: PointerEvent) => {
      if (agentMenuWrapRef.current && !agentMenuWrapRef.current.contains(ev.target as Node)) {
        setAgentMenuOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    const unregEsc = registerKeyInterceptor((ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        setAgentMenuOpen(false)
        agentTriggerRef.current?.focus({ preventScroll: true })
        return true
      }
      return false
    })
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      unregEsc()
    }
  }, [agentMenuOpen])

  useEffect(() => {
    if (!agentMenuOpen) return
    agentItemRefs.current[agentMenuActiveIdx]?.focus({ preventScroll: true })
  }, [agentMenuOpen, agentMenuActiveIdx])

  const openAgentMenu = (initialIdx = 0) => {
    setAgentMenuActiveIdx(initialIdx)
    setAgentMenuOpen(true)
  }

  const handleAgentMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const count = 2
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      e.stopPropagation()
      setAgentMenuActiveIdx((prev) => (prev + 1) % count)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      setAgentMenuActiveIdx((prev) => (prev - 1 + count) % count)
    } else if (e.key === 'Home') {
      e.preventDefault()
      e.stopPropagation()
      setAgentMenuActiveIdx(0)
    } else if (e.key === 'End') {
      e.preventDefault()
      e.stopPropagation()
      setAgentMenuActiveIdx(count - 1)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setAgentMenuOpen(false)
      agentTriggerRef.current?.focus({ preventScroll: true })
    }
  }
  const wheelStateRef = useRef({
    viewport: props.viewport,
    bounds: props.layout.bounds,
    onViewportChange: props.onViewportChange,
  })

  useLayoutEffect(() => {
    wheelStateRef.current = {
      viewport: props.viewport,
      bounds: props.layout.bounds,
      onViewportChange: props.onViewportChange,
    }
  }, [props.viewport, props.layout.bounds, props.onViewportChange])

  useEffect(() => {
    const el = viewportRef.current
    if (!el) return

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault()
      const { viewport, bounds, onViewportChange } = wheelStateRef.current
      const rect = el.getBoundingClientRect()
      const width =
        rect.width > MINDMAP_MIN_MEASURED_SIZE ? rect.width : MINDMAP_FALLBACK_VIEWPORT_WIDTH
      const height =
        rect.height > MINDMAP_MIN_MEASURED_SIZE ? rect.height : MINDMAP_FALLBACK_VIEWPORT_HEIGHT
      if (e.ctrlKey || e.metaKey) {
        if (!Number.isFinite(e.deltaY) || e.deltaY === 0) return
        const targetZoom = computeWheelZoomTarget(viewport.zoom, e.deltaY, e.deltaMode)
        const zoomed = zoomViewportAroundCenter(viewport, targetZoom, width, height)
        const next = clampMindMapViewportForZoom(zoomed, bounds, width, height)
        wheelStateRef.current.viewport = next
        onViewportChange(next)
        return
      }
      const next = clampMindMapViewport(
        {
          x: viewport.x - e.deltaX,
          y: viewport.y - e.deltaY,
          zoom: viewport.zoom,
        },
        bounds,
        width,
        height,
      )
      wheelStateRef.current.viewport = next
      onViewportChange(next)
    }

    el.addEventListener('wheel', handleWheel, { passive: false })
    return () => {
      el.removeEventListener('wheel', handleWheel)
    }
  }, [])

  const clientToWorld = (clientX: number, clientY: number): { x: number; y: number } => {
    const rect = viewportRef.current?.getBoundingClientRect() ?? { left: 0, top: 0 }
    return {
      x: (clientX - rect.left - props.viewport.x) / props.viewport.zoom,
      y: (clientY - rect.top - props.viewport.y) / props.viewport.zoom,
    }
  }

  const handleViewportPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement | null
    if (
      target?.closest('.wb-mindmap-node') ||
      target?.closest('.wb-mindmap-toolbar') ||
      target?.closest('.wb-mindmap-zoombar')
    ) {
      return
    }
    props.onFocusRoot()
    setPanState({
      startX: e.clientX,
      startY: e.clientY,
      originX: props.viewport.x,
      originY: props.viewport.y,
    })
    if (typeof e.currentTarget.setPointerCapture === 'function') {
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      } catch {
        // Ignore capture errors in synthetic test environments.
      }
    }
  }

  const handleViewportPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (panState) {
      const rect = viewportRef.current?.getBoundingClientRect()
      const width =
        rect && rect.width > MINDMAP_MIN_MEASURED_SIZE
          ? rect.width
          : MINDMAP_FALLBACK_VIEWPORT_WIDTH
      const height =
        rect && rect.height > MINDMAP_MIN_MEASURED_SIZE
          ? rect.height
          : MINDMAP_FALLBACK_VIEWPORT_HEIGHT
      props.onViewportChange(
        clampMindMapViewport(
          {
            x: panState.originX + (e.clientX - panState.startX),
            y: panState.originY + (e.clientY - panState.startY),
            zoom: props.viewport.zoom,
          },
          props.layout.bounds,
          width,
          height,
        ),
      )
      return
    }
    if (dragState) {
      const dx = e.clientX - dragState.startX
      const dy = e.clientY - dragState.startY
      const active = dragState.active || Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX
      const world = clientToWorld(e.clientX, e.clientY)
      let dropTargetId: string | null = null
      if (active) {
        const hit = findNodeAtWorldPoint(props.layout.nodes, world.x, world.y, dragState.nodeId)
        if (hit && props.canDropTarget(dragState.nodeId, hit.id)) {
          dropTargetId = hit.id
        }
      }
      setDragState({
        ...dragState,
        curX: e.clientX,
        curY: e.clientY,
        worldX: world.x,
        worldY: world.y,
        active,
        dropTargetId,
      })
    }
  }

  const finishPointerInteraction = (commitDrop: boolean) => {
    if (panState) {
      setPanState(null)
    }
    if (dragState) {
      const finished = dragState
      setDragState(null)
      if (commitDrop && finished.active && finished.dropTargetId) {
        props.onReparent(finished.nodeId, finished.dropTargetId)
      }
      props.onFocusRoot()
    }
  }

  const handleNodePointerDown = (e: React.PointerEvent<HTMLDivElement>, node: LayoutNode) => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement | null
    if (
      target?.closest('.wb-mindmap-node-actions') ||
      target?.closest('.wb-mindmap-collapse-btn') ||
      target?.closest('.wb-mindmap-add-child-btn') ||
      target?.closest('.wb-mindmap-node-input')
    ) {
      return
    }
    e.stopPropagation()
    props.onSelectNode(node.id)
    props.onFocusRoot()
    if (node.depth === 0 || props.editingId === node.id) return
    const world = clientToWorld(e.clientX, e.clientY)
    setDragState({
      nodeId: node.id,
      text: node.text,
      startX: e.clientX,
      startY: e.clientY,
      curX: e.clientX,
      curY: e.clientY,
      worldX: world.x,
      worldY: world.y,
      active: false,
      dropTargetId: null,
    })
    if (typeof viewportRef.current?.setPointerCapture === 'function') {
      try {
        viewportRef.current.setPointerCapture(e.pointerId)
      } catch {
        // Ignore capture errors in synthetic test environments.
      }
    }
  }

  const dragPreviewPath = (() => {
    if (!dragState?.active || !dragState.dropTargetId) return null
    const target = props.layout.nodeMap.get(dragState.dropTargetId)
    if (!target) return null
    const tx = target.x + target.width / 2
    const ty = target.y + target.height / 2
    return `M ${tx} ${ty} L ${dragState.worldX} ${dragState.worldY}`
  })()

  const highlightedEdgeTargets = new Set<string>()
  let cursorNode = props.layout.nodeMap.get(props.selectedId)
  while (cursorNode?.parentId) {
    highlightedEdgeTargets.add(cursorNode.id)
    cursorNode = props.layout.nodeMap.get(cursorNode.parentId)
  }

  const zoomPercent = `${Math.round(props.viewport.zoom * 100)}%`

  return (
    <div
      ref={viewportRef}
      className={`wb-mindmap-viewport${panState ? ' is-panning' : ''}`}
      data-testid="mindmap-viewport"
      onPointerDown={handleViewportPointerDown}
      onPointerMove={handleViewportPointerMove}
      onPointerUp={() => finishPointerInteraction(true)}
      onPointerCancel={() => finishPointerInteraction(false)}
    >
      <div
        className="wb-mindmap-world"
        style={{
          transform: `translate(${props.viewport.x}px, ${props.viewport.y}px) scale(${props.viewport.zoom})`,
        }}
      >
        <svg className="wb-mindmap-edges" width="1" height="1" aria-hidden="true">
          {props.layout.edges.map((edge) => {
            const highlighted = highlightedEdgeTargets.has(edge.toId)
            const edgeDepth = props.layout.nodeMap.get(edge.toId)?.depth ?? 1
            return (
              <path
                key={edge.id}
                d={edge.path}
                className={`wb-mindmap-edge${highlighted ? ' is-highlighted' : ''}`}
                data-edge-from={edge.fromId}
                data-edge-to={edge.toId}
                data-edge-depth={Math.min(edgeDepth, 3)}
              />
            )
          })}
          {dragPreviewPath && <path d={dragPreviewPath} className="wb-mindmap-drag-preview-line" />}
        </svg>

        {props.layout.nodes.map((node) => {
          const isRoot = node.depth === 0
          const depthTier = Math.min(node.depth, 3)
          const isSelected = node.id === props.selectedId
          const isEditing = node.id === props.editingId
          const isDragging = dragState?.active === true && dragState.nodeId === node.id
          const isDropTarget = dragState?.active === true && dragState.dropTargetId === node.id
          const showCollapseBtn = node.childCount > 0 && !isRoot
          const actionsSide = node.side === 'left' ? 'is-left' : 'is-right'

          return (
            <div
              key={node.id}
              role="treeitem"
              aria-selected={isSelected}
              aria-expanded={node.childCount > 0 ? !node.collapsed : undefined}
              data-node-id={node.id}
              data-node-depth={node.depth}
              data-depth={depthTier}
              className={[
                'wb-mindmap-node',
                `is-depth-${depthTier}`,
                isRoot ? 'is-root' : '',
                isSelected ? 'is-selected' : '',
                isDragging ? 'is-dragging' : '',
                isDropTarget ? 'is-drop-target' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              style={{
                left: `${node.x}px`,
                top: `${node.y}px`,
                width: `${node.width}px`,
                minHeight: `${node.height}px`,
              }}
              onPointerDown={(e) => handleNodePointerDown(e, node)}
              onDoubleClick={(e) => {
                e.stopPropagation()
                props.onStartEdit(node.id)
              }}
            >
              {isEditing ? (
                <InlineNodeInput
                  key={node.id}
                  initialText={props.editingInitialText}
                  onCommit={(val) => {
                    props.onCommitEdit(node.id, val)
                    props.onFocusRoot()
                  }}
                  onCancel={() => {
                    props.onCancelEdit()
                    props.onFocusRoot()
                  }}
                />
              ) : (
                <span className="wb-mindmap-node-label">{node.text}</span>
              )}

              <div
                className={`wb-mindmap-node-actions ${actionsSide}${showCollapseBtn && node.collapsed ? ' has-collapsed' : ''}`}
                onPointerDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                {showCollapseBtn && (
                  <button
                    type="button"
                    className={`wb-mindmap-collapse-btn${node.collapsed ? ' is-collapsed' : ''}`}
                    data-collapse-node={node.id}
                    title={node.collapsed ? t('mindmap.expandBranch') : t('mindmap.collapseBranch')}
                    aria-label={
                      node.collapsed ? t('mindmap.expandBranch') : t('mindmap.collapseBranch')
                    }
                    onPointerDown={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation()
                      props.onToggleCollapse(node.id)
                      props.onFocusRoot()
                    }}
                  >
                    {node.collapsed ? `+${node.hiddenDescendantCount}` : '−'}
                  </button>
                )}
                <button
                  type="button"
                  className="wb-mindmap-add-child-btn"
                  data-add-child-node={node.id}
                  title={t('mindmap.quickAddChild')}
                  aria-label={t('mindmap.quickAddChild')}
                  onPointerDown={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    props.onAddChild(node.id)
                  }}
                >
                  +
                </button>
              </div>
            </div>
          )
        })}
      </div>

      {dragState?.active && (
        <div
          className="wb-mindmap-drag-ghost"
          style={{ left: `${dragState.curX + 12}px`, top: `${dragState.curY + 12}px` }}
        >
          {dragState.text}
        </div>
      )}

      <div className="wb-mindmap-toolbar" role="toolbar" aria-label={t('mindmap.toolbarLabel')}>
        <button
          type="button"
          className="wb-mindmap-btn wb-mindmap-btn-primary"
          data-action="add-child"
          title={t('cmd.mindmap.addChild')}
          onClick={() => {
            props.onAddChild()
          }}
        >
          {t('mindmap.addChildBtn')}
        </button>
        <button
          type="button"
          className="wb-mindmap-btn"
          data-action="add-sibling"
          title={t('cmd.mindmap.addSibling')}
          onClick={() => {
            props.onAddSibling()
          }}
        >
          {t('mindmap.addSiblingBtn')}
        </button>
        <span className="wb-mindmap-sep" aria-hidden="true" />
        <button
          type="button"
          className="wb-mindmap-btn"
          data-action="toggle-layout"
          title={t('cmd.mindmap.toggleLayout')}
          onClick={() => {
            props.onToggleLayout()
            props.onFocusRoot()
          }}
        >
          {props.layoutMode === 'balanced' ? t('mindmap.layoutBalanced') : t('mindmap.layoutRight')}
        </button>
        <span className="wb-mindmap-sep" aria-hidden="true" />
        <button
          type="button"
          className="wb-mindmap-btn"
          data-action="undo"
          title={t('cmd.mindmap.undo')}
          disabled={!props.canUndo}
          onClick={() => {
            props.onUndo()
            props.onFocusRoot()
          }}
        >
          {t('mindmap.undoBtn')}
        </button>
        <button
          type="button"
          className="wb-mindmap-btn"
          data-action="redo"
          title={t('cmd.mindmap.redo')}
          disabled={!props.canRedo}
          onClick={() => {
            props.onRedo()
            props.onFocusRoot()
          }}
        >
          {t('mindmap.redoBtn')}
        </button>
        {(props.onAgentExpandNode || props.onAgentGenerateOutline) && (
          <>
            <span className="wb-mindmap-sep" aria-hidden="true" />
            <div className="wb-mindmap-agent-wrap" ref={agentMenuWrapRef}>
              <button
                ref={agentTriggerRef}
                type="button"
                className={`wb-mindmap-btn wb-mindmap-btn-primary wb-mindmap-agent-trigger${agentMenuOpen ? ' is-open' : ''}`}
                data-action="agent-collab"
                aria-haspopup="menu"
                aria-expanded={agentMenuOpen}
                title={t('mindmap.agent.collabTip')}
                onClick={() => {
                  if (agentMenuOpen) setAgentMenuOpen(false)
                  else openAgentMenu(0)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    e.stopPropagation()
                    openAgentMenu(0)
                  }
                }}
              >
                {t('mindmap.agent.collabBtn')}
              </button>
              {agentMenuOpen && (
                <div
                  className="wb-mindmap-agent-menu"
                  role="menu"
                  aria-label={t('mindmap.agent.menuLabel')}
                  data-testid="mindmap-agent-menu"
                  onKeyDown={handleAgentMenuKeyDown}
                >
                  <button
                    ref={(el) => {
                      agentItemRefs.current[0] = el
                    }}
                    type="button"
                    role="menuitem"
                    className={`wb-mindmap-agent-item${agentMenuActiveIdx === 0 ? ' is-active' : ''}`}
                    data-action="agent-expand-node"
                    onMouseEnter={() => setAgentMenuActiveIdx(0)}
                    onClick={() => {
                      setAgentMenuOpen(false)
                      props.onAgentExpandNode?.()
                    }}
                  >
                    <span className="wb-mindmap-agent-item-title">
                      {t('mindmap.agent.expandNode')}
                    </span>
                    <span className="wb-mindmap-agent-item-sub">
                      {t('mindmap.agent.expandNodeSub', { node: selectedNodeLabel })}
                    </span>
                  </button>
                  <button
                    ref={(el) => {
                      agentItemRefs.current[1] = el
                    }}
                    type="button"
                    role="menuitem"
                    className={`wb-mindmap-agent-item${agentMenuActiveIdx === 1 ? ' is-active' : ''}`}
                    data-action="agent-generate-outline"
                    onMouseEnter={() => setAgentMenuActiveIdx(1)}
                    onClick={() => {
                      setAgentMenuOpen(false)
                      props.onAgentGenerateOutline?.()
                    }}
                  >
                    <span className="wb-mindmap-agent-item-title">
                      {t('mindmap.agent.generateOutline')}
                    </span>
                    <span className="wb-mindmap-agent-item-sub">
                      {t('mindmap.agent.generateOutlineSub')}
                    </span>
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      <div className="wb-mindmap-zoombar" role="toolbar" aria-label={t('mindmap.zoombarLabel')}>
        <button
          type="button"
          className="wb-mindmap-btn"
          data-action="zoom-out"
          title={t('cmd.mindmap.zoomOut')}
          aria-label={t('cmd.mindmap.zoomOut')}
          onClick={() => {
            props.onZoomOut()
            props.onFocusRoot()
          }}
        >
          −
        </button>
        <span className="wb-mindmap-zoom-label" data-testid="mindmap-zoom-label">
          {zoomPercent}
        </span>
        <button
          type="button"
          className="wb-mindmap-btn"
          data-action="zoom-in"
          title={t('cmd.mindmap.zoomIn')}
          aria-label={t('cmd.mindmap.zoomIn')}
          onClick={() => {
            props.onZoomIn()
            props.onFocusRoot()
          }}
        >
          +
        </button>
        <span className="wb-mindmap-sep" aria-hidden="true" />
        <button
          type="button"
          className="wb-mindmap-btn"
          data-action="zoom-fit"
          title={t('cmd.mindmap.zoomFit')}
          onClick={() => {
            props.onZoomFit()
            props.onFocusRoot()
          }}
        >
          {t('mindmap.fitBtn')}
        </button>
      </div>
    </div>
  )
}
