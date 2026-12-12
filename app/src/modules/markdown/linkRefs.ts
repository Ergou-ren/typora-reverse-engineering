// Debounced link reference definition cache for the editor (ADR 0012 §2.4,
// Issue #55).
//
// A StateField holds the normalized-label -> LinkRefDef map. Initial creation
// collects from whatever syntax tree CM6 has already parsed (bounded by CM6's
// initial parse budget, never calling doc.toString()). Keystrokes do O(1) work
// in the StateField; a ViewPlugin refreshes the map once after typing or
// incremental parsing settles (300 ms idle debounce), skipping leaf blocks so
// even large documents stay well within the performance budget.
import { StateEffect, StateField, type Extension, type Text } from '@codemirror/state'
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import type { SyntaxNode, Tree } from '@lezer/common'
import { setDocPath } from './docState'
import {
  normalizeLinkLabel,
  linkRefMapsEqual,
  type LinkRefDef,
  type LinkRefMap,
} from './linkRefInfo'

export {
  normalizeLinkLabel,
  linkRefMapsEqual,
  EMPTY_LINK_REFS,
  type LinkRefDef,
  type LinkRefMap,
} from './linkRefInfo'

export const LINK_DEFS_IDLE_MS = 300

// Leaf blocks cannot contain LinkReference nodes; skipping them keeps the
// debounced walk proportional to block structure rather than inline text.
const LEAF_BLOCKS = new Set([
  'Paragraph',
  'FencedCode',
  'CodeBlock',
  'IndentedCode',
  'FrontMatter',
  'BlockMath',
  'HTMLBlock',
  'CommentBlock',
  'ProcessingInstructionBlock',
  'Table',
  'HorizontalRule',
  'FootnoteDefinition',
  'ATXHeading1',
  'ATXHeading2',
  'ATXHeading3',
  'ATXHeading4',
  'ATXHeading5',
  'ATXHeading6',
  'SetextHeading1',
  'SetextHeading2',
])

export type ParsedLinkNode =
  | {
      kind: 'inline'
      rawDest: string | null
      open: SyntaxNode
      close: SyntaxNode
    }
  | {
      kind: 'ref'
      label: string
      normalizedLabel: string
      open: SyntaxNode
      close: SyntaxNode
    }

/**
 * Classifies a `Link` or `Image` syntax node as inline (`[text](url)` / `[text]()`)
 * or reference (`[text][id]`, `[text][]`, `[id]`, and `![...]` equivalents).
 * Returns `null` if the node lacks opening/closing bracket marks.
 */
export function parseLinkOrImageNode(node: SyntaxNode, doc: Text): ParsedLinkNode | null {
  const linkMarks = node.getChildren('LinkMark')
  if (linkMarks.length < 2) return null
  const open = linkMarks[0]
  const close = linkMarks[1]
  const urlNode = node.getChild('URL')
  const paren = linkMarks[2]
  const isInline = urlNode !== null || (paren !== undefined && paren.from === close.to)
  if (isInline) {
    return {
      kind: 'inline',
      rawDest: urlNode ? doc.sliceString(urlNode.from, urlNode.to) : null,
      open,
      close,
    }
  }
  const labelNode = node.getChild('LinkLabel')
  let label: string
  if (labelNode) {
    // Full `[text][id]` or collapsed `[text][]`.
    const inner = doc.sliceString(labelNode.from + 1, labelNode.to - 1)
    label = inner.length > 0 ? inner : doc.sliceString(open.to, close.from)
  } else {
    // Shortcut `[id]`.
    label = doc.sliceString(open.to, close.from)
  }
  return {
    kind: 'ref',
    label,
    normalizedLabel: normalizeLinkLabel(label),
    open,
    close,
  }
}

/**
 * Collects all `LinkReference` definitions from `tree` (first definition wins
 * per CommonMark §4.7). Reads only `LinkReference` slices from `doc`, never
 * materializing `doc.toString()`.
 */
export function collectLinkDefinitions(tree: Tree, doc: Text): LinkRefMap {
  const defs = new Map<string, LinkRefDef>()
  tree.iterate({
    enter(node) {
      const name = node.name
      if (name === 'LinkReference') {
        const n = node.node
        const labelNode = n.getChild('LinkLabel')
        const urlNode = n.getChild('URL')
        if (labelNode && urlNode) {
          const label = normalizeLinkLabel(doc.sliceString(labelNode.from + 1, labelNode.to - 1))
          if (label && !defs.has(label)) {
            const titleNode = n.getChild('LinkTitle')
            const rawTitle = titleNode ? doc.sliceString(titleNode.from, titleNode.to) : null
            defs.set(label, {
              rawDest: doc.sliceString(urlNode.from, urlNode.to),
              title: rawTitle !== null && rawTitle.length >= 2 ? rawTitle.slice(1, -1) : rawTitle,
            })
          }
        }
        return false
      }
      if (LEAF_BLOCKS.has(name)) return false
      return true
    },
  })
  return defs
}

export const setLinkDefinitionsEffect = StateEffect.define<LinkRefMap>()

export const linkDefinitionsField = StateField.define<LinkRefMap>({
  create(state) {
    return collectLinkDefinitions(syntaxTree(state), state.doc)
  },
  update(value, tr) {
    let loaded = false
    for (const effect of tr.effects) {
      if (effect.is(setLinkDefinitionsEffect)) return effect.value
      if (effect.is(setDocPath)) loaded = true
    }
    // Document load (MarkdownCard.load) replaces the whole buffer once with
    // setDocPath; collect from CM6's already-bounded initial syntax tree so
    // reference links and images work on frame 0 without waiting 300 ms.
    // Ordinary keystrokes never carry setDocPath and return O(1).
    if (loaded && tr.docChanged) {
      return collectLinkDefinitions(syntaxTree(tr.state), tr.state.doc)
    }
    return value
  },
})

const linkDefinitionsViewPlugin = ViewPlugin.define((view: EditorView) => {
  let timer: ReturnType<typeof setTimeout> | null = null
  let dead = false

  function schedule(): void {
    if (dead) return
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (dead) return
      // Never dispatch decoration-triggering updates mid-IME composition.
      if (view.composing) {
        schedule()
        return
      }
      const next = collectLinkDefinitions(syntaxTree(view.state), view.state.doc)
      const current = view.state.field(linkDefinitionsField, false)
      if (!current || !linkRefMapsEqual(current, next)) {
        view.dispatch({ effects: setLinkDefinitionsEffect.of(next) })
      }
    }, LINK_DEFS_IDLE_MS)
  }

  return {
    update(update: ViewUpdate) {
      if (update.docChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
        schedule()
      }
    },
    destroy() {
      dead = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
    },
  }
})

/**
 * Singleton extension (deduplicated by CM6 when installed in multiple places)
 * providing the cached `linkDefinitionsField` and its debounced updater.
 */
export const linkDefinitionsPlugin: Extension = [linkDefinitionsField, linkDefinitionsViewPlugin]
