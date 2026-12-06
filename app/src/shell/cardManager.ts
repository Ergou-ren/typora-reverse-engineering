// Card manager (ADR 0004 §2.4/2.6): owns the card list, the stage split
// tree, and the focus. v0.3 step 3a: multiple cards on stage — opening
// splits with the focused card, ⌘-click replaces, closing collapses the
// sibling into the freed space. All platform interaction is injected so
// the manager is unit-testable without Tauri.
import type { Platform } from '../platform/types'
import { nextPaint } from '../perf'
import type { CardInstance, CardContext, CardEvent } from './types'
import { decideLeave, type LeaveAction } from '../lifecycle'
import { MarkdownCard } from '../modules/markdown/card'
import { cardKindForPath } from './modules'
import {
  insertSplit,
  removeLeaf,
  replaceLeaf,
  leaves,
  chooseDirection,
  setRatio,
  neighborOf,
  type StageNode,
  type SplitDir,
} from './stage/splitTree'

export interface CardManagerDeps {
  platform: Platform
  showError: (msg: string) => void
  showStatus: (msg: string) => void
  initialMode?: 'hybrid' | 'source'
  onOpened?: (path: string, bytes: number, ms: number) => void
  /** Measure a card's on-stage size for the split-direction rule; tests
   * inject a fake. Default reads the card DOM. */
  measureCard?: (card: MarkdownCard) => { width: number; height: number } | null
}

/** Rust-free path normalization fallback; canonicalization happens through
 * the platform in open(). LIMITATION: no case folding. */
/** Close motion (§9.2): 200ms fade + scale to 96%, transform/opacity only,
 * interruptible, reduced-motion aware. The React unmount is synchronous, so
 * we clone the frame for the animation and drop the clone when done. */
