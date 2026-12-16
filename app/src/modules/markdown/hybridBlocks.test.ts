import { describe, it, expect } from 'vitest'
import { EditorState, EditorSelection, Text, type SelectionRange } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { computeHybridDecorations, toggleTaskAt } from './hybrid'

function setup(doc: string, caret: number) {
  const selRanges: SelectionRange[] = [EditorSelection.cursor(caret)]
  return EditorState.create({
    doc,
    selection: EditorSelection.create(selRanges),
    extensions: [EditorState.allowMultipleSelections.of(true), markdown({ extensions: [GFM] })],
  })
}

function compute(state: EditorState, docPath: string | null = '/docs/note.md') {
  return computeHybridDecorations(state, [{ from: 0, to: state.doc.length }], { docPath })
}

function lineClasses(result: ReturnType<typeof compute>, pos: number): string[] {
  return result.lines.filter((l) => l.from === pos).map((l) => l.class)
}

describe('code blocks', () => {
  const doc = 'text\n\n```js\nline1\nline2\n```\n\nafter'
  //            01234 5 6789012 ...
  it('every line gets wb-codeblock, first/last classes on boundaries', () => {
    const fenceOpen = doc.indexOf('```js')
    const l1 = doc.indexOf('line1')
    const l2 = doc.indexOf('line2')
    const fenceClose = doc.indexOf('```\n\nafter')
    const result = compute(setup(doc, 0))
    expect(lineClasses(result, fenceOpen).join(' ')).toContain('wb-codeblock-first')
    expect(lineClasses(result, l1).join(' ')).toContain('wb-codeblock')
    expect(lineClasses(result, l2).join(' ')).toContain('wb-codeblock')
    expect(lineClasses(result, fenceClose).join(' ')).toContain('wb-codeblock-last')
    // closing fence line gets the thin-rule class (caret is off the fence lines)
    expect(lineClasses(result, fenceClose).join(' ')).toContain('wb-fence-close')
  })
  it('opening fence line becomes a header bar widget with the language', () => {
    const result = compute(setup(doc, 0))
    const fenceOpen = doc.indexOf('```js')
    const w = result.widgets.find((w) => w.kind === 'fenceHeader')
    expect(w).toBeDefined()
    expect(w?.from).toBe(fenceOpen)
    expect(w?.kind === 'fenceHeader' && w.data.lang).toBe('js')
    // closing fence line hidden as a thin rule
    const fenceClose = doc.indexOf('```\n\nafter')
    expect(result.hidden.some((h) => h.from === fenceClose)).toBe(true)
  })
  it('caret on the fence line keeps it raw (no header widget)', () => {
    const fenceOpen = doc.indexOf('```js')
    const result = compute(setup(doc, fenceOpen + 2))
    expect(result.widgets.some((w) => w.kind === 'fenceHeader')).toBe(false)
  })
  it('no inline hiding inside code blocks', () => {
    const d = '```\n**not bold**\n```'
    const result = compute(setup(d, 0))
    const contentLine = d.indexOf('**not bold**')
    expect(result.hidden.some((h) => h.from >= contentLine && h.from < contentLine + 12)).toBe(
      false,
    )
    expect(result.marks.filter((m) => m.class === 'wb-strong')).toHaveLength(0)
  })
  it('indented code gets line classes', () => {
    const d = 'para\n\n    indented\n    more'
    const result = compute(setup(d, 0))
    const codeStart = d.indexOf('    indented')
    expect(lineClasses(result, codeStart).join(' ')).toContain('wb-codeblock')
  })
  it('adjacent fenced code blocks (0 blank lines) keep wb-codeblock-last and wb-codeblock-first across caret states (Issue #114)', () => {
    const d = '```js\na\n```\n```py\nb\n```'
    const firstClose = d.indexOf('```\n```py')
    const secondOpen = d.indexOf('```py')
    const secondBody = d.indexOf('\nb\n') + 1

    // Caret off boundary lines: closing fence + opening fence both carry boundary classes
    const off = compute(setup(d, secondBody))
    expect(lineClasses(off, firstClose).join(' ')).toContain('wb-codeblock-last')
    expect(lineClasses(off, firstClose).join(' ')).toContain('wb-fence-close')
    expect(lineClasses(off, secondOpen).join(' ')).toContain('wb-codeblock-first')
    expect(
      off.widgets.some(
        (w) => w.kind === 'fenceHeader' && w.from === secondOpen && w.data.lang === 'py',
      ),
    ).toBe(true)

    // Caret on first closing fence: stays wb-codeblock-last adjacent to wb-codeblock-first
    const onFirstClose = compute(setup(d, firstClose + 1))
    expect(lineClasses(onFirstClose, firstClose).join(' ')).toContain('wb-codeblock-last')
    expect(lineClasses(onFirstClose, firstClose).join(' ')).not.toContain('wb-fence-close')
    expect(lineClasses(onFirstClose, secondOpen).join(' ')).toContain('wb-codeblock-first')

    // Caret on second opening fence: stays wb-codeblock-first adjacent to wb-codeblock-last
    const onSecondOpen = compute(setup(d, secondOpen + 1))
    expect(lineClasses(onSecondOpen, firstClose).join(' ')).toContain('wb-codeblock-last')
    expect(lineClasses(onSecondOpen, secondOpen).join(' ')).toContain('wb-codeblock-first')
    expect(
      onSecondOpen.widgets.some((w) => w.kind === 'fenceHeader' && w.from === secondOpen),
    ).toBe(false)
  })
})

