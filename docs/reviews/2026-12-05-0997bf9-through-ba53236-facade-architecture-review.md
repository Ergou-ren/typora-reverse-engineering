# Review: facade route and architectural hardening, phases 149–151

Reviewed commits: `0997bf9` through `ba53236` (phases 149–151).
Review date: 2026-12-05.

Evidence inspected directly:

- `evidence/atomic-spike-architectural-decision.md`
- `evidence/controlled-transition-facade-ownership-matrix.md`
- `evidence/facade-architectural-hardening-matrix.md`

## Overall verdict

This sequence reaches the correct architectural conclusion: the current controlled harness cannot be retrofitted into exhaustive observer closure without a facade-first rewrite. Continuing to add wrappers or probe rows would create false confidence and risk turning an evidence harness into accidental production architecture.

Stopping the atomic-transition spike route in the current harness is correct.

## Phase 149 — architectural decision (`0997bf9`)

The route comparison is sound:

- facade-first can in principle provide exhaustive closure, but only if ownership is designed from the start;
- runtime guards can detect violations but cannot prove unknown paths impossible;
- stopping is a valid fallback if the facade route fails.

The decision to try a minimal facade slice was reasonable because it tested whether a bounded slice could reveal a viable ownership model without committing to production integration.

Verdict: accepted.

## Phase 150 — minimal facade slice (`b77158a`)

The implementation is honest about its boundary. It proves that a facade can own specific storage/attribution/selection operations, mediate reads, defer callback processing, queue notifications, and rollback exactly inside the probe contract.

It does not prove architectural atomicity because pre-existing direct paths remain. The report’s distinction between owned-operation success and exhaustive closure is exactly right.

Verdict: accepted as bounded scaffolding only.

## Phase 151 — hardening audit (`ba53236`)

The audit correctly concludes that exhaustive closure is impossible through incremental wrappers. The decisive blockers are not hypothetical: direct storage/layout/hit/custom accessibility paths, arbitrary delegates, layout callbacks, and direct notification posting are all architectural ownership problems.

The recommendation to stop the retrofit is correct. A facade-first rewrite of the spike harness would be expensive and, worse, could contaminate production design by accident.

Verdict: accepted.

## What remains valuable

The following evidence remains useful as bounded scaffolding:

- exact visual/attribution compare;
- mapping/selection/lease machine checks;
- rollback slices for storage/attribution/selection;
- mediation-gate prototype behavior;
- negative evidence about observer visibility and notification atomicity.

None of it establishes atomic transition semantics.

## Strategic recommendation

Move to facade-first native adapter architecture design. The long-term value is not proving this probe harness atomic; it is designing the real native adapter so that observer ownership, callbacks, notifications, input boundaries, and document lifecycle are mediated from the start.

That is the correct next phase because it aligns the spike lessons with the user’s target architecture: shared core plus platform-native adapter layers, without treating the current harness as production architecture.
