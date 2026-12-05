# Structured undo transaction schema v2

Scope: structured diagnostic/contract only. Surface UndoManager remains executable truth; Rust core remains inverse transaction owner. Schema v2 does not drive registration and must not bypass either owner.

Fields: transaction id, grouping id, coalescing eligibility, inverse transaction reference (`start/end/replacementByteCount`), structured selection restoration intent (`anchorCanonical/activeCanonical/caretCanonical/direction/mode`), surface closure association, ownership boundary (`coreInverse`, `surfaceClosure`, `surfaceSelection`, `adapterDiagnostic`), and `diagnosticOnly`.

Hard-fail conditions: missing closure association, invalid inverse range, inverse parity divergence, unrepresentable restoration, incomplete ownership boundary, or `diagnosticOnly=false` authority violation. Structural edits are non-coalescing; structural intent remains FFI-lease-owned. Teardown invalidates diagnostic records with document lifetime.

## Runtime parity harness status

Phase232 adds a controlled runtime harness comparing diagnostic rows to real surface undo/redo outcomes for exact restore, direction, clamped restoration, caret fallback, inverse registration presence, and closure association. This is comparison/audit only; it does not make schema v2 authoritative.
