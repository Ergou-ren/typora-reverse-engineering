// Full-size singleton Calendar tool card controller (ADR 0004 §2.2, ADR 0017 §2.4, Issue #180).
// Mounts the React `CalendarView` into its own host element and supports `locate({ date })`.
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { onLocaleChange, t } from '../../i18n'
import type {
  CardContext,
  CardEvent,
  CardInput,
  CardInstance,
  CardLocation,
} from '../../shell/types'
import { CalendarView } from './CalendarView'
import { parseDateKey, todayDateKey } from './dailyNotes'

export class CalendarCard implements CardInstance {
  readonly kind = 'calendar'
  private readonly ctx: CardContext
  private readonly listeners = new Set<(ev: CardEvent) => void>()
  private hostEl: HTMLDivElement | null = null
  private root: Root | null = null
  private disposed = false
  private unsubLocale: (() => void) | null = null

  private selectedDate: string
  private viewYear: number
  private viewMonth: number

  constructor(ctx: CardContext, input?: CardInput) {
    this.ctx = ctx
    const initialDate =
      input?.initialDate && parseDateKey(input.initialDate) ? input.initialDate : todayDateKey()
    const parsed = parseDateKey(initialDate)!
    this.selectedDate = initialDate
    this.viewYear = parsed.year
    this.viewMonth = parsed.month
    this.unsubLocale = onLocaleChange(() => this.emit('title'))
  }

  private emit(type: CardEvent['type']): void {
    for (const l of this.listeners) l({ type })
  }

  private render(): void {
    if (this.disposed || !this.root) return
    this.root.render(
      createElement(CalendarView, {
        ctx: this.ctx,
        selectedDate: this.selectedDate,
        viewYear: this.viewYear,
        viewMonth: this.viewMonth,
        onSelectDate: (dateKey: string) => {
          this.selectedDate = dateKey
          this.render()
        },
        onChangeMonth: (year: number, month: number) => {
          this.viewYear = year
          this.viewMonth = month
          this.render()
        },
      }),
    )
  }

  mount(container: HTMLElement): void {
    if (this.disposed) return
    if (!this.hostEl) {
      this.hostEl = document.createElement('div')
      this.hostEl.className = 'wb-cal-host'
      this.hostEl.tabIndex = -1
      this.root = createRoot(this.hostEl)
    }
    container.appendChild(this.hostEl)
    this.render()
  }

  unmount(): void {
    this.hostEl?.remove()
  }

  focus(): void {
    this.hostEl?.focus()
  }

  path(): string | null {
    return null
  }

  title(): string {
    return t('calendar.title')
  }

  dirty(): boolean {
    return false
  }

  locate(location: CardLocation): void {
    if (!location.date) return
    const parsed = parseDateKey(location.date)
    if (!parsed) return
    this.selectedDate = location.date
    this.viewYear = parsed.year
    this.viewMonth = parsed.month
    this.render()
  }

  onChange(listener: (event: CardEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unsubLocale?.()
    this.unsubLocale = null
    const rootToUnmount = this.root
    this.root = null
    if (rootToUnmount) {
      queueMicrotask(() => rootToUnmount.unmount())
    }
    this.hostEl?.remove()
    this.hostEl = null
    this.listeners.clear()
  }
}
