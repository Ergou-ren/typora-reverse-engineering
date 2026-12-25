// External-change handling for open documents (ADR 0004 §2.5): watches
// each open card's file, classifies events through the fingerprint-based
// check, and either reloads (clean card), surfaces the notice bar (dirty
// card / deletion), or ignores our own writes. The decision itself is a
// pure function — unit-tested as a table.

export type DiskState = 'unchanged' | 'changed' | 'deleted'
export type ExternalAction =
  { kind: 'none' } | { kind: 'reload' } | { kind: 'notice'; notice: 'changed' | 'deleted' }

/** Per-card external-change resolution state (Issue #222):
 * - `'none'`: no unresolved external change
 * - `'changed'`: disk file changed externally while card is dirty; direct save
 *   must ask for explicit overwrite confirmation before writing to the same path
 * - `'deleted'`: disk file was deleted externally; saving recreates it without
 *   an overwrite prompt
 * - `'keep-mine'`: user explicitly chose "Keep mine" for the last external
 *   change; saving to the same path proceeds unless a newer external edit arrives
 */
export type ExternalConflictState = 'none' | 'changed' | 'deleted' | 'keep-mine'
export type SaveConflictDecision = 'proceed' | 'confirm-overwrite'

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
 * overwrite confirmation due to an unresolved external disk change:
 * - Saving to a different path (`!isSamePath`, e.g. Save As to a new file) ⇒ `'proceed'`
 * - Unresolved `'changed'` conflict on the same path ⇒ `'confirm-overwrite'`
 * - `'keep-mine'` (explicit user choice) or `'deleted'` (recreate) ⇒ `'proceed'`
 * - `'none'` with `liveDisk === 'changed'` (pre-watcher race) ⇒ `'confirm-overwrite'`
 */
export function decideSaveConflict(
  conflict: ExternalConflictState,
  isSamePath: boolean,
  liveDisk: DiskState = 'unchanged',
): SaveConflictDecision {
  if (!isSamePath) return 'proceed'
  if (conflict === 'changed') return 'confirm-overwrite'
  if (conflict === 'keep-mine' || conflict === 'deleted') return 'proceed'
  return liveDisk === 'changed' ? 'confirm-overwrite' : 'proceed'
}
