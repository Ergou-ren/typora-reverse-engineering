# Review: facade-first native adapter and fixture facade contract, phases 152–154

Reviewed commits: `0fb304e` through `55eda38` (phases 152–154).
Review date: 2026-12-05.

Evidence inspected directly:

- `docs/facade-first-native-adapter-architecture.md`
- `evidence/native-transition-facade-skeleton-matrix.md`
- `evidence/native-transition-facade-contract-matrix.md`

## Overall verdict

The pivot is correct and productive. Instead of continuing to retrofit the old harness, phases 152–154 establish a facade-first ownership architecture and validate its semantics in a fixture-only state machine.

This is still pre-platform evidence: no real TextKit integration, no platform observer closure, no production readiness, and no restoration of conditional GO.

## Phase 152 — architecture freeze (`0fb304e`)

The ownership split is sound: Rust core owns epochs/mapping/leases, while the adapter facade owns storage/attribution/selection transactions and mediated reads, callback processing, notifications, input coordination, and lifecycle serialization.

The most important architectural rule is correct: unknown/unowned paths are violations, not neutral evidence. This directly addresses the failure mode of the old harness.

Verdict: accepted.

## Phase 153 — fixture skeleton (`d629ae1`)

The fixture validates basic ownership semantics without pretending to integrate with TextKit:

- active reads return complete-before or fail closed;
- commit publishes complete-after with epoch increment;
- notifications flush only after commit;
- abort discards staged mutation and queued notification;
- violations are explicit enum cases.

Verdict: accepted as fixture-only ownership evidence.

## Phase 154 — contract expansion (`55eda38`)

The contract matrix is stronger because it records expected/actual result strings, state, exact violation enum names, epoch/lease/notification outcomes rather than booleans alone. It now covers lifecycle serialization, pending IME boundaries, stale leases, and illegal transitions.

Verdict: accepted as fixture-only contract evidence.

## Remaining gap

The central unresolved problem is mapping this ownership model onto AppKit/TextKit without repeating the wrapper/retrofit mistake. Platform callbacks and direct framework paths cannot be controlled merely by adding a wrapper around probe entry points.

## Recommendation

Proceed with phase 155 interface mapping review. The key question should be which AppKit objects must be replaced or owned facade-first, not which existing harness methods can be wrapped. Any AppKit path that cannot be owned or fail-closed must remain an explicit architectural blocker.
