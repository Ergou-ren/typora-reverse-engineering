import { describe, it, expect } from 'vitest'
import { EditorState, EditorSelection, type SelectionRange } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { computeHybridDecorations } from './hybrid'
import { sharedMarkdownExtensions } from './parserConfig'
import { footnoteNumberingField, setFootnoteNumberingEffect } from './footnoteNumbering'
import { linkDefinitionsField } from './linkRefs'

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

// GFM alerts — NOTE: positions are verified by counting characters.
// > [!NOTE]\n = 10 chars  (line 1: 0–9, line.to = 9)
// > body\n    = 7 chars   (line 2: 10–15, line.to = 15)
// \n                      (blank line at 16/17 depending on CM line split)
// after                   (line 4: starts around 17–18)
describe('GFM alert hybrid decorations', () => {
  // Helper: find a widget by kind
  function findWidget(result: ReturnType<typeof compute>, kind: string) {
    return result.widgets.find((w) => w.kind === kind)
  }

  it('alert blockquote: alertHeader widget when caret is away from first line', () => {
    // "> [!NOTE]\n> body\n\nafter"
    //  0123456789 0123456 7 89012
    const doc = '> [!NOTE]\n> body\n\nafter'
    const state = setup(doc, [{ from: 20 }]) // caret inside "after"
    const result = compute(state)

    // An alertHeader widget replaces the first line
    const widget = findWidget(result, 'alertHeader')
    expect(widget).toBeDefined()
    expect(
      (widget as Extract<(typeof result.widgets)[number], { kind: 'alertHeader' }>).data.type,
    ).toBe('note')

    // Alert line class applied to the blockquote lines
    expect(result.lines.some((l) => l.class.includes('wb-alert-note'))).toBe(true)

    // Plain blockquote class must NOT appear on alert lines
    expect(result.lines.some((l) => l.class === 'wb-quote')).toBe(false)
  })

  it('alert first line is revealed when caret is on it (no alertHeader widget)', () => {
    const doc = '> [!NOTE]\n> body\n\nafter'
    const state = setup(doc, [{ from: 3 }]) // caret inside "[!NOTE]" on line 1
    const result = compute(state)

    // No alertHeader widget — raw source is shown
    expect(result.widgets.some((w) => w.kind === 'alertHeader')).toBe(false)

    // Line classes still applied (styling remains even while editing)
    expect(result.lines.some((l) => l.class.includes('wb-alert-note'))).toBe(true)
  })

  it('case-insensitive: [!tip] is recognized as tip', () => {
    const doc = '> [!tip]\n> content\n\nafter'
    const state = setup(doc, [{ from: 22 }])
    const result = compute(state)

    const widget = findWidget(result, 'alertHeader')
    expect(widget).toBeDefined()
    expect(
      (widget as Extract<(typeof result.widgets)[number], { kind: 'alertHeader' }>).data.type,
    ).toBe('tip')
    expect(result.lines.some((l) => l.class.includes('wb-alert-tip'))).toBe(true)
  })

  it('non-alert blockquote uses wb-quote, no alertHeader widget', () => {
    const doc = '> plain text\n\nafter'
    const state = setup(doc, [{ from: 15 }])
    const result = compute(state)

    expect(result.widgets.some((w) => w.kind === 'alertHeader')).toBe(false)
    expect(result.lines.some((l) => l.class.includes('wb-quote'))).toBe(true)
    expect(result.lines.some((l) => l.class.includes('wb-alert'))).toBe(false)
  })

  it('nested blockquote with [!NOTE] on first line is not treated as an alert', () => {
    // The inner blockquote is nested, so it must not become an alert block.
    const doc = '> outer\n> > [!NOTE]\n> > inner\n\nafter'
    const state = setup(doc, [{ from: doc.length - 1 }])
    const result = compute(state)

    expect(result.widgets.some((w) => w.kind === 'alertHeader')).toBe(false)
    expect(result.lines.some((l) => l.class.includes('wb-alert'))).toBe(false)
  })

  it('first-line QuoteMark is not hidden when alertHeader widget covers the line', () => {
    // The widget replaces the entire first line; a hidden range for the same
    // QuoteMark would conflict — handleQuoteMark must skip it.
    const doc = '> [!NOTE]\n> body\n\nafter'
    const state = setup(doc, [{ from: 20 }])
    const result = compute(state)

    // QuoteMark at position 0 must not appear in the hidden list
    expect(result.hidden.some((h) => h.from === 0)).toBe(false)
    // Widget still present
    expect(result.widgets.some((w) => w.kind === 'alertHeader')).toBe(true)
  })
})

