// The path of the document in the editor, as CM6 state — the hybrid view
// reads it to resolve relative image sources.
import { StateField, StateEffect } from '@codemirror/state'

export const setDocPath = StateEffect.define<string | null>()

export const docPathField: StateField<string | null> = StateField.define<string | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setDocPath)) return e.value
    }
    return value
  },
})
