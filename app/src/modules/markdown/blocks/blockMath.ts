// BlockMath renderer: registers the $$ block kind. Unrevealed blocks are
// replaced by a rendered KaTeX widget; revealed blocks show raw source plus
// a live preview widget after the block (ADR 0008 §2.3). Clicking the
// rendered widget places the caret at the start of the math content, which
// reveals the block.
import type { EditorState } from '@codemirror/state'
import { WidgetType, type EditorView } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { registerBlockRenderer, type Block } from './registry'
import { renderMathInto, katexLoaded } from '../mathrender'

function extractTex(state: EditorState, from: number, to: number): string {
  // Pull the BlockMathContent range out of the syntax tree rather than
  // re-parsing delimiters by hand.
  const tree = syntaxTree(state)
  let tex = ''
  tree.iterate({
    from,
    to,
    enter(node) {
      if (node.name === 'BlockMathContent') {
        tex = state.doc.sliceString(node.from, node.to)
        return false
      }
    },
  })
  return tex
}

function contentStartPos(state: EditorState, block: Block): number {
  const tree = syntaxTree(state)
  let pos = block.from + 2 // fallback: after the opening $$
  tree.iterate({
    from: block.from,
    to: block.to,
    enter(node) {
      if (node.name === 'BlockMathContent') {
        pos = node.from
        return false
      }
    },
  })
  return pos
}

class BlockMathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly preview: boolean,
    readonly rendered: boolean,
  ) {
    super()
  }
  eq(other: BlockMathWidget): boolean {
    return (
      other instanceof BlockMathWidget &&
      other.tex === this.tex &&
      other.preview === this.preview &&
      // Widgets created before KaTeX loaded show raw TeX — they must not
      // compare equal to post-load widgets or CM would reuse the stale DOM.
      other.rendered === this.rendered
    )
  }
  toDOM(view: EditorView): HTMLElement {
    const div = document.createElement('div')
    div.className = this.preview ? 'wb-blockmath wb-blockmath-preview' : 'wb-blockmath'
    renderMathInto(div, this.tex, true, () => view.requestMeasure())
    if (!this.preview) {
      // Click places the caret at the start of the math content (revealing
      // the block). Resolve the position fresh — never capture it.
      div.addEventListener('mousedown', (e) => {
        e.preventDefault()
        const pos = view.posAtDOM(div)
        if (pos < 0) return
        // The widget replaces the block's lines: posAtDOM lands inside the
        // replaced range. The content start is the opening $$ line plus one
        // line — resolve through the document directly.
        const line = view.state.doc.lineAt(pos)
        const target = Math.min(line.to + 1, view.state.doc.length)
        view.dispatch({ selection: { anchor: target } })
        view.focus()
      })
    }
    return div
  }
  ignoreEvent(): boolean {
    return true
  }
}

registerBlockRenderer({
  kind: 'blockMath',
  nodeName: 'BlockMath',
  extract(state, from, to) {
    return { tex: extractTex(state, from, to) }
  },
  contentStart: contentStartPos,
  render(_state, block) {
    return new BlockMathWidget((block.data.tex as string) ?? '', false, katexLoaded())
  },
  preview(_state, block) {
    return new BlockMathWidget((block.data.tex as string) ?? '', true, katexLoaded())
  },
})
