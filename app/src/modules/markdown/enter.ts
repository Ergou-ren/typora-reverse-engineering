// Hybrid-mode Enter behavior (v0.1 task 5): in a paragraph or heading,
// Enter starts a new block (blank line), like Typora. Inside lists, quotes,
// code blocks and tables the command is not handled, so markdownKeymap's
// insertNewlineContinueMarkup (or the plain newline binding) runs instead.
// An unclosed opening fence auto-closes.
import { EditorSelection, Prec, type StateCommand, type Extension } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import type { SyntaxNode } from '@lezer/common'

// Matches a line that is only an (indented) opening/closing fence plus optional info string.
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const MAX_INNER_LINES = 200
const MAX_LOOKAHEAD_SIBLINGS = 64
const MAX_LOOKAHEAD_CHARS = 16_000

interface FenceLineInfo {
  fence: string
  char: '`' | '~'
  len: number
  info: string
}

function parseFenceLine(text: string): FenceLineInfo | null {
  const m = FENCE_OPEN_RE.exec(text)
  if (!m) return null
  const fence = m[1]
  const char = fence[0] as '`' | '~'
  const rest = m[2]
  // CommonMark: backtick fence info strings cannot contain backticks.
  if (char === '`' && rest.includes('`')) return null
  return { fence, char, len: fence.length, info: rest.trim() }
}

/** True when a closed FencedCode swallowed an unmatched opening fence with an
 * info string (e.g. typing ` ``` ` above ` ```js\ncode\n``` `). Bounded to
 * MAX_INNER_LINES so Enter stays O(1) on huge blocks. */
function hasSwallowedOpeningFence(
  doc: Parameters<StateCommand>[0]['state']['doc'],
  fenced: SyntaxNode,
  outerChar: '`' | '~',
  outerLen: number,
): boolean {
  const startLine = doc.lineAt(fenced.from).number
  const endLine = doc.lineAt(Math.max(fenced.to - 1, fenced.from)).number
  const limitLine = Math.min(endLine - 1, startLine + MAX_INNER_LINES)
  let openInnerLen: number | null = null
  for (let n = startLine + 1; n <= limitLine; n++) {
    const parsed = parseFenceLine(doc.line(n).text)
    if (!parsed || parsed.char !== outerChar) continue
    if (openInnerLen === null) {
      if (parsed.info !== '' && parsed.len >= outerLen) {
        openInnerLen = parsed.len
      }
    } else if (parsed.info === '' && parsed.len >= openInnerLen) {
      openInnerLen = null
    }
  }
  return openInnerLen !== null
}

/** Detects when a newly typed opening fence paired with a fence belonging to
 * an existing code block below (Issue #65), leaving either a swallowed opening
 * fence with info string inside `fenced` or an orphaned unclosed bare fence
 * (or cascaded swallowed block) in the immediate following siblings. */
function stoleFenceFromBelow(
  state: Parameters<StateCommand>[0]['state'],
  fenced: SyntaxNode,
  outer: FenceLineInfo,
): boolean {
  if (hasSwallowedOpeningFence(state.doc, fenced, outer.char, outer.len)) return true

  let visited = 0
  for (
    let sib = fenced.nextSibling;
    sib && visited < MAX_LOOKAHEAD_SIBLINGS;
    sib = sib.nextSibling
  ) {
    visited++
    if (sib.from - fenced.to > MAX_LOOKAHEAD_CHARS) break
    if (sib.name !== 'FencedCode') continue
    const sibOpen = parseFenceLine(state.doc.lineAt(sib.from).text)
    if (!sibOpen || sibOpen.char !== outer.char) continue
    const marks = sib.getChildren('CodeMark')
    if (marks.length < 2) {
      // An orphaned closing fence from a stolen bare block always has empty info
      // and length >= the stolen opening fence.
      if (sibOpen.info === '' && sibOpen.len >= outer.len) return true
    } else if (hasSwallowedOpeningFence(state.doc, sib, sibOpen.char, sibOpen.len)) {
      return true
    }
  }
  return false
}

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

type EnterPlan = { kind: 'paragraph' } | { kind: 'fence'; fence: string } | { kind: 'unhandled' }

function planForRange(
  state: Parameters<StateCommand>[0]['state'],
  pos: number,
  empty: boolean,
): EnterPlan {
  const tree = syntaxTree(state)
  const inner = tree.resolveInner(pos, -1)
  const chain: SyntaxNode[] = []
  for (let cur: SyntaxNode | null = inner; cur; cur = cur.parent) chain.push(cur)

  // (b) Fence auto-close, checked first: the caret line is an opening fence,
  // the caret is at its end, and either the FencedCode starting on this line
  // has no closing CodeMark yet or it stole a fence from an existing block below.
  const line = state.doc.lineAt(pos)
  if (empty && pos === line.to) {
    const outer = parseFenceLine(line.text)
    if (outer) {
      const fenced = chain.find((n) => n.name === 'FencedCode')
      if (
        fenced &&
        fenced.from >= line.from &&
        (fenced.getChildren('CodeMark').length < 2 || stoleFenceFromBelow(state, fenced, outer))
      ) {
        return { kind: 'fence', fence: outer.fence }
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
