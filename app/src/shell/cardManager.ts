// Card manager (ADR 0004 §2.4/2.6): owns the card list, the stage split
// tree, and the focus. v0.3 step 3a: multiple cards on stage — opening
// splits with the focused card, ⌘-click replaces, closing collapses the
// sibling into the freed space. All platform interaction is injected so
// the manager is unit-testable without Tauri.
import type { Text } from '@codemirror/state'
import { t, intlLocale } from '../i18n'
import { stats } from '../perf/stats'
import type { Platform, PlatformOS } from '../platform/types'
import {
  clearCardNotice,
  getUi,
  openConfirmDialog,
  setCardNotice,
  type ConfirmDialogOptions,
  type NotifyFn,
} from './uiStore'
import { scheduleWorkspaceFilesRefresh } from './workspaceFiles'
import { openOrCreateDailyNote, todayDateKey } from '../modules/calendar/dailyNotes'
import { toggleTaskSafely } from '../modules/calendar/taskToggle'
import { normalizeWindowsVerbatimPath } from '../platform/windowsPath'
import { nextPaint } from '../perf'
import type { CardInstance, CardContext, CardEvent, CardInput, SuspendedState } from './types'
import { decideLeave, type LeaveAction } from '../lifecycle'
import { isMarkdownCard } from './markdownGuard'
import { isTerminalControllable, type TerminalControllableCard } from '../modules/terminal/commands'
import { prepareTerminalSend } from '../modules/terminal/sendToTerminal'
import { resolveTerminalCwd } from './terminalCwd'
import { isPathAffectedByTarget, remapPathAfterRename } from './fileTreeActions'
import { loadModuleForPath, loadModuleForKind, type CardKindDefinition } from './modules'
import * as shelfModel from './shelf/shelfModel'
import {
  insertSplit,
  removeLeaf,
  replaceLeaf,
  swapLeaves,
  moveLeafToSplit,
  moveLeafToRootEdge,
  hasLeaf,
  leaves,
  chooseDirection,
  setRatio,
  neighborOf,
  type StageNode,
  type SplitDir,
  type DropSide,
} from './stage/splitTree'

export type StageDockTarget =
  | { kind: 'swap'; targetCardId: string }
  | { kind: 'split'; targetCardId: string; side: DropSide }
  | { kind: 'rootEdge'; side: DropSide }

export interface CardManagerDeps {
  platform: Platform
  notify: NotifyFn
  initialMode?: 'hybrid' | 'source' | 'split'
  onOpened?: (path: string, bytes: number, ms: number) => void
  /** Called synchronously before finishLeave so session state can flush. */
  beforeFinishLeave?: () => void
  /** Measure a card's on-stage size for the split-direction rule; tests
   * inject a fake. Default reads the card DOM. */
  measureCard?: (card: CardInstance) => { width: number; height: number } | null
  /** Delay before a stashed suspendable card (e.g. PDF reader) hibernates
   * (ADR 0004 §2.4). Defaults to 10 minutes. */
  suspendDelayMs?: number
  /** Max stashed suspendable cards kept live before oldest hibernates. */
  maxUnsuspendedShelfCards?: number
}

const DEFAULT_SUSPEND_DELAY_MS = 10 * 60 * 1000
const DEFAULT_MAX_UNSUSPENDED_SHELF_CARDS = 8