// --- Footnote hybrid decorations (ADR 0012 §2.3) ---
// Uses the full workbench parser config so FootnoteRef and FootnoteDefinition
// nodes are recognized. The footnoteNumberingField is pre-populated via a
// StateEffect to avoid depending on the debounce timer.

function setupFn(
  doc: string,
  caretPositions: readonly number[],
  numbering: Record<string, number> = {},
) {
  const selRanges = caretPositions.map((p) => EditorSelection.cursor(p))
  const baseState = EditorState.create({
    doc,
    selection: EditorSelection.create(selRanges),
    extensions: [
      EditorState.allowMultipleSelections.of(true),
      markdown({ extensions: sharedMarkdownExtensions }),
      footnoteNumberingField,
    ],
  })
  // Pre-populate numbering so widgets show real numbers, not 0.
  return baseState.update({
    effects: setFootnoteNumberingEffect.of({
      idToNumber: new Map(Object.entries(numbering)),
      defPositions: new Map(),
    }),
  }).state
}

function computeFn(state: EditorState) {
  return computeHybridDecorations(state, [{ from: 0, to: state.doc.length }])
}

describe('footnote hybrid decorations', () => {
  it('footnoteRef widget replaces [^id] when caret is away', () => {
    // "[^1] text" — caret at end
    const doc = '[^1] text'
    const state = setupFn(doc, [doc.length], { '1': 1 })
    const result = computeFn(state)
    const widget = result.widgets.find((w) => w.kind === 'footnoteRef')
    expect(widget).toBeDefined()
    expect(widget!.from).toBe(0)
    expect(widget!.to).toBe(4) // length of "[^1]"
    expect(
      (widget as Extract<(typeof result.widgets)[number], { kind: 'footnoteRef' }>).data.number,
    ).toBe(1)
  })

  it('footnoteRef is revealed (no widget) when caret is inside the ref', () => {
    const doc = '[^1] text'
    const state = setupFn(doc, [2], { '1': 1 }) // caret inside [^1]
    const result = computeFn(state)
    expect(result.widgets.some((w) => w.kind === 'footnoteRef')).toBe(false)
  })

  it('footnoteDefMark widget replaces [^id]: marker when caret is away', () => {
    // Caret is on the second line, away from the definition on line 1.
    const doc = '[^1]: content\n\nsome text'
    const state = setupFn(doc, [doc.length], { '1': 1 })
    const result = computeFn(state)
    const widget = result.widgets.find((w) => w.kind === 'footnoteDefMark')
    expect(widget).toBeDefined()
    // Marker text is "[^1]:" = 5 chars starting at pos 0
    expect(widget!.from).toBe(0)
    expect(widget!.to).toBe(5)
    expect(
      (widget as Extract<(typeof result.widgets)[number], { kind: 'footnoteDefMark' }>).data.number,
    ).toBe(1)
  })

  it('footnoteDefMark is revealed when caret is on the definition line', () => {
    const doc = '[^1]: content\n\nsome text'
    const state = setupFn(doc, [3], { '1': 1 }) // caret inside marker on line 1
    const result = computeFn(state)
    expect(result.widgets.some((w) => w.kind === 'footnoteDefMark')).toBe(false)
  })

  it('wb-footnote-def line class is applied to definition lines', () => {
    const doc = '[^1]: content\n\nsome text'
    const state = setupFn(doc, [doc.length], { '1': 1 })
    const result = computeFn(state)
    expect(result.lines.some((l) => l.class === 'wb-footnote-def')).toBe(true)
  })

  it('footnoteRef widget shows number 0 when numbering is not yet computed', () => {
    const doc = '[^1] text'
    // Empty numbering — debounce has not fired yet
    const state = setupFn(doc, [doc.length], {})
    const result = computeFn(state)
    const widget = result.widgets.find((w) => w.kind === 'footnoteRef')
    expect(widget).toBeDefined()
    expect(
      (widget as Extract<(typeof result.widgets)[number], { kind: 'footnoteRef' }>).data.number,
    ).toBe(0)
  })
})

