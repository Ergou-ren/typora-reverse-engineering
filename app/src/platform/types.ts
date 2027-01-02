export interface DevConfig {
  openPath: string | null
  bench: boolean
  mode: 'hybrid' | 'source' | 'split' | null
  debugCommands: boolean
  /** Dev-only workspace folder (`WORKBENCH_WORKSPACE`). */
  workspace: string | null
  /** Dev-only locale override (`WORKBENCH_LANG`). */
  lang: string | null
}

export type PlatformOS = 'mac' | 'windows' | 'linux'

export type MenuItemSpec =
  | {
      kind: 'command'
      id: string
      title: string
      accelerator: string | null
      /** When defined, renders as a native CheckMenuItem with this checked state. */
      checked?: boolean
    }
  | { kind: 'predefined'; name: string; title?: string }
  | { kind: 'separator' }

export interface MenuSpec {
  submenus: { title: string; items: MenuItemSpec[] }[]
}

export interface Platform {
  readonly kind: 'tauri' | 'browser'
  readonly os: PlatformOS
  readTextFile(path: string): Promise<string>
  writeTextFile(path: string, text: string): Promise<void>
  /** Atomically creates a UTF-8 text file only when the path does not yet
   * exist (`O_CREAT | O_EXCL` / `CREATE_NEW`). Returns `true` if created,
   * `false` if any file already existed (never overwrites existing bytes). */
  createTextFileIfAbsent(path: string, text: string): Promise<boolean>
  /** Atomically writes raw binary bytes (e.g. exported PNG) to a granted path. */
  writeBinaryFile(path: string, bytes: Uint8Array): Promise<void>
  /** Reads plain text from the system clipboard, or null if unavailable. */
  readClipboardText(): Promise<string | null>
  /** Writes plain text to the system clipboard; returns true on success. */
  writeClipboardText(text: string): Promise<boolean>
  /** Opens a native file picker; returns the chosen path or null. */
  openMarkdownDialog(title?: string): Promise<string | null>
  /** The native picker uses initialDirectory only if already granted. */
  saveMarkdownDialog(
    suggestedName: string,
    title?: string,
    initialDirectory?: string | null,
  ): Promise<string | null>
  /** Opens a native save picker for exports; docPath sets the default
   * directory to the document's folder when given. */
  saveExportDialog(
    suggestedName: string,
    extension: string,
    docPath: string | null,
    title?: string,
  ): Promise<string | null>
  /** Opens a native picker for a JSON import file; returns the chosen path or null. */
  openJsonDialog(title?: string): Promise<string | null>
  /** Milliseconds elapsed since the process started (Tauri) or module load (browser). */
  startupElapsedMs(): Promise<number>
  /** Dev-only config: startup file, typing benchmark, initial mode. */
  devConfig(): Promise<DevConfig>
  /** Reads keybindings.json; text is null when the file doesn't exist. */
  readKeybindings(): Promise<{ path: string; text: string | null }>
  /** Ensures keybindings.json exists (writes a template); returns its path. */
  openKeybindingsFile(): Promise<string>
  /** Writes keybindings.json atomically (canonical, no comments). */
  writeKeybindings(text: string): Promise<string>
  /** Opens or focuses the preferences window. */
  openPreferences(title: string): Promise<void>
  /** Reads settings.json (validated, defaults filled) as a JSON string. */
  settingsGet(): Promise<string>
  /** Merges a patch into settings.json; returns the validated settings. */
  settingsSet(patch: string): Promise<string>
  /** Broadcasts an app-level event to all windows. */
  emitAppEvent(name: string, payload: unknown): Promise<void>
  /** Subscribes to an app-level event broadcast from any window. */
  onAppEvent(name: string, cb: (payload: unknown) => void): () => void
  /** Installs the native menu from a spec. */
  setMenu(spec: MenuSpec): Promise<void>
  /** Updates the checked state of an existing CheckMenuItem in place. */
  setMenuItemChecked(id: string, checked: boolean): Promise<void>
  /** Subscribes to menu item clicks; callback receives the command id. */
  onMenuCommand(cb: (id: string) => void): () => void
  /** Builds a wbimg: URL for a local absolute image path; null when unsupported. */
  localImageUrl(path: string): string | null
  /** Builds a wbfile: URL for a local absolute PDF path; null when unsupported. */
  pdfFileUrl(path: string): string | null
  /** Opens a granted `.epub` archive and returns its metadata, spine, and TOC (ADR 0016). */
  epubOpen(path: string): Promise<EpubBookMeta>
  /** Streams a single EPUB chapter's XHTML by 0-based spine index (ADR 0016). */
  epubReadChapter(path: string, spineIndex: number): Promise<EpubChapterContent>
  /** Builds a read-only `wbepub:` asset URL for an entry inside a granted `.epub`; null when unsupported. */
  epubAssetUrl(epubPath: string, entryPath: string): string | null
  /** Sets the native window title and document-edited indicator. */
  setDocumentState(title: string, edited: boolean): Promise<void>
  /** Shows the unsaved-changes dialog; resolves to the user's choice. */
  /** Native two-button confirmation; false means cancel/close. */
  confirmDialog(message: string, confirmLabel: string, cancelLabel: string): Promise<boolean>
  confirmUnsaved(labels: {
    message: string
    save: string
    dontSave: string
    cancel: string
  }): Promise<'save' | 'discard' | 'cancel'>
  /** After user confirmation: actually close the window or quit the app. */
  finishLeave(kind: 'close' | 'quit'): Promise<void>
  /** Subscribes to close/quit interception events. */
  onCloseRequested(cb: (kind: 'close' | 'quit') => void): () => void
  /** Begins a recovery session; returns its id (ADR 0003). */
  beginRecoverySession(): Promise<string>
  /** Ends a session: deletes snapshot+meta+lock and releases the lock. */
  endRecoverySession(id: string): Promise<void>
  /** Writes a dirty-document snapshot for the session. */
  writeRecovery(id: string, text: string, path: string | null): Promise<void>
  /** Copies image bytes into the document's assets/ folder; returns the
   * relative `assets/<name>` path. `fileName` null ⇒ pasted data. */
  importImage(
    docPath: string,
    bytes: Uint8Array,
    fileName: string | null,
    mime: string,
  ): Promise<string>
  /** Reads bytes + MIME for a local image associated with an authorized
   * document (for embedded HTML export without widening CSP connect-src). */
  readDocImage(docPath: string, imagePath: string): Promise<{ bytes: Uint8Array; mime: string }>
  /** Deletes snapshot+meta but keeps the session lock (document is clean). */
  deleteRecovery(id: string): Promise<void>
  /** Lists orphaned snapshots, newest first. */
  listOrphanedRecovery(): Promise<OrphanedRecovery[]>
  /** Reads a snapshot; grants the original path so it can be saved. */
  readRecovery(id: string): Promise<{ text: string; path: string | null }>
  /** Shows the orphaned-snapshot dialog; resolves to the user's choice. */
  confirmRecovery(args: {
    message: string
    recover: string
    discard: string
    later: string
  }): Promise<'recover' | 'discard' | 'later'>
  /** Subscribes to the window losing focus (recovery blur flush). */
  onWindowBlur(cb: () => void): () => void
  /** Opens a native folder picker; grants the directory. */
  openFolderDialog(title?: string): Promise<string | null>
  /** Lists a granted directory: folders first, then case-insensitive name;
   * dotfiles and node_modules skipped, files filtered to `extensions`. */
  listDir(path: string, extensions: string[]): Promise<FsDirEntry[]>
  /** Creates a directory at a granted path (refuses to overwrite existing entries). Returns canonical path. */
  createDir(path: string): Promise<string>
  /** Renames a granted file or folder (refuses workspace root or clobbering distinct target). Returns canonical new path. */
  renameEntry(from: string, to: string): Promise<string>
  /** Copies a granted file or folder into `destDir` with collision-safe unique naming. Returns canonical created path. */
  copyEntry(src: string, destDir: string, destName?: string | null): Promise<string>
  /** Moves a granted file or folder safely to the OS Trash / Recycle Bin (refuses workspace root). */
  trashEntry(path: string): Promise<void>
  /** Reveals a granted file or folder in the OS file manager (Finder / Explorer / xdg-open). */
  revealInFileManager(path: string): Promise<void>
  /** Recursive workspace watch (replaces the previous one). */
  watchWorkspace(dir: string): Promise<void>
  /** Watches an open document's file for external changes. */
  watchFile(path: string): Promise<void>
  unwatchFile(path: string): Promise<void>
  /** Compares the file on disk with the fingerprint of the version our
   * reads/writes are based on. */
  checkDiskChange(path: string): Promise<'unchanged' | 'changed' | 'deleted'>
  /** Richer disk-change check returning both status and content fingerprint
   * (`"<size>:<sha256>"` when file exists) so "Keep mine" stays bound to the
   * exact external revision the user acknowledged (Issue #222). */
  checkDiskChangeDetail?(
    path: string,
  ): Promise<{ status: 'unchanged' | 'changed' | 'deleted'; fingerprint: string | null }>
  /** Canonical path (symlinks resolved) — keeps tree/card/event paths comparable. */
  canonicalizePath(path: string): Promise<string>
  /** True when `path` is within a user-granted file or workspace directory. */
  isPathGranted(path: string): Promise<boolean>
  /** Opens an external `http:` or `https:` URL in the system default browser. */
  openExternalUrl(url: string): Promise<void>
  /** Captures a webview rect (logical CSS px, webview-relative) as PNG
   * bytes. Throws on platforms without snapshot support — the shelf falls
   * back to the icon tile. */
  snapshotRect(x: number, y: number, w: number, h: number): Promise<Uint8Array<ArrayBuffer>>
  /** Debounced filesystem events from all watchers. */
  onFsChanged(cb: (paths: string[], kinds: string[]) => void): () => void
  /** Lists workspace files (respects .gitignore, skips hidden dirs). */
  listWorkspaceFiles(root: string, extensions: string[]): Promise<WorkspaceFileEntry[]>
  /** Starts an on-demand workspace search; results stream via events. */
  searchWorkspace(
    requestId: number,
    root: string,
    query: string,
    opts: { caseSensitive: boolean; regex: boolean; wholeWord: boolean },
    excludePaths: string[],
  ): Promise<void>
  /** Persists the session JSON (Rust drops ungranted paths). */
  sessionSave(json: string): Promise<void>
  /** Loads the session JSON; null when missing/corrupt/old-version. */
  sessionLoad(): Promise<string | null>
  /** Clamps window geometry to current monitors and applies it. */
  restoreWindowGeometry(x: number, y: number, w: number, h: number): Promise<void>
  /** Native window frame in logical points (webview screenX/Y is unreliable). */
  windowGeometry(): Promise<{ x: number; y: number; w: number; h: number }>
  onSearchResult(cb: (payload: SearchResultEvent) => void): () => void
  onSearchDone(cb: (payload: SearchDoneEvent) => void): () => void
  onSearchError(cb: (payload: SearchErrorEvent) => void): () => void
  /** Resolves a granted document path to its metadata id (ADR 0005). */
  metadataResolveDocument(path: string, kind: string): Promise<MetadataDocumentRef>
  /** Subscribes to background SHA-256 reconciliation updates for resolved documents. */
  onMetadataDocumentUpdated(cb: (payload: MetadataDocumentUpdatedEvent) => void): () => void
  /** Reads persisted reading state (page/zoom/scroll) for a document. */
  metadataReadingStateGet(documentId: string): Promise<unknown | null>
  /** Persists reading state JSON for a document. */
  metadataReadingStateSet(documentId: string, json: unknown): Promise<void>
  /** Lists PDF (v1) annotations for a document, ordered by page then creation time. */
  metadataAnnotationsList(documentId: string): Promise<AnnotationRecord[]>
  /** Creates or updates a PDF (v1) annotation (ADR 0005, ADR 0009 §2.4). */
  metadataAnnotationUpsert(annotation: AnnotationUpsertInput): Promise<AnnotationRecord>
  /** Lists EPUB (v2) annotations for a document, ordered by chapter then creation time. */
  metadataEpubAnnotationsList(documentId: string): Promise<AnnotationRecord<AnnotationAnchorV2>[]>
  /** Creates or updates an EPUB (v2) annotation (ADR 0016 §2.3). */
  metadataEpubAnnotationUpsert(
    annotation: AnnotationUpsertInput<AnnotationAnchorV2>,
  ): Promise<AnnotationRecord<AnnotationAnchorV2>>
  /** Deletes an annotation by id. */
  metadataAnnotationDelete(id: string): Promise<void>
  /** Exports one PDF document's annotations, or all annotated PDFs when null. */
  metadataExportAnnotations(documentId: string | null): Promise<AnnotationExportFile>
  /** Imports a workbench-annotations JSON payload. */
  metadataImportAnnotations(json: string): Promise<AnnotationImportResult>
  /** Lists stale metadata document ids eligible for manual cleanup. */
  metadataCleanupCandidates(): Promise<string[]>
  /** Deletes the confirmed stale metadata snapshot after user confirmation; returns the count. */
  metadataCleanupDocuments(documentIds: string[]): Promise<number>
  /** Lists 0-based page indices already indexed in `pdf_text` for `documentId`. */
  metadataPdfTextStatus(documentId: string): Promise<number[]>
  /** Upserts a batch of normalized PDF page texts into `pdf_text` / `pdf_text_fts`. */
  metadataPdfTextUpsertBatch(documentId: string, pages: PdfTextPageInput[]): Promise<void>
  /** Searches indexed PDF page text (FTS5) and PDF annotations (quotes + notes). */
  metadataSearchPdf(query: string, options: PdfSearchOptions): Promise<PdfSearchResponse>
  /** Triggers background plain-text extraction and FTS5 indexing for an EPUB document. */
  metadataEpubIndexDocument(documentId: string, path: string): Promise<void>
  /** Searches indexed EPUB chapter text (FTS5) and EPUB annotations (quotes + notes). */
  metadataSearchEpub(query: string, options: PdfSearchOptions): Promise<EpubSearchResponse>
  /** Checks for an OTA update via Rust `tauri-plugin-updater` (ADR 0014). */
  updaterCheck(): Promise<UpdateInfo | null>
  /** Downloads & verifies the pending update package (emits `onUpdaterProgress`). */
  updaterDownload(): Promise<void>
  /** Installs the verified update package and restarts the app. */
  updaterInstallAndRestart(): Promise<void>
  /** Subscribes to throttled download progress events from Rust. */
  onUpdaterProgress(cb: (payload: UpdateProgressEvent) => void): () => void
  /** Spawns a local PTY terminal session in Rust (ADR 0010). */
  terminalSpawn(
    opts: TerminalSpawnOptions,
    onOutput: (event: TerminalOutputEvent) => void,
  ): Promise<TerminalSessionInfo>
  /** Spawns an SSH remote terminal session via system `ssh` + PTY in Rust (ADR 0018). */
  terminalSpawnSsh(
    opts: SshSpawnOptions,
    onOutput: (event: TerminalOutputEvent) => void,
  ): Promise<TerminalSessionInfo>
  /** Lists non-wildcard hosts parsed read-only from `$HOME/.ssh/config` (ADR 0018). */
  sshListConfigHosts(): Promise<SshConfigHost[]>
  /** Lists password-free SSH bookmarks saved in `ssh-hosts.json` (ADR 0018). */
  sshSavedHostsList(): Promise<SshSavedHost[]>
  /** Creates or updates a password-free SSH bookmark in `ssh-hosts.json` (ADR 0018). */
  sshSavedHostUpsert(input: SshSavedHostInput): Promise<SshSavedHost>
  /** Deletes a password-free SSH bookmark by id; returns true if removed (ADR 0018). */
  sshSavedHostDelete(id: string): Promise<boolean>
  /** Re-attaches to an existing terminal session, returning its 1 MiB replay snapshot. */
  terminalAttach(
    sessionId: string,
    onOutput: (event: TerminalOutputEvent) => void,
  ): Promise<TerminalAttachResult>
  /** Writes UTF-8 input to a running terminal session's PTY stdin. */
  terminalWrite(sessionId: string, data: string): Promise<void>
  /** Resizes a running terminal session's PTY dimensions. */
  terminalResize(sessionId: string, cols: number, rows: number): Promise<void>
  /** Checks whether the session currently has an active foreground child process. */
  terminalHasForegroundProcess(sessionId: string): Promise<TerminalForegroundInfo>
  /** Terminates a terminal session's process tree, reaps it, and removes it. */
  terminalKill(sessionId: string): Promise<void>
  /** Lists all running and exited-uncleaned terminal sessions. */
  terminalList(): Promise<TerminalSessionInfo[]>
  /** Incrementally syncs the workspace derived Markdown link/task SQLite v5 index (ADR 0017). */
  mdIndexSyncWorkspace(workspaceRoot: string): Promise<MdIndexSyncStats>
  /** Refreshes or removes one Markdown file inside the derived workspace index. */
  mdIndexRefreshFile(workspaceRoot: string, path: string): Promise<boolean>
  /** Lists indexed Markdown files with titles and headings for completion & navigation. */
  mdIndexFiles(workspaceRoot: string): Promise<MdIndexedFileInfo[]>
  /** Queries backlinks pointing to `targetPath` from indexed Markdown files in `workspaceRoot`. */
  mdIndexBacklinks(workspaceRoot: string, targetPath: string): Promise<MdBacklinkItem[]>
  /** Queries tasks and per-date task counts across indexed Markdown files in `workspaceRoot`. */
  mdIndexTasks(workspaceRoot: string, filter?: MdTasksFilter): Promise<MdTasksQueryResult>
  /** Safely toggles a closed Markdown file's task checkbox with SHA-256 line-hash guard. */
  toggleMarkdownTask(
    path: string,
    line: number,
    expectedChecked: boolean,
    expectedLineHash: string,
  ): Promise<ToggleMarkdownTaskResult>
  /** Subscribes to Rust `md-index-updated` events emitted after sync/watcher/toggle updates. */
  onMdIndexUpdated(cb: (workspaceRoot: string) => void): () => void
  /** Opens a granted `.csv`/`.tsv`/`.xlsx`/`.xls`/`.ods` table session in Rust (ADR 0019). */
  tableOpen(path: string): Promise<TableOpenInfo>
  /** Reads a bounded viewport slice from an open table session (never transfers 100k rows at once). */
  tableReadWindow(
    sessionId: string,
    sheetIndex: number,
    rowOffset: number,
    rowLimit: number,
    colOffset: number,
    colLimit: number,
  ): Promise<TableWindowResult>
  /** Applies sort/filter query to a sheet and returns the matched count plus initial viewport page. */
  tableQuery(sessionId: string, query: TableQuerySpec): Promise<TableQueryResult>
  /** Mutates a cell, row, or column in an editable table session and returns updated metadata. */
  tableMutate(sessionId: string, mutation: TableMutation): Promise<TableMutateResult>
  /** Atomically saves `.csv`/`.tsv` or pure-data `.xlsx` in place; rejects formula `.xlsx` with `FORMULA_OVERWRITE_BLOCKED`. */
  tableSave(sessionId: string): Promise<TableSaveResult>
  /** Atomically exports a table session to a granted destination path (`.xlsx` pure values or `.csv`/`.tsv`). */
  tableSaveAs(
    sessionId: string,
    destPath: string,
    options?: TableSaveAsOptions,
  ): Promise<TableSaveResult>
  /** Releases a table session handle and its Rust-side buffers/indexes. */
  tableClose(sessionId: string): Promise<boolean>
  /** Inspects Git repository status, branch, ahead/behind, staged/working changes & recent commits (ADR 0023). */
  gitStatus(workspaceRoot: string): Promise<GitStatusResult>
  /** Initializes a new Git repository inside a granted workspace root (ADR 0023). */
  gitInit(workspaceRoot: string): Promise<GitStatusResult>
  /** Stages relative paths (or all changes when `paths` is empty) in a granted repo (ADR 0023). */
  gitStage(workspaceRoot: string, paths: string[]): Promise<void>
  /** Unstages relative paths (or all staged files when `paths` is empty) in a granted repo (ADR 0023). */
  gitUnstage(workspaceRoot: string, paths: string[]): Promise<void>
  /** Discards working-tree edits or removes untracked paths inside a granted repo (ADR 0023). */
  gitDiscard(workspaceRoot: string, paths: string[]): Promise<void>
  /** Commits staged changes (or amends HEAD when `amend` is true) in a granted repo (ADR 0023). */
  gitCommit(workspaceRoot: string, message: string, amend?: boolean): Promise<GitCommitSummary>
  /** Lists local Git branches in a granted repo (ADR 0023). */
  gitBranches(workspaceRoot: string): Promise<GitBranchInfo[]>
  /** Safely checks out an existing local branch in a granted repo (ADR 0023). */
  gitCheckoutBranch(workspaceRoot: string, name: string): Promise<void>
  /** Creates a new local branch from HEAD (and optionally checks it out) in a granted repo (ADR 0023). */
  gitCreateBranch(workspaceRoot: string, name: string, checkout?: boolean): Promise<GitBranchInfo>
  /** Fetches remote tracking refs for the active branch with bounded auth retries (ADR 0023). */
  gitFetch(workspaceRoot: string): Promise<GitSyncResult>
  /** Performs a safe fast-forward pull for the active branch (ADR 0023). */
  gitPull(workspaceRoot: string): Promise<GitSyncResult>
  /** Pushes the active branch to its remote with bounded auth retries (ADR 0023). */
  gitPush(workspaceRoot: string): Promise<GitSyncResult>
  /** Computes structured diff hunks for a repo-relative file (staged or working tree) (ADR 0023). */
  gitFileDiff(workspaceRoot: string, relPath: string, staged: boolean): Promise<GitFileDiffResult>
  /** Appends a normalized repo-relative pattern to `<workspaceRoot>/.gitignore` idempotently (Issue #330). */
  gitIgnoreAppend(workspaceRoot: string, pattern: string): Promise<GitIgnoreAppendResult>
  /** Soft-resets HEAD to HEAD~1, preserving committed changes in the staging area (Issue #330). */
  gitUndoLastCommit(workspaceRoot: string): Promise<GitUndoCommitResult>
  /** Returns paginated commit log entries from HEAD (ADR 0023 Phase 2, Issue #359). */
  gitLog(workspaceRoot: string, skip?: number, limit?: number): Promise<GitLogResult>
  /** Returns changed files and optional side-by-side diff for a historical commit (Issue #359). */
  gitCommitDiff(
    workspaceRoot: string,
    sha: string,
    relPath?: string | null,
  ): Promise<GitCommitDiffResult>
  /** Lists all stash entries in a granted Git repository (Issue #359). */
  gitStashList(workspaceRoot: string): Promise<GitStashEntry[]>
  /** Saves current working-tree changes into a new stash entry (Issue #359). */
  gitStashSave(
    workspaceRoot: string,
    message?: string | null,
    includeUntracked?: boolean,
  ): Promise<GitStashEntry>
  /** Applies a stash entry to the working tree without dropping it (Issue #359). */
  gitStashApply(workspaceRoot: string, index: number): Promise<void>
  /** Applies and drops a stash entry atomically on success (Issue #359). */
  gitStashPop(workspaceRoot: string, index: number): Promise<void>
  /** Permanently drops a stash entry by index (Issue #359). */
  gitStashDrop(workspaceRoot: string, index: number): Promise<void>
  /** Stages a single diff hunk from working tree into the Git index (Issue #359). */
  gitStageHunk(workspaceRoot: string, relPath: string, hunkIndex: number): Promise<void>
  /** Unstages a single diff hunk from the Git index back toward HEAD (Issue #359). */
  gitUnstageHunk(workspaceRoot: string, relPath: string, hunkIndex: number): Promise<void>
  /** Discards a single diff hunk from the working tree back to the index (Issue #359). */
  gitDiscardHunk(workspaceRoot: string, relPath: string, hunkIndex: number): Promise<void>
  /** Probes local installation & login state of Antigravity CLI (`agy`) without shell invocation (ADR 0025). */
  antigravityProbe(): Promise<AntigravityProbeResult>
  /** Spawns `agy acp --stdio --sandbox` in a granted workspace and opens/creates an ACP session (ADR 0025). */
  antigravityConnect(workspaceRoot: string): Promise<AntigravityConnectResult>
  /** Cleanly cancels active work and terminates the active Antigravity ACP subprocess (ADR 0025). */
  antigravityDisconnect(): Promise<void>
  /** Creates a new ACP session inside the granted workspace (ADR 0025). */
  antigravitySessionNew(workspaceRoot: string): Promise<AntigravitySessionSummary>
  /** Lists ACP sessions for the granted workspace (ADR 0025). */
  antigravitySessionList(workspaceRoot: string): Promise<AntigravitySessionSummary[]>
  /** Loads/resumes a historical ACP session inside the granted workspace (ADR 0025 Phase 2, Issue #358). */
  antigravitySessionLoad(
    workspaceRoot: string,
    sessionId: string,
  ): Promise<AntigravitySessionLoadResult>
  /** Updates dynamic ACP session model and/or mode selection (ADR 0025 Phase 2, Issue #358). */
  antigravitySetConfig(
    workspaceRoot: string,
    sessionId: string,
    config: { modelId?: string | null; modeId?: string | null },
  ): Promise<void>
  /** Starts a streaming prompt turn with optional validated `@file` attachments (ADR 0025). */
  antigravityPromptStart(
    workspaceRoot: string,
    sessionId: string,
    prompt: string,
    fileRefs?: AntigravityFileRef[],
  ): Promise<AntigravityPromptResult>
  /** Cancels the currently running turn in `sessionId` via ACP `session/cancel` (ADR 0025). */
  antigravityPromptCancel(sessionId: string): Promise<void>
  /** Replies to a pending ACP `session/request_permission` prompt (ADR 0025). */
  antigravityRespondPermission(
    requestId: string,
    decision: AntigravityPermissionDecision,
  ): Promise<void>
  /** Subscribes to structured `antigravity-event` streaming notifications from Rust (ADR 0025). */
  onAntigravityEvent(cb: (event: AntigravityEvent) => void): () => void
  /** Probes whether `codex` CLI is installed and returns its version/path & available installers (ADR 0024). */
  codexProbe(): Promise<CodexProbeResult>
  /** Starts an allowlisted Codex CLI installation (`npm` or `brew`), streaming progress on `codex-event` (ADR 0024). */
  codexInstall(method: CodexInstallMethod): Promise<CodexInstallStarted>
  /** Cancels any active Codex CLI installation and reaps the child process (ADR 0024). */
  codexCancelInstall(): Promise<void>
  /** Connects to a workspace-scoped `codex app-server` child process (ADR 0024). */
  codexConnect(workspaceRoot: string): Promise<CodexConnectionInfo>
  /** Cleanly disconnects and reaps the active `codex app-server` child process (ADR 0024). */
  codexDisconnect(): Promise<void>
  /** Lists available models reported by the connected `codex app-server` (`model/list`, ADR 0024). */
  codexModelList(): Promise<CodexModelInfo[]>
  /** Lists Codex threads scoped to the granted workspace root (ADR 0024). */
  codexThreadList(workspaceRoot: string): Promise<CodexThreadSummary[]>
  /** Starts a new Codex thread scoped to the granted workspace root (ADR 0024). */
  codexThreadStart(workspaceRoot: string): Promise<CodexThreadSummary>
  /** Starts a Codex turn with prompt text, validated workspace context files, model & approval policy. */
  codexTurnStart(
    threadId: string,
    input: string,
    contextFiles: CodexContextFile[],
    model?: string,
    approvalPolicy?: CodexApprovalPolicy,
  ): Promise<CodexTurnStartResult>
  /** Interrupts an active Codex turn (ADR 0024). */
  codexTurnInterrupt(threadId: string, turnId?: string): Promise<void>
  /** Responds to a Server -> Client Codex approval request (ADR 0024). */
  codexRespondApproval(requestId: string, decision: CodexApprovalDecision): Promise<void>
  /** Subscribes to structured `codex-event` updates streamed from Rust (ADR 0024). */
  onCodexEvent(cb: (event: CodexEvent) => void): () => void
}

