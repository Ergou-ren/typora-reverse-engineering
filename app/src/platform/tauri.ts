import { Channel, invoke } from '@tauri-apps/api/core'
import { listen, emit as emitEvent, listen as listenEvent } from '@tauri-apps/api/event'
import type {
  Platform,
  DevConfig,
  MenuSpec,
  OrphanedRecovery,
  FsDirEntry,
  WorkspaceFileEntry,
  SearchResultEvent,
  SearchDoneEvent,
  SearchErrorEvent,
  MetadataDocumentRef,
  MetadataDocumentUpdatedEvent,
  AnnotationAnchorV2,
  AnnotationRecord,
  AnnotationUpsertInput,
  PdfTextPageInput,
  PdfSearchOptions,
  PdfSearchResponse,
  EpubSearchResponse,
  UpdateInfo,
  UpdateProgressEvent,
  EpubBookMeta,
  EpubChapterContent,
  TerminalSpawnOptions,
  TerminalSessionInfo,
  TerminalOutputEvent,
  TerminalAttachResult,
  TerminalForegroundInfo,
  SshSpawnOptions,
  SshConfigHost,
  SshSavedHost,
  SshSavedHostInput,
  MdIndexSyncStats,
  MdIndexedFileInfo,
  MdBacklinkItem,
  MdTasksQueryResult,
  ToggleMarkdownTaskResult,
  TableOpenInfo,
  TableWindowResult,
  TableQueryResult,
  TableMutateResult,
  TableSaveResult,
  GitBranchInfo,
  GitCommitDiffResult,
  GitCommitSummary,
  GitFileDiffResult,
  GitIgnoreAppendResult,
  GitLogResult,
  GitStashEntry,
  GitStatusResult,
  GitSyncResult,
  GitUndoCommitResult,
  AntigravityConnectResult,
  AntigravityEvent,
  AntigravityFileRef,
  AntigravityPermissionDecision,
  AntigravityProbeResult,
  AntigravityPromptResult,
  AntigravitySessionLoadResult,
  AntigravitySessionSummary,
  CodexProbeResult,
  CodexInstallStarted,
  CodexConnectionInfo,
  CodexModelInfo,
  CodexThreadSummary,
  CodexTurnStartResult,
  CodexEvent,
} from './types'
import { detectPlatformOS } from './os'

interface RustDevConfig {
  open_path: string | null
  bench: boolean
  mode: string | null
  debug_commands: boolean
  workspace: string | null
  lang: string | null
}

type RustTerminalOutputEvent =
  { kind: 'data'; dataBase64: string } | { kind: 'exit'; exitCode: number | null }

interface RustTerminalAttachResult {
  sessionId: string
  snapshotBase64: string
  running: boolean
  exitCode: number | null
  cols: number
  rows: number
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0)
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i)
  }
  return out
}

function createTerminalChannel(
  onOutput: (event: TerminalOutputEvent) => void,
): Channel<RustTerminalOutputEvent> {
  const channel = new Channel<RustTerminalOutputEvent>()
  channel.onmessage = (msg) => {
    if (msg.kind === 'data') {
      onOutput({ kind: 'data', data: decodeBase64ToBytes(msg.dataBase64) })
    } else {
      onOutput({ kind: 'exit', exitCode: msg.exitCode })
    }
  }
  return channel
}

// Unsubscribing before `listen()` resolves must still tear the listener down,
// otherwise a panel that mounts and unmounts quickly leaks a Tauri listener.
function subscribeEvent<T>(name: string, cb: (payload: T) => void): () => void {
  let unlisten: (() => void) | null = null
  let disposed = false
  void listen<T>(name, (event) => {
    if (disposed) return
    cb(event.payload)
  }).then((u) => {
    if (disposed) {
      u()
      return
    }
    unlisten = u
  })
  return () => {
    disposed = true
    unlisten?.()
  }
}

