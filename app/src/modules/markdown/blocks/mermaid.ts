// Mermaid block renderer: a fenced code block whose info string is exactly
// `mermaid` becomes a diagram block (ADR 0008). Unrevealed blocks are
// replaced by the rendered SVG; revealed blocks show raw fence source (the
// inline layer's fence chrome applies) plus a debounced live preview after
// the block. While typing, the preview keeps showing the previous
// successful SVG until the new render is ready — no placeholder flicker.
import { t } from '../../../i18n'
import type { EditorState } from '@codemirror/state'
import { WidgetType, type EditorView } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { registerBlockRenderer, type Block } from './registry'
import { renderMermaid, cachedMermaidSvg, debounce } from '../mermaidrender'

/** Info string extraction — exposed for tests. */
export function mermaidInfoMatch(info: string): boolean {
  return info.trim().toLowerCase() === 'mermaid'
}

function extractSource(state: EditorState, from: number, to: number): string {
  const tree = syntaxTree(state)
  let src = ''
  tree.iterate({
    from,
    to,
    enter(node) {
      if (node.name === 'CodeText') {
        src = state.doc.sliceString(node.from, node.to)
        return false
      }
    },
  })
  return src
}

function fenceInfo(state: EditorState, from: number, to: number): string {
  const tree = syntaxTree(state)
  let info = ''
  tree.iterate({
    from,
    to,
    enter(node) {
      if (node.name === 'CodeInfo') {
        info = state.doc.sliceString(node.from, node.to)
        return false
      }
    },
  })
  return info
}

function contentStartPos(state: EditorState, block: Block): number {
  const tree = syntaxTree(state)
  let pos = block.from
  tree.iterate({
    from: block.from,
    to: block.to,
    enter(node) {
      if (node.name === 'CodeText') {
        pos = node.from
        return false
      }
    },
  })
  return pos
}

// Tracks the last successfully rendered SVG per block start position, so a
// recreated preview widget can keep showing it while the debounced render
// of the edited source runs. lineFrom is stable across intra-block edits.
const lastGood = new Map<number, string>()

if (typeof window !== 'undefined') {
  window.addEventListener('wb-mermaid-theme', () => lastGood.clear())
}

function rememberGood(lineFrom: number, svg: string): void {
  if (lastGood.size >= 100) {
    const first = lastGood.keys().next()
    if (!first.done) lastGood.delete(first.value)
  }
  lastGood.set(lineFrom, svg)
}

class MermaidWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly preview: boolean,
    readonly rendered: boolean,
    readonly lineFrom: number,
  ) {
    super()
  }
  destroy(dom: HTMLElement): void {
    ;(dom as unknown as { __wbMermaidCleanup?: () => void }).__wbMermaidCleanup?.()
  }
  eq(other: MermaidWidget): boolean {
    return (
      other instanceof MermaidWidget &&
      other.src === this.src &&
      other.preview === this.preview &&
      // Pre-load widgets must not compare equal to post-load ones — CM would
      // otherwise reuse the placeholder DOM forever (the KaTeX stale-DOM bug).
      other.rendered === this.rendered
    )
  }
  toDOM(view: EditorView): HTMLElement {
    const div = document.createElement('div')
    div.className = this.preview ? 'wb-mermaid wb-mermaid-preview' : 'wb-mermaid'
    const lineFrom = this.lineFrom
    // Theme change (7b): the SVG cache is cleared and mermaid re-initialized
    // with the new palette; re-render this diagram in place.
    const onTheme = () => {
      if (!div.isConnected) return
      void renderMermaid(this.src).then((result) => {
        if (div.isConnected && result.ok && result.svg !== undefined) {
          div.innerHTML = result.svg
          if (this.preview) rememberGood(lineFrom, result.svg)
          view.requestMeasure()
        }
      })
    }
    window.addEventListener('wb-mermaid-theme', onTheme)
    ;(div as unknown as { __wbMermaidCleanup?: () => void }).__wbMermaidCleanup = () =>
      window.removeEventListener('wb-mermaid-theme', onTheme)

    const cached = cachedMermaidSvg(this.src)
    if (cached !== undefined) {
      div.innerHTML = cached
      if (this.preview) rememberGood(lineFrom, cached)
    } else {
      // Placeholder: previous good SVG for the preview (no flicker), else a
      // quiet fixed-size note.
      const prior = this.preview ? lastGood.get(lineFrom) : undefined
      if (prior !== undefined) {
        div.innerHTML = prior
      } else {
        const ph = document.createElement('div')
        ph.className = 'wb-mermaid-pending'
        ph.textContent = t('block.rendering')
        div.appendChild(ph)
      }
      const src = this.src
      const swap = () => {
        // Checked at fire time, not construction — CM inserts the div after
        // toDOM returns, so a synchronous check would abort every render.
        if (!div.isConnected) return
        void renderMermaid(src).then((result) => {
          if (!div.isConnected) return
          if (result.ok && result.svg !== undefined) {
            div.innerHTML = result.svg
            if (this.preview) rememberGood(lineFrom, result.svg)
          } else {
            div.textContent = ''
            const err = document.createElement('div')
            err.className = 'wb-mermaid-error'
            err.textContent = result.error ?? t('block.mermaidFailed')
            div.appendChild(err)
          }
          view.requestMeasure()
        })
      }
      if (this.preview) {
        // Debounce live preview: render 300ms after the widget settles.
        debounce(swap, 300)()
      } else {
        setTimeout(swap, 0)
      }
    }

    if (!this.preview) {
      div.addEventListener('mousedown', (e) => {
        e.preventDefault()
        const pos = view.posAtDOM(div)
        if (pos < 0) return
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
  kind: 'mermaid',
  nodeName: 'FencedCode',
  match(state, from, to) {
    return mermaidInfoMatch(fenceInfo(state, from, to))
  },
  extract(state, from, to) {
    return { src: extractSource(state, from, to) }
  },
  contentStart: contentStartPos,
  render(_state, block) {
    return new MermaidWidget(
      (block.data.src as string) ?? '',
      false,
      cachedMermaidSvg((block.data.src as string) ?? '') !== undefined,
      block.lineFrom,
    )
  },
  preview(_state, block) {
    return new MermaidWidget(
      (block.data.src as string) ?? '',
      true,
      cachedMermaidSvg((block.data.src as string) ?? '') !== undefined,
      block.lineFrom,
    )
  },
})