export interface WorkspaceFileEntry {
  path: string
  relPath: string
  name: string
}

export interface SearchMatch {
  line: string
  lineNumber: number
  /** UTF-16 code-unit offsets relative to `line`. */
  ranges: [number, number][]
  /** Legacy alias for `clippedStart`. */
  clipped?: boolean
  clippedStart?: boolean
  clippedEnd?: boolean
  /** UTF-16 code-unit offset where `line` starts in the full source line. */
  snippetOffset?: number
}

export interface SearchResultEvent {
  requestId: number
  path: string
  matches: SearchMatch[]
  totalInFile: number
  total?: number
}

export interface SearchDoneEvent {
  requestId: number
  files: number
  matches: number
  truncated: boolean
}

export interface SearchErrorEvent {
  requestId: number
  error: string
}

export interface FsDirEntry {
  name: string
  path: string
  isDir: boolean
}

export interface OrphanedRecovery {
  id: string
  path: string | null
  title: string
  savedAt: number
  diskChanged: boolean
  diskMissing: boolean
}

export interface MetadataDocumentRef {
  id: string
  possiblyOutdated: boolean
}

export interface MetadataDocumentUpdatedEvent {
  id: string
  previousId: string
  path: string
  possiblyOutdated: boolean
}

export type AnnotationKind = 'highlight' | 'note'
export type AnnotationColor = 'yellow' | 'green' | 'blue' | 'pink'
export type PdfRect = [number, number, number, number]