function animateCardClose(cardId: string): void {
  try {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const el = document.querySelector(`[data-card-id="${cardId}"]`)
    if (!el) return
    const rect = el.getBoundingClientRect()
    const clone = el.cloneNode(true) as HTMLElement
    Object.assign(clone.style, {
      position: 'fixed',
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      margin: '0',
      zIndex: '60',
      pointerEvents: 'none',
    })
    document.body.appendChild(clone)
    const anim = clone.animate(
      [
        { opacity: 1, transform: 'scale(1)' },
        { opacity: 0, transform: 'scale(0.96)' },
      ],
      { duration: 200, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
    )
    void anim.finished.then(() => clone.remove()).catch(() => clone.remove())
  } catch {
    /* animation is best-effort */
  }
}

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

let cardCounter = 0

export class CardManager {
  /** Late-bound workspace controller (notice actions). */
  controller: { noticeReload: () => Promise<void>; noticeKeepMine: () => void } | null = null
  readonly cards: MarkdownCard[] = []
  /** The stage split tree — null means the empty stage. */
  tree: StageNode | null = null
  focused: MarkdownCard | null = null
  private deps: CardManagerDeps
  private ids = new Map<MarkdownCard, string>()
  private listeners = new Set<() => void>()
  private cardUnsubscribes = new Map<CardInstance, () => void>()
  private leaveInProgress = false

  constructor(deps: CardManagerDeps) {
    this.deps = deps
  }

  initialMode: 'hybrid' | 'source' | undefined = undefined

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  get stageTree(): StageNode | null {
    return this.tree
  }

  setSplitRatio(splitId: string, ratio: number): void {
    this.tree = setRatio(this.tree, splitId, ratio)
    this.notify()
  }

  private notify(): void {
    for (const l of Array.from(this.listeners)) l()
  }

  cardId(card: MarkdownCard): string {
    return this.ids.get(card) ?? 'unknown'
  }

  byId(id: string): MarkdownCard | null {
    for (const [card, cid] of this.ids) if (cid === id) return card
    return null
  }

  /** True when any card is dirty — drives the native window edited dot. */
  anyDirty(): boolean {
    return this.cards.some((c) => c.dirtyCached)
  }

  private ctx(): CardContext {
    return {
      platform: this.deps.platform,
      showError: this.deps.showError,
      showStatus: this.deps.showStatus,
    }
  }

  private watch(card: MarkdownCard): void {
    const unsub = card.onChange((_e: CardEvent) => {
      // Any card event can matter (dirty dot aggregates all cards).
      this.notify()
    })
    this.cardUnsubscribes.set(card, unsub)
  }

  private createCard(input: {
    path: string | null
    text?: string
    savedText?: string
  }): MarkdownCard {
    const card = new MarkdownCard(this.ctx(), {
      path: input.path,
      text: input.text,
      savedText: input.savedText,
      initialMode: this.initialMode ?? this.deps.initialMode,
    })
    this.cards.push(card)
    this.ids.set(card, `card-${++cardCounter}`)
    this.watch(card)
    return card
  }

  /** Direction for splitting at the focused card, per §4.3. */
  private splitDirection(): SplitDir {
    const card = this.focused
    if (!card) return 'row'
    const size = this.deps.measureCard
      ? this.deps.measureCard(card)
      : card.view.dom.parentElement
        ? {
            width: card.view.dom.parentElement.clientWidth,
            height: card.view.dom.parentElement.clientHeight,
          }
        : null
    if (!size || size.width === 0 || size.height === 0) return 'row'
    return chooseDirection(size.width, size.height)
  }

  /** Focuses a card (click, dedupe-open, neighbor handover). */
  focusCard(card: MarkdownCard): void {
    if (this.focused === card) return
    this.focused = card
    card.focus()
    this.notify()
  }

  /** Places a new card on stage: split with the focused card, or the whole
   * empty stage. */
  private placeNewCard(card: MarkdownCard): void {
    const id = this.cardId(card)
    if (!this.tree || !this.focused) {
      this.tree = insertSplit(null, '', id, 'row')
    } else {
      this.tree = insertSplit(this.tree, this.cardId(this.focused), id, this.splitDirection())
    }
    this.focused = card
    this.notify()
    card.focus()
  }

  /**
   * Opens a file. Dedupe: a file that already has a card just focuses it.
   * mode 'split' (default): new card splits with the focused card.
   * mode 'replace': the new card takes the focused card's stage position;
   * the replaced card is closed after its own dirty prompt.
   * TODO(step 3b): replaced cards should go to the shelf instead of closing.
   */
  async open(
    path: string,
    opts: { mode?: 'split' | 'replace' } = {},
  ): Promise<MarkdownCard | null> {
    const mode = opts.mode ?? 'split'
    let canonical = normalizePath(path)
    try {
      canonical = await this.deps.platform.canonicalizePath(canonical)
    } catch {
      // best effort
    }
    const kind = cardKindForPath(canonical)
    if (!kind) {
      this.deps.showError(`Open: no card kind for ${baseName(canonical)}`)
      return null
    }
    for (const c of this.cards) {
      if (c.filePath && normalizePath(c.filePath) === canonical) {
        this.focusCard(c)
        return c
      }
    }
    if (mode === 'replace' && this.focused) {
      const proceed = await this.promptIfDirty(this.focused)
      if (!proceed) return null
    }
    const t0 = performance.now()
    let text: string
    try {
      text = await this.deps.platform.readTextFile(canonical)
    } catch (e) {
      this.deps.showError(`Open failed: ${e instanceof Error ? e.message : String(e)}`)
      return null
    }
    const card = this.createCard({ path: canonical, text })
    if (mode === 'replace' && this.focused && this.tree) {
      const oldId = this.cardId(this.focused)
      this.tree = replaceLeaf(this.tree, oldId, this.cardId(card))
      this.destroyCard(this.focused)
      this.focused = card
      this.notify()
      card.focus()
    } else {
      this.placeNewCard(card)
    }
    if (this.deps.onOpened) {
      await nextPaint()
      const bytes = new Blob([text]).size
      this.deps.onOpened(canonical, bytes, Math.round(performance.now() - t0))
    }
    return card
  }

  /** Untitled document — split semantics like opening a file. */
  async openUntitled(text = '', opts: { prompt?: boolean } = {}): Promise<MarkdownCard | null> {
    if (opts.prompt && this.focused) {
      // New document doesn't replace anything, but if there is no focused
      // card interaction at all there is also nothing to prompt about —
      // prompt is a no-op safeguard kept for the single-card era callers.
    }
    const card = this.createCard({ path: null, text })
    this.placeNewCard(card)
    return card
  }

  /** Save/Don't Save/Cancel for one card. */
  async promptIfDirty(card: MarkdownCard): Promise<boolean> {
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

  /** Removes the card from the stage + list and disposes it (no prompt). */
  private destroyCard(card: MarkdownCard): void {
    animateCardClose(this.cardId(card))
    const idx = this.cards.indexOf(card)
    if (idx >= 0) this.cards.splice(idx, 1)
    this.tree = removeLeaf(this.tree, this.cardId(card))
    this.cardUnsubscribes.get(card)?.()
    this.cardUnsubscribes.delete(card)
    const wasFocused = this.focused === card
    if (wasFocused) {
      const neighbor = neighborOf(this.tree, '') // tree already updated; pick first leaf
      this.focused = null
      const ls = leaves(this.tree)
      const next = ls.length > 0 ? this.byId(ls[0]) : null
      this.focused = next
      void neighbor
      next?.focus()
    }
    card.dispose()
    this.notify()
  }

  /** Closes one card with the per-card save decision. */
  async close(card: MarkdownCard): Promise<boolean> {
    const proceed = await this.promptIfDirty(card)
    if (!proceed) return false
    this.destroyCard(card)
    return true
  }

  /** ⌘W semantics: close the focused card; with no cards at all, close
   * the window. */
  async closeFocusedOrWindow(): Promise<void> {
    if (this.focused) {
      await this.close(this.focused)
      return
    }
    if (this.cards.length === 0) {
      await this.confirmLeave('close')
    }
  }

  /** Close-window / quit: iterate dirty cards, one prompt at a time. */
  async confirmLeave(kind: 'close' | 'quit'): Promise<void> {
    if (this.leaveInProgress) return
    this.leaveInProgress = true
    try {
      for (const card of [...this.cards]) {
        const proceed = await this.promptIfDirty(card)
        if (!proceed) return
      }
      for (const card of this.cards) {
        await card.recEndSessionForLeave()
      }
      await this.deps.platform.finishLeave(kind)
    } catch (e) {
      this.deps.showError(`Close: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      this.leaveInProgress = false
    }
  }

  /** Startup recovery-orphan flow: one prompt per orphan; recovering one
   * opens its own NEW card and the loop continues to the next orphan. */
  async recoverOrphans(destroyed: () => boolean = () => false): Promise<void> {
    try {
      const orphans = await this.deps.platform.listOrphanedRecovery()
      for (const orphan of orphans) {
        if (destroyed()) break
        const owned = this.cards.some((c) => c.currentRecoverySessionId() === orphan.id)
        if (owned) continue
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
              diskText = ''
            }
          }
          const card = this.createCard({ path: snap.path, text: snap.text, savedText: diskText })
          this.placeNewCard(card)
          card.adoptRecoveredOrphan(orphan.id, snap.text, snap.path)
          this.notify()
          continue
        }
        if (choice === 'discard') {
          const anyCard = this.cards[0]
          if (anyCard) anyCard.retireOrphan(orphan.id)
        }
      }
    } catch (e) {
      console.warn('[recovery] startup scan', e instanceof Error ? e.message : e)
    }
  }
}
