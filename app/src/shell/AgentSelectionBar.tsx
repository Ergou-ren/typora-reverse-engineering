// Pure-paper Markdown selection floating action bar (Issue #336, Touchpoint ①).
// Mounted in a body portal; positioned strictly via O(1) CodeMirror `view.coordsAtPos`
// only after a non-empty text selection settles — zero `.cm-line` vertical margin
// interference and zero per-keystroke whole-document work (ADR 0001 §6).
// Escape dismissal uses the sanctioned ADR 0002 `registerKeyInterceptor`.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { registerKeyInterceptor } from '../commands/dispatcher'
import { t } from '../i18n'
import { platform as defaultPlatform } from '../platform'
import type { Platform } from '../platform/types'
import { useSettings } from '../settings/store'
import { AntigravityBadgeIcon, Check, ChevronDown, Icon, Sparkles } from '../ui/Icon'
import {
  computeSelectionBarPosition,
  formatAttachmentLocationLabel,
  promptForSelectionPreset,
  resolveAgentTarget,
  sendToAgent,
  subscribeAgentHandoff,
  type AgentContextAttachment,
  type AgentSelectionPreset,
  type AgentTarget,
  type SelectionBarCoords,
} from './agentHandoff'
import { extractMarkdownSelectionAttachment } from './agentHandoffCommands'
import type { CardManager } from './cardManager'
import { isMarkdownCard } from './markdownGuard'
import { getUi, subscribeUi } from './uiStore'

interface SelectionBarSnapshot {
  attachment: AgentContextAttachment
  coords: SelectionBarCoords
}

const KEYBOARD_STABILIZE_MS = 140

function isSelectionNavKey(key: string): boolean {
  return (
    key === 'Shift' ||
    key === 'ArrowLeft' ||
    key === 'ArrowRight' ||
    key === 'ArrowUp' ||
    key === 'ArrowDown' ||
    key === 'Home' ||
    key === 'End' ||
    key === 'PageUp' ||
    key === 'PageDown' ||
    key === 'a' ||
    key === 'A'
  )
}

