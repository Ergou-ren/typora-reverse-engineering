// Terminal module definition (ADR 0004 §2.1–2.2, ADR 0010, Issue #162):
// lazily imported on first terminal open so xterm.js stays completely out of
// the startup bundle.
import type { ModuleDefinition } from '../../shell/modules'
import { TerminalCard, type TerminalCardDeps } from './card'
import { terminalCommands, type TerminalCommandHooks } from './commands'

export function terminalModuleDefinition(
  deps: TerminalCardDeps = {},
  hooks: TerminalCommandHooks = {},
): ModuleDefinition {
  const { commands, bindings } = terminalCommands(hooks)
  return {
    id: 'terminal',
    cardKinds: [
      {
        kind: 'terminal',
        category: 'session',
        create: async (ctx, input) => new TerminalCard(ctx, input, deps),
      },
    ],
    commands,
    bindings,
  }
}
