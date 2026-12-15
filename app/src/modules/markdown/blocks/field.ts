// Block-layer StateField (ADR 0008 §2.1–2.2). Block replacements cannot come
// from a ViewPlugin (CM forbids block widgets there), so this field owns the
// block set and its DecorationSet. Incremental contract: both `blockSet` and
// `deco` are persistent CM6 RangeSets mapped in O(log N) per keystroke; only
// edited spans and blocks whose reveal state changed are rescanned or rebuilt,
// keeping typing latency flat even on 10MB documents with tens of thousands of
// HTML blocks.
import {
  StateField,
  StateEffect,
  RangeSet,
  RangeSetBuilder,
  RangeValue,
  type ChangeDesc,
  type EditorState,
  type Extension,
  type Range,
} from '@codemirror/state'
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view'
import { syntaxTree, syntaxTreeAvailable } from '@codemirror/language'
import { scanSpans, expandToTopLevel, type ScanSpan } from './scan'
import { rendererForKind, type Block } from './registry'
import { eligibleRanges, anyIntersects, type SelRange } from '../eligibility'
import { setDocPath } from '../docState'

/** Dispatched when KaTeX finishes loading so decorations rebuild. */
export const mathRenderReadyEffect = StateEffect.define<void>()

/** Dispatched when the lazy block HTML renderer / preview / empty fallback
 * becomes ready so decorations rebuild. An optional range restricts the
 * rebuild to that span in O(log N); `undefined` rebuilds all block decorations. */
export const blockHtmlReadyEffect = StateEffect.define<ScanSpan | undefined>()

class BlockValue extends RangeValue {
  constructor(
    readonly kind: string,
    readonly padFrom: number,
    readonly padTo: number,
    readonly data: Record<string, unknown>,
  ) {
    super()
  }
  eq(other: BlockValue): boolean {
    return (
      other.kind === this.kind &&
      other.padFrom === this.padFrom &&
      other.padTo === this.padTo &&
      other.data === this.data
    )
  }
}

function toBlock(lineFrom: number, lineTo: number, val: BlockValue): Block {
  const from = Math.min(lineFrom + val.padFrom, lineTo)
  const to = Math.max(lineTo - val.padTo, from)
  return { kind: val.kind, from, to, lineFrom, lineTo, data: val.data }
}

function toRange(b: Block): Range<BlockValue> {
  return new BlockValue(b.kind, b.from - b.lineFrom, b.lineTo - b.to, b.data).range(
    b.lineFrom,
    b.lineTo,
  )
}

export interface BlockLayerState {
  blockSet: RangeSet<BlockValue>
  /** Materialized block list (computed lazily on access, e.g. in tests). */
  readonly blocks: Block[]
  deco: DecorationSet
  /** Line-aligned spans of blocks currently revealed (typically 0–1 entries). */
  revealedSpans: ScanSpan[]
  /** Edit spans awaiting a stable parse — rescanned while the tree grows. */
  pending: ScanSpan[]
}

function makeLayerState(
  blockSet: RangeSet<BlockValue>,
  deco: DecorationSet,
  revealedSpans: ScanSpan[],
  pending: ScanSpan[],
): BlockLayerState {
  let cachedBlocks: Block[] | null = null
  return {
    blockSet,
    deco,
    revealedSpans,
    pending,
    get blocks(): Block[] {
      if (cachedBlocks === null) {
        const out: Block[] = []
        const iter = blockSet.iter()
        while (iter.value) {
          out.push(toBlock(iter.from, iter.to, iter.value))
          iter.next()
        }
        cachedBlocks = out
      }
      return cachedBlocks
    },
  }
}

function revealed(sel: readonly SelRange[], block: Block): boolean {
  const renderer = rendererForKind(block.kind)
  if (renderer?.reveal) return renderer.reveal(sel, block)
  return anyIntersects(sel, { from: block.from, to: block.to })
}

function shouldReplaceBlock(state: EditorState, block: Block): boolean {
  const renderer = rendererForKind(block.kind)
  if (!renderer) return false
  return renderer.shouldReplace ? renderer.shouldReplace(state, block) : true
}

