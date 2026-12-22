// Singleton Tasks tool card (ADR 0004 §2.2–2.3, ADR 0017 §2.4, Issue #179).
// Non-file-backed, auto-saving tool card mounted lazily into a persistent host.

import { createElement, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { onLocaleChange, t } from '../../i18n'
import type { MdTaskItem } from '../../platform/types'
import type { CardContext, CardEvent, CardInstance } from '../../shell/types'
import { TasksView } from './TasksView'

export interface TasksCardOptions {
  today?: string
}

export class TasksCard implements CardInstance {
  readonly kind = 'tasks'
  private readonly ctx: CardContext
  private readonly opts: TasksCardOptions
  private readonly listeners = new Set<(e: CardEvent) => void>()
  private readonly searchInputRef = createRef<HTMLInputElement | null>()
  private container: HTMLElement | null = null
  private root: Root | null = null
  private offLocale: (() => void) | null = null
  private disposed = false

  constructor(ctx: CardContext, opts: TasksCardOptions = {}) {
    this.ctx = ctx
    this.opts = opts
    this.offLocale = onLocaleChange(() => {
      this.emit({ type: 'title' })
      this.render()
    })
  }

  private emit(event: CardEvent): void {
    for (const cb of Array.from(this.listeners)) cb(event)
  }

  private readonly handleOpenTask = (task: MdTaskItem): void => {
    void this.ctx.openLink?.({
      path: task.sourcePath,
      line: task.line,
      flash: true,
    })
  }

  private render(): void {
    if (!this.root || this.disposed) return
    this.root.render(
      createElement(TasksView, {
        onOpenTask: this.handleOpenTask,
        today: this.opts.today,
        searchInputRef: this.searchInputRef,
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
    this.searchInputRef.current?.focus()
  }

  path(): string | null {
    return null
  }

  title(): string {
    return t('tasks.cardTitle')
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
