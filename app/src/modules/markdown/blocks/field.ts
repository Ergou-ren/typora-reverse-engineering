// Block-layer StateField (ADR 0008 §2.1–2.2). Block replacements cannot come
// from a ViewPlugin (CM forbids block widgets there), so this field owns the
// block list and its DecorationSet. Incremental contract: per keystroke the
// field maps positions, drops blocks overlapping the edit, and rescans only
// the affected top-level spans — never the whole tree. Syntax-tree growth
// scans only newly parsed spans.
import { StateField, StateEffect, type EditorState, type Extension } from '@codemirror/state'
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view'
import { RangeSetBuilder } from '@codemirror/state'
import { syntaxTree, syntaxTreeAvailable } from '@codemirror/language'
import { scanSpans, expandToTopLevel, mergeBlocks, type ScanSpan } from './scan'
import { rendererForKind, type Block } from './registry'
import { eligibleRanges, anyIntersects, type SelRange } from '../eligibility'

/** Dispatched when KaTeX finishes loading so decorations rebuild. */
export const mathRenderReadyEffect = StateEffect.define<void>()

export interface BlockLayerState {
  blocks: Block[]
  deco: DecorationSet
  /** Edit spans awaiting a stable parse — rescanned while the tree grows. */
  pending: ScanSpan[]
}

function revealed(sel: readonly SelRange[], block: Block): boolean {
  const renderer = rendererForKind(block.kind)
  if (renderer?.reveal) return renderer.reveal(sel, block)
  return anyIntersects(sel, { from: block.from, to: block.to })
}

function buildDecorations(state: EditorState, blocks: Block[]): DecorationSet {
  const sel = eligibleRanges(state)
  const items: { from: number; to: number; deco: Decoration }[] = []
  for (const block of blocks) {
    const renderer = rendererForKind(block.kind)
    if (!renderer) continue
    if (revealed(sel, block)) {
      const widget = renderer.preview?.(state, block) ?? null
      if (widget) {
        items.push({
          from: block.lineTo,
          to: block.lineTo,
          deco: Decoration.widget({ widget, side: 1, block: true }),
        })
      }
    } else {
      items.push({
        from: block.lineFrom,
        to: block.lineTo,
        deco: Decoration.replace({ widget: renderer.render(state, block), block: true }),
      })
    }
  }
  // Sort: ascending from; widget points before replaces at same position.
  items.sort((a, b) => a.from - b.from || a.to - b.to)
  const builder = new RangeSetBuilder<Decoration>()
  for (const i of items) builder.add(i.from, i.to, i.deco)
  return builder.finish()
}

function unionSpan(spans: ScanSpan[]): ScanSpan[] {
  if (spans.length <= 1) return spans
  const sorted = [...spans].sort((a, b) => a.from - b.from)
  const out: ScanSpan[] = []
  for (const s of sorted) {
    const last = out[out.length - 1]
    if (last && s.from <= last.to + 1) {
      last.to = Math.max(last.to, s.to)
    } else {
      out.push({ ...s })
    }
  }
  return out
}

/** Instrumentation hook for tests: records scanned spans per update. */
export let scanRecorder: ((spans: ScanSpan[]) => void) | null = null
export function setScanRecorder(fn: ((spans: ScanSpan[]) => void) | null): void {
  scanRecorder = fn
}

function initialState(state: EditorState): BlockLayerState {
  // One full scan at init — the only whole-tree pass, amortized across the
  // document load. The tree may be incomplete; growth scanning picks up the
  // rest as background parsing advances.
  const len = syntaxTree(state).length
  const blocks = len > 0 ? scanSpans(state, [{ from: 0, to: len }]) : []
  return { blocks, deco: buildDecorations(state, blocks), pending: [] }
}

