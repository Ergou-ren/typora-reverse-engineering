// EditorView → owning card lookup, so the generated CM keymap (which only
// knows the view) can build a full CommandContext. Cards never see this —
// it is shell wiring.
import type { EditorView } from '@codemirror/view'
import type { CardInstance } from './types'

const byView = new WeakMap<EditorView, CardInstance>()

export function registerCardView(view: EditorView, card: CardInstance): void {
  byView.set(view, card)
}

export function cardForView(view: EditorView): CardInstance | null {
  return byView.get(view) ?? null
}
