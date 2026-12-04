# Review: production integration gate and shaped harness, phases 118–124

Reviewed commits: `53690c1` through `02f2e66` (phases 118–124).
Review date: 2026-12-05.

## Scope

Covers notification feasibility (`53690c1`), production integration gate freeze (`f7b7b29`), production path inventory (`db2667a`), focus/layout/lifecycle probes (`4bf26df`), production-shaped harness decision (`0cb2b8e`), harness baseline (`32a0911`), and controlled-input baseline (`02f2e66`).

Evidence inspected directly for phases 119, 120, 123, and 124:

- `evidence/production-integration-gate-checklist.md`
- `evidence/production-path-inventory-matrix.md`
- `evidence/production-shaped-baseline-matrix.md`
- `evidence/controlled-input-baseline-matrix.md`

## Overall verdict

This series appropriately shifts the project from isolated feasibility toward a realistic account of production integration risk. It does not overclaim: controlled harness evidence is consistently labeled as controlled-only, and production activation remains no-go.

The central architectural conclusion is now clear: before any production-disabled execution, every real caller path must be mediated, blocked, versioned, or explicitly documented unsafe. The inventory and harness work are therefore moving in the right direction.

## Phase 118 — accessibility/caret notification feasibility (`53690c1`)

The isolated evidence shows notification posting can be ordered after successful commit and suppressed on reject/failure. That is useful. The key limitation remains decisive: observable posting is not evidence that a real assistive-technology client received or correctly interpreted the notification.

The hit-testing conclusion is narrower but reasonable for the harness: hit testing derives from synchronous layout, so custom invalidation may suffice internally. This does not settle production behavior under real display/focus/input interleaving.

Verdict: accepted as feasibility evidence only.

## Phase 119 — production integration gate freeze (`f7b7b29`)

The gate checklist is strong and appropriately conservative. It correctly identifies production dimensions missing from the isolated spike: visible surface lifecycle, focus/selection, input clients, undo manager, external accessibility clients, layout/display loop, and document lifecycle.

The mediated/blocked/versioned/documented-unsafe taxonomy is the right integration invariant. In particular, no unclassified path may exist before production-disabled execution. This prevents silent partial activation.

Verdict: accepted. This should remain a hard gate.

## Phase 120 — production path inventory (`db2667a`)

The 18-path inventory is the most valuable artifact in this series. It makes the current unsafe surface explicit:

- synchronous accessibility reads are documented unsafe because they can expose partial storage or mixed selection/line state;
- caret geometry and hit testing are documented unsafe because they can derive from mixed layout/storage versions;
- undo/redo selection restoration is unsafe without boundary-aware canonical remapping;
- input paths must be blocked or finalized before transition;
- callbacks can be version-deferred but not suppressed.

The inventory also correctly distinguishes unknowns requiring probes rather than pretending they are solved.

Verdict: accepted. This inventory should be maintained as implementation progresses; stale inventory would become a risk itself.

## Phase 121 — focus/layout/document lifecycle probes (`4bf26df`)

The probes narrow some unknowns but correctly do not eliminate them. Controlled focus remains stable, yet real user focus churn is unproven. Layout reads reflect current storage and therefore cannot safely be deferred; they require precommit snapshots or blocking. Document revision/epoch stability in a no-edit probe is useful but does not cover real close/revert/menu flows.

Verdict: accepted as minimum-probe evidence. The unresolved items remain activation blockers.

## Phase 122 — production-shaped harness decision (`0cb2b8e`)

The conditional GO is justified because the harness is not production integration: DEBUG-only, independent document/window, no release path, no production call sites, controlled/synthetic input, and rollback by teardown/revert.

The success criteria are also correctly bounded. Coherent before/after assertions may be used, but partial/mixed states must fail. The harness must not claim real AT receipt, real user input timing, or production activation readiness.

Verdict: accepted.

## Phase 123 — production-shaped harness baseline (`32a0911`)

Evidence inspected directly. The harness creates and closes an independent real-window document/surface, runs the display/layout loop, controls first responder state, observes clean input/undo state, reads accessibility APIs, and verifies stable revision/epoch/token with no transition. Production state remains unchanged and production call sites remain zero.

This is a good baseline because it proves the measurement environment exists before any transition is attempted.

Verdict: accepted.

## Phase 124 — controlled-input baseline (`02f2e66`)

Evidence inspected directly. The controlled matrix is useful:

- typing exposes coalescing and verifies a boundary break to `idle-ready`;
- paste canonical result and metadata are observable without implying structural intent;
- IME pending composition can be blocked/canceled without auto-commit, and committed input finalizes normally;
- undo/redo restore canonical state;
- no projection transition occurs and epoch remains unchanged.

The evidence is explicitly controlled-harness-only. That framing is correct: real user timing, real IME clients, bypass callers, and AT behavior remain outside the evidence boundary.

Verdict: accepted.

## Cross-cutting assessment

The project now has a credible evidence ladder:

1. shadow simulation;
2. isolated real mutation;
3. production-shaped but controlled real-window harness;
4. future production-disabled integration;
5. eventual activation gate.

This is a sound progression. The main risk is skipping from step 3 to production behavior before all caller paths are mediated or blocked.

## Remaining blockers

- caller mediation strategy for synchronous accessibility/layout/caret/hit-testing reads;
- real user input timing and real IME client behavior;
- bypass callers that ignore provider-mediated snapshots;
- real AT/user invocation and notification receipt;
- production rendering parity;
- explicit replacement transaction execution;
- document lifecycle/focus churn under real use;
- rollback evidence in a production-shaped environment.

## Recommendation

Proceed with phase 126 caller-mediation skeleton prototype. Treat the inventory as a hard completeness gate: any unknown or documented-unsafe production path blocks production-disabled execution unless explicitly excluded and fail-closed.
