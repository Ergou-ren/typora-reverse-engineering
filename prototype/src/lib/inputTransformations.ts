import { SchemaReady, inputRulesCtx } from '@milkdown/kit/core'
import type { Ctx, MilkdownPlugin } from '@milkdown/kit/ctx'
import {
  headingSchema,
  hrSchema,
  insertHrInputRule,
  linkSchema,
  wrapInHeadingInputRule,
} from '@milkdown/kit/preset/commonmark'
import { $inputRule, $prose } from '@milkdown/kit/utils'
import { InputRule } from '@milkdown/kit/prose/inputrules'
import { Fragment } from '@milkdown/kit/prose/model'
import { Plugin, TextSelection } from '@milkdown/kit/prose/state'

export const disableNativeBlockInputRules: MilkdownPlugin = (ctx: Ctx) => async () => {
  await ctx.wait(SchemaReady)
  const nativeRules = [wrapInHeadingInputRule, insertHrInputRule]
    .map((plugin) => (plugin as { inputRule?: unknown }).inputRule)
    .filter(Boolean)
  if (!nativeRules.length) return
  ctx.update(inputRulesCtx, (rules) => rules.filter((rule) => !nativeRules.includes(rule)))
}

export const delayedBlockEnterPlugin = $prose((ctx) => {
  const headingType = headingSchema.type(ctx)
  const hrType = hrSchema.type(ctx)

  return new Plugin({
    props: {
      handleKeyDown(view, event) {
        if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) {
          return false
        }

        const { state } = view
        const { selection } = state
        if (!selection.empty) return false

        const { $from } = selection
        const parent = $from.parent
        if (parent.type.name !== 'paragraph') return false
        if ($from.parentOffset !== parent.textContent.length) return false

        if (parent.textContent === '---' && $from.depth === 1) {
          const isDocumentStart = $from.before() === 0
          if (isDocumentStart) return false

          const before = $from.before()
          const after = $from.after()
          const hrNode = hrType.create()
          const paragraphNode = state.schema.nodes.paragraph.create()
          const tr = state.tr.replaceWith(before, after, Fragment.from([hrNode, paragraphNode]))
          const selectionPos = before + hrNode.nodeSize + 1
          tr.setSelection(TextSelection.create(tr.doc, selectionPos)).scrollIntoView()
          view.dispatch(tr)
          return true
        }

        const match = /^(#{1,6})\s+(.+)$/.exec(parent.textContent)
        if (!match) return false

        const markerLength = match[1].length + 1
        const contentStart = $from.start()
        const tr = state.tr.setNodeMarkup($from.before(), headingType, {
          level: match[1].length,
        })
        tr.delete(contentStart, contentStart + markerLength)
        view.dispatch(tr)

        return false
      },
    },
  })
})

export const markdownLinkInputRule = $inputRule((ctx) =>
  new InputRule(/\[([^[\]]+)\]\(([^)\s]+)\)$/, (state, match, start, end) => {
    const [, label, href] = match
    if (!label || !href) return null
    if (start > 0 && state.doc.textBetween(start - 1, start) === '!') return null

    const linkMark = linkSchema.type(ctx).create({ href, title: null })
    const tr = state.tr.replaceWith(start, end, state.schema.text(label, [linkMark]))
    const selectionPos = start + label.length
    tr.setSelection(TextSelection.create(tr.doc, selectionPos))
    tr.setStoredMarks([])
    return tr
  }),
)
