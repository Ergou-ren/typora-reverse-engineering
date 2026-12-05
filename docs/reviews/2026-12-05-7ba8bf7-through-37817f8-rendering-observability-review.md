# Review: rendering implementation preflight and observability, phases 107–109

Reviewed commits: `7ba8bf7` through `37817f8` (phases 107–109).
Review date: 2026-12-05.

## Scope

Covers production rendering implementation preflight (`7ba8bf7`), observability hook instrumentation (`e28c40b`), and projection observability tokens (`37817f8`).

## Overall verdict

This series correctly attacks the highest-risk activation problem: preventing observers from seeing partially switched rendering state. It does not solve activation, but it makes the missing machinery measurable.

Activation remains no-go. The repository still lacks real cross-model commit execution, observer suppression integrated with AppKit, transaction-scoped accessibility evidence, and production rendering parity.

## Phase 107 — rendering implementation preflight (`7ba8bf7`)

The preflight reaches the right architectural conclusion: naive activation would create a dangerous partial state where new visual text coexists with old canonical/visual mapping, geometry, hit-testing, or accessibility data. Renderer-only patching is not viable.

The identified atomic ordering is sound: prepare bundle and input boundary, cancel/flush input, remap selection, replace storage/attribution in one transaction, switch mapping/epoch, invalidate geometry/hit-testing/layout/accessibility, then expose observers.

The evidence that caret geometry and hit-testing hooks were missing is more important than the positive rendering rows. It explains why previous shadow equality evidence could not be treated as production readiness.

Verdict: accepted as preflight. No production behavior change is apparent.

## Phase 108 — observability hook instrumentation (`e28c40b`)

The event order is now machine-visible:

`storage-begin > storage-complete > attribution > visual > caret > hit > a11y-invalidate > selection > layout-request > layout`

This is valuable instrumentation. In particular, initial render now has explicit hook evidence rather than requiring reviewers to infer behavior from missing damage events. The fact that expanded caret rows can produce two complete sequences is also useful because it exposes reset-render versus caret-triggered render behavior.

The implementation correctly does not claim that observability equals atomicity. The stated gaps—epoch callbacks, observer suppression, version tokens, accessibility post-commit validation, and real AT evidence—are real activation blockers.

Verdict: accepted as no-behavior-change instrumentation.

## Phase 109 — projection observability tokens (`37817f8`)

The token contract `model;epoch;rev;render` is the right minimal coherence token for this stage. The evidence that all hooks in one render sequence share a token is useful; so is the distinction between document revision/render generation changes and projection epoch changes.

Rejected explicit-shadow commit leaves the token unchanged, which confirms fail-closed behavior at the observability layer. This prevents a false impression that validation or attempted commit partially switched the model.

Verdict: accepted. Tokens are necessary infrastructure, but still only metadata. They do not suppress real observers or execute an atomic commit.

## Cross-cutting concerns

1. Event observability is necessary but insufficient: real AppKit observers may not be suppressible in the same way as probe observers.
2. Render generation numbers are process-local evidence and must not become a persistence or compatibility contract.
3. Accessibility coherence cannot be proven only by internal storage inheritance; post-commit validation and real AT invocation remain required.
4. The project is approaching the point where further scaffolding has diminishing returns unless it is followed by a carefully gated real atomic execution prototype.

## Remaining activation blockers

- real cross-model atomic projection commit;
- observer suppression or equivalent ordering guarantees in the real AppKit surface;
- production rendering parity for the frozen slice;
- real input transaction execution;
- accessibility post-commit and user/AT evidence;
- rollback transaction validation;
- mixed/tree exclusions enforcement.

## Recommendation

Proceed with phase 110 observer suppression/version comparison dry-run. After that, prefer implementing a still-disabled but real atomic execution path over adding more abstract audits.
