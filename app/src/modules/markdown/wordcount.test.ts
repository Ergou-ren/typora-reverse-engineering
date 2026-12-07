import { describe, it, expect } from 'vitest'
import { countWordsInString, countWords, updateWordCount } from './wordcount'
import { ChangeSet, EditorState, Text, type ChangeSpec } from '@codemirror/state'

describe('countWordsInString', () => {
  it('counts ASCII words', () => {
    expect(countWordsInString('hello world foo')).toBe(3)
    expect(countWordsInString('  a  b  ')).toBe(2)
  })
  it('counts each CJK char as one word', () => {
    expect(countWordsInString('你好世界')).toBe(4)
  })
  it('mixed ASCII and CJK', () => {
    expect(countWordsInString('hello 世界 foo')).toBe(4)
    expect(countWordsInString('abc中def')).toBe(3)
  })
  it('empty input is zero', () => {
    expect(countWordsInString('')).toBe(0)
    expect(countWordsInString('   \n\t ')).toBe(0)
  })
})

describe('countWords over CM6 Text chunks', () => {
  it('matches countWordsInString on joined text including seams', () => {
    const base = 'hello world 你好 foo bar\n'.repeat(200)
    const doc = Text.of(base.split('\n'))
    expect(countWords(doc)).toBe(countWordsInString(base))
  })
})

function applyAndCheck(
  doc: Text,
  prevCount: number,
  spec: ChangeSpec,
): { doc: Text; count: number } {
  const changes = ChangeSet.of(spec, doc.length)
  const nextDoc = changes.apply(doc)
  const nextCount = updateWordCount(prevCount, doc, nextDoc, changes)
  const expected = countWords(nextDoc)
  expect(nextCount).toBe(expected)
  expect(nextCount).toBe(countWordsInString(nextDoc.toString()))
  return { doc: nextDoc, count: nextCount }
}

