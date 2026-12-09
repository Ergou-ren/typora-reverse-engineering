// MarkdownCard (ADR 0004 §2.3): the per-card controller that used to be the
// module-level singleton in App.tsx — each card owns its EditorView, file
// path, saved version, mode, idle work, and its own recovery session
// (ADR 0003's session granularity is per-card). Shell-visible state changes
// are emitted as CardEvents; the card never touches shell state directly.
import { t, tn, onLocaleChange } from '../../i18n'
import { stats } from '../../perf/stats'
import type { EditorView, ViewUpdate } from '@codemirror/view'
import { Transaction, Text } from '@codemirror/state'
import { syntaxTree } from '@codemirror/language'
import { history } from '@codemirror/commands'
import { createMarkdownEditor, toggleMode, historyCompartment, type EditorMode } from './editor'
import { markdownFindCapability } from './find'
import { countWords, updateWordCount } from './wordcount'
import { setDocPath } from './docState'
import { createRecoveryScheduler, type RecoveryScheduler } from '../recovery/scheduler'
import {
  currentKeybindingsPath,
  reloadKeybindings,
  currentTable,
  subscribeTable,
} from '../../commands'
import { reconfigureKeymap } from './editor'
import type {
  CardInstance,
  CardEvent,
  CardContext,
  CardInput,
  StructureNode,
  CardLocation,
  CardFindCapability,
} from '../../shell/types'
import { extractHeadings } from './outline'
import { parseMarkdownLinkTarget, type LinkHit } from './links'
import { registerCardView } from '../../shell/cardViews'

function baseName(path: string): string {
  return path.split('/').pop() ?? path
}

const IDLE_DEBOUNCE_MS = 300

// The generated CM keymap is per-view but the binding table is global:
// reconfigure every live markdown view when the table changes.
const liveViews = new Set<EditorView>()
let tableSubscribed = false
function ensureTableSubscription(): void {
  if (tableSubscribed) return
  tableSubscribed = true
  subscribeTable(() => {
    for (const v of liveViews) reconfigureKeymap(v, currentTable())
  })
}

export class MarkdownCard implements CardInstance {
  readonly kind = 'markdown'
  readonly find: CardFindCapability
  view: EditorView
  filePath: string | null = null
  savedDoc: Text = Text.empty
  mode: EditorMode
  lastLoadedBytes = 0

  private ctx: CardContext
  private scrollEl: HTMLElement | null = null
  private listeners = new Set<(e: CardEvent) => void>()
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false
  private bulkLoading = false
  wordCount = 0
  private wordsNotifyPending = false
  private headingsCache: StructureNode[] = []
  private headingsStale = true
  private headingsTree: ReturnType<typeof syntaxTree> | null = null
  private structureNotifyPending = false

  // ---- recovery (ADR 0003), per card ----
  // Snapshot operations are serialized through one promise chain so session
  // end/begin and flushes can never interleave. Failures are logged, never
  // fatal: recovery is a best-effort safety net.
  private recSessionId: string | null = null
  private recSnapshotExists = false
  private recLastSnapshot: Text | null = null
  private recChain: Promise<unknown> = Promise.resolve()
  private scheduler: RecoveryScheduler

