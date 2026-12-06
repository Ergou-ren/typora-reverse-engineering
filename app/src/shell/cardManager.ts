// Card manager (ADR 0004 §2.4/2.6): owns the card list and the focused
// card, mediates open/close/quit with per-card save prompts, and runs the
// startup recovery-orphan flow. All platform interaction is injected so the
// manager is unit-testable without Tauri.
//
// v0.3 step 1 is still single-visible-card: opening a file replaces the
// content of the visible card (after a dirty prompt) instead of creating a
// second card — step 3 will open new cards instead.
import type { Platform } from '../platform/types'
import { nextPaint } from '../perf'
import type { CardInstance, CardContext, CardEvent } from './types'
import { decideLeave, type LeaveAction } from '../lifecycle'
import { MarkdownCard } from '../modules/markdown/card'
import { cardKindForPath } from './modules'

export interface CardManagerDeps {
  platform: Platform
  showError: (msg: string) => void
  showStatus: (msg: string) => void
  initialMode?: 'hybrid' | 'source'
  /** Open-performance reporting hook (status bar). */
  onOpened?: (path: string, bytes: number, ms: number) => void
}

/** Rust-free path normalization for dedupe (ADR 0004 §2.6): collapses
 * duplicate slashes and resolves `.`/`..` textually. LIMITATION: no symlink
 * resolution and no case folding — two spellings of the same file through
 * different symlinks (or different case on case-insensitive volumes) still
 * dedupe incorrectly until canonicalization moves into Rust. */
export function normalizePath(path: string): string {
  const isAbs = path.startsWith('/')
  const parts: string[] = []
  for (const seg of path.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop()
      else if (!isAbs) parts.push('..')
      continue
    }
    parts.push(seg)
  }
  return (isAbs ? '/' : '') + parts.join('/')
}

function baseName(path: string): string {
  return path.split('/').pop() ?? path
}

export class CardManager {
  readonly cards: CardInstance[] = []
  focused: MarkdownCard | null = null
  private deps: CardManagerDeps
  private host: HTMLElement | null = null
  private listeners = new Set<() => void>()
  private cardUnsubscribes = new Map<CardInstance, () => void>()
  private leaveInProgress = false

  constructor(deps: CardManagerDeps) {
    this.deps = deps
  }

  /** dev-configured initial editor mode, set before the first card. */
  initialMode: 'hybrid' | 'source' | undefined = undefined

  /** The shell's mount point for the visible card. */
  attachHost(el: HTMLElement): void {
    this.host = el
    if (this.focused) this.focused.mount(el)
  }

  /** Focus-change + focused-card-event notification for the shell. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private notify(): void {
    for (const l of Array.from(this.listeners)) l()
  }

  private ctx(): CardContext {
    return {
      platform: this.deps.platform,
      showError: this.deps.showError,
      showStatus: this.deps.showStatus,
    }
  }

  private watch(card: CardInstance): void {
    const unsub = card.onChange((_e: CardEvent) => {
      if (card === this.focused) this.notify()
    })
    this.cardUnsubscribes.set(card, unsub)
  }

  /** Creates a card and makes it the focused, visible one. */
  private async createFocused(input: {
    path: string | null
    text?: string
    savedText?: string
  }): Promise<MarkdownCard> {
    const card = new MarkdownCard(this.ctx(), {
      path: input.path,
      text: input.text,
      savedText: input.savedText,
      initialMode: this.initialMode ?? this.deps.initialMode,
    })
    this.cards.push(card)
    this.watch(card)
    this.focusCard(card)
    return card
  }

  private focusCard(card: MarkdownCard): void {
    if (this.focused === card) return
    this.focused?.unmount()
    this.focused = card
    if (this.host) {
      card.mount(this.host)
    }
    card.focus()
    this.notify()
  }

  /**
   * Opens a file. Dedupe: the canonical path already open in a card just
   * focuses that card — never a reload. Otherwise (step-1 single-card UI)
   * the visible card is replaced after a dirty prompt; cancel or a failed
   * save aborts the open.
   */
  async open(path: string): Promise<MarkdownCard | null> {
    let canonical = normalizePath(path)
    try {
      canonical = await this.deps.platform.canonicalizePath(canonical)
    } catch {
      // canonicalization is best-effort; textual normalization still applies
    }
    const kind = cardKindForPath(canonical)
    if (!kind) {
      this.deps.showError(`Open: no card kind for ${baseName(canonical)}`)
      return null
    }
    // Dedupe by canonical path (ADR §2.6).
    for (const c of this.cards) {
      if (c instanceof MarkdownCard && c.filePath && normalizePath(c.filePath) === canonical) {
        this.focusCard(c)
        return c
      }
    }
    if (this.focused) {
      const proceed = await this.promptIfDirty(this.focused)
      if (!proceed) return null
    }
    // Open time spans read + IPC + load + first paint, like the v0.1 metric.
    const t0 = performance.now()
    let text: string
    try {
      text = await this.deps.platform.readTextFile(canonical)
    } catch (e) {
      this.deps.showError(`Open failed: ${e instanceof Error ? e.message : String(e)}`)
      return null
    }
    let card: MarkdownCard
    if (this.focused) {
      // Step-1 replace semantics: same card, new document (history reset
      // and a fresh recovery session happen inside load()).
      this.focused.load(text, canonical)
      this.notify()
      card = this.focused
    } else {
      card = await this.createFocused({ path: canonical, text })
    }
    if (this.deps.onOpened) {
      await nextPaint()
      const bytes = new Blob([text]).size
      this.deps.onOpened(canonical, bytes, Math.round(performance.now() - t0))
    }
    return card
  }

