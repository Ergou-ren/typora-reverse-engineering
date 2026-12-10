// Test support: helpers for tests that need a complete syntax tree.
import type { EditorState } from '@codemirror/state'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'

/**
 * Returns a state whose Language state field holds the complete parse tree.
 *
 * ensureSyntaxTree() only advances the parse context: syntaxTree(state) keeps
 * returning the tree snapshot taken when the state was created (a 20 ms
 * budget, and only the first 3000 characters of longer documents). When that
 * initial parse is interrupted, scans silently see a truncated document.
 * Applying an empty transaction makes the field adopt the finished tree — the
 * same thing forceParsing() does internally for views (Issue #30).
 */
export function fullyParsed(state: EditorState, timeout = 5000): EditorState {
  const tree = ensureSyntaxTree(state, state.doc.length, timeout)
  if (!tree || tree.length < state.doc.length) {
    throw new Error(`syntax tree did not cover the document within ${timeout} ms`)
  }
  if (syntaxTree(state).length >= state.doc.length) return state
  const parsed = state.update({}).state
  if (syntaxTree(parsed).length < state.doc.length) {
    throw new Error('syntax tree field still holds a partial tree after re-applying it')
  }
  return parsed
}