function decoForBlock(
  state: EditorState,
  block: Block,
  sel: readonly SelRange[],
): { from: number; to: number; deco: Decoration } | null {
  const renderer = rendererForKind(block.kind)
  if (!renderer) return null
  if (!shouldReplaceBlock(state, block)) return null
  if (revealed(sel, block)) {
    const widget = renderer.preview?.(state, block) ?? null
    if (!widget) return null
    return {
      from: block.lineTo,
      to: block.lineTo,
      deco: Decoration.widget({ widget, side: 1, block: true }),
    }
  }
  return {
    from: block.lineFrom,
    to: block.lineTo,
    deco: Decoration.replace({ widget: renderer.render(state, block), block: true }),
  }
}

function buildAllDecorations(
  state: EditorState,
  blockSet: RangeSet<BlockValue>,
): { deco: DecorationSet; revealedSpans: ScanSpan[] } {
  const sel = eligibleRanges(state)
  const items: { from: number; to: number; deco: Decoration }[] = []
  const revealedSpans: ScanSpan[] = []
  const iter = blockSet.iter()
  while (iter.value) {
    const block = toBlock(iter.from, iter.to, iter.value)
    if (shouldReplaceBlock(state, block) && revealed(sel, block)) {
      revealedSpans.push({ from: block.lineFrom, to: block.lineTo })
    }
    const item = decoForBlock(state, block, sel)
    if (item) items.push(item)
    iter.next()
  }
  items.sort((a, b) => a.from - b.from || a.to - b.to)
  const builder = new RangeSetBuilder<Decoration>()
  for (const i of items) builder.add(i.from, i.to, i.deco)
  return { deco: builder.finish(), revealedSpans }
}

/** Collects line-aligned spans of blocks currently revealed by `sel` in O(log N). */
function computeRevealedSpans(
  state: EditorState,
  blockSet: RangeSet<BlockValue>,
  sel: readonly SelRange[],
): ScanSpan[] {
  if (sel.length === 0 || blockSet.size === 0) return []
  const out: ScanSpan[] = []
  for (const r of sel) {
    blockSet.between(r.from, r.to, (from, to, val) => {
      const block = toBlock(from, to, val)
      if (shouldReplaceBlock(state, block) && revealed(sel, block)) {
        out.push({ from, to })
      }
    })
  }
  return unionSpan(out)
}

/**
 * Expands a scan span to cover any existing mapped block it overlaps in O(log N)
 * via `RangeSet.between`. Ensures an edit inside a multi-block container (e.g.
 * editing a paragraph inside `<details>...\n\n...\n\n</details>`) rescans the
 * enclosing container without touching the rest of the document.
 */
function expandForOverlappingBlocks(span: ScanSpan, blockSet: RangeSet<BlockValue>): ScanSpan {
  if (blockSet.size === 0) return span
  let from = span.from
  let to = span.to
  blockSet.between(span.from, span.to, (bFrom, bTo) => {
    if (bFrom < from) from = bFrom
    if (bTo > to) to = bTo
  })
  return from === span.from && to === span.to ? span : { from, to }
}

function dedupeScannedBlocks(scannedBlocks: Block[]): Block[] {
  if (scannedBlocks.length <= 1) return scannedBlocks
  const sorted = [...scannedBlocks].sort((a, b) => a.lineFrom - b.lineFrom || b.lineTo - a.lineTo)
  const out: Block[] = []
  for (const b of sorted) {
    const prev = out[out.length - 1]
    if (prev && b.lineFrom < prev.lineTo) continue
    if (prev && prev.kind === b.kind && prev.from === b.from && prev.to === b.to) continue
    out.push(b)
  }
  return out
}

