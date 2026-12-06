import { describe, it, expect } from 'vitest'
import { decideExternalChange } from './externalChanges'

describe('external-change decision table', () => {
  it('unchanged ⇒ nothing (own writes land here)', () => {
    expect(decideExternalChange('unchanged', false).kind).toBe('none')
    expect(decideExternalChange('unchanged', true).kind).toBe('none')
  })
  it('changed + clean ⇒ reload in place', () => {
    expect(decideExternalChange('changed', false)).toEqual({ kind: 'reload' })
  })
  it('changed + dirty ⇒ notice with both buttons', () => {
    expect(decideExternalChange('changed', true)).toEqual({ kind: 'notice', notice: 'changed' })
  })
  it('deleted ⇒ notice regardless of dirty state', () => {
    expect(decideExternalChange('deleted', false)).toEqual({ kind: 'notice', notice: 'deleted' })
    expect(decideExternalChange('deleted', true)).toEqual({ kind: 'notice', notice: 'deleted' })
  })
})
