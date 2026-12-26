import { Text } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { toggleInlineMark, type MarkSelectionRange } from './inlineMarks'

function range(from: number, to: number): MarkSelectionRange {
  return { from, to, anchor: from, head: to }
}

function reversed(from: number, to: number): MarkSelectionRange {
  return { from, to, anchor: to, head: from }
}

function caret(pos: number): MarkSelectionRange {
  return { from: pos, to: pos, anchor: pos, head: pos }
}

function toggle(doc: string, ranges: MarkSelectionRange[], delim: string) {
  const text = Text.of([doc])
  const result = toggleInlineMark(text, ranges, delim)
  if (!result) return null
  return {
    doc: result.changes.apply(text).toString(),
    ranges: result.selection.ranges.map((r) => [r.anchor, r.head]),
  }
}

describe('toggleInlineMark — highlight (==)', () => {
  it('wraps the selection and keeps it selected', () => {
    expect(toggle('hello world', [range(0, 5)], '==')).toEqual({
      doc: '==hello== world',
      ranges: [[2, 7]],
    })
  })

  it('inserts an empty pair and parks the caret inside', () => {
    expect(toggle('ab', [caret(1)], '==')).toEqual({ doc: 'a====b', ranges: [[3, 3]] })
  })

  it('removes the pair outside the selection', () => {
    expect(toggle('==hello==', [range(2, 7)], '==')).toEqual({ doc: 'hello', ranges: [[0, 5]] })
  })

  it('removes the pair inside the selection', () => {
    expect(toggle('==hello==', [range(0, 9)], '==')).toEqual({ doc: 'hello', ranges: [[0, 5]] })
  })

  it('keeps a reversed selection reversed', () => {
    expect(toggle('==hello==', [reversed(2, 7)], '==')).toEqual({ doc: 'hello', ranges: [[5, 0]] })
  })

  it('handles several ranges at once', () => {
    expect(toggle('ab cd', [range(0, 2), range(3, 5)], '==')).toEqual({
      doc: '==ab== ==cd==',
      ranges: [
        [2, 4],
        [9, 11],
      ],
    })
  })

  it('leaves a longer run alone', () => {
    expect(toggle('===text===', [range(3, 7)], '==')).toBeNull()
    expect(toggle('==', [range(0, 2)], '==')).toBeNull()
  })

  it('refuses overlapping edits instead of guessing', () => {
    expect(toggle('==ab==', [range(0, 6), range(2, 4)], '==')).toBeNull()
  })
})

describe('toggleInlineMark — superscript (^) and subscript (~)', () => {
  it('wraps and unwraps a superscript', () => {
    expect(toggle('X2', [range(1, 2)], '^')).toEqual({ doc: 'X^2^', ranges: [[2, 3]] })
    expect(toggle('X^2^', [range(2, 3)], '^')).toEqual({ doc: 'X2', ranges: [[1, 2]] })
  })

  it('wraps and unwraps a subscript', () => {
    expect(toggle('H2O', [range(1, 2)], '~')).toEqual({ doc: 'H~2~O', ranges: [[2, 3]] })
    expect(toggle('H~2~O', [range(2, 3)], '~')).toEqual({ doc: 'H2O', ranges: [[1, 2]] })
  })

  it('never touches strikethrough', () => {
    expect(toggle('~~text~~', [range(2, 6)], '~')).toBeNull()
    expect(toggle('~~text~~', [range(0, 8)], '~')).toBeNull()
  })

  it('toggles a subscript next to strikethrough', () => {
    expect(toggle('~~a~~ ~b~', [range(7, 8)], '~')).toEqual({ doc: '~~a~~ b', ranges: [[6, 7]] })
  })
})

describe('emphasis pairs', () => {
  it.each([
    ['**正文**', 2, 4, '*', '***正文***'],
    ['*正文*', 1, 3, '**', '***正文***'],
    ['***正文***', 3, 5, '**', '*正文*'],
    ['***正文***', 3, 5, '*', '**正文**'],
    ['***正文***', 0, 8, '*', '**正文**'],
    ['***正文***', 0, 8, '**', '*正文*'],
    ['**外 *里* 外**', 5, 6, '*', '**外 里 外**'],
    ['**甲** 与 **乙**', 0, 13, '*', '***甲** 与 **乙***'],
  ] as const)(
    'keeps independent marks in %s from %i to %i when toggling %s',
    (text, from, to, mark, expected) => {
      expect(toggle(text, [range(from, to)], mark)?.doc).toBe(expected)
    },
  )
  it('toggles both layers without losing the reversed range', () => {
    expect(toggle('***正文***', [reversed(3, 5)], '**')).toEqual({
      doc: '*正文*',
      ranges: [[3, 1]],
    })
    expect(toggle('**正文**', [range(2, 4)], '**')).toEqual({ doc: '正文', ranges: [[0, 2]] })
  })
})
