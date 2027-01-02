// Card interfaces (ADR 0004 §2.3): a card owns its content DOM and state;
// the shell renders only the outer containers. Cards never access each
// other — cooperation goes through shell services.

/** Events a card emits when shell-visible state changes. */
export interface CardEvent {
  type: 'title' | 'dirty' | 'words' | 'mode' | 'path' | 'structure' | 'annotations' | 'conflict'
}

import type {
  AnnotationColor,
  AnnotationKind,
  MdTaskItem,
  Platform,
  SshTargetInput,
} from '../platform/types'
import type { NotifyFn } from './uiStore'

/** What the shell hands a card at creation. The platform is injected (not
 * imported) so cards are testable with fakes; built-in modules use the same
 * interface third-party plugins will. */
export interface CardContext {
  platform: Platform
  notify: NotifyFn
  /** Returns the file path of the most recently focused Markdown card (`null`
   * if untitled), or `undefined` when no Markdown card is open. */
  lastMarkdownCardPath?(): string | null | undefined
  /** Inserts text at the cursor of the most recently focused Markdown card as
   * one undoable edit, restoring it from the shelf if needed, and focuses it. */
  insertIntoLastMarkdownCard?(text: string, opts?: { asBlock?: boolean }): boolean
  /** Opens a brand-new untitled Markdown card populated with `text` in split
   * mode (never mutates or overwrites any existing `.md` file). */
  openUntitledMarkdown?(text: string): Promise<void>
  /** Sends Markdown code text to the most recently active running local
   * terminal (or spawns a new one if none is running) using ADR 0010 4A safest
   * policy: never auto-executes; multi-line confirms via ConfirmDialog +
   * Bracketed Paste. */
  sendToTerminal?(code: string): Promise<boolean>
  /** Opens a resolved local document link through the shell (verifying grant
   * authorization first) and optionally jumps to a PDF page, EPUB spine/CFI,
   * or Markdown heading anchor. */
  openLink?(target: {
    path: string
    line?: number
    flash?: boolean
    page?: number
    spineIndex?: number
    cfi?: string
    heading?: string
  }): Promise<void>
  /** Confirms via ConfirmDialog and creates a missing Markdown note inside an
   * authorized directory, then opens it (ADR 0017 §2.1 Decision 1A). */
  createAndOpenLink?(target: {
    path: string
    displayName: string
    initialTitle: string
    heading?: string
  }): Promise<boolean>
  /** Requests closing this card through the shell (honoring dirty / close guards). */
  requestClose?(): Promise<boolean>
  /** Opens or creates the daily note for `YYYY-MM-DD` inside the active workspace (ADR 0017). */
  openDailyNote?(dateKey: string): Promise<void>
  /** Opens or focuses a workspace Markdown file and jumps to a 1-based line with flash. */
  openFileAtLine?(path: string, line: number): Promise<void>
  /** Safely toggles a task checkbox using dual-path open-CM6 / closed-Rust write-back (ADR 0017). */
  toggleTask?(task: MdTaskItem): Promise<boolean>
}

/** Creation input. `path` null ⇒ untitled / not file-backed; `text` is
 * optional pre-loaded content (untitled, recovery restore, or tests — when
 * omitted for a file-backed card, the card kind's `create` reads the file
 * itself); `savedText` marks a recovery restore — the saved version is what
 * is on disk, not the snapshot. */
export interface CardInput {
  path: string | null
  text?: string
  savedText?: string
  /** dev-configured or restored initial mode for markdown cards. */
  initialMode?: 'hybrid' | 'source' | 'split'
  /** Restored split pane width/height ratio in `[0.2, 0.8]` for markdown split mode. */
  splitRatio?: number
  /** Restored relative pane orientation for markdown split mode (Issue #110). */
  splitLayout?: 'left-right' | 'top-bottom' | 'right-left' | 'bottom-top'
  /** True when recreating a card during session restore; file-backed readers
   * fail fast if the file is missing/inaccessible so restoreSession drops it. */
  restore?: boolean
  /** Initial working directory for session cards (e.g. local terminal). */
  cwd?: string
  /** SSH remote target when opening a terminal card in SSH mode (ADR 0018). */
  sshTarget?: SshTargetInput
  /** Optional initial `YYYY-MM-DD` date for singleton calendar tool cards (ADR 0017). */
  initialDate?: string
  /** Optional target descriptor when opening a lazy Git Diff card (ADR 0023). */
  gitDiffTarget?: {
    workspaceRoot: string
    relPath: string
    staged: boolean
    commitSha?: string
    commitTitle?: string
  }
}

