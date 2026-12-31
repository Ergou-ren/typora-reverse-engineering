// Scheme 3 Dotted Dual-Pane Mermaid Visual Studio (ADR 0022, Issues #311 & #313).
// Lazily loaded via dynamic import() when the user clicks "Visual Edit" on a
// rendered Mermaid block. Supports full bidirectional visual editing for both
// Flowchart/Graph and Sequence Diagrams, with seamless live SVG + Source safe
// fallback for advanced directives and other Mermaid diagram kinds.
// Strictly element-scoped keyboard handling (zero window keydown listeners)
// and single-transaction CM6 writeback on Apply.
import './mermaidStudio.css'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { t, type Key } from '../../../i18n'
import { cachedMermaidSvg, renderMermaid } from '../mermaidrender'
import { prepareFallbackSvg, type PreparedMermaidSvg } from '../mermaidSvg'
import { InlineLabelInput, InspectorTextInput } from './MermaidStudioInputs'
import {
  MermaidSequenceCanvas,
  type SequenceInlineEdit,
  type SequenceSelection,
} from './MermaidSequenceCanvas'
import { MermaidSequenceInspector, MermaidSequenceStructureList } from './MermaidSequencePanel'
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
import {
  addSequenceMessage,
  addSequenceNote,
  addSequenceParticipant,
  layoutSequence,
  moveSequenceStep,
  parseSequence,
  serializeSequence,
  toggleSequenceAutonumber,
  type SequenceModel,
} from './mermaidSequence'

export interface MermaidVisualStudioProps {
  initialSource: string
  onApply: (nextSource: string) => void
  onClose: () => void
  onExportSvg?: (source: string) => Promise<void> | void
  onAskAgentOptimize?: (source: string) => Promise<void> | void
}

type StudioSelection =
  | { kind: 'node'; id: string }
  | { kind: 'edge'; id: string }
  | { kind: 'participant'; id: string }
  | { kind: 'step'; id: string }
  | null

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

