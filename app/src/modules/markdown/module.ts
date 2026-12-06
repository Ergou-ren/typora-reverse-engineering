// Markdown module descriptor (ADR 0004 §2.1–2.2): statically registered at
// startup — the shell never lazy-loads the module it needs for first paint.
import type { ModuleDefinition } from '../../shell/modules'
import { MarkdownCard } from './card'

export function markdownModuleDefinition(): ModuleDefinition {
  return {
    id: 'markdown',
    cardKinds: [
      {
        kind: 'markdown',
        category: 'text',
        fileExtensions: ['md', 'markdown'],
        create: async (ctx, input) => new MarkdownCard(ctx, input),
      },
    ],
  }
}
