// Pure helpers for the Sidebar Sessions panel (Issue #163).
import type { CardManager } from './cardManager'
import type { CardInstance } from './types'

interface TerminalSessionCard extends CardInstance {
  isExited?: () => boolean
}

export function isTerminalSessionExited(card: CardInstance): boolean {
  const candidate = card as TerminalSessionCard
  return typeof candidate.isExited === 'function' ? candidate.isExited() : false
}

export function listTerminalCards(manager: CardManager): CardInstance[] {
  return manager.cards.filter((c) => c.kind === 'terminal')
}

export function countRunningTerminals(manager: CardManager): number {
  let count = 0
  for (const card of manager.cards) {
    if (card.kind === 'terminal' && !isTerminalSessionExited(card)) count++
  }
  return count
}
