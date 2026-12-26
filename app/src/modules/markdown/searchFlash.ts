// Transient line flash for search-result jumps (§6.3): a StateEffect carries
// the target line range; a StateField turns it into a line decoration with
// a fading background; a second effect removes it after ~900ms.
import { StateEffect, StateField, type Range } from '@codemirror/state'
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view'

export interface FlashRange {
  from: number
  to: number
}

export const flashLines = StateEffect.define<FlashRange>()
export const clearFlash = StateEffect.define<null>()

const flashDeco = Decoration.line({ class: 'wb-searchflash-line' })

export const searchFlashField: StateField<DecorationSet> = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    if (tr.docChanged) deco = Decoration.none
    for (const effect of tr.effects) {
      if (effect.is(flashLines)) {
        const lines: Range<Decoration>[] = []
        const start = tr.state.doc.lineAt(effect.value.from)
        const endLine = tr.state.doc.lineAt(Math.min(effect.value.to, tr.state.doc.length))
        for (let n = start.number; n <= endLine.number; n++) {
          const line = tr.state.doc.line(n)
          lines.push(flashDeco.range(line.from))
        }
        deco = Decoration.set(lines, true)
      } else if (effect.is(clearFlash)) {
        deco = Decoration.none
      }
    }
    return deco
  },
  provide: (field) => EditorView.decorations.from(field),
})

/** Flashes the block containing `pos` (its lines) for ~900ms. */
export function flashAt(view: EditorView, from: number, to: number): void {
  view.dispatch({ effects: flashLines.of({ from, to }) })
  setTimeout(() => {
    try {
      view.dispatch({ effects: clearFlash.of(null) })
    } catch {
      /* view destroyed */
    }
  }, 900)
}
