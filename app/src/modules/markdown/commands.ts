// Markdown module commands: thin wrappers over @codemirror/commands operating
// on ctx.editor.
import { syntaxTree } from '@codemirror/language'
import type { SyntaxNode } from '@lezer/common'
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
import type { Command, CommandContext, Binding } from '../../commands/types'
import type { EditorMode } from './editor'
import { platform } from '../../platform'
import { getSettings, setSettings } from '../../settings/store'
import { findCommands } from './find'
import { tableCommands, tableBindings, delegateToTable, tableCellFocused } from './tableCommands'
import { toggleInlineMark } from './inlineMarks'
import { indentLessRealTab, indentMoreRealTab, tabIndentSettingFacet } from './tabIndent'

const SCOPE = 'module:markdown' as const

function cmCommand(
  id: string,
  title: string,
  fn: (target: { state: never; dispatch: never }) => boolean,
  titleKey?: import('../../i18n').Key,
  widgetSafe?: boolean,
): Command {
  return {
    id,
    title,
    titleKey,
    scope: SCOPE,
    ...(widgetSafe ? { widgetSafe: true } : {}),
    run(ctx) {
      if (!ctx.editor) return false
      return fn(ctx.editor as never)
    },
  }
}

/** Wraps the selection in `delim`, or removes the pair already around it
 * (ADR 0012 §2.2). Not widgetSafe: it acts on CM's selection, which sits at
 * the block boundary while a table cell widget is focused. */
function toggleMarkCommand(
  id: string,
  title: string,
  titleKey: import('../../i18n').Key,
  delim: string,
): Command {
  return {
    id,
    title,
    titleKey,
    scope: SCOPE,
    palette: true,
    run(ctx) {
      const view = ctx.editor
      if (!view || view.composing || view.state.readOnly) return false
      if (delim.startsWith('*')) {
        // The same indentation can start code or continue a list paragraph.
        // Consume the shortcut in code without invoking native rich-text editing.
        const tree = syntaxTree(view.state)
        for (const { from } of view.state.selection.ranges) {
          const end = view.state.doc.lineAt(from).to
          for (let node: SyntaxNode | null = tree.resolve(end, -1); node; node = node.parent) {
            if (node.name === 'FencedCode' || node.name === 'CodeBlock') return true
          }
        }
      }
      const toggle = toggleInlineMark(view.state.doc, view.state.selection.ranges, delim)
      if (!toggle) return false
      view.dispatch({
        changes: toggle.changes,
        selection: toggle.selection,
        userEvent: 'input.toggle',
        scrollIntoView: true,
      })
      return true
    },
  }
}

function runIndentMore({ editor }: CommandContext, tab: boolean): boolean {
  if (!editor || editor.composing || editor.state.readOnly) return false
  return editor.state.facet(tabIndentSettingFacet) === 'tab'
    ? indentMoreRealTab(editor, tab)
    : indentMore(editor)
}