// Declared for later steps (structure sidebar, bookmarks, suspend/resume,
// snapshots) — no implementation in v0.3 step 1.
export interface StructureNode {
  title: string
  children?: StructureNode[]
  /** Heading level 1–6 (markdown cards); absent for other kinds. */
  level?: 1 | 2 | 3 | 4 | 5 | 6
  /** 1-based source line of the heading — what `locate` consumes (markdown). */
  line?: number
  /** 1-based page number — what `locate` consumes (PDF/reader cards). */
  page?: number
  /** 0-based spine index — what `locate` consumes (EPUB reader cards). */
  spineIndex?: number
  /** Optional `#id` fragment within an EPUB chapter. */
  fragment?: string
  /** 0-based worksheet index for CSV/Excel table cards (ADR 0019). */
  sheetIndex?: number
  /** Stable node ID for mind map cards (ADR 0021). */
  nodeId?: string
}
export interface CardAnnotationItem {
  id: string
  kind: AnnotationKind
  color: AnnotationColor
  /** 1-based PDF page number (or 1-based EPUB chapter index `spineIndex + 1`). */
  page: number
  /** 0-based EPUB spine index when the card is an EPUB reader. */
  spineIndex?: number
  /** Human-readable chapter title for EPUB annotations (optional). */
  chapterTitle?: string
  /** EPUB Canonical Fragment Identifier for precise scroll/highlight jump. */
  cfi?: string
  quote: string
  note: string
  /** True when the underlying file changed and quote relocation failed. */
  unlocated?: boolean
}

export interface SearchHighlightLocation {
  query: string
  caseSensitive?: boolean
  wholeWord?: boolean
}

export type CardLocation = {
  line?: number
  /** Target Markdown heading title or slug to resolve and scroll to (ADR 0017). */
  heading?: string
  /** Target `YYYY-MM-DD` date for the calendar tool card (ADR 0017). */
  date?: string
  /** Briefly flash the target line upon locating. */
  flash?: boolean
  page?: number
  /** 0-based EPUB spine index — what `locate` consumes for EPUB reader cards. */
  spineIndex?: number
  /** 0-based worksheet index — what `locate` consumes for CSV/Excel table cards (ADR 0019). */
  sheetIndex?: number
  /** EPUB CFI string for precise chapter-internal location. */
  cfi?: string
  fragment?: string
  fraction?: number
  annotationId?: string
  searchHighlight?: SearchHighlightLocation
  /** Target node ID for mind map cards (ADR 0021). */
  nodeId?: string
}
export type SuspendedState = unknown

export interface CardFindCapability {
  open(): boolean
  next(): boolean
  previous(): boolean
}

export interface CardInstance {
  /** Card kind identifier, matching CardKindDefinition.kind (e.g. 'markdown'). */
  readonly kind: string

  /** The card manages everything inside the container itself. */
  mount(container: HTMLElement): void
  unmount(): void
  focus(): void

  /** Backing file path, or null when untitled / not file-backed. */
  path(): string | null
  /** Rebinds an open card's backing path after an in-app file or ancestor-folder rename (Issue #316). */
  rebindPath?(newPath: string): void
  title(): string
  /** Cheap dirty flag for UI repaints and aggregate shell checks (e.g.
   * window edited dot). Implementations must not do whole-document work
   * here — a brief debounce lag (such as Markdown's idle recompute after
   * undo-back-to-saved) is allowed. */
  dirty(): boolean
  save?(): Promise<boolean>
  saveAs?(): Promise<boolean>

  /** Optional title-bar action slot rendered inside `.wb-card-titlebar` before
   * window controls. Cards own this DOM; returns a cleanup callback (Issue #339). */
  mountTitleBarActions?(el: HTMLElement): () => void

  /** Optional bottom bar content rendered inside `.wb-card-bottombar`.
   * Cards that omit this render no bottom bar. Returns a cleanup callback. */
  mountBottomBar?(el: HTMLElement): () => void

  // Optional — declared now, implemented by later steps/kinds:
  structure?(): StructureNode[]
  annotations?(): CardAnnotationItem[]
  locate?(location: CardLocation): void
  /** Optional in-card find (⌘F / ⌘G / ⇧⌘G dispatch to the focused card). */
  find?: CardFindCapability
  suspend?(): SuspendedState
  resume?(state: SuspendedState): void
  snapshot?(): Promise<ImageBitmap | null>
  /** Flush any pending debounced persistence (e.g. reading state) before exit. */
  flush?(): Promise<void> | void
  /** Optional card-specific close confirmation (e.g. active foreground process
   * in a terminal session). Returning `false` aborts closing. */
  confirmClose?(): Promise<boolean>

  dispose(): void
  /** Subscribe to shell-visible state changes; returns an unsubscribe. */
  onChange(listener: (event: CardEvent) => void): () => void
}