function updateBlockSetIncremental(
  blockSet: RangeSet<BlockValue>,
  scannedBlocks: Block[],
  scanSpansList: readonly ScanSpan[],
): { blockSet: RangeSet<BlockValue>; affectedSpans: ScanSpan[] } {
  const cleanScanned = dedupeScannedBlocks(scannedBlocks)
  const dropSpans = unionSpan([
    ...scanSpansList,
    ...cleanScanned.map((b) => ({ from: b.lineFrom, to: b.lineTo })),
  ])
  if (dropSpans.length === 0) return { blockSet, affectedSpans: [] }

  // Expand each drop span to cover any existing block it touches so we never
  // leave stale decorations for a removed/shrunk block.
  const expandedDrops = unionSpan(dropSpans.map((s) => expandForOverlappingBlocks(s, blockSet)))

  let next = blockSet
  for (const s of expandedDrops) {
    next = next.update({
      filter: (from, to) => to < s.from || from > s.to,
      filterFrom: s.from,
      filterTo: s.to,
    })
  }
  if (cleanScanned.length > 0) {
    next = next.update({
      add: cleanScanned.map(toRange),
      sort: true,
    })
  }
  return { blockSet: next, affectedSpans: expandedDrops }
}

function updateDecorationsIncremental(
  state: EditorState,
  blockSet: RangeSet<BlockValue>,
  deco: DecorationSet,
  dirtySpans: readonly ScanSpan[],
  sel: readonly SelRange[],
): DecorationSet {
  const spans = unionSpan(dirtySpans.map((s) => expandForOverlappingBlocks(s, blockSet)))
  if (spans.length === 0) return deco

  let next = deco
  const toAdd: Range<Decoration>[] = []
  for (const s of spans) {
    next = next.update({
      filter: (from, to) => to < s.from || from > s.to,
      filterFrom: s.from,
      filterTo: s.to,
    })
    blockSet.between(s.from, s.to, (from, to, val) => {
      const item = decoForBlock(state, toBlock(from, to, val), sel)
      if (item) toAdd.push(item.deco.range(item.from, item.to))
    })
  }
  if (toAdd.length > 0) {
    next = next.update({ add: toAdd, sort: true })
  }
  return next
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
  const scanned = len > 0 ? dedupeScannedBlocks(scanSpans(state, [{ from: 0, to: len }])) : []
  const blockSet = RangeSet.of(scanned.map(toRange), true)
  const { deco, revealedSpans } = buildAllDecorations(state, blockSet)
  return makeLayerState(blockSet, deco, revealedSpans, [])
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

    // 1. Map existing RangeSets through the change in O(log N).
    let blockSet = tr.docChanged ? value.blockSet.map(tr.changes) : value.blockSet
    let deco = tr.docChanged ? value.deco.map(tr.changes) : value.deco
    const mappedOldRevealed = tr.docChanged
      ? value.revealedSpans.map((s) => mapSpan(s, tr.changes))
      : value.revealedSpans

    // 2. Collect scan spans.
    let scanSpanList: ScanSpan[] = []
    let pending = value.pending
    if (composing) {
      const changed: ScanSpan[] = []
      tr.changes.iterChanges((_fa, _ta, fb, tb) => {
        changed.push({ from: fb, to: Math.max(tb, fb) })
      })
      pending = unionSpan([...pending.map((s) => mapSpan(s, tr.changes)), ...changed])
      return makeLayerState(blockSet, deco, mappedOldRevealed, pending)
    }
    if (tr.docChanged) {
      const changed: ScanSpan[] = []
      tr.changes.iterChanges((_fa, _ta, fb, tb) => {
        const top = expandToTopLevel(tr.state, fb, Math.max(tb, fb))
        changed.push(expandForOverlappingBlocks(top, blockSet))
      })
      const mergedChanged = unionSpan(changed)
      // Spans the parse doesn't cover yet stay pending for the growth
      // rescan; fully parsed spans were scanned above with final information.
      const uncovered = mergedChanged.filter((s) => !syntaxTreeAvailable(tr.state, s.to))
      pending = unionSpan([...pending.map((s) => mapSpan(s, tr.changes)), ...uncovered])
      scanSpanList = mergedChanged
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

    // 3. Rescan affected spans and merge into `blockSet` in O(log N).
    let affectedSpans: ScanSpan[] = []
    if (scanSpanList.length > 0) {
      // Ensure every existing block touched by `scanSpanList` (including at a
      // growth frontier) is fully covered by the scan before dropping it.
      scanSpanList = unionSpan(scanSpanList.map((s) => expandForOverlappingBlocks(s, blockSet)))
      scanRecorder?.(scanSpanList)
      const scannedBlocks = scanSpans(tr.state, scanSpanList)
      const updated = updateBlockSetIncremental(blockSet, scannedBlocks, scanSpanList)
      blockSet = updated.blockSet
      affectedSpans = updated.affectedSpans
    }

    // 4. Inspect effects: full rebuild (chunk load / docPath change) vs scoped
    //    single-block rebuild vs incremental O(log N) update.
    let fullRebuild = false
    const effectSpans: ScanSpan[] = []
    for (const e of tr.effects) {
      if (e.is(mathRenderReadyEffect) || e.is(setDocPath)) {
        fullRebuild = true
      } else if (e.is(blockHtmlReadyEffect)) {
        if (e.value) effectSpans.push(e.value)
        else fullRebuild = true
      }
    }

    if (fullRebuild) {
      const rebuilt = buildAllDecorations(tr.state, blockSet)
      return makeLayerState(blockSet, rebuilt.deco, rebuilt.revealedSpans, pending)
    }

    const selectionRelevant = Boolean(tr.selection) || tr.docChanged || scanSpanList.length > 0
    if (!selectionRelevant && effectSpans.length === 0 && !treeGrew) {
      return makeLayerState(blockSet, deco, mappedOldRevealed, pending)
    }

    const sel = eligibleRanges(tr.state)
    const newRevealed = computeRevealedSpans(tr.state, blockSet, sel)
    const dirtyDecoSpans = unionSpan([
      ...affectedSpans,
      ...mappedOldRevealed,
      ...newRevealed,
      ...effectSpans,
    ])
    if (dirtyDecoSpans.length > 0) {
      deco = updateDecorationsIncremental(tr.state, blockSet, deco, dirtyDecoSpans, sel)
    }
    return makeLayerState(blockSet, deco, newRevealed, pending)
  },
  provide: (f) => EditorView.decorations.from(f, (s) => s.deco),
})

