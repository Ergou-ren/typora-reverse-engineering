import { describe, it, expect } from 'vitest'
import { EditorState, EditorSelection, type SelectionRange } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { computeHybridDecorations } from './hybrid'

function setup(doc: string, ranges: readonly { from: number; to?: number }[]) {
  const selRanges: SelectionRange[] = ranges.map((r) =>
    EditorSelection.range(r.from, r.to ?? r.from),
  )
  return EditorState.create({
    doc,
    selection: EditorSelection.create(selRanges),
    extensions: [EditorState.allowMultipleSelections.of(true), markdown({ extensions: [GFM] })],
  })
}

function compute(state: EditorState) {
  return computeHybridDecorations(state, [{ from: 0, to: state.doc.length }])
}

function hasHidden(result: ReturnType<typeof compute>, from: number, to: number) {
  return result.hidden.some((h) => h.from === from && h.to === to)
}

describe('computeHybridDecorations', () => {
  it('1. hides both ** runs when caret is outside the construct', () => {
    //            0123456789012345
    const doc = 'hello **bold** x'
    const state = setup(doc, [{ from: 0 }])
    const result = compute(state)
    expect(hasHidden(result, 6, 8)).toBe(true)
    expect(hasHidden(result, 12, 14)).toBe(true)
  })

  it('2. reveals marks when caret is inside bold content', () => {
    const doc = 'hello **bold** x'
    const state = setup(doc, [{ from: 9 }])
    const result = compute(state)
    expect(result.hidden).toHaveLength(0)
  })

  it('3. reveals at inclusive boundaries (before opening / after closing)', () => {
    const doc = 'hello **bold** x'
    // caret immediately before opening ** (position of first *)
    expect(compute(setup(doc, [{ from: 6 }])).hidden).toHaveLength(0)
    // caret immediately after closing **
    expect(compute(setup(doc, [{ from: 14 }])).hidden).toHaveLength(0)
    // sanity: one step further out does not reveal
    expect(compute(setup(doc, [{ from: 5 }])).hidden.length).toBeGreaterThan(0)
    expect(compute(setup(doc, [{ from: 15 }])).hidden.length).toBeGreaterThan(0)
  })

  it('4. sibling construct on the same line stays hidden', () => {
    //            0123456789012345
    const doc = '**a** and *b* x'
    const state = setup(doc, [{ from: 2 }]) // inside 'a'
    const result = compute(state)
    // strong revealed
    expect(hasHidden(result, 0, 2)).toBe(false)
    expect(hasHidden(result, 3, 5)).toBe(false)
    // emphasis sibling still hidden: * at [10,11] and [12,13]
    expect(hasHidden(result, 10, 11)).toBe(true)
    expect(hasHidden(result, 12, 13)).toBe(true)
  })

  it('5. link: hides [ and ](url "title") tail when idle; reveals in label', () => {
    //            0123456789012345678901234567890
    const doc = 'x [label](https://x.y "t") y'
    const idle = compute(setup(doc, [{ from: 0 }]))
    expect(hasHidden(idle, 2, 3)).toBe(true) // [
    expect(hasHidden(idle, 8, 26)).toBe(true) // ](https://x.y "t")
    // caret inside the label (pos 5) reveals
    const inside = compute(setup(doc, [{ from: 5 }]))
    expect(inside.hidden.filter((h) => h.from >= 2 && h.to <= 26)).toHaveLength(0)
    // label is styled as a link either way
    expect(idle.marks.some((m) => m.class === 'wb-link' && m.from === 3 && m.to === 8)).toBe(true)
  })

  it('6. inline code with double backticks and strikethrough', () => {
    //            012345678901234567890123
    const doc = 'x ``co`de`` and ~~s~~ y'
    const idle = compute(setup(doc, [{ from: 0 }]))
    expect(hasHidden(idle, 2, 4)).toBe(true) // opening ``
    expect(hasHidden(idle, 9, 11)).toBe(true) // closing ``
    expect(hasHidden(idle, 16, 18)).toBe(true) // opening ~~
    expect(hasHidden(idle, 19, 21)).toBe(true) // closing ~~
    expect(idle.marks.some((m) => m.class === 'wb-code')).toBe(true)
    expect(idle.marks.some((m) => m.class === 'wb-strike')).toBe(true)
  })

  it('7. ATX heading: hidden when caret on another line, visible on the line', () => {
    const doc = '## Title\n\nbody text'
    const idle = compute(setup(doc, [{ from: 12 }]))
    expect(hasHidden(idle, 0, 3)).toBe(true) // '## '
    expect(idle.marks.some((m) => m.class === 'wb-h2' && m.from === 3 && m.to === 8)).toBe(true)
    const onLine = compute(setup(doc, [{ from: 5 }]))
    expect(hasHidden(onLine, 0, 3)).toBe(false)
    // caret at end of the heading line still counts as touching it
    const atEnd = compute(setup(doc, [{ from: 8 }]))
    expect(hasHidden(atEnd, 0, 3)).toBe(false)
  })

  it('8. nested [**b**](u): caret in b reveals both link and strong', () => {
    //            0123456789
    const doc = '[**b**](u)'
    const result = compute(setup(doc, [{ from: 3 }]))
    expect(result.hidden).toHaveLength(0)
    // both content marks present
    expect(result.marks.some((m) => m.class === 'wb-strong')).toBe(true)
    expect(result.marks.some((m) => m.class === 'wb-link')).toBe(true)
  })

  it('9. multi-range selection reveals both constructs', () => {
    //            0123456789012345
    const doc = '**a** and *b* x'
    const result = compute(setup(doc, [{ from: 2 }, { from: 11 }]))
    expect(result.hidden).toHaveLength(0)
  })

  it('idle nested link hides everything', () => {
    const doc = 'x [**b**](u) y'
    const idle = compute(setup(doc, [{ from: 0 }]))
    // link hidden: [ at [2,3] and tail [8,13)
    expect(hasHidden(idle, 2, 3)).toBe(true)
    expect(hasHidden(idle, 8, 12)).toBe(true)
    // strong marks hidden too
    expect(hasHidden(idle, 3, 5)).toBe(true)
    expect(hasHidden(idle, 6, 8)).toBe(true)
  })
})

