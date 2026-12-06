import type { EditorView } from '@codemirror/view'
import type { CardInstance } from '../shell/types'

export type Scope = 'global' | `module:${string}` | `card:${string}`

export interface CommandContext {
  /** The focused Markdown card's view, when one exists — kept so existing
   * markdown/table/find commands work unchanged. */
  editor: EditorView | null
  /** The focused card (ADR 0004 §2.7). */
  card: CardInstance | null
}

export interface Command {
  id: string
  title: string
  /** i18n key resolving to the localized title; `title` is the English
   * fallback for commands without one (tests, internal helpers). */
  titleKey?: import('../i18n').Key
  scope: Scope
  /** True when the command is safe to run while focus is inside a block
   * widget (e.g. a table cell): it must not act on CM's selection, which
   * sits at the block boundary during widget editing. Module-scope commands
   * without this flag never run from widget focus — neither through keys
   * (the dispatcher) nor through the menu. */
  widgetSafe?: boolean
  /** Visible in the command palette (§7.1). Dev/internal commands omit this. */
  palette?: boolean
  /** Extra match targets for palette search — may include hand-written pinyin. */
  keywords?: string[]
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