export interface AnnotationAnchorV1 {
  v: 1
  page: number
  rects: PdfRect[]
  quote: {
    exact: string
    prefix: string
    suffix: string
  }
}

export interface AnnotationAnchorV2 {
  v: 2
  kind: 'epub'
  /** 0-based spine index of the chapter. */
  spineIndex: number
  chapterTitle: string
  /** EPUB Canonical Fragment Identifier wrapped in `epubcfi(...)`. */
  cfi: string
  quote: {
    exact: string
    prefix: string
    suffix: string
  }
}

export type AnnotationAnchor = AnnotationAnchorV1 | AnnotationAnchorV2

export interface AnnotationUpsertInput<TAnchor extends AnnotationAnchor = AnnotationAnchorV1> {
  id?: string
  documentId: string
  kind: AnnotationKind
  color: AnnotationColor
  pageIndex: number
  anchorJson: TAnchor
  note: string
  unlocated?: boolean
}

export interface AnnotationRecord<TAnchor extends AnnotationAnchor = AnnotationAnchorV1> {
  id: string
  documentId: string
  kind: AnnotationKind
  color: AnnotationColor
  pageIndex: number
  anchorJson: TAnchor
  note: string
  unlocated: boolean
  createdAt: number
  updatedAt: number
}

export interface ExportedAnnotation {
  id: string
  kind: AnnotationKind
  color: AnnotationColor
  pageIndex: number
  anchorJson: AnnotationAnchorV1
  note: string
  unlocated: boolean
  createdAt: number
  updatedAt: number
}