  constructor(ctx: CardContext, input: CardInput) {
    this.ctx = ctx
    this.mode = input.initialMode ?? 'hybrid'
    ensureTableSubscription()
    this.scheduler = createRecoveryScheduler({
      now: () => performance.now(),
      setTimer: (cb, ms) => setTimeout(cb, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      flush: () => this.recEnqueue(() => this.flushRecovery()),
    })
    this.view = createMarkdownEditor({
      parent: document.createElement('div'), // detached; mount() re-parents
      doc: '',
      initialMode: this.mode,
      initialTable: currentTable(),
      onDocChanged: (update) => this.onDocChanged(update),
      onSyntaxTreeChanged: () => this.onSyntaxTreeChanged(),
      imageImport: {
        // Untitled documents must be saved first — the save anchors the
        // assets/ folder location. Cancel ⇒ null ⇒ nothing inserted.
        ensureDocPath: async () => {
          if (this.filePath) return this.filePath
          const ok = await this.saveAs()
          return ok ? this.filePath : null
        },
        importImage: (docPath, bytes, fileName, mime) =>
          this.ctx.platform.importImage(docPath, bytes, fileName, mime),
        showError: (msg) => ctx.showError(msg),
        showStatus: (msg) => ctx.showStatus(msg),
      },
      onOpenLink: (hit) => {
        void this.handleOpenLink(hit)
      },
      os: this.ctx.platform.os,
    })
    this.find = markdownFindCapability(this.view)
    liveViews.add(this.view)
    registerCardView(this.view, this)
    if (input.text !== undefined || input.path) {
      this.load(input.text ?? '', input.path ?? null, input.savedText)
    } else {
      this.recBeginSessionCycle()
    }
  }

  // ---- CardInstance ----

  mount(container: HTMLElement): void {
    if (!this.scrollEl) {
      const scroll = document.createElement('div')
      scroll.className = 'wb-editor-scroll'
      const column = document.createElement('div')
      column.className = 'wb-editor-column'
      column.appendChild(this.view.dom)
      scroll.appendChild(column)
      this.scrollEl = scroll
    }
    container.appendChild(this.scrollEl)
  }

  unmount(): void {
    this.scrollEl?.remove()
  }

  focus(): void {
    this.view.focus()
  }

  /** Inserts `text` at the current cursor/selection as a single undoable edit. */
  insertTextAtCursor(text: string): void {
    if (this.disposed) return
    const sel = this.view.state.selection.main
    const visible = this.view.dom.isConnected && this.view.dom.clientHeight > 0
    this.view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: text },
      selection: { anchor: sel.from + text.length },
      scrollIntoView: visible,
      userEvent: 'input',
    })
  }

  private async handleOpenLink(hit: LinkHit): Promise<void> {
    if (this.disposed) return
    const target = await parseMarkdownLinkTarget(hit.rawDest, this.filePath, {
      os: this.ctx.platform.os,
      source: hit.source,
    })
    if (this.disposed) return
    if (target.kind === 'external') {
      try {
        await this.ctx.platform.openExternalUrl(target.url)
      } catch (e) {
        this.ctx.showError(
          t('error.linkOpenFailed', { error: e instanceof Error ? e.message : String(e) }),
        )
      }
      return
    }
    if (target.kind === 'pdf' || target.kind === 'markdown') {
      if (this.ctx.openLink) {
        await this.ctx.openLink({
          path: target.path,
          ...(target.kind === 'pdf' && target.page !== undefined ? { page: target.page } : {}),
        })
      }
      return
    }
    if (target.kind === 'unresolved' && target.reason === 'untitled') {
      this.ctx.showStatus(t('error.linkUntitled'))
    }
  }

  path(): string | null {
    return this.filePath
  }

  title(): string {
    return this.filePath ? baseName(this.filePath) : t('card.untitled')
  }

  mountBottomBar(el: HTMLElement): () => void {
    const hybridBtn = document.createElement('button')
    hybridBtn.type = 'button'
    hybridBtn.addEventListener('click', () => {
      if (this.mode !== 'hybrid') this.toggleMode()
    })

    const sourceBtn = document.createElement('button')
    sourceBtn.type = 'button'
    sourceBtn.addEventListener('click', () => {
      if (this.mode !== 'source') this.toggleMode()
    })

    const wordsEl = document.createElement('span')
    wordsEl.className = 'wb-card-words'

    const spacer = document.createElement('span')
    spacer.className = 'wb-card-titlespace'

    const saveEl = document.createElement('span')
    saveEl.className = 'wb-card-savestate'

    const sync = () => {
      hybridBtn.className = `wb-modebtn ${this.mode === 'hybrid' ? 'active' : ''}`
      hybridBtn.textContent = t('card.modeHybrid')
      sourceBtn.className = `wb-modebtn ${this.mode === 'source' ? 'active' : ''}`
      sourceBtn.textContent = t('card.modeSource')
      wordsEl.textContent = tn('unit.words', this.wordCount)
      saveEl.textContent = this.dirtyCached ? t('card.unsaved') : t('card.saved')
    }

    sync()
    el.replaceChildren(hybridBtn, sourceBtn, wordsEl, spacer, saveEl)

    const unsubCard = this.onChange((e) => {
      if (e.type === 'mode' || e.type === 'words' || e.type === 'dirty') sync()
    })
    const unsubLocale = onLocaleChange(sync)

    return () => {
      unsubCard()
      unsubLocale()
      el.replaceChildren()
    }
  }

  /** Cheap cached dirty flag for shell repaints: set true on any document
   * change (an edit is almost always dirty), recomputed exactly in the
   * debounced idle work — undo-back-to-saved clears it within 300ms. */
  dirtyCached = false

  /** Cheap dirty state (CardInstance contract): returns the cached flag so
   * UI repaints and aggregate `anyDirty()` checks never walk the document. */
  dirty(): boolean {
    return this.dirtyCached
  }

  /** Exact dirty state — computes doc.eq. Only for prompts and decisions
   * (close, quit, external-change reload), never on UI/event fan-out paths. */
  dirtyExact(): boolean {
    return !this.view.state.doc.eq(this.savedDoc)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.idleTimer) clearTimeout(this.idleTimer)
    liveViews.delete(this.view)
    this.view.destroy()
    this.scrollEl?.remove()
    this.scrollEl = null
    this.listeners.clear()
    // End the recovery session; nothing remains to recover for this card.
    this.recEnqueue(async () => {
      const id = this.recSessionId
      if (id) await this.ctx.platform.endRecoverySession(id)
    })
  }

  /** H1–H3 outline, computed on demand when stale or when CM6's syntax tree
   * advances — never walked proactively inside idle work. */
  structure(): StructureNode[] {
    const tree = syntaxTree(this.view.state)
    if (this.headingsStale || this.headingsTree !== tree) {
      this.headingsCache = extractHeadings(this.view.state)
      this.headingsTree = tree
      this.headingsStale = false
    }
    return this.headingsCache
  }

  /** Scrolls smoothly to the location and puts the caret there. Only
   * `line` is implemented (the outline's unit). */
  locate(location: CardLocation): void {
    if (!location.line) return
    const doc = this.view.state.doc
    const line = Math.max(1, Math.min(location.line, doc.lines))
    const pos = doc.line(line).from
    this.view.dispatch({ selection: { anchor: pos } })
    // Smooth-scroll the CM scroller to the caret position — CM's own
    // scrollIntoView is instant, the spec asks for smooth.
    this.view.requestMeasure({
      read: (v) => v.coordsAtPos(pos),
      write: (coords, v) => {
        if (!coords) return
        // The shell's layout scrolls an outer container (CM's own scroller
        // is overflow:visible) — find the real scrolling ancestor.
        const scroller = scrollContainerOf(v.dom)
        if (!scroller) return
        const rect = scroller.getBoundingClientRect()
        const target = scroller.scrollTop + (coords.top - rect.top) - rect.height / 2
        scroller.scrollTo({ top: Math.max(0, target), behavior: 'smooth' })
      },
    })
    this.view.focus()
  }

  onChange(listener: (event: CardEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(type: CardEvent['type']): void {
    stats.emitCount++
    for (const l of this.listeners) l({ type })
  }

  // ---- mode ----

  toggleMode(): void {
    this.mode = toggleMode(this.view, this.mode)
    this.emit('mode')
  }

  // ---- document lifecycle ----

  /** Loads text into the card (= the old setDocument): not undoable, and
   * the previous document's history is dropped. `savedText` marks a
   * recovery restore — the saved version is what's on disk. */
  load(text: string, path: string | null, savedText?: string): void {
    this.bulkLoading = true
    try {
      this.view.dispatch({
        changes: { from: 0, to: this.view.state.doc.length, insert: text },
        annotations: Transaction.addToHistory.of(false),
        effects: [setDocPath.of(path), historyCompartment.reconfigure([])],
      })
      this.view.dispatch({ effects: historyCompartment.reconfigure(history()) })
    } finally {
      this.bulkLoading = false
    }
    this.wordCount = countWords(this.view.state.doc)
    this.wordsNotifyPending = false
    this.headingsStale = true
    this.headingsTree = null
    this.structureNotifyPending = false
    const pathChanged = this.filePath !== path
    this.filePath = path
    this.lastLoadedBytes = new Blob([text]).size
    this.savedDoc =
      savedText !== undefined ? this.view.state.toText(savedText) : this.view.state.doc
    this.scheduleIdleWork()
    // New document, new session: the old document is clean at this point or
    // the user just chose what to do with it.
    this.recBeginSessionCycle()
    this.scheduler.reset()
    this.dirtyCached = savedText !== undefined
    this.emit('dirty')
    this.emit('structure')
    this.emit('words')
    if (pathChanged) this.emit('path')
    this.emit('title')
  }

  async saveTo(path: string): Promise<boolean> {
    try {
      const text = this.view.state.doc.toString()
      await this.ctx.platform.writeTextFile(path, text)
      const isNewPath = this.filePath !== path
      this.filePath = path
      this.savedDoc = this.view.state.doc
      if (isNewPath) this.view.dispatch({ effects: setDocPath.of(path) })
      // Unconditional: a snapshot write may still be in flight — the delete
      // must land after it in the chain; delete is a no-op when no files exist.
      this.recEnqueue(async () => {
        this.recMarkClean()
        const id = this.recSessionId
        if (id) await this.ctx.platform.deleteRecovery(id)
      })
      // Editing the keybindings file itself: reload on save.
      if (path === currentKeybindingsPath()) void reloadKeybindings()
      this.dirtyCached = false
      this.emit('dirty')
      this.emit('title')
      if (isNewPath) this.emit('path')
      return true
    } catch (e) {
      this.ctx.showError(t('error.save', { error: e instanceof Error ? e.message : String(e) }))
      return false
    }
  }

  async save(): Promise<boolean> {
    if (!this.filePath) return this.saveAs()
    return this.saveTo(this.filePath)
  }

  async saveAs(): Promise<boolean> {
    let path: string | null = null
    try {
      path = await this.ctx.platform.saveMarkdownDialog(
        this.filePath ? baseName(this.filePath) : 'untitled.md',
        t('dialog.saveAs'),
      )
    } catch (e) {
      this.ctx.showError(t('error.save', { error: e instanceof Error ? e.message : String(e) }))
      return false
    }
    if (path) return this.saveTo(path)
    return false
  }

  // ---- idle work ----

  scheduleIdleWork(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (this.disposed) return
      const wordsPending = this.wordsNotifyPending
      this.wordsNotifyPending = false
      const exactDirty = !this.view.state.doc.eq(this.savedDoc)
      const dirtyChanged = exactDirty !== this.dirtyCached
      this.dirtyCached = exactDirty
      // Never walk the syntax tree here: emit a cheap invalidation event so a
      // visible OutlinePanel refreshes on demand via structure().
      const structureInvalidated = this.structureNotifyPending
      this.structureNotifyPending = false
      if (structureInvalidated) this.emit('structure')
      if (dirtyChanged) this.emit('dirty')
      if (wordsPending) this.emit('words')
    }, IDLE_DEBOUNCE_MS)
  }

  private onDocChanged(update: ViewUpdate): void {
    if (this.bulkLoading) return
    stats.keystrokes++
    this.wordCount = updateWordCount(
      this.wordCount,
      update.startState.doc,
      update.state.doc,
      update.changes,
    )
    this.wordsNotifyPending = true
    this.headingsStale = true
    this.structureNotifyPending = true
    // Cheap path only: never stringify the document here. Emit dirty only
    // on the clean→dirty transition; the exact recompute in idle work
    // emits the dirty→clean transition (e.g. undo back to the saved state).
    if (!this.dirtyCached) {
      this.dirtyCached = true
      this.emit('dirty')
    }
    this.scheduleIdleWork()
    this.scheduler.noteChange()
  }

  private onSyntaxTreeChanged(): void {
    if (this.bulkLoading) return
    this.headingsStale = true
    this.structureNotifyPending = true
    // Do not reset an existing idle timer — continuous background parse chunks
    // must not postpone pending words/dirty notifications indefinitely.
    if (!this.idleTimer) this.scheduleIdleWork()
  }

  // ---- recovery internals ----

  private recEnqueue(op: () => Promise<unknown>): void {
    this.recChain = this.recChain
      .then(op)
      .catch((e) => console.warn('[recovery]', e instanceof Error ? e.message : e))
  }

  private recBeginSessionCycle(): void {
    this.recSnapshotExists = false
    this.recLastSnapshot = null
    this.recEnqueue(async () => {
      // Read and clear the id inside the serialized chain: sessions begun
      // by an earlier enqueue are invisible outside it, and capturing early
      // would leak them.
      const oldId = this.recSessionId
      this.recSessionId = null
      if (oldId) await this.ctx.platform.endRecoverySession(oldId)
      this.recSessionId = await this.ctx.platform.beginRecoverySession()
    })
  }

  private recMarkClean(): void {
    this.recSnapshotExists = false
    this.recLastSnapshot = null
  }

  private async flushRecovery(): Promise<void> {
    const id = this.recSessionId
    if (!id) return
    const doc = this.view.state.doc
    if (doc.eq(this.savedDoc)) {
      // Clean again (saved, or undone back to the saved version).
      if (this.recSnapshotExists) {
        this.recMarkClean()
        await this.ctx.platform.deleteRecovery(id)
      }
      return
    }
    // Text object identity / structural equality: nothing new to snapshot.
    if (
      this.recLastSnapshot !== null &&
      (this.recLastSnapshot === doc || this.recLastSnapshot.eq(doc))
    )
      return
    const text = doc.toString()
    await this.ctx.platform.writeRecovery(id, text, this.filePath)
    this.recLastSnapshot = doc
    this.recSnapshotExists = true
  }

  /** Window blur hook: flush pending snapshot immediately. */
  flushRecoveryNow(): void {
    this.scheduler.flushNow()
  }

  /** Process is leaving: end the session and wait for the chain so the
   * files are gone. */
  async recEndSessionForLeave(): Promise<void> {
    this.recEnqueue(async () => {
      const id = this.recSessionId
      if (id) await this.ctx.platform.endRecoverySession(id)
    })
    await this.recChain
  }

  /** Recovery-restore support for the shell's orphan flow: snapshot the
   * restored text under the live session, then retire the orphan. */
  /** Session-restore recovery merge (ADR 0004 §2.8 + ADR 0003): applies a
   * recovered orphan's text INTO this already-restored card — the document
   * becomes the recovered text, the saved version stays the disk text, so
   * the card is dirty exactly by the unsaved changes. No duplicate card. */
  applyRecoveredText(orphanId: string, recoveredText: string, diskText: string): void {
    this.bulkLoading = true
    try {
      this.view.dispatch({
        changes: { from: 0, to: this.view.state.doc.length, insert: recoveredText },
        annotations: Transaction.addToHistory.of(false),
      })
    } finally {
      this.bulkLoading = false
    }
    this.wordCount = countWords(this.view.state.doc)
    this.wordsNotifyPending = false
    this.headingsStale = true
    this.headingsTree = null
    this.structureNotifyPending = false
    this.savedDoc = this.view.state.toText(diskText)
    this.scheduleIdleWork()
    this.dirtyCached = true
    this.emit('dirty')
    this.emit('structure')
    this.emit('words')
    this.adoptRecoveredOrphan(orphanId, recoveredText, this.filePath)
  }

  adoptRecoveredOrphan(orphanId: string, text: string, path: string | null): void {
    this.recEnqueue(async () => {
      const id = this.recSessionId
      if (id) {
        await this.ctx.platform.writeRecovery(id, text, path)
        this.recSnapshotExists = true
        this.recLastSnapshot = this.view.state.doc
      }
      await this.ctx.platform.endRecoverySession(orphanId)
    })
  }

  retireOrphan(orphanId: string): void {
    this.recEnqueue(() => this.ctx.platform.endRecoverySession(orphanId))
  }

  currentRecoverySessionId(): string | null {
    return this.recSessionId
  }

  /** Test/bench hook: force a snapshot flush through the chain. */
  enqueueRecoveryOp(op: () => Promise<unknown>): void {
    this.recEnqueue(op)
  }
}

/** Nearest ancestor (or self) that actually scrolls vertically. */
export function scrollContainerOf(el: HTMLElement): HTMLElement | null {
  let cur: HTMLElement | null = el
  while (cur) {
    const style = getComputedStyle(cur)
    if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && cur.clientHeight > 0)
      return cur
    cur = cur.parentElement
  }
  return null
}
