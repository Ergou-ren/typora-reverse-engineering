# Review: mapping, selection, and lease verification, phase 139

Reviewed commit: `a04f285` (`Verify transition mapping selection leases`).
Review date: 2026-12-05.

Evidence inspected directly: `evidence/mapping-selection-lease-matrix.md`.

## Verdict

Phase 139 closes three major phase 137 gaps at controlled-harness level: canonical/visual mapping, selection remap, and lease invalidation are now machine-verified rather than merely self-certified.

This is real progress, but the evidence still looks thin in places: representative status fields such as `mapVisual=2` do not expose enough exact positions or expected-vs-actual detail to diagnose edge regressions. It is acceptable as a machine gate, not as exhaustive correctness evidence.

## What is now closed

LF/CRLF/Unicode success rows machine-verify:

- exact canonical→visual mapping status/visual result;
- hidden delimiter interior failure (`-116`);
- reverse visual-position ambiguity failure (`-117`);
- UTF-16 boundary conversion;
- caret/forward/backward/expanded selection remap status;
- snapshot/intent lease invalidation after epoch advance.

Reject/failure rows remain non-transitions and emit no misleading notifications.

## Remaining concerns

The evidence compresses several distinct checks into booleans. Future matrices should include enough concrete positions/ranges to distinguish a correct mapping from a coincidentally correct representative result, especially for Unicode and CRLF rows.

Lease coverage is limited to snapshot/intent invalidation after epoch advance. It does not yet prove production-safe FFI resource lifecycle management.

Selection coverage is representative, not exhaustive. It does not yet prove correctness across nested/mixed structures, IME adjacency, multi-range selection, or structural editing.

## Still open

The only remaining phase 137 high-severity slice is full-chain failure injection after preparation. Until it closes, conditional GO remains suspended.

Production integration and activation remain no-go. This evidence is controlled-harness-only and not real AT/user evidence.

## Recommendation

Proceed with phase 140 failure injection. After that, perform an independent re-audit of the combined evidence rather than immediately treating the controlled transition as proven.
