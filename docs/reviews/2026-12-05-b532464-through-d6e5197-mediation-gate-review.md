# Review: caller mediation and inventory gate, phases 125–130

Reviewed commits: `b532464` through `d6e5197` (phases 125–130).
Review date: 2026-12-05.

## Scope

Covers caller mediation boundary decision (`b532464`), mediation skeleton prototype (`6312f4e`), internal layout/hit bypass closure (`4b4e25d`), inventory completeness gate (`7b0b474`), semantic gate refinement (`361a75d`), and accessibility synchronous-read narrowing (`d6e5197`).

Evidence inspected directly for phases 125–128; phase 129–130 conclusions are based on the committed matrices summarized in the completion hooks.

## Overall verdict

This series is technically disciplined and moves the project from vague integration risk to measurable, per-path readiness. The most important progress is not merely that some rows were unblocked; it is that the project now has a machine-enforced inventory model separating harness readiness, production-disabled readiness, and activation readiness.

Production integration and activation remain no-go. The remaining blockers are real and correctly still blocking.

## Phase 125 — caller mediation boundary decision (`b532464`)

The family-level decision matrix is sound. It correctly distinguishes accessibility synchronous reads, layout/hit testing, callbacks, input/undo, document lifecycle, notifications, and display loop. The hard rule is correct: if bypass callers cannot be closed for a family, that family remains activation-blocking.

Verdict: accepted.

## Phase 126 — mediation skeleton prototype (`6312f4e`)

The skeleton demonstrates that provider-mediated accessibility/layout/hit reads can return coherent before/release snapshots without partial reads or misleading notifications. It also correctly exposes initial internal bypasses instead of hiding them.

Verdict: accepted as an intentionally incomplete prototype.

## Phase 127 — internal bypass closure (`4b4e25d`)

This is meaningful progress. Direct internal layout/hit bypasses are reduced to zero in the harness mediation path, while direct layout access remains only in privileged pre-transition capture. That is the right distinction: privileged capture before mutation is not a caller bypass.

External direct layout access, document lifecycle, display loop, real AT, and inventory completeness remain hard gaps.

Verdict: accepted.

## Phase 128 — inventory completeness gate (`7b0b474`)

The first machine gate is appropriately conservative: any unknown, unsafe, residual bypass, blocked-required, or partially mediated path blocks production-disabled execution. The resulting 18/18 BLOCK verdict is coarse but safe.

Verdict: accepted as a safe first version, with semantic narrowing clearly required.

## Phase 129 — semantic gate refinement (`361a75d`)

The layered verdict is a major improvement:

- `harnessReady=true`
- `productionDisabledReady=false`
- `activationReady=false`

Controlled input rows are no longer treated as automatic blockers, while uncontrolled or unproven production paths remain fail-closed. This makes the gate useful for prioritization instead of merely alarming.

Verdict: accepted. This is the correct readiness model.

## Phase 130 — accessibility synchronous-read narrowing (`d6e5197`)

The four API-controlled accessibility rows—value, selected range, line range, and custom actions—are now narrowed out of `productionDisabledBlocking` based on mediation evidence. The reported invariant is the right one: reads are complete-before, blocked, or complete-after, never partial or stale-mixed.

The remaining production-disabled blockers are now more precise: focus, storage/layout callbacks, document lifecycle, display loop, and notifications. Real AT remains activation-blocking and is not falsely counted as solved.

Verdict: accepted, with the caveat that this is API-controlled mediation evidence, not real assistive-technology evidence.

## Cross-cutting concerns

1. Internal harness closure does not eliminate external caller risk; the scoped gate must keep that distinction.
2. Callback deferral remains non-suppression. Future phases must not equate the two.
3. The inventory gate is becoming genuinely useful, but it must stay machine-generated and cannot drift into prose-only status.
4. Accessibility API mediation is necessary but insufficient for accessibility activation.

## Remaining blockers

- focus/first-responder interleaving;
- storage/layout callback processing under real transition timing;
- document open/save/revert/close lifecycle serialization;
- display loop interleaving;
- notification ordering/receipt;
- real AT/user evidence;
- production rendering parity;
- real input replacement transaction execution;
- rollback in a production-shaped or production-disabled environment.

## Recommendation

Proceed with phase 131 focus/storage/layout callback narrowing. Keep the layered gate strict: rows should leave `productionDisabledBlocking` only when machine evidence shows complete-before/blocked/complete-after behavior with no bypass inside the harness.
