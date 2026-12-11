// @vitest-environment jsdom
// ADR 0012 §2.2 / Issue #53: the hybrid view renders `:name:` as the emoji
// once the lazily imported name table lands, and reveals the source while the
// caret is inside.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { hybridModeView } from './hybridView'
import { workbenchSyntaxExtensions } from './syntax/index'
import { loadEmojiNames } from './emoji'

const views: EditorView[] = []

afterEach(() => {
  while (views.length > 0) views.pop()!.destroy()
  document.body.innerHTML = ''
})

function mount(doc: string): { view: EditorView; text: () => string } {
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        markdown({ base: markdownLanguage, extensions: [GFM, ...workbenchSyntaxExtensions] }),
        hybridModeView(),
      ],
    }),
  })
  views.push(view)
  return { view, text: () => parent.textContent ?? '' }
}

describe('emoji in the hybrid view (ADR 0012 §2.2)', () => {
  it('shows raw text first, then the emoji once the name table arrives', async () => {
    const { text } = mount('x :smile: :nope: y')
    expect(text()).toBe('x :smile: :nope: y')
    await vi.waitFor(() => expect(text()).toBe('x 😄 :nope: y'))
  })

  it('reveals the source while the caret is inside', () => {
    const { view, text } = mount('x :smile: y')
    // The table is loaded by now (module-level cache shared across the file).
    expect(text()).toBe('x 😄 y')
    view.dispatch({ selection: { anchor: 4 } })
    expect(text()).toBe('x :smile: y')
    view.dispatch({ selection: { anchor: 0 } })
    expect(text()).toBe('x 😄 y')
  })

  it('leaves a shortcode inside inline code alone', async () => {
    await loadEmojiNames()
    const { text } = mount('x `:smile:` y')
    expect(text()).toBe('x :smile: y')
  })
})