async function bitmapToPngBlob(bitmap: ImageBitmap): Promise<Blob | null> {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(bitmap, 0, 0)
  return new Promise((resolve) => {
    if (typeof canvas.toBlob !== 'function') {
      resolve(null)
      return
    }
    canvas.toBlob((blob) => resolve(blob), 'image/png')
  })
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

export function normalizePath(path: string, os: PlatformOS = 'mac'): string {
  if (os !== 'windows') {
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
  const slashNorm = normalizeWindowsVerbatimPath(path).replace(/\\/g, '/')
  const driveMatch = /^([a-zA-Z]:)(\/|$)/.exec(slashNorm)
  const uncMatch = !driveMatch ? /^(\/\/[^/]+\/[^/]+)(\/|$)/.exec(slashNorm) : null
  const partialUncMatch = !driveMatch && !uncMatch ? /^(\/\/[^/]+)(\/|$)/.exec(slashNorm) : null
  let prefix = ''
  let rest = slashNorm
  let isAbs = false
  if (driveMatch) {
    prefix = driveMatch[1]
    rest = slashNorm.slice(2)
    isAbs = rest.startsWith('/')
  } else if (uncMatch) {
    prefix = uncMatch[1]
    rest = slashNorm.slice(prefix.length)
    isAbs = true
  } else if (partialUncMatch) {
    prefix = partialUncMatch[1]
    rest = slashNorm.slice(prefix.length)
    isAbs = true
  } else {
    isAbs = slashNorm.startsWith('/')
  }
  const parts: string[] = []
  for (const seg of rest.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop()
      else if (!isAbs) parts.push('..')
      continue
    }
    parts.push(seg)
  }
  if (uncMatch || partialUncMatch) {
    return parts.length > 0 ? `${prefix}/${parts.join('/')}` : `${prefix}/`
  }
  return prefix + (isAbs ? '/' : '') + parts.join('/')
}

function baseName(path: string, os: PlatformOS = 'mac'): string {
  const parts = os === 'windows' ? path.split(/[/\\]/) : path.split('/')
  return parts.pop() ?? path
}

let cardCounter = 0

export class CardManager {
  /** Late-bound workspace controller (notice actions). */
  controller: {
    noticeReload: (cardId?: string) => Promise<void>
    noticeKeepMine: (cardId?: string) => void
  } | null = null
  readonly cards: CardInstance[] = []
  /** Shelf order, front first — card ids of stashed cards (§5). Stashed
   * cards stay in `cards` (sessions/dirty/recovery keep running) but are
   * not in the stage tree. */
  shelf: string[] = []
  /** Snapshot object URLs per card id (taken at collapse time). */
  readonly snapshots = new Map<string, { url: string; width: number; height: number }>()
  /** Persistent per-card host elements: the card's DOM lives here
   * uninterrupted across stage/shelf moves. */
  private hosts = new Map<CardInstance, HTMLElement>()
  /** Hidden container stashed cards live in (created lazily). */
  private stashHost: HTMLElement | null = null
  /** The stage split tree — null means the empty stage. */
  tree: StageNode | null = null
  focused: CardInstance | null = null
  private markdownFocusHistory: CardInstance[] = []
  private terminalFocusHistory: CardInstance[] = []
  private deps: CardManagerDeps
  private ids = new Map<CardInstance, string>()
  private listeners = new Set<() => void>()
  private cardEventListeners = new Set<() => void>()
  private cardUnsubscribes = new Map<CardInstance, () => void>()
  private suspended = new Map<CardInstance, SuspendedState>()
  private suspendTimers = new Map<CardInstance, ReturnType<typeof setTimeout>>()
  /** Restored 1-based scroll top lines for Markdown cards loaded via
   * `restoreSession()`, cleared once applied on stage, swapped in, snapshotted,
   * or destroyed (Issue #282). */
  private restoredScrollLines = new WeakMap<CardInstance, number>()
  private leaveInProgress = false
  private snapshotDepth = 0

  constructor(deps: CardManagerDeps) {
    this.deps = deps
  }

  initialMode: 'hybrid' | 'source' | 'split' | undefined = undefined

  /** Structural/focus changes only: open, close, collapse, swap, replace,
   * focus, ratio, shelf ops. Per the v0.3 perf rule, Stage/Shelf subscribe
   * here — card content events (dirty/words/title) never reach them. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Card-content events fanned out from individual cards: dirty/title/
   * words/mode/path/structure. For aggregate UI (title strip, native dot,
   * file-tree dots, watcher sync) — never for the stage layout. */
  onCardEvent(listener: () => void): () => void {
    this.cardEventListeners.add(listener)
    return () => this.cardEventListeners.delete(listener)
  }

  get stageTree(): StageNode | null {
    return this.tree
  }

  /** Injected platform bridge (used by sidebar panels & dialogs without importing `@tauri-apps/*`). */
  get platform(): Platform {
    return this.deps.platform
  }

  setSplitRatio(splitId: string, ratio: number): void {
    this.tree = setRatio(this.tree, splitId, ratio)
    this.notify()
  }

  /** Swaps two on-stage cards' split-tree slots in place (Issue #198),
   * preserving live card instances, persistent DOM hosts, split topology, and
   * ratios, and persisting the updated layout via `notify()`. Focus stays on
   * the dragged card (`idA`). Returns `false` if either id is invalid, stashed,
   * or identical. */
  swapStageCards(idA: string, idB: string): boolean {
    if (idA === idB || !this.tree) return false
    const cardA = this.byId(idA)
    const cardB = this.byId(idB)
    if (!cardA || !cardB) return false
    if (this.isStashed(cardA) || this.isStashed(cardB)) return false
    if (!hasLeaf(this.tree, idA) || !hasLeaf(this.tree, idB)) return false
    const nextTree = swapLeaves(this.tree, idA, idB)
    if (nextTree === this.tree) return false
    this.tree = nextTree
    this.recordFocused(cardA)
    this.notify()
    this.remeasureStageCards([cardA, cardB])
    return true
  }

  /** Docks an on-stage card into a swap slot, a 50/50 split on one side of a
   * target card, or a full-span root edge split (Issue #290). Reuses persistent
   * DOM hosts so editor state, scroll offsets, live terminal/SSH PTYs, and
   * reader views stay alive across layout changes. */
  dockStageCard(sourceCardId: string, target: StageDockTarget): boolean {
    if (target.kind === 'swap') {
      return this.swapStageCards(sourceCardId, target.targetCardId)
    }
    if (!this.tree) return false
    const sourceCard = this.byId(sourceCardId)
    if (!sourceCard || this.isStashed(sourceCard) || !hasLeaf(this.tree, sourceCardId)) {
      return false
    }
    let nextTree: StageNode | null
    if (target.kind === 'split') {
      if (target.targetCardId === sourceCardId) return false
      const targetCard = this.byId(target.targetCardId)
      if (!targetCard || this.isStashed(targetCard) || !hasLeaf(this.tree, target.targetCardId)) {
        return false
      }
      nextTree = moveLeafToSplit(this.tree, sourceCardId, target.targetCardId, target.side)
    } else {
      nextTree = moveLeafToRootEdge(this.tree, sourceCardId, target.side)
    }
    if (!nextTree || nextTree === this.tree) return false
    this.tree = nextTree
    this.recordFocused(sourceCard)
    sourceCard.focus()
    this.notify()
    const stageCards = leaves(this.tree)
      .map((id) => this.byId(id))
      .filter((c): c is CardInstance => c !== null)
    this.remeasureStageCards(stageCards)
    return true
  }

  private remeasureStageCards(cards: CardInstance[]): void {
    const remeasure = () => {
      for (const c of cards) {
        if (isMarkdownCard(c)) {
          c.view?.requestMeasure?.()
          c.previewView?.requestMeasure?.()
        }
      }
    }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(remeasure)
    } else {
      remeasure()
    }
  }

  private notify(): void {
    const __t0 = performance.now()
    stats.notifyCount++
    for (const l of Array.from(this.listeners)) l()
    stats.notifyMs += performance.now() - __t0
  }

  cardId(card: CardInstance): string {
    return this.ids.get(card) ?? 'unknown'
  }

  byId(id: string): CardInstance | null {
    for (const [card, cid] of this.ids) if (cid === id) return card
    return null
  }

  /** True when any card is dirty — drives the native window edited dot. */
  anyDirty(): boolean {
    return this.cards.some((c) => c.dirty())
  }

  private recordFocused(card: CardInstance | null): void {
    this.focused = card
    if (card && isMarkdownCard(card)) {
      const idx = this.markdownFocusHistory.indexOf(card)
      if (idx >= 0) this.markdownFocusHistory.splice(idx, 1)
      this.markdownFocusHistory.unshift(card)
    }
    if (card && card.kind === 'terminal') {
      const idx = this.terminalFocusHistory.indexOf(card)
      if (idx >= 0) this.terminalFocusHistory.splice(idx, 1)
      this.terminalFocusHistory.unshift(card)
    }
  }

  /** Most recently focused Markdown card that is still open, or null. */
  get lastMarkdownCard(): CardInstance | null {
    while (
      this.markdownFocusHistory.length > 0 &&
      !this.cards.includes(this.markdownFocusHistory[0])
    ) {
      this.markdownFocusHistory.shift()
    }
    return this.markdownFocusHistory[0] ?? null
  }

  /**
   * Shell service (ADR 0004 §2.3, ADR 0009 §2.5): inserts `text` at the cursor
   * of the most recently focused Markdown card as a single undoable edit,
   * restoring it from the shelf if stashed, and focuses that card.
   */
  insertIntoLastMarkdownCard(text: string, opts?: { asBlock?: boolean }): boolean {
    const target = this.lastMarkdownCard
    if (!target || !isMarkdownCard(target)) return false
    if (this.isStashed(target)) {
      const id = this.cardId(target)
      target.insertTextAtCursor(text, opts)
      void this.swapIn(id)
      return true
    }
    target.insertTextAtCursor(text, opts)
    this.focusCard(target)
    target.focus()
    return true
  }

  private resolveDefaultTerminalCwd(): string | undefined {
    return resolveTerminalCwd({
      focusedCardPath: this.focused?.path() ?? this.lastMarkdownCard?.path() ?? null,
      workspaceRoot: getUi().workspaceRoot,
      os: this.deps.platform.os,
    })
  }

  private findActiveRunningTerminal(opts?: {
    localOnly?: boolean
  }): TerminalControllableCard | null {
    const localOnly = opts?.localOnly === true
    const matches = (c: CardInstance): c is TerminalControllableCard =>
      isTerminalControllable(c) && !c.isExited() && (!localOnly || c.sessionKind?.() !== 'ssh')
    this.terminalFocusHistory = this.terminalFocusHistory.filter((c) => this.cards.includes(c))
    for (const c of this.terminalFocusHistory) {
      if (matches(c)) return c
    }
    for (const c of this.cards) {
      if (matches(c)) return c
    }
    return null
  }

  /**
   * Shell service (ADR 0004 §2.3, ADR 0010 §2.4 4A, ADR 0018 §2.3 3A, Issues #164 & #196):
   * Sends Markdown code to the most recently active running terminal
   * (restoring from shelf or spawning a new local terminal if none is running).
   * - Never auto-executes (`\r` / `\n` is never appended).
   * - Multi-line blocks confirm via `ConfirmDialog` and paste via sanitized
   *   Bracketed Paste (`\x1b[200~...\x1b[201~`).
   * - When the target is a remote SSH session (`sessionKind() === 'ssh'`),
   *   single-line status notices explicitly name the remote host and multi-line
   *   confirmation renders a prominent remote SSH warning banner (`tone: 'danger'`).
   */
  async sendToTerminal(
    code: string,
    opts?: { confirmDialog?: (dialogOpts: ConfirmDialogOptions) => Promise<boolean> },
  ): Promise<boolean> {
    const plan = prepareTerminalSend(code)
    if (plan.kind === 'empty') {
      this.deps.notify('info', t('terminal.sendEmpty'))
      return false
    }

    let target = this.findActiveRunningTerminal()
    const isSshTarget = target?.sessionKind?.() === 'ssh'
    const sshTargetLabel = isSshTarget
      ? target?.sshTargetLabel?.() || target?.title() || 'SSH'
      : null

    if (plan.kind === 'multi') {
      const preview =
        plan.truncatedLines > 0
          ? `${plan.previewLines.join('\n')}\n${t('terminal.sendMoreLines', { count: plan.truncatedLines })}`
          : plan.previewLines.join('\n')
      const confirmFn = opts?.confirmDialog ?? openConfirmDialog
      const confirmed = await confirmFn(
        isSshTarget && sshTargetLabel
          ? {
              title: t('terminal.sendMultiSshTitle', { target: sshTargetLabel }),
              warningBanner: t('terminal.sendMultiSshBanner', { target: sshTargetLabel }),
              message: t('terminal.sendMultiSshMessage', {
                lines: plan.lineCount,
                target: sshTargetLabel,
              }),
              codePreview: preview,
              confirmLabel: t('terminal.sendMultiSshConfirm'),
              cancelLabel: t('dialog.cancel'),
              tone: 'danger',
            }
          : {
              title: t('terminal.sendMultiTitle'),
              message: t('terminal.sendMultiMessage', { lines: plan.lineCount }),
              codePreview: preview,
              confirmLabel: t('terminal.sendMultiConfirm'),
              cancelLabel: t('dialog.cancel'),
              tone: 'default',
            },
      )
      if (!confirmed) return false

      // Re-verify the confirmed target after awaiting user confirmation:
      // - A disconnected SSH session never silently redirects to another host.
      // - A local-confirmed paste whose local terminal exited never silently
      //   escalates to a running remote SSH session (only falls back to another
      //   running local terminal, or spawns a fresh local terminal).
      if (isSshTarget) {
        if (!target || target.isExited() || !this.cards.includes(target)) {
          this.deps.notify(
            'warning',
            t('terminal.sendSshDisconnected', { target: sshTargetLabel ?? 'SSH' }),
          )
          return false
        }
      } else if (target && (target.isExited() || !this.cards.includes(target))) {
        target = this.findActiveRunningTerminal({ localOnly: true })
      }
    }

    if (!target) {
      const created = await this.openKind('terminal', {
        path: null,
        cwd: this.resolveDefaultTerminalCwd(),
      })
      if (!isTerminalControllable(created)) return false
      target = created
    } else if (this.isStashed(target)) {
      await this.swapIn(this.cardId(target))
    } else {
      this.focusCard(target)
    }

    const ok = await target.sendInput(plan.payload)
    if (ok) {
      if (target.sessionKind?.() === 'ssh') {
        const remoteLabel = target.sshTargetLabel?.() || target.title() || 'SSH'
        this.deps.notify('warning', t('terminal.sentToSshSession', { target: remoteLabel }))
      } else {
        this.deps.notify('info', t('terminal.sentToSession', { title: target.title() }))
      }
    }
    return ok
  }

  /**
   * Opens a resolved local document link (`.md`, `.pdf`, or `.epub`) after
   * verifying path authorization through the platform, and optionally jumps to
   * a PDF page or EPUB chapter / CFI location.
   */
  async openLink(target: {
    path: string
    line?: number
    flash?: boolean
    page?: number
    spineIndex?: number
    cfi?: string
    heading?: string
  }): Promise<void> {
    const normalized = normalizePath(target.path, this.deps.platform.os)
    let granted = false
    try {
      granted = await this.deps.platform.isPathGranted(normalized)
    } catch {
      granted = false
    }
    if (!granted) {
      this.deps.notify('error', t('error.linkUnauthorized', { path: normalized }))
      return
    }
    const card = await this.open(normalized)
    if (
      card &&
      (target.line !== undefined ||
        target.page !== undefined ||
        target.spineIndex !== undefined ||
        target.cfi !== undefined ||
        target.heading !== undefined)
    ) {
      card.locate?.({
        ...(target.line !== undefined ? { line: target.line } : {}),
        ...(target.flash !== undefined ? { flash: target.flash } : {}),
        ...(target.page !== undefined ? { page: target.page } : {}),
        ...(target.spineIndex !== undefined ? { spineIndex: target.spineIndex } : {}),
        ...(target.cfi !== undefined ? { cfi: target.cfi } : {}),
        ...(target.heading !== undefined ? { heading: target.heading, flash: true } : {}),
      })
    }
  }

  /**
   * Confirms with the user via ConfirmDialog before creating a missing Markdown
   * target from a dangling `[[...]]` Wikilink (ADR 0017 §2.1 Decision 1A).
   * Verifies path authorization before prompting or writing; Cancel performs
   * zero disk writes.
   */
  async createAndOpenLink(
    target: {
      path: string
      displayName: string
      initialTitle: string
      heading?: string
    },
    opts?: { confirmDialog?: (dialogOpts: ConfirmDialogOptions) => Promise<boolean> },
  ): Promise<boolean> {
    const normalized = normalizePath(target.path, this.deps.platform.os)
    let granted = false
    try {
      granted = await this.deps.platform.isPathGranted(normalized)
    } catch {
      granted = false
    }
    if (!granted) {
      this.deps.notify('warning', t('error.wikilinkNoWorkspace'))
      return false
    }
    const confirmFn = opts?.confirmDialog ?? openConfirmDialog
    const ok = await confirmFn({
      title: t('wikilink.createTitle'),
      message: t('wikilink.createMessage', { file: target.displayName }),
      confirmLabel: t('wikilink.createConfirm'),
      cancelLabel: t('dialog.cancel'),
      tone: 'default',
    })
    if (!ok) return false
    try {
      await this.deps.platform.writeTextFile(normalized, `# ${target.initialTitle}\n\n`)
    } catch (e) {
      this.deps.notify(
        'error',
        t('error.wikilinkCreateFailed', { error: e instanceof Error ? e.message : String(e) }),
      )
      return false
    }
    scheduleWorkspaceFilesRefresh()
    const card = await this.open(normalized)
    if (card && target.heading) {
      card.locate?.({ heading: target.heading, flash: true })
    }
    return card !== null
  }

  private ctx(cardRef?: { current: CardInstance | null }): CardContext {
    return {
      platform: this.deps.platform,
      notify: this.deps.notify,
      lastMarkdownCardPath: () => {
        const md = this.lastMarkdownCard
        return md ? md.path() : undefined
      },
      insertIntoLastMarkdownCard: (text, opts) => this.insertIntoLastMarkdownCard(text, opts),
      openUntitledMarkdown: async (text) => {
        await this.openUntitled(text)
      },
      sendToTerminal: (code) => this.sendToTerminal(code),
      openLink: (target) => this.openLink(target),
      createAndOpenLink: (target) => this.createAndOpenLink(target),
      requestClose: () => (cardRef?.current ? this.close(cardRef.current) : Promise.resolve(false)),
      openDailyNote: async (dateKey) => {
        await this.openDailyNote(dateKey)
      },
      openFileAtLine: async (path, line) => {
        await this.openFileAtLine(path, line)
      },
      toggleTask: (task) =>
        toggleTaskSafely(task, {
          manager: this,
          platform: this.deps.platform,
          notify: this.deps.notify,
        }),
    }
  }

  /** Opens or creates the daily note for `dateKey` (defaults to today, ADR 0017 §2.4). */
  async openDailyNote(dateKey: string = todayDateKey()): Promise<CardInstance | null> {
    return openOrCreateDailyNote(dateKey, {
      workspaceRoot: getUi().workspaceRoot,
      platform: this.deps.platform,
      manager: this,
      notify: this.deps.notify,
    })
  }

  /** Opens or focuses the singleton `calendar` tool card, optionally selecting `dateKey`. */
  async openCalendar(dateKey?: string): Promise<CardInstance | null> {
    const card = await this.openKind('calendar', dateKey ? { initialDate: dateKey } : {})
    if (card && dateKey) {
      card.locate?.({ date: dateKey })
    }
    return card
  }

  /** Opens a granted local file and highlights/flashes the 1-based target line (Issue #341). */
  async openFileAtLine(path: string, line: number): Promise<CardInstance | null> {
    const normalized = normalizePath(path, this.deps.platform.os)
    let granted = false
    try {
      granted = await this.deps.platform.isPathGranted(normalized)
    } catch {
      granted = false
    }
    if (!granted) {
      this.deps.notify('error', t('error.linkUnauthorized', { path: normalized }))
      return null
    }
    const card = await this.open(normalized)
    if (card) {
      const safeLine = Number.isFinite(line) && line >= 1 ? Math.floor(line) : 1
      card.locate?.({ line: safeLine, flash: true })
    }
    return card
  }

  private watch(card: CardInstance): void {
    const unsub = card.onChange((e: CardEvent) => {
      if (e.type === 'conflict' && isMarkdownCard(card)) {
        const id = this.cardId(card)
        const state = card.externalConflictState()
        if (state === 'changed' || state === 'deleted') setCardNotice(id, state)
        else clearCardNotice(id)
      }
      // Card-content events go to the narrow channel only — the stage
      // layout must not re-render for a dirty flip or word count.
      for (const l of Array.from(this.cardEventListeners)) l()
    })
    this.cardUnsubscribes.set(card, unsub)
  }

  private async createCardFromKind(
    kindDef: CardKindDefinition,
    input: CardInput,
  ): Promise<CardInstance> {
    const cardRef: { current: CardInstance | null } = { current: null }
    const card = await kindDef.create(this.ctx(cardRef), {
      ...input,
      initialMode: input.initialMode ?? this.initialMode ?? this.deps.initialMode,
    })
    cardRef.current = card
    this.cards.push(card)
    this.ids.set(card, `card-${++cardCounter}`)
    this.watch(card)
    // Persistent host: the stage leaf or the hidden stash container adopts
    // this host; it is never rebuilt, so card DOM/state survive stage<->shelf
    // moves. Each card owns everything inside its host.
    const host = document.createElement('div')
    host.className = 'wb-cardhost'
    card.mount(host)
    this.hosts.set(card, host)
    return card
  }

  /** The card's persistent host element (stage leaves and the stash
   * container adopt it). */
  hostFor(card: CardInstance): HTMLElement | undefined {
    return this.hosts.get(card)
  }

  /** Hidden host container for stashed cards. Created on first use inside
   * the provided parent (the stage root). */
  ensureStashHost(parent: HTMLElement): HTMLElement {
    if (!this.stashHost) {
      const el = document.createElement('div')
      el.className = 'wb-stashhost'
      this.stashHost = el
    }
    if (this.stashHost.parentElement !== parent) parent.appendChild(this.stashHost)
    return this.stashHost
  }

  /** Moves a stashed card's host into the hidden container. */
  parkHost(card: CardInstance, stageRoot: HTMLElement | null): void {
    const host = this.hosts.get(card)
    if (!host) return
    const stash = stageRoot ? this.ensureStashHost(stageRoot) : this.stashHost
    if (stash && host.parentElement !== stash) stash.appendChild(host)
  }

  isStashed(card: CardInstance): boolean {
    return this.shelf.includes(this.cardId(card))
  }

  isSuspended(card: CardInstance): boolean {
    return this.suspended.has(card)
  }

  /** Restored 1-based scroll top line recorded by `restoreSession()` for a
   * Markdown card that has not yet mounted onto the stage (Issue #282). */
  restoredScrollTopLine(card: CardInstance): number | null {
    return this.restoredScrollLines.get(card) ?? null
  }

  private clearSuspendTimer(card: CardInstance): void {
    const timer = this.suspendTimers.get(card)
    if (timer) {
      clearTimeout(timer)
      this.suspendTimers.delete(card)
    }
  }

  /** Hibernates a stashed suspendable card (ADR 0004 §2.4): saves its state,
   * releases engine resources, and unmounts its DOM. */
  suspendCard(card: CardInstance): boolean {
    if (!this.isStashed(card) || this.suspended.has(card) || !card.suspend) return false
    this.clearSuspendTimer(card)
    const state = card.suspend()
    this.suspended.set(card, state)
    card.unmount()
    return true
  }

  private scheduleSuspendIfEligible(card: CardInstance): void {
    if (!card.suspend || this.suspended.has(card)) return
    this.clearSuspendTimer(card)
    const delay = this.deps.suspendDelayMs ?? DEFAULT_SUSPEND_DELAY_MS
    const timer = setTimeout(() => {
      this.suspendTimers.delete(card)
      this.suspendCard(card)
    }, delay)
    this.suspendTimers.set(card, timer)

    // Cap live suspendable cards in the shelf: hibernate oldest beyond the cap.
    const cap = this.deps.maxUnsuspendedShelfCards ?? DEFAULT_MAX_UNSUSPENDED_SHELF_CARDS
    const liveStashed: CardInstance[] = []
    for (const id of this.shelf) {
      const c = this.byId(id)
      if (c && c.suspend && !this.suspended.has(c)) liveStashed.push(c)
    }
    while (liveStashed.length > cap) {
      const oldest = liveStashed.pop()
      if (oldest) this.suspendCard(oldest)
    }
  }

  private scheduleRestoredShelfCards(): void {
    for (const id of this.shelf) {
      const card = this.byId(id)
      if (!card || !card.suspend || this.suspended.has(card) || this.suspendTimers.has(card)) {
        continue
      }
      this.scheduleSuspendIfEligible(card)
    }
  }

  private resumeIfSuspended(card: CardInstance): void {
    this.clearSuspendTimer(card)
    if (!this.suspended.has(card)) return
    const state = this.suspended.get(card)
    this.suspended.delete(card)
    const host = this.hosts.get(card)
    if (host) card.mount(host)
    card.resume?.(state)
  }

  /** Direction for splitting at the focused card, per §4.3. */
  private splitDirection(): SplitDir {
    const card = this.focused
    if (!card) return 'row'
    // Measure the card frame, not the content column inside it (the column
    // may be capped in width and would almost always choose top/bottom).
    const frame = this.hosts.get(card)?.closest<HTMLElement>('.wb-card') ?? null
    const size = this.deps.measureCard
      ? this.deps.measureCard(card)
      : frame
        ? { width: frame.clientWidth, height: frame.clientHeight }
        : null
    if (!size || size.width === 0 || size.height === 0) return 'row'
    return chooseDirection(size.width, size.height)
  }

  /** Focuses a card (click, dedupe-open, neighbor handover). */
  focusCard(card: CardInstance): void {
    if (this.focused === card) return
    this.recordFocused(card)
    card.focus()
    this.notify()
  }

  /** Places a new card on stage: split with the focused card, or the whole
   * empty stage. */
  private placeNewCard(card: CardInstance): void {
    const id = this.cardId(card)
    if (!this.tree || !this.focused) {
      this.tree = insertSplit(null, '', id, 'row')
    } else {
      this.tree = insertSplit(this.tree, this.cardId(this.focused), id, this.splitDirection())
    }
    this.recordFocused(card)
    this.notify()
    card.focus()
  }

  /**
   * Opens a file. Dedupe: a file that already has a card just focuses it.
   * mode 'split' (default): new card splits with the focused card.
   * mode 'replace': the new card takes the focused card's stage position;
   * the replaced card moves to the shelf keeping its state.
   */
  async open(
    path: string,
    opts: { mode?: 'split' | 'replace' } = {},
  ): Promise<CardInstance | null> {
    const mode = opts.mode ?? 'split'
    const os = this.deps.platform.os
    let canonical = normalizePath(path, os)
    try {
      canonical = await this.deps.platform.canonicalizePath(canonical)
    } catch {
      // best effort
    }
    canonical = normalizePath(canonical, os)
    const kind = await loadModuleForPath(canonical)
    if (!kind) {
      this.deps.notify('error', t('error.noCardKind', { file: baseName(canonical, os) }))
      return null
    }
    for (const c of this.cards) {
      const existingPath = c.path()
      if (existingPath && normalizePath(existingPath, os) === canonical) {
        if (this.isStashed(c)) {
          // §4.1: opening a file whose card is in the shelf swaps it in.
          await this.swapIn(this.cardId(c))
          return c
        }
        this.focusCard(c)
        return c
      }
    }
    const t0 = performance.now()
    let card: CardInstance
    try {
      card = await this.createCardFromKind(kind, { path: canonical })
    } catch (e) {
      this.deps.notify(
        'error',
        t('error.open', { error: e instanceof Error ? e.message : String(e) }),
      )
      return null
    }
    if (mode === 'replace' && this.focused && this.tree) {
      const old = this.focused
      const oldId = this.cardId(old)
      this.tree = replaceLeaf(this.tree, oldId, this.cardId(card))
      // §4.2: the replaced card goes to the shelf front, keeping its state.
      await this.stashCard(old)
      this.recordFocused(card)
      this.notify()
      card.focus()
    } else {
      this.placeNewCard(card)
    }
    if (this.deps.onOpened) {
      await nextPaint()
      const bytes = isMarkdownCard(card) ? card.lastLoadedBytes : 0
      this.deps.onOpened(canonical, bytes, Math.round(performance.now() - t0))
    }
    return card
  }

  /** Untitled document — split semantics like opening a file. */
  async openUntitled(text = '', opts: { prompt?: boolean } = {}): Promise<CardInstance | null> {
    if (opts.prompt && this.focused) {
      // New document doesn't replace anything, but if there is no focused
      // card interaction at all there is also nothing to prompt about —
      // prompt is a no-op safeguard kept for the single-card era callers.
    }
    const kind = await loadModuleForKind('markdown')
    if (!kind) return null
    const card = await this.createCardFromKind(kind, { path: null, text })
    this.placeNewCard(card)
    return card
  }

  /** Opens a non-file-backed card by registered kind (e.g. `'terminal'`),
   * lazily loading its module on first use and placing it on stage.
   * Supports `'split'` (default) or `'replace'` (swaps with focused card,
   * moving the replaced card to the shelf). */
  async openKind(
    kindName: string,
    input: Omit<CardInput, 'path'> & { path?: string | null } = {},
    opts: { mode?: 'split' | 'replace' } = {},
  ): Promise<CardInstance | null> {
    const kind = await loadModuleForKind(kindName)
    if (!kind) return null
    if (kind.singleton) {
      const existing = this.cards.find((c) => c.kind === kind.kind)
      if (existing) {
        if (this.isStashed(existing)) {
          await this.swapIn(this.cardId(existing))
        } else {
          this.focusCard(existing)
          existing.focus()
        }
        if (input.initialDate) existing.locate?.({ date: input.initialDate })
        return existing
      }
    }
    const card = await this.createCardFromKind(kind, { path: null, ...input })
    if (opts.mode === 'replace' && this.focused && this.tree) {
      const old = this.focused
      const oldId = this.cardId(old)
      this.tree = replaceLeaf(this.tree, oldId, this.cardId(card))
      await this.stashCard(old)
      this.recordFocused(card)
      this.notify()
      card.focus()
    } else {
      this.placeNewCard(card)
    }
    return card
  }

  /** Collapse (§4.2): snapshot the card, move it to the shelf front, focus
   * the neighbor. Snapshot failure never blocks collapsing. */
  async collapse(card: CardInstance): Promise<void> {
    if (this.isStashed(card)) return
    const id = this.cardId(card)
    // Snapshot first — best effort, before the host leaves the stage.
    await this.captureSnapshot(card)
    const neighborId = neighborOf(this.tree, id)
    this.tree = removeLeaf(this.tree, id)
    this.shelf = shelfModel.collapse(this.shelf, id)
    const host = this.hosts.get(card)
    if (host) {
      // Park in the hidden stash host; it keeps layout/rendering state.
      const stageRoot = document.querySelector('.wb-stage-inner')
      this.parkHost(card, stageRoot instanceof HTMLElement ? stageRoot : null)
    }
    this.scheduleSuspendIfEligible(card)
    if (this.focused === card) {
      const next = neighborId ? this.byId(neighborId) : null
      this.recordFocused(next ?? null)
      next?.focus()
    }
    this.notify()
    this.onShelfPeek?.()
  }

  /** Optional hook the shelf UI sets to trigger the 1.4s peek. */
  onShelfPeek: (() => void) | null = null

  /** Stash without tree removal — used by replace, where the leaf was
   * already replaced by the new card. */
  private async stashCard(card: CardInstance): Promise<void> {
    await this.captureSnapshot(card)
    this.shelf = shelfModel.collapse(this.shelf, this.cardId(card))
    const stageRoot = document.querySelector('.wb-stage-inner')
    this.parkHost(card, stageRoot instanceof HTMLElement ? stageRoot : null)
    this.scheduleSuspendIfEligible(card)
    this.onShelfPeek?.()
  }

  /** Hides floating overlays (shelf, hover preview, edge bar, toast, swap
   * layers) via `html.wb-snapshotting` and waits for WebKit to commit a clean
   * frame before `WKWebView.takeSnapshotWithConfiguration` captures the card
   * rect (Issue #79). Reference-counted for overlapping captures. */
  private async withOverlaysHiddenForSnapshot<T>(fn: () => Promise<T>): Promise<T> {
    const root = typeof document !== 'undefined' ? document.documentElement : null
    if (root && this.snapshotDepth === 0) {
      root.classList.add('wb-snapshotting')
    }
    this.snapshotDepth++
    try {
      if (typeof requestAnimationFrame === 'function') {
        await nextPaint()
        await nextPaint()
      }
      return await fn()
    } finally {
      this.snapshotDepth--
      if (root && this.snapshotDepth === 0) {
        root.classList.remove('wb-snapshotting')
      }
    }
  }

  /** Captures the card's current frame as a PNG object URL (§5.3: static,
   * at the card's actual size). Prefers the card's own `snapshot()` (ADR 0004
   * §2.9, e.g. PDF canvas) before falling back to Rust webview capture. */
  async captureSnapshot(card: CardInstance): Promise<void> {
    const id = this.cardId(card)
    if (typeof card.snapshot === 'function') {
      try {
        const bitmap = await card.snapshot()
        if (bitmap) {
          try {
            const blob = await bitmapToPngBlob(bitmap)
            if (blob) {
              const old = this.snapshots.get(id)
              if (old) URL.revokeObjectURL(old.url)
              const url = URL.createObjectURL(blob)
              this.snapshots.set(id, {
                url,
                width: Math.round(bitmap.width),
                height: Math.round(bitmap.height),
              })
              this.restoredScrollLines.delete(card)
              return
            }
          } finally {
            bitmap.close?.()
          }
        }
      } catch (e) {
        console.warn('[shelf] card.snapshot() failed, falling back to webview capture', e)
      }
    }
    try {
      const host = this.hosts.get(card)
      const frame = host?.closest('[data-card-id]') as HTMLElement | null
      const rect = (frame ?? host)?.getBoundingClientRect()
      const stage = document.querySelector('.wb-stage-inner')?.getBoundingClientRect()
      if (!rect || !stage || rect.width < 2 || rect.height < 2) throw new Error('no rect')
      // snapshot_rect is webview-relative; hide floating shelf/preview/toast
      // chrome for two paint frames so WKWebView captures only card content.
      const bytes = await this.withOverlaysHiddenForSnapshot(() =>
        this.deps.platform.snapshotRect(rect.left, rect.top, rect.width, rect.height),
      )
      if (!bytes || bytes.byteLength < 8) throw new Error('empty snapshot')
      const old = this.snapshots.get(id)
      if (old) URL.revokeObjectURL(old.url)
      // Copy exact bytes: the IPC Uint8Array may be a view over a larger
      // shared buffer — `.buffer` would corrupt the PNG with extra bytes.
      const exact = bytes.slice()
      const url = URL.createObjectURL(
        new Blob([exact.buffer as ArrayBuffer], { type: 'image/png' }),
      )
      this.snapshots.set(id, {
        url,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      })
      this.restoredScrollLines.delete(card)
    } catch (e) {
      console.warn('[shelf] snapshot failed, falling back to icon tile', e)
      const old = this.snapshots.get(id)
      if (old) {
        URL.revokeObjectURL(old.url)
        this.snapshots.delete(id)
      }
    }
  }

  /** Swap (§4.2): the shelf card takes the focused card's stage position;
   * the swapped-out card takes the thumbnail's slot — shelf order stable. */
  async swapIn(shelfCardId: string, opts: { skipOutgoingSnapshot?: boolean } = {}): Promise<void> {
    const card = this.byId(shelfCardId)
    if (!card || !this.shelf.includes(shelfCardId)) return
    this.resumeIfSuspended(card)
    const restoredLine = this.restoredScrollLines.get(card) ?? null
    this.restoredScrollLines.delete(card)
    const applyRestoredScroll = () => {
      if (!isMarkdownCard(card)) return
      card.view.requestMeasure()
      if (restoredLine !== null && restoredLine > 1) {
        const doc = card.view.state.doc
        const line = doc.line(Math.min(Math.max(1, restoredLine), doc.lines))
        void import('@codemirror/view').then(({ EditorView }) => {
          card.view.dispatch({
            effects: EditorView.scrollIntoView(line.from, { y: 'start' }),
          })
        })
      }
    }
    const current = this.focused
    if (!current || !this.tree) {
      // Empty stage: just place it.
      this.shelf = shelfModel.remove(this.shelf, shelfCardId)
      this.placeNewCard(card)
      if (isMarkdownCard(card)) {
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(applyRestoredScroll)
        } else {
          applyRestoredScroll()
        }
      }
      return
    }
    const currentId = this.cardId(current)
    // Snapshot the outgoing card first for the shelf thumbnail (unless the
    // caller — e.g. Shelf.doSwap — already captured it cleanly pre-animation).
    if (!opts.skipOutgoingSnapshot) {
      await this.captureSnapshot(current)
    }
    this.tree = replaceLeaf(this.tree, currentId, shelfCardId)
    this.shelf = shelfModel.swap(this.shelf, shelfCardId, currentId)
    const stageRoot = document.querySelector('.wb-stage-inner')
    this.parkHost(current, stageRoot instanceof HTMLElement ? stageRoot : null)
    this.scheduleSuspendIfEligible(current)
    this.recordFocused(card)
    this.notify()
    // The host is re-adopted by the stage leaf on the next React render;
    // requestMeasure once it is visible again.
    if (isMarkdownCard(card)) {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(applyRestoredScroll)
      } else {
        applyRestoredScroll()
      }
    }
    card.focus()
  }

  /** Closes a shelf card with the same per-card prompt (§4.2). */
  async closeShelfCard(cardId: string): Promise<boolean> {
    const card = this.byId(cardId)
    if (!card) return false
    return this.close(card)
  }

  /** Reorders a stashed card inside the shelf (Issue #326).
   * Notifies subscribers (UI + debounced session persistence) only when the
   * shelf order actually changes. */
  reorderShelf(fromIdx: number, toIdx: number): boolean {
    const next = shelfModel.reorder(this.shelf, fromIdx, toIdx)
    if (next === this.shelf) return false
    this.shelf = next
    this.notify()
    return true
  }

  /** Save/Don't Save/Cancel for one card. */
  async promptIfDirty(card: CardInstance): Promise<boolean> {
    const dirty = isMarkdownCard(card) ? card.dirtyExact() : card.dirty()
    if (!dirty) return true
    const choice = await this.deps.platform.confirmUnsaved({
      message: t('dialog.unsaved.message', { file: card.title() }),
      save: t('dialog.unsaved.save'),
      dontSave: t('dialog.unsaved.dontSave'),
      cancel: t('dialog.unsaved.cancel'),
    })
    let action: LeaveAction = decideLeave(dirty, choice, null)
    if (action === 'save-then-leave') {
      const saved = card.save ? await card.save() : false
      // A successful write covers its snapshot, not edits made while it was pending.
      if (saved && isMarkdownCard(card) && this.keepNewerDraft(card)) return false
      action = decideLeave(dirty, choice, saved)
    }
    return action === 'leave'
  }

  private keepNewerDraft(card: CardInstance, approvedDoc?: Text): boolean {
    if (isMarkdownCard(card)) {
      if (card.view.state.doc === approvedDoc || !card.dirtyExact()) return false
      card.flushRecoveryNow()
    } else if (!card.dirty()) {
      return false
    }
    this.deps.notify('warning', t('dialog.unsaved.newerEdits', { file: card.title() }))
    return true
  }

  /** Removes the card from the stage + shelf + list and disposes it
   * (no prompt). */
  private destroyCard(card: CardInstance): void {
    animateCardClose(this.cardId(card))
    const id = this.cardId(card)
    clearCardNotice(id)
    const idx = this.cards.indexOf(card)
    if (idx >= 0) this.cards.splice(idx, 1)
    const hIdx = this.markdownFocusHistory.indexOf(card)
    if (hIdx >= 0) this.markdownFocusHistory.splice(hIdx, 1)
    const neighborId = neighborOf(this.tree, id)
    this.tree = removeLeaf(this.tree, id)
    this.shelf = shelfModel.remove(this.shelf, id)
    const snap = this.snapshots.get(id)
    if (snap) {
      URL.revokeObjectURL(snap.url)
      this.snapshots.delete(id)
    }
    this.clearSuspendTimer(card)
    this.suspended.delete(card)
    this.restoredScrollLines.delete(card)
    card.unmount()
    const host = this.hosts.get(card)
    if (host) {
      host.remove()
      this.hosts.delete(card)
    }
    this.cardUnsubscribes.get(card)?.()
    this.cardUnsubscribes.delete(card)
    const wasFocused = this.focused === card
    if (wasFocused) {
      const next = neighborId ? this.byId(neighborId) : null
      this.recordFocused(next ?? null)
      next?.focus()
    }
    card.dispose()
    this.notify()
  }

  /** Closes one card with the per-card save / active-session decision. */
  async close(card: CardInstance): Promise<boolean> {
    const proceed = await this.promptIfDirty(card)
    if (!proceed) return false
    if (card.confirmClose) {
      const confirmed = await card.confirmClose()
      if (!confirmed) return false
    }
    try {
      await card.flush?.()
    } catch {
      /* flush errors must not block closing the card */
    }
    if (!this.cards.includes(card)) return true
    this.destroyCard(card)
    return true
  }

  /** Returns all open cards (stage + shelf) whose backing path equals
   * `targetPath` or lies inside `targetPath` when `isDir` is true. */
  findCardsAffectedByPath(targetPath: string, isDir: boolean): CardInstance[] {
    const os = this.deps.platform.os
    return this.cards.filter((c) => {
      const p = c.path()
      return p !== null && isPathAffectedByTarget(p, targetPath, isDir, os)
    })
  }

  /** Updates open cards after an in-app file or folder rename (Issue #316).
   * Editable cards rebind in place preserving editor/undo/dirty state; cards
   * without `rebindPath` (e.g. PDF/EPUB readers) are cleanly reopened. */
  async rebindCardsForRename(oldPath: string, newPath: string, isDir: boolean): Promise<void> {
    const os = this.deps.platform.os
    let changed = false
    for (const card of [...this.cards]) {
      const curPath = card.path()
      if (!curPath) continue
      const nextPath = remapPathAfterRename(curPath, oldPath, newPath, isDir, os)
      if (!nextPath) continue
      changed = true
      if (typeof card.rebindPath === 'function') {
        card.rebindPath(nextPath)
      } else {
        const wasStashed = this.isStashed(card)
        this.destroyCard(card)
        if (!wasStashed) {
          await this.open(nextPath, { mode: 'split' })
        }
      }
    }
    if (changed) this.notify()
  }

  /** Closes all open cards backed by a trashed file or folder without
   * double-prompting (caller has already confirmed trash & dirty state). */
  closeCardsForTrashedPath(targetPath: string, isDir: boolean): void {
    const affected = this.findCardsAffectedByPath(targetPath, isDir)
    for (const card of affected) {
      if (this.cards.includes(card)) {
        this.destroyCard(card)
      }
    }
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

  private async prepareCardsForLeave(): Promise<boolean> {
    const approved = new Map<CardInstance, Text>()
    const approvedDirty = new Set<CardInstance>()
    for (const card of [...this.cards]) {
      if (!(await this.promptIfDirty(card))) return false
      if (card.confirmClose && !(await card.confirmClose())) return false
      if (isMarkdownCard(card)) approved.set(card, card.view.state.doc)
      else if (card.dirty()) approvedDirty.add(card)
    }
    for (const card of this.cards) {
      if (!isMarkdownCard(card)) await card.flush?.()
    }
    // Wait for every save's recovery queue before ending ANY session. A later
    // prompt, flush or snapshot deletion can all outlive the approved revision.
    const markdown = this.cards.filter(isMarkdownCard)
    await Promise.all(markdown.map((card) => card.pendingRecovery()))
    const hasNewerDraft = () =>
      this.cards.some(
        (card) => !approvedDirty.has(card) && this.keepNewerDraft(card, approved.get(card)),
      )
    if (hasNewerDraft()) return false

    const sessions = markdown.filter((card) => card.currentRecoverySessionId() !== null)
    await Promise.all(sessions.map((card) => card.recEndSessionForLeave()))
    if (hasNewerDraft()) {
      // Session cleanup itself is async. Restore protection for every remaining
      // card whose session we retired, including previously approved discards.
      for (const card of sessions) card.resumeRecoveryAfterLeave()
      return false
    }
    try {
      this.deps.beforeFinishLeave?.()
    } catch {
      /* session flush must never block leaving */
    }
    return true
  }

  /** Close-window / quit: iterate dirty cards, one prompt at a time. */
  async confirmLeave(kind: 'close' | 'quit'): Promise<void> {
    if (this.leaveInProgress) return
    this.leaveInProgress = true
    try {
      if (!(await this.prepareCardsForLeave())) return
      await this.deps.platform.finishLeave(kind)
    } catch (e) {
      this.deps.notify(
        'error',
        t('error.close', { error: e instanceof Error ? e.message : String(e) }),
      )
    } finally {
      this.leaveInProgress = false
    }
  }

  /**
   * Pre-restart guard for OTA updates (ADR 0014 §2.4): prompts every dirty
   * card one by one, cleans up recovery sessions, and flushes session state.
   * Returns `false` if the user cancels on any dirty card.
   */
  async prepareForRestart(): Promise<boolean> {
    if (this.leaveInProgress) return false
    this.leaveInProgress = true
    try {
      return await this.prepareCardsForLeave()
    } finally {
      this.leaveInProgress = false
    }
  }

  /**
   * Restores a session (ADR 0004 §2.8): loads the focused card first and
   * publishes the layout immediately (missing cards fill in as their reads
   * complete in the background), then focuses it. Files that no longer
   * exist are dropped — their tree leaves collapse per the sibling rule.
   * Returns the number of files that could not be restored (toast «N 个
   * 文件无法恢复»). Shelf cards get no snapshot — the icon/title fallback
   * tile shows until their next collapse.
   */
  async restoreSession(session: import('./session/model').Session): Promise<number> {
    const { remapTree, treeRefs } = await import('./session/model')
    const refs = [...new Set([...treeRefs(session.stage), ...session.shelf])].filter(
      (r) => session.cards[r],
    )
    if (session.focused && refs.includes(session.focused)) {
      refs.splice(refs.indexOf(session.focused), 1)
      refs.unshift(session.focused)
    }
    const idMap = new Map<string, string>()
    let missing = 0
    const loadOne = async (ref: string): Promise<void> => {
      const state = session.cards[ref]
      // Local terminal sessions are never resurrected across app restarts (ADR 0010 §2.3).
      if (state.kind === 'terminal') return
      const kindDef = await loadModuleForKind(state.kind, state.path)
      if (!kindDef) {
        missing++
        return
      }
      let card: CardInstance
      try {
        card = await this.createCardFromKind(kindDef, {
          path: state.path,
          initialMode: state.mode,
          splitRatio: state.splitRatio,
          splitLayout: state.splitLayout,
          restore: true,
        })
      } catch {
        missing++
        return
      }
      idMap.set(ref, this.cardId(card))
      if (isMarkdownCard(card) && !this.markdownFocusHistory.includes(card)) {
        this.markdownFocusHistory.push(card)
      }
      if (isMarkdownCard(card)) {
        const doc = card.view.state.doc
        const head = Math.min(Math.max(0, state.selectionHead ?? 0), doc.length)
        card.view.dispatch({ selection: { anchor: head } })
        // Scroll restoration must wait until the host is attached and laid
        // out: scrolling a detached host is a no-op, and the adoption move
        // itself resets scroll positions. Poll briefly, then let CM scroll.
        const scrollTopLine = state.scrollTopLine ?? 1
        const line = doc.line(Math.min(Math.max(1, scrollTopLine), doc.lines))
        if (scrollTopLine > 1) {
          this.restoredScrollLines.set(card, scrollTopLine)
          let attempts = 0
          const applyWhenAttached = async (): Promise<void> => {
            attempts++
            const host = this.hosts.get(card)
            if (host && host.isConnected && host.clientHeight > 0) {
              this.restoredScrollLines.delete(card)
              const { EditorView } = await import('@codemirror/view')
              card.view.dispatch({
                effects: EditorView.scrollIntoView(line.from, { y: 'start' }),
              })
              return
            }
            if (attempts < 30) setTimeout(() => void applyWhenAttached(), 100)
          }
          setTimeout(() => void applyWhenAttached(), 60)
        }
      }
    }
    // Focused card first — awaited so the first paint has real content.
    if (refs.length) await loadOne(refs[0])
    const remappedTree = remapTree(session.stage, (ref) => idMap.get(ref) ?? null)
    this.tree = remappedTree
    this.shelf = session.shelf
      .map((r) => idMap.get(r))
      .filter((x): x is string => typeof x === 'string')
    this.scheduleRestoredShelfCards()
    const focusedNewId = session.focused ? idMap.get(session.focused) : undefined
    const firstCard = this.cards[0] ?? null
    this.recordFocused(
      focusedNewId
        ? (this.cards.find((c) => this.cardId(c) === focusedNewId) ?? firstCard)
        : this.tree
          ? firstCard
          : null,
    )
    this.notify()
    this.focused?.focus()
    // The rest load in the background; the tree already references their
    // final ids only when present — recompute as each completes.
    void (async () => {
      for (const ref of refs.slice(1)) {
        await loadOne(ref)
        this.tree = remapTree(session.stage, (r) => idMap.get(r) ?? null)
        this.shelf = session.shelf
          .map((r) => idMap.get(r))
          .filter((x): x is string => typeof x === 'string')
        this.scheduleRestoredShelfCards()
        if (!this.focused && this.tree) {
          const firstRef = treeRefs(this.tree)[0]
          const next = firstRef ? this.byId(firstRef) : null
          this.recordFocused(next)
          next?.focus()
        }
        this.notify()
      }
    })()
    return missing
  }

  /** Startup recovery-orphan flow: one prompt per orphan; recovering one
   * opens its own NEW card and the loop continues to the next orphan. */
  async recoverOrphans(destroyed: () => boolean = () => false): Promise<void> {
    try {
      const orphans = await this.deps.platform.listOrphanedRecovery()
      for (const orphan of orphans) {
        if (destroyed()) break
        const owned = this.cards.some(
          (c) => isMarkdownCard(c) && c.currentRecoverySessionId() === orphan.id,
        )
        if (owned) continue
        const when = new Date(orphan.savedAt).toLocaleString(intlLocale())
        let message = t('dialog.recovery.message', { title: orphan.title, time: when })
        if (orphan.diskChanged) message += t('dialog.recovery.diskChanged')
        const choice = await this.deps.platform.confirmRecovery({
          message,
          recover: t('dialog.recovery.recover'),
          discard: t('dialog.recovery.discard'),
          later: t('dialog.recovery.later'),
        })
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
          // Session-restore merge (§2.8): an orphan whose path matches a
          // restored card applies INTO that card instead of a duplicate.
          const os = this.deps.platform.os
          const existing = snap.path
            ? this.cards.find((c) => {
                const p = c.path()
                return (
                  isMarkdownCard(c) &&
                  p !== null &&
                  normalizePath(p, os) === normalizePath(snap.path!, os)
                )
              })
            : undefined
          if (existing && isMarkdownCard(existing)) {
            existing.applyRecoveredText(orphan.id, snap.text, diskText)
            this.notify()
            continue
          }
          const mdKind = await loadModuleForKind('markdown')
          if (!mdKind) continue
          const card = await this.createCardFromKind(mdKind, {
            path: snap.path,
            text: snap.text,
            savedText: diskText,
          })
          this.placeNewCard(card)
          if (isMarkdownCard(card)) card.adoptRecoveredOrphan(orphan.id, snap.text, snap.path)
          this.notify()
          continue
        }
        if (choice === 'discard') {
          const anyMd = this.cards.find(isMarkdownCard)
          if (anyMd) anyMd.retireOrphan(orphan.id)
          else await this.deps.platform.endRecoverySession(orphan.id)
        }
      }
    } catch (e) {
      console.warn('[recovery] startup scan', e instanceof Error ? e.message : e)
    }
  }
}
