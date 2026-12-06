// Heading extraction for the outline panel: H1–H3 (ATX + setext) from the
// syntax tree. Pure — operates on a tree cursor shape + text resolver so it
// is unit-testable without an EditorView. Setext headings exist only at
// levels 1–2 by definition.
import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { StructureNode } from '../../shell/types'

const HEADING_NODES: Record<string, 1 | 2 | 3> = {
  ATXHeading1: 1,
  ATXHeading2: 2,
  ATXHeading3: 3,
  SetextHeading1: 1,
  SetextHeading2: 2,
}

/** Extracts H1–H3 headings with title, level, and 1-based line. ATX titles
 * strip the leading `#`s and whitespace; both strip trailing whitespace.
 * Titles keep their inline markup text (the outline renders plain text). */
export function extractHeadings(state: EditorState): StructureNode[] {
  const out: StructureNode[] = []
  syntaxTree(state).iterate({
    enter(node) {
      const level = HEADING_NODES[node.name]
      if (!level) return
      let text = state.sliceDoc(node.from, node.to).split('\n')[0]
      if (node.name.startsWith('ATX')) {
        text = text.replace(/^#{1,6}\s*/, '').replace(/\s*#+\s*$/, '')
      }
      text = text.trim()
      if (!text) return
      out.push({ title: text, level, line: state.doc.lineAt(node.from).number })
    },
  })
  return out
}

/** The heading the reader is currently at: the last heading whose line is
 * at or before `line` (document order). null when the position precedes
 * the first heading or there are none. */
export function currentHeadingIndex(headings: StructureNode[], line: number): number {
  let idx = -1
  for (let i = 0; i < headings.length; i++) {
    const l = headings[i].line ?? 0
    if (l <= line) idx = i
    else break
  }
  return idx
}
