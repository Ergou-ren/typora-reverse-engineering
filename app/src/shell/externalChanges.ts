// External-change handling for open documents (ADR 0004 §2.5): watches
// each open card's file, classifies events through the fingerprint-based
// check, and either reloads (clean card), surfaces the notice bar (dirty
// card / deletion), or ignores our own writes. The decision itself is a
// pure function — unit-tested as a table.

export type DiskState = 'unchanged' | 'changed' | 'deleted'
export type ExternalAction =
  { kind: 'none' } | { kind: 'reload' } | { kind: 'notice'; notice: 'changed' | 'deleted' }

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
