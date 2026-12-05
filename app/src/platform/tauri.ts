import { invoke } from '@tauri-apps/api/core'
import type { Platform, DevConfig } from './types'

interface RustDevConfig {
  open_path: string | null
  bench: boolean
  mode: string | null
}

export const tauriPlatform: Platform = {
  kind: 'tauri',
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
    }
    return cfg
  },
}
