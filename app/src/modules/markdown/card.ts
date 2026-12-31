// MarkdownCard (ADR 0004 §2.3): the per-card controller that used to be the
// module-level singleton in App.tsx — each card owns its EditorView, file
// path, saved version, mode, idle work, and its own recovery session
// (ADR 0003's session granularity is per-card). Shell-visible state changes
// are emitted as CardEvents; the card never touches shell state directly.
import { t, tn, onLocaleChange, type Key } from '../../i18n'
import { stats } from '../../perf/stats'
import type { EditorView, ViewUpdate } from '@codemirror/view'
import { Transaction, Text, type ChangeDesc } from '@codemirror/state'
import { syntaxTree } from '@codemirror/language'
import { history, undo as cmUndo, redo as cmRedo } from '@codemirror/commands'
import {
  createMarkdownEditor,
  createSplitHybridEditor,
  setEditorViewMode,
  historyCompartment,
  reconfigureWritingModes,
  reconfigureIndent,
  type EditorMode,
  type SinglePaneMode,
} from './editor'
import { writingModesExtension } from './writingModes'
import { getSettings, subscribeSettings, type Settings } from '../../settings/store'
import {
  DEFAULT_SPLIT_RATIO,
  clampSplitRatio,
  computeDividerRatio,
  createScrollSyncController,
  createSplitSyncBridge,
  isVerticalSplitLayout,
  nextSplitLayout,
  normalizeSplitLayout,
  splitHistoryIsolationFilter,
  splitSyncOrigin,
  type ScrollSyncController,
  type SplitLayout,
  type SplitSyncBridge,
} from './splitSync'
import { focusedTableCell } from './blocks/table'
import {
  allTableKeysInState,
  createTableLayoutStore,
  tableLayoutStoreExtension,
  type TableLayoutStore,
} from './blocks/tableLayoutStore'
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
import {
  extractAllHeadingsFromSource,
  findHeadingLine,
  parseWikiLinkRaw,
  resolveWikiLinkTarget,
} from './wikilink'
import { flashAt } from './searchFlash'
import { getWorkspaceFiles } from '../../shell/workspaceFiles'
import {
  cancelLiveOverlayTimer,
  clearLiveOverlay,
  getWorkspaceIndexRoot,
  refreshWorkspaceIndexFile,
  scheduleLiveOverlayUpdate,
} from '../../shell/workspaceIndex'
import { getUi, openConfirmDialog, type ConfirmDialogOptions } from '../../shell/uiStore'
import {
  decideSaveConflict,
  inspectDiskChange,
  type DiskChangeResult,
  type ExternalConflictState,
} from '../../shell/externalChanges'
import { normalizeWindowsVerbatimPath } from '../../platform/windowsPath'
import type { PlatformOS } from '../../platform/types'
import { parseMarkdownLinkTarget, type LinkHit } from './links'
import { extractFencedCodeAtCursor } from './codeBlock'
import { registerCardView } from '../../shell/cardViews'

function baseName(path: string): string {
  return path.split('/').pop() ?? path
}

function normalizeComparablePath(path: string, os: PlatformOS = 'mac'): string {
  if (os !== 'windows') {
    const isAbs = path.startsWith('/')
    const parts: string[] = []
    for (const seg of path.split('/')) {
      if (!seg || seg === '.') continue
      if (seg === '..') {
        if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop()
        else if (!isAbs) parts.push('..')
      } else {
        parts.push(seg)
      }
    }
    return (isAbs ? '/' : '') + parts.join('/')
  }
  return normalizeWindowsVerbatimPath(path).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
}

export interface MarkdownCardOptions {
  /** Test seam for conflict overwrite confirmation; defaults to `openConfirmDialog`. */
  confirmDialog?: (opts: ConfirmDialogOptions) => Promise<boolean>
}

const SPLIT_LAYOUT_LABEL_KEYS: Record<SplitLayout, Key> = {
  'left-right': 'split.layout.left-right',
  'top-bottom': 'split.layout.top-bottom',
  'right-left': 'split.layout.right-left',
  'bottom-top': 'split.layout.bottom-top',
}

const SPLIT_LAYOUT_TIP_KEYS: Record<SplitLayout, Key> = {
  'left-right': 'split.tip.left-right',
  'top-bottom': 'split.tip.top-bottom',
  'right-left': 'split.tip.right-left',
  'bottom-top': 'split.tip.bottom-top',
}

const IDLE_DEBOUNCE_MS = 300
const TABLE_LAYOUT_PERSIST_DEBOUNCE_MS = 300

// The generated CM keymap is per-view but the binding table is global:
// reconfigure every live markdown view when the table changes.
const liveViews = new Set<EditorView>()
const liveCards = new Set<MarkdownCard>()
let tableSubscribed = false
let settingsSubscribed = false
let lastFocusParagraph = false
let lastTypewriterMode = false
let lastTabSize: Settings['editor.tabSize']

function ensureTableSubscription(): void {
  if (tableSubscribed) return
  tableSubscribed = true
  subscribeTable(() => {
    for (const v of liveViews) reconfigureKeymap(v, currentTable())
  })
}

function ensureSettingsSubscription(): void {
  if (settingsSubscribed) return
  settingsSubscribed = true
  const initial = getSettings()
  lastFocusParagraph = initial['editor.focusParagraph']
  lastTypewriterMode = initial['editor.typewriterMode']
  lastTabSize = initial['editor.tabSize']
  subscribeSettings(() => {
    const s = getSettings()
    const writingChanged =
      s['editor.focusParagraph'] !== lastFocusParagraph ||
      s['editor.typewriterMode'] !== lastTypewriterMode
    const indentChanged = s['editor.tabSize'] !== lastTabSize
    if (!writingChanged && !indentChanged) return
    if (writingChanged) {
      lastFocusParagraph = s['editor.focusParagraph']
      lastTypewriterMode = s['editor.typewriterMode']
      for (const card of liveCards) card.applyWritingModes()
    }
    if (indentChanged) {
      lastTabSize = s['editor.tabSize']
      for (const card of liveCards) card.applyIndentSettings()
    }
  })
}

export class MarkdownCard implements CardInstance {
  readonly kind = 'markdown'
  readonly find: CardFindCapability
  view: EditorView
  /** Lazily created editable right-pane hybrid EditorView (only exists in `'split'` mode). */
  previewView: EditorView | null = null
  filePath: string | null = null
  savedDoc: Text = Text.empty
  mode: EditorMode
  splitRatio: number
  splitLayout: SplitLayout
  lastLoadedBytes = 0