export function markdownCommands(opts: {
  getMode: () => EditorMode
  onToggleMode: () => void
  onToggleSplitMode?: () => void
  onCycleSplitLayout?: () => void
}): {
  commands: Command[]
  bindings: Binding[]
} {
  const commands: Command[] = [
    {
      id: 'editor.toggleSourceMode',
      title: 'Toggle Source Mode',
      titleKey: 'cmd.editor.toggleSourceMode' as const,
      scope: SCOPE,
      run: () => {
        opts.onToggleMode()
        return true
      },
    },
    {
      id: 'editor.toggleSplitMode',
      title: 'Toggle Split Preview',
      titleKey: 'cmd.editor.toggleSplitMode' as const,
      scope: SCOPE,
      run: () => {
        if (!opts.onToggleSplitMode) return false
        opts.onToggleSplitMode()
        return true
      },
    },
    {
      id: 'editor.cycleSplitLayout',
      title: 'Cycle Split Layout',
      titleKey: 'cmd.editor.cycleSplitLayout' as const,
      scope: SCOPE,
      run: () => {
        if (!opts.onCycleSplitLayout) return false
        opts.onCycleSplitLayout()
        return true
      },
    },
    {
      id: 'editor.toggleFocusParagraph',
      title: 'Focus Paragraph Mode',
      titleKey: 'cmd.editor.toggleFocusParagraph' as const,
      scope: SCOPE,
      palette: true,
      keywords: ['focus', 'paragraph', 'duanluo', 'jujiao'],
      widgetSafe: true,
      run: () => {
        const next = !getSettings()['editor.focusParagraph']
        void setSettings({ 'editor.focusParagraph': next })
        return true
      },
    },
    {
      id: 'editor.toggleTypewriterMode',
      title: 'Typewriter Mode',
      titleKey: 'cmd.editor.toggleTypewriterMode' as const,
      scope: SCOPE,
      palette: true,
      keywords: ['typewriter', 'center', 'daziji'],
      widgetSafe: true,
      run: () => {
        const next = !getSettings()['editor.typewriterMode']
        void setSettings({ 'editor.typewriterMode': next })
        return true
      },
    },
    {
      id: 'editor.undo',
      title: 'Undo',
      titleKey: 'cmd.editor.undo' as const,
      scope: SCOPE,
      widgetSafe: true,
      run(ctx) {
        const card = ctx.card as { undo?: () => boolean } | null
        if (card?.undo) return card.undo()
        if (!ctx.editor) return false
        return undo(ctx.editor)
      },
    },
    {
      id: 'editor.redo',
      title: 'Redo',
      titleKey: 'cmd.editor.redo' as const,
      scope: SCOPE,
      widgetSafe: true,
      run(ctx) {
        const card = ctx.card as { redo?: () => boolean } | null
        if (card?.redo) return card.redo()
        if (!ctx.editor) return false
        return redo(ctx.editor)
      },
    },
    {
      id: 'editor.pasteAsPlainText',
      title: 'Paste as Plain Text',
      titleKey: 'cmd.editor.pasteAsPlainText' as const,
      scope: SCOPE,
      widgetSafe: true,
      run(ctx) {
        const view = ctx.editor
        if (!view || view.state.readOnly) return false
        const active = document.activeElement
        const inTableCell = tableCellFocused(ctx) && active instanceof HTMLElement
        void platform.readClipboardText().then((text) => {
          if (!text) return
          if (inTableCell && active.isConnected) {
            const flat = text.replace(/\r?\n/g, ' ')
            const sel = window.getSelection()
            if (!sel || sel.rangeCount === 0) return
            const range = sel.getRangeAt(0)
            range.deleteContents()
            const node = document.createTextNode(flat)
            range.insertNode(node)
            range.setStartAfter(node)
            range.collapse(true)
            sel.removeAllRanges()
            sel.addRange(range)
            active.dispatchEvent(new Event('input', { bubbles: true }))
            return
          }
          if (!view.dom.isConnected || view.state.readOnly) return
          view.dispatch({
            ...view.state.replaceSelection(text),
            userEvent: 'input.paste',
            scrollIntoView: true,
          })
          view.focus()
        })
        return true
      },
    },
    {
      id: 'editor.insertTab',
      title: 'Insert Tab or Indent',
      titleKey: 'cmd.editor.insertTab',
      scope: SCOPE,
      run: (ctx) => runIndentMore(ctx, true),
    },
    {
      id: 'editor.indentMore',
      title: 'Indent More',
      titleKey: 'cmd.editor.indentMore' as const,
      scope: SCOPE,
      run: (ctx) => runIndentMore(ctx, false),
    },
    {
      id: 'editor.indentLess',
      title: 'Indent Less',
      titleKey: 'cmd.editor.indentLess' as const,
      scope: SCOPE,
      run(ctx) {
        const view = ctx.editor
        if (!view || view.composing || view.state.readOnly) return false
        if (view.state.facet(tabIndentSettingFacet) === 'tab') {
          return indentLessRealTab(view)
        }
        return indentLess(view)
      },
    },
    {
      id: 'editor.moveLineUp',
      title: 'Move Line Up',
      titleKey: 'cmd.editor.moveLineUp' as const,
      scope: SCOPE,
      widgetSafe: true,
      run(ctx) {
        // Inside a focused table cell this is a row move (R09 Option+Arrow).
        if (tableCellFocused(ctx)) return delegateToTable('moveRowUp', ctx)
        if (!ctx.editor) return false
        return (moveLineUp as never as (t: unknown) => boolean)(ctx.editor)
      },
    },
    {
      id: 'editor.moveLineDown',
      title: 'Move Line Down',
      titleKey: 'cmd.editor.moveLineDown' as const,
      scope: SCOPE,
      widgetSafe: true,
      run(ctx) {
        if (tableCellFocused(ctx)) return delegateToTable('moveRowDown', ctx)
        if (!ctx.editor) return false
        return (moveLineDown as never as (t: unknown) => boolean)(ctx.editor)
      },
    },
    cmCommand('editor.copyLineUp', 'Copy Line Up', copyLineUp as never),
    cmCommand('editor.copyLineDown', 'Copy Line Down', copyLineDown as never),
    cmCommand('editor.deleteLine', 'Delete Line', deleteLine as never),
    {
      id: 'editor.insertBlankLine',
      title: 'Insert Blank Line',
      titleKey: 'cmd.editor.insertBlankLine' as const,
      scope: SCOPE,
      widgetSafe: true,
      run(ctx) {
        // Mod-Enter inside a focused cell inserts a table row below.
        if (tableCellFocused(ctx)) return delegateToTable('insertRowBelow', ctx)
        if (!ctx.editor) return false
        return (insertBlankLine as never as (t: unknown) => boolean)(ctx.editor)
      },
    },
    cmCommand('editor.simplifySelection', 'Simplify Selection', simplifySelection as never),
    toggleMarkCommand('editor.toggleBold', 'Bold', 'cmd.editor.toggleBold', '**'),
    toggleMarkCommand('editor.toggleItalic', 'Italic', 'cmd.editor.toggleItalic', '*'),
    toggleMarkCommand('editor.toggleHighlight', 'Highlight', 'cmd.editor.toggleHighlight', '=='),
    toggleMarkCommand(
      'editor.toggleSuperscript',
      'Superscript',
      'cmd.editor.toggleSuperscript',
      '^',
    ),
    toggleMarkCommand('editor.toggleSubscript', 'Subscript', 'cmd.editor.toggleSubscript', '~'),
    {
      id: 'editor.sendCodeBlockToTerminal',
      title: 'Send Code Block to Terminal',
      titleKey: 'cmd.editor.sendCodeBlockToTerminal' as const,
      scope: SCOPE,
      palette: true,
      keywords: ['terminal', 'send', 'code', 'run', 'zhongduan', 'fasong', 'daimakuai'],
      run(ctx) {
        const card = ctx.card as { sendActiveCodeBlockToTerminal?: () => boolean } | undefined
        if (typeof card?.sendActiveCodeBlockToTerminal !== 'function') return false
        return card.sendActiveCodeBlockToTerminal()
      },
    },
    ...findCommands().commands,
    ...tableCommands(),
  ]

  const bindings: Binding[] = [
    { key: 'Mod-/', command: 'editor.toggleSourceMode' },
    { key: 'Alt-Mod-/', command: 'editor.toggleSplitMode' },
    { key: 'Mod-z', command: 'editor.undo' },
    { key: 'Mod-Shift-z', command: 'editor.redo' },
    { key: 'Alt-Shift-Mod-v', command: 'editor.pasteAsPlainText' },
    { key: 'Mod-]', command: 'editor.indentMore' },
    { key: 'Tab', command: 'editor.insertTab' },
    { key: 'Mod-[', command: 'editor.indentLess' },
    { key: 'Shift-Tab', command: 'editor.indentLess' },
    { key: 'Alt-ArrowUp', command: 'editor.moveLineUp' },
    { key: 'Alt-ArrowDown', command: 'editor.moveLineDown' },
    { key: 'Shift-Alt-ArrowUp', command: 'editor.copyLineUp' },
    { key: 'Shift-Alt-ArrowDown', command: 'editor.copyLineDown' },
    { key: 'Shift-Mod-k', command: 'editor.deleteLine' },
    { key: 'Mod-Enter', command: 'editor.insertBlankLine' },
    { key: 'Escape', command: 'editor.simplifySelection' },
    { key: 'Mod-b', command: 'editor.toggleBold' },
    { key: 'Mod-i', command: 'editor.toggleItalic' },
    { key: 'Mod-Shift-h', command: 'editor.toggleHighlight' },
    { key: 'Mod-Shift-u', command: 'editor.toggleSuperscript' },
    { key: 'Mod-Shift-d', command: 'editor.toggleSubscript' },
    ...findCommands().bindings,
    ...tableBindings(),
  ]
  // Mod-y redo is a windows/linux convention; on macOS ⌘Y is not a redo key.
  if (platform.os !== 'mac') {
    bindings.push({ key: 'Mod-y', command: 'editor.redo' })
  }
  return { commands, bindings }
}
