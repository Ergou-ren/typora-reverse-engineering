export interface DevConfig {
  openPath: string | null
  bench: boolean
  mode: 'hybrid' | 'source' | null
}

export interface Platform {
  readonly kind: 'tauri' | 'browser'
  readTextFile(path: string): Promise<string>
  writeTextFile(path: string, text: string): Promise<void>
  /** Opens a native file picker; returns the chosen path or null. */
  openMarkdownDialog(): Promise<string | null>
  /** Opens a native save picker; returns the chosen path or null. */
  saveMarkdownDialog(suggestedName: string): Promise<string | null>
  /** Milliseconds elapsed since the process started (Tauri) or module load (browser). */
  startupElapsedMs(): Promise<number>
  /** Dev-only config: startup file, typing benchmark, initial mode. */
  devConfig(): Promise<DevConfig>
}
