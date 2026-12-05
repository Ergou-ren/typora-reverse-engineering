# Incremental review: controlled undo runtime parity harness, phase 232

Reviewed commit: `aee2274` (phase 232).
Review date: 2026-12-05.

Evidence inspected directly:

- `evidence/undo-runtime-parity-harness-matrix.md`
- `docs/undo-transaction-schema-v2.md`
- `platform/macos-spike/Sources/macos-spike/CustomTextKitInputSurface.swift` diff shape via git history

Independent local verification:

- Pulled `aee2274` and ran `platform/macos-spike/Scripts/build-and-test.sh`.
- Result: Swift build passed, `macos-spike self-test: PASS`, and `ffi-roundtrip utf16-utf8 insert-delete-replace inverse projection-idle-expanded custom-surface-marked-text: PASS`.

## Verdict

Phase232 is a meaningful controlled-harness improvement. Diagnostic undo rows are now compared against real `CustomTextKitInputSurface`/`NSUndoManager` execution outcomes rather than only schema-side expectations. Exact restore with direction, inverse-registration correlation, clamped restoration, caret fallback, closure association, and hard-fail contracts are covered.

This strengthens the diagnostic undo model without incorrectly making it authoritative.

## Positive points

- Surface `NSUndoManager` closures remain executable truth.
- Rust core remains inverse transaction owner.
- Schema v2 remains diagnostic-only.
- Clamped restoration and caret fallback are executed through real registered undo closures rather than only simulated in metadata.
- Unknown identity and ownership ambiguity remain hard-fail/stop conditions.
- Production call sites remain zero.

## Reservations

1. Clamped coverage uses a crafted canonical-offset case. That is useful controlled evidence, but it is not yet a complete natural editing matrix.
2. Typing coalescing inside mutable pending undo boxes is not fully instrumented.
3. Full grouping comparison is incomplete.
4. The selection restoration matrix is still narrower than the real editing surface requires.
5. Runtime parity is controlled surface evidence only; it must not be extrapolated to production undo correctness.
6. This does not change the atomic visual transition/observer closure problem.

## Required next step

The next correct step is deeper closure/inverse instrumentation: expose enough controlled evidence to compare typing coalescing final inverse parity, grouping lifecycle, and a fuller selection restoration matrix. The schema must remain diagnostic-only throughout.

## Reviewer conclusion

Approve phase232 as controlled-only progress. Do not treat it as production undo readiness and do not migrate authority away from surface UndoManager closures or Rust inverse ownership.
