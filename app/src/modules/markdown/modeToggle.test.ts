import { describe, it, expect } from 'vitest'
import { EditorState, Compartment } from '@codemirror/state'
import { history, undo } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'

// Toggling hybrid/source reconfigures a Compartment on the *same* state, so
// selection and undo history must survive. This mirrors what toggleMode()
// dispatches.
describe('mode toggle preserves state', () => {
  it('selection and undo history survive a compartment reconfigure', () => {
    const comp = new Compartment()
    let state = EditorState.create({
      doc: 'hello **bold** x',
      selection: { anchor: 9 },
      extensions: [
        EditorState.allowMultipleSelections.of(true),
        history(),
        comp.of([]),
        markdown({ extensions: [GFM] }),
      ],
    })
    // make an undoable edit, then place the selection inside bold
    state = state.update({ changes: { from: 16, insert: '!' } }).state
    state = state.update({ selection: { anchor: 9 } }).state
    const selBefore = state.selection.main.anchor
    // reconfigure the compartment (the mode toggle)
    state = state.update({ effects: comp.reconfigure([]) }).state
    expect(state.selection.main.anchor).toBe(selBefore)
    expect(state.doc.toString()).toBe('hello **bold** x!')
    // undo still reaches back across the toggle
    undo({
      state,
      dispatch: (tr) => {
        state = tr.state
      },
    })
    expect(state.doc.toString()).toBe('hello **bold** x')
  })
})
