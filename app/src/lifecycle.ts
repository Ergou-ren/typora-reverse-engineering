// Pure decision logic for close/quit protection — separated from IO so it
// can be unit-tested.

export type LeaveAction = 'leave' | 'abort' | 'save-then-leave'

/**
 * Given dirty state, the dialog choice, and (after a save attempt) the save
 * outcome, decides whether the window/app may leave.
 *
 * - clean document → leave without asking (choice irrelevant)
 * - save → attempt save; then leave iff it succeeded (dialog cancelled or
 *   write failed → abort)
 * - discard → leave
 * - cancel → abort
 */
export function decideLeave(
  dirty: boolean,
  choice: 'save' | 'discard' | 'cancel' | null,
  saveOutcome: boolean | null,
): LeaveAction {
  if (!dirty) return 'leave'
  if (choice === 'discard') return 'leave'
  if (choice === 'cancel' || choice === null) return 'abort'
  // choice === 'save'
  if (saveOutcome === null) return 'save-then-leave'
  return saveOutcome ? 'leave' : 'abort'
}
