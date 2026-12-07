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
            // Drop only genuinely missing/inaccessible files (403/404 ->
            // MissingPDFException); existing zero-byte/corrupt PDFs or broken
            // range endpoints still create a card so it shows an in-card error.
            const url = ctx.platform.pdfFileUrl(input.path)
            if (!url) throw new Error('PDF protocol unavailable on session restore')
            try {
              await probe(url)
            } catch (err) {
              if (err instanceof Error && err.name === 'MissingPDFException') throw err
            }
          }
          return new PdfCard(ctx, input, deps)
        },
      },
    ],
    commands,
    bindings,
  }
}
