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
- The reviewer did not rely on the development session's self-reported results alone; the key endpoint mismatch below is visible in reviewer-run matrix output and in checked-in evidence.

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

## Findings

### 1. P1 — table → following-block endpoint mapping consumes the wrong number of characters

The committed `table-to-outside-following-block-selection` case uses this initial document:

```markdown
| aa | bb |
| - | - |
| cc | dd |

after

later
```

Its selection is created with `selectFromAfterTextThroughText('cc', 'later', 3)`. Under the helper's normal semantics, the endpoint is after the first three characters of `later` (`lat`), so the remaining suffix should be `ter`.

Instead, both the committed editing-feel expectation and the reviewer-run token matrix produce:

```markdown
| aa | bb |
| - | - |
| ccX |  |

er
```

Reviewer-run matrix evidence confirms this exact output for `paste-table-to-outside-following-block-separates-suffix`. That means one extra character (`t`) is consumed relative to the stated endpoint, or the test helper/expectation is fundamentally mislabeled. Either way, the current evidence does not prove correct user-visible endpoint behavior. If the cause is canonical source-position mapping, this is silent data loss in a cross-block selection.

This issue is specific to the later/following-block shape: the direct `after` case correctly leaves `er` after consuming `aft`. The likely investigation area is `sourceOffsetFromPosition` source-base accounting across table rows and multiple following paragraphs, or incorrect ProseMirror position construction in the test helper.

The issue has already been handed off as phase 9.

### 2. P2 — the phase 7 tests pin the suspicious output instead of independently checking endpoint semantics

The editing-feel expectation expects `er` for the `later` case, so the suite passes even though the output contradicts the endpoint implied by `endCharacters = 3`. In the token matrix, the parameterized table includes an `expected` value but the loop never uses it (also visible as a new lint warning), and the final hard-coded assertions repeat the same suspicious `er` output. Thus the new coverage is strong structurally but weak semantically: it proves a boundary exists, not that the correct suffix survived.

Suggested fix direction: first establish exact endpoint semantics with endCharacters 1/2/3/4 and plain-paragraph controls; then correct either implementation or helper/expectations. The assertion should independently express the expected suffix (`ter` for the currently stated endpoint) rather than mirror observed output.

### 3. P3 — Typora endpoint geometry cannot by itself distinguish the exact character boundary

The Typora probes use accessibility static-text fractions. That is much better than keyboard guessing, but a fraction of a rendered word cannot prove exactly which character boundary was selected, especially for a word like `later`. The probes are useful for block-separation behavior, but exact suffix ownership must be pinned by deterministic clone-side selection tests and, ideally, a probe designed with distinguishable characters or wider spacing.

## Recommended follow-up ordering

1. Resolve the P1 endpoint/source-position mismatch in phase 9 before adding more paste semantics.
2. Correct the tests so they assert exact expected suffixes rather than observed/misleading output; remove the unused parameterized `expected` warning.
3. Keep the direct mid-paragraph boundary fix; it is a real improvement over phase 5.
4. Only after endpoint correctness is established should table selection paste be considered stable enough for table UI work.

## Overall assessment

`1436d42` fixes the direct structural corruption found in the phase 5 review: mid-paragraph suffixes are no longer glued into table rows. The boundary-separation design is reasonable and the added probes are valuable.

However, the following-block case exposes a more subtle correctness problem: output suffixes do not match the stated selection endpoint. Because this can represent silent character loss through canonical position mapping, phase 7 cannot be considered complete despite passing its own assertions. Phase 9 is correctly scoped to resolve this before further table work.
