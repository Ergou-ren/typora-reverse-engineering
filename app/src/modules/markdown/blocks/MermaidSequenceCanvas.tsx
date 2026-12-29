// Sequence Diagram interactive canvas & floating micro property bars for
// MermaidVisualStudio (ADR 0022 Phase 2, Issue #313).
import { useId } from 'react'
import { t } from '../../../i18n'
import { InlineLabelInput } from './MermaidStudioInputs'
import {
  deleteSequenceParticipant,
  deleteSequenceStep,
  moveSequenceParticipant,
  swapSequenceMessageEndpoints,
  updateSequenceMessage,
  updateSequenceNote,
  updateSequenceParticipant,
  type LayoutSequenceResult,
  type SequenceModel,
  type SequenceNotePlacement,
} from './mermaidSequence'

export type SequenceSelection =
  { kind: 'participant'; id: string } | { kind: 'step'; id: string } | null

export type SequenceInlineEdit =
  { kind: 'participant'; id: string } | { kind: 'step'; id: string } | null

export interface MermaidSequenceCanvasProps {
  model: SequenceModel
  layout: LayoutSequenceResult
  selection: SequenceSelection
  editing: SequenceInlineEdit
  onSelect: (sel: SequenceSelection) => void
  onStartEdit: (target: SequenceInlineEdit) => void
  onStopEdit: () => void
  onCommitModel: (next: SequenceModel) => void
  onMoveStep: (stepId: string, delta: -1 | 1) => void
  onAddParticipant: () => void
}

