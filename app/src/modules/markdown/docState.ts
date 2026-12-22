// The path of the document in the editor, as CM6 state — the hybrid view
// reads it to resolve relative image sources. Also hosts the send-to-terminal
// callback facet (ADR 0010 §2.4, Issue #164).
import { Facet, StateField, StateEffect } from '@codemirror/state'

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

export type SendToTerminalHandler = (code: string) => void

export const sendToTerminalFacet = Facet.define<
  SendToTerminalHandler | null,
  SendToTerminalHandler | null
>({
  combine(values) {
    for (let i = values.length - 1; i >= 0; i--) {
      if (values[i]) return values[i]
    }
    return null
  },
})
