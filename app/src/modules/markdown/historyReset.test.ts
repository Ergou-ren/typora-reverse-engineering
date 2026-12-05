// Loading a document must not leave the previous document's edits in undo
// history: undoing after a load would apply stale changes onto the new doc.
import { describe, it, expect } from 'vitest'
import { EditorState, Transaction } from '@codemirror/state'
import { history, undoDepth } from '@codemirror/commands'
import { Compartment } from '@codemirror/state'

// Mirror of the production mechanism in App.tsx setDocument.
const historyCompartment = new Compartment()

function mkView(doc: string) {
  return EditorState.create({
    doc,
    extensions: [historyCompartment.of(history())],
  })
}

function loadDoc(state: EditorState, text: string): EditorState {
  let s = state.update({
    changes: { from: 0, to: state.doc.length, insert: text },
    annotations: Transaction.addToHistory.of(false),
    effects: historyCompartment.reconfigure([]),
  }).state
  s = s.update({ effects: historyCompartment.reconfigure(history()) }).state
  return s
}

describe('history reset across document loads', () => {
  it('undo after loading another document does nothing', () => {
    let state = mkView('document A')
    // Edit doc A — undoable.
    state = state.update({ changes: { from: 0, insert: 'EDIT ' } }).state
    expect(state.doc.toString()).toBe('EDIT document A')
    // Load doc B through the setDocument mechanism.
    state = loadDoc(state, 'document B')
    expect(state.doc.toString()).toBe('document B')
    // Undo must not resurrect doc A's edit or the load itself.
    expect(undoDepth(state)).toBe(0)
    expect(state.doc.toString()).toBe('document B')
  })

  it('the load itself is not undoable', () => {
    let state = mkView('document A')
    state = loadDoc(state, 'document B')
    expect(undoDepth(state)).toBe(0)
  })

  it('edits after the load are undoable normally', () => {
    let state = mkView('document A')
    state = loadDoc(state, 'document B')
    state = state.update({ changes: { from: 0, insert: 'X' } }).state
    expect(undoDepth(state)).toBe(1)
  })
})