function ActorStickIcon() {
  return (
    <svg
      className="wb-ms-seq-actor-icon"
      width="14"
      height="16"
      viewBox="0 0 14 16"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="7" cy="3.2" r="2.2" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M7 5.5v4.8M3.2 7.6h7.6M7 10.3l-2.8 4.2M7 10.3l2.8 4.2"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function MermaidSequenceCanvas({
  model,
  layout,
  selection,
  editing,
  onSelect,
  onStartEdit,
  onStopEdit,
  onCommitModel,
  onMoveStep,
  onAddParticipant,
}: MermaidSequenceCanvasProps) {
  const uid = useId().replace(/[^A-Za-z0-9_-]/g, '')
  const solidId = `wb-ms-seq-solid-${uid}`
  const solidActiveId = `wb-ms-seq-solid-active-${uid}`
  const openId = `wb-ms-seq-open-${uid}`
  const openActiveId = `wb-ms-seq-open-active-${uid}`
  const crossId = `wb-ms-seq-cross-${uid}`
  const crossActiveId = `wb-ms-seq-cross-active-${uid}`

  const markerFor = (headKind: 'solid' | 'open' | 'cross', active: boolean): string => {
    if (headKind === 'open') return `url(#${active ? openActiveId : openId})`
    if (headKind === 'cross') return `url(#${active ? crossActiveId : crossId})`
    return `url(#${active ? solidActiveId : solidId})`
  }

  const selectedParticipantIdx =
    selection?.kind === 'participant'
      ? model.participants.findIndex((p) => p.id === selection.id)
      : -1
  const selectedParticipant =
    selectedParticipantIdx >= 0 ? model.participants[selectedParticipantIdx] : null
  const selectedLayoutParticipant = selectedParticipant
    ? (layout.participantMap.get(selectedParticipant.id) ?? null)
    : null

  const selectedStepIdx =
    selection?.kind === 'step' ? model.steps.findIndex((s) => s.id === selection.id) : -1
  const selectedStep = selectedStepIdx >= 0 ? model.steps[selectedStepIdx] : null
  const selectedLayoutStep = selectedStep
    ? (layout.steps.find((s) => s.id === selectedStep.id) ?? null)
    : null

  const svgW = Math.max(1, Math.ceil(layout.bounds.maxX + 120))
  const svgH = Math.max(1, Math.ceil(layout.bounds.maxY + 120))

  return (
    <>
      <svg className="wb-ms-seq-svg" width={svgW} height={svgH} aria-hidden="true">
        <defs>
          <marker
            id={solidId}
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="6.5"
            markerHeight="6.5"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--ms-edge)" />
          </marker>
          <marker
            id={solidActiveId}
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="6.5"
            markerHeight="6.5"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--ms-edge-active)" />
          </marker>
          <marker
            id={openId}
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path
              d="M 1.5 1.8 L 8.5 5 L 1.5 8.2"
              fill="none"
              stroke="var(--ms-edge)"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </marker>
          <marker
            id={openActiveId}
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path
              d="M 1.5 1.8 L 8.5 5 L 1.5 8.2"
              fill="none"
              stroke="var(--ms-edge-active)"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </marker>
          <marker
            id={crossId}
            viewBox="0 0 10 10"
            refX="5"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto"
          >
            <path
              d="M 2 2 L 8 8 M 8 2 L 2 8"
              fill="none"
              stroke="var(--ms-edge)"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </marker>
          <marker
            id={crossActiveId}
            viewBox="0 0 10 10"
            refX="5"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto"
          >
            <path
              d="M 2 2 L 8 8 M 8 2 L 2 8"
              fill="none"
              stroke="var(--ms-edge-active)"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </marker>
        </defs>

        {/* Vertical dashed lifelines */}
        {layout.participants.map((p) => {
          const isSel = selection?.kind === 'participant' && selection.id === p.id
          return (
            <line
              key={`ll-${p.id}`}
              x1={p.centerX}
              y1={p.lifelineTopY}
              x2={p.centerX}
              y2={p.lifelineBottomY}
              className={`wb-ms-seq-lifeline${isSel ? ' is-selected' : ''}`}
            />
          )
        })}

        {/* Message arrows & row highlight bands */}
        {layout.steps.map((step) => {
          if (step.kind !== 'message') return null
          const isSel = selection?.kind === 'step' && selection.id === step.id
          return (
            <g key={step.id}>
              {isSel && (
                <rect
                  x={step.bandX}
                  y={step.bandY}
                  width={step.bandWidth}
                  height={step.bandHeight}
                  rx="6"
                  className="wb-ms-seq-row-hl"
                />
              )}
              <path
                d={step.path}
                className="wb-ms-edge-hit"
                data-studio-seq-step={step.id}
                onClick={(e) => {
                  e.stopPropagation()
                  onSelect({ kind: 'step', id: step.id })
                }}
              />
              <path
                d={step.path}
                className={[
                  'wb-ms-edge-line',
                  step.isDashed ? 'is-dashed' : '',
                  isSel ? 'is-selected' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                markerEnd={markerFor(step.headKind, isSel)}
              />
            </g>
          )
        })}
      </svg>

      {/* Participant header cards */}
      {layout.participants.map((p) => {
        const isSel = selection?.kind === 'participant' && selection.id === p.id
        const isEditing = editing?.kind === 'participant' && editing.id === p.id
        return (
          <div
            key={`hdr-${p.id}`}
            className={`wb-ms-seq-participant${isSel ? ' is-selected' : ''}`}
            data-studio-participant={p.id}
            data-participant-kind={p.kind}
            style={{
              left: `${p.x}px`,
              top: `${p.y}px`,
              width: `${p.width}px`,
              height: `${p.height}px`,
            }}
            title={`${p.id}: ${p.label}`}
            onClick={(e) => {
              e.stopPropagation()
              onSelect({ kind: 'participant', id: p.id })
            }}
            onDoubleClick={(e) => {
              e.stopPropagation()
              onSelect({ kind: 'participant', id: p.id })
              onStartEdit({ kind: 'participant', id: p.id })
            }}
          >
            {p.kind === 'actor' && <ActorStickIcon />}
            {isEditing ? (
              <InlineLabelInput
                key={`p-edit-${p.id}`}
                initialValue={p.label}
                onCommit={(nextVal) => {
                  onStopEdit()
                  const trimmed = nextVal.trim() || p.id
                  onCommitModel(updateSequenceParticipant(model, p.id, { label: trimmed }))
                }}
                onCancel={onStopEdit}
              />
            ) : (
              <span className="wb-ms-node-text">{p.label}</span>
            )}
          </div>
        )
      })}

      {/* Dashed inline "+" participant button */}
      <button
        type="button"
        className="wb-ms-seq-add-col"
        data-action="studio-seq-canvas-add-participant"
        title={t('mermaid.studio.seqAddParticipantTooltip')}
        aria-label={t('mermaid.studio.seqAddParticipantTooltip')}
        style={{
          left: `${layout.addParticipantPos.x}px`,
          top: `${layout.addParticipantPos.y}px`,
        }}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          onAddParticipant()
        }}
      >
        +
      </button>

      {/* Participant footer cards */}
      {layout.participants.map((p) => {
        const isSel = selection?.kind === 'participant' && selection.id === p.id
        return (
          <div
            key={`ftr-${p.id}`}
            className={`wb-ms-seq-participant is-footer${isSel ? ' is-selected' : ''}`}
            data-studio-participant-footer={p.id}
            style={{
              left: `${p.x}px`,
              top: `${p.footerY}px`,
              width: `${p.width}px`,
              height: `${p.height}px`,
            }}
            onClick={(e) => {
              e.stopPropagation()
              onSelect({ kind: 'participant', id: p.id })
            }}
          >
            {p.kind === 'actor' && <ActorStickIcon />}
            <span className="wb-ms-node-text">{p.label}</span>
          </div>
        )
      })}

      {/* Message labels & Note cards */}
      {layout.steps.map((step) => {
        const isSel = selection?.kind === 'step' && selection.id === step.id
        const isEditing = editing?.kind === 'step' && editing.id === step.id

        if (step.kind === 'message') {
          return (
            <div
              key={`msg-${step.id}`}
              className={[
                'wb-ms-seq-msg-label',
                isSel ? 'is-selected' : '',
                isEditing ? 'is-editing' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              data-studio-seq-message={step.id}
              style={{ left: `${step.labelX}px`, top: `${step.labelY}px` }}
              title={step.label || `${step.from}${step.arrow}${step.to}`}
              onClick={(e) => {
                e.stopPropagation()
                onSelect({ kind: 'step', id: step.id })
              }}
              onDoubleClick={(e) => {
                e.stopPropagation()
                onSelect({ kind: 'step', id: step.id })
                onStartEdit({ kind: 'step', id: step.id })
              }}
            >
              {step.number !== null && (
                <span className="wb-ms-seq-msg-num" data-testid={`seq-autonum-${step.id}`}>
                  {step.number}
                </span>
              )}
              {isEditing ? (
                <InlineLabelInput
                  key={`msg-edit-${step.id}`}
                  initialValue={step.label}
                  onCommit={(nextVal) => {
                    onStopEdit()
                    onCommitModel(updateSequenceMessage(model, step.id, { label: nextVal }))
                  }}
                  onCancel={onStopEdit}
                />
              ) : (
                <span className={`wb-ms-seq-msg-text${step.label ? '' : ' is-empty'}`}>
                  {step.label || t('mermaid.studio.seqEmptyLabel')}
                </span>
              )}
            </div>
          )
        }

        return (
          <div
            key={`note-${step.id}`}
            className={`wb-ms-seq-note${isSel ? ' is-selected' : ''}`}
            data-studio-seq-note={step.id}
            data-note-placement={step.placement}
            style={{
              left: `${step.x}px`,
              top: `${step.y}px`,
              width: `${step.width}px`,
              height: `${step.height}px`,
            }}
            title={step.text}
            onClick={(e) => {
              e.stopPropagation()
              onSelect({ kind: 'step', id: step.id })
            }}
            onDoubleClick={(e) => {
              e.stopPropagation()
              onSelect({ kind: 'step', id: step.id })
              onStartEdit({ kind: 'step', id: step.id })
            }}
          >
            {isEditing ? (
              <InlineLabelInput
                key={`note-edit-${step.id}`}
                initialValue={step.text}
                onCommit={(nextVal) => {
                  onStopEdit()
                  onCommitModel(updateSequenceNote(model, step.id, { text: nextVal }))
                }}
                onCancel={onStopEdit}
              />
            ) : (
              <span className="wb-ms-seq-note-text">
                {step.text || t('mermaid.studio.seqEmptyLabel')}
              </span>
            )}
          </div>
        )
      })}

      {/* Floating micro property bar: selected participant */}
      {selectedParticipant && selectedLayoutParticipant && !editing && (
        <div
          className="wb-ms-propbar"
          data-testid="mermaid-seq-participant-propbar"
          style={{
            left: `${selectedLayoutParticipant.centerX}px`,
            top: `${selectedLayoutParticipant.y - 10}px`,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className={`wb-ms-prop-btn${selectedParticipant.kind === 'participant' ? ' is-active' : ''}`}
            data-participant-kind-option="participant"
            onClick={() =>
              onCommitModel(
                updateSequenceParticipant(model, selectedParticipant.id, { kind: 'participant' }),
              )
            }
          >
            {t('mermaid.studio.seqKindParticipant')}
          </button>
          <button
            type="button"
            className={`wb-ms-prop-btn${selectedParticipant.kind === 'actor' ? ' is-active' : ''}`}
            data-participant-kind-option="actor"
            onClick={() =>
              onCommitModel(
                updateSequenceParticipant(model, selectedParticipant.id, { kind: 'actor' }),
              )
            }
          >
            {t('mermaid.studio.seqKindActor')}
          </button>
          <span className="wb-ms-sep" aria-hidden="true" />
          <button
            type="button"
            className="wb-ms-prop-btn"
            data-action="seq-participant-left"
            title={t('mermaid.studio.seqMoveLeft')}
            aria-label={t('mermaid.studio.seqMoveLeft')}
            disabled={selectedParticipantIdx <= 0}
            onClick={() =>
              onCommitModel(moveSequenceParticipant(model, selectedParticipant.id, -1))
            }
          >
            ←
          </button>
          <button
            type="button"
            className="wb-ms-prop-btn"
            data-action="seq-participant-right"
            title={t('mermaid.studio.seqMoveRight')}
            aria-label={t('mermaid.studio.seqMoveRight')}
            disabled={selectedParticipantIdx >= model.participants.length - 1}
            onClick={() => onCommitModel(moveSequenceParticipant(model, selectedParticipant.id, 1))}
          >
            →
          </button>
          <span className="wb-ms-sep" aria-hidden="true" />
          <button
            type="button"
            className="wb-ms-prop-btn"
            data-action="seq-participant-rename"
            onClick={() => onStartEdit({ kind: 'participant', id: selectedParticipant.id })}
          >
            {t('mermaid.studio.rename')}
          </button>
          <button
            type="button"
            className="wb-ms-prop-btn is-danger"
            data-action="seq-participant-delete"
            onClick={() => {
              onCommitModel(deleteSequenceParticipant(model, selectedParticipant.id))
              onSelect(null)
            }}
          >
            {t('mermaid.studio.delete')}
          </button>
        </div>
      )}

      {/* Floating micro property bar: selected message */}
      {selectedStep &&
        selectedStep.kind === 'message' &&
        selectedLayoutStep &&
        selectedLayoutStep.kind === 'message' &&
        !editing && (
          <div
            className="wb-ms-propbar"
            data-testid="mermaid-seq-message-propbar"
            style={{
              left: `${selectedLayoutStep.labelX}px`,
              top: `${selectedLayoutStep.labelY - 18}px`,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className={`wb-ms-prop-btn${selectedStep.arrow === '->>' ? ' is-active' : ''}`}
              data-seq-arrow-option="->>"
              onClick={() =>
                onCommitModel(updateSequenceMessage(model, selectedStep.id, { arrow: '->>' }))
              }
            >
              {t('mermaid.studio.edgeSolid')}
            </button>
            <button
              type="button"
              className={`wb-ms-prop-btn${selectedStep.arrow === '-->>' ? ' is-active' : ''}`}
              data-seq-arrow-option="-->>"
              onClick={() =>
                onCommitModel(updateSequenceMessage(model, selectedStep.id, { arrow: '-->>' }))
              }
            >
              {t('mermaid.studio.edgeDashed')}
            </button>
            <button
              type="button"
              className="wb-ms-prop-btn"
              data-action="seq-message-swap"
              disabled={selectedStep.from === selectedStep.to}
              onClick={() => onCommitModel(swapSequenceMessageEndpoints(model, selectedStep.id))}
            >
              ⇄ {t('mermaid.studio.seqSwap')}
            </button>
            <span className="wb-ms-sep" aria-hidden="true" />
            <button
              type="button"
              className="wb-ms-prop-btn"
              data-action="seq-step-up"
              title={t('mermaid.studio.seqMoveUp')}
              aria-label={t('mermaid.studio.seqMoveUp')}
              disabled={selectedStepIdx <= 0}
              onClick={() => onMoveStep(selectedStep.id, -1)}
            >
              ↑
            </button>
            <button
              type="button"
              className="wb-ms-prop-btn"
              data-action="seq-step-down"
              title={t('mermaid.studio.seqMoveDown')}
              aria-label={t('mermaid.studio.seqMoveDown')}
              disabled={selectedStepIdx >= model.steps.length - 1}
              onClick={() => onMoveStep(selectedStep.id, 1)}
            >
              ↓
            </button>
            <span className="wb-ms-sep" aria-hidden="true" />
            <button
              type="button"
              className="wb-ms-prop-btn"
              data-action="seq-message-rename"
              onClick={() => onStartEdit({ kind: 'step', id: selectedStep.id })}
            >
              {t('mermaid.studio.rename')}
            </button>
            <button
              type="button"
              className="wb-ms-prop-btn is-danger"
              data-action="seq-step-delete"
              onClick={() => {
                onCommitModel(deleteSequenceStep(model, selectedStep.id))
                onSelect(null)
              }}
            >
              {t('mermaid.studio.delete')}
            </button>
          </div>
        )}

      {/* Floating micro property bar: selected note */}
      {selectedStep &&
        selectedStep.kind === 'note' &&
        selectedLayoutStep &&
        selectedLayoutStep.kind === 'note' &&
        !editing && (
          <div
            className="wb-ms-propbar"
            data-testid="mermaid-seq-note-propbar"
            style={{
              left: `${selectedLayoutStep.centerX}px`,
              top: `${selectedLayoutStep.y - 10}px`,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {(
              [
                ['left of', 'mermaid.studio.seqNoteLeft'],
                ['over', 'mermaid.studio.seqNoteOver'],
                ['right of', 'mermaid.studio.seqNoteRight'],
              ] as const
            ).map(([val, labelKey]) => (
              <button
                key={val}
                type="button"
                className={`wb-ms-prop-btn${selectedStep.placement === val ? ' is-active' : ''}`}
                data-note-placement-option={val}
                onClick={() =>
                  onCommitModel(
                    updateSequenceNote(model, selectedStep.id, {
                      placement: val as SequenceNotePlacement,
                    }),
                  )
                }
              >
                {t(labelKey)}
              </button>
            ))}
            <span className="wb-ms-sep" aria-hidden="true" />
            <button
              type="button"
              className="wb-ms-prop-btn"
              data-action="seq-step-up"
              title={t('mermaid.studio.seqMoveUp')}
              aria-label={t('mermaid.studio.seqMoveUp')}
              disabled={selectedStepIdx <= 0}
              onClick={() => onMoveStep(selectedStep.id, -1)}
            >
              ↑
            </button>
            <button
              type="button"
              className="wb-ms-prop-btn"
              data-action="seq-step-down"
              title={t('mermaid.studio.seqMoveDown')}
              aria-label={t('mermaid.studio.seqMoveDown')}
              disabled={selectedStepIdx >= model.steps.length - 1}
              onClick={() => onMoveStep(selectedStep.id, 1)}
            >
              ↓
            </button>
            <span className="wb-ms-sep" aria-hidden="true" />
            <button
              type="button"
              className="wb-ms-prop-btn"
              data-action="seq-note-rename"
              onClick={() => onStartEdit({ kind: 'step', id: selectedStep.id })}
            >
              {t('mermaid.studio.rename')}
            </button>
            <button
              type="button"
              className="wb-ms-prop-btn is-danger"
              data-action="seq-step-delete"
              onClick={() => {
                onCommitModel(deleteSequenceStep(model, selectedStep.id))
                onSelect(null)
              }}
            >
              {t('mermaid.studio.delete')}
            </button>
          </div>
        )}
    </>
  )
}
