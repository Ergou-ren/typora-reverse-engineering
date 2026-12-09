import { describe, it, expect, vi } from 'vitest'
import { EditorState, Text, type Transaction } from '@codemirror/state'
import { SearchQuery, search, replaceAll, setSearchQuery } from '@codemirror/search'
import { findCommands, countMatches } from './find'
import { getCommand } from '../../commands/registry'
import { registerCommand } from '../../commands/registry'

describe('find commands', () => {
  it('registers all five find commands with correct bindings', () => {
    const { commands, bindings } = findCommands()
    const ids = commands.map((c) => c.id)
    expect(ids).toEqual([
      'find.open',
      'find.replace',
      'find.next',
      'find.previous',
      'find.selectAllMatches',
    ])
    const byCommand = Object.fromEntries(bindings.map((b) => [b.command, b.key]))
    expect(byCommand['find.open']).toBe('Mod-f')
    expect(byCommand['find.replace']).toBe('Mod-Alt-f')
    expect(byCommand['find.next']).toBe('Mod-g')
    expect(byCommand['find.previous']).toBe('Mod-Shift-g')
    expect(byCommand['find.selectAllMatches']).toBeUndefined()
  })

  it('commands are registered in the registry when module loads', () => {
    for (const c of findCommands().commands) registerCommand(c)
    expect(getCommand('find.open')?.title).toBe('Find…')
    expect(getCommand('find.replace')?.title).toBe('Find and Replace…')
  })

  it('dispatches shared find commands to a focused PDF card', () => {
    const { commands } = findCommands()
    const byId = new Map(commands.map((c) => [c.id, c]))
    expect(byId.get('find.open')?.scope).toBe('global')
    expect(byId.get('find.next')?.scope).toBe('global')
    expect(byId.get('find.previous')?.scope).toBe('global')
    expect(byId.get('find.replace')?.scope).toBe('module:markdown')

    const target = {
      kind: 'pdf',
      openFind: vi.fn(() => true),
      findNext: vi.fn(() => true),
      findPrevious: vi.fn(() => true),
    }
    const card = target as never
    expect(byId.get('find.open')?.run({ editor: null, card })).toBe(true)
    expect(byId.get('find.next')?.run({ editor: null, card })).toBe(true)
    expect(byId.get('find.previous')?.run({ editor: null, card })).toBe(true)
    expect(target.openFind).toHaveBeenCalledTimes(1)
    expect(target.findNext).toHaveBeenCalledTimes(1)
    expect(target.findPrevious).toHaveBeenCalledTimes(1)
  })
})

// replaceAll is a view-typed Command but uses only state+dispatch (same
// pattern as deletion.test.ts) — a state-backed mock avoids needing a DOM.
// View commands may dispatch Transactions or bare specs, sometimes several
// in one call — mirror EditorView.dispatch semantics loosely.
interface StateView {
  state: EditorState
  dispatch: (...args: (Transaction | object)[]) => void
}

function makeView(doc: string): StateView {
  const view: StateView = {
    state: EditorState.create({ doc, extensions: [search()] }),
    dispatch(...args) {
      for (const a of args) {
        view.state = (a as Transaction).state ?? view.state.update(a as never).state
      }
    },
  }
  return view
}

function runReplaceAll(view: StateView): boolean {
  return (replaceAll as never as (v: StateView) => boolean)(view)
}

describe('replace all', () => {
  it('replaces every match in a small doc', () => {
    const view = makeView('foo bar foo baz foo')
    view.dispatch(
      view.state.update({
        effects: setSearchQuery.of(new SearchQuery({ search: 'foo', replace: 'qux' })),
      }),
    )
    expect(runReplaceAll(view)).toBe(true)
    expect(view.state.doc.toString()).toBe('qux bar qux baz qux')
  })

  it('regex toggle: pattern with regexp true matches groups', () => {
    const view = makeView('abc123 def456')
    view.dispatch(
      view.state.update({
        effects: setSearchQuery.of(
          new SearchQuery({ search: '[a-z]+([0-9]+)', replace: 'num-$1', regexp: true }),
        ),
      }),
    )
    runReplaceAll(view)
    expect(view.state.doc.toString()).toBe('num-123 num-456')
  })

  it('case sensitivity off matches case-insensitively', () => {
    const view = makeView('Foo FOO foo')
    view.dispatch(
      view.state.update({
        effects: setSearchQuery.of(new SearchQuery({ search: 'foo', replace: 'x' })),
      }),
    )
    runReplaceAll(view)
    expect(view.state.doc.toString()).toBe('x x x')
  })
})

describe('countMatches cap logic', () => {
  it('counts exact matches', () => {
    const q = new SearchQuery({ search: 'ab' })
    expect(countMatches(Text.of('ab cd ab ef ab'.split('\n')), q, 1000)).toBe(3)
  })

  it('returns the cap when matches exceed it', () => {
    const q = new SearchQuery({ search: 'a' })
    const big = 'a'.repeat(5000)
    expect(countMatches(Text.of([big]), q, 1000)).toBe(1000)
  })

  it('empty or invalid query counts zero', () => {
    expect(countMatches(Text.of(['abc']), new SearchQuery({ search: '' }), 1000)).toBe(0)
  })

  it('multiline doc counted across newlines', () => {
    const q = new SearchQuery({ search: 'x' })
    expect(countMatches(Text.of('x\\nx\\nx'.split('\n')), q, 1000)).toBe(3)
  })
})
