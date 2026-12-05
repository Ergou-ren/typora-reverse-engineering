import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { EditorState, EditorSelection, type StateCommand } from '@codemirror/state'
// deleteCharBackward/deleteCharForward are view-typed Commands but only use
// state + dispatch, so they are safe to drive with a state-only target.
import { markdown } from '@codemirror/lang-markdown'
import { deleteCharBackward, deleteCharForward } from '@codemirror/commands'
import { closeBrackets, deleteBracketPair } from '@codemirror/autocomplete'
import { GFM } from '@lezer/markdown'

// Behavior lock-in for R05 delimiter deletion: Typora deletes a single
// delimiter character per keypress (no pair-aware expansion) because the
// document is plain Markdown source. `backspace` runs the same chain the
// editor uses: deleteBracketPair first (empty pairs only), then
// deleteCharBackward; `forward-delete` runs deleteCharForward.

interface Case {
  id: string
  base: string
  position: number
  key: 'insert-x' | 'backspace' | 'forward-delete'
  result: string
}

const casesPath = fileURLToPath(
  new URL('../../../../evidence/r05-delimiter-deletion-results.json', import.meta.url),
)
const cases = JSON.parse(readFileSync(casesPath, 'utf8')) as Case[]

function mk(doc: string, pos: number) {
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

function run(cmd: StateCommand, state: EditorState) {
  let next = state
  cmd({
    state,
    dispatch: (tr) => {
      next = tr.state
    },
  })
  return next
}

const backward = deleteCharBackward as unknown as StateCommand
const forward = deleteCharForward as unknown as StateCommand

const backspaceChain: StateCommand = (target) => deleteBracketPair(target) || backward(target)

describe('R05 delimiter deletion (evidence-locked)', () => {
  for (const c of cases) {
    it(`${c.id}: ${c.key} at ${c.position} in ${JSON.stringify(c.base)}`, () => {
      let state = mk(c.base, c.position)
      if (c.key === 'backspace') {
        state = run(backspaceChain, state)
      } else if (c.key === 'forward-delete') {
        state = run(forward, state)
      } else {
        state = run((t) => {
          t.dispatch(t.state.update(t.state.replaceSelection('X')))
          return true
        }, state)
      }
      expect(state.doc.toString()).toBe(c.result)
    })
  }

  it('backspace inside an empty auto-paired () deletes both characters', () => {
    const state = run(backspaceChain, mk('()', 1))
    expect(state.doc.toString()).toBe('')
  })
})