export function AgentSelectionBar(props: { manager: CardManager; platform?: Platform }) {
  const { manager } = props
  const plat = props.platform ?? defaultPlatform
  const ui = useSyncExternalStore(subscribeUi, getUi)
  useSettings()
  useSyncExternalStore(subscribeAgentHandoff, () => resolveAgentTarget())

  const [snapshot, setSnapshot] = useState<SelectionBarSnapshot | null>(null)
  const [overrideTarget, setOverrideTarget] = useState<AgentTarget | null>(null)
  const [targetMenuOpen, setTargetMenuOpen] = useState(false)

  const barRef = useRef<HTMLDivElement | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const rafRef = useRef<number | null>(null)

  const focusedCard = useSyncExternalStore(
    (cb) => manager.onChange(cb),
    () => manager.focused,
  )

  const clearScheduled = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }

  const dismiss = () => {
    clearScheduled()
    setTargetMenuOpen(false)
    setOverrideTarget(null)
    setSnapshot(null)
  }

  // Register Escape dismissal via sanctioned ADR 0002 key interceptor when bar is open.
  useEffect(() => {
    if (!snapshot) return
    return registerKeyInterceptor((ev) => {
      if (ev.key === 'Escape') {
        dismiss()
        return true
      }
      return false
    })
  }, [snapshot])

  // Track pointer/keyboard selection changes strictly on the focused Markdown card DOM.
  useEffect(() => {
    clearScheduled()
    if (!focusedCard || !isMarkdownCard(focusedCard)) {
      return
    }
    const card = focusedCard
    const measureAndShow = () => {
      if (manager.focused !== card) {
        setSnapshot(null)
        return
      }
      const editor = card.activeEditor?.() ?? card.view
      const sel = editor.state.selection.main
      if (sel.from === sel.to) {
        setSnapshot(null)
        setTargetMenuOpen(false)
        setOverrideTarget(null)
        return
      }
      const extracted = extractMarkdownSelectionAttachment(manager, getUi().workspaceRoot)
      if (!extracted || !extracted.hasSelection) {
        setSnapshot(null)
        setTargetMenuOpen(false)
        setOverrideTarget(null)
        return
      }

      const startCoords = editor.coordsAtPos(sel.from)
      const endPos = sel.to > sel.from ? sel.to - 1 : sel.to
      const endCoords = editor.coordsAtPos(endPos) ?? startCoords
      const fallbackRect = editor.dom.getBoundingClientRect()
      const startRect = startCoords ?? {
        left: fallbackRect.left + 24,
        right: fallbackRect.left + 140,
        top: fallbackRect.top + 36,
        bottom: fallbackRect.top + 56,
      }
      const endRect = endCoords ?? startRect
      const coords = computeSelectionBarPosition(startRect, endRect, {
        width: typeof window !== 'undefined' ? window.innerWidth : 1280,
        height: typeof window !== 'undefined' ? window.innerHeight : 800,
      })
      setSnapshot({ attachment: extracted.attachment, coords })
    }

    const scheduleImmediate = () => {
      clearScheduled()
      if (typeof requestAnimationFrame === 'function') {
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = null
          measureAndShow()
        })
      } else {
        measureAndShow()
      }
    }

    const scheduleKeyboard = () => {
      clearScheduled()
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        measureAndShow()
      }, KEYBOARD_STABILIZE_MS)
    }

    const getEditorDoms = (): HTMLElement[] => {
      const doms: HTMLElement[] = [card.view.dom]
      if (card.previewView && card.previewView !== card.view) {
        doms.push(card.previewView.dom)
      }
      return doms
    }

    const onPointerDown = (e: PointerEvent) => {
      if (barRef.current?.contains(e.target as Node)) return
      dismiss()
    }

    const onPointerUp = (e: PointerEvent) => {
      if (barRef.current?.contains(e.target as Node)) return
      const editor = card.activeEditor?.() ?? card.view
      if (editor.dom.contains(e.target as Node)) {
        scheduleImmediate()
      }
    }

    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      // Never interfere with image resize context menu or native Copy/Paste.
      if (target?.closest?.('.wb-image-frame')) return
      const editor = card.activeEditor?.() ?? card.view
      if (editor.state.selection.main.from !== editor.state.selection.main.to) {
        measureAndShow()
      }
    }

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        dismiss()
        return
      }
      if (isSelectionNavKey(e.key) && (e.shiftKey || e.metaKey || e.ctrlKey)) {
        scheduleKeyboard()
      } else {
        const editor = card.activeEditor?.() ?? card.view
        if (editor.state.selection.main.from === editor.state.selection.main.to) {
          dismiss()
        }
      }
    }

    const onInput = () => {
      dismiss()
    }

    const onScroll = () => {
      dismiss()
    }

    const onFocusOut = (e: FocusEvent) => {
      const next = e.relatedTarget as Node | null
      if (next && barRef.current?.contains(next)) return
      if (next && getEditorDoms().some((d) => d.contains(next))) return
      dismiss()
    }

    const doms = getEditorDoms()
    const scrollContainers = new Set<HTMLElement>()
    for (const dom of doms) {
      dom.addEventListener('pointerup', onPointerUp)
      dom.addEventListener('contextmenu', onContextMenu)
      dom.addEventListener('keyup', onKeyUp)
      dom.addEventListener('input', onInput)
      dom.addEventListener('focusout', onFocusOut)
      const scroller = dom.closest('.wb-card-body') as HTMLElement | null
      if (scroller) scrollContainers.add(scroller)
      const cmScroller = dom.querySelector('.cm-scroller') as HTMLElement | null
      if (cmScroller) scrollContainers.add(cmScroller)
    }
    for (const scroller of scrollContainers) {
      scroller.addEventListener('scroll', onScroll, { passive: true })
    }
    window.addEventListener('pointerdown', onPointerDown)

    return () => {
      clearScheduled()
      for (const dom of doms) {
        dom.removeEventListener('pointerup', onPointerUp)
        dom.removeEventListener('contextmenu', onContextMenu)
        dom.removeEventListener('keyup', onKeyUp)
        dom.removeEventListener('input', onInput)
        dom.removeEventListener('focusout', onFocusOut)
      }
      for (const scroller of scrollContainers) {
        scroller.removeEventListener('scroll', onScroll)
      }
      window.removeEventListener('pointerdown', onPointerDown)
    }
  }, [focusedCard, manager])

  if (!snapshot || !focusedCard || !isMarkdownCard(focusedCard)) return null

  const effectiveTarget: AgentTarget = overrideTarget ?? resolveAgentTarget()
  const locLabel = formatAttachmentLocationLabel(snapshot.attachment, ui.workspaceRoot)

  const triggerPreset = async (preset: AgentSelectionPreset) => {
    const attachment = snapshot.attachment
    const chosenTarget = effectiveTarget
    dismiss()
    await sendToAgent(
      {
        target: chosenTarget,
        contexts: [attachment],
        prompt: promptForSelectionPreset(preset),
        autoSend: preset !== 'ask',
        source: `selection-bar:${preset}`,
      },
      plat,
    )
  }

  const bar = (
    <div
      ref={barRef}
      className={`wb-agent-selbar is-${snapshot.coords.placement}`}
      role="toolbar"
      aria-label={t('agent.selbar.ariaLabel')}
      data-testid="agent-selection-bar"
      data-agent-target={effectiveTarget}
      style={{
        top: `${snapshot.coords.top}px`,
        left: `${snapshot.coords.left}px`,
      }}
      onMouseDown={(e) => {
        // Keep CM6 selection highlight active while clicking pill actions.
        e.preventDefault()
      }}
    >
      <button
        type="button"
        className="wb-agent-selbar-primary"
        data-testid="agent-selbar-ask"
        title={`${t('agent.selbar.ask')} (${effectiveTarget === 'codex' ? 'Codex' : 'Antigravity'} · ${locLabel})`}
        onClick={() => void triggerPreset('ask')}
      >
        <span className="wb-agent-selbar-badge" aria-hidden="true">
          {effectiveTarget === 'codex' ? (
            <Icon icon={Sparkles} size={12} />
          ) : (
            <AntigravityBadgeIcon size={12} />
          )}
        </span>
        <span>{t('agent.selbar.ask')}</span>
      </button>

      <span className="wb-agent-selbar-sep" aria-hidden="true" />

      <button
        type="button"
        className="wb-agent-selbar-btn"
        data-testid="agent-selbar-polish"
        onClick={() => void triggerPreset('polish')}
      >
        {t('agent.selbar.polish')}
      </button>
      <button
        type="button"
        className="wb-agent-selbar-btn"
        data-testid="agent-selbar-verify"
        onClick={() => void triggerPreset('verify')}
      >
        {t('agent.selbar.verify')}
      </button>
      <button
        type="button"
        className="wb-agent-selbar-btn"
        data-testid="agent-selbar-explain"
        onClick={() => void triggerPreset('explain')}
      >
        {t('agent.selbar.explain')}
      </button>

      <span className="wb-agent-selbar-sep" aria-hidden="true" />

      <div className="wb-agent-selbar-switcher">
        <button
          type="button"
          className={`wb-agent-selbar-caret${targetMenuOpen ? ' is-open' : ''}`}
          data-testid="agent-selbar-target-toggle"
          aria-label={t('agent.selbar.switchTarget')}
          aria-expanded={targetMenuOpen}
          title={t('agent.selbar.switchTarget')}
          onClick={() => setTargetMenuOpen((open) => !open)}
        >
          <Icon icon={ChevronDown} size={12} />
        </button>

        {targetMenuOpen && (
          <div
            className="wb-agent-selbar-menu"
            role="menu"
            aria-label={t('agent.selbar.switchTarget')}
            data-testid="agent-selbar-target-menu"
          >
            <div className="wb-agent-selbar-menu-header">{t('agent.selbar.targetMenuTitle')}</div>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={effectiveTarget === 'antigravity'}
              className={`wb-agent-selbar-menu-item${
                effectiveTarget === 'antigravity' ? ' is-active' : ''
              }`}
              data-testid="agent-selbar-pick-antigravity"
              onClick={() => {
                setOverrideTarget('antigravity')
                setTargetMenuOpen(false)
              }}
            >
              <AntigravityBadgeIcon size={13} />
              <span className="wb-agent-selbar-menu-label">Antigravity</span>
              {effectiveTarget === 'antigravity' && <Icon icon={Check} size={12} />}
            </button>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={effectiveTarget === 'codex'}
              className={`wb-agent-selbar-menu-item${
                effectiveTarget === 'codex' ? ' is-active' : ''
              }`}
              data-testid="agent-selbar-pick-codex"
              onClick={() => {
                setOverrideTarget('codex')
                setTargetMenuOpen(false)
              }}
            >
              <Icon icon={Sparkles} size={13} />
              <span className="wb-agent-selbar-menu-label">Codex</span>
              {effectiveTarget === 'codex' && <Icon icon={Check} size={12} />}
            </button>
          </div>
        )}
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(bar, document.body) : null
}
