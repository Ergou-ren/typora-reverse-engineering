// ADR 0002 command registrations for Codex Native Sidebar Panel (ADR 0024, Issue #324).

import type { Binding, Command } from '../commands/types'

export interface CodexCommandHooks {
  togglePanel?: () => void
  newThread?: () => Promise<void> | void
  connect?: () => Promise<void> | void
  disconnect?: () => Promise<void> | void
}

export function codexCommands(hooks: CodexCommandHooks = {}): {
  commands: Command[]
  bindings: Binding[]
} {
  const commands: Command[] = [
    {
      id: 'codex.toggle',
      title: 'Toggle Codex Panel',
      titleKey: 'cmd.codex.toggle',
      scope: 'global',
      palette: true,
      keywords: ['codex', 'ai', 'agent', 'assistant', 'zhushou', 'duihua'],
      run: () => {
        hooks.togglePanel?.()
        return true
      },
    },
    {
      id: 'codex.newThread',
      title: 'Codex: New Thread',
      titleKey: 'cmd.codex.newThread',
      scope: 'global',
      palette: true,
      keywords: ['codex', 'new', 'thread', 'chat', 'xinjian', 'huihua'],
      run: () => {
        void hooks.newThread?.()
        return true
      },
    },
    {
      id: 'codex.connect',
      title: 'Codex: Connect App Server',
      titleKey: 'cmd.codex.connect',
      scope: 'global',
      palette: true,
      keywords: ['codex', 'connect', 'lianjie'],
      run: () => {
        void hooks.connect?.()
        return true
      },
    },
    {
      id: 'codex.disconnect',
      title: 'Codex: Disconnect App Server',
      titleKey: 'cmd.codex.disconnect',
      scope: 'global',
      palette: true,
      keywords: ['codex', 'disconnect', 'duankai'],
      run: () => {
        void hooks.disconnect?.()
        return true
      },
    },
  ]

  return { commands, bindings: [] }
}
