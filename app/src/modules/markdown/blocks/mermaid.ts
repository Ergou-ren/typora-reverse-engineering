// Mermaid block renderer: a fenced code block whose info string is exactly
// `mermaid` becomes a diagram block (ADR 0008, ADR 0022). Unrevealed blocks are
// replaced by the rendered SVG with a quiet hover action pill (`Visual Edit` |
// `Source` | `SVG`); revealed blocks show raw fence source (the inline layer's
// fence chrome applies) plus a debounced live preview after the block. While
// typing, the preview keeps showing the previous successful SVG until the new
// render is ready — no placeholder flicker.
import { t } from '../../../i18n'
import type { EditorState } from '@codemirror/state'
import { WidgetType, type EditorView } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { registerBlockRenderer, type Block } from './registry'
import { docPathField } from '../docState'
import { renderMermaid, cachedMermaidSvg, debounce } from '../mermaidrender'
import { scopeMermaidSvg } from '../mermaidSvg'
import { sendMermaidDiagramToAgent } from './mermaidAgentHandoff'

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

interface MermaidCodeTextRange {
  fenceFrom: number
  fenceTo: number
  from: number
  to: number
  text: string
  empty: boolean
}

export interface MermaidBlockMeta {
  fenceFrom: number
  fenceTo: number
  startLine: number
  endLine: number
  source: string
  docPath: string | null
}

function findMermaidCodeTextRange(
  state: EditorState,
  approxPos: number,
  expectedSource: string,
): MermaidCodeTextRange | null {
  const tree = syntaxTree(state)
  const candidates: Array<{ dist: number; range: MermaidCodeTextRange }> = []

  tree.iterate({
    enter(node) {
      if (node.name !== 'FencedCode') return
      if (!mermaidInfoMatch(fenceInfo(state, node.from, node.to))) return false

      let codeFrom = -1
      let codeTo = -1
      tree.iterate({
        from: node.from,
        to: node.to,
        enter(child) {
          if (child.name === 'CodeText') {
            codeFrom = child.from
            codeTo = child.to
            return false
          }
        },
      })

      if (codeFrom >= 0 && codeTo >= codeFrom) {
        const text = state.doc.sliceString(codeFrom, codeTo)
        const dist = Math.abs(node.from - approxPos)
        candidates.push({
          dist,
          range: {
            fenceFrom: node.from,
            fenceTo: node.to,
            from: codeFrom,
            to: codeTo,
            text,
            empty: false,
          },
        })
      } else {
        // Empty mermaid fence (e.g. ```mermaid\n```): insert right after opening fence line
        const openLine = state.doc.lineAt(node.from)
        const insertPos = Math.min(openLine.to, node.to)
        const dist = Math.abs(node.from - approxPos)
        candidates.push({
          dist,
          range: {
            fenceFrom: node.from,
            fenceTo: node.to,
            from: insertPos,
            to: insertPos,
            text: '',
            empty: true,
          },
        })
      }
      return false
    },
  })

  if (candidates.length === 0) return null
  candidates.sort((a, b) => a.dist - b.dist)
  // Prefer an exact source match closest to the original block position
  const exact = candidates.find((c) => c.range.text === expectedSource)
  return (exact ?? candidates[0]).range
}

/**
 * Resolves exact 1-based start/end lines, source, and owning document path for
 * a Mermaid fenced block so Agent handoff carries precise location context (Issue #340).
 */
export function findMermaidBlockMeta(
  state: EditorState,
  approxPos: number,
  expectedSource: string,
): MermaidBlockMeta | null {
  const range = findMermaidCodeTextRange(state, approxPos, expectedSource)
  if (!range) return null
  const startLine = state.doc.lineAt(range.fenceFrom).number
  const endLine = state.doc.lineAt(range.fenceTo).number
  const docPath = state.field(docPathField, false) ?? null
  return {
    fenceFrom: range.fenceFrom,
    fenceTo: range.fenceTo,
    startLine,
    endLine,
    source: range.text,
    docPath,
  }
}

/**
 * Replaces the `CodeText` slice of the target Mermaid fenced block in a single
 * minimal CM6 transaction so native `Mod-z` undo/redo stays intact (ADR 0022).
 */
