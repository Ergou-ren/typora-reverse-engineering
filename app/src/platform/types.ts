export interface DevConfig {
  openPath: string | null
  bench: boolean
  mode: 'hybrid' | 'source' | null
  debugCommands: boolean
}

export type PlatformOS = 'mac' | 'windows' | 'linux'

export type MenuItemSpec =
  | { kind: 'command'; id: string; title: string; accelerator: string | null }
  | { kind: 'predefined'; name: string }
  | { kind: 'separator' }

export interface MenuSpec {
  submenus: { title: string; items: MenuItemSpec[] }[]
}

export interface Platform {
  readonly kind: 'tauri' | 'browser'
  readonly os: PlatformOS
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
  /** Reads keybindings.json; text is null when the file doesn't exist. */
  readKeybindings(): Promise<{ path: string; text: string | null }>
  /** Ensures keybindings.json exists (writes a template); returns its path. */
  openKeybindingsFile(): Promise<string>
  /** Installs the native menu from a spec. */
  setMenu(spec: MenuSpec): Promise<void>
  /** Subscribes to menu item clicks; callback receives the command id. */
  onMenuCommand(cb: (id: string) => void): () => void
  /** Builds a wbimg: URL for a local absolute image path; null when unsupported. */
  localImageUrl(path: string): string | null
  /** Sets the native window title and document-edited indicator. */
  setDocumentState(title: string, edited: boolean): Promise<void>
  /** Shows the unsaved-changes dialog; resolves to the user's choice. */
  confirmUnsaved(fileName: string): Promise<'save' | 'discard' | 'cancel'>
  /** After user confirmation: actually close the window or quit the app. */
  finishLeave(kind: 'close' | 'quit'): Promise<void>
  /** Subscribes to close/quit interception events. */
  onCloseRequested(cb: (kind: 'close' | 'quit') => void): () => void
}
