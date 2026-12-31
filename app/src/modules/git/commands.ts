// ADR 0002 command registrations for Git Integration Phase 1 (ADR 0023, Issue #318).

import type { Binding, Command } from '../../commands/types'

export interface GitCommandHooks {
  openPanel?: () => void
  refresh?: () => Promise<void> | void
  stageAll?: () => Promise<void> | void
  unstageAll?: () => Promise<void> | void
  fetch?: () => Promise<void> | void
  pull?: () => Promise<void> | void
  push?: () => Promise<void> | void
  generateCommitMessage?: () => Promise<void> | void
  reviewActiveDiff?: () => Promise<void> | void
}

export function gitCommands(hooks: GitCommandHooks = {}): {
  commands: Command[]
  bindings: Binding[]
} {
  const commands: Command[] = [
    {
      id: 'git.openPanel',
      title: 'Open Git Panel',
      titleKey: 'cmd.git.openPanel',
      scope: 'global',
      palette: true,
      keywords: ['git', 'source control', 'banben', 'fenzhi'],
      run: () => {
        hooks.openPanel?.()
        return true
      },
    },
    {
      id: 'git.refresh',
      title: 'Git: Refresh Status',
      titleKey: 'cmd.git.refresh',
      scope: 'global',
      palette: true,
      keywords: ['git', 'refresh', 'status', 'shuaxin'],
      run: () => {
        void hooks.refresh?.()
        return true
      },
    },
    {
      id: 'git.stageAll',
      title: 'Git: Stage All Changes',
      titleKey: 'cmd.git.stageAll',
      scope: 'global',
      palette: true,
      keywords: ['git', 'stage', 'add', 'zancun'],
      run: () => {
        void hooks.stageAll?.()
        return true
      },
    },
    {
      id: 'git.unstageAll',
      title: 'Git: Unstage All Changes',
      titleKey: 'cmd.git.unstageAll',
      scope: 'global',
      palette: true,
      keywords: ['git', 'unstage', 'reset', 'quxiao'],
      run: () => {
        void hooks.unstageAll?.()
        return true
      },
    },
    {
      id: 'git.fetch',
      title: 'Git: Fetch',
      titleKey: 'cmd.git.fetch',
      scope: 'global',
      palette: true,
      keywords: ['git', 'fetch', 'huoqu'],
      run: () => {
        void hooks.fetch?.()
        return true
      },
    },
    {
      id: 'git.pull',
      title: 'Git: Pull (Fast-Forward)',
      titleKey: 'cmd.git.pull',
      scope: 'global',
      palette: true,
      keywords: ['git', 'pull', 'laqu'],
      run: () => {
        void hooks.pull?.()
        return true
      },
    },
    {
      id: 'git.push',
      title: 'Git: Push',
      titleKey: 'cmd.git.push',
      scope: 'global',
      palette: true,
      keywords: ['git', 'push', 'tuisong'],
      run: () => {
        void hooks.push?.()
        return true
      },
    },
    {
      id: 'agent.generateCommitMessage',
      title: 'Agent: Generate Git Commit Message',
      titleKey: 'cmd.agent.generateCommitMessage',
      scope: 'global',
      palette: true,
      keywords: [
        'agent',
        'git',
        'commit',
        'message',
        'ai',
        'codex',
        'antigravity',
        'tijiao',
        'shengcheng',
      ],
      run: () => {
        void hooks.generateCommitMessage?.()
        return true
      },
    },
    {
      id: 'agent.reviewActiveDiff',
      title: 'Agent: Review Active Git Diff',
      titleKey: 'cmd.agent.reviewActiveDiff',
      scope: 'global',
      palette: true,
      keywords: [
        'agent',
        'git',
        'diff',
        'review',
        'ai',
        'codex',
        'antigravity',
        'shencha',
        'biangeng',
      ],
      run: () => {
        void hooks.reviewActiveDiff?.()
        return true
      },
    },
  ]

  return { commands, bindings: [] }
}
