import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { Platform, DevConfig, MenuSpec, PlatformOS } from './types'

interface RustDevConfig {
  open_path: string | null
  bench: boolean
  mode: string | null
  debug_commands: boolean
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
  startupElapsedMs: () => invoke<number>('startup_elapsed_ms'),
  devConfig: async () => {
    const c = await invoke<RustDevConfig>('dev_config')
    const cfg: DevConfig = {
      openPath: c.open_path,
      bench: c.bench,
      mode: c.mode === 'source' || c.mode === 'hybrid' ? c.mode : null,
      debugCommands: c.debug_commands,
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
