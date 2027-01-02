// Lazy Git Diff Card implementing CardInstance (ADR 0004 §2.2–2.3, ADR 0023, Issue #318).

import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { onLocaleChange, t } from '../../i18n'
import type { CardContext, CardEvent, CardInput, CardInstance } from '../../shell/types'
import { splitGitRelPath } from '../../shell/gitTreeModel'
import { GitDiffView } from './GitDiffView'

export class GitDiffCard implements CardInstance {
  readonly kind = 'git-diff'
  private readonly ctx: CardContext
  private readonly workspaceRoot: string
  private readonly relPath: string
  private staged: boolean
  private readonly commitSha?: string
  private readonly commitTitle?: string
  private readonly listeners = new Set<(e: CardEvent) => void>()
  private container: HTMLElement | null = null
  private root: Root | null = null
  private offLocale: (() => void) | null = null
  private disposed = false

  constructor(ctx: CardContext, input: CardInput) {
    this.ctx = ctx
    this.workspaceRoot = input.gitDiffTarget?.workspaceRoot ?? ''
    this.relPath = input.gitDiffTarget?.relPath ?? input.path ?? ''
    this.staged = Boolean(input.gitDiffTarget?.staged)
    this.commitSha = input.gitDiffTarget?.commitSha
    this.commitTitle = input.gitDiffTarget?.commitTitle
    this.offLocale = onLocaleChange(() => {
      this.emit({ type: 'title' })
      this.render()
    })
  }

  private emit(event: CardEvent): void {
    for (const cb of Array.from(this.listeners)) cb(event)
  }

  private readonly handleStagedChange = (nextStaged: boolean): void => {
    this.staged = nextStaged
    this.emit({ type: 'title' })
    this.render()
  }

  private readonly handleOpenOriginal = (absPath: string): void => {
    void this.ctx.openLink?.({ path: absPath })
  }

  private render(): void {
    if (!this.root || this.disposed) return
    this.root.render(
      createElement(GitDiffView, {
        platform: this.ctx.platform,
        workspaceRoot: this.workspaceRoot,
        relPath: this.relPath,
        staged: this.staged,
        commitSha: this.commitSha,
        commitTitle: this.commitTitle,
        onStagedChange: this.handleStagedChange,
        onOpenOriginal: this.handleOpenOriginal,
        onNotify: this.ctx.notify,
      }),
    )
  }

  mount(container: HTMLElement): void {
    if (this.disposed) return
    if (this.container === container && this.root) return
    this.unmount()
    this.container = container
    this.root = createRoot(container)
    this.render()
  }

  unmount(): void {
    if (this.root) {
      const r = this.root
      this.root = null
      r.unmount()
    }
    this.container = null
  }

  focus(): void {
    this.container?.focus?.({ preventScroll: true })
  }

  path(): string | null {
    return null
  }

  diffTarget(): { workspaceRoot: string; relPath: string; staged: boolean; commitSha?: string } {
    return {
      workspaceRoot: this.workspaceRoot,
      relPath: this.relPath,
      staged: this.staged,
      ...(this.commitSha ? { commitSha: this.commitSha } : {}),
    }
  }

  title(): string {
    const { name } = splitGitRelPath(this.relPath)
    if (this.commitSha) {
      const short = this.commitSha.slice(0, 7)
      return name ? `${name} · ${short}` : short
    }
    return name ? `${name} · ${t('git.diff.cardTitleSuffix')}` : t('git.diff.cardTitleSuffix')
  }

  dirty(): boolean {
    return false
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.offLocale?.()
    this.offLocale = null
    this.unmount()
    this.listeners.clear()
  }

  onChange(listener: (event: CardEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}
