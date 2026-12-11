import { describe, it, expect } from 'vitest'
import { normalizeFootnoteId, footnoteRefId, footnoteDefId } from './footnoteInfo'

describe('normalizeFootnoteId', () => {
  it('lowercases the id', () => {
    expect(normalizeFootnoteId('Note')).toBe('note')
  })
  it('trims whitespace', () => {
    expect(normalizeFootnoteId('  abc  ')).toBe('abc')
  })
})

describe('footnoteRefId', () => {
  it('extracts id from [^id]', () => {
    expect(footnoteRefId('[^note]')).toBe('note')
  })
  it('accepts digits and hyphens and underscores', () => {
    expect(footnoteRefId('[^my-ref_1]')).toBe('my-ref_1')
  })
  it('returns null for non-ref text', () => {
    expect(footnoteRefId('[normal]')).toBeNull()
  })
  it('returns null for empty id', () => {
    expect(footnoteRefId('[^]')).toBeNull()
  })
  it('returns null for id with spaces', () => {
    expect(footnoteRefId('[^two words]')).toBeNull()
  })
  it('is case-preserving (caller normalizes)', () => {
    expect(footnoteRefId('[^Note]')).toBe('Note')
  })
})

describe('footnoteDefId', () => {
  it('extracts id from [^id]:', () => {
    expect(footnoteDefId('[^1]:')).toBe('1')
  })
  it('accepts leading spaces (up to 3)', () => {
    expect(footnoteDefId('   [^abc]:')).toBe('abc')
  })
  it('returns null when no caret', () => {
    expect(footnoteDefId('[1]:')).toBeNull()
  })
  it('returns null for empty id', () => {
    expect(footnoteDefId('[^]:')).toBeNull()
  })
  it('extracts from full first-line text', () => {
    expect(footnoteDefId('[^ref]: some content here')).toBe('ref')
  })
})
