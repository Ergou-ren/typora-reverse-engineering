# Review: TextKit interface mapping and adapter object skeletons, phases 155–156

Reviewed commits: `8a72838` through `5de41e0` (phases 155–156).
Review date: 2026-12-05.

Evidence inspected directly:

- `docs/textkit-facade-interface-mapping.md`
- `evidence/fixture-adapter-object-model-matrix.md`

## Overall verdict

These phases make the right architectural distinction between entries that can be mediated and entries that must be replaced facade-first. The fixture-only object skeletons are coherent as ownership contracts, but they are still pre-platform models and prove nothing about AppKit behavior yet.

## Phase 155 — interface mapping (`8a72838`)

The mapping is technically sound:

- direct storage mutation is forbidden and must sit behind `NativeTextStorageAdapter`;
- layout/hit reads move behind `VersionedLayoutReadModel`;
- custom accessibility actions become versioned input intents;
- input/IME composition is coordinated rather than wrapped superficially;
- notifications belong to a commit publisher;
- callbacks may fire but processing is deferred by a gate.

The key correct decision is that storage mutation, hit testing, custom accessibility actions, input composition, and notification publication cannot be mere wrappers. This avoids repeating the old harness retrofit failure.

Verdict: accepted as design freeze.

## Phase 156 — object skeletons (`5de41e0`)

The object skeletons cover the necessary ownership categories:

- `NativeTextStorageAdapter`;
- `VersionedLayoutReadModel`;
- `AccessibilityMediator`;
- `InputCoordinator`;
- `CommitNotificationPublisher`;
- `DocumentLifecycleCoordinator`;
- `CallbackGate`.

Cross-owner direct mutation/layout/notification paths are explicit violations rather than neutral observations. That is the right contract posture.

Verdict: accepted as fixture-only object-model evidence.

## Remaining risks

The model is still abstract. It does not yet answer how real AppKit objects can be prevented from exposing mixed state, nor whether all platform entry points can actually be owned. Disposable TextKit fixture integration must therefore remain behind an independent observer-closure audit.

## Recommendation

Proceed with phase 157 cross-object fixture interaction tests. The tests should focus on adverse interleavings—callbacks firing during active transactions, lifecycle operations racing transitions, IME crossing epochs, and notification publication around abort/commit—because those are where facade ownership models usually fail.
