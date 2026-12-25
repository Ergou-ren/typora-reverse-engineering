// Markdown module descriptor (ADR 0004 §2.1–2.2): statically registered at
// startup — the shell never lazy-loads the module it needs for first paint.
import type { ModuleDefinition } from '../../shell/modules'
import { MarkdownCard, type MarkdownCardOptions } from './card'

export function markdownModuleDefinition(opts: MarkdownCardOptions = {}): ModuleDefinition {
  return {
    id: 'markdown',
    cardKinds: [
      {
        kind: 'markdown',
        category: 'text',
        fileExtensions: ['md', 'markdown'],
        create: async (ctx, input) => {
          const text =
            input.text !== undefined
              ? input.text
              : input.path
                ? await ctx.platform.readTextFile(input.path)
                : ''
          return new MarkdownCard(ctx, { ...input, text }, opts)
        },
      },
    ],
  }
}
