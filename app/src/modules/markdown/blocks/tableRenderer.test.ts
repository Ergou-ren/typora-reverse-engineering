// @vitest-environment jsdom
// The cell renderer is a small chunk that pulls a large shared module, and it
// loads in parallel with gemoji: either can land first. A view that rendered
// cells while the renderer loaded must be re-rendered when it arrives — before
// this was per-view, a second card stayed on raw text (and so never picked up
// the emoji name table either).
//
// Kept in its own file: `cellRenderer` is module-level state, so this test must
// run before any other table render in the same module graph.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { workbenchSyntaxExtensions } from '../syntax/index'
import { fullyParsed } from '../testSupport'
import { blockLayerExtension } from './field'
import './table' // registers the table block renderer

const views: EditorView[] = []

afterEach(() => {
  while (views.length > 0) views.pop()!.destroy()
  document.body.innerHTML = ''
})

const DOC = ['| **h** | n |', '| --- | --- |', '| a | b |'].join('\n')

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

describe('lazy cell renderer arrival', () => {
  it('re-renders the cells of every view that mounted while it loaded', async () => {
    const first = mountGrid(DOC)
    const second = mountGrid(DOC) // same tick: the renderer is still loading
    await vi.waitFor(() => expect(cell(first, 0, 0)?.innerHTML).toContain('<strong>'), {
      timeout: 5000,
    })
    await vi.waitFor(() => expect(cell(second, 0, 0)?.innerHTML).toContain('<strong>'), {
      timeout: 5000,
    })
  })
})
