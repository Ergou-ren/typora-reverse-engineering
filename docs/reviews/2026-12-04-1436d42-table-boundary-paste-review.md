# Review: Markdown paste hardening phase 7 (`1436d42`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commit: [`1436d42`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/1436d4239f8a041efe2d212c613e9b16797bfe7e) — table paste boundary suffix hardening

## Scope

Primary scope is the phase 5 review follow-up: table → outside mid-paragraph suffix corruption, outside/end-of-paragraph and following-block boundary variants, cross-table endpoint variants, blank-line separation, and preservation of unrelated-row whitespace.

## Validation performed

- `npm test` on the descendant review checkout: 11 files, 142/142 tests passed.
- `npm run lint`: exit 0; warnings only.
- `npm run build`: exit 0.
- After the phase 8 harness fix, reviewer-run `node scripts/token-transaction-matrix.mjs` passed with 99 snapshots and 21 paste assertions. That matrix includes the phase 7 cases discussed below.
- Reviewer-run `npm run test:editor-desktop` also passed on the descendant phase 8 harness.

## Positive observations

- The original phase 5 P1 reproduction is fixed for the direct case. A selection from after `cc` through the first three characters of `after` now produces:
  ```markdown
  | aa | bb |
  | - | - |
  | ccX |  |

  er
  ```
  rather than gluing `er` into the final table row.
- The fix is small and directionally correct: non-empty mid-line suffixes get a blank-line boundary, and single-newline suffixes are expanded to block separation.
- Cross-table endpoint coverage improved substantially: header mid-cell, full-cell endpoint, and data-row mid-cell cases now have probes/assertions.
- Undo coverage was added for the direct mid-paragraph desktop case.
- Typora probes support the broad safety invariant: suffix content should remain block-separated rather than becoming irregular table-row syntax.

## Reviewer correction

An initial draft of this review incorrectly claimed that `selectFromAfterTextThroughText('cc', 'later', 3)` should leave suffix `ter`. That was a reviewer arithmetic error: `later` minus its first three characters `lat` correctly leaves `er`. The committed output and reviewer-run matrix output are therefore correct for the stated endpoint. There is no endpoint/source-position mismatch in this case, and the short-lived phase 9 endpoint task was withdrawn before implementation should proceed.

## Findings

### 1. P3 — Typora endpoint geometry cannot by itself distinguish the exact character boundary

The Typora probes use accessibility static-text fractions. That is much better than keyboard guessing, but a fraction of a rendered word cannot prove exactly which character boundary was selected, especially for a short word. The probes are useful for block-separation behavior, while exact suffix ownership is pinned more reliably by deterministic clone-side selection tests.

### 2. P3 — token-matrix parameterization has a minor unused-variable quality issue

In the phase 7 token-matrix loop, the parameterized table includes an `expected` value that the loop does not use; final hard-coded assertions check the outputs later. The assertions themselves are correct, so this is not a semantic failure, but it creates a lint warning and makes the test data look more independently checked than it is.

## Recommended follow-up ordering

1. Accept the direct table → outside boundary fix; no P1/P2 issue remains in this scoped review.
2. Clean up the unused token-matrix `expected` variable when convenient.
3. Keep deterministic clone-side endpoint assertions as the source of truth for exact suffix ownership; use Typora geometry probes for block-level structure rather than exact character offsets.
4. Continue with the replacement phase 9 target: indented-code blank-line block fidelity, not the withdrawn endpoint investigation.

## Overall assessment

`1436d42` fixes the structural corruption found in the phase 5 review: mid-paragraph suffixes are no longer glued into table rows. Endpoint suffixes in the reviewed cases are consistent with the actual selection endpoints, cross-table coverage is improved, and unrelated-row whitespace preservation remains intact. Subject to the minor test-quality notes above, phase 7 successfully closes the table-boundary suffix issue.
