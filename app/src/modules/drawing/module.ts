// Drawing module definition (ADR 0004 §2.1–2.2, ADR 0020, Issue #207):
// lazily imported on first `.excalidraw` open or `drawing.new` so startup
// bundle size and cold-start performance stay completely unaffected.
import type { ModuleDefinition } from '../../shell/modules'
import { DrawingCard, type DrawingCardDeps } from './card'
import { drawingCommands, type DrawingCommandHooks } from './commands'
import { createEmptyExcalidrawScene, parseExcalidrawScene } from './scene'

function isMissingOrDeniedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '')
  return /not found|no such file|access denied|not granted|cannot find the file/i.test(msg)
}

export function drawingModuleDefinition(
  deps: DrawingCardDeps = {},
  hooks: DrawingCommandHooks = {},
): ModuleDefinition {
  const { commands, bindings } = drawingCommands(hooks)
  return {
    id: 'drawing',
    cardKinds: [
      {
        kind: 'drawing',
        category: 'canvas',
        fileExtensions: ['excalidraw'],
        create: async (ctx, input) => {
          if (deps.initialScene || deps.initialError !== undefined || input.text !== undefined) {
            return new DrawingCard(ctx, input, deps)
          }
          if (!input.path) {
            return new DrawingCard(ctx, input, {
              ...deps,
              initialScene: createEmptyExcalidrawScene(),
            })
          }
          try {
            const raw = await ctx.platform.readTextFile(input.path)
            const parsed = parseExcalidrawScene(raw)
            if (parsed.ok) {
              return new DrawingCard(ctx, input, {
                ...deps,
                initialScene: parsed.scene,
              })
            }
            return new DrawingCard(ctx, input, {
              ...deps,
              initialError: parsed.error,
            })
          } catch (err) {
            if (input.restore || isMissingOrDeniedError(err)) {
              throw err
            }
            return new DrawingCard(ctx, input, {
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