export interface ExportedAnnotationDocument {
  contentHash: string
  fileName: string
  annotations: ExportedAnnotation[]
}

export interface AnnotationExportFile {
  format: 'workbench-annotations'
  version: 1
  documents: ExportedAnnotationDocument[]
}

export interface AnnotationImportResult {
  imported: number
  pending: number
  matchedDocumentIds: string[]
}

export interface PdfTextPageInput {
  /** 0-based PDF page index. */
  pageIndex: number
  text: string
}

export interface PdfSearchOptions {
  caseSensitive: boolean
  regex: boolean
  wholeWord: boolean
}

export interface PdfSearchMatch {
  kind: 'page' | 'annotation'
  /** 1-based PDF page number. */
  page: number
  snippet: string
  /** UTF-16 code-unit highlight spans `[start, end]` inside `snippet`. */
  ranges: [number, number][]
  clippedStart: boolean
  clippedEnd: boolean
  annotationId?: string
  annotationField?: 'quote' | 'note'
}

export interface PdfSearchDocumentResult {
  documentId: string
  path: string
  matches: PdfSearchMatch[]
  totalInFile: number
}

export interface PdfSearchResponse {
  results: PdfSearchDocumentResult[]
  truncated: boolean
  regexSkipped: boolean
  notice?: string
}

