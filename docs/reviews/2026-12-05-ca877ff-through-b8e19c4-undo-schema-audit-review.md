# Incremental review: UndoManager diagnostic audit and schema v2, phases 230–231

Reviewed commits: `ca877ff` through `b8e19c4` (phases 230–231).
Review date: 2026-12-05.

Evidence inspected directly:

- `docs/undo-manager-metadata-source-of-truth-audit.md`
- `evidence/undo-manager-source-of-truth-audit-matrix.md`
- `docs/undo-transaction-schema-v2.md`
- `evidence/undo-transaction-schema-v2-parity-matrix.md`

## Overall verdict

These two phases make the right architectural decision: the controlled UndoManager metadata remains diagnostic-only and cannot currently become source-of-truth. Schema v2 is acceptable only because it explicitly preserves Rust core inverse ownership and surface UndoManager executable truth.

This avoids a serious design error: creating a second undo truth in the adapter layer.

## Phase230 assessment

The source-of-truth audit is technically sound. It correctly identifies the current executable owners:

- grouping lifecycle: surface typing undo manager;
- typing coalescing: mutable surface typing box/pending insertion state;
- undo/redo registration: `NSUndoManager` closures;
- inverse transaction ownership: Rust core inverse data plus surface closure application;
- selection state/restoration: surface projection-aware selection logic.

The selection restoration blocker is the decisive issue. Real restoration involves projection-aware nearest visual mapping, clamping, direction, and fallback behavior. Phase229 metadata only captured display-like before/after information, not executable restoration semantics. The audit correctly treats this as a hard blocker to source-of-truth migration.

## Phase231 assessment

Schema v2 is a reasonable controlled diagnostic contract because it:

- records transaction/grouping/coalescing structure;
- references inverse canonical ranges rather than owning inverse behavior;
- represents selection restoration intent structurally;
- binds rows to surface closure associations;
- makes ownership boundary explicit;
- marks records `diagnosticOnly` and hard-fails authority violations.

The hard-fail rules are appropriate: inverse parity divergence, missing closure association, unrepresentable restoration, incomplete ownership, or `diagnosticOnly=false` must stop the line.

## Reservations

1. Schema v2 has not yet been runtime-correlated against actual surface undo/redo outcomes.
2. Exact/clamped/fallback selection restoration still lacks observable parity evidence.
3. Diagnostic schemas can drift into implicit authority if later callers use them for decisions; the next parity harness must keep this forbidden.
4. Teardown invalidates diagnostic records in the contract, but real UndoManager closure lifetime and document lifetime interaction still needs explicit ownership review before production migration.
5. None of this changes production/activation status; both remain no-go.

## Required next step

The correct next step is the controlled runtime parity harness now underway: compare schema rows against actual controlled surface undo/redo outcomes, including exact restore, clamped restore, caret fallback, direction, and undo/redo inverse parity. Any divergence or ownership ambiguity must remain a hard failure.

## Reviewer conclusion

Approve phases230–231 as controlled-only diagnostic architecture. Do not migrate UndoManager authority into adapter metadata unless a future parity harness proves exact correlation and a separate ownership redesign is independently reviewed.
