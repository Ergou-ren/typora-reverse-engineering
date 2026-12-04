# Review: exact transition compare, phase 138

Reviewed commit: `37ed93d` (`Verify transition attribution differences`).
Review date: 2026-12-05.

Evidence inspected directly: `evidence/controlled-transition-exact-compare-matrix.md`.

## Verdict

Phase 138 removes the highest-risk false positive identified in phase 137 for visual storage/attribution: success rows now force a real visual difference and machine-compare projected text, visible/hidden span counts, and bold attribution runs.

This is meaningful controlled-harness evidence, but it remains narrow and does not close the other atomic-transition evidence gaps.

## What improved

Representative rows now show explicit before/after differences:

- LF: `"> **a**"` → `"> a"`
- CRLF: `"> **a**\r\nnext"` → `"> a\r\nnext"`
- Unicode: `"> **你😀**"` → `"> 你😀"`

Success rows carry `realVisualDifference=true`, `exactShadowCompare=true`, visible/hidden span counts, and `strongRuns=1`. Reject/failure rows retain marker-visible storage, do not transition, and emit no misleading notifications.

The evidence therefore no longer relies on a target generated from the same already-projected surface for these rows.

## Remaining concerns

The matrix is still coarse in places. Exact span counts are useful, but future evidence should include exact ranges/roles or a serialized expected-vs-actual diff when failures occur. Reject/failure rows still primarily represent non-execution, not failure injected after preparation.

The following phase 137 high-severity gaps remain open:

- canonical/visual mapping machine assertions;
- selection remap and reject/failure selection invariance;
- lease invalidation after epoch advance;
- full-chain failure injection after preparation;
- comprehensive post-commit read/notification ordering.

Production integration and activation remain no-go.

## Recommendation

Proceed with phase 139 mapping/selection/lease machine verification. Do not restore conditional GO merely because exact visual compare is now strong; the remaining atomicity dimensions are independent and must close separately.
