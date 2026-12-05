// ViewPlugin wrapping computeHybridDecorations: processes only visible ranges
// and maps (rather than rebuilds) decorations during IME composition.
import {
  Decoration,
  ViewPlugin,
  type DecorationSet,
  type EditorView,
  type ViewUpdate,
} from '@codemirror/view'
import { RangeSetBuilder } from '@codemirror/state'
import { computeHybridDecorations } from './hybrid'
import type { EditorState } from '@codemirror/state'

function buildDecorations(state: EditorState, ranges: readonly { from: number; to: number }[]): DecorationSet {
  const { hidden, marks } = computeHybridDecorations(state, ranges)
  const all: { from: number; to: number; deco: Decoration }[] = []
  for (const h of hidden) {
    if (h.from < h.to) all.push({ from: h.from, to: h.to, deco: Decoration.replace({}) })
  }
  for (const m of marks) {
    if (m.from < m.to) all.push({ from: m.from, to: m.to, deco: Decoration.mark({ class: m.class }) })
  }
  // RangeSetBuilder ordering: start ascending, then longer first.
  all.sort((a, b) => a.from - b.from || b.to - a.to)
  const builder = new RangeSetBuilder<Decoration>()
  for (const r of all) builder.add(r.from, r.to, r.deco)
  return builder.finish()
}

export function hybridModeView() {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet

      constructor(view: EditorView) {
        this.decorations = buildDecorations(view.state, view.visibleRanges)
      }

      update(update: ViewUpdate) {
        // IME guard: rebuilding decorations mid-composition breaks CJK input.
        // Map the existing set through the changes and rebuild once the
        // composition is over.
        if (update.view.composing) {
          this.decorations = this.decorations.map(update.changes)
          return
        }
        if (
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          update.transactions.length > 0
        ) {
          this.decorations = buildDecorations(update.state, update.view.visibleRanges)
        }
      }
    },
    {
      decorations: (v) => v.decorations,
      eventHandlers: {
        // compositionend does not always produce an update with
        // composing === false; force one so decorations rebuild.
        compositionend(_event, view) {
          setTimeout(() => {
            if (!view.composing) view.dispatch({})
          }, 0)
        },
      },
    },
  )
}
