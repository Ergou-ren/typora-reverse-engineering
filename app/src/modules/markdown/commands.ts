// Markdown module commands: thin wrappers over @codemirror/commands operating
// on ctx.editor.
import {
  undo,
  redo,
  indentMore,
  indentLess,
  moveLineUp,
  moveLineDown,
  copyLineUp,
  copyLineDown,
  deleteLine,
  insertBlankLine,
  simplifySelection,
} from '@codemirror/commands'
import type { Command, Binding } from '../../commands/types'
import type { EditorMode } from './editor'
import { platform } from '../../platform'
import { findCommands } from './find'

const SCOPE = 'module:markdown' as const

function cmCommand(
  id: string,
  title: string,
  fn: (target: { state: never; dispatch: never }) => boolean,
): Command {
  return {
    id,
    title,
    scope: SCOPE,
    run(ctx) {
      if (!ctx.editor) return false
      return fn(ctx.editor as never)
    },
  }
}

export function markdownCommands(opts: { getMode: () => EditorMode; onToggleMode: () => void }): {
  commands: Command[]
  bindings: Binding[]
} {
  const commands: Command[] = [
    {
      id: 'editor.toggleSourceMode',
      title: 'Toggle Source Mode',
      scope: SCOPE,
      run: () => {
        opts.onToggleMode()
        return true
      },
    },
    cmCommand('editor.undo', 'Undo', undo as never),
    cmCommand('editor.redo', 'Redo', redo as never),
    cmCommand('editor.indentMore', 'Indent More', indentMore as never),
    cmCommand('editor.indentLess', 'Indent Less', indentLess as never),
    cmCommand('editor.moveLineUp', 'Move Line Up', moveLineUp as never),
    cmCommand('editor.moveLineDown', 'Move Line Down', moveLineDown as never),
    cmCommand('editor.copyLineUp', 'Copy Line Up', copyLineUp as never),
    cmCommand('editor.copyLineDown', 'Copy Line Down', copyLineDown as never),
    cmCommand('editor.deleteLine', 'Delete Line', deleteLine as never),
    cmCommand('editor.insertBlankLine', 'Insert Blank Line', insertBlankLine as never),
    cmCommand('editor.simplifySelection', 'Simplify Selection', simplifySelection as never),
    ...findCommands().commands,
  ]

  const bindings: Binding[] = [
    { key: 'Mod-/', command: 'editor.toggleSourceMode' },
    { key: 'Mod-z', command: 'editor.undo' },
    { key: 'Mod-Shift-z', command: 'editor.redo' },
    { key: 'Mod-]', command: 'editor.indentMore' },
    { key: 'Mod-[', command: 'editor.indentLess' },
    { key: 'Alt-ArrowUp', command: 'editor.moveLineUp' },
    { key: 'Alt-ArrowDown', command: 'editor.moveLineDown' },
    { key: 'Shift-Alt-ArrowUp', command: 'editor.copyLineUp' },
    { key: 'Shift-Alt-ArrowDown', command: 'editor.copyLineDown' },
    { key: 'Shift-Mod-k', command: 'editor.deleteLine' },
    { key: 'Mod-Enter', command: 'editor.insertBlankLine' },
    { key: 'Escape', command: 'editor.simplifySelection' },
    ...findCommands().bindings,
  ]
  // Mod-y redo is a windows/linux convention; on macOS ⌘Y is not a redo key.
  if (platform.os !== 'mac') {
    bindings.push({ key: 'Mod-y', command: 'editor.redo' })
  }
  return { commands, bindings }
}