export interface EpubSearchMatch {
  kind: 'chapter' | 'annotation'
  /** 0-based EPUB spine index. */
  spineIndex: number
  /** Chapter label from TOC/spine (may be empty). */
  chapterTitle: string
  snippet: string
  /** UTF-16 code-unit highlight spans `[start, end]` inside `snippet`. */
  ranges: [number, number][]
  clippedStart: boolean
  clippedEnd: boolean
  annotationId?: string
  annotationField?: 'quote' | 'note'
}

export interface EpubSearchDocumentResult {
  documentId: string
  path: string
  matches: EpubSearchMatch[]
  totalInFile: number
}

export interface EpubSearchResponse {
  results: EpubSearchDocumentResult[]
  truncated: boolean
  regexSkipped: boolean
  notice?: string
}

export interface UpdateInfo {
  currentVersion: string
  version: string
  body: string | null
  date: string | null
}

export interface UpdateProgressEvent {
  downloaded: number
  total: number | null
  percent: number | null
}

export interface EpubSpineItem {
  spineIndex: number
  idref: string
  href: string
  mediaType: string
  title: string
}

export interface EpubTocItem {
  title: string
  href: string
  spineIndex: number | null
  fragment: string | null
  children: EpubTocItem[]
}

export interface EpubBookMeta {
  path: string
  title: string
  authors: string[]
  language: string | null
  identifier: string | null
  coverHref: string | null
  spine: EpubSpineItem[]
  toc: EpubTocItem[]
}

