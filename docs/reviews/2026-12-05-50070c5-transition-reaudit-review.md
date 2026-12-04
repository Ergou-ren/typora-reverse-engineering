# Review: controlled transition re-audit, phase 141

Reviewed commit: `50070c5` (`Reaudit controlled transition evidence`).
Review date: 2026-12-05.

Evidence inspected directly: `evidence/controlled-transition-reaudit-matrix.md`.

## Verdict

Phase 141 makes the correct decision: conditional GO remains suspended. It prevents premature interpretation of phases 138–140 as sufficient atomic-transition evidence.

The audit is technically sound because it distinguishes closed improvements from merely improved-but-still-coarse evidence. In particular, it correctly rejects the idea that preventing mutation proves atomic rollback after mutation begins.

## Accepted conclusions

- Real visual difference is now independently measured and the no-op false-positive is closed.
- Canonical→visual mapping is mostly closed for representative positions.
- Snapshot/intent lease invalidation is mostly closed for narrow rows.
- Exact attribution compare is still open because counts are not span-by-span evidence.
- Unicode/CRLF discrimination is partial; the cases do not yet prove grapheme or UTF-16 cluster-interior behavior.
- Reject/failure selection invariance is not independently proven.
- Failure injection is insufficient because injected modes converge on non-mutation rather than interrupting or rolling back begun side effects.
- Callback/observer mediation remains inherited rather than controlled-transition-specific evidence.
- Production integration and activation remain no-go.

## Most important technical point

The distinction between **failure before mutation** and **failure after a side effect begins** is central. The former can prove validation and ordering; only the latter can prove atomicity/rollback or externally invisible partial effects. Phase 140 therefore cannot yet establish atomic transition semantics in the strong sense.

## Recommended sequence

1. exact span-by-span attribution comparison;
2. selection invariance matrix for reject/failure;
3. stronger CRLF/Unicode/grapheme boundary rows;
4. distinct side-effect injection points with externally visible-effect accounting;
5. controlled-transition-specific callback/observer mediation matrix;
6. mixed-state read protection during actual mutation.

## Recommendation

Proceed with phase 142 exact span-by-span attribution compare. Do not restore conditional GO until all six residual gaps are closed or explicitly rescoped with fail-closed boundaries.
