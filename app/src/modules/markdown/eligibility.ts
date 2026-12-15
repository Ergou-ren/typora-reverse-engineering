// Shared selection-reveal eligibility (R05RT-18/19): a range is eligible iff
// it is empty, OR it sits on one line without covering that whole line.
// Ineligible ranges (select-all, full-line triple-click, multi-line) reveal
// nothing. Used by both the inline hybrid layer and the block layer.
import { Facet, type EditorState } from '@codemirror/state'

/** When true on an EditorState (e.g. the split-mode read-only preview pane),
 * `eligibleRanges` always returns `[]` so neither inline marks nor block
 * widgets ever reveal raw Markdown source on selection or click (Issue #105). */
export const previewOnlyFacet = Facet.define<boolean, boolean>({
  combine: (values) => values.some(Boolean),
})

export interface SelRange {
  from: number
  to: number
}

export function intersectsInclusive(a: SelRange, b: SelRange): boolean {
  return a.from <= b.to && b.from <= a.to
}

export function eligibleRanges(state: EditorState): readonly SelRange[] {
  if (state.facet(previewOnlyFacet)) return []
  return state.selection.ranges.filter((r) => {
    if (r.from === r.to) return true
    const lf = state.doc.lineAt(r.from)
    const lt = state.doc.lineAt(r.to)
    if (lf.number !== lt.number) return false
    return !(r.from <= lf.from && r.to >= lf.to)
  })
}

export function anyIntersects(ranges: readonly SelRange[], node: SelRange): boolean {
  return ranges.some((r) => intersectsInclusive(r, node))
}
