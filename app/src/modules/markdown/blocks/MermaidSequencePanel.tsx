// Sequence Diagram right-pane Structure list and bottom property inspectors
// (ADR 0022 Phase 2, Issue #313).
import { t, type Key } from '../../../i18n'
import { InspectorTextInput } from './MermaidStudioInputs'
import {
  deleteSequenceParticipant,
  deleteSequenceStep,
  moveSequenceParticipant,
  swapSequenceMessageEndpoints,
  updateSequenceMessage,
  updateSequenceNote,
  updateSequenceParticipant,
  type SequenceArrowType,
  type SequenceModel,
  type SequenceNotePlacement,
} from './mermaidSequence'
import type { SequenceSelection } from './MermaidSequenceCanvas'

const SEQUENCE_ARROWS: readonly { value: SequenceArrowType; labelKey: Key }[] = [
  { value: '->>', labelKey: 'mermaid.studio.seqArrowSolid' },
  { value: '-->>', labelKey: 'mermaid.studio.seqArrowDashed' },
  { value: '->', labelKey: 'mermaid.studio.seqArrowOpen' },
  { value: '-->', labelKey: 'mermaid.studio.seqArrowDashedOpen' },
  { value: '-x', labelKey: 'mermaid.studio.seqArrowCross' },
  { value: '--x', labelKey: 'mermaid.studio.seqArrowDashedCross' },
]

const NOTE_PLACEMENTS: readonly { value: SequenceNotePlacement; labelKey: Key }[] = [
  { value: 'left of', labelKey: 'mermaid.studio.seqNoteLeft' },
  { value: 'over', labelKey: 'mermaid.studio.seqNoteOver' },
  { value: 'right of', labelKey: 'mermaid.studio.seqNoteRight' },
]

export interface MermaidSequenceStructureListProps {
  model: SequenceModel
  selection: SequenceSelection
  onSelect: (sel: SequenceSelection) => void
  onCommitModel: (next: SequenceModel) => void
  onMoveStep: (stepId: string, delta: -1 | 1) => void
}

export function MermaidSequenceStructureList({
  model,
  selection,
  onSelect,
  onCommitModel,
  onMoveStep,
}: MermaidSequenceStructureListProps) {
  return (
    <div className="wb-ms-list" data-testid="mermaid-studio-seq-list">
      <div className="wb-ms-list-section">{t('mermaid.studio.seqListParticipants')}</div>
      {model.participants.map((p, idx) => (
        <div
          key={p.id}
          className={`wb-ms-list-row${selection?.kind === 'participant' && selection.id === p.id ? ' is-selected' : ''}`}
          data-seq-list-participant={p.id}
          onClick={() => onSelect({ kind: 'participant', id: p.id })}
        >
          <span className="wb-ms-list-id">{p.kind === 'actor' ? `@${p.id}` : p.id}</span>
          <span className="wb-ms-list-label">{p.label}</span>
          <span className="wb-ms-list-actions">
            <button
              type="button"
              className="wb-ms-prop-btn"
              title={t('mermaid.studio.seqMoveLeft')}
              aria-label={t('mermaid.studio.seqMoveLeft')}
              disabled={idx <= 0}
              onClick={(e) => {
                e.stopPropagation()
                onCommitModel(moveSequenceParticipant(model, p.id, -1))
              }}
            >
              ←
            </button>
            <button
              type="button"
              className="wb-ms-prop-btn"
              title={t('mermaid.studio.seqMoveRight')}
              aria-label={t('mermaid.studio.seqMoveRight')}
              disabled={idx >= model.participants.length - 1}
              onClick={(e) => {
                e.stopPropagation()
                onCommitModel(moveSequenceParticipant(model, p.id, 1))
              }}
            >
              →
            </button>
            <button
              type="button"
              className="wb-ms-prop-btn is-danger"
              onClick={(e) => {
                e.stopPropagation()
                onCommitModel(deleteSequenceParticipant(model, p.id))
                if (selection?.kind === 'participant' && selection.id === p.id) {
                  onSelect(null)
                }
              }}
            >
              {t('mermaid.studio.delete')}
            </button>
          </span>
        </div>
      ))}

      {model.steps.length > 0 && (
        <>
          <div className="wb-ms-list-section">{t('mermaid.studio.seqListSteps')}</div>
          {model.steps.map((step, idx) => (
            <div
              key={step.id}
              className={`wb-ms-list-row${selection?.kind === 'step' && selection.id === step.id ? ' is-selected' : ''}`}
              data-seq-list-step={step.id}
              onClick={() => onSelect({ kind: 'step', id: step.id })}
            >
              <span className="wb-ms-list-id">
                {step.kind === 'message'
                  ? `${step.from} ${step.arrow} ${step.to}`
                  : `Note ${step.placement}`}
              </span>
              <span className="wb-ms-list-label">
                {step.kind === 'message' ? step.label || '—' : step.text || '—'}
              </span>
              <span className="wb-ms-list-actions">
                <button
                  type="button"
                  className="wb-ms-prop-btn"
                  title={t('mermaid.studio.seqMoveUp')}
                  aria-label={t('mermaid.studio.seqMoveUp')}
                  disabled={idx <= 0}
                  onClick={(e) => {
                    e.stopPropagation()
                    onMoveStep(step.id, -1)
                  }}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="wb-ms-prop-btn"
                  title={t('mermaid.studio.seqMoveDown')}
                  aria-label={t('mermaid.studio.seqMoveDown')}
                  disabled={idx >= model.steps.length - 1}
                  onClick={(e) => {
                    e.stopPropagation()
                    onMoveStep(step.id, 1)
                  }}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="wb-ms-prop-btn is-danger"
                  onClick={(e) => {
                    e.stopPropagation()
                    onCommitModel(deleteSequenceStep(model, step.id))
                    if (selection?.kind === 'step' && selection.id === step.id) {
                      onSelect(null)
                    }
                  }}
                >
                  {t('mermaid.studio.delete')}
                </button>
              </span>
            </div>
          ))}
        </>
      )}
    </div>
  )
}

