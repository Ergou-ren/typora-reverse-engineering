// EPUB module definition (ADR 0004 §2.1–2.2, ADR 0016, Issue #149): lazily
// imported the first time an `.epub` file is opened so startup cost and main
// bundle stay flat.
import type { ModuleDefinition } from '../../shell/modules'
import { EpubCard, type EpubCardDeps } from './card'
import { epubCommands } from './commands'

function isMissingOrDeniedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '')
  return /not found|no such file|access denied|not granted/i.test(msg)
}

export function epubModuleDefinition(deps: EpubCardDeps = {}): ModuleDefinition {
  const { commands, bindings } = epubCommands()
  return {
    id: 'epub',
    cardKinds: [
      {
        kind: 'epub',
        category: 'reader',
        fileExtensions: ['epub'],
        create: async (ctx, input) => {
          let preloadedMeta = deps.preloadedMeta
          if (input.restore) {
            if (!input.path) throw new Error('missing EPUB path on session restore')
            // Fail fast on missing/inaccessible files so `restoreSession` drops
            // stale cards cleanly; corrupt/DRM files still create a card so it
            // displays an explicit in-card error state.
            try {
              preloadedMeta = await ctx.platform.epubOpen(input.path)
            } catch (err) {
              if (isMissingOrDeniedError(err)) throw err
            }
          }
          return new EpubCard(ctx, input, { ...deps, preloadedMeta })
        },
      },
    ],
    commands,
    bindings,
  }
}
