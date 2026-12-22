// Tasks module definition (ADR 0004 §2.1–2.2, ADR 0017 §2.4, Issue #179):
// lazily imported via dynamic `import()` on first open so zero TasksView code
// runs at startup.

import type { ModuleDefinition } from '../../shell/modules'
import { TasksCard, type TasksCardOptions } from './card'
import { tasksCommands, type TasksCommandHooks } from './commands'

export function tasksModuleDefinition(
  opts: TasksCardOptions = {},
  hooks: TasksCommandHooks = {},
): ModuleDefinition {
  const { commands, bindings } = tasksCommands(hooks)
  return {
    id: 'tasks',
    cardKinds: [
      {
        kind: 'tasks',
        category: 'tool',
        singleton: true,
        create: async (ctx) => new TasksCard(ctx, opts),
      },
    ],
    commands,
    bindings,
  }
}
