# Review: observer atomicity and mediation gate, phases 144–146

Reviewed commits: `bf36cf1` through `ffe0559` (phases 144–146).
Review date: 2026-12-05.

Evidence inspected directly:

- `evidence/begun-side-effect-atomicity-matrix.md`
- `evidence/observer-notification-atomicity-matrix.md`
- `evidence/versioned-mediation-gate-matrix.md`

## Overall verdict

This sequence is a good example of evidence-driven correction. Phase 144 showed rollback can work for storage/attribution/selection side effects. Phase 145 then correctly demonstrated that rollback alone is insufficient because external observers can see mixed state and posted notifications cannot be recalled. Phase 146 introduces a controlled-harness mediation gate that appears to close that specific observer/notification slice as a prototype.

The correct current state remains: controlled transition is not yet end-to-end proven atomic, conditional GO remains suspended, and production integration/activation remain no-go.

## Phase 144 — begun side-effect rollback (`bf36cf1`)

This phase materially improves failure evidence. Storage text mutation, attribution mutation, and selection mutation now really begin before failure injection rather than collapsing into non-mutation. Exact rollback covers attributed storage, text, projection span serialization, selection tuple, epoch, lease state, and zero notifications.

However, the phase is explicit that an unmediated direct read can observe projected text during mutation. Therefore the evidence category is rollback-complete, not never-visible or atomic externally visible transition.

Verdict: accepted for rollback evidence only.

## Phase 145 — observer/notification hard blocker (`a6c2b32`)

This is a crucial negative result. It demonstrates:

- accessibility reads can expose mixed state during begun mutation;
- storage callbacks fire synchronously and process mixed UTF-16 state immediately;
- a first notification can be posted before failure and cannot be rolled back;
- layout/hit/selection not showing a difference in one narrow row is not evidence of protection.

The conclusion is correct: conditional GO must remain suspended. The result does not invalidate phase 144; it shows that exact rollback of internal state is insufficient when observers can witness intermediate state.

Verdict: accepted; this is a valid hard blocker.

## Phase 146 — versioned mediation gate prototype (`ffe0559`)

The prototype addresses exactly the right dimensions:

- mediated reads return complete-before snapshots or fail closed;
- hit testing explicitly fails closed;
- callback firing remains but processing is version-deferred;
- notifications are queued during active transition and discarded on failure, preventing externally visible partial posts.

This is a meaningful controlled-harness prototype and may close the phase 145 blocker for that slice. It does not yet prove end-to-end transition atomicity because the gate has not been integrated into every controlled transition path and independently audited for bypass.

Verdict: accepted as a prototype only.

## Remaining requirements

Before conditional GO can even be reconsidered, the gate must:

1. be integrated end-to-end into controlled transition success/reject/failure/begun-mutation rows;
2. have a machine bypass inventory across external reads/callback paths;
3. prove no mixed state reaches observers during actual mutation;
4. prove queued notifications cannot become partially visible;
5. preserve exact rollback/span/mapping/selection evidence;
6. state explicitly that callback deferral is not suppression and controlled harness evidence is not production integration evidence.

## Recommendation

Proceed with phase 147 end-to-end integration and bypass audit. If the gate cannot cover all observer paths, the correct result is a hard blocker, not a weakened atomicity claim.