// Shared hub for `metadata-document-updated` events. `metadataResolveDocument`
// awaits listener registration before invoking the Rust command so background
// SHA-256 reconciliation can never emit before the frontend listener is active.
type MetadataUpdateListener = (payload: MetadataDocumentUpdatedEvent) => void
const metadataUpdateListeners = new Set<MetadataUpdateListener>()
let metadataListenReady: Promise<void> | null = null
let metadataUnlisten: (() => void) | null = null
let metadataListenGen = 0
let pendingMetadataResolves = 0

function ensureMetadataUpdateListener(): Promise<void> {
  if (metadataListenReady) return metadataListenReady
  const gen = ++metadataListenGen
  metadataListenReady = listen<MetadataDocumentUpdatedEvent>(
    'metadata-document-updated',
    (event) => {
      for (const cb of Array.from(metadataUpdateListeners)) {
        cb(event.payload)
      }
    },
  )
    .then((unlisten) => {
      if (gen !== metadataListenGen) {
        unlisten()
        return
      }
      metadataUnlisten = unlisten
    })
    .catch((err) => {
      if (gen === metadataListenGen) {
        metadataListenReady = null
      }
      throw err
    })
  return metadataListenReady
}

function teardownMetadataUpdateListenerIfIdle(): void {
  if (metadataUpdateListeners.size > 0 || pendingMetadataResolves > 0) return
  metadataListenGen++
  metadataListenReady = null
  const unlisten = metadataUnlisten
  metadataUnlisten = null
  unlisten?.()
}

