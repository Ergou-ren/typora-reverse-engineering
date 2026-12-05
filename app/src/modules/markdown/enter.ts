// Hybrid-mode Enter behavior (v0.1 task 5): in a paragraph or heading,
// Enter starts a new block (blank line), like Typora. Inside lists, quotes,
// code blocks and tables the command is not handled, so markdownKeymap's
// insertNewlineContinueMarkup (or the plain newline binding) runs instead.
// An unclosed opening fence auto-closes.
import { EditorSelection, Prec, type StateCommand, type Extension } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import type { SyntaxNode } from '@lezer/common'

// Matches a line that is only an (indented) opening fence plus info string.
const FENCE_LINE_RE = /^ {0,3}(`{3,}|~{3,})[^`]*$/

const UNHANDLED_ANCESTORS = new Set([
  'ListItem',
  'Blockquote',
  'FencedCode',
  'CodeBlock',
  'Table',
  'HTMLBlock',
])
const PARA_BLOCKS = new Set([
  'Paragraph',
  'ATXHeading1',
  'ATXHeading2',
  'ATXHeading3',
  'ATXHeading4',
  'ATXHeading5',
  'ATXHeading6',
  'SetextHeading1',
  'SetextHeading2',
])

type EnterPlan =
  | { kind: 'paragraph' }
  | { kind: 'fence'; fence: string }
  | { kind: 'unhandled' }

function planForRange(
  state: Parameters<StateCommand>[0]['state'],
  pos: number,
  empty: boolean,
): EnterPlan {
  const tree = syntaxTree(state)
  const inner = tree.resolveInner(pos, -1)
  const chain: SyntaxNode[] = []
  for (let cur: SyntaxNode | null = inner; cur; cur = cur.parent) chain.push(cur)

  // (b) Fence auto-close, checked first: the caret line is a bare opening
  // fence, the caret is at its end, and the FencedCode starting on this
  // line has no closing CodeMark yet.
  const line = state.doc.lineAt(pos)
  if (empty && pos === line.to) {
    const fm = FENCE_LINE_RE.exec(line.text)
    if (fm) {
      const fenced = chain.find((n) => n.name === 'FencedCode')
      if (fenced && fenced.from >= line.from && fenced.getChildren('CodeMark').length < 2) {
        return { kind: 'fence', fence: fm[1] }
      }
    }
  }

  // (a) exclusions
  if (chain.some((n) => UNHANDLED_ANCESTORS.has(n.name))) return { kind: 'unhandled' }

  // (c) innermost block ancestor is a paragraph or heading
  if (chain.some((n) => PARA_BLOCKS.has(n.name))) return { kind: 'paragraph' }

  return { kind: 'unhandled' }
}

export const hybridEnter: StateCommand = ({ state, dispatch }) => {
  const plans: EnterPlan[] = []
  for (const range of state.selection.ranges) {
    const plan = planForRange(state, range.head, range.empty)
    if (plan.kind === 'unhandled') return false // mixed cases: fall through entirely
    plans.push(plan)
  }
  const tr = state.changeByRange((range) => {
    const plan = plans[state.selection.ranges.indexOf(range)]
    if (plan.kind === 'fence') {
      // "\n" + "\n" + fence, caret on the empty middle line.
      const insert = '\n\n' + plan.fence
      return {
        changes: { from: range.from, to: range.to, insert },
        range: EditorSelection.cursor(range.from + 1),
      }
    }
    return {
      changes: { from: range.from, to: range.to, insert: '\n\n' },
      range: EditorSelection.cursor(range.from + 2),
    }
  })
  dispatch(state.update(tr, { userEvent: 'input' }))
  return true
}

export function markdownEnterExtension(): Extension {
  // Prec.highest: markdown() installs markdownKeymap at Prec.high, and the
  // compartment that carries this extension sits later in the list.
  return Prec.highest(keymap.of([{ key: 'Enter', run: hybridEnter }]))
}
