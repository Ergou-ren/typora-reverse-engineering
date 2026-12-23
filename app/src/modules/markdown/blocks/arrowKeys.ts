// Keyboard entry into replaced blocks (ADR 0002 §2.6 base editing keys —
// same category as hybridEnter, not table bindings). CM treats a replaced
// range as atomic: arrow motions skip over a rendered block entirely, so a
// keyboard-only user could never reveal it. These handlers return false
// unless the motion would cross a replaced block; then the caret lands at
// the block's edge, which reveals it (inclusive rule). Shift-extending
// selections keep the default behavior.
import { EditorSelection, Prec } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { replacedBlockList } from './field'
import { rendererForKind } from './registry'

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

export function enterReplacedBlock(
  view: EditorView,
  block: {
    kind: string
    lineFrom: number
    lineTo: number
    from: number
    to: number
    data: Record<string, unknown>
  },
  direction: 'down' | 'up' | 'left' | 'right',
): boolean {
  const hook = rendererForKind(block.kind)?.enter
  if (hook && hook(view, block as never, direction)) return true
  return placeCaret(
    view,
    direction === 'down' || direction === 'right' ? block.lineFrom : block.lineTo,
  )
}

function verticalEntry(view: EditorView, forward: boolean): boolean {
  const pos = singleCaret(view)
  if (pos === null) return false
  const target = view.moveVertically(view.state.selection.main, forward)
  const replaced = replacedBlockList(view.state, {
    from: Math.min(pos, target.head),
    to: Math.max(pos, target.head),
  })
  if (replaced.length === 0) return false
  for (const b of replaced) {
    if (forward && b.lineFrom > pos && b.lineFrom <= target.head) {
      return enterReplacedBlock(view, b, 'down')
    }
    if (!forward && b.lineTo < pos && b.lineTo >= target.head) {
      return enterReplacedBlock(view, b, 'up')
    }
  }
  return false
}

function horizontalEntry(view: EditorView, forward: boolean): boolean {
  const pos = singleCaret(view)
  if (pos === null) return false
  const replaced = replacedBlockList(view.state, {
    from: Math.max(0, pos - 1),
    to: Math.min(view.state.doc.length, pos + 1),
  })
  for (const b of replaced) {
    // Caret at the line end right before the block: right-arrow would jump
    // over it — step onto the block start instead.
    if (forward && pos < b.lineFrom && b.lineFrom - pos <= 1) {
      return enterReplacedBlock(view, b, 'right')
    }
    // Caret at the line start right after the block.
    if (!forward && pos > b.lineTo && pos - b.lineTo <= 1) {
      return enterReplacedBlock(view, b, 'left')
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
