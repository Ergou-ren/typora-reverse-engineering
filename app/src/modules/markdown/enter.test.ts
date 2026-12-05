import { describe, it, expect } from 'vitest'
import {
  EditorState,
  EditorSelection,
  type SelectionRange,
  type StateCommand,
} from '@codemirror/state'
import { markdown, insertNewlineContinueMarkup } from '@codemirror/lang-markdown'
import { insertNewlineAndIndent } from '@codemirror/commands'
import { GFM } from '@lezer/markdown'
import { hybridEnter } from './enter'

function mk(doc: string, sel?: EditorSelection | SelectionRange) {
  const selection =
    sel instanceof EditorSelection
      ? sel
      : EditorSelection.create([sel ?? EditorSelection.cursor(doc.length)])
  return EditorState.create({
    doc,
    selection,
    extensions: [markdown({ extensions: [GFM] }), EditorState.allowMultipleSelections.of(true)],
  })
}

function run(cmd: StateCommand, state: EditorState) {
  let next = state
  const handled = cmd({
    state,
    dispatch: (tr) => {
      next = tr.state
    },
  })
  return {
    handled,
    doc: next.doc.toString(),
    head: next.selection.main.head,
    ranges: next.selection.ranges.map((r) => [r.from, r.to]),
  }
}

describe('hybridEnter', () => {
  it('paragraph end: abc| -> abc\\n\\n|', () => {
    const r = run(hybridEnter, mk('abc'))
    expect(r.handled).toBe(true)
    expect(r.doc).toBe('abc\n\n')
    expect(r.head).toBe(5)
  })

  it('splits mid-text: ab|c -> ab\\n\\n|c', () => {
    const r = run(hybridEnter, mk('abc', EditorSelection.cursor(2)))
    expect(r.doc).toBe('ab\n\nc')
    expect(r.head).toBe(4)
  })

  it('ATX heading: # t| -> # t\\n\\n|', () => {
    const r = run(hybridEnter, mk('# t'))
    expect(r.handled).toBe(true)
    expect(r.doc).toBe('# t\n\n')
    expect(r.head).toBe(5)
  })

  it('setext heading text line is handled', () => {
    const r = run(hybridEnter, mk('title\n===', EditorSelection.cursor(5)))
    expect(r.handled).toBe(true)
    expect(r.doc).toBe('title\n\n\n===')
    expect(r.head).toBe(7)
  })

  it('list item: returns false', () => {
    expect(run(hybridEnter, mk('- a')).handled).toBe(false)
  })

  it('blockquote: returns false', () => {
    expect(run(hybridEnter, mk('> a')).handled).toBe(false)
  })

  it('inside closed code block: returns false', () => {
    expect(run(hybridEnter, mk('```\nx\n```', EditorSelection.cursor(5))).handled).toBe(false)
  })

  it('table: returns false', () => {
    const doc = '| a |\n| - |\n| b |'
    expect(run(hybridEnter, mk(doc, EditorSelection.cursor(doc.length))).handled).toBe(false)
  })

  it('unclosed fence at doc end auto-closes', () => {
    const r = run(hybridEnter, mk('```py'))
    expect(r.handled).toBe(true)
    expect(r.doc).toBe('```py\n\n```')
    expect(r.head).toBe(6) // empty middle line
  })

  it('unclosed fence with content below auto-closes', () => {
    const r = run(hybridEnter, mk('x\n```js\nmore', EditorSelection.cursor(7)))
    expect(r.handled).toBe(true)
    expect(r.doc).toBe('x\n```js\n\n```\nmore')
    expect(r.head).toBe(8)
  })

  it('tilde fence auto-closes with tildes', () => {
    const r = run(hybridEnter, mk('~~~'))
    expect(r.handled).toBe(true)
    expect(r.doc).toBe('~~~\n\n~~~')
  })

  it('already-closed fence returns false on the opening line', () => {
    const r = run(hybridEnter, mk('```py\nx\n```', EditorSelection.cursor(5)))
    expect(r.handled).toBe(false)
  })

  it('multiple cursors in two paragraphs', () => {
    const state = mk(
      'aaa\n\nbbb',
      EditorSelection.create([EditorSelection.cursor(3), EditorSelection.cursor(8)]),
    )
    const r = run(hybridEnter, state)
    expect(r.handled).toBe(true)
    expect(r.doc).toBe('aaa\n\n\n\nbbb\n\n')
    expect(r.ranges).toEqual([
      [5, 5],
      [12, 12],
    ])
  })

  it('replaces a non-empty selection first', () => {
    const state = mk('abc', EditorSelection.range(1, 3))
    const r = run(hybridEnter, state)
    expect(r.handled).toBe(true)
    expect(r.doc).toBe('a\n\n')
    expect(r.head).toBe(3)
  })

  it('blank document / blank line: unhandled', () => {
    expect(run(hybridEnter, mk('')).handled).toBe(false)
    expect(run(hybridEnter, mk('a\n\nb', EditorSelection.cursor(2))).handled).toBe(false)
  })
})

describe('insertNewlineContinueMarkup (unchanged markdown behavior)', () => {
  it('- a| -> continues bullet', () => {
    const r = run(insertNewlineContinueMarkup, mk('- a'))
    expect(r.handled).toBe(true)
    expect(r.doc).toBe('- a\n- ')
    expect(r.head).toBe(6)
  })

  it('- [ ] a| -> continues task', () => {
    const r = run(insertNewlineContinueMarkup, mk('- [ ] a'))
    expect(r.handled).toBe(true)
    expect(r.doc).toBe('- [ ] a\n- [ ] ')
    expect(r.head).toBe(14)
  })

  it('1. a| -> increments to 2.', () => {
    const r = run(insertNewlineContinueMarkup, mk('1. a'))
    expect(r.handled).toBe(true)
    expect(r.doc).toBe('1. a\n2. ')
    expect(r.head).toBe(8)
  })

  it('> a| -> continues quote', () => {
    const r = run(insertNewlineContinueMarkup, mk('> a'))
    expect(r.handled).toBe(true)
    expect(r.doc).toBe('> a\n> ')
    expect(r.head).toBe(6)
  })

  it('empty - | exits the list', () => {
    const r = run(insertNewlineContinueMarkup, mk('- '))
    // CM 6.5.x behavior: pressing Enter on an empty bullet removes the
    // marker, leaving an empty line (caret at 0).
    expect(r.handled).toBe(true)
    expect(r.doc).toBe('')
    expect(r.head).toBe(0)
  })
})

describe('Shift-Enter stays plain newline (standardKeymap binding)', () => {
  it('insertNewlineAndIndent in a paragraph inserts a single newline', () => {
    const r = run(insertNewlineAndIndent, mk('abc'))
    expect(r.handled).toBe(true)
    expect(r.doc).toBe('abc\n')
    expect(r.head).toBe(4)
  })
})
