// Focus mode helpers (workbench-ui-design §8, Issue #63).
// Focus mode is strictly transient UI state (never written to session.json).
// Entering/exiting hides chrome and non-focused split branches via CSS without
// mutating CardManager's split tree or unmounting card hosts, so layout, focus,
// and scroll positions survive verbatim.
import { formatKey, type BindingTable } from '../commands'
import { t } from '../i18n'
import type { PlatformOS } from '../platform/types'
import type { CardManager } from './cardManager'
import { shelfSwitcherApi } from './shelf/switcherApi'
import type { StageNode } from './stage/splitTree'
import { getUi, setUi } from './uiStore'

export function isFocusMode(): boolean {
  return getUi().focusMode
}

export function exitFocusMode(): boolean {
  if (!getUi().focusMode) return false
  setUi({ focusMode: false })
  return true
}

export function toggleFocusMode(manager?: CardManager | null): boolean {
  const next = !getUi().focusMode
  setUi({ focusMode: next })
  // Keep keyboard focus on the active card when entering or exiting.
  const focused = manager?.focused
  if (focused && (!document.activeElement || document.activeElement === document.body)) {
    focused.focus()
  }
  return next
}

/** True when `cardId` is a leaf anywhere inside `node`. Used by Stage to keep
 * only the focused branch visible in focus mode without unmounting siblings. */
export function containsCard(node: StageNode, cardId: string | null): boolean {
  if (!cardId) return false
  if (node.type === 'leaf') return node.cardId === cardId
  return containsCard(node.a, cardId) || containsCard(node.b, cardId)
}

/** Localized title-strip hint reflecting the active `view.focusMode` binding. */
export function focusModeBannerText(table: BindingTable, os: PlatformOS): string {
  const binding = table.find((entry) => entry.command === 'view.focusMode')
  if (!binding) return t('focus.bannerEscOnly')
  return t('focus.banner', { key: formatKey(binding.key, os) })
}

export interface FocusModeEscapeOptions {
  isPaletteOpen: () => boolean
}

/**
 * Dispatcher key interceptor for exiting focus mode with `Escape` (ADR 0002).
 * Registered once through `registerKeyInterceptor` so window-level keydown
 * stays owned by `commands/dispatcher.ts`.
 *
 * Priority order:
 *   Command Palette > Shelf ⌃Tab > in-card overlays (Find bar, language picker,
 *   PDF annotation popover) / CM multi-selection / table cell > Exit Focus Mode.
 */
export function createFocusModeEscapeInterceptor(
  opts: FocusModeEscapeOptions,
): (event: KeyboardEvent) => boolean {
  return (event: KeyboardEvent): boolean => {
    if (event.key !== 'Escape') return false
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false
    if (!getUi().focusMode) return false

    // Higher-priority transient UI always handles Escape first.
    if (opts.isPaletteOpen()) return false
    if (shelfSwitcherApi.isActive()) return false

    // ADR 0010 §2.2 (Decision 2A): when focus is inside a terminal card, bare
    // Escape must go straight to the shell (vim / less / TUI) and never exit
    // focus mode (users still exit via ⌘.).
    const targetEl = event.target instanceof HTMLElement ? event.target : null
    if (targetEl?.closest('.wb-terminal, .xterm')) return false

    // If an in-card overlay or find bar is open in the focused card, close or
    // defer to it rather than exiting focus mode.
    const focusedCard = document.querySelector<HTMLElement>('.wb-card.focused')
    if (focusedCard) {
      if (focusedCard.dataset.cardKind === 'terminal') return false
      const mdFindClose = focusedCard.querySelector<HTMLElement>(
        '.wb-search-panel .wb-search-close',
      )
      if (mdFindClose) {
        mdFindClose.click()
        return true
      }
      const pdfFindClose = focusedCard.querySelector<HTMLElement>('.wb-pdffind .wb-pdffind-close')
      if (pdfFindClose) {
        pdfFindClose.click()
        return true
      }
      if (
        focusedCard.querySelector(
          '.wb-search-panel, .wb-pdffind, .wb-lang-picker, .wb-ann-popover, .wb-ann-toolbar',
        )
      ) {
        return false
      }
    }
    if (document.querySelector('.wb-lang-picker')) return false

    setUi({ focusMode: false })
    return true
  }
}