export interface EpubChapterContent {
  spineIndex: number
  href: string
  mediaType: string
  xhtml: string
}

export type TerminalColorScheme = 'light' | 'dark'
export type TerminalSessionKind = 'local' | 'ssh'

export interface TerminalSpawnOptions {
  cwd?: string | null
  cols?: number
  rows?: number
  colorScheme?: TerminalColorScheme | null
}

export type SshTargetInput =
  | { kind: 'alias'; alias: string }
  | {
      kind: 'direct'
      host: string
      user?: string | null
      port?: number | null
      label?: string | null
    }

export interface SshSpawnOptions {
  target: SshTargetInput
  cols?: number
  rows?: number
  colorScheme?: TerminalColorScheme | null
}

export interface SshConfigHost {
  alias: string
  hostName?: string
  user?: string
  port?: number
}

export interface SshSavedHost {
  id: string
  name: string
  host: string
  user?: string
  port?: number
}

export interface SshSavedHostInput {
  id?: string
  name: string
  host: string
  user?: string | null
  port?: number | null
}

export interface TerminalSessionInfo {
  sessionId: string
  sessionKind: TerminalSessionKind
  sshTarget?: string
  title: string
  cwd: string
  shell: string
  running: boolean
  exitCode: number | null
  cols: number
  rows: number
}

export type TerminalOutputEvent =
  { kind: 'data'; data: Uint8Array } | { kind: 'exit'; exitCode: number | null }

export interface TerminalAttachResult {
  sessionId: string
  snapshot: Uint8Array
  running: boolean
  exitCode: number | null
  cols: number
  rows: number
}

export interface TerminalForegroundInfo {
  hasForegroundProcess: boolean
  processName?: string
}

export interface MdIndexSyncStats {
  workspaceRoot: string
  totalFiles: number
  indexedFiles: number
  skippedFiles: number
  removedFiles: number
  durationMs: number
}