export interface MermaidSequenceInspectorProps {
  model: SequenceModel
  selection: SequenceSelection
  onCommitModel: (next: SequenceModel) => void
}

export function MermaidSequenceInspector({
  model,
  selection,
  onCommitModel,
}: MermaidSequenceInspectorProps) {
  const selectedParticipant =
    selection?.kind === 'participant'
      ? (model.participants.find((p) => p.id === selection.id) ?? null)
      : null
  const selectedStep =
    selection?.kind === 'step' ? (model.steps.find((s) => s.id === selection.id) ?? null) : null

  if (selectedParticipant) {
    return (
      <div className="wb-ms-inspector" data-testid="mermaid-seq-participant-inspector">
        <div className="wb-ms-inspector-row">
          <span className="wb-ms-inspector-k">{t('mermaid.studio.seqSelectedParticipant')}</span>
          <span className="wb-ms-list-id">
            {selectedParticipant.id} · {selectedParticipant.label}
          </span>
        </div>
        <div className="wb-ms-inspector-row">
          <span className="wb-ms-inspector-k">{t('mermaid.studio.seqAliasField')}</span>
          <InspectorTextInput
            key={`seq-p:${selectedParticipant.id}:${selectedParticipant.label}`}
            initialValue={selectedParticipant.label}
            testId="mermaid-seq-participant-label-input"
            normalize={(raw) => raw.trim() || selectedParticipant.id}
            onCommit={(nextLabel) =>
              onCommitModel(
                updateSequenceParticipant(model, selectedParticipant.id, { label: nextLabel }),
              )
            }
          />
        </div>
        <div className="wb-ms-inspector-row">
          <span className="wb-ms-inspector-k">{t('mermaid.studio.seqKindField')}</span>
          <div className="wb-ms-inspector-seg">
            <button
              type="button"
              className={`wb-ms-prop-btn${selectedParticipant.kind === 'participant' ? ' is-active' : ''}`}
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
              onClick={() =>
                onCommitModel(
                  updateSequenceParticipant(model, selectedParticipant.id, { kind: 'actor' }),
                )
              }
            >
              {t('mermaid.studio.seqKindActor')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (selectedStep && selectedStep.kind === 'message') {
    return (
      <div className="wb-ms-inspector" data-testid="mermaid-seq-message-inspector">
        <div className="wb-ms-inspector-row">
          <span className="wb-ms-inspector-k">{t('mermaid.studio.seqSelectedMessage')}</span>
          <span className="wb-ms-list-id">
            {selectedStep.from} {selectedStep.arrow} {selectedStep.to}
          </span>
        </div>
        <div className="wb-ms-inspector-row">
          <span className="wb-ms-inspector-k">{t('mermaid.studio.seqFromField')}</span>
          <select
            className="wb-ms-seq-select"
            data-testid="mermaid-seq-msg-from"
            aria-label={t('mermaid.studio.seqFromField')}
            value={selectedStep.from}
            onChange={(e) =>
              onCommitModel(updateSequenceMessage(model, selectedStep.id, { from: e.target.value }))
            }
          >
            {model.participants.map((p) => (
              <option key={p.id} value={p.id}>
                {p.id} ({p.label})
              </option>
            ))}
          </select>
          <button
            type="button"
            className="wb-ms-prop-btn"
            data-action="seq-inspector-swap"
            title={t('mermaid.studio.seqSwap')}
            disabled={selectedStep.from === selectedStep.to}
            onClick={() => onCommitModel(swapSequenceMessageEndpoints(model, selectedStep.id))}
          >
            ⇄
          </button>
          <select
            className="wb-ms-seq-select"
            data-testid="mermaid-seq-msg-to"
            aria-label={t('mermaid.studio.seqToField')}
            value={selectedStep.to}
            onChange={(e) =>
              onCommitModel(updateSequenceMessage(model, selectedStep.id, { to: e.target.value }))
            }
          >
            {model.participants.map((p) => (
              <option key={p.id} value={p.id}>
                {p.id} ({p.label})
              </option>
            ))}
          </select>
        </div>
        <div className="wb-ms-inspector-row">
          <span className="wb-ms-inspector-k">{t('mermaid.studio.seqArrowField')}</span>
          <select
            className="wb-ms-seq-select"
            data-testid="mermaid-seq-msg-arrow"
            aria-label={t('mermaid.studio.seqArrowField')}
            value={selectedStep.arrow}
            onChange={(e) =>
              onCommitModel(
                updateSequenceMessage(model, selectedStep.id, {
                  arrow: e.target.value as SequenceArrowType,
                }),
              )
            }
          >
            {SEQUENCE_ARROWS.map((a) => (
              <option key={a.value} value={a.value}>
                {t(a.labelKey)}
              </option>
            ))}
          </select>
        </div>
        <div className="wb-ms-inspector-row">
          <span className="wb-ms-inspector-k">{t('mermaid.studio.seqMessageField')}</span>
          <InspectorTextInput
            key={`seq-m:${selectedStep.id}:${selectedStep.label}`}
            initialValue={selectedStep.label}
            testId="mermaid-seq-msg-label-input"
            normalize={(raw) => raw.trim()}
            onCommit={(nextLabel) =>
              onCommitModel(updateSequenceMessage(model, selectedStep.id, { label: nextLabel }))
            }
          />
        </div>
      </div>
    )
  }

  if (selectedStep && selectedStep.kind === 'note') {
    const p1 = selectedStep.participants[0]
    const p2 = selectedStep.participants[1] ?? ''
    return (
      <div className="wb-ms-inspector" data-testid="mermaid-seq-note-inspector">
        <div className="wb-ms-inspector-row">
          <span className="wb-ms-inspector-k">{t('mermaid.studio.seqSelectedNote')}</span>
          <span className="wb-ms-list-id">
            Note {selectedStep.placement} {selectedStep.participants.join(',')}
          </span>
        </div>
        <div className="wb-ms-inspector-row">
          <span className="wb-ms-inspector-k">{t('mermaid.studio.seqPlacementField')}</span>
          <div className="wb-ms-inspector-seg">
            {NOTE_PLACEMENTS.map((pl) => (
              <button
                key={pl.value}
                type="button"
                className={`wb-ms-prop-btn${selectedStep.placement === pl.value ? ' is-active' : ''}`}
                onClick={() =>
                  onCommitModel(updateSequenceNote(model, selectedStep.id, { placement: pl.value }))
                }
              >
                {t(pl.labelKey)}
              </button>
            ))}
          </div>
        </div>
        <div className="wb-ms-inspector-row">
          <span className="wb-ms-inspector-k">{t('mermaid.studio.seqTargetField')}</span>
          <select
            className="wb-ms-seq-select"
            data-testid="mermaid-seq-note-p1"
            aria-label={t('mermaid.studio.seqTargetField')}
            value={p1}
            onChange={(e) => {
              const nextP1 = e.target.value
              const nextTargets: [string] | [string, string] =
                selectedStep.placement === 'over' && p2 && p2 !== nextP1 ? [nextP1, p2] : [nextP1]
              onCommitModel(
                updateSequenceNote(model, selectedStep.id, { participants: nextTargets }),
              )
            }}
          >
            {model.participants.map((p) => (
              <option key={p.id} value={p.id}>
                {p.id} ({p.label})
              </option>
            ))}
          </select>
          {selectedStep.placement === 'over' && model.participants.length >= 2 && (
            <select
              className="wb-ms-seq-select"
              data-testid="mermaid-seq-note-p2"
              aria-label={t('mermaid.studio.seqTargetField')}
              value={p2}
              onChange={(e) => {
                const nextP2 = e.target.value
                const nextTargets: [string] | [string, string] =
                  nextP2 && nextP2 !== p1 ? [p1, nextP2] : [p1]
                onCommitModel(
                  updateSequenceNote(model, selectedStep.id, { participants: nextTargets }),
                )
              }}
            >
              <option value="">{t('mermaid.studio.seqSecondTargetNone')}</option>
              {model.participants
                .filter((p) => p.id !== p1)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.id} ({p.label})
                  </option>
                ))}
            </select>
          )}
        </div>
        <div className="wb-ms-inspector-row">
          <span className="wb-ms-inspector-k">{t('mermaid.studio.seqNoteTextField')}</span>
          <InspectorTextInput
            key={`seq-n:${selectedStep.id}:${selectedStep.text}`}
            initialValue={selectedStep.text}
            testId="mermaid-seq-note-text-input"
            normalize={(raw) => raw.trim()}
            onCommit={(nextText) =>
              onCommitModel(updateSequenceNote(model, selectedStep.id, { text: nextText }))
            }
          />
        </div>
      </div>
    )
  }

  return null
}
