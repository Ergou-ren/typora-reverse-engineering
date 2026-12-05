import type { EditorView } from '@codemirror/view'

export type Scope = 'global' | `module:${string}`

export interface CommandContext {
  editor: EditorView | null
}

export interface Command {
  id: string
  title: string
  scope: Scope
  /** True when the command is safe to run while focus is inside a block
   * widget (e.g. a table cell): it must not act on CM's selection, which
   * sits at the block boundary during widget editing. Module-scope commands
   * without this flag never run from widget focus — neither through keys
   * (the dispatcher) nor through the menu. */
  widgetSafe?: boolean
  run(ctx: CommandContext): boolean | Promise<boolean>
}

export interface Binding {
  key: string
  command: string
  scope?: Scope
  unbind?: boolean
}

export interface KeybindingsFile {
  version: 1
  bindings: Binding[]
}

export type PlatformOS = 'mac' | 'windows' | 'linux'
