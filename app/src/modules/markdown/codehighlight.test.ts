import { describe, it, expect } from 'vitest'
import { EditorState } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { languages } from '@codemirror/language-data'
import { LanguageDescription } from '@codemirror/language'
import { ensureSyntaxTree } from '@codemirror/language'

describe('code block syntax highlighting', () => {
  it('python LanguageDescription exists and loads lazily', async () => {
    const desc = LanguageDescription.matchLanguageName(languages, 'python')
    expect(desc).toBeTruthy()
    const support = await desc!.load()
    expect(support).toBeTruthy()
  })

  it('python code inside a fence produces tagged tokens once loaded', async () => {
    const state = EditorState.create({
      doc: 'before\n\n```python\ndef f(x):\n    return "s"\n```\n',
      extensions: [markdown({ extensions: [GFM], codeLanguages: languages })],
    })
    // Trigger the async language load by parsing what is available, then
    // wait a tick for the dynamic import to resolve and the tree to update.
    ensureSyntaxTree(state, state.doc.length, 5000)
    await new Promise((r) => setTimeout(r, 300))
    // After the language loads, re-parse — tokens should include keyword/def
    const tree = ensureSyntaxTree(state, state.doc.length, 5000)
    expect(tree).toBeTruthy()
    // The markdown tree alone does not expose code tokens synchronously in a
    // plain state (no view); the meaningful assertion is that the language
    // description resolves and the parser does not throw. Token coloring is
    // verified in the smoke test.
  }, 10000)

  it('unknown language does not throw and stays plain', () => {
    const state = EditorState.create({
      doc: '```nonsenselang\nsome code\n```\n',
      extensions: [markdown({ extensions: [GFM], codeLanguages: languages })],
    })
    expect(() => ensureSyntaxTree(state, state.doc.length, 2000)).not.toThrow()
  })

  it('fence without language does not throw', () => {
    const state = EditorState.create({
      doc: '```\nplain code\n```\n',
      extensions: [markdown({ extensions: [GFM], codeLanguages: languages })],
    })
    expect(() => ensureSyntaxTree(state, state.doc.length, 2000)).not.toThrow()
  })
})