// --- Highlight / superscript / subscript hybrid decorations (ADR 0012 §2.2) ---
// Uses the full workbench parser config, like the editor does.

function setupMarks(doc: string, ranges: readonly { from: number; to?: number }[]) {
  const selRanges: SelectionRange[] = ranges.map((r) =>
    EditorSelection.range(r.from, r.to ?? r.from),
  )
  return EditorState.create({
    doc,
    selection: EditorSelection.create(selRanges),
    extensions: [
      EditorState.allowMultipleSelections.of(true),
      markdown({ extensions: sharedMarkdownExtensions }),
    ],
  })
}

function hasMark(result: ReturnType<typeof compute>, cls: string, from: number, to: number) {
  return result.marks.some((m) => m.class === cls && m.from === from && m.to === to)
}

describe('highlight hybrid decorations', () => {
  //                 0123456789
  const doc = 'x ==hi== y'

  it('hides both == runs and styles the content when idle', () => {
    const result = compute(setupMarks(doc, [{ from: 0 }]))
    expect(hasHidden(result, 2, 4)).toBe(true)
    expect(hasHidden(result, 6, 8)).toBe(true)
    expect(hasMark(result, 'wb-mark', 4, 6)).toBe(true)
  })

  it('reveals the delimiters when the caret is inside', () => {
    const result = compute(setupMarks(doc, [{ from: 5 }]))
    expect(result.hidden).toHaveLength(0)
    expect(hasMark(result, 'wb-mark', 4, 6)).toBe(true)
  })

  it('reveals at the inclusive boundaries, one step out stays hidden', () => {
    expect(compute(setupMarks(doc, [{ from: 2 }])).hidden).toHaveLength(0)
    expect(compute(setupMarks(doc, [{ from: 8 }])).hidden).toHaveLength(0)
    expect(hasHidden(compute(setupMarks(doc, [{ from: 1 }])), 2, 4)).toBe(true)
    expect(hasHidden(compute(setupMarks(doc, [{ from: 9 }])), 6, 8)).toBe(true)
  })

  it('a whole-line selection keeps the delimiters hidden (same as bold)', () => {
    const result = compute(setupMarks(doc, [{ from: 0, to: doc.length }]))
    expect(hasHidden(result, 2, 4)).toBe(true)
    expect(hasHidden(result, 6, 8)).toBe(true)
  })
})

describe('superscript and subscript hybrid decorations', () => {
  //                 012345678901234
  const doc = 'X^2^ and H~2~O'

  it('hides ^ and ~ runs and styles the content when idle', () => {
    const result = compute(setupMarks(doc, [{ from: 0 }]))
    expect(hasHidden(result, 1, 2)).toBe(true)
    expect(hasHidden(result, 3, 4)).toBe(true)
    expect(hasMark(result, 'wb-sup', 2, 3)).toBe(true)
    expect(hasHidden(result, 10, 11)).toBe(true)
    expect(hasHidden(result, 12, 13)).toBe(true)
    expect(hasMark(result, 'wb-sub', 11, 12)).toBe(true)
  })

  it('reveals only the construct the caret is in', () => {
    const result = compute(setupMarks(doc, [{ from: 11 }]))
    expect(hasHidden(result, 10, 11)).toBe(false)
    expect(hasHidden(result, 12, 13)).toBe(false)
    expect(hasHidden(result, 1, 2)).toBe(true)
  })

  it('leaves strikethrough alone', () => {
    //             012345678
    const strike = compute(setupMarks('a ~~s~~ b', [{ from: 0 }]))
    expect(hasHidden(strike, 2, 4)).toBe(true)
    expect(hasHidden(strike, 5, 7)).toBe(true)
    expect(hasMark(strike, 'wb-strike', 4, 5)).toBe(true)
    expect(strike.marks.some((m) => m.class === 'wb-sub')).toBe(false)
  })
})