  private lastSingleMode: SinglePaneMode = 'hybrid'
  private activeViewRef: EditorView
  private ctx: CardContext
  private rootEl: HTMLElement | null = null
  private scrollEl: HTMLElement | null = null
  private dividerEl: HTMLElement | null = null
  private previewScrollEl: HTMLElement | null = null
  private previewDispose: (() => void) | null = null
  private sourceFocusCleanup: (() => void) | null = null
  private previewFocusCleanup: (() => void) | null = null
  private splitBridge: SplitSyncBridge | null = null
  private dividerDragCleanup: (() => void) | null = null
  private scrollSync: ScrollSyncController | null = null
  private listeners = new Set<(e: CardEvent) => void>()
  private docChangeListeners = new Set<(changes: ChangeDesc | null) => void>()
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

  // ---- external disk conflict guard & serialized save queue (Issue #222) ----
  private externalConflict: ExternalConflictState = 'none'
  /** Content fingerprint of the latest externally observed disk version. */
  private conflictFingerprint: string | null = null
  /** Exact disk fingerprint the user acknowledged when clicking "Keep mine". */
  private acknowledgedFingerprint: string | null = null
  /** FIFO promise chain serializing overlapping saves so edits made during a
   * slow write are never dropped (P1 #1). */
  private saveChain: Promise<void> = Promise.resolve()
  /** True only while a conflict overwrite ConfirmDialog is open; prevents
   * double-tapping ⌘S from stacking duplicate prompts. */
  private awaitingConflictConfirm = false
  private readonly confirmDialog: (opts: ConfirmDialogOptions) => Promise<boolean>

  // ---- table layout sidecar persistence (ADR 0005, Issue #141) ----
  private readonly tableLayouts: TableLayoutStore
  private metadataDocId: string | null = null
  private metadataLoadSeq = 0
  private metadataPersistTimer: ReturnType<typeof setTimeout> | null = null
  private metadataWriteChain: Promise<void> = Promise.resolve()

