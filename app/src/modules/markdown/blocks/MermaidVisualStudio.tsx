// Scheme 3 Dotted Dual-Pane Mermaid Visual Studio (ADR 0022, Issue #311).
// Lazily loaded via dynamic import() when the user clicks "Visual Edit" on a
// rendered Mermaid block. Strictly element-scoped keyboard handling (zero
// window keydown listeners) and single-transaction CM6 writeback on Apply.
import './mermaidStudio.css'
import { useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react'
import { t, type Key } from '../../../i18n'
import { cachedMermaidSvg, renderMermaid } from '../mermaidrender'
import { prepareFallbackSvg, type PreparedMermaidSvg } from '../mermaidSvg'
import {
  addDownstreamNode,
  addFlowchartEdge,
  addFlowchartNode,
  deleteFlowchartEdge,
  deleteFlowchartNode,
  layoutFlowchart,
  MERMAID_TEMPLATES,
  parseFlowchart,
  serializeFlowchart,
  setFlowchartDirection,
  updateFlowchartEdge,
  updateFlowchartNode,
  type FlowchartDirection,
  type FlowchartEdgeStyle,
  type FlowchartModel,
  type FlowchartShape,
} from './mermaidFlowchart'

export interface MermaidVisualStudioProps {
  initialSource: string
  onApply: (nextSource: string) => void
  onClose: () => void
  onExportSvg?: (source: string) => Promise<void> | void
}

type StudioSelection = { kind: 'node'; id: string } | { kind: 'edge'; id: string } | null

interface HistoryState {
  past: string[]
  present: string
  future: string[]
}

const HISTORY_LIMIT = 60
const MIN_ZOOM = 0.4
const MAX_ZOOM = 2.2

function clampZoom(z: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z))
}

function computeFitViewport(
  canvasW: number,
  canvasH: number,
  bounds: { minX: number; minY: number; width: number; height: number },
  topReserve = 48,
): { x: number; y: number; zoom: number } {
  const w = canvasW > 80 ? canvasW : 680
  const h = canvasH > 80 ? canvasH : 520
  const padX = 56
  const padBottom = 56
  const availW = Math.max(120, w - padX * 2)
  const availH = Math.max(120, h - topReserve - padBottom)
  const zoom = clampZoom(
    Math.min(availW / Math.max(1, bounds.width), availH / Math.max(1, bounds.height), 1),
  )
  const cx = bounds.minX + bounds.width / 2
  const cy = bounds.minY + bounds.height / 2
  const centerY = topReserve + availH / 2
  return {
    x: Math.round(w / 2 - cx * zoom),
    y: Math.round(centerY - cy * zoom),
    zoom,
  }
}

function pushSourceHistory(h: HistoryState, next: string): HistoryState {
  if (next === h.present) return h
  const past = [...h.past, h.present]
  if (past.length > HISTORY_LIMIT) past.shift()
  return { past, present: next, future: [] }
}

const TEMPLATE_LABEL_KEYS: Record<(typeof MERMAID_TEMPLATES)[number]['id'], Key> = {
  architecture: 'mermaid.studio.tplArchitecture',
  decision: 'mermaid.studio.tplDecision',
  sequence: 'mermaid.studio.tplSequence',
  state: 'mermaid.studio.tplState',
  er: 'mermaid.studio.tplEr',
}

const TEMPLATE_SOURCE_KEYS: Record<(typeof MERMAID_TEMPLATES)[number]['id'], Key> = {
  architecture: 'mermaid.studio.tplSourceArchitecture',
  decision: 'mermaid.studio.tplSourceDecision',
  sequence: 'mermaid.studio.tplSourceSequence',
  state: 'mermaid.studio.tplSourceState',
  er: 'mermaid.studio.tplSourceEr',
}

const SHAPES: readonly { value: FlowchartShape; labelKey: Key }[] = [
  { value: 'rounded', labelKey: 'mermaid.studio.shapeRounded' },
  { value: 'rect', labelKey: 'mermaid.studio.shapeRect' },
  { value: 'diamond', labelKey: 'mermaid.studio.shapeDiamond' },
  { value: 'pill', labelKey: 'mermaid.studio.shapePill' },
]

const EDGE_STYLES: readonly { value: FlowchartEdgeStyle; labelKey: Key }[] = [
  { value: 'solid', labelKey: 'mermaid.studio.edgeSolid' },
  { value: 'dashed', labelKey: 'mermaid.studio.edgeDashed' },
  { value: 'thick', labelKey: 'mermaid.studio.edgeThick' },
]

interface InlineLabelInputProps {
  initialValue: string
  onCommit: (next: string) => void
  onCancel: () => void
}