export const blockField = StateField.define<BlockLayerState>({
  create: initialState,
  update(value, tr) {
    const treeBefore = syntaxTree(tr.startState)
    const treeAfter = syntaxTree(tr.state)
    const treeGrew = treeAfter !== treeBefore
    // Composition (IME) input only maps positions, never rescans or drops
    // blocks — rebuilding block decorations mid-composition corrupts
    // CodeMirror's composition DOM reuse. The edit spans are recorded as
    // pending and rescanned once the parse catches up after the commit.
    const composing = tr.docChanged && tr.isUserEvent('input.type.compose')

    // 1. Collect scan spans.
    let scanSpanList: ScanSpan[] = []
    let pending = value.pending
    if (composing) {
      const changed: ScanSpan[] = []
      tr.changes.iterChanges((_fa, _ta, fb, tb) => {
        changed.push({ from: fb, to: Math.max(tb, fb) })
      })
      pending = unionSpan([...pending.map((s) => mapSpan(s, tr.changes)), ...changed])
    } else if (tr.docChanged) {
      const changed: ScanSpan[] = []
      tr.changes.iterChanges((_fa, _ta, fb, tb) => {
        changed.push(expandToTopLevel(tr.state, fb, Math.max(tb, fb)))
      })
      // Spans the parse doesn't cover yet stay pending for the growth
      // rescan; fully parsed spans were scanned above with final information.
      const uncovered = changed.filter((s) => !syntaxTreeAvailable(tr.state, s.to))
      pending = unionSpan([...pending.map((s) => mapSpan(s, tr.changes)), ...uncovered])
      scanSpanList = changed
    }
    if (treeGrew && !tr.docChanged) {
      const spans: ScanSpan[] = []
      // Newly parsed frontier (incomplete trees are truncated at the parse
      // frontier, so length growth marks new territory).
      if (treeAfter.length > treeBefore.length) {
        spans.push({ from: Math.max(0, treeBefore.length - 1), to: treeAfter.length })
      }
      // Rescan pending edit spans while the parse catches up.
      spans.push(...pending)
      scanSpanList = unionSpan(spans)
      // Drop pending spans now fully covered by the parsed tree — their
      // rescan just happened with complete information, so keeping them
      // would only grow rescan cost for the rest of the session.
      if (pending.length > 0) {
        pending = pending.filter((s) => !syntaxTreeAvailable(tr.state, s.to))
      }
    }

    // 2. Map blocks through the change.
    let blocks: Block[] = value.blocks
    if (tr.docChanged) {
      blocks = blocks.map((b) => ({
        ...b,
        from: tr.changes.mapPos(b.from, 1),
        to: tr.changes.mapPos(b.to, -1),
        lineFrom: tr.changes.mapPos(b.lineFrom, 1),
        lineTo: tr.changes.mapPos(b.lineTo, -1),
      }))
      if (!composing) {
        // Drop blocks the edit overlapped — their scan span replacement is
        // authoritative. A block that now looks malformed (to < from) also dies.
        blocks = blocks.filter((b) => b.to >= b.from)
      }
    }

    // 3. Rescan affected spans and merge.
    if (scanSpanList.length > 0) {
      scanRecorder?.(scanSpanList)
      const scannedBlocks = scanSpans(tr.state, scanSpanList)
      blocks = mergeBlocks(blocks, scannedBlocks, scanSpanList)
    }

    // 4. Rebuild decorations when anything relevant changed; otherwise reuse.
    const selectionRelevant = tr.selection || tr.docChanged || scanSpanList.length > 0
    const mathReady = tr.effects.some((e) => e.is(mathRenderReadyEffect))
    if (!selectionRelevant && !mathReady && !treeGrew) {
      return { blocks, deco: value.deco, pending }
    }
    return { blocks, deco: buildDecorations(tr.state, blocks), pending }
  },
  provide: (f) => EditorView.decorations.from(f, (s) => s.deco),
})

function mapSpan(span: ScanSpan, changes: import('@codemirror/state').ChangeDesc): ScanSpan {
  return {
    from: changes.mapPos(span.from, 1),
    to: changes.mapPos(span.to, -1),
  }
}

/**
 * Ranges currently replaced by the block layer (unrevealed blocks). The
 * inline hybrid layer must skip these so no inline decorations are created
 * inside a replaced block (ADR 0008 §2.1).
 */
export function blockReplacedRanges(
  state: EditorState,
  window?: { from: number; to: number },
): ScanSpan[] {
  const layer = state.field(blockField, false)
  if (!layer) return []
  const sel = eligibleRanges(state)
  const blocks = layer.blocks
  // Blocks are sorted by lineFrom. When a window is given (typically the
  // visible ranges), binary-search the first block that can intersect it so
  // per-rebuild cost stays proportional to the window, not the document.
  let lo = 0
  let hi = blocks.length
  if (window) {
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (blocks[mid].lineTo < window.from) lo = mid + 1
      else hi = mid
    }
  }
  const out: ScanSpan[] = []
  for (let i = window ? lo : 0; i < blocks.length; i++) {
    const b = blocks[i]
    if (window && b.lineFrom > window.to) break
    if (!revealed(sel, b)) out.push({ from: b.lineFrom, to: b.lineTo })
  }
  return out
}

/**
 * The unrevealed (replaced) blocks themselves, sorted — for the arrow-entry
 * keymap, which needs the block object to reach renderer enter hooks.
 */
export function replacedBlockList(state: EditorState): Block[] {
  const layer = state.field(blockField, false)
  if (!layer) return []
  const sel = eligibleRanges(state)
  return layer.blocks.filter((b) => !revealed(sel, b))
}

/** True when a full subtree at `pos` is inside a replaced block. */
export function posInsideReplaced(state: EditorState, from: number, to: number): boolean {
  return blockReplacedRanges(state).some((r) => r.from <= from && to <= r.to)
}

export function blockLayerExtension(): Extension {
  return blockField
}
