// External-change handling for open documents (ADR 0004 §2.5): watches
// each open card's file, classifies events through the fingerprint-based
// check, and either reloads (clean card), surfaces the notice bar (dirty
// card / deletion), or ignores our own writes. The decision itself is a
// pure function — unit-tested as a table.

import type { Platform } from '../platform/types'

export type DiskState = 'unchanged' | 'changed' | 'deleted'
export interface DiskChangeResult {
  status: DiskState
  /** Content fingerprint (`"<size>:<sha256>"`) when supported by the platform
   * and the file exists; `null` when deleted or when using a legacy mock that
   * only implements `checkDiskChange`. */
  fingerprint: string | null
}
export type ExternalAction =
  { kind: 'none' } | { kind: 'reload' } | { kind: 'notice'; notice: 'changed' | 'deleted' }

/** Per-card external-change resolution state (Issue #222):
 * - `'none'`: no unresolved external change
 * - `'changed'`: disk file changed externally while card is dirty; direct save
 *   must ask for explicit overwrite confirmation before writing to the same path
 * - `'deleted'`: disk file was deleted externally; saving recreates it ONLY if
 *   a live disk check confirms the file is still absent
 * - `'keep-mine'`: user explicitly chose "Keep mine" for a specific external
 *   revision (`acknowledgedFingerprint`); saving to the same path proceeds ONLY
 *   if a live disk check confirms disk has not moved to a newer revision
 */
export type ExternalConflictState = 'none' | 'changed' | 'deleted' | 'keep-mine'
export type SaveConflictDecision = 'proceed' | 'confirm-overwrite'

export interface SaveConflictCheckOptions {
  /** Fingerprint of the external disk revision the user acknowledged via "Keep mine". */
  acknowledgedFingerprint?: string | null
  /** Live content fingerprint currently observed on disk during pre-save check. */
  liveFingerprint?: string | null
}

/** Queries the platform for the current disk state (and content fingerprint
 * when available). Never swallows errors — callers on save paths MUST fail
 * closed so unreadable files are never silently overwritten (Issue #222). */
export async function inspectDiskChange(
  platform: Pick<Platform, 'checkDiskChange' | 'checkDiskChangeDetail'>,
  path: string,
): Promise<DiskChangeResult> {
  if (typeof platform.checkDiskChangeDetail === 'function') {
    return platform.checkDiskChangeDetail(path)
  }
  if (typeof platform.checkDiskChange === 'function') {
    const status = await platform.checkDiskChange(path)
    return { status, fingerprint: null }
  }
  return { status: 'unchanged', fingerprint: null }
}

/** Decision table:
 * - unchanged ⇒ nothing (our own writes land here)
 * - changed + clean card ⇒ reload in place
 * - changed + dirty card ⇒ notice with Reload/Keep-mine buttons
 * - deleted (clean or dirty) ⇒ deleted notice — "saving will recreate it"
 */
export function decideExternalChange(disk: DiskState, cardDirty: boolean): ExternalAction {
  if (disk === 'unchanged') return { kind: 'none' }
  if (disk === 'deleted') return { kind: 'notice', notice: 'deleted' }
  if (!cardDirty) return { kind: 'reload' }
  return { kind: 'notice', notice: 'changed' }
}

/** Pure decision for whether writing to a target path requires explicit
 * overwrite confirmation due to an unresolved or newly arrived external disk
 * change (Issue #222):
 * - Saving to a different path (`!isSamePath`, e.g. Save As to a new file) ⇒ `'proceed'`
 * - Unresolved `'changed'` conflict on the same path ⇒ `'confirm-overwrite'`
 * - `'deleted'` on the same path:
 *     - live disk still `'deleted'` ⇒ `'proceed'` (recreate missing file)
 *     - file reappeared on disk (`liveDisk !== 'deleted'`) ⇒ `'confirm-overwrite'`
 * - `'keep-mine'` on the same path:
 *     - live disk `'unchanged'` or `'deleted'` ⇒ `'proceed'`
 *     - live disk `'changed'` with live fingerprint:
 *         - matches `acknowledgedFingerprint` (still v1) ⇒ `'proceed'`
 *         - differs or no acknowledged fingerprint (moved to v2) ⇒ `'confirm-overwrite'`
 *     - live disk `'changed'` without fingerprint support (legacy mock) ⇒ `'proceed'`
 * - `'none'` on the same path:
 *     - live disk `'changed'` (pre-watcher race) ⇒ `'confirm-overwrite'`
 *     - otherwise ⇒ `'proceed'`
 */
export function decideSaveConflict(
  conflict: ExternalConflictState,
  isSamePath: boolean,
  liveDisk: DiskState = 'unchanged',
  opts: SaveConflictCheckOptions = {},
): SaveConflictDecision {
  if (!isSamePath) return 'proceed'
  if (conflict === 'changed') return 'confirm-overwrite'
  if (conflict === 'deleted') {
    return liveDisk === 'deleted' ? 'proceed' : 'confirm-overwrite'
  }
  if (conflict === 'keep-mine') {
    if (liveDisk === 'unchanged' || liveDisk === 'deleted') return 'proceed'
    const { acknowledgedFingerprint = null, liveFingerprint = null } = opts
    if (liveFingerprint !== null) {
      return acknowledgedFingerprint !== null && acknowledgedFingerprint === liveFingerprint
        ? 'proceed'
        : 'confirm-overwrite'
    }
    return 'proceed'
  }
  return liveDisk === 'changed' ? 'confirm-overwrite' : 'proceed'
}
