import { describe, it, expect } from 'vitest'
import { decideExternalChange, decideSaveConflict, inspectDiskChange } from './externalChanges'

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
    expect(decideSaveConflict('deleted', false, 'changed')).toBe('proceed')
  })

  it('unresolved external change on the same path requires overwrite confirmation', () => {
    expect(decideSaveConflict('changed', true, 'unchanged')).toBe('confirm-overwrite')
    expect(decideSaveConflict('changed', true, 'changed')).toBe('confirm-overwrite')
  })

  it('deleted state proceeds ONLY when live disk is still deleted and blocks when recreated', () => {
    expect(decideSaveConflict('deleted', true, 'deleted')).toBe('proceed')
    expect(decideSaveConflict('deleted', true, 'changed')).toBe('confirm-overwrite')
    expect(decideSaveConflict('deleted', true, 'unchanged')).toBe('confirm-overwrite')
  })

  it('keep-mine binds strictly to acknowledged fingerprint v1 and blocks newer v2', () => {
    // Matching fingerprint (still v1): proceeds without re-prompting.
    expect(
      decideSaveConflict('keep-mine', true, 'changed', {
        acknowledgedFingerprint: '10:sha-v1',
        liveFingerprint: '10:sha-v1',
      }),
    ).toBe('proceed')
    // Disk moved to v2 before watcher debounce fired: MUST confirm!
    expect(
      decideSaveConflict('keep-mine', true, 'changed', {
        acknowledgedFingerprint: '10:sha-v1',
        liveFingerprint: '12:sha-v2',
      }),
    ).toBe('confirm-overwrite')
    // No acknowledged fingerprint when live fingerprint exists: fail-safe confirm!
    expect(
      decideSaveConflict('keep-mine', true, 'changed', {
        acknowledgedFingerprint: null,
        liveFingerprint: '12:sha-v2',
      }),
    ).toBe('confirm-overwrite')
    // Legacy mock without fingerprint support still proceeds for keep-mine.
    expect(decideSaveConflict('keep-mine', true, 'changed')).toBe('proceed')
  })

  it('pre-watcher live disk change on the same path triggers overwrite confirmation', () => {
    expect(decideSaveConflict('none', true, 'unchanged')).toBe('proceed')
    expect(decideSaveConflict('none', true, 'deleted')).toBe('proceed')
    expect(decideSaveConflict('none', true, 'changed')).toBe('confirm-overwrite')
  })

  it('inspectDiskChange propagates disk check errors (fail-closed, never swallows to unchanged)', async () => {
    await expect(
      inspectDiskChange(
        {
          checkDiskChange: async () => 'unchanged',
          checkDiskChangeDetail: async () => {
            throw new Error('Permission denied (os error 13)')
          },
        },
        '/tmp/unreadable.md',
      ),
    ).rejects.toThrow('Permission denied')

    await expect(
      inspectDiskChange(
        {
          checkDiskChange: async () => {
            throw new Error('EACCES')
          },
        },
        '/tmp/unreadable.md',
      ),
    ).rejects.toThrow('EACCES')
  })
})
