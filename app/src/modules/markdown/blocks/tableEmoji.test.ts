// @vitest-environment jsdom
// ADR 0012 §2.2 / Issue #53: table cells render shortcodes like the rest of
// the hybrid view. Both the cell renderer and gemoji are lazily loaded, so the
// grid refreshes itself once they arrive.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { workbenchSyntaxExtensions } from '../syntax/index'
import { fullyParsed } from '../testSupport'
import { blockLayerExtension } from './field'
import './table' // registers the table block renderer

// Drive the name table instead of loading the real one: emoji.ts caches it
// process-wide, so a real load would make the "raw text first" assertion
// depend on which file ran first in the worker.
const table = vi.hoisted(() => ({
  names: null as ReadonlyMap<string, string> | null,
  pending: null as Promise<ReadonlyMap<string, string> | null> | null,
  resolve: null as ((names: ReadonlyMap<string, string> | null) => void) | null,
}))

vi.mock('../emoji', () => ({
  loadedEmojiNames: () => table.names,
  loadEmojiNames: () => {
    table.pending ??= new Promise((resolve) => {
      table.resolve = resolve
    })
    return table.pending
  },
  looksLikeShortcode: (text: string) => /:[-a-z0-9_+]+:/.test(text),
}))

function provideNames(entries: [string, string][] = [['smile', '😄']]): void {
  const names = new Map(entries)
  table.names = names
  table.resolve?.(names)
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

const DOC = ['| h | n |', '| --- | --- |', '| :smile: | :nope: |'].join('\n')

function mountGrid(doc: string): EditorView {
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  const state = fullyParsed(
    EditorState.create({
      doc,
      extensions: [
        markdown({ base: markdownLanguage, extensions: [GFM, ...workbenchSyntaxExtensions] }),
        blockLayerExtension(),
      ],
    }),
  )
  const view = new EditorView({ parent, state })
  views.push(view)
  return view
}

function cell(view: EditorView, row: number, col: number): HTMLElement | null {
  return view.dom.querySelector<HTMLElement>(`.wb-table-cell[data-row="${row}"][data-col="${col}"]`)
}

describe('emoji in table cells (ADR 0012 §2.2)', () => {
  it('replaces a known name and leaves the unknown one, once loaded', async () => {
    const view = mountGrid(DOC)
    await vi.waitFor(() => expect(cell(view, 1, 0)).not.toBeNull())
    // Cell renderer and name table are both lazy: raw text first.
    expect(cell(view, 1, 0)?.textContent).toBe(':smile:')
    // The refresh is requested when a cell first renders with a shortcode.
    await vi.waitFor(() => expect(table.pending).not.toBeNull())
    provideNames()
    await vi.waitFor(() => expect(cell(view, 1, 0)?.textContent).toBe('😄'))
    expect(cell(view, 1, 1)?.textContent).toBe(':nope:')
    expect(cell(view, 0, 0)?.textContent).toBe('h')
  })

  it('refreshes every view that rendered a shortcode, not only the first', async () => {
    const first = mountGrid(DOC)
    await vi.waitFor(() => expect(cell(first, 1, 0)).not.toBeNull())
    await vi.waitFor(() => expect(table.pending).not.toBeNull())
    // Mounted while the name table is still pending: this view must subscribe.
    const second = mountGrid(DOC)
    await vi.waitFor(() => expect(cell(second, 1, 0)).not.toBeNull())
    provideNames()
    await vi.waitFor(() => expect(cell(first, 1, 0)?.textContent).toBe('😄'))
    await vi.waitFor(() => expect(cell(second, 1, 0)?.textContent).toBe('😄'))
  })

  it('does not refresh a view destroyed while the table loads', async () => {
    const view = mountGrid(DOC)
    await vi.waitFor(() => expect(cell(view, 1, 0)).not.toBeNull())
    await vi.waitFor(() => expect(table.pending).not.toBeNull())
    view.destroy()
    provideNames()
    await new Promise((resolve) => setTimeout(resolve, 20))
    // The detached grid keeps its raw text: a closed card is not re-rendered.
    expect(cell(view, 1, 0)?.textContent).toBe(':smile:')
  })
})