describe('blockquotes', () => {
  const doc = '> quote line\n> more\n\nplain'
  it('quote lines get wb-quote, quote mark hidden when line untouched', () => {
    const result = compute(setup(doc, doc.length)) // caret on 'plain'
    expect(lineClasses(result, 0).join(' ')).toContain('wb-quote')
    expect(result.hidden.some((h) => h.from === 0 && h.to === 2)).toBe(true) // '> '
  })
  it('quote mark raw when line touched', () => {
    const result = compute(setup(doc, 3)) // caret inside first quote line
    expect(result.hidden.some((h) => h.from === 0)).toBe(false)
  })
  it('nested quote depth class', () => {
    const d = '> outer\n>> inner'
    const result = compute(setup(d, d.length + 20 > d.length ? 0 : 0))
    const innerLine = d.indexOf('>> inner')
    expect(lineClasses(result, innerLine).join(' ')).toContain('wb-quote-d2')
  })
})

describe('lists', () => {
  const doc = '- bullet\n1. ordered\n- [ ] open\n- [x] done'
  it('bullet becomes widget off-line, raw on-line', () => {
    const off = compute(setup(doc, doc.length))
    expect(off.widgets.some((w) => w.kind === 'bullet' && w.from === 0)).toBe(true)
    const on = compute(setup(doc, 2))
    expect(on.widgets.some((w) => w.kind === 'bullet' && w.from === 0)).toBe(false)
  })
  it('ordered marker not replaced, styled muted', () => {
    const result = compute(setup(doc, 0))
    const orderedPos = doc.indexOf('1.')
    expect(result.widgets.some((w) => w.from === orderedPos)).toBe(false)
    expect(result.marks.some((m) => m.class === 'wb-list-ordered' && m.from === orderedPos)).toBe(
      true,
    )
  })
  it('task markers become checkbox descriptors with correct state', () => {
    const result = compute(setup(doc, 0))
    const openPos = doc.indexOf('[ ]')
    const donePos = doc.indexOf('[x]')
    const open = result.widgets.find((w) => w.kind === 'checkbox' && w.from === openPos)
    const done = result.widgets.find((w) => w.kind === 'checkbox' && w.from === donePos)
    expect(open?.kind === 'checkbox' && open.data.checked).toBe(false)
    expect(done?.kind === 'checkbox' && done.data.checked).toBe(true)
  })
  it('task marker raw when line touched', () => {
    const openPos = doc.indexOf('[ ]')
    const result = compute(setup(doc, openPos + 1))
    expect(result.widgets.some((w) => w.kind === 'checkbox' && w.from === openPos)).toBe(false)
  })
})

