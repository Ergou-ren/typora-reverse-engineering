import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type {
  Platform,
  DevConfig,
  MenuSpec,
  PlatformOS,
  OrphanedRecovery,
  FsDirEntry,
  WorkspaceFileEntry,
  SearchResultEvent,
  SearchDoneEvent,
} from './types'

interface RustDevConfig {
  open_path: string | null
  bench: boolean
  mode: string | null
  debug_commands: boolean
  workspace: string | null
}

const os: PlatformOS = 'mac' // macOS-first product; tauri builds are per-OS

export const tauriPlatform: Platform = {
  kind: 'tauri',
  os,
  readTextFile: (path) => invoke<string>('read_text_file', { path }),
  writeTextFile: (path, text) => invoke<void>('write_text_file', { path, text }),
  openMarkdownDialog: () => invoke<string | null>('open_markdown_dialog'),
  saveMarkdownDialog: (suggestedName) =>
    invoke<string | null>('save_markdown_dialog', { suggestedName }),
  saveExportDialog: (suggestedName, extension, docPath) =>
    invoke<string | null>('save_export_dialog', { suggestedName, extension, docPath }),
  startupElapsedMs: () => invoke<number>('startup_elapsed_ms'),
  devConfig: async () => {
    const c = await invoke<RustDevConfig>('dev_config')
    const cfg: DevConfig = {
      openPath: c.open_path,
      bench: c.bench,
      mode: c.mode === 'source' || c.mode === 'hybrid' ? c.mode : null,
      debugCommands: c.debug_commands,
      workspace: c.workspace,
    }
    return cfg
  },
  readKeybindings: async () => {
    const r = await invoke<{ path: string; text: string | null }>('read_keybindings')
    return r
  },
  openKeybindingsFile: () => invoke<string>('open_keybindings_file'),
  setMenu: (spec: MenuSpec) => invoke<void>('set_menu', { spec }),
  localImageUrl: (path) => `wbimg://localhost/${encodeURIComponent(path)}`,
  setDocumentState: (title, edited) => invoke<void>('set_document_state', { title, edited }),
  confirmUnsaved: async (fileName) =>
    invoke<'save' | 'discard' | 'cancel'>('confirm_unsaved', { fileName }),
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
  deleteRecovery: (id) => invoke<void>('recovery_delete', { id }),
  listOrphanedRecovery: () => invoke<OrphanedRecovery[]>('recovery_list_orphaned'),
  readRecovery: (id) => invoke<{ text: string; path: string | null }>('recovery_read', { id }),
  confirmRecovery: async (title, savedAtText, diskChanged) =>
    invoke<'recover' | 'discard' | 'later'>('confirm_recovery', {
      title,
      savedAtText,
      diskChanged,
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
  openFolderDialog: () => invoke<string | null>('open_folder_dialog'),
  listDir: (path, extensions) => invoke<FsDirEntry[]>('list_dir', { path, extensions }),
  watchWorkspace: (dir) => invoke<void>('watch_workspace', { dir }),
  watchFile: (path) => invoke<void>('watch_file', { path }),
  unwatchFile: (path) => invoke<void>('unwatch_file', { path }),
  canonicalizePath: (path) => invoke<string>('canonicalize_path', { path }),
  snapshotRect: async (x, y, w, h) => {
    const r = await invoke<Uint8Array | number[] | ArrayBuffer>('snapshot_rect', { x, y, w, h })
    if (r instanceof Uint8Array) return r as Uint8Array<ArrayBuffer>
    if (r instanceof ArrayBuffer) return new Uint8Array(r)
    return new Uint8Array(r)
  },
  checkDiskChange: (path) =>
    invoke<'unchanged' | 'changed' | 'deleted'>('check_disk_change', { path }),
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
  onSearchResult: (cb) => {
    let unlisten: (() => void) | null = null
    void listen<SearchResultEvent>('search-result', (event) => cb(event.payload)).then((u) => {
      unlisten = u
    })
    return () => unlisten?.()
  },
  onSearchDone: (cb) => {
    let unlisten: (() => void) | null = null
    void listen<SearchDoneEvent>('search-done', (event) => cb(event.payload)).then((u) => {
      unlisten = u
    })
    return () => unlisten?.()
  },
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
