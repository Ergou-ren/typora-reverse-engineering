// Terminal commands & default bindings (ADR 0002, ADR 0010, Issue #162).
// Intentionally imports NO runtime code from `./card` or `@xterm/xterm` so
// startup registration (Palette & Preferences keybindings) keeps xterm.js
// strictly lazy-loaded.
import type { Binding, Command } from '../../commands/types'
import type { CardInstance } from '../../shell/types'

export interface TerminalControllableCard extends CardInstance {
  readonly kind: 'terminal'
  sessionKind?(): 'local' | 'ssh'
  sshTargetLabel?(): string | null
  clear(): void
  copySelection(): Promise<boolean>
  pasteFromClipboard(): Promise<boolean>
  restart(): Promise<void>
  isExited(): boolean
  sendInput(data: string): Promise<boolean>
  insertSelectionToMarkdown(): boolean
  diagnoseRecentError?(opts?: { selectionOnly?: boolean }): Promise<boolean>
}

export function isTerminalControllable(
  card: CardInstance | null | undefined,
): card is TerminalControllableCard {
  return (
    card != null &&
    card.kind === 'terminal' &&
    typeof (card as Partial<TerminalControllableCard>).clear === 'function' &&
    typeof (card as Partial<TerminalControllableCard>).copySelection === 'function' &&
    typeof (card as Partial<TerminalControllableCard>).pasteFromClipboard === 'function' &&
    typeof (card as Partial<TerminalControllableCard>).restart === 'function' &&
    typeof (card as Partial<TerminalControllableCard>).isExited === 'function' &&
    typeof (card as Partial<TerminalControllableCard>).sendInput === 'function' &&
    typeof (card as Partial<TerminalControllableCard>).insertSelectionToMarkdown === 'function'
  )
}

export interface TerminalCommandHooks {
  openTerminal?: () => void
  openNewSsh?: () => void
}

export function terminalCommands(hooks: TerminalCommandHooks = {}): {
  commands: Command[]
  bindings: Binding[]
} {
  const commands: Command[] = [
    {
      id: 'terminal.new',
      title: 'New Local Terminal',
      titleKey: 'cmd.terminal.new',
      scope: 'global',
      palette: true,
      keywords: ['terminal', 'shell', 'pty', 'zhongduan', 'minglinghang', 'xinjian'],
      run: () => {
        hooks.openTerminal?.()
        return true
      },
    },
    {
      id: 'terminal.newSsh',
      title: 'New SSH Connection…',
      titleKey: 'cmd.terminal.newSsh',
      scope: 'global',
      palette: true,
      keywords: [
        'ssh',
        'remote',
        'yuancheng',
        'terminal',
        'zhongduan',
        'connect',
        'lianjie',
        'server',
      ],
      run: () => {
        hooks.openNewSsh?.()
        return true
      },
    },
    {
      id: 'terminal.clear',
      title: 'Terminal: Clear',
      titleKey: 'cmd.terminal.clear',
      scope: 'card:terminal',
      palette: true,
      keywords: ['terminal', 'clear', 'qingping', 'qingchu', 'zhongduan'],
      run: (ctx) => {
        if (!isTerminalControllable(ctx.card)) return false
        ctx.card.clear()
        return true
      },
    },
    {
      id: 'terminal.copySelection',
      title: 'Terminal: Copy Selection',
      titleKey: 'cmd.terminal.copySelection',
      scope: 'card:terminal',
      palette: true,
      keywords: ['terminal', 'copy', 'selection', 'fuzhi', 'zhongduan'],
      run: (ctx) => {
        if (!isTerminalControllable(ctx.card)) return false
        void ctx.card.copySelection()
        return true
      },
    },
    {
      id: 'terminal.insertSelectionToMarkdown',
      title: 'Terminal: Insert Selection to Markdown',
      titleKey: 'cmd.terminal.insertSelectionToMarkdown',
      scope: 'card:terminal',
      palette: true,
      keywords: [
        'terminal',
        'insert',
        'markdown',
        'selection',
        'output',
        'charu',
        'shuchu',
        'zhongduan',
      ],
      run: (ctx) => {
        if (!isTerminalControllable(ctx.card)) return false
        return ctx.card.insertSelectionToMarkdown()
      },
    },
    {
      id: 'terminal.paste',
      title: 'Terminal: Paste',
      titleKey: 'cmd.terminal.paste',
      scope: 'card:terminal',
      palette: true,
      keywords: ['terminal', 'paste', 'zhantie', 'zhongduan'],
      run: (ctx) => {
        if (!isTerminalControllable(ctx.card)) return false
        void ctx.card.pasteFromClipboard()
        return true
      },
    },
    {
      id: 'terminal.restart',
      title: 'Terminal: Restart Session',
      titleKey: 'cmd.terminal.restart',
      scope: 'card:terminal',
      palette: true,
      keywords: ['terminal', 'restart', 'chongqi', 'zhongduan'],
      run: (ctx) => {
        if (!isTerminalControllable(ctx.card)) return false
        void ctx.card.restart()
        return true
      },
    },
    {
      id: 'agent.diagnoseTerminal',
      title: 'Agent: Diagnose Recent Terminal Error',
      titleKey: 'cmd.agent.diagnoseTerminal',
      scope: 'card:terminal',
      palette: true,
      keywords: [
        'agent',
        'ai',
        'diagnose',
        'error',
        'troubleshoot',
        'terminal',
        'ssh',
        'zhenduan',
        'baocuo',
        'paicha',
        'zhongduan',
      ],
      run: (ctx) => {
        if (!isTerminalControllable(ctx.card)) return false
        if (typeof ctx.card.diagnoseRecentError !== 'function') return false
        void ctx.card.diagnoseRecentError()
        return true
      },
    },
  ]

  const bindings: Binding[] = [
    { key: 'Mod-Shift-k', command: 'terminal.clear', scope: 'card:terminal' },
  ]

  return { commands, bindings }
}
