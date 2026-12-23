// Pure helpers for the Sidebar Sessions panel & SSH visual distinction (Issues #163 & #195).
import type { CardManager } from './cardManager'
import type { CardInstance } from './types'

interface TerminalSessionCard extends CardInstance {
  isExited?: () => boolean
  sessionKind?: () => 'local' | 'ssh'
  sshTargetLabel?: () => string | null
}

export function isTerminalSessionExited(card: CardInstance): boolean {
  const candidate = card as TerminalSessionCard
  return typeof candidate.isExited === 'function' ? candidate.isExited() : false
}

export function getTerminalSessionKind(card: CardInstance): 'local' | 'ssh' {
  if (card.kind !== 'terminal') return 'local'
  const candidate = card as TerminalSessionCard
  return typeof candidate.sessionKind === 'function' ? candidate.sessionKind() : 'local'
}

export function isSshTerminalCard(card: CardInstance | null | undefined): boolean {
  return card != null && getTerminalSessionKind(card) === 'ssh'
}

export function getTerminalSshTarget(card: CardInstance): string | null {
  if (card.kind !== 'terminal') return null
  const candidate = card as TerminalSessionCard
  return typeof candidate.sshTargetLabel === 'function' ? candidate.sshTargetLabel() : null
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

/** True when at least one running SSH card already targets `targetLabel`. */
export function hasRunningSshTarget(manager: CardManager, targetLabel: string): boolean {
  for (const card of manager.cards) {
    if (
      card.kind === 'terminal' &&
      !isTerminalSessionExited(card) &&
      isSshTerminalCard(card) &&
      getTerminalSshTarget(card) === targetLabel
    ) {
      return true
    }
  }
  return false
}
