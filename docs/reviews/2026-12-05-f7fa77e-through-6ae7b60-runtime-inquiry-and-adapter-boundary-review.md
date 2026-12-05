# Consolidated review: runtime inquiry closure and adapter boundary line, phases 176–226

Reviewed commits: `f7fa77e` through `6ae7b60` (phases 176–226).
Review date: 2026-12-05.

Evidence inspected directly in this repository includes:

- `evidence/single-value-execution-result-phase219.md`
- `docs/shared-core-macos-adapter-synthesis.md`
- `evidence/concrete-adapter-boundary-matrix.md`
- `evidence/typed-surface-boundary-matrix.md`
- `evidence/callback-undo-teardown-ownership-matrix.md`
- `evidence/controlled-event-emission-teardown-matrix.md`
- `docs/adapter-boundary-protocol-v1.md`
- `evidence/adapter-boundary-protocol-v1-audit.md`
- `docs/controlled-surface-integration-plan.md`

Independent local verification performed:

- `platform/macos-spike/Scripts/build-and-test.sh` completed successfully after the phase226 checkout.
- Result: Rust core compile, Swift build, `macos-spike self-test: PASS`, and `ffi-roundtrip utf16-utf8 insert-delete-replace inverse projection-idle-expanded custom-surface-marked-text: PASS`.
- Two existing Swift warnings remain about `var model` never being mutated in `NativeTransitionFacade.swift`; they are not correctness blockers but should eventually be cleaned up.

## Overall verdict

This is a successful and unusually disciplined controlled-harness line. The most important milestone is phase219: a single runtime-facing `value` inquiry was executed exactly once against one validated disposable target, with complete hash-chained artifacts, runtime-caller provenance, actual-run comparator output, isolated negative controls, cache/async artifacts, capability consumption, teardown invalidation, and canonical-text redaction.

The project then correctly closed the inquiry loop instead of repeating probes, converted the findings into shared-core/macOS adapter invariants, and built a controlled adapter boundary protocol around epoch-bound leases, typed errors, callback/event-driven invalidation, input cancellation, undo/redo propagation, and deterministic teardown close-all.

This is real architectural progress. It is not production readiness.

## What is now credible inside the controlled boundary

Within the controlled harness only, the evidence supports:

1. Runtime-facing accessibility inquiry provenance can be distinguished from fixture API invocation.
2. A one-value/one-target/one-run controlled execution can be made artifact-complete and machine-auditable.
3. Approval can be bound to implementation commit/runbook hash and consumed exactly once.
4. Adapter boundary leases can be epoch/revision-bound and fail closed on stale/unknown/double-use/double-release/teardown paths.
5. Pending IME/input can be prevented from auto-committing across mutation or cancellation.
6. Surface mutation can be represented as callback/event-driven invalidation with boundary-owned deferred drain rather than synchronous callback mutation.
7. Controlled edit/undo/redo/IME operations can emit invalidation events through the seam.
8. Deterministic close-all can release outstanding leases exactly once and block further acquisition.
9. Ownership among Rust core, FFI seam, adapter boundary, controlled surface seam, and Surface/AppKit is now explicit in protocol v1.

## Correct interpretation of the phase219 pass

The phase219 pass is narrow but meaningful. It validates the controlled artifact chain and runtime-facing reachability for exactly one disposable target and exactly one `value` request. It does **not** validate production architecture.

The evidence class remains strictly cross-process corroboration plus fixture comparator evidence. It does not prove:

- OS-level accessibility mediation;
- real AppKit cache or asynchronous behavior;
- assistive-technology receipt or behavior;
- observer closure or suppression;
- atomic visible behavior;
- production readiness;
- activation readiness.

The decision to stop the inquiry loop after phase219 was correct. Repeating inquiries would have increased cost without changing that evidence class.

## Adapter boundary protocol v1 assessment

`docs/adapter-boundary-protocol-v1.md` is a good controlled-harness contract. The strongest parts are:

- callers never own raw FFI pointers;
- every lease is epoch/revision-bound;
- intent consumption is one-shot;
- release is exactly-once;
- pending invalidation blocks input commit;
- input/IME cancellation is fail-closed;
- teardown close-all is deterministic;
- ownership boundaries are explicit;
- production-only gaps are named blockers rather than silently omitted.

The protocol is appropriate as a controlled-only foundation. It should not yet be treated as a stable production API. In particular, the following remain unresolved:

- real production surface instrumentation;
- async callback source registration beyond controlled fixtures;
- unregister/close ownership for async registrations;
- real `UndoManager` grouping/coalescing/selection restoration metadata;
- multi-document/multi-window lifecycle;
- production accessibility lifecycle;
- production ownership audit.

## Review of phases220–226 mainline transition

The transition back to the shared-core/macOS-native mainline is correct.

- Phase220 correctly turned facade/epoch/input/undo/lifecycle findings into a synthesis and protocol fixture.
- Phase221 made the boundary concrete around controlled `CoreDocument`/FFI leases.
- Phase222 added useful typed errors and controlled surface integration.
- Phase223 correctly separated callback firing from boundary-owned deferred processing.
- Phase224 improved the seam so controlled operations emit events rather than tests manually invoking invalidation, and added deterministic close-all.
- Phase225 froze a coherent controlled-only protocol v1 and ownership audit.
- Phase226 chose async callback registration before UndoManager metadata for a sound reason: it hardens event ordering and registration before more invasive undo integration.

This sequencing is sensible.

## Reservations and required caution

1. **Controlled-only means controlled-only.** No part of this should yet be wired into the production editor path.
2. **The callback source is still not production reality.** Even phase226 explicitly says the skeleton is not yet wired into real surface callbacks.
3. **Undo semantics are not yet production semantics.** Real UndoManager grouping/coalescing/selection restoration remains a major blocker.
4. **Async close/unregister ownership is incomplete.** Deterministic close-all currently covers leases, not necessarily every future async registration or callback source.
5. **Atomic visible behavior remains unproven.** The runtime inquiry pass does not resolve the original observer/notification atomicity problem.
6. **The evidence documents are concise.** Some matrices are summaries rather than full raw event dumps. That is acceptable for current controlled design review, but future production-adjacent decisions need richer machine artifacts.

## Recommended next direction

Continue with the current controlled surface wiring slice, but keep the gate narrow:

- wire real controlled surface operations into registered async callbacks;
- preserve boundary-owned deferred drain;
- prove duplicate/unknown registration hard-fail;
- keep pending invalidation input conflict fail-closed;
- then address unregister/close ownership before UndoManager metadata.

Do not integrate into production, do not re-open AX inquiry, and do not treat controlled readiness as activation readiness.

## Reviewer conclusion

Phases176–226 are approved as controlled-harness architecture work. They represent good forward progress toward the shared-core + native adapter direction. Production integration and activation must remain explicitly no-go until a separate production ownership audit and independently reviewed migration slice exist.
