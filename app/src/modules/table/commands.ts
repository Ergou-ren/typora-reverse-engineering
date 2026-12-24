// Lightweight static table command descriptors registered at startup so `⌘K`
// surfaces `table.newCsv` without eagerly importing the table module bundle (ADR 0019).
import type { Binding, Command } from '../../commands/types'

export interface TableCommandHooks {
  openNewCsv?: (opts?: { mode?: 'split' | 'replace' }) => void
}

export function tableCommands(hooks: TableCommandHooks = {}): {
  commands: Command[]
  bindings: Binding[]
} {
  const commands: Command[] = [
    {
      id: 'table.newCsv',
      title: 'New CSV Table',
      titleKey: 'cmd.table.newCsv',
      palette: true,
      keywords: ['csv', 'table', 'excel', 'xlsx', 'biaoge', 'shuju', 'xinjian', 'new'],
      scope: 'global',
      run: () => {
        if (!hooks.openNewCsv) return false
        hooks.openNewCsv()
        return true
      },
    },
  ]
  return { commands, bindings: [] }
}
