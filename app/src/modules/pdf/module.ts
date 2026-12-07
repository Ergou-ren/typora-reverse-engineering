// PDF module definition (ADR 0004 §2.1–2.2, ADR 0009): lazily imported the
// first time a `.pdf` file is opened so startup cost and main bundle stay flat.
import type { ModuleDefinition } from '../../shell/modules'
import { PdfCard } from './card'
import { pdfCommands } from './commands'

export function pdfModuleDefinition(): ModuleDefinition {
  const { commands, bindings } = pdfCommands()
  return {
    id: 'pdf',
    cardKinds: [
      {
        kind: 'pdf',
        category: 'reader',
        fileExtensions: ['pdf'],
        create: async (ctx, input) => new PdfCard(ctx, input),
      },
    ],
    commands,
    bindings,
  }
}