describe('highlight nesting (ADR 0012 §2.2)', () => {
  it('nests inside strong emphasis', () => {
    //             0123456789012
    const doc = 'a **==x==** b'
    const idle = compute(setupMarks(doc, [{ from: 0 }]))
    expect(hasHidden(idle, 2, 4)).toBe(true) // **
    expect(hasHidden(idle, 9, 11)).toBe(true) // **
    expect(hasHidden(idle, 4, 6)).toBe(true) // ==
    expect(hasHidden(idle, 7, 9)).toBe(true) // ==
    expect(hasMark(idle, 'wb-strong', 4, 9)).toBe(true)
    expect(hasMark(idle, 'wb-mark', 6, 7)).toBe(true)
    // caret inside the content reveals every delimiter
    expect(compute(setupMarks(doc, [{ from: 6 }])).hidden).toHaveLength(0)
  })

  it('nests inside a link label', () => {
    //             01234567890123
    const doc = 'x [==a==](u) y'
    const idle = compute(setupMarks(doc, [{ from: 0 }]))
    expect(hasHidden(idle, 2, 3)).toBe(true) // [
    expect(hasHidden(idle, 8, 12)).toBe(true) // ](u)
    expect(hasHidden(idle, 3, 5)).toBe(true) // ==
    expect(hasHidden(idle, 6, 8)).toBe(true) // ==
    expect(hasMark(idle, 'wb-link', 3, 8)).toBe(true)
    expect(hasMark(idle, 'wb-mark', 5, 6)).toBe(true)
  })

  it('is not interpreted inside inline code', () => {
    //             01234567890
    const doc = 'a `==x==` b'
    const result = compute(setupMarks(doc, [{ from: 0 }]))
    expect(result.marks.some((m) => m.class === 'wb-mark')).toBe(false)
    expect(hasHidden(result, 2, 3)).toBe(true) // `
    expect(hasHidden(result, 8, 9)).toBe(true) // `
  })
})

// --- Emoji shortcode hybrid decorations (ADR 0012 §2.2) ---

const EMOJI_NAMES = new Map([
  ['smile', '😄'],
  ['+1', '👍'],
  ['warning', '⚠️'],
])

function computeEmoji(state: EditorState, names: ReadonlyMap<string, string> | null = EMOJI_NAMES) {
  return computeHybridDecorations(state, [{ from: 0, to: state.doc.length }], {
    docPath: null,
    emojiNames: names,
  })
}

describe('emoji hybrid decorations (ADR 0012 §2.2)', () => {
  it('replaces a known shortcode with the emoji', () => {
    //             0123456789
    const doc = 'x :smile: y'
    const result = computeEmoji(setupMarks(doc, [{ from: 0 }]))
    expect(result.widgets).toEqual([{ from: 2, to: 9, kind: 'emoji', data: { emoji: '😄' } }])
    expect(result.hidden).toHaveLength(0)
    expect(result.marks).toHaveLength(0)
    expect(result.tableNotLoaded).toBe(false)
  })

  it('reveals the source when the caret is inside', () => {
    const result = computeEmoji(setupMarks('x :smile: y', [{ from: 5 }]))
    expect(result.widgets).toHaveLength(0)
  })

  it('leaves an unknown name as written', () => {
    const result = computeEmoji(setupMarks('x :nope: y', [{ from: 0 }]))
    expect(result.widgets).toHaveLength(0)
    expect(result.hidden).toHaveLength(0)
    expect(result.marks).toHaveLength(0)
    // The table is there; only the name is unknown — nothing to load.
    expect(result.tableNotLoaded).toBe(false)
  })

  it('asks for the name table when it is not loaded yet', () => {
    const result = computeEmoji(setupMarks('x :smile: y', [{ from: 0 }]), null)
    expect(result.widgets).toHaveLength(0)
    expect(result.tableNotLoaded).toBe(true)
  })

  it('does not ask for the table when nothing looks like a shortcode', () => {
    const result = computeEmoji(setupMarks('plain text', [{ from: 0 }]), null)
    expect(result.tableNotLoaded).toBe(false)
  })

  it('is not interpreted inside inline code or a fenced code block', () => {
    const inline = computeEmoji(setupMarks('a `:smile:` b', [{ from: 0 }]))
    expect(inline.widgets.some((w) => w.kind === 'emoji')).toBe(false)
    const fenced = computeEmoji(setupMarks('```\n:smile:\n```', [{ from: 0 }]))
    expect(fenced.widgets.some((w) => w.kind === 'emoji')).toBe(false)
    expect(fenced.tableNotLoaded).toBe(false)
  })

  it('nests inside strong emphasis and a link label', () => {
    //             0123456789012
    const bold = computeEmoji(setupMarks('a **:smile:** b', [{ from: 0 }]))
    expect(bold.widgets).toEqual([{ from: 4, to: 11, kind: 'emoji', data: { emoji: '😄' } }])
    expect(hasMark(bold, 'wb-strong', 4, 11)).toBe(true)
    //             0123456789012
    const link = computeEmoji(setupMarks('x [:+1:](u) y', [{ from: 0 }]))
    expect(link.widgets).toEqual([{ from: 3, to: 7, kind: 'emoji', data: { emoji: '👍' } }])
    expect(hasMark(link, 'wb-link', 3, 7)).toBe(true)
  })

  it('keeps a clock time literal', () => {
    const result = computeEmoji(setupMarks('at 10:30:45 today', [{ from: 0 }]))
    expect(result.widgets).toHaveLength(0)
  })
})