function InlineLabelInput({ initialValue, onCommit, onCancel }: InlineLabelInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const settledRef = useRef(false)
  const composingRef = useRef(false)
  const [draft, setDraft] = useState(initialValue)

  useEffect(() => {
    const el = inputRef.current
    if (el) {
      el.focus({ preventScroll: true })
      el.select()
    }
  }, [])

  const finishCommit = (val: string) => {
    if (settledRef.current) return
    settledRef.current = true
    onCommit(val)
  }

  const finishCancel = () => {
    if (settledRef.current) return
    settledRef.current = true
    onCancel()
  }

  return (
    <input
      ref={inputRef}
      type="text"
      className="wb-ms-node-input"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onCompositionStart={() => {
        composingRef.current = true
      }}
      onCompositionEnd={() => {
        composingRef.current = false
      }}
      onKeyDown={(e) => {
        if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return
        if (e.key === 'Enter') {
          e.preventDefault()
          e.stopPropagation()
          finishCommit(draft)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          finishCancel()
        }
      }}
      onBlur={() => finishCommit(draft)}
    />
  )
}

interface InspectorTextInputProps {
  initialValue: string
  testId: string
  inputRef?: RefObject<HTMLInputElement | null>
  normalize?: (raw: string) => string
  onCommit: (next: string) => void
}

function InspectorTextInput({
  initialValue,
  testId,
  inputRef,
  normalize,
  onCommit,
}: InspectorTextInputProps) {
  const [draft, setDraft] = useState(initialValue)
  const composingRef = useRef(false)
  const skipBlurRef = useRef(false)

  const commitDraft = (val: string) => {
    const next = normalize ? normalize(val) : val
    setDraft(next)
    if (next !== initialValue) {
      onCommit(next)
    }
  }

  return (
    <input
      ref={inputRef}
      type="text"
      className="wb-ms-inspector-input"
      data-testid={testId}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onCompositionStart={() => {
        composingRef.current = true
      }}
      onCompositionEnd={() => {
        composingRef.current = false
      }}
      onKeyDown={(e) => {
        if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return
        if (e.key === 'Enter') {
          e.preventDefault()
          e.stopPropagation()
          skipBlurRef.current = true
          commitDraft(draft)
          e.currentTarget.blur()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          skipBlurRef.current = true
          setDraft(initialValue)
          e.currentTarget.blur()
        }
      }}
      onBlur={() => {
        if (skipBlurRef.current) {
          skipBlurRef.current = false
          return
        }
        commitDraft(draft)
      }}
    />
  )
}

