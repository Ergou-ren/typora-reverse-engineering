// PDF module definition (ADR 0004 §2.1–2.2, ADR 0009): lazily imported the
// first time a `.pdf` file is opened so startup cost and main bundle stay flat.
import type { ModuleDefinition } from '../../shell/modules'
import { PdfCard, type PdfCardDeps } from './card'
import { pdfCommands } from './commands'
import { probePdfLength } from './rangeTransport'

export interface PdfModuleDeps extends PdfCardDeps {
  probePdf?: (url: string) => Promise<number>
}

export function pdfModuleDefinition(deps: PdfModuleDeps = {}): ModuleDefinition {
  const { commands, bindings } = pdfCommands()
  const probe = deps.probePdf ?? ((url: string) => probePdfLength(url))
  return {
    id: 'pdf',
    cardKinds: [
      {
        kind: 'pdf',
        category: 'reader',
        fileExtensions: ['pdf'],
        create: async (ctx, input) => {
          if (input.restore) {
            if (!input.path) throw new Error('missing PDF path on session restore')
            // Fail fast if ungranted or deleted so restoreSession drops the card.
            await ctx.platform.metadataResolveDocument(input.path, 'pdf')
            const url = ctx.platform.pdfFileUrl(input.path)
            if (!url) throw new Error('PDF protocol unavailable on session restore')
            await probe(url)
          }
          return new PdfCard(ctx, input, deps)
        },
      },
    ],
    commands,
    bindings,
  }
}