describe('selection reveal eligibility (R05RT-18/19)', () => {
  //               01234567890123456789
  const doc = 'aa **bb** cc\n- item'

  it('select-all reveals nothing: bold delimiters stay hidden, bullet stays a widget', () => {
    const state = setup(doc, [{ from: 0, to: doc.length }])
    const result = compute(state)
    expect(hasHidden(result, 3, 5)).toBe(true)
    expect(hasHidden(result, 7, 9)).toBe(true)
    expect(result.widgets.some((w) => w.kind === 'bullet')).toBe(true)
  })

  it('full-line selection reveals nothing', () => {
    // line 1 spans [0, 12]; covering it exactly is ineligible
    const state = setup(doc, [{ from: 0, to: 12 }])
    const result = compute(state)
    expect(hasHidden(result, 3, 5)).toBe(true)
    expect(result.widgets.some((w) => w.kind === 'bullet')).toBe(true)
  })

  it('partial selection inside bold still reveals (inclusive rule)', () => {
    const state = setup(doc, [{ from: 5, to: 7 }])
    const result = compute(state)
    expect(hasHidden(result, 3, 5)).toBe(false)
    expect(hasHidden(result, 7, 9)).toBe(false)
  })

  it('partial same-line selection not covering the whole line is eligible', () => {
    // touches the bold construct but does not cover line 1
    const state = setup(doc, [{ from: 2, to: 6 }])
    const result = compute(state)
    expect(hasHidden(result, 3, 5)).toBe(false)
  })

  it('two-line partial selection reveals nothing', () => {
    const state = setup(doc, [{ from: 2, to: 15 }])
    const result = compute(state)
    expect(hasHidden(result, 3, 5)).toBe(true)
    expect(result.widgets.some((w) => w.kind === 'bullet')).toBe(true)
  })

  it('empty caret anywhere stays eligible (regression guard)', () => {
    const state = setup(doc, [{ from: 6 }])
    const result = compute(state)
    expect(hasHidden(result, 3, 5)).toBe(false)
  })
})
