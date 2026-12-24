// Mind map module definition (ADR 0004 §2.1–2.2, ADR 0021, Issue #208):
// lazily imported on first `.mindmap` open or `mindmap.new` so startup
// bundle size and cold-start performance stay completely unaffected.
import { t } from '../../i18n'
import type { ModuleDefinition } from '../../shell/modules'
import { MindMapCard, type MindMapCardDeps } from './card'
import { mindmapCommands, type MindMapCommandHooks } from './commands'
import { createDefaultMindMapDocument, parseMindMapDocument } from './model'

function isMissingOrDeniedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '')
  return /not found|no such file|access denied|not granted|cannot find the file/i.test(msg)
}

export function mindmapModuleDefinition(
  deps: MindMapCardDeps = {},
  hooks: MindMapCommandHooks = {},
): ModuleDefinition {
  const { commands, bindings } = mindmapCommands(hooks)
  return {
    id: 'mindmap',
    cardKinds: [
      {
        kind: 'mindmap',
        category: 'canvas',
        fileExtensions: ['mindmap'],
        create: async (ctx, input) => {
          if (deps.initialDoc || deps.initialError !== undefined || input.text !== undefined) {
            return new MindMapCard(ctx, input, deps)
          }
          if (!input.path) {
            return new MindMapCard(ctx, input, {
              ...deps,
              initialDoc: createDefaultMindMapDocument(t('mindmap.defaultRoot')),
            })
          }
          try {
            const raw = await ctx.platform.readTextFile(input.path)
            const parsed = parseMindMapDocument(raw)
            if (parsed.ok) {
              return new MindMapCard(ctx, input, {
                ...deps,
                initialDoc: parsed.doc,
              })
            }
            return new MindMapCard(ctx, input, {
              ...deps,
              initialError: parsed.error,
            })
          } catch (err) {
            if (input.restore || isMissingOrDeniedError(err)) {
              throw err
            }
            return new MindMapCard(ctx, input, {
              ...deps,
              initialError: err instanceof Error ? err.message : String(err),
            })
          }
        },
      },
    ],
    commands,
    bindings,
  }
}