describe('reference links, reference images, and raw-space images (ADR 0012 §2.4, R10)', () => {
  function setupRefs(doc: string, caret: number) {
    return EditorState.create({
      doc,
      selection: EditorSelection.create([EditorSelection.cursor(caret)]),
      extensions: [
        EditorState.allowMultipleSelections.of(true),
        markdown({ extensions: sharedMarkdownExtensions }),
        linkDefinitionsField,
      ],
    })
  }

  function computeRefs(state: EditorState, docPath: string | null = '/docs/note.md') {
    return computeHybridDecorations(state, [{ from: 0, to: state.doc.length }], { docPath })
  }

  it('renders defined full, collapsed, and shortcut reference links with definition after reference and case-insensitive ids', () => {
    const doc = [
      'x [Full Text][MY  ID] and [Col][] and [Short] y',
      '',
      '[my id]: https://example.com/full "title"',
      '[col]: https://example.com/col',
      '[SHORT]: https://example.com/short',
    ].join('\n')
    const idle = computeRefs(setupRefs(doc, 0))

    // [Full Text][MY  ID]
    const fullOpen = doc.indexOf('[Full Text]')
    const fullClose = doc.indexOf('][MY  ID]')
    const fullEnd = fullClose + '][MY  ID]'.length
    expect(
      idle.marks.some(
        (m) => m.class === 'wb-link' && m.from === fullOpen + 1 && m.to === fullClose,
      ),
    ).toBe(true)
    expect(hasHidden(idle, fullOpen, fullOpen + 1)).toBe(true)
    expect(hasHidden(idle, fullClose, fullEnd)).toBe(true)

    // [Col][]
    const colOpen = doc.indexOf('[Col][]')
    const colClose = colOpen + '[Col'.length
    expect(
      idle.marks.some((m) => m.class === 'wb-link' && m.from === colOpen + 1 && m.to === colClose),
    ).toBe(true)
    expect(hasHidden(idle, colOpen, colOpen + 1)).toBe(true)
    expect(hasHidden(idle, colClose, colOpen + '[Col][]'.length)).toBe(true)

    // [Short]
    const shortOpen = doc.indexOf('[Short]')
    const shortClose = shortOpen + '[Short'.length
    expect(
      idle.marks.some(
        (m) => m.class === 'wb-link' && m.from === shortOpen + 1 && m.to === shortClose,
      ),
    ).toBe(true)
    expect(hasHidden(idle, shortOpen, shortOpen + 1)).toBe(true)
    expect(hasHidden(idle, shortClose, shortOpen + '[Short]'.length)).toBe(true)

    // Caret inside [Full Text][MY  ID] reveals all brackets and label.
    const revealed = computeRefs(setupRefs(doc, fullOpen + 3))
    expect(revealed.hidden.filter((h) => h.from >= fullOpen && h.to <= fullEnd)).toHaveLength(0)

    // Definition lines get wb-link-def and are not hidden.
    const def1Start = doc.indexOf('[my id]:')
    const def2Start = doc.indexOf('[col]:')
    const def3Start = doc.indexOf('[SHORT]:')
    expect(idle.lines.some((l) => l.from === def1Start && l.class === 'wb-link-def')).toBe(true)
    expect(idle.lines.some((l) => l.from === def2Start && l.class === 'wb-link-def')).toBe(true)
    expect(idle.lines.some((l) => l.from === def3Start && l.class === 'wb-link-def')).toBe(true)
    expect(idle.hidden.some((h) => h.from >= def1Start)).toBe(false)
  })

  it('keeps undefined reference links and images as plain text while preserving inner formatting', () => {
    const doc = 'x [text][missing] and [**bold**][nope] and [lonely] and ![alt][noimg] y'
    const result = computeRefs(setupRefs(doc, 0))
    expect(result.marks.filter((m) => m.class === 'wb-link')).toHaveLength(0)
    expect(result.widgets.filter((w) => w.kind === 'image')).toHaveLength(0)
    // Inner **bold** inside undefined reference link still renders bold.
    expect(result.marks.some((m) => m.class === 'wb-strong')).toBe(true)
    // Undefined links and image get wb-link-plain so lezer tags.link does not color them.
    const plainMarks = result.marks.filter((m) => m.class === 'wb-link-plain')
    expect(plainMarks).toHaveLength(4)
    // No bracket marks hidden for the undefined links.
    const textOpen = doc.indexOf('[text][missing]')
    expect(result.hidden.some((h) => h.from === textOpen)).toBe(false)
  })

  it('styles multi-line LinkReference definition lines as wb-link-def', () => {
    const doc = '[multi]:\n  https://example.com\n  "Title"\n\n[multi]'
    const result = computeRefs(setupRefs(doc, doc.length))
    const l1 = 0
    const l2 = doc.indexOf('  https://example.com')
    const l3 = doc.indexOf('  "Title"')
    expect(result.lines.some((l) => l.from === l1 && l.class === 'wb-link-def')).toBe(true)
    expect(result.lines.some((l) => l.from === l2 && l.class === 'wb-link-def')).toBe(true)
    expect(result.lines.some((l) => l.from === l3 && l.class === 'wb-link-def')).toBe(true)
  })

  it('renders defined reference images (R10I-11) and reveals raw syntax on caret entry', () => {
    const doc = [
      'intro',
      '',
      '![ref][IMG]',
      '',
      'inline ![alt][] and ![pic] end',
      '',
      '[img]: assets/red.png',
      '[alt]: <assets/my image.png>',
      '[PIC]: <https://example.com/my image.png>',
    ].join('\n')
    const idle = computeRefs(setupRefs(doc, 0))
    const imgs = idle.widgets.filter((w) => w.kind === 'image')
    expect(imgs).toHaveLength(3)

    if (imgs[0].kind === 'image') {
      expect(imgs[0].data.alt).toBe('ref')
      expect(imgs[0].data.src).toEqual({ kind: 'local', path: '/docs/assets/red.png' })
      expect(imgs[0].data.block).toBe(true)
    }
    if (imgs[1].kind === 'image') {
      expect(imgs[1].data.alt).toBe('alt')
      expect(imgs[1].data.src).toEqual({ kind: 'local', path: '/docs/assets/my image.png' })
      expect(imgs[1].data.block).toBe(false)
    }
    if (imgs[2].kind === 'image') {
      expect(imgs[2].data.alt).toBe('pic')
      expect(imgs[2].data.src).toEqual({
        kind: 'remote',
        url: 'https://example.com/my%20image.png',
      })
      expect(imgs[2].data.block).toBe(false)
    }

    // Caret inside ![ref][IMG] reveals raw source (no widget for that image).
    const refImgPos = doc.indexOf('![ref][IMG]')
    const revealed = computeRefs(setupRefs(doc, refImgPos + 4))
    expect(revealed.widgets.some((w) => w.kind === 'image' && w.from === refImgPos)).toBe(false)
  })

  it('renders raw-space image paths (R10I-06) and other R10 path forms', () => {
    const doc = [
      'intro',
      '',
      '![示例](assets/red.png)',
      '',
      '![abs](/tmp/red.png)',
      '',
      '![file](file:///tmp/red.png)',
      '',
      '![enc](assets/my%20image.png)',
      '',
      '![raw](assets/my image.png)',
      '',
      '![angle](<assets/my image.png>)',
      '',
      '![titled](assets/red.png "title here")',
      '',
      'in line ![inline](assets/my image.png) end',
    ].join('\n')
    const idle = computeRefs(setupRefs(doc, 0))
    const imgs = idle.widgets.filter((w) => w.kind === 'image')
    expect(imgs).toHaveLength(8)

    const byAlt = new Map(
      imgs.map((w) => (w.kind === 'image' ? [w.data.alt, w.data] : (['', null] as const))),
    )
    expect(byAlt.get('示例')?.src).toEqual({ kind: 'local', path: '/docs/assets/red.png' })
    expect(byAlt.get('abs')?.src).toEqual({ kind: 'local', path: '/tmp/red.png' })
    expect(byAlt.get('file')?.src).toEqual({ kind: 'local', path: '/tmp/red.png' })
    expect(byAlt.get('enc')?.src).toEqual({ kind: 'local', path: '/docs/assets/my image.png' })
    expect(byAlt.get('raw')?.src).toEqual({ kind: 'local', path: '/docs/assets/my image.png' })
    expect(byAlt.get('raw')?.block).toBe(true)
    expect(byAlt.get('angle')?.src).toEqual({ kind: 'local', path: '/docs/assets/my image.png' })
    expect(byAlt.get('titled')?.src).toEqual({ kind: 'local', path: '/docs/assets/red.png' })
    expect(byAlt.get('inline')?.src).toEqual({ kind: 'local', path: '/docs/assets/my image.png' })
    expect(byAlt.get('inline')?.block).toBe(false)

    // Caret inside ![raw](assets/my image.png) reveals raw source.
    const rawPos = doc.indexOf('![raw]')
    const revealed = computeRefs(setupRefs(doc, rawPos + 10))
    expect(revealed.widgets.some((w) => w.kind === 'image' && w.from === rawPos)).toBe(false)
  })
})