export function MermaidVisualStudio({
  initialSource,
  onApply,
  onClose,
  onExportSvg,
}: MermaidVisualStudioProps) {
  const instanceUid = useId().replace(/[^A-Za-z0-9_-]/g, '')
  const arrowMarkerId = `wb-ms-arrow-${instanceUid}`
  const arrowActiveMarkerId = `wb-ms-arrow-active-${instanceUid}`
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const edgeLabelInputRef = useRef<HTMLInputElement | null>(null)
  const sourceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastFittedKeyRef = useRef<string | null>(null)

  const [history, setHistory] = useState<HistoryState>(() => ({
    past: [],
    present: initialSource,
    future: [],
  }))
  const [sourceDraft, setSourceDraft] = useState(initialSource)
  const [selection, setSelection] = useState<StudioSelection>(null)
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null)
  const [connectMode, setConnectMode] = useState(false)
  const [connectSourceId, setConnectSourceId] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<'source' | 'list'>('source')
  const [fitToken, setFitToken] = useState(0)
  const [viewport, setViewport] = useState({ x: 32, y: 48, zoom: 1 })
  const [panState, setPanState] = useState<{
    startX: number
    startY: number
    originX: number
    originY: number
  } | null>(null)

  // Live fallback SVG state (preserves last valid SVG on syntax errors — zero flicker;
  // initializes synchronously from cache on mount for instant 0ms preview).
  const [fallbackState, setFallbackState] = useState<{
    source: string
    prepared: PreparedMermaidSvg
  } | null>(() => {
    const initParsed = parseFlowchart(initialSource)
    if (initParsed.supported) return null
    const hit = cachedMermaidSvg(initialSource)
    if (!hit) return null
    return { source: initialSource, prepared: prepareFallbackSvg(hit) }
  })
  const [fallbackError, setFallbackError] = useState<{ source: string; message: string } | null>(
    null,
  )

  const parsed = useMemo(() => parseFlowchart(history.present), [history.present])
  const layout = useMemo(() => (parsed.supported ? layoutFlowchart(parsed.model) : null), [parsed])
  const syncCachedFallback = useMemo(() => {
    if (parsed.supported) return null
    const hit = cachedMermaidSvg(history.present)
    if (!hit) return null
    return prepareFallbackSvg(hit)
  }, [history.present, parsed.supported])
  const displayedFallback: PreparedMermaidSvg | null = parsed.supported
    ? null
    : fallbackState?.source === history.present
      ? fallbackState.prepared
      : (syncCachedFallback ?? fallbackState?.prepared ?? null)
  const activeFallbackError =
    !parsed.supported && fallbackError?.source === history.present ? fallbackError.message : null

  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true })
    return () => {
      if (sourceTimerRef.current !== null) clearTimeout(sourceTimerRef.current)
    }
  }, [])

  // Render live SVG via renderMermaid() whenever in safe fallback mode.
  // Cache hits resolve via microtask (already painted synchronously via syncCachedFallback);
  // cache misses render immediately if no preview exists yet, or debounce 140ms while typing.
  useEffect(() => {
    if (parsed.supported) return
    let cancelled = false
    const targetSource = history.present
    const cachedHit = cachedMermaidSvg(targetSource)
    if (cachedHit !== undefined) {
      void Promise.resolve(cachedHit).then((svg) => {
        if (cancelled) return
        setFallbackState((prev) =>
          prev?.source === targetSource
            ? prev
            : { source: targetSource, prepared: prepareFallbackSvg(svg) },
        )
        setFallbackError(null)
      })
      return () => {
        cancelled = true
      }
    }
    const timer = setTimeout(() => {
      void renderMermaid(targetSource).then((res) => {
        if (cancelled) return
        if (res.ok && res.svg !== undefined) {
          setFallbackState({ source: targetSource, prepared: prepareFallbackSvg(res.svg) })
          setFallbackError(null)
        } else {
          setFallbackError({
            source: targetSource,
            message: res.error ?? t('block.mermaidFailed'),
          })
        }
      })
    }, 140)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [history.present, parsed.supported])

  // Auto-fit & center on initial open, template switch, or mode switch (both flowchart & fallback)
  const fitKey =
    parsed.supported && layout
      ? `flowchart:${fitToken}`
      : !parsed.supported && displayedFallback
        ? `fallback:${fitToken}:${displayedFallback.width}x${displayedFallback.height}`
        : null

  useEffect(() => {
    if (!fitKey || lastFittedKeyRef.current === fitKey) return
    let cancelled = false
    const raf = requestAnimationFrame(() => {
      if (cancelled) return
      const rect = canvasRef.current?.getBoundingClientRect()
      const w = rect?.width ?? 680
      const h = rect?.height ?? 520
      if (parsed.supported && layout) {
        lastFittedKeyRef.current = fitKey
        setViewport(computeFitViewport(w, h, layout.bounds, 48))
      } else if (!parsed.supported && displayedFallback) {
        lastFittedKeyRef.current = fitKey
        setViewport(
          computeFitViewport(
            w,
            h,
            { minX: 0, minY: 0, width: displayedFallback.width, height: displayedFallback.height },
            64,
          ),
        )
      }
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(raf)
    }
  }, [fitKey, parsed.supported, layout, displayedFallback])

  const commitSource = (nextSource: string) => {
    if (sourceTimerRef.current !== null) {
      clearTimeout(sourceTimerRef.current)
      sourceTimerRef.current = null
    }
    setSourceDraft(nextSource)
    setHistory((h) => pushSourceHistory(h, nextSource))
  }

  const commitModel = (nextModel: FlowchartModel) => {
    const serialized = serializeFlowchart(nextModel)
    commitSource(serialized.source)
  }

  const handleSourceChange = (nextText: string) => {
    setSourceDraft(nextText)
    if (sourceTimerRef.current !== null) clearTimeout(sourceTimerRef.current)
    sourceTimerRef.current = setTimeout(() => {
      sourceTimerRef.current = null
      setHistory((h) => pushSourceHistory(h, nextText))
    }, 180)
  }

  const handleUndo = () => {
    setEditingNodeId(null)
    setHistory((h) => {
      if (h.past.length === 0) return h
      const prev = h.past[h.past.length - 1]
      setSourceDraft(prev)
      return {
        past: h.past.slice(0, -1),
        present: prev,
        future: [h.present, ...h.future],
      }
    })
  }

  const handleRedo = () => {
    setEditingNodeId(null)
    setHistory((h) => {
      if (h.future.length === 0) return h
      const next = h.future[0]
      setSourceDraft(next)
      return {
        past: [...h.past, h.present],
        present: next,
        future: h.future.slice(1),
      }
    })
  }

  const handleFit = () => {
    const rect = canvasRef.current?.getBoundingClientRect()
    const w = rect?.width ?? 680
    const h = rect?.height ?? 520
    if (parsed.supported && layout) {
      setViewport(computeFitViewport(w, h, layout.bounds, 48))
      return
    }
    if (!parsed.supported && displayedFallback) {
      setViewport(
        computeFitViewport(
          w,
          h,
          { minX: 0, minY: 0, width: displayedFallback.width, height: displayedFallback.height },
          64,
        ),
      )
      return
    }
    setViewport({ x: 32, y: 48, zoom: 1 })
  }

  const handleDirectionChange = (dir: FlowchartDirection) => {
    if (!parsed.supported) return
    commitModel(setFlowchartDirection(parsed.model, dir))
  }

  const handleAddNode = () => {
    if (!parsed.supported) return
    const res = addFlowchartNode(parsed.model, {
      label: t('mermaid.studio.newNodeDefault'),
      shape: 'rounded',
    })
    commitModel(res.model)
    setSelection({ kind: 'node', id: res.nodeId })
    setEditingNodeId(res.nodeId)
  }

  const handleAddDownstream = (parentId: string) => {
    if (!parsed.supported) return
    const res = addDownstreamNode(parsed.model, parentId, {
      label: t('mermaid.studio.newNodeDefault'),
      shape: 'rect',
    })
    commitModel(res.model)
    setSelection({ kind: 'node', id: res.nodeId })
    setEditingNodeId(res.nodeId)
  }

  const handleNodeClick = (nodeId: string) => {
    if (connectMode && parsed.supported) {
      if (!connectSourceId) {
        setConnectSourceId(nodeId)
        setSelection({ kind: 'node', id: nodeId })
        return
      }
      if (connectSourceId !== nodeId) {
        const res = addFlowchartEdge(parsed.model, connectSourceId, nodeId, { style: 'solid' })
        commitModel(res.model)
        setSelection({ kind: 'edge', id: res.edgeId })
      }
      setConnectMode(false)
      setConnectSourceId(null)
      return
    }
    setSelection({ kind: 'node', id: nodeId })
  }

  const handleTemplateSelect = (templateId: string) => {
    const found = MERMAID_TEMPLATES.find((tpl) => tpl.id === templateId)
    if (!found) return
    setSelection(null)
    setEditingNodeId(null)
    setConnectMode(false)
    setConnectSourceId(null)
    setFitToken((n) => n + 1)
    commitSource(t(TEMPLATE_SOURCE_KEYS[found.id]))
  }

  const selectedNode =
    parsed.supported && selection?.kind === 'node'
      ? (parsed.model.nodes.find((n) => n.id === selection.id) ?? null)
      : null
  const selectedLayoutNode =
    layout && selectedNode ? (layout.nodeMap.get(selectedNode.id) ?? null) : null

  const selectedEdge =
    parsed.supported && selection?.kind === 'edge'
      ? (parsed.model.edges.find((e) => e.id === selection.id) ?? null)
      : null
  const selectedLayoutEdge =
    layout && selectedEdge ? (layout.edges.find((e) => e.id === selectedEdge.id) ?? null) : null

  const sourceLines = sourceDraft.split(/\r?\n/)
  const highlightedLineNo = (() => {
    if (!parsed.supported || !selection) return null
    if (selection.kind === 'node') return parsed.nodeLines[selection.id] ?? null
    return parsed.edgeLines[selection.id] ?? null
  })()
  const highlightedLineText =
    highlightedLineNo && highlightedLineNo <= sourceLines.length
      ? sourceLines[highlightedLineNo - 1].trim()
      : null

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement | null
    if (
      target?.closest('.wb-ms-node') ||
      target?.closest('.wb-ms-propbar') ||
      target?.closest('.wb-ms-zoombar') ||
      target?.closest('.wb-ms-edge-label') ||
      target?.closest('.wb-ms-edge-hit') ||
      target?.closest('.wb-ms-banner')
    ) {
      return
    }
    setSelection(null)
    setEditingNodeId(null)
    setPanState({
      startX: e.clientX,
      startY: e.clientY,
      originX: viewport.x,
      originY: viewport.y,
    })
  }

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!panState) return
    setViewport((v) => ({
      ...v,
      x: panState.originX + (e.clientX - panState.startX),
      y: panState.originY + (e.clientY - panState.startY),
    }))
  }

  const handleCanvasWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault()
    if (e.ctrlKey || e.metaKey) {
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1
      setViewport((v) => ({ ...v, zoom: clampZoom(v.zoom * factor) }))
      return
    }
    setViewport((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }))
  }

  const handleDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (editingNodeId) {
        setEditingNodeId(null)
        return
      }
      if (connectMode) {
        setConnectMode(false)
        setConnectSourceId(null)
        return
      }
      onClose()
    }
  }

  const statusInfo = (() => {
    if (parsed.supported) {
      return { kind: 'valid' as const, text: t('mermaid.studio.statusValid') }
    }
    if (activeFallbackError) {
      return { kind: 'error' as const, text: t('mermaid.studio.statusError') }
    }
    if (parsed.reason === 'advanced_syntax') {
      return { kind: 'fallback' as const, text: t('mermaid.studio.statusFallbackAdvanced') }
    }
    return {
      kind: 'fallback' as const,
      text: t('mermaid.studio.statusFallbackDiagram', { kind: parsed.diagramKind }),
    }
  })()

  return (
    <div
      className="wb-ms-backdrop"
      data-testid="mermaid-studio-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        className="wb-ms-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('mermaid.studio.dialogTitle')}
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
      >
        <div className="wb-ms-topbar">
          <div className="wb-ms-top-left">
            {parsed.supported ? (
              <>
                <select
                  className="wb-ms-select"
                  data-testid="mermaid-studio-direction"
                  aria-label={t('mermaid.studio.flowchartLabel')}
                  value={parsed.model.direction === 'TB' ? 'TD' : parsed.model.direction}
                  onChange={(e) => handleDirectionChange(e.target.value as FlowchartDirection)}
                >
                  <option value="LR">{t('mermaid.studio.dirLR')}</option>
                  <option value="TD">{t('mermaid.studio.dirTD')}</option>
                  <option value="RL">{t('mermaid.studio.dirRL')}</option>
                  <option value="BT">{t('mermaid.studio.dirBT')}</option>
                </select>
                <button
                  type="button"
                  className="wb-ms-btn wb-ms-btn-soft"
                  data-action="studio-add-node"
                  onClick={handleAddNode}
                >
                  {t('mermaid.studio.addNode')}
                </button>
                <button
                  type="button"
                  className={`wb-ms-btn${connectMode ? ' is-active' : ''}`}
                  data-action="studio-connect"
                  aria-pressed={connectMode}
                  onClick={() => {
                    setConnectMode((prev) => !prev)
                    setConnectSourceId(null)
                  }}
                >
                  {t('mermaid.studio.addEdge')}
                </button>
              </>
            ) : (
              <span className="wb-ms-list-id">{parsed.diagramKind}</span>
            )}
            <select
              className="wb-ms-select"
              data-testid="mermaid-studio-template"
              aria-label={t('mermaid.studio.templates')}
              value=""
              onChange={(e) => {
                if (e.target.value) handleTemplateSelect(e.target.value)
              }}
            >
              <option value="" disabled>
                {t('mermaid.studio.templates')} ▾
              </option>
              {MERMAID_TEMPLATES.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {t(TEMPLATE_LABEL_KEYS[tpl.id])}
                </option>
              ))}
            </select>
          </div>

          <div className="wb-ms-top-right">
            <button
              type="button"
              className="wb-ms-btn"
              data-action="studio-undo"
              disabled={history.past.length === 0}
              onClick={handleUndo}
            >
              {t('mermaid.studio.undo')}
            </button>
            <button
              type="button"
              className="wb-ms-btn"
              data-action="studio-redo"
              disabled={history.future.length === 0}
              onClick={handleRedo}
            >
              {t('mermaid.studio.redo')}
            </button>
            <span className="wb-ms-sep" aria-hidden="true" />
            {onExportSvg && (
              <button
                type="button"
                className="wb-ms-btn"
                data-action="studio-export-svg"
                onClick={() => {
                  void onExportSvg(sourceDraft)
                }}
              >
                {t('mermaid.studio.exportSvg')}
              </button>
            )}
            <button
              type="button"
              className="wb-ms-btn"
              data-action="studio-cancel"
              onClick={onClose}
            >
              {t('mermaid.studio.cancel')}
            </button>
            <button
              type="button"
              className="wb-ms-btn wb-ms-btn-primary"
              data-action="studio-apply"
              onClick={() => onApply(sourceDraft)}
            >
              {t('mermaid.studio.applyClose')}
            </button>
          </div>
        </div>

        <div className="wb-ms-body">
          <div
            ref={canvasRef}
            className={`wb-ms-canvas-pane${panState ? ' is-panning' : ''}${connectMode ? ' is-connect-mode' : ''}`}
            data-testid="mermaid-studio-canvas"
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handleCanvasPointerMove}
            onPointerUp={() => setPanState(null)}
            onPointerCancel={() => setPanState(null)}
            onWheel={handleCanvasWheel}
          >
            {connectMode && parsed.supported && (
              <div className="wb-ms-banner" data-testid="mermaid-connect-banner">
                <span>
                  {connectSourceId
                    ? t('mermaid.studio.connectSourceSelected', { id: connectSourceId })
                    : t('mermaid.studio.connectModeHint')}
                </span>
              </div>
            )}

            {!parsed.supported && (
              <div className="wb-ms-banner" data-testid="mermaid-fallback-banner">
                <span>
                  {parsed.reason === 'advanced_syntax'
                    ? t('mermaid.studio.fallbackBannerAdvanced')
                    : t('mermaid.studio.fallbackBannerDiagram', { kind: parsed.diagramKind })}
                </span>
              </div>
            )}

            <div
              className="wb-ms-world"
              style={{
                transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
              }}
            >
              {parsed.supported && layout ? (
                <>
                  <svg
                    className="wb-ms-edges-svg"
                    width={Math.max(1, Math.ceil(layout.bounds.maxX + 120))}
                    height={Math.max(1, Math.ceil(layout.bounds.maxY + 120))}
                    aria-hidden="true"
                  >
                    <defs>
                      <marker
                        id={arrowMarkerId}
                        viewBox="0 0 10 10"
                        refX="8.5"
                        refY="5"
                        markerWidth="6"
                        markerHeight="6"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--ms-edge)" />
                      </marker>
                      <marker
                        id={arrowActiveMarkerId}
                        viewBox="0 0 10 10"
                        refX="8.5"
                        refY="5"
                        markerWidth="6"
                        markerHeight="6"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--ms-edge-active)" />
                      </marker>
                    </defs>
                    {layout.edges.map((edge) => {
                      const isSel = selection?.kind === 'edge' && selection.id === edge.id
                      return (
                        <g key={edge.id}>
                          <path
                            d={edge.path}
                            className="wb-ms-edge-hit"
                            data-studio-edge={edge.id}
                            onClick={(e) => {
                              e.stopPropagation()
                              setSelection({ kind: 'edge', id: edge.id })
                            }}
                          />
                          <path
                            d={edge.path}
                            className={[
                              'wb-ms-edge-line',
                              edge.style === 'dashed' ? 'is-dashed' : '',
                              edge.style === 'thick' ? 'is-thick' : '',
                              isSel ? 'is-selected' : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                            markerEnd={
                              isSel ? `url(#${arrowActiveMarkerId})` : `url(#${arrowMarkerId})`
                            }
                          />
                        </g>
                      )
                    })}
                  </svg>

                  {layout.edges.map((edge) => {
                    if (!edge.label) return null
                    const isSel = selection?.kind === 'edge' && selection.id === edge.id
                    return (
                      <button
                        key={`lbl-${edge.id}`}
                        type="button"
                        className={`wb-ms-edge-label${isSel ? ' is-selected' : ''}`}
                        style={{ left: `${edge.labelX}px`, top: `${edge.labelY}px` }}
                        onClick={(e) => {
                          e.stopPropagation()
                          setSelection({ kind: 'edge', id: edge.id })
                        }}
                      >
                        {edge.label}
                      </button>
                    )
                  })}

                  {layout.nodes.map((node) => {
                    const isSel = selection?.kind === 'node' && selection.id === node.id
                    const isEditing = editingNodeId === node.id
                    const isConnSrc = connectMode && connectSourceId === node.id
                    return (
                      <div
                        key={node.id}
                        className={[
                          'wb-ms-node',
                          isSel ? 'is-selected' : '',
                          isConnSrc ? 'is-connect-source' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        data-studio-node={node.id}
                        data-shape={node.shape}
                        style={{
                          left: `${node.x}px`,
                          top: `${node.y}px`,
                          width: `${node.width}px`,
                          height: `${node.height}px`,
                        }}
                        onClick={(e) => {
                          e.stopPropagation()
                          handleNodeClick(node.id)
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation()
                          setSelection({ kind: 'node', id: node.id })
                          setEditingNodeId(node.id)
                        }}
                      >
                        {isEditing ? (
                          <InlineLabelInput
                            key={node.id}
                            initialValue={node.label}
                            onCommit={(nextVal) => {
                              setEditingNodeId(null)
                              const trimmed = nextVal.trim() || node.id
                              commitModel(
                                updateFlowchartNode(parsed.model, node.id, { label: trimmed }),
                              )
                            }}
                            onCancel={() => setEditingNodeId(null)}
                          />
                        ) : (
                          <span className="wb-ms-node-text">{node.label}</span>
                        )}
                        <button
                          type="button"
                          className="wb-ms-node-plus"
                          data-add-downstream={node.id}
                          title={t('mermaid.studio.addDownstream')}
                          aria-label={t('mermaid.studio.addDownstream')}
                          onPointerDown={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation()
                            handleAddDownstream(node.id)
                          }}
                        >
                          +
                        </button>
                      </div>
                    )
                  })}

                  {selectedNode && selectedLayoutNode && !editingNodeId && (
                    <div
                      className="wb-ms-propbar"
                      data-testid="mermaid-node-propbar"
                      style={{
                        left: `${selectedLayoutNode.x + selectedLayoutNode.width / 2}px`,
                        top: `${selectedLayoutNode.y - 10}px`,
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {SHAPES.map((s) => (
                        <button
                          key={s.value}
                          type="button"
                          className={`wb-ms-prop-btn${selectedNode.shape === s.value ? ' is-active' : ''}`}
                          data-shape-option={s.value}
                          onClick={() =>
                            commitModel(
                              updateFlowchartNode(parsed.model, selectedNode.id, {
                                shape: s.value,
                              }),
                            )
                          }
                        >
                          {t(s.labelKey)}
                        </button>
                      ))}
                      <span className="wb-ms-sep" aria-hidden="true" />
                      <button
                        type="button"
                        className="wb-ms-prop-btn"
                        data-action="node-rename"
                        onClick={() => setEditingNodeId(selectedNode.id)}
                      >
                        {t('mermaid.studio.rename')}
                      </button>
                      <button
                        type="button"
                        className="wb-ms-prop-btn is-danger"
                        data-action="node-delete"
                        onClick={() => {
                          commitModel(deleteFlowchartNode(parsed.model, selectedNode.id))
                          setSelection(null)
                        }}
                      >
                        {t('mermaid.studio.delete')}
                      </button>
                    </div>
                  )}

                  {selectedEdge && selectedLayoutEdge && (
                    <div
                      className="wb-ms-propbar"
                      data-testid="mermaid-edge-propbar"
                      style={{
                        left: `${selectedLayoutEdge.labelX}px`,
                        top: `${selectedLayoutEdge.labelY - 14}px`,
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {EDGE_STYLES.map((st) => (
                        <button
                          key={st.value}
                          type="button"
                          className={`wb-ms-prop-btn${selectedEdge.style === st.value ? ' is-active' : ''}`}
                          data-edge-style-option={st.value}
                          onClick={() =>
                            commitModel(
                              updateFlowchartEdge(parsed.model, selectedEdge.id, {
                                style: st.value,
                              }),
                            )
                          }
                        >
                          {t(st.labelKey)}
                        </button>
                      ))}
                      <span className="wb-ms-sep" aria-hidden="true" />
                      <button
                        type="button"
                        className="wb-ms-prop-btn"
                        data-action="edge-edit-label"
                        onClick={() => {
                          edgeLabelInputRef.current?.focus({ preventScroll: true })
                          edgeLabelInputRef.current?.select()
                        }}
                      >
                        {t('mermaid.studio.editLabel')}
                      </button>
                      <button
                        type="button"
                        className="wb-ms-prop-btn is-danger"
                        data-action="edge-delete"
                        onClick={() => {
                          commitModel(deleteFlowchartEdge(parsed.model, selectedEdge.id))
                          setSelection(null)
                        }}
                      >
                        {t('mermaid.studio.delete')}
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <div
                  className="wb-ms-fallback-svg"
                  data-testid="mermaid-fallback-preview"
                  style={
                    displayedFallback
                      ? {
                          width: `${displayedFallback.width}px`,
                          height: `${displayedFallback.height}px`,
                        }
                      : undefined
                  }
                >
                  {displayedFallback ? (
                    <div dangerouslySetInnerHTML={{ __html: displayedFallback.html }} />
                  ) : (
                    <div className="wb-ms-fallback-empty">{t('block.rendering')}</div>
                  )}
                </div>
              )}
            </div>

            <div className="wb-ms-zoombar">
              <button
                type="button"
                className="wb-ms-btn"
                aria-label={t('cmd.mindmap.zoomOut')}
                onClick={() => setViewport((v) => ({ ...v, zoom: clampZoom(v.zoom / 1.15) }))}
              >
                −
              </button>
              <span className="wb-ms-zoom-label">{Math.round(viewport.zoom * 100)}%</span>
              <button
                type="button"
                className="wb-ms-btn"
                aria-label={t('cmd.mindmap.zoomIn')}
                onClick={() => setViewport((v) => ({ ...v, zoom: clampZoom(v.zoom * 1.15) }))}
              >
                +
              </button>
              <span className="wb-ms-sep" aria-hidden="true" />
              <button type="button" className="wb-ms-btn" onClick={handleFit}>
                {t('mermaid.studio.zoomFit')}
              </button>
            </div>
          </div>

          <div className="wb-ms-side-pane">
            <div className="wb-ms-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'source'}
                className={`wb-ms-tab${activeTab === 'source' ? ' is-active' : ''}`}
                data-tab="source"
                onClick={() => setActiveTab('source')}
              >
                {t('mermaid.studio.tabSource')}
              </button>
              {parsed.supported && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'list'}
                  className={`wb-ms-tab${activeTab === 'list' ? ' is-active' : ''}`}
                  data-tab="list"
                  onClick={() => setActiveTab('list')}
                >
                  {t('mermaid.studio.tabList', { count: parsed.model.nodes.length })}
                </button>
              )}
            </div>

            <div className="wb-ms-side-content">
              {activeTab === 'source' || !parsed.supported ? (
                <div className="wb-ms-source-wrap">
                  {highlightedLineNo && highlightedLineText && (
                    <div className="wb-ms-source-hint" data-testid="mermaid-source-line-hint">
                      {t('mermaid.studio.sourceLineHint', {
                        line: highlightedLineNo,
                        text: highlightedLineText,
                      })}
                    </div>
                  )}
                  <textarea
                    className="wb-ms-source-textarea"
                    data-testid="mermaid-studio-source"
                    aria-label={t('mermaid.studio.sourceAria')}
                    spellCheck={false}
                    value={sourceDraft}
                    onChange={(e) => handleSourceChange(e.target.value)}
                    onBlur={() => {
                      if (sourceDraft !== history.present) commitSource(sourceDraft)
                    }}
                  />
                </div>
              ) : (
                <div className="wb-ms-list" data-testid="mermaid-studio-node-list">
                  <div className="wb-ms-list-section">{t('mermaid.studio.listNodes')}</div>
                  {parsed.model.nodes.map((n) => (
                    <div
                      key={n.id}
                      className={`wb-ms-list-row${selection?.kind === 'node' && selection.id === n.id ? ' is-selected' : ''}`}
                      onClick={() => setSelection({ kind: 'node', id: n.id })}
                    >
                      <span className="wb-ms-list-id">{n.id}</span>
                      <span className="wb-ms-list-label">{n.label}</span>
                      <button
                        type="button"
                        className="wb-ms-prop-btn is-danger"
                        onClick={(e) => {
                          e.stopPropagation()
                          commitModel(deleteFlowchartNode(parsed.model, n.id))
                          if (selection?.kind === 'node' && selection.id === n.id) {
                            setSelection(null)
                          }
                        }}
                      >
                        {t('mermaid.studio.delete')}
                      </button>
                    </div>
                  ))}
                  {parsed.model.edges.length > 0 && (
                    <>
                      <div className="wb-ms-list-section">{t('mermaid.studio.listEdges')}</div>
                      {parsed.model.edges.map((ed) => (
                        <div
                          key={ed.id}
                          className={`wb-ms-list-row${selection?.kind === 'edge' && selection.id === ed.id ? ' is-selected' : ''}`}
                          onClick={() => setSelection({ kind: 'edge', id: ed.id })}
                        >
                          <span className="wb-ms-list-id">
                            {ed.from} → {ed.to}
                          </span>
                          <span className="wb-ms-list-label">{ed.label || '—'}</span>
                          <button
                            type="button"
                            className="wb-ms-prop-btn is-danger"
                            onClick={(e) => {
                              e.stopPropagation()
                              commitModel(deleteFlowchartEdge(parsed.model, ed.id))
                              if (selection?.kind === 'edge' && selection.id === ed.id) {
                                setSelection(null)
                              }
                            }}
                          >
                            {t('mermaid.studio.delete')}
                          </button>
                        </div>
                      ))}
                    </>
                  )}
                </div>
              )}
            </div>

            {selectedNode && parsed.supported && (
              <div className="wb-ms-inspector" data-testid="mermaid-node-inspector">
                <div className="wb-ms-inspector-row">
                  <span className="wb-ms-inspector-k">{t('mermaid.studio.selectedNode')}</span>
                  <span className="wb-ms-list-id">
                    {selectedNode.id} · {selectedNode.label}
                  </span>
                </div>
                <div className="wb-ms-inspector-row">
                  <span className="wb-ms-inspector-k">{t('mermaid.studio.labelField')}</span>
                  <InspectorTextInput
                    key={`node:${selectedNode.id}:${selectedNode.label}`}
                    initialValue={selectedNode.label}
                    testId="mermaid-node-label-input"
                    normalize={(raw) => raw.trim() || selectedNode.id}
                    onCommit={(nextLabel) =>
                      commitModel(
                        updateFlowchartNode(parsed.model, selectedNode.id, {
                          label: nextLabel,
                        }),
                      )
                    }
                  />
                </div>
                <div className="wb-ms-inspector-row">
                  <span className="wb-ms-inspector-k">{t('mermaid.studio.shapeField')}</span>
                  <div className="wb-ms-inspector-seg">
                    {SHAPES.map((s) => (
                      <button
                        key={s.value}
                        type="button"
                        className={`wb-ms-prop-btn${selectedNode.shape === s.value ? ' is-active' : ''}`}
                        onClick={() =>
                          commitModel(
                            updateFlowchartNode(parsed.model, selectedNode.id, { shape: s.value }),
                          )
                        }
                      >
                        {t(s.labelKey)}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {selectedEdge && parsed.supported && (
              <div className="wb-ms-inspector" data-testid="mermaid-edge-inspector">
                <div className="wb-ms-inspector-row">
                  <span className="wb-ms-inspector-k">{t('mermaid.studio.selectedEdge')}</span>
                  <span className="wb-ms-list-id">
                    {selectedEdge.from} → {selectedEdge.to}
                  </span>
                </div>
                <div className="wb-ms-inspector-row">
                  <span className="wb-ms-inspector-k">{t('mermaid.studio.edgeLabelField')}</span>
                  <InspectorTextInput
                    key={`edge:${selectedEdge.id}:${selectedEdge.label}`}
                    initialValue={selectedEdge.label}
                    testId="mermaid-edge-label-input"
                    inputRef={edgeLabelInputRef}
                    normalize={(raw) => raw.trim()}
                    onCommit={(nextLabel) =>
                      commitModel(
                        updateFlowchartEdge(parsed.model, selectedEdge.id, {
                          label: nextLabel,
                        }),
                      )
                    }
                  />
                </div>
                <div className="wb-ms-inspector-row">
                  <span className="wb-ms-inspector-k">{t('mermaid.studio.edgeStyleField')}</span>
                  <div className="wb-ms-inspector-seg">
                    {EDGE_STYLES.map((st) => (
                      <button
                        key={st.value}
                        type="button"
                        className={`wb-ms-prop-btn${selectedEdge.style === st.value ? ' is-active' : ''}`}
                        onClick={() =>
                          commitModel(
                            updateFlowchartEdge(parsed.model, selectedEdge.id, { style: st.value }),
                          )
                        }
                      >
                        {t(st.labelKey)}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div className="wb-ms-status">
              <span className="wb-ms-status-msg" data-testid="mermaid-studio-status">
                <span
                  className={`wb-ms-status-dot${statusInfo.kind === 'fallback' ? ' is-fallback' : statusInfo.kind === 'error' ? ' is-error' : ''}`}
                  aria-hidden="true"
                />
                {statusInfo.text}
              </span>
              <span>{t('mermaid.studio.lineCount', { count: sourceLines.length })}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
