// Single type-guard boundary for Markdown-only shell hooks (mode toggle,
// word count, recovery, external-change reload, CM view access). Keeping
// the type reference here prevents MarkdownCard from leaking across generic
// shell code.
import type { MarkdownCard } from '../modules/markdown/card'
import type { CardInstance } from './types'

export function isMarkdownCard(card: CardInstance | null | undefined): card is MarkdownCard {
  return card?.kind === 'markdown'
}
