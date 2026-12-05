# Review: end-to-end mediation gate and observer-path completeness, phases 147–148

Reviewed commits: `92a3954` through `07fab19` (phases 147–148).
Review date: 2026-12-05.

Evidence inspected directly:

- `evidence/end-to-end-mediation-gate-audit-matrix.md`
- `evidence/observer-path-completeness-matrix.md`

## Overall verdict

Phase 147 made real progress by moving the mediation gate from an isolated prototype into controlled transition rows. Phase 148 then correctly invalidated any stronger interpretation: the gate closes only its owned paths, while many observer paths remain bypass-capable or unowned.

The correct conclusion is a hard architectural blocker. Conditional GO must remain suspended and must not be restored on the current harness architecture.

## Phase 147 — end-to-end integration (`92a3954`)

Accepted evidence:

- mediated accessibility/selection/line reads return complete-before snapshots;
- hit testing fails closed while the gate is active;
- controlled storage-callback processing is deferred in the probe delegate path;
- notifications are queued behind the gate, flushed after success commit, and discarded on failure.

Important limitation: several closures are only “in harness probe” or “for controlled probe delegate.” Atomicity is an architectural property; successful observations on selected paths cannot prove that other paths cannot bypass the gate.

Verdict: partial mitigation only.

## Phase 148 — observer-path completeness (`07fab19`)

This is the correct architectural audit. It confirms that these families remain bypass-capable/unowned:

- direct internal storage/layout access;
- direct hit testing;
- accessibility custom reads/actions;
- layout callbacks;
- non-gate delegate processing;
- notification posting outside the wrapper.

The runtime probe is valuable because it detects active-transition violations instead of treating absence of observed differences as evidence.

Verdict: accepted; hard architectural blocker is the correct classification.

## Architectural implication

The current harness is not organized around a single mediated facade. Therefore it cannot prove exhaustive observer closure. Adding more row-level matrices on this architecture would produce repeated partial evidence without resolving the architectural defect.

## Decision criteria for the next step

Any continuation must choose explicitly between:

1. refactoring the controlled harness so all observer access passes through a single mediated facade;
2. adding runtime guards plus complete ownership inventory, if that can realistically cover all direct/internal paths;
3. stopping the atomic-transition spike route and moving to independent architecture/evidence work.

The decision must not lower the atomicity standard. If exhaustive observer closure cannot be machine-proven, the result remains a hard blocker.

## Recommendation

Proceed with phase 149 architectural decision. Do not implement further transition evidence gathering until the harness ownership model is resolved.