describe('updateWordCount incremental boundaries', () => {
  it('handles newline splits, joins, whole-line deletes, and cross-line replacements', () => {
    let doc = Text.of(['helloworld', 'foo bar', '你好世界'])
    let count = countWords(doc)
    expect(count).toBe(7)

    // Split a single ASCII word across a newline: 1 word -> 2 words
    ;({ doc, count } = applyAndCheck(doc, count, { from: 5, to: 5, insert: '\n' }))
    expect(count).toBe(8)

    // Join two lines by deleting newline: 2 words -> 1 word
    ;({ doc, count } = applyAndCheck(doc, count, { from: 5, to: 6, insert: '' }))
    expect(count).toBe(7)

    // Delete an entire line including its trailing newline (touches start of next line)
    const line2 = doc.line(2)
    ;({ doc, count } = applyAndCheck(doc, count, {
      from: line2.from,
      to: line2.to + 1,
      insert: '',
    }))
    expect(count).toBe(5)

    // Cross-line replacement with mixed CJK + English + blank lines
    ;({ doc, count } = applyAndCheck(doc, count, {
      from: 3,
      to: doc.length - 1,
      insert: ' alpha\n\n中文测试 beta\ngamma ',
    }))

    // Empty change set keeps previous count
    const empty = ChangeSet.empty(doc.length)
    expect(updateWordCount(count, doc, doc, empty)).toBe(count)
  })

  it('deduplicates multiple disjoint edits sharing old or new lines in one transaction', () => {
    // Two disjoint edits on the SAME line — naive per-range subtraction double-counts.
    let doc = Text.of(['foo bar baz'])
    let count = countWords(doc)
    expect(count).toBe(3)
    ;({ doc, count } = applyAndCheck(doc, count, [
      { from: 0, to: 3, insert: 'foo1 foo2' },
      { from: 8, to: 11, insert: 'baz1 baz2' },
    ]))
    expect(count).toBe(5)

    // Two disjoint newline deletions merging 3 lines into 1 line — overlaps on BOTH
    // old line 2 and new line 1.
    doc = Text.of(['aaa', 'bbb', 'ccc'])
    count = countWords(doc)
    expect(count).toBe(3)
    ;({ doc, count } = applyAndCheck(doc, count, [
      { from: 3, to: 4, insert: '' },
      { from: 7, to: 8, insert: '' },
    ]))
    expect(doc.toString()).toBe('aaabbbccc')
    expect(count).toBe(1)

    // Two disjoint edits where first deletes line 1 + \n (touching line 2) and
    // second edits line 2 in the same transaction.
    doc = Text.of(['aaa', 'bbb', 'ccc'])
    count = countWords(doc)
    ;({ doc, count } = applyAndCheck(doc, count, [
      { from: 0, to: 4, insert: '' },
      { from: 7, to: 7, insert: ' extra' },
    ]))
    expect(count).toBe(3)
  })

  it('handles select-all replace, empty doc transitions, and CJK Ext-B surrogate pairs', () => {
    let doc = Text.of(['one two', '三四 𠮷a'])
    let count = countWords(doc)

    // Select-all clear to empty
    ;({ doc, count } = applyAndCheck(doc, count, { from: 0, to: doc.length, insert: '' }))
    expect(count).toBe(0)

    // Insert into empty doc
    ;({ doc, count } = applyAndCheck(doc, count, { from: 0, to: 0, insert: '𠮷hello\n世界' }))
    expect(count).toBe(4)

    // Select-all replace with different text
    ;({ doc, count } = applyAndCheck(doc, count, {
      from: 0,
      to: doc.length,
      insert: 'fresh\n开始 end',
    }))
    expect(count).toBe(4)
  })

  it('matches full countWords on every step of 400 randomized single- and multi-range edits', () => {
    // Deterministic xorshift32 PRNG so failures are reproducible.
    let seed = 0x19c0ffee
    const nextInt = (max: number): number => {
      seed ^= seed << 13
      seed ^= seed >>> 17
      seed ^= seed << 5
      return (seed >>> 0) % max
    }

    const alphabet = [
      '',
      ' ',
      '\n',
      '\n\n',
      'a',
      'word',
      'foo bar',
      '中',
      '你好世界',
      'abc中def',
      'hello\nworld',
      '行一\n行二\n',
      '𠮷',
      '  \t  ',
      '# Heading\nBody 文本',
    ]

    let state = EditorState.create({
      doc: 'Initial 初始文档\nline two 第二行\n\nfoo bar baz\n结尾',
    })
    let incCount = countWords(state.doc)

    for (let step = 0; step < 400; step++) {
      const len = state.doc.length
      const roll = nextInt(100)
      let changes: ChangeSpec

      if (roll < 5) {
        // Select-all replace / clear
        changes = { from: 0, to: len, insert: alphabet[nextInt(alphabet.length)] }
      } else if (roll < 35 && len > 0) {
        // Multi-range transaction (2–4 disjoint sorted ranges, often sharing lines)
        const rangeCount = 2 + nextInt(3)
        const points: number[] = []
        for (let i = 0; i < rangeCount * 2; i++) {
          points.push(nextInt(len + 1))
        }
        points.sort((a, b) => a - b)
        const specs: { from: number; to: number; insert: string }[] = []
        for (let i = 0; i < points.length; i += 2) {
          const from = points[i]
          const to = points[i + 1]
          if (specs.length > 0 && from < specs[specs.length - 1].to) continue
          specs.push({ from, to, insert: alphabet[nextInt(alphabet.length)] })
        }
        changes = specs
      } else {
        // Single-range insert / delete / cross-line replace
        const a = nextInt(len + 1)
        const b = nextInt(len + 1)
        const from = Math.min(a, b)
        const to = Math.max(a, b)
        const insert = roll < 55 ? '' : alphabet[nextInt(alphabet.length)]
        changes = { from, to, insert }
      }

      const tr = state.update({ changes })
      incCount = updateWordCount(incCount, state.doc, tr.state.doc, tr.changes)
      state = tr.state

      const full = countWords(state.doc)
      if (incCount !== full) {
        throw new Error(
          `step ${step}: incremental=${incCount} !== full=${full}, doc=${JSON.stringify(state.doc.toString())}`,
        )
      }
      expect(incCount).toBe(full)
    }
  })
})