describe('horizontal rules and setext', () => {
  it('hr hidden + line class off-line, raw on-line', () => {
    const doc = 'before\n\n---\n\nafter'
    const hrPos = doc.indexOf('---')
    const off = compute(setup(doc, 0))
    expect(off.hidden.some((h) => h.from <= hrPos && h.to >= hrPos + 3)).toBe(true)
    expect(lineClasses(off, hrPos).join(' ')).toContain('wb-hr')
    const on = compute(setup(doc, hrPos + 1))
    expect(on.hidden.some((h) => h.from <= hrPos && h.to >= hrPos + 3)).toBe(false)
  })
  it('setext heading text styled, underline muted', () => {
    const doc = 'title\n====='
    const result = compute(setup(doc, 0))
    expect(result.marks.some((m) => m.class === 'wb-h1' && m.from === 0 && m.to === 5)).toBe(true)
    const underline = doc.indexOf('=====')
    expect(
      result.marks.some((m) => m.class === 'wb-setext-underline' && m.from === underline),
    ).toBe(true)
    // setext underline must NOT become an hr
    expect(result.lines.filter((l) => l.class.includes('wb-hr'))).toHaveLength(0)
  })
})

describe('images', () => {
  const doc = 'text\n\n![alt](assets/red.png)\n\nmore'
  it('off-construct: image widget descriptor with resolved src', () => {
    const result = compute(setup(doc, doc.length))
    const img = result.widgets.find((w) => w.kind === 'image')
    expect(img).toBeDefined()
    if (img?.kind === 'image') {
      expect(img.data.alt).toBe('alt')
      expect(img.data.src).toEqual({ kind: 'local', path: '/docs/assets/red.png' })
      expect(img.data.block).toBe(true)
    }
  })
  it('caret inside (inclusive boundary) shows raw', () => {
    const imgFrom = doc.indexOf('![')
    const imgEnd = doc.indexOf(')') + 1
    for (const pos of [imgFrom, imgFrom + 3, imgEnd]) {
      const result = compute(setup(doc, pos))
      expect(result.widgets.some((w) => w.kind === 'image')).toBe(false)
    }
  })
  it('inline image is not block', () => {
    const d = 'a ![i](x.png) b'
    const result = compute(setup(d, d.length))
    const img = result.widgets.find((w) => w.kind === 'image')
    expect(img?.kind === 'image' && img.data.block).toBe(false)
  })
})

describe('tables', () => {
  it('table lines get wb-table-raw', () => {
    const doc = '| a | b |\n|---|---|\n| 1 | 2 |\n\nafter'
    const result = compute(setup(doc, doc.length))
    expect(lineClasses(result, 0).join(' ')).toContain('wb-table-raw')
  })
})

describe('toggleTaskAt', () => {
  it('unchecked [ ] toggles to x at pos+1', () => {
    const doc = Text.of(['- [ ] task'])
    const pos = 2
    expect(toggleTaskAt(doc, pos)).toEqual({ from: pos + 1, to: pos + 2, insert: 'x' })
  })
  it('[x] toggles to space', () => {
    const doc = Text.of(['- [x] task'])
    const pos = 2
    expect(toggleTaskAt(doc, pos)).toEqual({ from: pos + 1, to: pos + 2, insert: ' ' })
  })
  it('[X] toggles to space', () => {
    const doc = Text.of(['- [X] task'])
    const pos = 2
    expect(toggleTaskAt(doc, pos)).toEqual({ from: pos + 1, to: pos + 2, insert: ' ' })
  })
  it('non-marker returns null', () => {
    expect(toggleTaskAt(Text.of(['- [y] nope']), 2)).toBeNull()
    expect(toggleTaskAt(Text.of(['- [] nope']), 2)).toBeNull()
    expect(toggleTaskAt(Text.of(['plain text']), 0)).toBeNull()
    expect(toggleTaskAt(Text.of(['[ ']), 0)).toBeNull()
  })
})