export const tauriPlatform: Platform = {
  kind: 'tauri',
  os: detectPlatformOS(),
  readTextFile: (path) => invoke<string>('read_text_file', { path }),
  writeTextFile: (path, text) => invoke<void>('write_text_file', { path, text }),
  createTextFileIfAbsent: (path, text) =>
    invoke<boolean>('create_text_file_if_absent', { path, text }),
  writeBinaryFile: (path, bytes) =>
    invoke<void>('write_binary_file', bytes, {
      headers: { 'x-file-path': encodeURIComponent(path) },
    }),
  openMarkdownDialog: (title) =>
    invoke<string | null>('open_markdown_dialog', { title: title ?? null }),
  saveMarkdownDialog: (suggestedName, title, initialDirectory) =>
    invoke<string | null>('save_markdown_dialog', {
      suggestedName,
      title: title ?? null,
      initialDirectory: initialDirectory ?? null,
    }),
  saveExportDialog: (suggestedName, extension, docPath, title) =>
    invoke<string | null>('save_export_dialog', {
      suggestedName,
      extension,
      docPath,
      title: title ?? null,
    }),
  openJsonDialog: (title) => invoke<string | null>('open_json_dialog', { title: title ?? null }),
  startupElapsedMs: () => invoke<number>('startup_elapsed_ms'),
  devConfig: async () => {
    const c = await invoke<RustDevConfig>('dev_config')
    const cfg: DevConfig = {
      openPath: c.open_path,
      bench: c.bench,
      mode: c.mode === 'source' || c.mode === 'hybrid' || c.mode === 'split' ? c.mode : null,
      debugCommands: c.debug_commands,
      workspace: c.workspace,
      lang: c.lang,
    }
    return cfg
  },
  readKeybindings: async () => {
    const r = await invoke<{ path: string; text: string | null }>('read_keybindings')
    return r
  },
  openKeybindingsFile: () => invoke<string>('open_keybindings_file'),
  writeKeybindings: (text) => invoke<string>('write_keybindings', { text }),
  openPreferences: (title) => invoke<void>('open_preferences', { title }),
  settingsGet: () => invoke<string>('settings_get'),
  settingsSet: (patch) => invoke<string>('settings_set', { patch }),
  emitAppEvent: (name, payload) => emitEvent(name, payload),
  onAppEvent: (name, cb) => {
    let active = true
    let unlisten: (() => void) | null = null
    void listenEvent<{ p: unknown }>(name, (e) => {
      if (active) cb((e.payload as { p?: unknown })?.p ?? e.payload)
    }).then((u) => {
      if (active) unlisten = u
      else u()
    })
    return () => {
      active = false
      unlisten?.()
    }
  },
  setMenu: (spec: MenuSpec) => invoke<void>('set_menu', { spec }),
  setMenuItemChecked: (id: string, checked: boolean) =>
    invoke<void>('set_menu_item_checked', { id, checked }),
  localImageUrl: (path) => `wbimg://localhost/${encodeURIComponent(path)}`,
  pdfFileUrl: (path) => `wbfile://localhost/${encodeURIComponent(path)}`,
  epubOpen: (path) => invoke<EpubBookMeta>('epub_open', { path }),
  epubReadChapter: (path, spineIndex) =>
    invoke<EpubChapterContent>('epub_read_chapter', { path, spineIndex }),
  epubAssetUrl: (epubPath, entryPath) => {
    const base = detectPlatformOS() === 'windows' ? 'http://wbepub.localhost' : 'wbepub://localhost'
    return `${base}/${encodeURIComponent(epubPath)}/${encodeURIComponent(entryPath)}`
  },
  setDocumentState: (title, edited) => invoke<void>('set_document_state', { title, edited }),
  confirmDialog: (message, confirmLabel, cancelLabel) =>
    invoke<boolean>('confirm_dialog', { message, confirmLabel, cancelLabel }),
  confirmUnsaved: async (labels) =>
    invoke<'save' | 'discard' | 'cancel'>('confirm_unsaved', {
      message: labels.message,
      saveLabel: labels.save,
      discardLabel: labels.dontSave,
      cancelLabel: labels.cancel,
    }),
  finishLeave: (kind) => invoke<void>('finish_leave', { kind }),
  onCloseRequested: (cb) => {
    let active = true
    let unlisten: (() => void) | null = null
    void listen<string>('close-requested', (event) => {
      if (active && (event.payload === 'close' || event.payload === 'quit')) cb(event.payload)
    }).then((u) => {
      if (active) unlisten = u
      else u()
    })
    return () => {
      active = false
      unlisten?.()
    }
  },
  beginRecoverySession: () => invoke<string>('recovery_begin_session'),
  endRecoverySession: (id) => invoke<void>('recovery_end_session', { id }),
  writeRecovery: (id, text, path) => {
    // Raw body + header metadata: JSON-encoding a multi-MB document string
    // costs 100ms+ of IPC time; octet-stream avoids it (ADR 0003 §2.7).
    const headers: Record<string, string> = { 'x-recovery-id': id }
    if (path) headers['x-recovery-path'] = encodeURIComponent(path)
    return invoke<void>('recovery_write', new TextEncoder().encode(text), { headers })
  },
  importImage: (docPath, bytes, fileName, mime) => {
    const headers: Record<string, string> = {
      'x-doc-path': encodeURIComponent(docPath),
      'x-mime': mime,
    }
    if (fileName) headers['x-file-name'] = encodeURIComponent(fileName)
    return invoke<string>('import_image', bytes, { headers })
  },
  readDocImage: async (docPath, imagePath) => {
    const raw = await invoke<Uint8Array | number[] | ArrayBuffer>('read_doc_image', {
      docPath,
      imagePath,
    })
    const buf =
      raw instanceof Uint8Array
        ? raw
        : raw instanceof ArrayBuffer
          ? new Uint8Array(raw)
          : new Uint8Array(raw)
    if (buf.length < 2) throw new Error('malformed image response')
    const mimeLen = buf[0]
    if (buf.length < 1 + mimeLen) throw new Error('malformed image response')
    const mime = new TextDecoder().decode(buf.subarray(1, 1 + mimeLen))
    const bytes = buf.subarray(1 + mimeLen)
    return { bytes, mime }
  },
  readClipboardText: async () => {
    try {
      const text = await invoke<string | null>('read_clipboard_text')
      if (text !== null) return text
    } catch {
      // Fall through to browser clipboard API on non-macOS or if native read fails.
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        return await navigator.clipboard.readText()
      }
    } catch {
      // Clipboard read unavailable or denied.
    }
    return null
  },
  writeClipboardText: async (text) => {
    try {
      const ok = await invoke<boolean>('write_clipboard_text', { text })
      if (ok) return true
    } catch {
      // Fall through to browser clipboard API on non-macOS or if native write fails.
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        return true
      }
    } catch {
      // Clipboard write unavailable or denied.
    }
    return false
  },
  deleteRecovery: (id) => invoke<void>('recovery_delete', { id }),
  listOrphanedRecovery: () => invoke<OrphanedRecovery[]>('recovery_list_orphaned'),
  readRecovery: (id) => invoke<{ text: string; path: string | null }>('recovery_read', { id }),
  confirmRecovery: async (args) =>
    invoke<'recover' | 'discard' | 'later'>('confirm_recovery', {
      message: args.message,
      recoverLabel: args.recover,
      discardLabel: args.discard,
      laterLabel: args.later,
    }),
  onWindowBlur: (cb) => {
    let active = true
    let unlisten: (() => void) | null = null
    void listen('tauri://blur', () => {
      if (active) cb()
    }).then((u) => {
      if (active) unlisten = u
      else u()
    })
    return () => {
      active = false
      unlisten?.()
    }
  },
  openFolderDialog: (title) =>
    invoke<string | null>('open_folder_dialog', { title: title ?? null }),
  listDir: (path, extensions) => invoke<FsDirEntry[]>('list_dir', { path, extensions }),
  createDir: (path) => invoke<string>('create_dir', { path }),
  renameEntry: (from, to) => invoke<string>('rename_entry', { from, to }),
  copyEntry: (src, destDir, destName = null) =>
    invoke<string>('copy_entry', { src, destDir, destName: destName ?? null }),
  trashEntry: (path) => invoke<void>('trash_entry', { path }),
  revealInFileManager: (path) => invoke<void>('reveal_in_file_manager', { path }),
  watchWorkspace: (dir) => invoke<void>('watch_workspace', { dir }),
  watchFile: (path) => invoke<void>('watch_file', { path }),
  unwatchFile: (path) => invoke<void>('unwatch_file', { path }),
  canonicalizePath: (path) => invoke<string>('canonicalize_path', { path }),
  isPathGranted: (path) => invoke<boolean>('is_path_granted', { path }),
  openExternalUrl: (url) => invoke<void>('open_external_url', { url }),
  snapshotRect: async (x, y, w, h) => {
    const r = await invoke<Uint8Array | number[] | ArrayBuffer>('snapshot_rect', { x, y, w, h })
    if (r instanceof Uint8Array) return r as Uint8Array<ArrayBuffer>
    if (r instanceof ArrayBuffer) return new Uint8Array(r)
    return new Uint8Array(r)
  },
  checkDiskChange: (path) =>
    invoke<'unchanged' | 'changed' | 'deleted'>('check_disk_change', { path }),
  checkDiskChangeDetail: (path) =>
    invoke<{ status: 'unchanged' | 'changed' | 'deleted'; fingerprint: string | null }>(
      'check_disk_change_detail',
      { path },
    ),
  listWorkspaceFiles: (root, extensions) =>
    invoke<WorkspaceFileEntry[]>('list_workspace_files', { root, extensions }),
  searchWorkspace: (requestId, root, query, opts, excludePaths) =>
    invoke<void>('search_workspace', {
      requestId,
      root,
      query,
      options: opts,
      excludePaths,
      extensions: ['md', 'markdown', 'mdown', 'mkd'],
    }),
  sessionSave: (json) => invoke<void>('session_save', { json }),
  sessionLoad: () => invoke<string | null>('session_load'),
  restoreWindowGeometry: async (x, y, w, h) => {
    await invoke('clamp_window_geometry', { x, y, w, h })
  },
  windowGeometry: async () => {
    const [x, y, w, h] = await invoke<[number, number, number, number]>('window_geometry')
    return { x, y, w, h }
  },
  onSearchResult: (cb) => subscribeEvent<SearchResultEvent>('search-result', cb),
  onSearchDone: (cb) => subscribeEvent<SearchDoneEvent>('search-done', cb),
  onSearchError: (cb) => subscribeEvent<SearchErrorEvent>('search-error', cb),
  metadataResolveDocument: async (path, kind) => {
    pendingMetadataResolves++
    try {
      await ensureMetadataUpdateListener()
      return await invoke<MetadataDocumentRef>('metadata_resolve_document', { path, kind })
    } finally {
      pendingMetadataResolves--
      teardownMetadataUpdateListenerIfIdle()
    }
  },
  onMetadataDocumentUpdated: (cb) => {
    metadataUpdateListeners.add(cb)
    void ensureMetadataUpdateListener().catch(() => {})
    return () => {
      metadataUpdateListeners.delete(cb)
      teardownMetadataUpdateListenerIfIdle()
    }
  },
  metadataReadingStateGet: (documentId) =>
    invoke<unknown | null>('metadata_reading_state_get', { documentId }),
  metadataReadingStateSet: (documentId, json) =>
    invoke<void>('metadata_reading_state_set', { documentId, json }),
  metadataAnnotationsList: (documentId) =>
    invoke<AnnotationRecord[]>('metadata_annotations_list', { documentId }),
  metadataAnnotationUpsert: (annotation) =>
    invoke<AnnotationRecord>('metadata_annotation_upsert', { annotation }),
  metadataEpubAnnotationsList: (documentId) =>
    invoke<AnnotationRecord<AnnotationAnchorV2>[]>('metadata_annotations_list', { documentId }),
  metadataEpubAnnotationUpsert: (annotation: AnnotationUpsertInput<AnnotationAnchorV2>) =>
    invoke<AnnotationRecord<AnnotationAnchorV2>>('metadata_annotation_upsert', { annotation }),
  metadataAnnotationDelete: (id) => invoke<void>('metadata_annotation_delete', { id }),
  metadataExportAnnotations: (documentId) =>
    invoke<import('./types').AnnotationExportFile>('metadata_export_annotations', { documentId }),
  metadataImportAnnotations: (json) =>
    invoke<import('./types').AnnotationImportResult>('metadata_import_annotations', { json }),
  metadataCleanupCandidates: () => invoke<string[]>('metadata_cleanup_candidates'),
  metadataCleanupDocuments: (documentIds) =>
    invoke<number>('metadata_cleanup_documents', { documentIds }),
  metadataPdfTextStatus: (documentId) =>
    invoke<number[]>('metadata_pdf_text_status', { documentId }),
  metadataPdfTextUpsertBatch: (documentId, pages: PdfTextPageInput[]) =>
    invoke<void>('metadata_pdf_text_upsert_batch', { documentId, pages }),
  metadataSearchPdf: (query, options: PdfSearchOptions) =>
    invoke<PdfSearchResponse>('metadata_search_pdf', { query, options }),
  metadataEpubIndexDocument: (documentId, path) =>
    invoke<void>('metadata_epub_index_document', { documentId, path }),
  metadataSearchEpub: (query, options: PdfSearchOptions) =>
    invoke<EpubSearchResponse>('metadata_search_epub', { query, options }),
  updaterCheck: () => invoke<UpdateInfo | null>('updater_check'),
  updaterDownload: () => invoke<void>('updater_download'),
  updaterInstallAndRestart: () => invoke<void>('updater_install_and_restart'),
  onUpdaterProgress: (cb) => subscribeEvent<UpdateProgressEvent>('updater-progress', cb),
  terminalSpawn: (opts: TerminalSpawnOptions, onOutput) =>
    invoke<TerminalSessionInfo>('terminal_spawn', {
      opts,
      onOutput: createTerminalChannel(onOutput),
    }),
  terminalSpawnSsh: (opts: SshSpawnOptions, onOutput) =>
    invoke<TerminalSessionInfo>('terminal_spawn_ssh', {
      opts,
      onOutput: createTerminalChannel(onOutput),
    }),
  sshListConfigHosts: () => invoke<SshConfigHost[]>('ssh_list_config_hosts'),
  sshSavedHostsList: () => invoke<SshSavedHost[]>('ssh_saved_hosts_list'),
  sshSavedHostUpsert: (input: SshSavedHostInput) =>
    invoke<SshSavedHost>('ssh_saved_host_upsert', { input }),
  sshSavedHostDelete: (id: string) => invoke<boolean>('ssh_saved_host_delete', { id }),
  terminalAttach: async (sessionId, onOutput): Promise<TerminalAttachResult> => {
    const r = await invoke<RustTerminalAttachResult>('terminal_attach', {
      sessionId,
      onOutput: createTerminalChannel(onOutput),
    })
    return {
      sessionId: r.sessionId,
      snapshot: decodeBase64ToBytes(r.snapshotBase64),
      running: r.running,
      exitCode: r.exitCode,
      cols: r.cols,
      rows: r.rows,
    }
  },
  terminalWrite: (sessionId, data) => invoke<void>('terminal_write', { sessionId, data }),
  terminalResize: (sessionId, cols, rows) =>
    invoke<void>('terminal_resize', { sessionId, cols, rows }),
  terminalHasForegroundProcess: (sessionId) =>
    invoke<TerminalForegroundInfo>('terminal_has_foreground_process', { sessionId }),
  terminalKill: (sessionId) => invoke<void>('terminal_kill', { sessionId }),
  terminalList: () => invoke<TerminalSessionInfo[]>('terminal_list'),
  mdIndexSyncWorkspace: (workspaceRoot) =>
    invoke<MdIndexSyncStats>('md_index_sync_workspace', { workspaceRoot }),
  mdIndexRefreshFile: (workspaceRoot, path) =>
    invoke<boolean>('md_index_refresh_file', { workspaceRoot, path }),
  mdIndexFiles: (workspaceRoot) => invoke<MdIndexedFileInfo[]>('md_index_files', { workspaceRoot }),
  mdIndexBacklinks: (workspaceRoot, targetPath) =>
    invoke<MdBacklinkItem[]>('md_index_backlinks', { workspaceRoot, targetPath }),
  mdIndexTasks: (workspaceRoot, filter) =>
    invoke<MdTasksQueryResult>('md_index_tasks', { workspaceRoot, filter: filter ?? null }),
  toggleMarkdownTask: (path, line, expectedChecked, expectedLineHash) =>
    invoke<ToggleMarkdownTaskResult>('toggle_markdown_task', {
      path,
      line,
      expectedChecked,
      expectedLineHash,
    }),
  onMdIndexUpdated: (cb) =>
    subscribeEvent<{ workspaceRoot: string }>('md-index-updated', (payload) =>
      cb(payload.workspaceRoot),
    ),
  tableOpen: (path) => invoke<TableOpenInfo>('table_open', { path }),
  tableReadWindow: (sessionId, sheetIndex, rowOffset, rowLimit, colOffset, colLimit) =>
    invoke<TableWindowResult>('table_read_window', {
      sessionId,
      sheetIndex,
      rowOffset,
      rowLimit,
      colOffset,
      colLimit,
    }),
  tableQuery: (sessionId, query) => invoke<TableQueryResult>('table_query', { sessionId, query }),
  tableMutate: (sessionId, mutation) =>
    invoke<TableMutateResult>('table_mutate', { sessionId, mutation }),
  tableSave: (sessionId) => invoke<TableSaveResult>('table_save', { sessionId }),
  tableSaveAs: (sessionId, destPath, options) =>
    invoke<TableSaveResult>('table_save_as', {
      sessionId,
      destPath,
      options: options ?? null,
    }),
  tableClose: (sessionId) => invoke<boolean>('table_close', { sessionId }),
  gitStatus: (workspaceRoot) => invoke<GitStatusResult>('git_status', { workspaceRoot }),
  gitInit: (workspaceRoot) => invoke<GitStatusResult>('git_init', { workspaceRoot }),
  gitStage: (workspaceRoot, paths) => invoke<void>('git_stage', { workspaceRoot, paths }),
  gitUnstage: (workspaceRoot, paths) => invoke<void>('git_unstage', { workspaceRoot, paths }),
  gitDiscard: (workspaceRoot, paths) => invoke<void>('git_discard', { workspaceRoot, paths }),
  gitCommit: (workspaceRoot, message, amend = false) =>
    invoke<GitCommitSummary>('git_commit', { workspaceRoot, message, amend }),
  gitBranches: (workspaceRoot) => invoke<GitBranchInfo[]>('git_branches', { workspaceRoot }),
  gitCheckoutBranch: (workspaceRoot, name) =>
    invoke<void>('git_checkout_branch', { workspaceRoot, name }),
  gitCreateBranch: (workspaceRoot, name, checkout = true) =>
    invoke<GitBranchInfo>('git_create_branch', { workspaceRoot, name, checkout }),
  gitFetch: (workspaceRoot) => invoke<GitSyncResult>('git_fetch', { workspaceRoot }),
  gitPull: (workspaceRoot) => invoke<GitSyncResult>('git_pull', { workspaceRoot }),
  gitPush: (workspaceRoot) => invoke<GitSyncResult>('git_push', { workspaceRoot }),
  gitFileDiff: (workspaceRoot, relPath, staged) =>
    invoke<GitFileDiffResult>('git_file_diff', { workspaceRoot, relPath, staged }),
  gitIgnoreAppend: (workspaceRoot, pattern) =>
    invoke<GitIgnoreAppendResult>('git_ignore_append', { workspaceRoot, pattern }),
  gitUndoLastCommit: (workspaceRoot) =>
    invoke<GitUndoCommitResult>('git_undo_last_commit', { workspaceRoot }),
  gitLog: (workspaceRoot, skip = 0, limit = 30) =>
    invoke<GitLogResult>('git_log', { workspaceRoot, skip, limit }),
  gitCommitDiff: (workspaceRoot, sha, relPath = null) =>
    invoke<GitCommitDiffResult>('git_commit_diff', { workspaceRoot, sha, relPath }),
  gitStashList: (workspaceRoot) => invoke<GitStashEntry[]>('git_stash_list', { workspaceRoot }),
  gitStashSave: (workspaceRoot, message = null, includeUntracked = false) =>
    invoke<GitStashEntry>('git_stash_save', { workspaceRoot, message, includeUntracked }),
  gitStashApply: (workspaceRoot, index) =>
    invoke<void>('git_stash_apply', { workspaceRoot, index }),
  gitStashPop: (workspaceRoot, index) => invoke<void>('git_stash_pop', { workspaceRoot, index }),
  gitStashDrop: (workspaceRoot, index) => invoke<void>('git_stash_drop', { workspaceRoot, index }),
  gitStageHunk: (workspaceRoot, relPath, hunkIndex) =>
    invoke<void>('git_stage_hunk', { workspaceRoot, relPath, hunkIndex }),
  gitUnstageHunk: (workspaceRoot, relPath, hunkIndex) =>
    invoke<void>('git_unstage_hunk', { workspaceRoot, relPath, hunkIndex }),
  gitDiscardHunk: (workspaceRoot, relPath, hunkIndex) =>
    invoke<void>('git_discard_hunk', { workspaceRoot, relPath, hunkIndex }),
  antigravityProbe: () => invoke<AntigravityProbeResult>('antigravity_probe'),
  antigravityConnect: (workspaceRoot) =>
    invoke<AntigravityConnectResult>('antigravity_connect', { workspaceRoot }),
  antigravityDisconnect: () => invoke<void>('antigravity_disconnect'),
  antigravitySessionNew: (workspaceRoot) =>
    invoke<AntigravitySessionSummary>('antigravity_session_new', { workspaceRoot }),
  antigravitySessionList: (workspaceRoot) =>
    invoke<AntigravitySessionSummary[]>('antigravity_session_list', { workspaceRoot }),
  antigravitySessionLoad: (workspaceRoot, sessionId) =>
    invoke<AntigravitySessionLoadResult>('antigravity_session_load', {
      workspaceRoot,
      sessionId,
    }),
  antigravitySetConfig: (workspaceRoot, sessionId, config) =>
    invoke<void>('antigravity_set_config', {
      workspaceRoot,
      sessionId,
      modelId: config.modelId ?? null,
      modeId: config.modeId ?? null,
    }),
  antigravityPromptStart: (workspaceRoot, sessionId, prompt, fileRefs?: AntigravityFileRef[]) =>
    invoke<AntigravityPromptResult>('antigravity_prompt_start', {
      workspaceRoot,
      sessionId,
      prompt,
      fileRefs: fileRefs ?? [],
    }),
  antigravityPromptCancel: (sessionId) => invoke<void>('antigravity_prompt_cancel', { sessionId }),
  antigravityRespondPermission: (requestId, decision: AntigravityPermissionDecision) =>
    invoke<void>('antigravity_respond_permission', { requestId, decision }),
  onAntigravityEvent: (cb) => subscribeEvent<AntigravityEvent>('antigravity-event', cb),
  codexProbe: () => invoke<CodexProbeResult>('codex_probe'),
  codexInstall: (method) => invoke<CodexInstallStarted>('codex_install', { method }),
  codexCancelInstall: () => invoke<void>('codex_cancel_install'),
  codexConnect: (workspaceRoot) => invoke<CodexConnectionInfo>('codex_connect', { workspaceRoot }),
  codexDisconnect: () => invoke<void>('codex_disconnect'),
  codexModelList: () => invoke<CodexModelInfo[]>('codex_model_list'),
  codexThreadList: (workspaceRoot) =>
    invoke<CodexThreadSummary[]>('codex_thread_list', { workspaceRoot }),
  codexThreadStart: (workspaceRoot) =>
    invoke<CodexThreadSummary>('codex_thread_start', { workspaceRoot }),
  codexTurnStart: (threadId, input, contextFiles, model, approvalPolicy) =>
    invoke<CodexTurnStartResult>('codex_turn_start', {
      threadId,
      input,
      contextFiles,
      model: model ?? null,
      approvalPolicy: approvalPolicy ?? null,
    }),
  codexTurnInterrupt: (threadId, turnId) =>
    invoke<void>('codex_turn_interrupt', { threadId, turnId: turnId ?? null }),
  codexRespondApproval: (requestId, decision) =>
    invoke<void>('codex_respond_approval', { requestId, decision }),
  onCodexEvent: (cb) => subscribeEvent<CodexEvent>('codex-event', cb),
  onFsChanged: (cb) => {
    let active = true
    let unlisten: (() => void) | null = null
    void listen<{ paths: string[]; kinds: string[] }>('fs-changed', (event) => {
      if (active) cb(event.payload.paths, event.payload.kinds)
    }).then((u) => {
      if (active) unlisten = u
      else u()
    })
    return () => {
      active = false
      unlisten?.()
    }
  },
  onMenuCommand: (cb) => {
    let active = true
    let unlisten: (() => void) | null = null
    void listen<string>('menu-command', (event) => {
      if (active) cb(event.payload)
    }).then((u) => {
      if (active) unlisten = u
      else u()
    })
    return () => {
      active = false
      unlisten?.()
    }
  },
}
