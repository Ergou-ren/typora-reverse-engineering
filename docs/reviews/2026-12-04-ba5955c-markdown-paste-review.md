# Review: structured Markdown paste (`ba5955c`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-271b198ca8bc471491da2f8f37cfaa56`
Reviewed commit: [`ba5955c`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/ba5955c) — `Implement structured Markdown paste behavior`

## Scope

Primary scope is `ba5955c`. The current `main` also contains `483a08a` (IME composition) and `f8561a5` (autolink boundaries); those commits were not deeply reviewed here except through the shared regression suites.

## Validation performed

All standard validation passed on the reviewer's clean checkout of `main` at `ba5955c`:

- `npm test`: 11 files, 142/142 tests passed.
- `npm run build`: passed.
- `npm run lint`: exit 0; warnings only.
- `npm run test:editing-feel`: 348/348 pass.
- `npm run test:editor-desktop`: PASS.

Additional reviewer-driven browser checks were run with a temporary Playwright/Vite harness for paste edge cases not covered by the checked-in matrix. The temporary harness was removed afterward; the working tree was clean before this review document was added.

## Positive observations

- The main advertised paste paths are covered by both the editing-feel matrix and the Electron desktop test: empty-document/paragraph structured paste, list adaptation, list fragments, quote adaptation, table-cell `<br/>`, top-level code-fence literal paste and fence expansion, final-code caret placement, and single undo.
- The implementation is evidence-driven: the new `evidence/markdown-paste-*.json` probes make the intended Typora behavior much easier to compare than the earlier snapshot-only workflow.
- The list-continuation inline reconstruction fix is important and correct in direction: using serialized inline Markdown rather than `textContent` preserves `**bold**` and `[x](u)` when indented continuation blocks are rebuilt.
- The top-level fence expansion control case works. In the reviewer reproduction, pasting a conflicting bare fence into a JavaScript fenced code block expanded both outer markers to four backticks and retained one code block.

## Findings

### 1. P1 — pasted fence closers break quoted or nested code fences

`prepareFencePaste` only protects fences returned by `enclosingTopLevelFenceAt` (`prototype/src/lib/singleParagraphTokenSpike.ts`, around lines 2464 and 2507). A fence inside a blockquote is not expanded, so pasted literal fence markers can close the existing fence instead of remaining content.

Reviewer reproduction:

Initial Markdown:

~~~markdown
> ```js
> abc
> ```
~~~

Caret after `abc`; paste:

~~~text
x
```
y
~~~

Actual result:

~~~markdown
> ```js
> abcx
> ```
> y
> ```
~~~

The pasted ``` line closes the original quoted fence, so the content is no longer literal inside the original raw block. This violates the milestone's stated invariant that pasted Markdown stays literal inside fenced code. The existing tests cover only top-level fences.

Suggested fix direction: add Typora probes for quoted/nested fences first, then generalize raw-container lookup and fence expansion to quote-prefixed/nested containers instead of special-casing only top-level fences.

### 2. P1 — pasted closing math fences split math blocks

Math blocks are treated as raw text for trailing-newline preservation, but `prepareFencePaste` only understands backtick/tilde container fences. A pasted `$$` can therefore terminate the current math block.

Reviewer reproduction:

Initial Markdown:

```markdown
$$
abc
$$
```

Caret after `abc`; paste:

```text
x
$$
y
```

Actual result:

```markdown
$$
abcx
$$
y
$$
```

The reviewer-observed hybrid state contained two math blocks rather than one, confirming that the pasted delimiter split the original raw block. The same class of risk should be investigated for YAML front matter closing markers (`---` and `...`), but YAML was not directly reproduced in this review.

Suggested fix direction: define the desired Typora behavior with probes for math/YAML raw blocks. If Typora preserves pasted delimiter lines literally, implement a raw-block-safe paste strategy for those containers; if Typora does not, document the deliberate deviation.

### 3. P2 — table grid distribution remains a direct feature gap

This is already disclosed by the development session and in `docs/editing-feel-matrix.md`: pure Markdown table paste into an existing table does not implement the full grid/cell distribution semantics captured in:

- `evidence/markdown-paste-table-list-extra-probes.json`
- `evidence/markdown-paste-table-position-probes.json`
- `evidence/markdown-paste-table-row-probes.json`

This is the right next major paste milestone after raw-container correctness. It should include first-cell, empty-cell, existing-cell, row-expansion, column-expansion, and caret/undo behavior.

### 4. P2 — token transaction matrix remains weak regression evidence

The development session correctly noted that `node scripts/token-transaction-matrix.mjs` returns 0 but still primarily records snapshots without behavior assertions. It should not be cited as strong correctness evidence unless key paste cases are converted into assertions or explicitly treated as diagnostic snapshots.

### 5. Open design question — table whitespace normalization

Typora probe outputs often rewrite pasted pipe tables to aligned/padded columns, while the clone generally preserves the user's exact spacing. Because this project explicitly values canonical source preservation, that may be an intentional deviation rather than a defect. It should be recorded as a product decision instead of being discovered repeatedly as an apparent mismatch.

## Recommended next development task

Implement **Markdown paste hardening, phase 2**, in this order:

1. Add Typora probes and executable regression coverage for pasted closing delimiters inside quoted/nested fenced code, math blocks, and YAML front matter.
2. Fix raw-container paste so pasted delimiter lines remain literal where that is the confirmed Typora behavior.
3. Implement pure Markdown table paste grid distribution into existing tables using the already captured table-position/row probes.
4. Convert the key paste transaction-matrix cases into assertions, or stop using that command as pass/fail evidence.

For the completion hook, report the branch and commit, exact validation commands and counts, remaining risks, and explicitly confirm whether quoted/nested fence, math, YAML, first-cell table paste, empty-cell table paste, row expansion, and column expansion are covered.
