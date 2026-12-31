// Lazy Git Diff module definition (ADR 0004 §2.1–2.2, ADR 0023, Issue #318).
// Dynamically imported only when the user opens a file diff from the Git sidebar.

import type { ModuleDefinition } from '../../shell/modules'
import { GitDiffCard } from './card'
import { gitCommands, type GitCommandHooks } from './commands'

export function gitModuleDefinition(hooks: GitCommandHooks = {}): ModuleDefinition {
  const { commands, bindings } = gitCommands(hooks)
  return {
    id: 'git-diff',
    cardKinds: [
      {
        kind: 'git-diff',
        category: 'tool',
        create: async (ctx, input) => new GitDiffCard(ctx, input),
      },
    ],
    commands,
    bindings,
  }
}
