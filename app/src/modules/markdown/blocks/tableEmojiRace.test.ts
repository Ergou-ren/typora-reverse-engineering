// @vitest-environment jsdom
// Issue #53 review: two cards with tables can mount in the same tick, so the
// second one renders its cells while the lazy cell renderer is still loading.
// Its `syncCellDisplay` takes the "no renderer yet" early return — the emoji
// subscription must happen before that return, otherwise the card keeps showing
// `:smile:` after the name table arrives.
//
// Kept in its own file: `cellRenderer` is module-level state, so this test has
// to run before anything loads it.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { workbenchSyntaxExtensions } from '../syntax/index'
import { fullyParsed } from '../testSupport'
import { blockLayerExtension } from './field'
import './table' // registers the table block renderer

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

describe('two views mounting while the cell renderer loads (ADR 0012 §2.2)', () => {
  it('subscribes both views and renders the emoji in both', async () => {
    const first = mountGrid(DOC)
    const second = mountGrid(DOC) // same tick: the renderer is still loading
    // The request happens before the renderer early-return, so it is already
    // pending here — with the old ordering this is null and the second view
    // would never refresh.
    expect(table.pending).not.toBeNull()
    provideNames()
    await vi.waitFor(() => expect(cell(first, 1, 0)?.textContent).toBe('😄'), { timeout: 5000 })
    await vi.waitFor(() => expect(cell(second, 1, 0)?.textContent).toBe('😄'), { timeout: 5000 })
    expect(cell(second, 1, 1)?.textContent).toBe(':nope:')
  })
})
