import { describe, it, expect } from 'vitest'
import { EditorState, EditorSelection, type StateCommand } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { closeBrackets, insertBracket, deleteBracketPair } from '@codemirror/autocomplete'
import { deleteCharBackward } from '@codemirror/commands'
import { GFM } from '@lezer/markdown'

// Mirrors the closeBrackets setup installed in createMarkdownEditor
// (src/editor/editor.ts): markdown first, then the languageData override
// restricting pairing to ( [ { only.
function mk(doc: string, pos = doc.length) {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(pos),
    extensions: [
      markdown({ extensions: [GFM] }),
      closeBrackets(),
      EditorState.languageData.of(() => [{ closeBrackets: { brackets: ['(', '[', '{'] } }]),
    ],
  })
}

function paired(doc: string, ch: string, pos = doc.length) {
  const state = mk(doc, pos)
  const tr = insertBracket(state, ch)
  if (!tr) return null
  return { doc: tr.state.doc.toString(), head: tr.state.selection.main.head }
}

describe('auto-pair (insertBracket)', () => {
  it('( pairs to () with caret inside', () => {
    const r = paired('', '(')
    expect(r).toEqual({ doc: '()', head: 1 })
  })

  it('[ pairs to [] with caret inside', () => {
    const r = paired('', '[')
    expect(r).toEqual({ doc: '[]', head: 1 })
  })

  it('{ pairs to {} with caret inside', () => {
    const r = paired('', '{')
    expect(r).toEqual({ doc: '{}', head: 1 })
  })

  it('" does not pair', () => {
    expect(paired('', '"')).toBeNull()
  })

  it("' does not pair", () => {
    expect(paired('', "'")).toBeNull()
  })

  it('* does not pair', () => {
    expect(paired('', '*')).toBeNull()
  })

  it('` does not pair', () => {
    expect(paired('', '`')).toBeNull()
  })

  it('typing ) right after auto-pairing ( skips over the auto-inserted )', () => {
    // skip-over applies to brackets the pairing machinery inserted itself
    // (tracked in its state field), not to pre-existing text
    const opened = insertBracket(mk(''), '(')!
    const state = opened.state
    const tr = insertBracket(state, ')')
    expect(tr).not.toBeNull()
    expect(tr!.state.doc.toString()).toBe('()')
    expect(tr!.state.selection.main.head).toBe(2)
  })

  it('Backspace in (|) deletes both characters', () => {
    const state = mk('()', 1)
    let next = state
    const handled = deleteBracketPair({
      state,
      dispatch: (tr) => {
        next = tr.state
      },
    })
    expect(handled).toBe(true)
    expect(next.doc.toString()).toBe('')
  })

  it('Backspace in (a|) falls through to single-char deletion', () => {
    const state = mk('(a)', 2)
    let next = state
    deleteBracketPair({
      state,
      dispatch: (tr) => {
        next = tr.state
      },
    })
    // not an empty pair: deleteBracketPair must not fire
    expect(next.doc.toString()).toBe('(a)')
    let next2 = state
    const backward = deleteCharBackward as unknown as StateCommand
    backward({
      state,
      dispatch: (tr) => {
        next2 = tr.state
      },
    })
    expect(next2.doc.toString()).toBe('()')
  })
})
