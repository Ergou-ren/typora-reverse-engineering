// Pure hybrid-mode decoration computation: given an EditorState and a set of
// document ranges to process, returns the delimiter ranges to hide and the
// content ranges to style. No DOM, no CM6 view — testable in Node.
import type { EditorState } from '@codemirror/state'
import { syntaxTree } from '@codemirror/language'

export interface HiddenRange {
  from: number
  to: number
}

export interface MarkRange {
  from: number
  to: number
  class: string
}

export interface HybridDecorations {
  hidden: HiddenRange[]
  marks: MarkRange[]
}

interface SelRange {
  from: number
  to: number
}

function intersectsInclusive(a: SelRange, b: SelRange): boolean {
  return a.from <= b.to && b.from <= a.to
}

function anyIntersects(ranges: readonly SelRange[], node: SelRange): boolean {
  return ranges.some((r) => intersectsInclusive(r, node))
}

const HEADING_RE = /^ATXHeading([1-6])$/
const HANDLED_RE = /^(StrongEmphasis|Emphasis|InlineCode|Strikethrough|Link|ATXHeading[1-6])$/

/**
 * Computes hybrid-mode decorations for the given document ranges.
 * Reveal rule: a construct is expanded iff any selection range intersects it,
 * boundaries inclusive. Heading marks are revealed when any selection range
 * touches the heading's line.
 *
 * Each range is iterated with its own `tree.iterate({from,to})` so nodes
 * outside the viewport are never descended into.
 */
export function computeHybridDecorations(
  state: EditorState,
  ranges: readonly SelRange[],
): HybridDecorations {
  const hidden: HiddenRange[] = []
  const marks: MarkRange[] = []
  const sel: readonly SelRange[] = state.selection.ranges
  const tree = syntaxTree(state)

  for (const range of ranges) {
    tree.iterate({
      from: range.from,
      to: range.to,
      enter(node) {
        if (!HANDLED_RE.test(node.name)) return
        const n = node.node

        if (n.name === 'StrongEmphasis' || n.name === 'Emphasis') {
          const cls = n.name === 'StrongEmphasis' ? 'wb-strong' : 'wb-em'
          const marks2 = n.getChildren('EmphasisMark')
          if (marks2.length >= 2) {
            const open = marks2[0]
            const close = marks2[marks2.length - 1]
            if (open.to < close.from) {
              marks.push({ from: open.to, to: close.from, class: cls })
            }
            if (!anyIntersects(sel, n)) {
              for (const m of marks2) hidden.push({ from: m.from, to: m.to })
            }
          }
        } else if (n.name === 'InlineCode') {
          const codeMarks = n.getChildren('CodeMark')
          if (codeMarks.length >= 2) {
            const open = codeMarks[0]
            const close = codeMarks[codeMarks.length - 1]
            if (open.to < close.from) {
              marks.push({ from: open.to, to: close.from, class: 'wb-code' })
            }
            if (!anyIntersects(sel, n)) {
              for (const m of codeMarks) hidden.push({ from: m.from, to: m.to })
            }
          }
        } else if (n.name === 'Strikethrough') {
          const sMarks = n.getChildren('StrikethroughMark')
          if (sMarks.length >= 2) {
            const open = sMarks[0]
            const close = sMarks[sMarks.length - 1]
            if (open.to < close.from) {
              marks.push({ from: open.to, to: close.from, class: 'wb-strike' })
            }
            if (!anyIntersects(sel, n)) {
              for (const m of sMarks) hidden.push({ from: m.from, to: m.to })
            }
          }
        } else if (n.name === 'Link') {
          const linkMarks = n.getChildren('LinkMark')
          // Inline links: [label](dest "title") — LinkMark sequence [, ], (, )
          if (linkMarks.length >= 2) {
            const openBracket = linkMarks[0]
            const closeBracket = linkMarks[1]
            if (openBracket.to <= closeBracket.from) {
              marks.push({
                from: openBracket.to,
                to: closeBracket.from,
                class: 'wb-link',
              })
            }
            if (!anyIntersects(sel, n)) {
              hidden.push({ from: openBracket.from, to: openBracket.to })
              // Hide the `](url)` / `](url "title")` tail when this is an
              // inline link (a `(` mark immediately after `]`).
              const paren = linkMarks[2]
              if (paren && paren.from === closeBracket.to) {
                hidden.push({ from: closeBracket.from, to: n.to })
              } else {
                hidden.push({ from: closeBracket.from, to: closeBracket.to })
              }
            }
          }
        } else {
          const hm = HEADING_RE.exec(n.name)
          if (hm) {
            const level = hm[1]
            const headerMark = n.getChild('HeaderMark')
            // Content starts after the mark and one following space.
            let contentFrom = n.from
            if (headerMark) {
              contentFrom = headerMark.to
              if (state.doc.sliceString(contentFrom, contentFrom + 1) === ' ') {
                contentFrom += 1
              }
            }
            if (contentFrom < n.to) {
              marks.push({ from: contentFrom, to: n.to, class: `wb-h${level}` })
            }
            if (headerMark) {
              const line = state.doc.lineAt(n.from)
              const touchesLine = sel.some((r) =>
                intersectsInclusive(r, { from: line.from, to: line.to }),
              )
              if (!touchesLine) {
                hidden.push({ from: headerMark.from, to: contentFrom })
              }
            }
          }
        }
      },
    })
  }

  return { hidden, marks }
}
