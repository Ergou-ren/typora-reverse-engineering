# Incremental review: controlled surface wiring and undo metadata, phases 227–229

Reviewed commits: `937cdb4` through `686db23` (phases 227–229).
Review date: 2026-12-05.

Evidence inspected directly:

- `evidence/registered-surface-operation-wiring-matrix.md`
- `evidence/async-registration-lifecycle-matrix.md`
- `evidence/undo-manager-metadata-matrix.md`
- `platform/macos-spike/Sources/macos-spike/ConcreteAdapterBoundary.swift` diff shape via git history

Independent local verification:

- Pulled `686db23` and ran `platform/macos-spike/Scripts/build-and-test.sh`.
- Result: Swift build passed, `macos-spike self-test: PASS`, and `ffi-roundtrip utf16-utf8 insert-delete-replace inverse projection-idle-expanded custom-surface-marked-text: PASS`.

## Overall verdict

Phases227–229 are a coherent continuation of the controlled-only adapter boundary work. The sequencing is correct: first wire controlled operations into registered async callbacks, then make registration lifecycle deterministic, then model undo metadata. The implementation remains properly production-isolated.

This is good controlled architecture progress, not production readiness.

## Phase227: registered surface operation wiring

The important improvement is that controlled edit/undo/redo/IME operations now emit through explicit registered async callbacks rather than direct fixture event injection. That makes the event contract less artificial and better aligned with the intended adapter ownership model.

Positive points:

- boundary-owned drain/deferral remains explicit;
- operation-in-flight and queued invalidation block input commit fail-closed;
- reentrant drain remains a hard-fail violation;
- duplicate/unknown registration is rejected;
- production call sites remain zero.

Reservation: this is still controlled surface wiring, not real production surface instrumentation.

## Phase228: async registration lifecycle ownership

This phase closes an important ownership hole. Register/unregister/close-all are exactly-once, post-unregister emission is rejected, and in-flight events invalidated by unregister become auditable `invalidated-*` events instead of silently mixed state.

This is the right kind of lifecycle invariant for an adapter boundary:

- registration ownership belongs to the adapter boundary;
- close-all is deterministic;
- post-close register/emit/unregister fails closed;
- double close is explicit;
- teardown stale ownership remains covered.

The evidence is still concise rather than raw artifact-rich, but the invariants are appropriate and the local build/self-test passes.

## Phase229: controlled UndoManager transaction metadata

The metadata model is directionally correct:

- typing coalescing is restricted to typing runs;
- structural edits are non-coalescing;
- structural intent remains owned solely by FFI intent leases;
- undo/redo rows carry selection restoration metadata;
- undo/redo still invalidate stale snapshot/input/intent leases through registered invalidation events.

The most important limitation is also correctly identified by the development session: this metadata is still a parallel controlled audit model, not the unique source of truth for real UndoManager registration data. Selection restoration is recorded but not yet proven as complete restore semantics.

## Remaining blockers that must stay explicit

1. Real surface unregister trigger points are not integrated.
2. Async callback thread-safety and memory ownership need deeper modeling before any production migration.
3. UndoManager metadata cannot yet be treated as the authoritative source for undo registration.
4. Selection restoration metadata is not yet a verified user-visible restoration behavior.
5. Multi-document/multi-window lifecycle remains unowned.
6. Production ownership audit has not been done.
7. Production integration/activation must remain no-go.

## Reviewer conclusion

Approve phases227–229 as controlled-harness architecture work. The next correct step is exactly the planned audit: determine whether UndoManager metadata can become source-of-truth or must remain diagnostic. Do not skip that audit, because making a parallel metadata model authoritative without resolving selection restoration and registration ownership would create a second undo truth and undermine the core inverse-transaction model.
