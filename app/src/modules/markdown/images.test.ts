import { describe, it, expect } from 'vitest'
import { resolveImageSrc } from './images'

const DOC = '/Users/x/docs/note.md'

describe('resolveImageSrc', () => {
  it('resolves relative paths against the document directory', () => {
    expect(resolveImageSrc('assets/red.png', DOC)).toEqual({
      kind: 'local',
      path: '/Users/x/docs/assets/red.png',
    })
    expect(resolveImageSrc('./a.png', DOC)).toEqual({ kind: 'local', path: '/Users/x/docs/a.png' })
    expect(resolveImageSrc('../a.png', DOC)).toEqual({ kind: 'local', path: '/Users/x/a.png' })
  })
  it('passes through absolute POSIX paths', () => {
    expect(resolveImageSrc('/tmp/abs.png', DOC)).toEqual({ kind: 'local', path: '/tmp/abs.png' })
  })
  it('unwraps file:// URLs', () => {
    expect(resolveImageSrc('file:///tmp/abs.png', DOC)).toEqual({
      kind: 'local',
      path: '/tmp/abs.png',
    })
  })
  it('decodes percent-encoded paths', () => {
    expect(resolveImageSrc('my%20image.png', DOC)).toEqual({
      kind: 'local',
      path: '/Users/x/docs/my image.png',
    })
  })
  it('unwraps angle-bracketed destinations', () => {
    expect(resolveImageSrc('<assets/my image.png>', DOC)).toEqual({
      kind: 'local',
      path: '/Users/x/docs/assets/my image.png',
    })
  })
  it('resolves raw-space local paths (R10I-06) and encodes spaces in remote https URLs', () => {
    expect(resolveImageSrc('assets/my image.png', DOC)).toEqual({
      kind: 'local',
      path: '/Users/x/docs/assets/my image.png',
    })
    expect(resolveImageSrc('https://example.com/my image.png', DOC)).toEqual({
      kind: 'remote',
      url: 'https://example.com/my%20image.png',
    })
  })
  it('https is remote', () => {
    expect(resolveImageSrc('https://example.com/a.png', DOC)).toEqual({
      kind: 'remote',
      url: 'https://example.com/a.png',
    })
  })
  it('http is unresolved', () => {
    expect(resolveImageSrc('http://example.com/a.png', DOC).kind).toBe('unresolved')
  })
  it('relative with untitled document is unresolved', () => {
    expect(resolveImageSrc('a.png', null).kind).toBe('unresolved')
  })
})
