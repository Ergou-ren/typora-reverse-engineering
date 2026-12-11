// @vitest-environment jsdom
// ADR 0012 §2.2 / Issue #53: table cells render shortcodes like the rest of
// the hybrid view. Both the cell renderer and gemoji are lazily loaded, so the
// grid refreshes itself once they arrive.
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
    // Lazy renderer + lazy name table are both in flight: raw text first.
    expect(cell(view, 1, 0)?.textContent).toBe(':smile:')
    await vi.waitFor(() => expect(cell(view, 1, 0)?.textContent).toBe('😄'))
    expect(cell(view, 1, 1)?.textContent).toBe(':nope:')
    expect(cell(view, 0, 0)?.textContent).toBe('h')
  })
})
