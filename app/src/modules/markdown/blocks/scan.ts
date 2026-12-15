// Pure scanning logic for the block layer (ADR 0008 §2.2): scans given spans
// of the syntax tree for top-level blocks matching registered renderers.
// Never scans the whole tree — callers pass exactly the spans affected by an
// edit or by syntax-tree growth. Testable without a view.
import type { EditorState } from '@codemirror/state'
import { syntaxTree } from '@codemirror/language'
import { rendererForNode, type Block } from './registry'

export interface ScanSpan {
  from: number
  to: number
}

/**
 * Expands a changed range to the enclosing top-level block boundaries in the
 * new tree: extend to blank lines / top-level node edges so a change inside
 * a container rescans the whole container.
 */
function topLevelOf(tree: ReturnType<typeof syntaxTree>, pos: number, side: -1 | 1) {
  const node = tree.resolveInner(pos, side)
  let top = node
  while (top.parent && top.parent.name !== 'Document' && top.parent.name !== 'TopNode') {
    top = top.parent
  }
  return top
}

export function expandToTopLevel(state: EditorState, from: number, to: number): ScanSpan {
  const tree = syntaxTree(state)
  const top = topLevelOf(tree, from, -1)
  const endTop = to > from ? topLevelOf(tree, to, 1) : top
  // At document boundaries resolveInner can land on the document node
  // itself (no enclosing block). Expand to the line instead — scanning
  // visits any node overlapping the span, so constructs extending beyond it
  // are still discovered.
  const startIsTop = top.name === 'Document' || top.name === 'TopNode'
  const endIsTop = endTop.name === 'Document' || endTop.name === 'TopNode'
  const fromPos = startIsTop ? state.doc.lineAt(Math.min(from, state.doc.length)).from : top.from
  const toPos = endIsTop ? state.doc.lineAt(Math.min(to, state.doc.length)).to : endTop.to
  return {
    from: Math.min(fromPos, toPos),
    to: Math.max(fromPos, toPos),
  }
}

/**
 * Scans the given spans for top-level blocks known to the registry. Returns
 * the discovered blocks sorted by position. Records the exact spans passed
 * in `scanned` (test instrumentation for the incremental-update contract).
 */
export function scanSpans(
  state: EditorState,
  spans: readonly ScanSpan[],
  scanned?: ScanSpan[],
): Block[] {
  const tree = syntaxTree(state)
  const found: Block[] = []
  for (const span of spans) {
    scanned?.push({ ...span })
    let skipUntil = -1
    tree.iterate({
      from: span.from,
      to: span.to,
      enter(node) {
        // Only direct children of the document are block candidates.
        const parent = node.node.parent
        const isTop = !parent || parent.name === 'Document' || parent.name === 'TopNode'
        if (!isTop) return false
        if (node.from < skipUntil) return false
        const renderer = rendererForNode(node.name)
        if (!renderer) return true // descend no further needed at top level
        if (renderer.matchNode) {
          const matched = renderer.matchNode(state, node.node)
          if (!matched) return false
          const firstLine = state.doc.lineAt(matched.from)
          const lastLine = state.doc.lineAt(Math.max(matched.to - 1, matched.from))
          // Drop any earlier inner blocks covered by a backward-expanded
          // multi-block container (e.g. a BlockMath/Table inside `<details>`).
          for (let i = found.length - 1; i >= 0; i--) {
            if (found[i].from < matched.to && matched.from < found[i].to) {
              found.splice(i, 1)
            }
          }
          found.push({
            kind: renderer.kind,
            from: matched.from,
            to: matched.to,
            lineFrom: firstLine.from,
            lineTo: lastLine.to,
            data: matched.data,
          })
          skipUntil = Math.max(skipUntil, matched.to)
          return false
        }
        const from = node.from
        const to = node.to
        if (renderer.match && !renderer.match(state, from, to)) return true
        const firstLine = state.doc.lineAt(from)
        const lastLine = state.doc.lineAt(Math.max(to - 1, from))
        found.push({
          kind: renderer.kind,
          from,
          to,
          lineFrom: firstLine.from,
          lineTo: lastLine.to,
          data: renderer.extract(state, from, to),
        })
        return false
      },
    })
  }
  found.sort((a, b) => a.from - b.from || b.to - a.to)
  return found
}

/**
 * Rebuilds the block list after a document change: maps surviving blocks
 * through the change desc, drops blocks overlapping the changed ranges, and
 * merges freshly scanned blocks for the given spans. Pure — takes the old
 * list plus scan results rather than scanning itself, for testability.
 */
export function mergeBlocks(
  mapped: Block[],
  scanResults: Block[],
  scanSpansList: readonly ScanSpan[],
): Block[] {
  // Drop mapped blocks overlapping any scan span or newly discovered block
  // (a multi-block HTML container discovered via forward/backward pairing can
  // extend beyond the initial scan span).
  const survivors = mapped.filter(
    (b) =>
      !scanSpansList.some((s) => b.from <= s.to && s.from <= b.to) &&
      !scanResults.some((r) => b.from <= r.to && r.from <= b.to),
  )
  const all = [...survivors, ...scanResults]
  all.sort((a, b) => a.from - b.from || b.to - a.to)
  // Drop duplicates and any inner block enclosed/overlapped by a wider block
  // (CM6 forbids overlapping replacement decorations).
  const out: Block[] = []
  for (const b of all) {
    const prev = out[out.length - 1]
    if (prev && b.from < prev.to) continue
    if (prev && prev.kind === b.kind && prev.from === b.from && prev.to === b.to) continue
    out.push(b)
  }
  return out
}
