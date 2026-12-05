# Incremental review: deeper undo runtime parity instrumentation, phase 233

Reviewed commit: `02f5197` (phase 233).
Review date: 2026-12-05.

Evidence inspected directly:

- `evidence/undo-runtime-parity-harness-matrix.md`
- `platform/macos-spike/Sources/macos-spike/CustomTextKitInputSurface.swift` diff shape via git history

Independent local verification:

- Pulled `02f5197` and ran `platform/macos-spike/Scripts/build-and-test.sh`.
- Result: Swift build passed, `macos-spike self-test: PASS`, and `ffi-roundtrip utf16-utf8 insert-delete-replace inverse projection-idle-expanded custom-surface-marked-text: PASS`.

## Verdict

Phase233 correctly closes the controlled undo parity line. It adds the missing narrow observations identified after phase232: typing coalescing final mutable-box inverse rows, explicit grouping lifecycle state, typing-vs-boundary grouping comparison, and hidden-syntax/projection-boundary undo/redo parity.

This is sufficient controlled evidence to stop adding fixture matrices and move back to migration planning.

## Positive points

- The harness now observes two-character typing coalescing as one registration with final-box inverse evidence.
- Grouping lifecycle is explicit enough to compare typing-run grouping against structural boundary behavior.
- Hidden/projection boundary undo and redo parity are represented.
- Instrumentation remains diagnostic-only and does not alter ownership or registration semantics.
- Surface UndoManager closures remain executable truth; Rust core remains inverse owner.
- `productionCallSites=0` remains true.

## Reservations

1. The evidence is still controlled surface evidence, not production correctness.
2. Hidden/projection boundary coverage is narrow and should not be generalized to all projection forms.
3. Typing coalescing is proven only for controlled small runs, not full real-world IME/selection/editing interaction.
4. This does not resolve real layout/rendering/hit-testing, IME integration, accessibility, observer closure, multi-window lifecycle, or production migration.

## Required next step

Stop expanding controlled detection matrices. Move to the production migration implementation blueprint and first production-adjacent vertical slice design. Production integration and activation must remain disabled until the blueprint and review gates are approved.

## Reviewer conclusion

Approve phase233 as the controlled undo parity endpoint. Do not treat it as production undo readiness; use it as supporting evidence for migration planning.