export interface MdIndexedFileInfo {
  path: string
  relPath: string
  title: string
  headings: string[]
}

export interface MdBacklinkItem {
  sourcePath: string
  sourceTitle: string
  line: number
  col: number
  targetRaw: string
  heading: string
  alias: string
  kind: 'wikilink' | 'markdown'
  context: string
}

export interface MdTasksFilter {
  checked?: boolean
  dueFrom?: string
  dueTo?: string
  hasDueDate?: boolean
}

export interface MdTaskItem {
  sourcePath: string
  sourceTitle: string
  line: number
  checked: boolean
  text: string
  dueDate: string | null
  rawLineHash: string
}

export interface MdDateTaskCount {
  total: number
  open: number
  completed: number
}

export interface MdTasksQueryResult {
  tasks: MdTaskItem[]
  countsByDate: Record<string, MdDateTaskCount>
}

export interface ToggleMarkdownTaskResult {
  updated: boolean
  conflict: boolean
  conflictReason?: string
  checked: boolean
  newLineHash: string
}

export type TableFormat = 'csv' | 'tsv' | 'xlsx' | 'xls' | 'ods'

export type TableReadOnlyReason = 'LARGE_FILE_READ_ONLY' | 'FORMAT_READ_ONLY'

export interface TableSheetMeta {
  index: number
  name: string
  rowCount: number
  colCount: number
  hasFormulas: boolean
  formulaCount: number
}

export interface TableOpenInfo {
  sessionId: string
  path: string
  format: TableFormat
  delimiter: string | null
  hasBom: boolean
  readOnly: boolean
  readOnlyReason: TableReadOnlyReason | null
  hasFormulas: boolean
  formulaCount: number
  dirty: boolean
  sheets: TableSheetMeta[]
}

export interface TableWindowResult {
  sheetIndex: number
  rowOffset: number
  colOffset: number
  totalRows: number
  rawRowCount: number
  totalCols: number
  rows: string[][]
  sourceRowIndices: number[]
}

export type TableSortDirection = 'asc' | 'desc'

export interface TableSortSpec {
  col: number
  direction: TableSortDirection
}

export type TableFilterOp = 'contains' | 'equals'

export interface TableFilterSpec {
  col: number
  op: TableFilterOp
  value: string
}

export interface TableQuerySpec {
  sheetIndex: number
  sort?: TableSortSpec | null
  filters?: TableFilterSpec[]
  preserveHeaderRow?: boolean
  rowOffset?: number
  rowLimit?: number
  colOffset?: number
  colLimit?: number
}

export interface TableQueryResult {
  sheetIndex: number
  matchedRows: number
  rawRowCount: number
  window: TableWindowResult
}

export type TableMutation =
  | { kind: 'setCell'; sheetIndex: number; row: number; col: number; value: string }
  | { kind: 'insertRow'; sheetIndex: number; at: number }
  | { kind: 'deleteRow'; sheetIndex: number; at: number }
  | { kind: 'insertCol'; sheetIndex: number; at: number }
  | { kind: 'deleteCol'; sheetIndex: number; at: number }

export interface TableMutateResult {
  sheet: TableSheetMeta
  filteredRowCount: number
  dirty: boolean
}

export type TableSaveScope = 'allSheets' | 'activeSheet'

export interface TableSaveAsOptions {
  format?: TableFormat
  sheetIndex?: number
  scope?: TableSaveScope
  allowStripFormulas?: boolean
}

export interface TableSaveResult {
  path: string
  format: TableFormat
  bytesWritten: number
  dirty: boolean
}

export type GitStatusCode = 'M' | 'A' | 'D' | 'R' | 'U' | 'C'

export interface GitFileStatus {
  path: string
  code: GitStatusCode
  oldPath?: string | null
}

export interface GitCommitSummary {
  sha: string
  shortSha: string
  message: string
  author: string
  timestamp: number
}

export interface GitStatusResult {
  isRepo: boolean
  branch: string | null
  detached: boolean
  headShort: string | null
  upstream: string | null
  ahead: number
  behind: number
  staged: GitFileStatus[]
  unstaged: GitFileStatus[]
  untracked: GitFileStatus[]
  conflicted?: GitFileStatus[]
  recentCommits: GitCommitSummary[]
}

export interface GitBranchInfo {
  name: string
  isCurrent: boolean
  upstream: string | null
  shortSha: string | null
}

export type GitDiffLineKind = 'context' | 'add' | 'del'

export interface GitDiffLine {
  kind: GitDiffLineKind
  oldLine: number | null
  newLine: number | null
  content: string
}

export interface GitDiffHunk {
  header: string
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: GitDiffLine[]
}

export interface GitFileDiffResult {
  path: string
  staged: boolean
  status: GitStatusCode
  isBinary: boolean
  isTooLarge: boolean
  added: number
  deleted: number
  headShort: string | null
  oldLabel: string
  newLabel: string
  hunks: GitDiffHunk[]
}

export interface GitSyncResult {
  summary: string
  updated: boolean
  headShort: string | null
}

export interface GitLogEntry {
  sha: string
  shortSha: string
  title: string
  body: string
  author: string
  timestamp: number
  filesChanged: number
}

export interface GitLogResult {
  commits: GitLogEntry[]
  hasMore: boolean
}

export interface GitCommitFileEntry {
  path: string
  code: GitStatusCode
  oldPath?: string | null
  added: number
  deleted: number
}

export interface GitCommitDiffResult {
  sha: string
  shortSha: string
  title: string
  body: string
  author: string
  timestamp: number
  files: GitCommitFileEntry[]
  selectedFile: GitFileDiffResult | null
}

export interface GitStashEntry {
  index: number
  sha: string
  shortSha: string
  message: string
}

export type CodexApprovalDecision = 'allow_once' | 'allow_session' | 'decline'

export type CodexApprovalPolicy = 'on-request' | 'untrusted' | 'on-failure'

export type CodexInstallMethod = 'npm' | 'brew'

