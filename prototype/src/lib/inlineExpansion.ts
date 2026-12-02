import { $prose } from '@milkdown/kit/utils'
import { Plugin, type EditorState } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view'
import type { Mark } from '@milkdown/prose/model'

interface InlineExpansionConfig {
  className: string
  open: string
  close: string | ((mark: Mark) => string)
}

const expansionConfig: Record<string, InlineExpansionConfig> = {
  strong: { className: 'md-active-strong', open: '**', close: '**' },
  emphasis: { className: 'md-active-emphasis', open: '*', close: '*' },
  inlineCode: { className: 'md-active-inline-code', open: '`', close: '`' },
  strike_through: { className: 'md-active-strike', open: '~~', close: '~~' },
  link: {
    className: 'md-active-link',
    open: '[',
    close: (mark) => `](${mark.attrs.href ?? ''})`,
  },
}

const expansionPriority = ['link', 'inlineCode', 'strong', 'emphasis', 'strike_through']

function activeInlineExpansion(state: EditorState) {
  const selectionEmpty = state.selection.empty
  const selectionFrom = state.selection.from
  const selectionTo = state.selection.to

  const caret = state.selection.from
  let active: {
    start: number
    end: number
    mark: Mark
    config: InlineExpansionConfig
  } | null = null

  state.doc.descendants((node, pos) => {
    if (active) return false
    if (!node.isText) return true

    const end = pos + node.nodeSize
    const selectionInside = selectionEmpty
      ? caret >= pos && caret <= end
      : selectionFrom >= pos && selectionTo <= end
    if (!selectionInside) return false

    for (const typeName of expansionPriority) {
      const mark = node.marks.find((candidate) => candidate.type.name === typeName)
      const config = expansionConfig[typeName]
      if (!mark || !config) continue

      active = { start: pos, end, mark, config }
      return false
    }
    return false
  })

  const found = active as {
    start: number
    end: number
    mark: Mark
    config: InlineExpansionConfig
  } | null
  if (!found) return null

  const close = typeof found.config.close === 'function'
    ? found.config.close(found.mark)
    : found.config.close

  return DecorationSet.create(state.doc, [
    Decoration.inline(found.start, found.end, {
      class: `md-active-inline ${found.config.className}`,
      'data-md-open': found.config.open,
      'data-md-close': close,
    }),
  ])
}

export const activeInlineExpansionPlugin = $prose(() =>
  new Plugin({
    props: {
      decorations(state) {
        return activeInlineExpansion(state)
      },
    },
  }),
)
