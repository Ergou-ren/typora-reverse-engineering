// @vitest-environment jsdom
// ADR 0012 §2.2 / Issue #53: the hybrid view renders `:name:` as the emoji
// once the lazily imported name table lands, and reveals the source while the
// caret is inside.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { hybridModeView } from './hybridView'
import { workbenchSyntaxExtensions } from './syntax/index'

// emoji.ts caches the table process-wide, so loading the real one would make
// the "first frame is raw" assertion depend on which file ran first in the
// worker. Drive the module directly instead; the real gemoji load is covered
// by emoji.test.ts.
const table = vi.hoisted(() => ({
  names: null as ReadonlyMap<string, string> | null,
  pending: null as Promise<ReadonlyMap<string, string> | null> | null,
  resolve: null as ((names: ReadonlyMap<string, string> | null) => void) | null,
}))

vi.mock('./emoji', () => ({
  loadedEmojiNames: () => table.names,
  loadEmojiNames: () => {
    table.pending ??= new Promise((resolve) => {
      table.resolve = resolve
    })
    return table.pending
  },
  looksLikeShortcode: (text: string) => /:[-a-z0-9_+]+:/.test(text),
}))

/** Resolves the pending load as a view's gemoji chunk would. */
function provideNames(entries: [string, string][] = [['smile', '😄']]): void {
  const names = new Map(entries)
  table.names = names
  table.resolve?.(names)
}

/** The chunk failed to load: emoji.ts resolves to null and never retries. */
function failNames(): void {
  table.resolve?.(null)
}

const views: EditorView[] = []

beforeEach(() => {
  table.names = null
  table.pending = null
  table.resolve = null
})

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
    provideNames()
    await vi.waitFor(() => expect(text()).toBe('x 😄 :nope: y'))
  })

  it('reveals the source while the caret is inside', () => {
    provideNames()
    const { view, text } = mount('x :smile: y')
    expect(text()).toBe('x 😄 y')
    // Same wb-* hook as every other widget.
    expect(view.dom.querySelector('.wb-emoji')?.textContent).toBe('😄')
    view.dispatch({ selection: { anchor: 4 } })
    expect(text()).toBe('x :smile: y')
    view.dispatch({ selection: { anchor: 0 } })
    expect(text()).toBe('x 😄 y')
  })

  it('recomputes in every view that saw a shortcode, not only the first', async () => {
    const first = mount('a :smile:')
    // Mounted while the load is still pending: this view must subscribe too.
    const second = mount('b :smile:')
    expect(first.text()).toBe('a :smile:')
    expect(second.text()).toBe('b :smile:')
    provideNames()
    await vi.waitFor(() => expect(first.text()).toBe('a 😄'))
    await vi.waitFor(() => expect(second.text()).toBe('b 😄'))
  })

  it('leaves a shortcode inside inline code alone', () => {
    provideNames()
    const { text } = mount('x `:smile:` y')
    expect(text()).toBe('x :smile: y')
  })

  it('keeps the source and stops waiting when the table fails to load', async () => {
    const { view, text } = mount('x :smile: y')
    const dispatch = vi.spyOn(view, 'dispatch')
    failNames()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(text()).toBe('x :smile: y')
    // No retry, no dispatch loop: the source just stays as written.
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('does not dispatch into a view destroyed while the table loads', async () => {
    const { view } = mount('x :smile: y')
    view.destroy()
    const dispatch = vi.spyOn(view, 'dispatch')
    provideNames()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(dispatch).not.toHaveBeenCalled()
  })
})