export function MermaidVisualStudio({
  initialSource,
  onApply,
  onClose,
  onExportSvg,
  onAskAgentOptimize,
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
  const [seqEditing, setSeqEditing] = useState<SequenceInlineEdit>(null)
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
    if (parseFlowchart(initialSource).supported || parseSequence(initialSource).supported) {
      return null
    }
    const hit = cachedMermaidSvg(initialSource)
    if (!hit) return null
    return { source: initialSource, prepared: prepareFallbackSvg(hit) }
  })
  const [fallbackError, setFallbackError] = useState<{ source: string; message: string } | null>(
    null,
  )

  const parsedFlow = useMemo(() => parseFlowchart(history.present), [history.present])
  const parsedSeq = useMemo(
    () => (parsedFlow.supported ? null : parseSequence(history.present)),
    [history.present, parsedFlow.supported],
  )
  const studioMode: 'flowchart' | 'sequence' | 'fallback' = parsedFlow.supported
    ? 'flowchart'
    : parsedSeq?.supported
      ? 'sequence'
      : 'fallback'

  const flowLayout = useMemo(
    () => (parsedFlow.supported ? layoutFlowchart(parsedFlow.model) : null),
    [parsedFlow],
  )
  const seqLayout = useMemo(
    () => (parsedSeq?.supported ? layoutSequence(parsedSeq.model) : null),
    [parsedSeq],
  )

  const syncCachedFallback = useMemo(() => {
    if (studioMode !== 'fallback') return null
    const hit = cachedMermaidSvg(history.present)
    if (!hit) return null
    return prepareFallbackSvg(hit)
  }, [history.present, studioMode])
  const displayedFallback: PreparedMermaidSvg | null =
    studioMode !== 'fallback'
      ? null
      : fallbackState?.source === history.present
        ? fallbackState.prepared
        : (syncCachedFallback ?? fallbackState?.prepared ?? null)
  const activeFallbackError =
    studioMode === 'fallback' && fallbackError?.source === history.present
      ? fallbackError.message
      : null

  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true })
    return () => {
      if (sourceTimerRef.current !== null) clearTimeout(sourceTimerRef.current)
    }
  }, [])

  // Render live SVG via renderMermaid() whenever in safe fallback mode.
  useEffect(() => {
    if (studioMode !== 'fallback') return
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
  }, [history.present, studioMode])

  // Auto-fit & center on initial open, template switch, or mode switch (flowchart / sequence / fallback)
  const fitKey =
    studioMode === 'flowchart' && flowLayout
      ? `flowchart:${fitToken}`
      : studioMode === 'sequence' && seqLayout
        ? `sequence:${fitToken}`
        : studioMode === 'fallback' && displayedFallback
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
      if (studioMode === 'flowchart' && flowLayout) {
        lastFittedKeyRef.current = fitKey
        setViewport(computeFitViewport(w, h, flowLayout.bounds, 48))
      } else if (studioMode === 'sequence' && seqLayout) {
        lastFittedKeyRef.current = fitKey
        setViewport(computeFitViewport(w, h, seqLayout.bounds, 48))
      } else if (studioMode === 'fallback' && displayedFallback) {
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
  }, [fitKey, studioMode, flowLayout, seqLayout, displayedFallback])

  const commitSource = (nextSource: string) => {
    if (sourceTimerRef.current !== null) {
      clearTimeout(sourceTimerRef.current)
      sourceTimerRef.current = null
    }
    setSourceDraft(nextSource)
    setHistory((h) => pushSourceHistory(h, nextSource))
  }

  const commitFlowModel = (nextModel: FlowchartModel) => {
    const serialized = serializeFlowchart(nextModel)
    commitSource(serialized.source)
  }

  const commitSeqModel = (nextModel: SequenceModel) => {
    const serialized = serializeSequence(nextModel)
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
    setSeqEditing(null)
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
    setSeqEditing(null)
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
    if (studioMode === 'flowchart' && flowLayout) {
      setViewport(computeFitViewport(w, h, flowLayout.bounds, 48))
      return
    }
    if (studioMode === 'sequence' && seqLayout) {
      setViewport(computeFitViewport(w, h, seqLayout.bounds, 48))
      return
    }
    if (studioMode === 'fallback' && displayedFallback) {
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

  // Flowchart handlers
  const handleDirectionChange = (dir: FlowchartDirection) => {
    if (!parsedFlow.supported) return
    commitFlowModel(setFlowchartDirection(parsedFlow.model, dir))
  }

  const handleAddNode = () => {
    if (!parsedFlow.supported) return
    const res = addFlowchartNode(parsedFlow.model, {
      label: t('mermaid.studio.newNodeDefault'),
      shape: 'rounded',
    })
    commitFlowModel(res.model)
    setSelection({ kind: 'node', id: res.nodeId })
    setEditingNodeId(res.nodeId)
  }

  const handleAddDownstream = (parentId: string) => {
    if (!parsedFlow.supported) return
    const res = addDownstreamNode(parsedFlow.model, parentId, {
      label: t('mermaid.studio.newNodeDefault'),
      shape: 'rect',
    })
    commitFlowModel(res.model)
    setSelection({ kind: 'node', id: res.nodeId })
    setEditingNodeId(res.nodeId)
  }

  const handleNodeClick = (nodeId: string) => {
    if (connectMode && parsedFlow.supported) {
      if (!connectSourceId) {
        setConnectSourceId(nodeId)
        setSelection({ kind: 'node', id: nodeId })
        return
      }
      if (connectSourceId !== nodeId) {
        const res = addFlowchartEdge(parsedFlow.model, connectSourceId, nodeId, { style: 'solid' })
        commitFlowModel(res.model)
        setSelection({ kind: 'edge', id: res.edgeId })
      }
      setConnectMode(false)
      setConnectSourceId(null)
      return
    }
    setSelection({ kind: 'node', id: nodeId })
  }

  // Sequence handlers
  const handleSeqAddParticipant = () => {
    if (!parsedSeq?.supported) return
    const res = addSequenceParticipant(parsedSeq.model, {
      label: t('mermaid.studio.seqNewParticipantDefault'),
      kind: 'participant',
    })
    commitSeqModel(res.model)
    setSelection({ kind: 'participant', id: res.participantId })
    setSeqEditing({ kind: 'participant', id: res.participantId })
  }

  const handleSeqAddMessage = () => {
    if (!parsedSeq?.supported) return
    const defaultFrom =
      selection?.kind === 'participant' ? selection.id : parsedSeq.model.participants[0]?.id
    const defaultTo =
      parsedSeq.model.participants.find((p) => p.id !== defaultFrom)?.id ?? defaultFrom
    const res = addSequenceMessage(parsedSeq.model, {
      from: defaultFrom,
      to: defaultTo,
      arrow: '->>',
      label: t('mermaid.studio.seqNewMessageDefault'),
    })
    commitSeqModel(res.model)
    setSelection({ kind: 'step', id: res.stepId })
    setSeqEditing({ kind: 'step', id: res.stepId })
  }

  const handleSeqAddNote = () => {
    if (!parsedSeq?.supported) return
    const target =
      selection?.kind === 'participant' ? selection.id : parsedSeq.model.participants[0]?.id
    const res = addSequenceNote(parsedSeq.model, {
      placement: 'over',
      participants: target ? [target] : undefined,
      text: t('mermaid.studio.seqNewNoteDefault'),
    })
    commitSeqModel(res.model)
    setSelection({ kind: 'step', id: res.stepId })
    setSeqEditing({ kind: 'step', id: res.stepId })
  }

  const handleSeqMoveStep = (stepId: string, delta: -1 | 1) => {
    if (!parsedSeq?.supported) return
    const idx = parsedSeq.model.steps.findIndex((s) => s.id === stepId)
    if (idx < 0) return
    const targetIdx = idx + delta
    if (targetIdx < 0 || targetIdx >= parsedSeq.model.steps.length) return
    commitSeqModel(moveSequenceStep(parsedSeq.model, stepId, delta))
    setSelection({ kind: 'step', id: `s-${targetIdx + 1}` })
  }

  const handleTemplateSelect = (templateId: string) => {
    const found = MERMAID_TEMPLATES.find((tpl) => tpl.id === templateId)
    if (!found) return
    setSelection(null)
    setEditingNodeId(null)
    setSeqEditing(null)
    setConnectMode(false)
    setConnectSourceId(null)
    setFitToken((n) => n + 1)
    commitSource(t(TEMPLATE_SOURCE_KEYS[found.id]))
  }

  const selectedNode =
    parsedFlow.supported && selection?.kind === 'node'
      ? (parsedFlow.model.nodes.find((n) => n.id === selection.id) ?? null)
      : null
  const selectedLayoutNode =
    flowLayout && selectedNode ? (flowLayout.nodeMap.get(selectedNode.id) ?? null) : null

  const selectedEdge =
    parsedFlow.supported && selection?.kind === 'edge'
      ? (parsedFlow.model.edges.find((e) => e.id === selection.id) ?? null)
      : null
  const selectedLayoutEdge =
    flowLayout && selectedEdge
      ? (flowLayout.edges.find((e) => e.id === selectedEdge.id) ?? null)
      : null

  const seqSelection: SequenceSelection =
    selection?.kind === 'participant' || selection?.kind === 'step' ? selection : null

  const sourceLines = sourceDraft.split(/\r?\n/)
  const highlightedLineNo = (() => {
    if (!selection) return null
    if (parsedFlow.supported) {
      if (selection.kind === 'node') return parsedFlow.nodeLines[selection.id] ?? null
      if (selection.kind === 'edge') return parsedFlow.edgeLines[selection.id] ?? null
      return null
    }
    if (parsedSeq?.supported) {
      if (selection.kind === 'participant') return parsedSeq.participantLines[selection.id] ?? null
      if (selection.kind === 'step') return parsedSeq.stepLines[selection.id] ?? null
      return null
    }
    return null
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
      target?.closest('.wb-ms-seq-participant') ||
      target?.closest('.wb-ms-seq-add-col') ||
      target?.closest('.wb-ms-seq-msg-label') ||
      target?.closest('.wb-ms-seq-note') ||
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
    setSeqEditing(null)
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
      if (editingNodeId || seqEditing) {
        setEditingNodeId(null)
        setSeqEditing(null)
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

  const fallbackMeta = (() => {
    if (studioMode !== 'fallback') return null
    if (parsedSeq && !parsedSeq.supported && parsedSeq.diagramKind === 'sequenceDiagram') {
      return {
        diagramKind: 'sequenceDiagram',
        reason: parsedSeq.reason,
        isSequenceAdvanced: parsedSeq.reason === 'advanced_syntax',
      }
    }
    return {
      diagramKind: parsedFlow.supported ? 'flowchart' : parsedFlow.diagramKind,
      reason: parsedFlow.supported ? 'parse_error' : parsedFlow.reason,
      isSequenceAdvanced: false,
    }
  })()

  const statusInfo = (() => {
    if (studioMode !== 'fallback') {
      return { kind: 'valid' as const, text: t('mermaid.studio.statusValid') }
    }
    if (activeFallbackError) {
      return { kind: 'error' as const, text: t('mermaid.studio.statusError') }
    }
    if (fallbackMeta?.reason === 'advanced_syntax') {
      return { kind: 'fallback' as const, text: t('mermaid.studio.statusFallbackAdvanced') }
    }
    return {
      kind: 'fallback' as const,
      text: t('mermaid.studio.statusFallbackDiagram', {
        kind: fallbackMeta?.diagramKind ?? 'unknown',
      }),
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
        data-studio-mode={studioMode}
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
      >
        <div className="wb-ms-topbar">
          <div className="wb-ms-top-left">
            {studioMode === 'flowchart' && parsedFlow.supported ? (
              <>
                <select
                  className="wb-ms-select"
                  data-testid="mermaid-studio-direction"
                  aria-label={t('mermaid.studio.flowchartLabel')}
                  value={parsedFlow.model.direction === 'TB' ? 'TD' : parsedFlow.model.direction}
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
            ) : studioMode === 'sequence' && parsedSeq?.supported ? (
              <>
                <span className="wb-ms-mode-badge" data-testid="mermaid-studio-sequence-badge">
                  {t('mermaid.studio.sequenceLabel')}
                </span>
                <button
                  type="button"
                  className="wb-ms-btn wb-ms-btn-soft"
                  data-action="studio-seq-add-participant"
                  onClick={handleSeqAddParticipant}
                >
                  {t('mermaid.studio.seqAddParticipant')}
                </button>
                <button
                  type="button"
                  className="wb-ms-btn"
                  data-action="studio-seq-add-message"
                  onClick={handleSeqAddMessage}
                >
                  {t('mermaid.studio.seqAddMessage')}
                </button>
                <button
                  type="button"
                  className="wb-ms-btn"
                  data-action="studio-seq-add-note"
                  onClick={handleSeqAddNote}
                >
                  {t('mermaid.studio.seqAddNote')}
                </button>
                <button
                  type="button"
                  className={`wb-ms-btn${parsedSeq.model.autonumber ? ' is-active' : ''}`}
                  data-action="studio-seq-autonumber"
                  aria-pressed={parsedSeq.model.autonumber}
                  onClick={() => commitSeqModel(toggleSequenceAutonumber(parsedSeq.model))}
                >
                  {t('mermaid.studio.seqAutonumber')}
                </button>
              </>
            ) : (
              <span className="wb-ms-list-id">{fallbackMeta?.diagramKind}</span>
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
            {onAskAgentOptimize && (
              <button
                type="button"
                className="wb-ms-btn wb-ms-btn-soft"
                data-action="studio-agent-optimize"
                title={t('mermaid.agent.optimizeTip')}
                onClick={() => {
                  void onAskAgentOptimize(sourceDraft)
                }}
              >
                {t('mermaid.studio.agentOptimize')}
              </button>
            )}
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
            className={`wb-ms-canvas-pane${panState ? ' is-panning' : ''}${connectMode && studioMode === 'flowchart' ? ' is-connect-mode' : ''}`}
            data-testid="mermaid-studio-canvas"
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handleCanvasPointerMove}
            onPointerUp={() => setPanState(null)}
            onPointerCancel={() => setPanState(null)}
            onWheel={handleCanvasWheel}
          >
            {connectMode && studioMode === 'flowchart' && (
              <div className="wb-ms-banner" data-testid="mermaid-connect-banner">
                <span>
                  {connectSourceId
                    ? t('mermaid.studio.connectSourceSelected', { id: connectSourceId })
                    : t('mermaid.studio.connectModeHint')}
                </span>
              </div>
            )}

            {studioMode === 'fallback' && fallbackMeta && (
              <div className="wb-ms-banner" data-testid="mermaid-fallback-banner">
                <span>
                  {fallbackMeta.isSequenceAdvanced
                    ? t('mermaid.studio.fallbackBannerSequenceAdvanced')
                    : fallbackMeta.reason === 'advanced_syntax'
                      ? t('mermaid.studio.fallbackBannerAdvanced')
                      : t('mermaid.studio.fallbackBannerDiagram', {
                          kind: fallbackMeta.diagramKind,
                        })}
                </span>
              </div>
            )}

            <div
              className="wb-ms-world"
              style={{
                transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
              }}
            >
              {studioMode === 'flowchart' && parsedFlow.supported && flowLayout ? (
                <>
                  <svg
                    className="wb-ms-edges-svg"
                    width={Math.max(1, Math.ceil(flowLayout.bounds.maxX + 120))}
                    height={Math.max(1, Math.ceil(flowLayout.bounds.maxY + 120))}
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
                    {flowLayout.edges.map((edge) => {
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

                  {flowLayout.edges.map((edge) => {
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

                  {flowLayout.nodes.map((node) => {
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
                              commitFlowModel(
                                updateFlowchartNode(parsedFlow.model, node.id, { label: trimmed }),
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
                            commitFlowModel(
                              updateFlowchartNode(parsedFlow.model, selectedNode.id, {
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
                          commitFlowModel(deleteFlowchartNode(parsedFlow.model, selectedNode.id))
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
                            commitFlowModel(
                              updateFlowchartEdge(parsedFlow.model, selectedEdge.id, {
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
                          commitFlowModel(deleteFlowchartEdge(parsedFlow.model, selectedEdge.id))
                          setSelection(null)
                        }}
                      >
                        {t('mermaid.studio.delete')}
                      </button>
                    </div>
                  )}
                </>
              ) : studioMode === 'sequence' && parsedSeq?.supported && seqLayout ? (
                <MermaidSequenceCanvas
                  model={parsedSeq.model}
                  layout={seqLayout}
                  selection={seqSelection}
                  editing={seqEditing}
                  onSelect={(nextSel) => setSelection(nextSel)}
                  onStartEdit={(target) => setSeqEditing(target)}
                  onStopEdit={() => setSeqEditing(null)}
                  onCommitModel={commitSeqModel}
                  onMoveStep={handleSeqMoveStep}
                  onAddParticipant={handleSeqAddParticipant}
                />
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
              {studioMode === 'flowchart' && parsedFlow.supported && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'list'}
                  className={`wb-ms-tab${activeTab === 'list' ? ' is-active' : ''}`}
                  data-tab="list"
                  onClick={() => setActiveTab('list')}
                >
                  {t('mermaid.studio.tabList', { count: parsedFlow.model.nodes.length })}
                </button>
              )}
              {studioMode === 'sequence' && parsedSeq?.supported && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'list'}
                  className={`wb-ms-tab${activeTab === 'list' ? ' is-active' : ''}`}
                  data-tab="list"
                  onClick={() => setActiveTab('list')}
                >
                  {t('mermaid.studio.tabStructure', {
                    count: parsedSeq.model.participants.length + parsedSeq.model.steps.length,
                  })}
                </button>
              )}
            </div>

            <div className="wb-ms-side-content">
              {activeTab === 'source' || studioMode === 'fallback' ? (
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
              ) : studioMode === 'flowchart' && parsedFlow.supported ? (
                <div className="wb-ms-list" data-testid="mermaid-studio-node-list">
                  <div className="wb-ms-list-section">{t('mermaid.studio.listNodes')}</div>
                  {parsedFlow.model.nodes.map((n) => (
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
                          commitFlowModel(deleteFlowchartNode(parsedFlow.model, n.id))
                          if (selection?.kind === 'node' && selection.id === n.id) {
                            setSelection(null)
                          }
                        }}
                      >
                        {t('mermaid.studio.delete')}
                      </button>
                    </div>
                  ))}
                  {parsedFlow.model.edges.length > 0 && (
                    <>
                      <div className="wb-ms-list-section">{t('mermaid.studio.listEdges')}</div>
                      {parsedFlow.model.edges.map((ed) => (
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
                              commitFlowModel(deleteFlowchartEdge(parsedFlow.model, ed.id))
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
              ) : studioMode === 'sequence' && parsedSeq?.supported ? (
                <MermaidSequenceStructureList
                  model={parsedSeq.model}
                  selection={seqSelection}
                  onSelect={(nextSel) => setSelection(nextSel)}
                  onCommitModel={commitSeqModel}
                  onMoveStep={handleSeqMoveStep}
                />
              ) : null}
            </div>

            {selectedNode && parsedFlow.supported && (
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
                      commitFlowModel(
                        updateFlowchartNode(parsedFlow.model, selectedNode.id, {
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
                          commitFlowModel(
                            updateFlowchartNode(parsedFlow.model, selectedNode.id, {
                              shape: s.value,
                            }),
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

            {selectedEdge && parsedFlow.supported && (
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
                      commitFlowModel(
                        updateFlowchartEdge(parsedFlow.model, selectedEdge.id, {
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
                          commitFlowModel(
                            updateFlowchartEdge(parsedFlow.model, selectedEdge.id, {
                              style: st.value,
                            }),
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

            {studioMode === 'sequence' && parsedSeq?.supported && (
              <MermaidSequenceInspector
                model={parsedSeq.model}
                selection={seqSelection}
                onCommitModel={commitSeqModel}
              />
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
