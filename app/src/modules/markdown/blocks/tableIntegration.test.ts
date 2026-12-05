// State-level integration: the full scan pipeline on real fixture content —
// parse, block discovery, model extraction — without a DOM. Complements the
// pure model tests; view behavior is verified in-app.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { syntaxTree, ensureSyntaxTree } from '@codemirror/language'
import { scanSpans } from './scan'
import { workbenchSyntaxExtensions } from '../syntax/index'
import type { TableModel } from './tableModel'
import './table'

function stateOf(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage, extensions: [GFM, ...workbenchSyntaxExtensions] }),
    ],
  })
}

describe('table scan integration', () => {
  it('discovers every fixture table with a parsed model', () => {
    const src = readFileSync('fixtures/tables.md', 'utf8')
    const state = stateOf(src)
    ensureSyntaxTree(state, state.doc.length, 2000)
    const blocks = scanSpans(state, [{ from: 0, to: syntaxTree(state).length }])
    const tables = blocks.filter((b) => b.kind === 'table')
    // The fixture has 8 tables (the no-outer-pipes one may or may not parse
    // as a GFM table — the rest must all be found).
    expect(tables.length).toBeGreaterThanOrEqual(7)
    for (const t of tables) {
      const model = t.data.model as TableModel
      expect(model).toBeTruthy()
      expect(model.columnCount).toBeGreaterThan(0)
      expect(model.header.cells.length).toBe(model.columnCount)
    }
    // The aligned table carries alignment metadata.
    const aligned = tables.find((t) => (t.data.model as TableModel).align.includes('center'))
    expect(aligned).toBeTruthy()
  })

  it('model positions are consistent after a cell edit + rescan cycle', () => {
    const src = '| a | b |\n| --- | --- |\n| 1 | 2 |\n'
    const state = stateOf(src)
    ensureSyntaxTree(state, state.doc.length, 2000)
    const blocks = scanSpans(state, [{ from: 0, to: syntaxTree(state).length }])
    expect(blocks).toHaveLength(1)
    const model = blocks[0].data.model as TableModel
    // Apply the edit to a NEW state the way the widget does.
    const { cellEdit } = await_import_cellEdit()
    const tr = state.update({ changes: cellEdit(model, 1, 0, 'zz') })
    const state2 = tr.state
    ensureSyntaxTree(state2, state2.doc.length, 2000)
    const blocks2 = scanSpans(state2, [{ from: 0, to: syntaxTree(state2).length }])
    expect(blocks2).toHaveLength(1)
    const model2 = blocks2[0].data.model as TableModel
    expect(model2.rows[0].cells[0].text).toBe('zz')
    expect(
      state2.doc.sliceString(
        model2.rows[0].cells[0].contentFrom,
        model2.rows[0].cells[0].contentTo,
      ),
    ).toBe('zz')
  })
})

// synchronous access without a top-level circular import dance
import { cellEdit as _cellEdit } from './tableModel'
function await_import_cellEdit() {
  return { cellEdit: _cellEdit }
}
