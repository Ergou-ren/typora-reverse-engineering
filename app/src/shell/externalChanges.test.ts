import { describe, it, expect } from 'vitest'
import { decideExternalChange, decideSaveConflict } from './externalChanges'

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

describe('save conflict decision table (Issue #222)', () => {
  it('saving to a different path always proceeds without clobbering the conflicted original', () => {
    expect(decideSaveConflict('changed', false, 'changed')).toBe('proceed')
    expect(decideSaveConflict('none', false, 'changed')).toBe('proceed')
  })

  it('unresolved external change on the same path requires overwrite confirmation', () => {
    expect(decideSaveConflict('changed', true, 'unchanged')).toBe('confirm-overwrite')
    expect(decideSaveConflict('changed', true, 'changed')).toBe('confirm-overwrite')
  })

  it('explicit keep-mine and deleted-file recreation proceed on the same path', () => {
    expect(decideSaveConflict('keep-mine', true, 'changed')).toBe('proceed')
    expect(decideSaveConflict('deleted', true, 'deleted')).toBe('proceed')
  })

  it('pre-watcher live disk change on the same path triggers overwrite confirmation', () => {
    expect(decideSaveConflict('none', true, 'unchanged')).toBe('proceed')
    expect(decideSaveConflict('none', true, 'deleted')).toBe('proceed')
    expect(decideSaveConflict('none', true, 'changed')).toBe('confirm-overwrite')
  })
})