function mapSpan(span: ScanSpan, changes: ChangeDesc): ScanSpan {
  const from = changes.mapPos(span.from, 1)
  const to = changes.mapPos(span.to, -1)
  return from <= to ? { from, to } : { from: to, to: from }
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
  if (!layer || layer.blockSet.size === 0) return []
  const sel = eligibleRanges(state)
  const from = window ? window.from : 0
  const to = window ? window.to : state.doc.length
  const out: ScanSpan[] = []
  layer.blockSet.between(from, to, (bFrom, bTo, val) => {
    const b = toBlock(bFrom, bTo, val)
    if (shouldReplaceBlock(state, b) && !revealed(sel, b)) {
      out.push({ from: bFrom, to: bTo })
    }
  })
  return out
}

/**
 * The unrevealed (replaced) blocks themselves, sorted — for the arrow-entry
 * keymap, which needs the block object to reach renderer enter hooks.
 */
export function replacedBlockList(
  state: EditorState,
  window?: { from: number; to: number },
): Block[] {
  const layer = state.field(blockField, false)
  if (!layer || layer.blockSet.size === 0) return []
  const sel = eligibleRanges(state)
  const from = window ? window.from : 0
  const to = window ? window.to : state.doc.length
  const out: Block[] = []
  layer.blockSet.between(from, to, (bFrom, bTo, val) => {
    const b = toBlock(bFrom, bTo, val)
    if (shouldReplaceBlock(state, b) && !revealed(sel, b)) {
      out.push(b)
    }
  })
  return out
}

/** True when a full subtree at `pos` is inside a replaced block. */
export function posInsideReplaced(state: EditorState, from: number, to: number): boolean {
  return blockReplacedRanges(state, { from, to }).some((r) => r.from <= from && to <= r.to)
}

export function blockLayerExtension(): Extension {
  return blockField
}