export function replaceMermaidBlockSource(
  view: EditorView,
  approxPos: number,
  expectedPrevSource: string,
  nextSource: string,
): boolean {
  if (view.state.readOnly) return false
  const range = findMermaidCodeTextRange(view.state, approxPos, expectedPrevSource)
  if (!range) return false
  const normalized = nextSource.replace(/\r\n/g, '\n')
  if (normalized === range.text) return false

  const insert = range.empty ? `\n${normalized}` : normalized
  view.dispatch({
    changes: { from: range.from, to: range.to, insert },
  })
  return true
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
    const body = document.createElement('div')
    body.className = 'wb-mermaid-body'
    div.appendChild(body)

    const lineFrom = this.lineFrom
    const src = this.src

    const revealSource = () => {
      const pos = view.posAtDOM(div)
      if (pos < 0) return
      const line = view.state.doc.lineAt(pos)
      const target = Math.min(line.to + 1, view.state.doc.length)
      view.dispatch({ selection: { anchor: target } })
      view.focus()
    }

    // Theme change (7b): the SVG cache is cleared and mermaid re-initialized
    // with the new palette; re-render this diagram in place.
    const onTheme = () => {
      if (!div.isConnected) return
      void renderMermaid(src).then((result) => {
        if (div.isConnected && result.ok && result.svg !== undefined) {
          body.innerHTML = scopeMermaidSvg(result.svg)
          if (this.preview) rememberGood(lineFrom, result.svg)
          view.requestMeasure()
        }
      })
    }
    window.addEventListener('wb-mermaid-theme', onTheme)
    ;(div as unknown as { __wbMermaidCleanup?: () => void }).__wbMermaidCleanup = () =>
      window.removeEventListener('wb-mermaid-theme', onTheme)

    const cached = cachedMermaidSvg(src)
    if (cached !== undefined) {
      body.innerHTML = scopeMermaidSvg(cached)
      if (this.preview) rememberGood(lineFrom, cached)
    } else {
      // Placeholder: previous good SVG for the preview (no flicker), else a
      // quiet fixed-size note.
      const prior = this.preview ? lastGood.get(lineFrom) : undefined
      if (prior !== undefined) {
        body.innerHTML = scopeMermaidSvg(prior)
      } else {
        const ph = document.createElement('div')
        ph.className = 'wb-mermaid-pending'
        ph.textContent = t('block.rendering')
        body.appendChild(ph)
      }
      const swap = () => {
        // Checked at fire time, not construction — CM inserts the div after
        // toDOM returns, so a synchronous check would abort every render.
        if (!div.isConnected) return
        void renderMermaid(src).then((result) => {
          if (!div.isConnected) return
          if (result.ok && result.svg !== undefined) {
            body.innerHTML = scopeMermaidSvg(result.svg)
            if (this.preview) rememberGood(lineFrom, result.svg)
          } else {
            body.textContent = ''
            const err = document.createElement('div')
            err.className = 'wb-mermaid-error'
            err.textContent = result.error ?? t('block.mermaidFailed')
            body.appendChild(err)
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
      // Quiet hover action pill (ADR 0022, Issue #311): hidden at rest, floats on hover/focus.
      const hoverBar = document.createElement('div')
      hoverBar.className = 'wb-mermaid-hoverbar'
      hoverBar.addEventListener('mousedown', (e) => {
        e.preventDefault()
        e.stopPropagation()
      })

      const makeHoverBtn = (
        label: string,
        action: string,
        primary: boolean,
        onClick: () => void,
      ): HTMLButtonElement => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = primary
          ? 'wb-mermaid-hover-btn wb-mermaid-hover-btn-primary'
          : 'wb-mermaid-hover-btn'
        btn.dataset.mermaidAction = action
        btn.textContent = label
        btn.addEventListener('mousedown', (e) => {
          e.preventDefault()
          e.stopPropagation()
        })
        btn.addEventListener('click', (e) => {
          e.preventDefault()
          e.stopPropagation()
          onClick()
        })
        return btn
      }

      const makeSep = (): HTMLSpanElement => {
        const sep = document.createElement('span')
        sep.className = 'wb-mermaid-hover-sep'
        sep.setAttribute('aria-hidden', 'true')
        return sep
      }

      if (!view.state.readOnly) {
        hoverBar.appendChild(
          makeHoverBtn(t('mermaid.hover.visualEdit'), 'visual-edit', true, () => {
            const approxPos = Math.max(0, view.posAtDOM(div))
            const meta = findMermaidBlockMeta(view.state, approxPos, src)
            void import('./mermaidStudioHost').then((mod) => {
              mod.openMermaidVisualStudio({
                initialSource: src,
                docPath: meta?.docPath ?? null,
                startLine: meta?.startLine ?? null,
                endLine: meta?.endLine ?? null,
                onApply: (nextSource) => {
                  replaceMermaidBlockSource(view, approxPos, src, nextSource)
                  view.focus()
                },
                onClose: () => {
                  view.focus()
                },
              })
            })
          }),
        )
        hoverBar.appendChild(makeSep())
      }

      const optimizeBtn = makeHoverBtn(
        t('mermaid.hover.agentOptimize'),
        'agent-optimize',
        true,
        () => {
          const approxPos = Math.max(0, view.posAtDOM(div))
          const meta = findMermaidBlockMeta(view.state, approxPos, src)
          void sendMermaidDiagramToAgent({
            source: meta?.source ?? src,
            docPath: meta?.docPath ?? view.state.field(docPathField, false) ?? null,
            startLine:
              meta?.startLine ??
              view.state.doc.lineAt(Math.min(lineFrom, view.state.doc.length)).number,
            endLine: meta?.endLine ?? null,
            origin: 'mermaid-hover',
          })
        },
      )
      optimizeBtn.title = t('mermaid.agent.optimizeTip')
      hoverBar.appendChild(optimizeBtn)
      hoverBar.appendChild(makeSep())

      hoverBar.appendChild(makeHoverBtn(t('mermaid.hover.source'), 'source', false, revealSource))
      hoverBar.appendChild(makeSep())
      hoverBar.appendChild(
        makeHoverBtn(t('mermaid.hover.exportSvg'), 'export-svg', false, () => {
          void import('./mermaidStudioHost').then((mod) => mod.exportMermaidSvg(src))
        }),
      )

      div.appendChild(hoverBar)

      div.addEventListener('mousedown', (e) => {
        const target = e.target as HTMLElement | null
        if (target?.closest('.wb-mermaid-hoverbar')) return
        e.preventDefault()
        revealSource()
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
