import type { EditorView } from '@codemirror/view'

export type Scope = 'global' | `module:${string}`

export interface CommandContext {
  editor: EditorView | null
}

export interface Command {
  id: string
  title: string
  scope: Scope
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
