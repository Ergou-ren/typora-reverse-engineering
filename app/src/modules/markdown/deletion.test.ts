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
import { sharedMarkdownExtensions } from './parserConfig'
import { computeHybridDecorations } from './hybrid'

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

// ADR 0012 §2.2 marks must delete exactly like bold (R05): the hidden
// delimiters are real source characters, one keypress removes one character,
// and nothing is atomic.
describe('R05 delimiter deletion — highlight, superscript, subscript', () => {
  function mkShared(doc: string, pos: number) {
    return EditorState.create({
      doc,
      selection: EditorSelection.cursor(pos),
      extensions: [markdown({ extensions: sharedMarkdownExtensions })],
    })
  }

  const markCases: [string, number, 'backspace' | 'forward-delete', string][] = [
    ['==hi==', 6, 'backspace', '==hi='],
    ['==hi==', 2, 'backspace', '=hi=='],
    ['==hi==', 0, 'forward-delete', '=hi=='],
    ['X^2^', 4, 'backspace', 'X^2'],
    ['H~2~O', 4, 'backspace', 'H~2O'],
    ['H~2~O', 1, 'forward-delete', 'H2~O'],
  ]

  for (const [base, pos, key, expected] of markCases) {
    it(`${key} at ${pos} in ${JSON.stringify(base)} removes one character`, () => {
      const state = run(key === 'backspace' ? backspaceChain : forward, mkShared(base, pos))
      expect(state.doc.toString()).toBe(expected)
    })
  }

  it('the construct stops rendering once a delimiter character is gone', () => {
    const state = run(backspaceChain, mkShared('==hi==', 6))
    const result = computeHybridDecorations(state, [{ from: 0, to: state.doc.length }])
    expect(result.marks.some((m) => m.class === 'wb-mark')).toBe(false)
    expect(result.hidden).toHaveLength(0)
  })
})
