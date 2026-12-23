// Lightweight command descriptors for the lazy Tasks module (ADR 0002, ADR 0004 §2.2,
// Issue #179). Imported at startup without pulling in `TasksView` or `TasksCard`.

import type { Binding, Command } from '../../commands/types'

export interface TasksCommandHooks {
  openTasks?: () => void
}

export function tasksCommands(hooks: TasksCommandHooks = {}): {
  commands: Command[]
  bindings: Binding[]
} {
  const commands: Command[] = [
    {
      id: 'tasks.open',
      title: 'Open Tasks',
      titleKey: 'cmd.tasks.open',
      scope: 'global',
      palette: true,
      keywords: ['tasks', 'todo', 'daiban', 'renwu'],
      run: () => {
        hooks.openTasks?.()
        return true
      },
    },
  ]
  return { commands, bindings: [] }
}