  /** Startup / untitled document. Startup passes the initial text and no
   * prompt is needed (the card is empty); user-triggered creation goes
   * through the same dirty prompt as opening a file. */
  async openUntitled(text = '', opts: { prompt?: boolean } = {}): Promise<MarkdownCard | null> {
    if (this.focused) {
      if (opts.prompt) {
        const proceed = await this.promptIfDirty(this.focused)
        if (!proceed) return null
      }
      this.focused.load(text, null)
      this.notify()
      return this.focused
    }
    return this.createFocused({ path: null, text })
  }

  /** Save/Don't Save/Cancel for one card. Returns true when the caller may
   * proceed (card is clean, user discarded, or save succeeded). */
  async promptIfDirty(card: MarkdownCard): Promise<boolean> {
    // Compute dirty fresh — do not rely on debounced flags.
    const dirty = card.dirty()
    if (!dirty) return true
    const choice = await this.deps.platform.confirmUnsaved(card.title())
    let action: LeaveAction = decideLeave(dirty, choice, null)
    if (action === 'save-then-leave') {
      const saved = await card.save()
      action = decideLeave(dirty, choice, saved)
    }
    return action === 'leave'
  }

  /** Closes one card with the per-card save decision (ADR §2.4). */
  async close(card: MarkdownCard): Promise<boolean> {
    const proceed = await this.promptIfDirty(card)
    if (!proceed) return false
    const idx = this.cards.indexOf(card)
    if (idx >= 0) this.cards.splice(idx, 1)
    this.cardUnsubscribes.get(card)?.()
    this.cardUnsubscribes.delete(card)
    if (this.focused === card) this.focused = null
    card.dispose()
    this.notify()
    return true
  }

  /** Close-window / quit: iterate dirty cards, one prompt at a time; any
   * abort stops the leave. With all cards clean the sessions end and the
   * platform finishes the leave. */
  async confirmLeave(kind: 'close' | 'quit'): Promise<void> {
    if (this.leaveInProgress) return // re-entrancy guard: dialog already open
    this.leaveInProgress = true
    try {
      for (const card of [...this.cards]) {
        if (!(card instanceof MarkdownCard)) continue
        const proceed = await this.promptIfDirty(card)
        if (!proceed) return // abort: window/app stays
      }
      for (const card of this.cards) {
        if (card instanceof MarkdownCard) await card.recEndSessionForLeave()
      }
      await this.deps.platform.finishLeave(kind)
    } catch (e) {
      this.deps.showError(`Close: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      this.leaveInProgress = false
    }
  }

  /** Startup recovery-orphan flow (ADR 0003 §2.4): ask newest-first;
   * recovering one stops the loop, the rest wait for the next launch. */
  async recoverOrphans(destroyed: () => boolean = () => false): Promise<void> {
    const card = this.focused
    if (!card) return
    try {
      const orphans = await this.deps.platform.listOrphanedRecovery()
      for (const orphan of orphans) {
        if (destroyed()) break
        if (orphan.id === card.currentRecoverySessionId()) continue // never our own
        const when = new Date(orphan.savedAt).toLocaleString()
        const choice = await this.deps.platform.confirmRecovery(
          orphan.title,
          when,
          orphan.diskChanged,
        )
        if (choice === 'recover') {
          const snap = await this.deps.platform.readRecovery(orphan.id)
          let diskText = ''
          if (snap.path) {
            try {
              diskText = await this.deps.platform.readTextFile(snap.path)
            } catch {
              diskText = '' // missing or unreadable: everything is "unsaved"
            }
          }
          card.load(snap.text, snap.path, diskText)
          // Crash-safety ordering: snapshot under the live session first,
          // then retire the orphan.
          card.adoptRecoveredOrphan(orphan.id, snap.text, snap.path)
          this.notify()
          break
        }
        if (choice === 'discard') {
          card.retireOrphan(orphan.id)
        }
        // 'later': keep the files, ask again next launch — continue either way.
      }
    } catch (e) {
      console.warn('[recovery] startup scan', e instanceof Error ? e.message : e)
    }
  }
}
