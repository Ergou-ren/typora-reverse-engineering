// Lazy-loaded Table module entry (ADR 0004, ADR 0019, Issue #209).
// Dynamically imported only when a `.csv`/`.tsv`/`.xlsx`/`.xls`/`.ods` file
// is opened or `table.newCsv` is invoked — zero main-bundle cost on startup.
import type { ModuleDefinition } from '../../shell/modules'
import { TableCard, type TableCardOptions } from './card'

export const TABLE_FILE_EXTENSIONS = ['csv', 'tsv', 'xlsx', 'xls', 'ods']

export function tableModuleDefinition(opts: TableCardOptions = {}): ModuleDefinition {
  return {
    id: 'table',
    cardKinds: [
      {
        kind: 'table',
        category: 'table',
        fileExtensions: TABLE_FILE_EXTENSIONS,
        create: async (ctx, input) => new TableCard(ctx, input, opts),
      },
    ],
  }
}