  constructor(ctx: CardContext, input: CardInput, opts: MarkdownCardOptions = {}) {
    this.ctx = ctx
    this.confirmDialog = opts.confirmDialog ?? openConfirmDialog
    this.mode = input.initialMode ?? 'hybrid'
    this.lastSingleMode = this.mode === 'source' ? 'source' : 'hybrid'
    this.splitRatio = clampSplitRatio(input.splitRatio ?? DEFAULT_SPLIT_RATIO)
    this.splitLayout = normalizeSplitLayout(input.splitLayout)
    ensureTableSubscription()
    ensureSettingsSubscription()
    this.tableLayouts = createTableLayoutStore({
      onMutate: () => this.scheduleTableLayoutsPersist(),
    })
    this.scheduler = createRecoveryScheduler({
      now: () => performance.now(),
      setTimer: (cb, ms) => setTimeout(cb, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      flush: () => this.recEnqueue(() => this.flushRecovery()),
    })
    this.view = createMarkdownEditor({
      parent: document.createElement('div'), // detached; mount() re-parents
      doc: '',
      initialMode: this.mode === 'hybrid' ? 'hybrid' : 'source',
      initialTable: currentTable(),
      onDocChanged: (update) => this.onDocChanged(update),
      onSyntaxTreeChanged: () => this.onSyntaxTreeChanged(),
      imageImport: this.makeImageImportOptions(),
      onOpenLink: (hit) => {
        void this.handleOpenLink(hit)
      },
      onSendToTerminal: (code) => {
        void this.ctx.sendToTerminal?.(code)
      },
      os: this.ctx.platform.os,
      initialWritingModes: this.makeWritingModesExtension(),
      initialTabSize: getSettings()['editor.tabSize'],
      extraExtensions: [
        tableLayoutStoreExtension(this.tableLayouts),
        splitHistoryIsolationFilter(() => this.splitBridge?.getLastEditOrigin() ?? null),
      ],
    })
    this.activeViewRef = this.view
    const onSourceFocusIn = () => {
      this.setActivePane(this.view)
    }
    this.view.dom.addEventListener('focusin', onSourceFocusIn)
    this.sourceFocusCleanup = () => this.view.dom.removeEventListener('focusin', onSourceFocusIn)
    this.find = markdownFindCapability(() => this.activeEditor())
    liveViews.add(this.view)
    liveCards.add(this)
    registerCardView(this.view, this)
    this.ensureLayoutShell()
    if (input.text !== undefined || input.path) {
      this.load(input.text ?? '', input.path ?? null, input.savedText)
    } else {
      this.recBeginSessionCycle()
    }
    if (this.mode === 'split') {
      this.activateSplitPane()
    }
  }

  private ensureLayoutShell(): void {
    if (this.rootEl && this.scrollEl) return
    const root = document.createElement('div')
    root.className = 'wb-markdown-root'
    const scroll = document.createElement('div')
    scroll.className = 'wb-editor-scroll'
    const column = document.createElement('div')
    column.className = 'wb-editor-column'
    column.appendChild(this.view.dom)
    scroll.appendChild(column)
    root.appendChild(scroll)
    this.rootEl = root
    this.scrollEl = scroll
    root.classList.toggle('wb-typewriter-mode', getSettings()['editor.typewriterMode'])
  }

  private makeWritingModesExtension() {
    const s = getSettings()
    return writingModesExtension({
      focusParagraph: s['editor.focusParagraph'],
      typewriterMode: s['editor.typewriterMode'],
      isActiveView: (v) => this.activeEditor() === v,
      getScrollContainer: (v) =>
        (v === this.previewView ? this.previewScrollEl : this.scrollEl) ?? scrollContainerOf(v.dom),
    })
  }

  applyWritingModes(): void {
    if (this.disposed) return
    const s = getSettings()
    this.rootEl?.classList.toggle('wb-typewriter-mode', s['editor.typewriterMode'])
    const ext = this.makeWritingModesExtension()
    reconfigureWritingModes(this.view, ext)
    if (this.previewView) {
      reconfigureWritingModes(this.previewView, ext)
    }
  }

  applyIndentSettings(): void {
    if (this.disposed) return
    const setting = getSettings()['editor.tabSize']
    reconfigureIndent(this.view, setting)
    if (this.previewView) {
      reconfigureIndent(this.previewView, setting)
    }
  }

  // ---- CardInstance ----

  mount(container: HTMLElement): void {
    this.ensureLayoutShell()
    if (this.rootEl) container.appendChild(this.rootEl)
    if (this.mode === 'split' && this.scrollSync) {
      requestAnimationFrame(() => this.scrollSync?.syncFromSource())
    }
  }

  unmount(): void {
    this.rootEl?.remove()
  }

  private setActivePane(view: EditorView): void {
    this.activeViewRef = view
    if (this.scrollEl && this.previewScrollEl) {
      this.scrollEl.classList.toggle('wb-pane-inactive', view !== this.view)
      this.previewScrollEl.classList.toggle('wb-pane-inactive', view !== this.previewView)
    }
  }

  /** Returns the currently active `EditorView` (right hybrid pane when focused
   * in split mode, otherwise the left/primary `this.view`). */
  activeEditor(): EditorView {
    if (this.mode === 'split' && this.previewView) {
      const active = typeof document !== 'undefined' ? document.activeElement : null
      if (active && this.previewView.dom.contains(active)) return this.previewView
      if (active && this.view.dom.contains(active)) return this.view
      if (this.activeViewRef === this.previewView) return this.previewView
    }
    return this.view
  }

  /** Unified undo (ADR 0015 §3.2): always runs on `this.view`'s single history
   * stack, syncs the inverse `ChangeSet` to `previewView` when in split mode,
   * and preserves focus in whichever pane is active. */
  undo(): boolean {
    if (this.disposed) return false
    if (this.splitBridge && !this.view.composing && !this.previewView?.composing) {
      this.splitBridge.flushPending()
    }
    const active = this.activeEditor()
    const ok = cmUndo(this.view)
    if (
      ok &&
      active === this.previewView &&
      this.previewView &&
      !focusedTableCell(this.previewView.dom)
    ) {
      this.previewView.focus()
    }
    return ok
  }

  /** Unified redo (ADR 0015 §3.2): runs on `this.view`'s single history stack
   * and preserves focus in whichever pane is active. */
  redo(): boolean {
    if (this.disposed) return false
    if (this.splitBridge && !this.view.composing && !this.previewView?.composing) {
      this.splitBridge.flushPending()
    }
    const active = this.activeEditor()
    const ok = cmRedo(this.view)
    if (
      ok &&
      active === this.previewView &&
      this.previewView &&
      !focusedTableCell(this.previewView.dom)
    ) {
      this.previewView.focus()
    }
    return ok
  }

  focus(): void {
    this.activeEditor().focus()
  }

  /** Inserts `text` at the current cursor/selection of the active pane as a single undoable edit. */
  insertTextAtCursor(text: string, opts?: { asBlock?: boolean }): void {
    if (this.disposed) return
    const target = this.activeEditor()
    const doc = target.state.doc
    const sel = target.state.selection.main
    let insert = text
    if (opts?.asBlock) {
      let prefix = ''
      if (sel.from > 0) {
        const prev1 = doc.sliceString(sel.from - 1, sel.from)
        if (prev1 !== '\n') prefix = '\n\n'
        else if (sel.from > 1 && doc.sliceString(sel.from - 2, sel.from) !== '\n\n') prefix = '\n'
      }
      let suffix = ''
      if (sel.to < doc.length) {
        const next1 = doc.sliceString(sel.to, sel.to + 1)
        suffix = next1 !== '\n' ? '\n\n' : '\n'
      }
      insert = `${prefix}${text}${suffix}`
    }
    const visible = target.dom.isConnected && target.dom.clientHeight > 0
    target.dispatch({
      changes: { from: sel.from, to: sel.to, insert },
      selection: { anchor: sel.from + insert.length },
      scrollIntoView: visible,
      userEvent: 'input',
    })
  }

  /** Sends the fenced code block containing the active cursor to the local
   * terminal via the shell's 4A `sendToTerminal` service (Issue #164). */
  sendActiveCodeBlockToTerminal(): boolean {
    if (this.disposed) return false
    const code = extractFencedCodeAtCursor(this.activeEditor().state)
    if (code === null) {
      this.ctx.notify('info', t('codeblock.notInCodeBlock'))
      return false
    }
    void this.ctx.sendToTerminal?.(code)
    return true
  }

  private makeImageImportOptions() {
    return {
      // Untitled documents must be saved first — the save anchors the
      // assets/ folder location. Cancel ⇒ null ⇒ nothing inserted.
      ensureDocPath: async () => {
        if (this.filePath) return this.filePath
        const ok = await this.saveAs()
        return ok ? this.filePath : null
      },
      importImage: (docPath: string, bytes: Uint8Array, fileName: string | null, mime: string) =>
        this.ctx.platform.importImage(docPath, bytes, fileName, mime),
      notify: this.ctx.notify,
    }
  }

  private async handleOpenLink(hit: LinkHit): Promise<void> {
    if (this.disposed) return
    if (hit.source === 'wikilink') {
      const parsed = parseWikiLinkRaw(hit.rawDest)
      if (!parsed) return
      const resolved = resolveWikiLinkTarget(parsed, {
        docPath: this.filePath,
        workspaceFiles: getWorkspaceFiles(),
        workspaceRoot: getUi().workspaceRoot,
        os: this.ctx.platform.os,
      })
      if (resolved.status === 'self') {
        this.locate({ heading: resolved.heading, flash: true })
        return
      }
      if (resolved.status === 'resolved') {
        if (this.ctx.openLink) {
          await this.ctx.openLink({
            path: resolved.path,
            ...(resolved.heading ? { heading: resolved.heading } : {}),
          })
        }
        return
      }
      if (resolved.unsafePath) {
        this.ctx.notify('error', t('error.wikilinkUnsafePath'))
        return
      }
      if (!resolved.suggestedPath) {
        this.ctx.notify('warning', t('error.wikilinkNoWorkspace'))
        return
      }
      if (this.ctx.createAndOpenLink) {
        await this.ctx.createAndOpenLink({
          path: resolved.suggestedPath,
          displayName: resolved.displayName,
          initialTitle: resolved.initialTitle,
          ...(parsed.heading ? { heading: parsed.heading } : {}),
        })
      }
      return
    }
    const target = await parseMarkdownLinkTarget(hit.rawDest, this.filePath, {
      os: this.ctx.platform.os,
      source: hit.source,
    })
    if (this.disposed) return
    if (target.kind === 'external') {
      try {
        await this.ctx.platform.openExternalUrl(target.url)
      } catch (e) {
        this.ctx.notify(
          'error',
          t('error.linkOpenFailed', { error: e instanceof Error ? e.message : String(e) }),
        )
      }
      return
    }
    if (target.kind === 'self-heading') {
      this.locate({ heading: target.heading, flash: true })
      return
    }
    if (
      target.kind === 'pdf' ||
      target.kind === 'epub' ||
      target.kind === 'drawing' ||
      target.kind === 'mindmap' ||
      target.kind === 'markdown'
    ) {
      if (this.ctx.openLink) {
        await this.ctx.openLink({
          path: target.path,
          ...(target.kind === 'pdf' && target.page !== undefined ? { page: target.page } : {}),
          ...(target.kind === 'epub' && target.spineIndex !== undefined
            ? { spineIndex: target.spineIndex }
            : {}),
          ...(target.kind === 'epub' && target.cfi ? { cfi: target.cfi } : {}),
          ...(target.kind === 'markdown' && target.heading ? { heading: target.heading } : {}),
        })
      }
      return
    }
    if (target.kind === 'unresolved' && target.reason === 'untitled') {
      this.ctx.notify('warning', t('error.linkUntitled'))
    }
  }

  path(): string | null {
    return this.filePath
  }

  rebindPath(newPath: string): void {
    if (this.disposed || this.filePath === newPath) return
    const prevPath = this.filePath
    if (prevPath) clearLiveOverlay(prevPath)
    this.filePath = newPath
    this.view.dispatch({ effects: setDocPath.of(newPath) })
    if (this.previewView) {
      this.previewView.dispatch({ effects: setDocPath.of(newPath) })
    }
    this.emit('path')
    this.emit('title')
  }

  title(): string {
    return this.filePath ? baseName(this.filePath) : t('card.untitled')
  }

  mountBottomBar(el: HTMLElement): () => void {
    const hybridBtn = document.createElement('button')
    hybridBtn.type = 'button'
    hybridBtn.dataset.mode = 'hybrid'
    hybridBtn.addEventListener('click', () => this.setMode('hybrid'))

    const sourceBtn = document.createElement('button')
    sourceBtn.type = 'button'
    sourceBtn.dataset.mode = 'source'
    sourceBtn.addEventListener('click', () => this.setMode('source'))

    const splitBtn = document.createElement('button')
    splitBtn.type = 'button'
    splitBtn.dataset.mode = 'split'
    splitBtn.addEventListener('click', () => {
      if (this.mode === 'split') this.cycleSplitLayout()
      else this.setMode('split')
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
      splitBtn.className = `wb-modebtn ${this.mode === 'split' ? 'active' : ''}`
      splitBtn.dataset.splitLayout = this.splitLayout
      if (this.mode === 'split') {
        const label = `${t('card.modeSplit')} · ${t(SPLIT_LAYOUT_LABEL_KEYS[this.splitLayout])}`
        const tip = t(SPLIT_LAYOUT_TIP_KEYS[this.splitLayout])
        splitBtn.textContent = label
        splitBtn.title = tip
        splitBtn.setAttribute('aria-label', `${label} — ${tip}`)
      } else {
        splitBtn.textContent = t('card.modeSplit')
        splitBtn.removeAttribute('title')
        splitBtn.removeAttribute('aria-label')
      }
      if (this.mode === 'split') this.applySplitLayoutToDom()
      wordsEl.textContent = tn('unit.words', this.wordCount)
      const saveState = this.dirtyCached ? 'dirty' : this.filePath ? 'saved' : 'draft'
      saveEl.dataset.saveState = saveState
      saveEl.textContent =
        saveState === 'dirty'
          ? t('card.unsaved')
          : saveState === 'saved'
            ? t('card.saved')
            : t('card.noFileYet')
    }

    sync()
    el.replaceChildren(hybridBtn, sourceBtn, splitBtn, spacer, wordsEl, saveEl)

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
    if (this.metadataPersistTimer !== null) {
      clearTimeout(this.metadataPersistTimer)
      this.metadataPersistTimer = null
      this.enqueueTableLayoutsPersist()
    }
    this.disposed = true
    this.metadataLoadSeq++
    if (this.idleTimer) clearTimeout(this.idleTimer)
    if (this.filePath) clearLiveOverlay(this.filePath)
    this.teardownSplitPane()
    this.sourceFocusCleanup?.()
    this.sourceFocusCleanup = null
    liveCards.delete(this)
    liveViews.delete(this.view)
    this.view.destroy()
    this.rootEl?.remove()
    this.rootEl = null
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

  /** Scrolls smoothly to the location and puts the caret there. Supports both
   * `line` (outline) and `heading` (Wikilink / `.md#heading` anchor jump). */
  locate(location: CardLocation): void {
    const doc = this.view.state.doc
    let targetLine = location.line
    if (!targetLine && location.heading) {
      const headings = extractAllHeadingsFromSource(doc.toString())
      const matched = findHeadingLine(headings, location.heading)
      if (!matched) {
        this.ctx.notify('info', t('wikilink.headingNotFound', { heading: location.heading }))
        return
      }
      targetLine = matched
    }
    if (!targetLine) return
    const line = Math.max(1, Math.min(targetLine, doc.lines))
    const lineObj = doc.line(line)
    const pos = lineObj.from
    this.view.dispatch({ selection: { anchor: pos } })
    if (location.flash || location.heading) {
      flashAt(this.view, lineObj.from, lineObj.to)
      if (this.mode === 'split' && this.previewView) {
        const pLine = this.previewView.state.doc.line(
          Math.min(line, this.previewView.state.doc.lines),
        )
        flashAt(this.previewView, pLine.from, pLine.to)
      }
    }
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
    if (this.mode === 'split' && this.scrollSync) {
      this.scrollSync.scrollPreviewToLine(line, 'smooth')
    }
    this.view.focus()
  }

  onChange(listener: (event: CardEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Subscribes to raw CodeMirror `ChangeDesc` updates (or `null` on full
   * document replacement) for O(1) position mapping without stringifying the
   * document (Issue #224, ADR 0001 §6). */
  onDocChanges(listener: (changes: ChangeDesc | null) => void): () => void {
    this.docChangeListeners.add(listener)
    return () => this.docChangeListeners.delete(listener)
  }

  private emitDocChanges(changes: ChangeDesc | null): void {
    for (const l of this.docChangeListeners) l(changes)
  }

  private emit(type: CardEvent['type']): void {
    stats.emitCount++
    for (const l of this.listeners) l({ type })
  }

  // ---- mode & split layout ----

  setMode(next: EditorMode): void {
    if (this.disposed || next === this.mode) return
    if (next === 'split') {
      this.lastSingleMode = this.mode === 'source' ? 'source' : 'hybrid'
      if (this.mode !== 'source') setEditorViewMode(this.view, 'source')
      this.activateSplitPane()
      this.mode = 'split'
      this.emit('mode')
      return
    }
    if (this.mode === 'split') {
      this.teardownSplitPane()
      if (next === 'hybrid') setEditorViewMode(this.view, 'hybrid')
      // When leaving split to 'source', this.view already runs source extensions.
      this.lastSingleMode = next
      this.mode = next
      this.emit('mode')
      return
    }
    setEditorViewMode(this.view, next)
    this.lastSingleMode = next
    this.mode = next
    this.emit('mode')
  }

  /** Toggles between single-pane hybrid and source modes (`⌘/`); when in split
   * mode, exits split back to single-pane hybrid mode. */
  toggleMode(): void {
    if (this.mode === 'hybrid') this.setMode('source')
    else this.setMode('hybrid')
  }

  /** Enters split mode, or exits back to the single-pane mode active before entering (`⌥⌘/`). */
  toggleSplitMode(): void {
    if (this.mode === 'split') this.setMode(this.lastSingleMode)
    else this.setMode('split')
  }

  /** Sets the relative source/preview split orientation without destroying or
   * reparenting either CM6 view (Issue #110). */
  setSplitLayout(layout: SplitLayout, emitEvent = true): void {
    const normalized = normalizeSplitLayout(layout)
    const changed = normalized !== this.splitLayout
    this.splitLayout = normalized
    if (this.mode === 'split' && this.previewView) {
      this.dividerDragCleanup?.()
      this.applySplitLayoutToDom()
      this.view.requestMeasure()
      this.previewView.requestMeasure()
      const previewActive = this.activeEditor() === this.previewView
      requestAnimationFrame(() => {
        if (this.disposed || this.mode !== 'split') return
        if (previewActive) this.scrollSync?.syncFromPreview()
        else this.scrollSync?.syncFromSource()
      })
    }
    if (changed && emitEvent) this.emit('mode')
  }

  /** Enters split mode (restoring remembered layout without advancing) when in
   * a single-pane mode, or advances clockwise through the 4 split layouts when
   * already in split mode (`left-right → top-bottom → right-left → bottom-top`). */
  cycleSplitLayout(): void {
    if (this.disposed) return
    if (this.mode !== 'split') {
      this.setMode('split')
      return
    }
    this.setSplitLayout(nextSplitLayout(this.splitLayout))
  }

  setSplitRatio(ratio: number, emitEvent = true): void {
    const clamped = clampSplitRatio(ratio)
    const changed = Math.abs(clamped - this.splitRatio) > 0.0001
    this.splitRatio = clamped
    this.applySplitRatioToDom()
    if (changed && emitEvent) this.emit('mode')
  }

  private applySplitRatioToDom(): void {
    if (!this.scrollEl || this.mode !== 'split') return
    this.scrollEl.style.flex = `0 0 ${(this.splitRatio * 100).toFixed(2)}%`
    if (this.dividerEl) {
      this.dividerEl.setAttribute('aria-valuenow', String(Math.round(this.splitRatio * 100)))
    }
  }

  private applySplitLayoutToDom(): void {
    if (!this.rootEl || !this.scrollEl || !this.previewView) return
    this.rootEl.dataset.splitLayout = this.splitLayout
    this.scrollEl.style.flex = `0 0 ${(this.splitRatio * 100).toFixed(2)}%`
    if (this.dividerEl) {
      const vertical = isVerticalSplitLayout(this.splitLayout)
      this.dividerEl.setAttribute('aria-orientation', vertical ? 'horizontal' : 'vertical')
      this.dividerEl.setAttribute(
        'aria-label',
        vertical ? t('split.dividerAriaVertical') : t('split.dividerAria'),
      )
      this.dividerEl.setAttribute('aria-valuenow', String(Math.round(this.splitRatio * 100)))
    }
  }

  private activateSplitPane(): void {
    this.ensureLayoutShell()
    if (this.previewView || !this.rootEl || !this.scrollEl) return

    const previewScroll = document.createElement('div')
    previewScroll.className = 'wb-editor-scroll wb-split-pane wb-split-preview'
    const previewCol = document.createElement('div')
    previewCol.className = 'wb-editor-column'
    previewScroll.appendChild(previewCol)

    const created = createSplitHybridEditor({
      parent: previewCol,
      doc: this.view.state.doc,
      docPath: this.filePath,
      initialTable: currentTable(),
      onDocChanged: (update) => this.onPreviewDocChanged(update),
      onUndo: () => this.undo(),
      onRedo: () => this.redo(),
      imageImport: this.makeImageImportOptions(),
      onOpenLink: (hit) => {
        void this.handleOpenLink(hit)
      },
      onSendToTerminal: (code) => {
        void this.ctx.sendToTerminal?.(code)
      },
      os: this.ctx.platform.os,
      initialWritingModes: this.makeWritingModesExtension(),
      initialTabSize: getSettings()['editor.tabSize'],
      extraExtensions: [tableLayoutStoreExtension(this.tableLayouts)],
    })
    this.previewView = created.view
    this.previewDispose = created.dispose
    liveViews.add(created.view)
    registerCardView(created.view, this)

    const onPreviewFocusIn = () => {
      this.setActivePane(created.view)
    }
    created.view.dom.addEventListener('focusin', onPreviewFocusIn)
    this.previewFocusCleanup = () =>
      created.view.dom.removeEventListener('focusin', onPreviewFocusIn)

    this.splitBridge = createSplitSyncBridge({
      sourceView: this.view,
      previewView: created.view,
      onLocalEdit: (origin) => {
        if (origin === 'source') this.scrollSync?.syncFromSource()
        else this.scrollSync?.syncFromPreview()
      },
      isPreviewActive: () => this.activeEditor() === created.view,
      isPreviewTableCellFocused: () => Boolean(focusedTableCell(created.view.dom)),
    })

    const divider = document.createElement('div')
    divider.className = 'wb-split-divider'
    divider.setAttribute('role', 'separator')
    divider.setAttribute('aria-valuemin', '20')
    divider.setAttribute('aria-valuemax', '80')

    const onDividerMouseDown = (e: MouseEvent) => {
      if (e.button !== 0 || !this.rootEl) return
      e.preventDefault()
      const root = this.rootEl
      const startRect = root.getBoundingClientRect()
      const layout = this.splitLayout
      const vertical = isVerticalSplitLayout(layout)
      if (vertical ? startRect.height <= 0 : startRect.width <= 0) return
      const bodyClass = vertical ? 'wb-resizing-row' : 'wb-resizing-col'
      divider.classList.add('dragging')
      document.body.classList.add(bodyClass)

      const onMove = (ev: MouseEvent) => {
        const nextRatio = computeDividerRatio(layout, startRect, ev)
        this.splitRatio = nextRatio
        if (this.scrollEl) {
          this.scrollEl.style.flex = `0 0 ${(nextRatio * 100).toFixed(2)}%`
        }
        divider.setAttribute('aria-valuenow', String(Math.round(nextRatio * 100)))
      }
      const onUp = () => {
        cleanup()
        this.emit('mode')
      }
      const cleanup = () => {
        divider.classList.remove('dragging')
        document.body.classList.remove('wb-resizing-col', 'wb-resizing-row')
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        this.dividerDragCleanup = null
      }
      this.dividerDragCleanup = cleanup
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    }
    divider.addEventListener('mousedown', onDividerMouseDown)
    divider.addEventListener('dblclick', (e) => {
      e.preventDefault()
      this.setSplitRatio(DEFAULT_SPLIT_RATIO)
    })

    this.rootEl.classList.add('wb-split-editor')
    this.scrollEl.classList.add('wb-split-pane', 'wb-split-source')
    this.dividerEl = divider
    this.previewScrollEl = previewScroll
    this.rootEl.append(divider, previewScroll)
    this.setActivePane(this.view)
    this.applySplitLayoutToDom()

    this.scrollSync = createScrollSyncController(
      this.view,
      this.scrollEl,
      created.view,
      previewScroll,
    )
    if (this.rootEl.isConnected) {
      requestAnimationFrame(() => this.scrollSync?.syncFromSource())
    }
  }

  private teardownSplitPane(): void {
    this.dividerDragCleanup?.()
    this.dividerDragCleanup = null
    this.scrollSync?.dispose()
    this.scrollSync = null
    if (this.splitBridge && !this.view.composing && !this.previewView?.composing) {
      this.splitBridge.flushPending()
    }
    this.splitBridge?.dispose()
    this.splitBridge = null
    this.previewFocusCleanup?.()
    this.previewFocusCleanup = null
    if (this.previewView) {
      liveViews.delete(this.previewView)
    }
    this.activeViewRef = this.view
    this.previewDispose?.()
    this.previewDispose = null
    this.previewView = null
    this.dividerEl?.remove()
    this.dividerEl = null
    this.previewScrollEl?.remove()
    this.previewScrollEl = null
    if (this.rootEl) {
      this.rootEl.classList.remove('wb-split-editor')
      delete this.rootEl.dataset.splitLayout
    }
    if (this.scrollEl) {
      this.scrollEl.classList.remove('wb-split-pane', 'wb-split-source', 'wb-pane-inactive')
      this.scrollEl.style.flex = ''
    }
  }

  // ---- document lifecycle ----

  /** Loads text into the card (= the old setDocument): not undoable, and
   * the previous document's history is dropped. `savedText` marks a
   * recovery restore — the saved version is what's on disk. */
  load(text: string, path: string | null, savedText?: string): void {
    this.bulkLoading = true
    this.splitBridge?.reset()
    try {
      this.view.dispatch({
        changes: { from: 0, to: this.view.state.doc.length, insert: text },
        annotations: Transaction.addToHistory.of(false),
        effects: [setDocPath.of(path), historyCompartment.reconfigure([])],
      })
      this.view.dispatch({ effects: historyCompartment.reconfigure(history()) })
      if (this.previewView) {
        this.previewView.dispatch({
          changes: { from: 0, to: this.previewView.state.doc.length, insert: text },
          effects: setDocPath.of(path),
          annotations: [splitSyncOrigin.of('source'), Transaction.addToHistory.of(false)],
        })
      }
    } finally {
      this.bulkLoading = false
    }
    this.wordCount = countWords(this.view.state.doc)
    this.wordsNotifyPending = false
    this.headingsStale = true
    this.headingsTree = null
    this.structureNotifyPending = false
    const prevPath = this.filePath
    const pathChanged = prevPath !== path
    this.filePath = path
    if (prevPath && prevPath !== path) clearLiveOverlay(prevPath)
    this.lastLoadedBytes = new Blob([text]).size
    this.savedDoc =
      savedText !== undefined ? this.view.state.toText(savedText) : this.view.state.doc
    if (path) {
      if (savedText !== undefined) this.scheduleLiveOverlay()
      else clearLiveOverlay(path)
    }
    if (this.metadataPersistTimer !== null) {
      clearTimeout(this.metadataPersistTimer)
      this.metadataPersistTimer = null
    }
    this.metadataDocId = null
    this.metadataLoadSeq++
    this.tableLayouts.clearAll(false)
    if (path) {
      void this.loadTableLayoutsForPath(path)
    }
    this.scheduleIdleWork()
    // New document, new session: the old document is clean at this point or
    // the user just chose what to do with it.
    this.recBeginSessionCycle()
    this.scheduler.reset()
    this.dirtyCached = savedText !== undefined
    this.setExternalConflict('none')
    this.emit('dirty')
    this.emit('structure')
    this.emit('words')
    if (pathChanged) this.emit('path')
    this.emit('title')
    this.emitDocChanges(null)
  }

  externalConflictState(): ExternalConflictState {
    return this.externalConflict
  }

  setExternalConflict(next: ExternalConflictState, diskFingerprint: string | null = null): void {
    const prev = this.externalConflict
    this.externalConflict = next
    if (next === 'changed') {
      this.conflictFingerprint = diskFingerprint
      this.acknowledgedFingerprint = null
    } else if (next === 'keep-mine') {
      this.acknowledgedFingerprint = diskFingerprint ?? this.conflictFingerprint
    } else {
      this.conflictFingerprint = null
      this.acknowledgedFingerprint = null
    }
    if (prev !== next) {
      this.emit('conflict')
    }
  }

  /** Called when the user explicitly clicks "Keep mine" / "Dismiss" on this
   * card's external-change banner (Issue #222). Binds "Keep mine" strictly to
   * the external disk fingerprint currently observed so any newer external
   * edit (v1 -> v2) re-arms overwrite confirmation even before the watcher
   * debounce fires. */
  acceptKeepMine(diskFingerprint?: string | null): void {
    if (this.externalConflict === 'changed') {
      this.setExternalConflict('keep-mine', diskFingerprint ?? this.conflictFingerprint)
    } else if (this.externalConflict === 'deleted') {
      this.setExternalConflict('none')
    }
  }

  private enqueueSave(task: () => Promise<boolean>): Promise<boolean> {
    if (this.awaitingConflictConfirm) return Promise.resolve(false)
    const prev = this.saveChain
    let release!: () => void
    this.saveChain = new Promise<void>((r) => {
      release = r
    })
    return prev.then(async () => {
      try {
        return await task()
      } finally {
        release()
      }
    })
  }

  private async isSameFilePath(a: string | null, b: string): Promise<boolean> {
    if (!a) return false
    const os = this.ctx.platform.os
    if (normalizeComparablePath(a, os) === normalizeComparablePath(b, os)) return true
    if (typeof this.ctx.platform.canonicalizePath === 'function') {
      try {
        const [ca, cb] = await Promise.all([
          this.ctx.platform.canonicalizePath(a),
          this.ctx.platform.canonicalizePath(b),
        ])
        return normalizeComparablePath(ca, os) === normalizeComparablePath(cb, os)
      } catch {
        return false
      }
    }
    return false
  }

  async saveTo(path: string): Promise<boolean> {
    return this.enqueueSave(() => this.runSaveTo(path))
  }

  private async runSaveTo(path: string): Promise<boolean> {
    try {
      const samePath = await this.isSameFilePath(this.filePath, path)
      // Always perform a live disk verification before any same-path write
      // (covering `none`, `keep-mine`, and `deleted` states) and fail closed
      // on read/permission errors so external modifications are never silently
      // overwritten (Issue #222 P1 #2 & P1 #3).
      let liveCheck: DiskChangeResult = { status: 'unchanged', fingerprint: null }
      if (samePath) {
        try {
          liveCheck = await inspectDiskChange(this.ctx.platform, path)
        } catch (e) {
          this.ctx.notify(
            'error',
            t('error.diskCheckFailed', {
              file: this.title(),
              error: e instanceof Error ? e.message : String(e),
            }),
          )
          return false
        }
      }
      if (
        decideSaveConflict(this.externalConflict, samePath, liveCheck.status, {
          acknowledgedFingerprint: this.acknowledgedFingerprint,
          liveFingerprint: liveCheck.fingerprint,
        }) === 'confirm-overwrite'
      ) {
        this.setExternalConflict('changed', liveCheck.fingerprint ?? this.conflictFingerprint)
        this.awaitingConflictConfirm = true
        let confirmed = false
        try {
          confirmed = await this.confirmDialog({
            title: t('notice.saveConflictTitle'),
            message: t('notice.saveConflictMessage', { file: this.title() }),
            confirmLabel: t('notice.saveConflictOverwrite'),
            cancelLabel: t('dialog.cancel'),
            tone: 'danger',
          })
        } finally {
          this.awaitingConflictConfirm = false
        }
        if (!confirmed) return false
      }

      if (this.splitBridge && !this.view.composing && !this.previewView?.composing) {
        this.splitBridge.flushPending()
      }
      // Capture the exact document snapshot handed to `writeTextFile` so edits
      // typed while the write is in flight stay dirty and keep crash recovery
      // intact (Issue #222 P1 #1).
      const snapshotDoc = this.view.state.doc
      const text = snapshotDoc.toString()
      await this.ctx.platform.writeTextFile(path, text)
      const prevPath = this.filePath
      const isNewPath = !samePath
      this.filePath = path
      this.savedDoc = snapshotDoc
      this.setExternalConflict('none')
      const stillClean = !this.disposed && this.view.state.doc.eq(snapshotDoc)
      cancelLiveOverlayTimer(path)
      if (prevPath && isNewPath) clearLiveOverlay(prevPath)
      if (isNewPath && !this.disposed) {
        this.view.dispatch({ effects: setDocPath.of(path) })
        if (this.previewView) {
          this.previewView.dispatch({
            effects: setDocPath.of(path),
            annotations: Transaction.addToHistory.of(false),
          })
        }
        if (this.metadataPersistTimer !== null) {
          clearTimeout(this.metadataPersistTimer)
          this.metadataPersistTimer = null
        }
        this.metadataDocId = null
        this.metadataLoadSeq++
        if (this.tableLayouts.hasAnyOverrides()) {
          this.enqueueTableLayoutsPersist()
        } else {
          void this.loadTableLayoutsForPath(path)
        }
      }
      if (stillClean) {
        // Unconditional: a snapshot write may still be in flight — the delete
        // must land after it in the chain; delete is a no-op when no files exist.
        this.recEnqueue(async () => {
          this.recMarkClean()
          const id = this.recSessionId
          if (id) await this.ctx.platform.deleteRecovery(id)
        })
      } else if (!this.disposed) {
        // Newer edits arrived while `writeTextFile` was in flight: preserve
        // unsaved recovery protection for the post-snapshot edits.
        this.scheduler.noteChange()
      }
      // Editing the keybindings file itself: reload on save.
      if (path === currentKeybindingsPath()) void reloadKeybindings()
      this.dirtyCached = !stillClean
      const wsRoot = getWorkspaceIndexRoot()
      if (wsRoot && typeof this.ctx.platform.mdIndexRefreshFile === 'function') {
        void refreshWorkspaceIndexFile(wsRoot, path, this.ctx.platform).finally(() => {
          if (!this.disposed && !this.dirtyCached && this.filePath === path) {
            clearLiveOverlay(path)
          }
        })
      } else if (stillClean) {
        clearLiveOverlay(path)
      }
      if (!stillClean && !this.disposed) {
        this.scheduleLiveOverlay()
      }
      this.emit('dirty')
      this.emit('title')
      if (isNewPath) this.emit('path')
      return true
    } catch (e) {
      this.ctx.notify(
        'error',
        t('error.save', { error: e instanceof Error ? e.message : String(e) }),
      )
      return false
    }
  }

  async save(): Promise<boolean> {
    return this.enqueueSave(async () => {
      if (!this.filePath) return this.runSaveAs()
      return this.runSaveTo(this.filePath)
    })
  }

  async saveAs(): Promise<boolean> {
    return this.enqueueSave(() => this.runSaveAs())
  }

  private async runSaveAs(): Promise<boolean> {
    let path: string | null = null
    try {
      path = await this.ctx.platform.saveMarkdownDialog(
        this.filePath ? baseName(this.filePath) : 'untitled.md',
        t('dialog.saveAs'),
        this.filePath ? null : getUi().workspaceRoot,
      )
    } catch (e) {
      this.ctx.notify(
        'error',
        t('error.save', { error: e instanceof Error ? e.message : String(e) }),
      )
      return false
    }
    if (path) return this.runSaveTo(path)
    return false
  }

  // ---- table layout sidecar persistence (ADR 0005, Issue #141) ----

  private currentTableKeysForPruning(): Set<string> | undefined {
    if (this.mode === 'split' && this.previewView) {
      return allTableKeysInState(this.previewView.state)
    }
    return allTableKeysInState(this.view.state)
  }

  private async loadTableLayoutsForPath(path: string): Promise<void> {
    const plat = this.ctx.platform
    if (
      typeof plat.metadataResolveDocument !== 'function' ||
      typeof plat.metadataReadingStateGet !== 'function'
    ) {
      return
    }
    const seq = ++this.metadataLoadSeq
    try {
      const ref = await plat.metadataResolveDocument(path, 'markdown')
      if (this.disposed || seq !== this.metadataLoadSeq || this.filePath !== path) return
      this.metadataDocId = ref.id
      const raw = await plat.metadataReadingStateGet(ref.id)
      if (this.disposed || seq !== this.metadataLoadSeq || this.filePath !== path) return
      this.tableLayouts.hydrateFromPersistence(raw)
    } catch {
      // Metadata unavailable or ungranted path — degrade silently to in-memory state.
    }
  }

  private scheduleTableLayoutsPersist(): void {
    if (this.disposed || !this.filePath) return
    if (this.metadataPersistTimer !== null) clearTimeout(this.metadataPersistTimer)
    this.metadataPersistTimer = setTimeout(() => {
      this.metadataPersistTimer = null
      this.enqueueTableLayoutsPersist()
    }, TABLE_LAYOUT_PERSIST_DEBOUNCE_MS)
  }

  private enqueueTableLayoutsPersist(): void {
    const path = this.filePath
    const plat = this.ctx.platform
    if (
      !path ||
      typeof plat.metadataResolveDocument !== 'function' ||
      typeof plat.metadataReadingStateSet !== 'function'
    ) {
      return
    }
    const validKeys = this.currentTableKeysForPruning()
    const payload = this.tableLayouts.snapshotForPersistence(validKeys)
    const cachedDocId = this.metadataDocId
    this.metadataWriteChain = this.metadataWriteChain.then(async () => {
      try {
        let docId = cachedDocId
        if (!docId) {
          const ref = await plat.metadataResolveDocument(path, 'markdown')
          docId = ref.id
          if (!this.disposed && this.filePath === path) {
            this.metadataDocId = docId
          }
        }
        await plat.metadataReadingStateSet(docId, payload)
      } catch {
        // Metadata unavailable or ungranted path — degrade silently to in-memory state.
      }
    })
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
      if (!exactDirty && this.filePath) {
        clearLiveOverlay(this.filePath)
      }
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
    if (this.docChangeListeners.size > 0) this.emitDocChanges(update.changes.desc)
    this.splitBridge?.handleSourceUpdate(update)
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
    this.scheduleLiveOverlay()
    this.scheduler.noteChange()
  }

  /** 500ms idle-debounced Live Overlay refresh (ADR 0017 §2.2, ADR 0001 §6).
   * Only resets a timer on keystroke; never stringifies or scans per keystroke. */
  private scheduleLiveOverlay(): void {
    if (this.disposed || !this.filePath) return
    const path = this.filePath
    scheduleLiveOverlayUpdate(
      path,
      () => {
        if (this.disposed || this.filePath !== path) return null
        if (this.view.state.doc.eq(this.savedDoc)) return null
        return this.view.state.doc.toString()
      },
      { os: this.ctx.platform.os },
    )
  }

  private onPreviewDocChanged(update: ViewUpdate): void {
    if (this.bulkLoading) return
    this.splitBridge?.handlePreviewUpdate(update)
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

  /** Let queued snapshot writes and deletions settle without retiring the live session. */
  pendingRecovery(): Promise<unknown> {
    return this.recChain
  }

  /** Process is leaving: end the session and wait for the chain so the
   * files are gone. */
  async recEndSessionForLeave(): Promise<void> {
    this.scheduler.reset()
    this.recEnqueue(async () => {
      const id = this.recSessionId
      if (!id) return
      await this.ctx.platform.endRecoverySession(id)
      this.recSessionId = null
      this.recMarkClean()
    })
    await this.recChain
  }

  /** An edit arrived after session cleanup had already reached the backend. */
  resumeRecoveryAfterLeave(): void {
    if (this.disposed || this.recSessionId) return
    this.recBeginSessionCycle()
    this.recEnqueue(() => this.flushRecovery())
  }

  /** Recovery-restore support for the shell's orphan flow: snapshot the
   * restored text under the live session, then retire the orphan. */
  /** Session-restore recovery merge (ADR 0004 §2.8 + ADR 0003): applies a
   * recovered orphan's text INTO this already-restored card — the document
   * becomes the recovered text, the saved version stays the disk text, so
   * the card is dirty exactly by the unsaved changes. No duplicate card. */
  applyRecoveredText(orphanId: string, recoveredText: string, diskText: string): void {
    this.bulkLoading = true
    this.splitBridge?.reset()
    try {
      this.view.dispatch({
        changes: { from: 0, to: this.view.state.doc.length, insert: recoveredText },
        annotations: Transaction.addToHistory.of(false),
      })
      if (this.previewView) {
        this.previewView.dispatch({
          changes: { from: 0, to: this.previewView.state.doc.length, insert: recoveredText },
          annotations: [splitSyncOrigin.of('source'), Transaction.addToHistory.of(false)],
        })
      }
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
    this.scheduleLiveOverlay()
    this.dirtyCached = true
    this.emit('dirty')
    this.emit('structure')
    this.emit('words')
    this.emitDocChanges(null)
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