describe('WikiLink hybrid decorations (ADR 0017 §2.1, Issue #177)', () => {
  function setupWiki(doc: string, cursor: number) {
    return EditorState.create({
      doc,
      selection: EditorSelection.single(cursor),
      extensions: [markdown({ extensions: sharedMarkdownExtensions })],
    })
  }

  it('hides brackets and target| prefix when unfocused, expands on cursor entry, and distinguishes resolved vs missing', () => {
    const doc = 'Read [[Note]], [[Note#Sec|Custom Alias]], and [[Missing]] here.'
    const sIdle = setupWiki(doc, 0)
    const idle = computeHybridDecorations(sIdle, [{ from: 0, to: doc.length }], {
      docPath: '/ws/doc.md',
      wikiLinkExists: (p) => p.target !== 'Missing',
    })

    // Visible marks for resolved (`Note`, `Custom Alias`) vs missing (`Missing`)
    const wikiMarks = idle.marks
      .filter((m) => m.class === 'wb-wikilink' || m.class === 'wb-wikilink-missing')
      .map((m) => [m.class, doc.slice(m.from, m.to)])
    expect(wikiMarks).toEqual([
      ['wb-wikilink', 'Note'],
      ['wb-wikilink', 'Custom Alias'],
      ['wb-wikilink-missing', 'Missing'],
    ])

    // Hidden delimiters include `[[`, `]]`, and `[[Note#Sec|`
    const hiddenTexts = idle.hidden.map((h) => doc.slice(h.from, h.to))
    expect(hiddenTexts).toContain('[[')
    expect(hiddenTexts).toContain('[[Note#Sec|')
    expect(hiddenTexts).toContain(']]')

    // Moving cursor inside `[[Note#Sec|Custom Alias]]` reveals full raw syntax
    const aliasPos = doc.indexOf('Custom Alias')
    const sActive = setupWiki(doc, aliasPos + 2)
    const active = computeHybridDecorations(sActive, [{ from: 0, to: doc.length }], {
      docPath: '/ws/doc.md',
      wikiLinkExists: (p) => p.target !== 'Missing',
    })
    const activeHidden = active.hidden.map((h) => doc.slice(h.from, h.to))
    expect(activeHidden).not.toContain('[[Note#Sec|')
    const activeMarks = active.marks
      .filter((m) => m.class === 'wb-wikilink')
      .map((m) => doc.slice(m.from, m.to))
    expect(activeMarks).toContain('[[Note#Sec|Custom Alias]]')
  })
})
