// Unified 3-row pure-paper Composer shared by AntigravityPanel & CodexPanel (Issue #358).
// Structure:
// 1. Top chip row: compact `@ Current Doc` button + inline removable context chips
// 2. Middle borderless textarea with IME guard, `@` fuzzy picker, and Cmd/Ctrl+Enter send
// 3. Bottom wrap-safe control bar: engine dropdown selectors + Soft C1 Send / outline Stop button

import {
  memo,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { Icon, Square } from '../../ui/Icon'
import { AgentAtPicker } from './AgentAtPicker'
import { AgentContextChips, type AgentContextChipItem } from './AgentContextChips'
import type { RankedAtCandidate } from './atPickerModel'
import './styles.css'

export interface AgentComposerAtPickerState {
  open: boolean
  query: string
  candidates: readonly RankedAtCandidate[]
  activeIndex: number
  setActiveIndex: (index: number) => void
  syncFromInput: (nextValue: string, selectionStart: number | null) => void
  selectCandidate: (candidate: RankedAtCandidate) => void
  handleKeyDown: (e: ReactKeyboardEvent<HTMLTextAreaElement>) => boolean
  close: () => void
}

export interface AgentComposerProps {
  value: string
  placeholder: string
  onChange: (next: string) => void
  onSend: () => void
  onStop: () => void
  isStreaming: boolean
  canSend: boolean
  sendLabel: string
  stopLabel: string
  shortcutLabel: string
  attachDocLabel: string
  removeChipLabel: string
  chips: readonly AgentContextChipItem[]
  onAttachCurrentDoc: () => void
  onRemoveChip: (key: string) => void
  controls?: ReactNode
  atPicker: AgentComposerAtPickerState
  textareaRef: RefObject<HTMLTextAreaElement | null>
  composingRef: RefObject<boolean>
  inputTestId: string
  attachBtnTestId: string
  chipTestId: string
  sendBtnTestId: string
  stopBtnTestId: string
}

export const AgentComposer = memo(function AgentComposer({
  value,
  placeholder,
  onChange,
  onSend,
  onStop,
  isStreaming,
  canSend,
  sendLabel,
  stopLabel,
  shortcutLabel,
  attachDocLabel,
  removeChipLabel,
  chips,
  onAttachCurrentDoc,
  onRemoveChip,
  controls,
  atPicker,
  textareaRef,
  composingRef,
  inputTestId,
  attachBtnTestId,
  chipTestId,
  sendBtnTestId,
  stopBtnTestId,
}: AgentComposerProps) {
  const anchorRef = useRef<HTMLDivElement | null>(null)

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (atPicker.handleKeyDown(e)) return
    if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      onSend()
    }
  }

  return (
    <div className="wb-agent-composer-wrap" data-testid="agent-composer-wrap">
      <div
        className="wb-agent-composer-card wb-agent-composer-anchor"
        ref={anchorRef}
        data-testid="agent-composer-card"
      >
        <AgentAtPicker
          open={atPicker.open}
          query={atPicker.query}
          candidates={atPicker.candidates}
          activeIndex={atPicker.activeIndex}
          onSelect={atPicker.selectCandidate}
          onHoverIndex={atPicker.setActiveIndex}
          onClose={atPicker.close}
          anchorRef={anchorRef}
        />

        {/* 1. Top Chip Row: @ Current Doc + attached context chips */}
        <div className="wb-agent-composer-top">
          <button
            type="button"
            className="wb-agent-attach-btn"
            data-testid={attachBtnTestId}
            onClick={onAttachCurrentDoc}
          >
            {attachDocLabel}
          </button>
          <AgentContextChips
            items={chips}
            removeLabel={removeChipLabel}
            chipTestId={chipTestId}
            onRemove={onRemoveChip}
          />
        </div>

        {/* 2. Middle Borderless Input Area */}
        <textarea
          ref={textareaRef}
          className="wb-agent-composer-input"
          data-testid={inputTestId}
          rows={2}
          value={value}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(e) => {
            const next = e.target.value
            onChange(next)
            atPicker.syncFromInput(next, e.target.selectionStart)
          }}
          onClick={(e) =>
            atPicker.syncFromInput(e.currentTarget.value, e.currentTarget.selectionStart)
          }
          onCompositionStart={() => {
            composingRef.current = true
            atPicker.close()
          }}
          onCompositionEnd={(e) => {
            composingRef.current = false
            atPicker.syncFromInput(e.currentTarget.value, e.currentTarget.selectionStart)
          }}
          onKeyDown={handleKeyDown}
        />

        {/* 3. Bottom Control Row: dynamic selectors + Soft C1 Send / outline Stop */}
        <div className="wb-agent-composer-footer">
          <div className="wb-agent-config-controls">{controls}</div>
          <div className="wb-agent-composer-actions">
            {isStreaming ? (
              <button
                type="button"
                className="wb-agent-stop-btn"
                data-testid={stopBtnTestId}
                onClick={onStop}
              >
                <Icon icon={Square} size={11} />
                <span>{stopLabel}</span>
              </button>
            ) : (
              <button
                type="button"
                className="wb-agent-send-btn"
                data-testid={sendBtnTestId}
                disabled={!canSend}
                onClick={onSend}
              >
                <span>{sendLabel}</span>
                <span className="wb-agent-kbd">{shortcutLabel}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
})
