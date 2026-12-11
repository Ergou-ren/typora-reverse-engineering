// Debounced footnote numbering for the hybrid editor.
//
// A StateField holds the current numbering (id → 1-based number) and
// definition positions. A ViewPlugin walks the full syntax tree once per
// idle period (after the user stops typing) and dispatches a StateEffect to
// update the field.
//
// This satisfies the acceptance criterion in Issue #51: "编号只在停止输入后
// 的防抖里重新计算", guaranteeing no per-keystroke full-document traversal.
import { StateField, StateEffect, type Extension } from '@codemirror/state'
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { normalizeFootnoteId, footnoteRefId, footnoteDefId } from './footnoteInfo'

const IDLE_MS = 300

export interface FootnoteNumbering {
  /** Normalized id → 1-based display number (ordered by first reference). */
  idToNumber: Map<string, number>
  /** Normalized id → definition start position in the document. */
  defPositions: Map<string, number>
}

const emptyNumbering: FootnoteNumbering = {
  idToNumber: new Map(),
  defPositions: new Map(),
}

export const setFootnoteNumberingEffect = StateEffect.define<FootnoteNumbering>()

export const footnoteNumberingField = StateField.define<FootnoteNumbering>({
  create: () => emptyNumbering,
  update(state, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setFootnoteNumberingEffect)) return effect.value
    }
    return state
  },
})

function computeNumbering(view: EditorView): FootnoteNumbering {
  const src = view.state.doc.toString()
  const idToNumber = new Map<string, number>()
  const defPositions = new Map<string, number>()
  let nextNumber = 1

  syntaxTree(view.state).iterate({
    enter(node) {
      if (node.name === 'FootnoteRef') {
        const raw = src.slice(node.from, node.to)
        const rawId = footnoteRefId(raw)
        if (rawId) {
          const id = normalizeFootnoteId(rawId)
          if (!idToNumber.has(id)) {
            idToNumber.set(id, nextNumber++)
          }
        }
      } else if (node.name === 'FootnoteDefinitionMark') {
        const raw = src.slice(node.from, node.to)
        const rawId = footnoteDefId(raw)
        if (rawId) {
          const id = normalizeFootnoteId(rawId)
          if (!defPositions.has(id)) {
            defPositions.set(id, node.from)
          }
        }
      }
    },
  })

  return { idToNumber, defPositions }
}

export function footnoteNumberingPlugin(): Extension {
  return [
    footnoteNumberingField,
    ViewPlugin.define((view) => {
      let timer: ReturnType<typeof setTimeout> | null = null

      function schedule(): void {
        if (timer !== null) clearTimeout(timer)
        timer = setTimeout(() => {
          timer = null
          const numbering = computeNumbering(view)
          view.dispatch({ effects: setFootnoteNumberingEffect.of(numbering) })
        }, IDLE_MS)
      }

      // Initial computation on plugin creation.
      schedule()

      return {
        update(update: ViewUpdate) {
          if (update.docChanged) schedule()
        },
        destroy() {
          if (timer !== null) clearTimeout(timer)
        },
      }
    }),
  ]
}
