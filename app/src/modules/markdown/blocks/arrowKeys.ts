// Keyboard entry into replaced blocks (ADR 0002 §2.6 base editing keys —
// same category as hybridEnter, not table bindings). CM treats a replaced
// range as atomic: arrow motions skip over a rendered block entirely, so a
// keyboard-only user could never reveal it. These handlers return false
// unless the motion would cross a replaced block; then the caret lands at
// the block's edge, which reveals it (inclusive rule). Shift-extending
// selections keep the default behavior.
import { EditorSelection, Prec } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { blockReplacedRanges } from './field'

function singleCaret(view: EditorView): number | null {
  const sel = view.state.selection
  if (sel.ranges.length !== 1 || !sel.main.empty) return null
  return sel.main.head
}

function placeCaret(view: EditorView, pos: number): boolean {
  view.dispatch({
    selection: EditorSelection.cursor(Math.max(0, Math.min(pos, view.state.doc.length))),
  })
  return true
}

function verticalEntry(view: EditorView, forward: boolean): boolean {
  const pos = singleCaret(view)
  if (pos === null) return false
  const replaced = blockReplacedRanges(view.state)
  if (replaced.length === 0) return false
  const target = view.moveVertically(view.state.selection.main, forward)
  for (const b of replaced) {
    if (forward && b.from > pos && b.from <= target.head) {
      return placeCaret(view, b.from)
    }
    if (!forward && b.to < pos && b.to >= target.head) {
      return placeCaret(view, b.to)
    }
  }
  return false
}

function horizontalEntry(view: EditorView, forward: boolean): boolean {
  const pos = singleCaret(view)
  if (pos === null) return false
  const replaced = blockReplacedRanges(view.state)
  for (const b of replaced) {
    // Caret at the line end right before the block: right-arrow would jump
    // over it — step onto the block start instead.
    if (forward && pos < b.from && b.from - pos <= 1) {
      return placeCaret(view, b.from)
    }
    // Caret at the line start right after the block.
    if (!forward && pos > b.to && pos - b.to <= 1) {
      return placeCaret(view, b.to)
    }
  }
  return false
}

export function blockArrowKeys() {
  return Prec.high(
    keymap.of([
      { key: 'ArrowDown', run: (v) => verticalEntry(v, true) },
      { key: 'ArrowUp', run: (v) => verticalEntry(v, false) },
      { key: 'ArrowRight', run: (v) => horizontalEntry(v, true) },
      { key: 'ArrowLeft', run: (v) => horizontalEntry(v, false) },
    ]),
  )
}
