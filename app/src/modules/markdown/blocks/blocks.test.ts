// Pure block-layer tests (no DOM): block discovery, incremental updates
// (scan-span contract per ADR 0008 §2.2), and reveal decisions. Uses the
// state+dispatch mock harness pattern — transactions applied to state only.
import { describe, it, expect, beforeEach } from 'vitest'
import { EditorState } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { workbenchSyntaxExtensions } from '../syntax'
import { fullyParsed } from '../testSupport'
import { blockField, setScanRecorder, blockReplacedRanges } from './field'
import './blockMath' // register the kind
import type { ScanSpan } from './scan'

function mkState(doc: string) {
  const state = EditorState.create({
    doc,
    extensions: [markdown({ extensions: [GFM, ...workbenchSyntaxExtensions] }), blockField],
  })
  // Force a full parse so tests are deterministic.
  return fullyParsed(state)
}

function blocksOf(state: EditorState) {
  return state.field(blockField).blocks.map((b) => ({ kind: b.kind, from: b.from, to: b.to }))
}

const scannedSpans: ScanSpan[] = []
beforeEach(() => {
  scannedSpans.length = 0
  setScanRecorder((spans) => scannedSpans.push(...spans))
})

const MATH_DOC = 'para one\n\n$$\nx^2\n$$\n\npara two\n'
//           0         1         2         3
//           0123456789012345678901234567890123
// block math: from 10..20 ($$\nx^2\n$$)

describe('block discovery', () => {
  it('discovers a block math node at init', () => {
    const state = mkState(MATH_DOC)
    const blocks = blocksOf(state)
    expect(blocks).toHaveLength(1)
    expect(blocks[0].kind).toBe('blockMath')
    expect(state.doc.sliceString(blocks[0].from, blocks[0].to)).toBe('$$\nx^2\n$$')
  })

  it('extracts tex content into block data', () => {
    const state = mkState(MATH_DOC)
    const block = state.field(blockField).blocks[0]
    expect(block.data.tex).toBe('x^2')
  })

  it('no blocks in a plain document', () => {
    expect(blocksOf(mkState('just text\n\nmore text\n'))).toHaveLength(0)
  })
})

describe('incremental updates', () => {
  it('edit inside a block rescans only the enclosing top-level span', () => {
    let state = mkState(MATH_DOC)
    scannedSpans.length = 0
    // Insert inside the math content (after "x^2", position 16).
    const tr = state.update({ changes: { from: 16, insert: ' + y' } })
    state = tr.state
    state = fullyParsed(state)
    expect(scannedSpans.length).toBeGreaterThan(0)
    // Scanned spans must cover the math block but not the whole document.
    for (const s of scannedSpans) {
      expect(s.from).toBeGreaterThanOrEqual(8)
      expect(s.to).toBeLessThanOrEqual(32)
    }
    const blocks = blocksOf(state)
    expect(blocks).toHaveLength(1)
    expect(state.doc.sliceString(blocks[0].from, blocks[0].to)).toBe('$$\nx^2 + y\n$$')
  })

  it('edit before a block shifts it without changing content', () => {
    let state = mkState(MATH_DOC)
    const tr = state.update({ changes: { from: 0, insert: 'XX' } })
    state = tr.state
    state = fullyParsed(state)
    const blocks = blocksOf(state)
    expect(blocks).toHaveLength(1)
    expect(state.doc.sliceString(blocks[0].from, blocks[0].to)).toBe('$$\nx^2\n$$')
  })

  it('edit after a block does not rescan the block span', () => {
    let state = mkState(MATH_DOC)
    scannedSpans.length = 0
    const pos = state.doc.length
    const tr = state.update({ changes: { from: pos, insert: 'tail' } })
    state = tr.state
    state = fullyParsed(state)
    for (const s of scannedSpans) {
      // The scanned span is the trailing paragraph, not the math block.
      expect(s.from).toBeGreaterThan(18)
    }
    expect(blocksOf(state)).toHaveLength(1)
  })

  it('deleting the whole block removes it', () => {
    let state = mkState(MATH_DOC)
    const block = state.field(blockField).blocks[0]
    const tr = state.update({ changes: { from: block.lineFrom, to: block.lineTo + 1 } })
    state = tr.state
    state = fullyParsed(state)
    expect(blocksOf(state)).toHaveLength(0)
  })

  it('typing a new block where none existed discovers it', () => {
    let state = mkState('text\n')
    scannedSpans.length = 0
    const tr = state.update({ changes: { from: 5, insert: '\n$$\na+b\n$$\n' } })
    state = tr.state
    state = fullyParsed(state)
    expect(blocksOf(state)).toHaveLength(1)
  })
})

describe('pending span lifecycle', () => {
  it('maps the expanded EOF block without rebuilding it during IME composition (#65)', () => {
    const doc = '$$\nx\n$$'
    const end = doc.length
    const state = mkState(doc).update({ selection: { anchor: end } }).state
    const preview = state.field(blockField).deco.iter().value
    expect(preview).not.toBeNull()
    scannedSpans.length = 0

    const composing = state.update({
      changes: { from: end, insert: '中' },
      selection: { anchor: end + 1 },
      userEvent: 'input.type.compose.start',
    }).state
    const layer = composing.field(blockField)
    expect(scannedSpans).toEqual([])
    expect(layer.deco.iter().value).toBe(preview)
    expect(layer.pending).toEqual([{ from: end, to: end + 1 }])
  })

  it('pending is empty after the parse catches up with edits', () => {
    let state = mkState(MATH_DOC)
    state = state.update({ changes: { from: 16, insert: ' + y' } }).state
    state = fullyParsed(state)
    // Once the tree covers the pending spans they are dropped — they must
    // not accumulate over the session.
    expect(state.field(blockField).pending).toHaveLength(0)
  })
})

describe('reveal decision', () => {
  it('caret inside the block reveals it (not replaced)', () => {
    let state = mkState(MATH_DOC)
    const block = state.field(blockField).blocks[0]
    state = state.update({ selection: { anchor: block.from + 5 } }).state
    // No replaced ranges covering the block.
    const replaced = blockReplacedRanges(state)
    expect(replaced.some((r) => r.from <= block.from && r.to >= block.to)).toBe(false)
  })

  it('caret outside the block keeps it replaced', () => {
    let state = mkState(MATH_DOC)
    const block = state.field(blockField).blocks[0]
    state = state.update({ selection: { anchor: 0 } }).state
    const replaced = blockReplacedRanges(state)
    expect(replaced.some((r) => r.from <= block.from && r.to >= block.to)).toBe(true)
  })

  it('select-all does NOT reveal blocks (ineligible selection)', () => {
    let state = mkState(MATH_DOC)
    const block = state.field(blockField).blocks[0]
    state = state.update({ selection: { anchor: 0, head: state.doc.length } }).state
    const replaced = blockReplacedRanges(state)
    expect(replaced.some((r) => r.from <= block.from && r.to >= block.to)).toBe(true)
  })
})
