import { describe, it, expect } from 'vitest'
import { countWordsInString, countWords } from './wordcount'
import { Text } from '@codemirror/state'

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
