import { describe, it, expect } from 'vitest'
import {
  EditorSelection,
  EditorState,
  type Transaction,
  type TransactionSpec,
} from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { markdown } from '@codemirror/lang-markdown'
import { history, undo } from '@codemirror/commands'
import { sharedMarkdownExtensions } from './parserConfig'
import { markdownCommands } from './commands'
import type { Command } from '../../commands/types'

const { commands } = markdownCommands({ getMode: () => 'hybrid', onToggleMode: () => {} })

function command(id: string): Command {
  const cmd = commands.find((c) => c.id === id)
  if (!cmd) throw new Error(`missing command ${id}`)
  return cmd
}

// The commands only read `state` and call `dispatch`, so a state-only
// stand-in keeps the test free of view measurement (jsdom has no
// getClientRects, which CodeMirror needs to measure a real view).
interface ViewStub {
  state: EditorState
  dispatch: (tr: Transaction | TransactionSpec) => void
}

function viewFor(doc: string, from: number, to = from): ViewStub {
  const view: ViewStub = {
    state: EditorState.create({
      doc,
      selection: EditorSelection.range(from, to),
      extensions: [history(), markdown({ extensions: sharedMarkdownExtensions })],
    }),
    dispatch: (tr) => {
      view.state = 'state' in tr ? tr.state : view.state.update(tr).state
    },
  }
  return view
}

function run(id: string, view: ViewStub): boolean | Promise<boolean> {
  return command(id).run({ editor: view as unknown as EditorView, card: null })
}

describe('format commands (ADR 0012 §2.2)', () => {
  it.each([
    ['editor.toggleBold', '**'],
    ['editor.toggleItalic', '*'],
  ])('preserves reverse selection, empty caret and history for %s', (id, mark) => {
    expect(command(id).palette).toBe(true)
    const view = viewFor('正文', 2, 0)
    expect(run(id, view)).toBe(true)
    expect(view.state.doc.toString()).toBe(mark + '正文' + mark)
    expect(view.state.selection.main).toMatchObject({ anchor: mark.length + 2, head: mark.length })
    expect(undo(view as unknown as EditorView)).toBe(true)
    expect(view.state.doc.toString()).toBe('正文')
    const empty = viewFor('ab', 1)
    expect(run(id, empty)).toBe(true)
    expect(empty.state.selection.main.head).toBe(1 + mark.length)
    expect(empty.state.doc.toString()).toBe('a' + mark + mark + 'b')
  })

  it.each([
    ['editor.toggleBold', '**'],
    ['editor.toggleItalic', '*'],
  ])('protects code blocks but formats indented prose with %s', (id, mark) => {
    for (const prefix of [' \t', '    ', '    code\n\t', '```ts\n']) {
      const doc = prefix + '正文' + (prefix.startsWith('```') ? '\n```' : '')
      for (const [from, to] of [
        [0, 2],
        [2, 2],
      ]) {
        const view = viewFor(doc, prefix.length + from, prefix.length + to)
        const before = view.state
        expect(run(id, view)).toBe(true)
        expect(view.state).toBe(before)
      }
    }
    for (const prefix of ['', '\t', '   ', '前文\n \t', '- 清单\n    ']) {
      const view = viewFor(prefix + '正文', prefix.length, prefix.length + 2)
      expect(run(id, view)).toBe(true)
      expect(view.state.doc.toString()).toBe(prefix + mark + '正文' + mark)
      expect(run(id, view)).toBe(true)
      expect(view.state.doc.toString()).toBe(prefix + '正文')
    }
  })

  it('are registered in the markdown module scope', () => {
    for (const id of [
      'editor.toggleHighlight',
      'editor.toggleSuperscript',
      'editor.toggleSubscript',
    ]) {
      expect(command(id).scope).toBe('module:markdown')
      expect(command(id).widgetSafe).toBeUndefined()
    }
  })

  it('highlight wraps the selection and keeps it selected', () => {
    const view = viewFor('hello', 0, 5)
    expect(run('editor.toggleHighlight', view)).toBe(true)
    expect(view.state.doc.toString()).toBe('==hello==')
    expect([view.state.selection.main.from, view.state.selection.main.to]).toEqual([2, 7])
  })

  it('an empty selection gets a pair with the caret inside', () => {
    const view = viewFor('ab', 1)
    expect(run('editor.toggleSuperscript', view)).toBe(true)
    expect(view.state.doc.toString()).toBe('a^^b')
    expect(view.state.selection.main.from).toBe(2)
  })

  it('running the command again removes the pair', () => {
    const view = viewFor('==hello==', 2, 7)
    expect(run('editor.toggleHighlight', view)).toBe(true)
    expect(view.state.doc.toString()).toBe('hello')
    expect([view.state.selection.main.from, view.state.selection.main.to]).toEqual([0, 5])
  })

  it('subscript leaves strikethrough untouched', () => {
    const view = viewFor('~~text~~', 2, 6)
    expect(run('editor.toggleSubscript', view)).toBe(false)
    expect(view.state.doc.toString()).toBe('~~text~~')
  })

  it('does nothing without a focused editor', () => {
    expect(command('editor.toggleHighlight').run({ editor: null, card: null })).toBe(false)
  })

  it('is a single undo step', () => {
    const view = viewFor('hello', 0, 5)
    run('editor.toggleHighlight', view)
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe('hello')
    expect([view.state.selection.main.from, view.state.selection.main.to]).toEqual([0, 5])
  })
})