export interface CodexProbeResult {
  available: boolean
  binaryPath: string | null
  version: string | null
  error: string | null
  availableInstallers: CodexInstallMethod[]
}

export interface CodexInstallStarted {
  method: CodexInstallMethod
  commandPreview: string
}

export interface CodexConnectionInfo {
  connected: boolean
  workspaceRoot: string
  binaryPath: string
  serverName: string | null
  serverVersion: string | null
}

export interface CodexThreadSummary {
  id: string
  title: string
  createdAt: string | null
  updatedAt: string | null
  cwd: string | null
}

export interface CodexModelInfo {
  id: string
  displayName: string
  description: string | null
  isDefault: boolean
}

export interface CodexContextFile {
  path: string
  startLine?: number | null
  endLine?: number | null
  excerpt?: string | null
}

export interface CodexTurnStartResult {
  threadId: string
  turnId: string
  status: string
}

export interface CodexChangedFile {
  path: string
  added: number
  deleted: number
  kind: string | null
}

export type CodexEvent =
  | {
      type: 'connectionState'
      connected: boolean
      workspaceRoot: string | null
      serverVersion: string | null
      reason: string | null
    }
  | {
      type: 'threadUpdated'
      thread: CodexThreadSummary
    }
  | {
      type: 'turnStarted'
      threadId: string
      turnId: string
    }
  | {
      type: 'assistantDelta'
      threadId: string | null
      turnId: string | null
      itemId: string | null
      delta: string
    }
  | {
      type: 'toolActivity'
      threadId: string | null
      turnId: string | null
      itemId: string
      kind: string
      title: string
      detail: string | null
      status: string
    }
  | {
      type: 'fileChanges'
      threadId: string | null
      turnId: string | null
      files: CodexChangedFile[]
    }
  | {
      type: 'approvalRequest'
      requestId: string
      threadId: string | null
      turnId: string | null
      kind: string
      title: string
      command: string | null
      patch: string | null
      paths: string[]
    }
  | {
      type: 'approvalResolved'
      requestId: string
      decision: string
    }
  | {
      type: 'turnCompleted'
      threadId: string | null
      turnId: string | null
      status: string
      finalText: string | null
    }
  | {
      type: 'error'
      threadId: string | null
      turnId: string | null
      message: string
    }
  | {
      type: 'installOutput'
      method: string
      line: string
      stream: 'stdout' | 'stderr'
    }
  | {
      type: 'installFinished'
      method: string
      success: boolean
      exitCode: number | null
      cancelled: boolean
      error: string | null
    }

export interface GitIgnoreAppendResult {
  added: boolean
  pattern: string
}

export interface GitUndoCommitResult {
  undoneSha: string
  undoneShortSha: string
  undoneMessage: string
  headShort: string
}

export interface AntigravityModelInfo {
  id: string
  name: string
  description: string | null
}

export interface AntigravityModeInfo {
  id: string
  name: string
  description: string | null
}

export interface AntigravityHistoryMessage {
  role: 'user' | 'assistant' | string
  text: string
  thinking?: string | null
}

export interface AntigravityProbeResult {
  available: boolean
  binaryPath: string | null
  version: string | null
  authenticated: boolean
  installHint: string
}

export interface AntigravitySessionSummary {
  sessionId: string
  title: string
  cwd: string
  updatedAt: string | null
  availableModels?: AntigravityModelInfo[]
  currentModelId?: string | null
  availableModes?: AntigravityModeInfo[]
  currentModeId?: string | null
}

export interface AntigravitySessionLoadResult {
  sessionId: string
  title: string
  cwd: string
  availableModels: AntigravityModelInfo[]
  currentModelId: string | null
  availableModes: AntigravityModeInfo[]
  currentModeId: string | null
  messages: AntigravityHistoryMessage[]
}

export interface AntigravityConnectResult {
  connected: boolean
  workspaceRoot: string
  protocolVersion: number
  agentName: string
  agentVersion: string | null
  sandboxEnabled: boolean
  sessionId: string
  sessions: AntigravitySessionSummary[]
  availableModels: AntigravityModelInfo[]
  currentModelId: string | null
  availableModes?: AntigravityModeInfo[]
  currentModeId?: string | null
}

export interface AntigravityFileRef {
  relPath: string
  startLine?: number | null
  endLine?: number | null
}

export interface AntigravityPromptResult {
  turnId: string
  sessionId: string
}

export type AntigravityPermissionDecision = 'allow_once' | 'allow_session' | 'reject'

export interface AntigravityPermissionOption {
  optionId: string
  name: string
  kind: string
}

export type AntigravityEvent =
  | {
      type: 'statusChanged'
      status: 'disconnected' | 'connecting' | 'connected' | 'error'
      message: string | null
    }
  | {
      type: 'sessionUpdated'
      sessionId: string
      title: string | null
    }
  | {
      type: 'assistantDelta'
      sessionId: string
      turnId: string
      delta: string
    }
  | {
      type: 'thinkingDelta'
      sessionId: string
      turnId: string
      delta: string
    }
  | {
      type: 'userMessageReplay'
      sessionId: string
      text: string
    }
  | {
      type: 'configUpdated'
      sessionId: string
      currentModelId: string | null
      currentModeId: string | null
      availableModels: AntigravityModelInfo[] | null
      availableModes: AntigravityModeInfo[] | null
    }
  | {
      type: 'toolCall'
      sessionId: string
      turnId: string
      toolCallId: string
      title: string
      kind: string
      status: string
      input: string | null
      output: string | null
      locations: string[]
    }
  | {
      type: 'fileChanged'
      sessionId: string
      turnId: string
      relPath: string
      status: string
    }
  | {
      type: 'permissionRequest'
      requestId: string
      sessionId: string
      turnId: string | null
      toolCallId: string
      title: string
      kind: string
      detail: string | null
      locations: string[]
      options: AntigravityPermissionOption[]
    }
  | {
      type: 'turnCompleted'
      sessionId: string
      turnId: string
      stopReason: string
    }
  | {
      type: 'turnError'
      sessionId: string
      turnId: string | null
      message: string
      authRequired: boolean
    }
