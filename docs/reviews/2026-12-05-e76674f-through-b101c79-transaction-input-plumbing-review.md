# Review: transaction bundle/input/plumbing scaffolding, phases 103–106

Reviewed commits: `e76674f` through `b101c79` (phases 103–106).
Review date: 2026-12-05.

## Scope

Covers atomic transaction bundle validation (`e76674f`), UTF-16/grapheme adapter audit (`7a26513`), input boundary controller skeleton (`db69446`), and explicit replacement transaction plumbing skeleton (`b101c79`).

Evidence inspected directly for phases 103–105:

- `evidence/atomic-transaction-bundle-matrix.md`
- `evidence/utf16-grapheme-adapter-matrix.md`
- `evidence/input-boundary-controller-matrix.md`

Phase 106 is reviewed from the completion hook and the matrix summary it reports; the local checkout had not yet been updated when this review was drafted.

## Overall verdict

The scaffolding remains disciplined and consistent with the frozen activation design. The most important property is still negative in a good sense: every layer validates future activation readiness without pretending to activate. Controller commit remains fail-closed `-115`, production execution remains ordinary-only, and unsupported/unsafe cases reject before any partial state can appear.

Activation remains no-go. This series reduces integration uncertainty, but real atomic execution, production rendering parity, real input execution, and real accessibility user evidence are still missing.

## Phase 103 — atomic transaction bundle validation (`e76674f`)

The bundle contract is sound. A valid bundle requires visual storage, attribution, exact caret mapping, accessibility equality, epoch increment, lease invalidation, geometry/accessibility invalidation, and a supported construct. Missing attribution, bad mapping, selection remap failure, and accessibility mismatch all reject the entire bundle with `partialCommit=false`.

The nested-list exclusion is correct: byte mappings may exist, but `constructs=0`, so it is unsupported rather than rendering evidence. Supported rows validate but are not executed, which is the correct skeleton posture.

Verdict: accepted. This is meaningful validation logic, not merely documentation.

## Phase 104 — UTF-16/grapheme adapter audit (`7a26513`)

This closes an important hole in the earlier byte-mapping work. The contract correctly treats canonical and visual offsets as UTF-8 byte insertion positions, AppKit indexes as UTF-16, and permits conversion only at user-perceived grapheme boundaries.

The strongest evidence is negative: combining-mark interiors, astral UTF-8 interiors, UTF-16 surrogate interiors, and CRLF cluster interiors all fail as `fail-grapheme-interior` instead of clamping. Hidden idle reverse visual-to-canonical remains ambiguous and fails `-117`.

Accessibility indexing evidence correctly notes that AppKit uses UTF-16 `NSRange`, but also correctly refuses to claim real assistive-technology evidence.

Verdict: accepted. This is necessary but not sufficient for production correctness; real layout and AT behavior still require verification.

## Phase 105 — input boundary controller skeleton (`db69446`)

The state machine is minimal and correct: `idle-ready`, `blocked-pending-composition`, `requires-typing-flush`, and `blocked-unsafe-selection`.

Important behavior:

- pending composition blocks validation unless explicitly canceled;
- the controller never auto-commits composition;
- finalized IME/paste input is ready;
- open typing coalescing must be broken;
- unsafe selection remap blocks validation;
- every row still has controller commit `-115`.

This matches the phase 99 contract and does not change production input behavior.

Verdict: accepted. It is a real runtime gate skeleton, but not yet integrated with actual epoch execution.

## Phase 106 — explicit replacement plumbing skeleton (`b101c79`)

The transaction object shape is the right next integration layer: operation flavor, provenance, replacement bytes, visual range, planner status, lease status, boundary state, validation result, and execution mode are explicit rather than implicit.

The critical safety properties are correct:

- paste flavor does not imply structural intent;
- unknown/untrusted input cannot silently become structural;
- stale leases fail closed;
- valid leases can reach only `structural-ready-unimplemented`;
- production execution remains ordinary-only;
- IME cancel creates no document transaction.

Verdict: provisionally accepted based on reported matrix. The key future review question will be whether these parallel objects are actually constructed from real input events rather than probe-only metadata.

## Cross-cutting concerns

1. `ordinary-external` execution is safe now, but the transition point must be carefully controlled. Once explicit transactions execute, fallback semantics become much harder.
2. `-115` is a useful fail-closed sentinel, but activation planning should not let unimplemented-commit paths accumulate indefinitely without a clear implementation milestone.
3. UTF-16/grapheme correctness is now contractually defined, but layout/hit-testing/accessibility behavior still needs real verification.
4. Accessibility remains the least automated evidence area and may require manual or AT-driven validation.

## Recommendation

Proceed with phase 107 rendering implementation preflight. Do not move to actual explicit transaction execution until rendering atomicity, input boundary integration, and accessibility verification plans are all concrete.
