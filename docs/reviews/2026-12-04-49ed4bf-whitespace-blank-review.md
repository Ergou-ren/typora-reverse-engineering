# Review: whitespace-only blank separator fidelity phase 11 (`49ed4bf`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commit: [`49ed4bf`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/49ed4bf0c90defdc8ed7b220611f782ba965a3a9) — whitespace-only blank separator scanner ownership

## Scope

Phase 9 follow-up: whitespace-only lines (`   `, `    `, `\t`) used as blank separators should not become false text blocks or split indented-code structure. Also in scope: canonical whitespace preservation, raw-container literal ownership, ordinary paragraph/table/list/quote boundaries, and paste/scanner ownership helper consistency.

## Validation performed

- Reviewer-run `node scripts/whitespace-blank-probe.mjs`: 13/13 pass.
- `npm test`: 11 files, 150/150 tests passed.
- `npm run lint`: exit 0; existing warnings only.
- `npm run build`: exit 0.
- `node scripts/token-transaction-matrix.mjs`: pass, 104 snapshots and 21 paste assertions.
- Reviewer parser edge inspection confirmed exact roundtrip for document-start whitespace, trailing whitespace separator, consecutive whitespace separators, list whitespace continuation, HTML-like input, and tab-only whitespace inside fenced code.

## Positive observations

- The root cause is correctly identified: only truly empty lines were folded into suffixes, so whitespace-only blank lines survived as independent paragraph-like leaves.
- The implementation preserves exact bytes rather than normalizing whitespace, consistent with the project's canonical-source priority.
- The fix is not limited to the original indented-code reproduction: ordinary paragraphs, tables, lists, quotes, math/YAML/fence/raw HTML ownership, and paste scanner helpers were considered.
- The dedicated probe is useful and includes reference-parser evidence for the most important indented-code cases. The reference `code` value contains `code\n\nmore`, supporting the intended grouping semantics.
- Unit tests cover meaningful structural assertions rather than only snapshots: single code block grouping, no false paragraph separators, raw-container literal lines, table/list/quote boundaries, and exact roundtrip.

## Findings

### 1. P3 — document-start whitespace-only blank representation remains unresolved

The development session correctly discloses this. Reviewer inspection of `'   \npara'` and `'\t\npara'` shows two top-level paragraph blocks with exact roundtrip. This may be acceptable as an editable leading-blank representation, but it is not yet a designed semantic decision: it is unclear whether the first block is intentionally editable blank content, a false text block, or simply the existing model's way of representing leading blank bytes.

Because Web feature work is now frozen and this is an edge representation issue rather than the scoped regression, it should be carried into the shared-core specification rather than fixed in the Web implementation.

### 2. P3 — internal blank bytes are still structurally implicit/non-editable

The fix folds whitespace-only blank bytes into the previous suffix. That is correct for canonical preservation and structural grouping, but those blank bytes are not independent editable rows. This was already known from phase 9; phase 11 widens the same limitation to whitespace-only separators. The future shared core must represent these regions explicitly enough for caret/selection/editing semantics.

### 3. P3 — list continuation protection is heuristic and deeply nested containers remain unproven

`listContinuationWhitespaceIndexes` preserves some whitespace-only rows in list contexts so they remain editable. That protects existing behavior, but it is a local heuristic rather than a complete container ownership model. Nested list/quote indented-code grouping remains explicitly out of scope and should not be assumed correct.

### 4. P3 — reference-parser evidence is meaningful only for a subset

The `remark-parse` evidence strongly supports the indented-code grouping cases. It does not understand the project's math/YAML/table extensions in the same way, so those reference outputs are not independent validation of the clone's custom container semantics. The probe correctly gates on clone expectations, but readers should not overinterpret the reference output outside the indented-code cases.

## Recommended follow-up ordering

1. Accept phase 11 as the final scoped Web scanner fix.
2. Do not continue expanding the Web implementation for the remaining edge cases; user direction is to freeze Web features and pivot to the shared core.
3. Carry these unresolved semantics into `spec/` for the Rust core: document-start whitespace representation, editable blank regions, nested-container ownership, and exact whitespace preservation.
4. Treat the current Web implementation as behavior reference, not as the final architecture.

## Overall assessment

`49ed4bf` successfully closes the primary phase 9/11 scanner defect for ordinary whitespace-only blank separators. The reviewer independently reproduced the dedicated probe and unit suite as green, and the implementation preserves exact source bytes while fixing the structural split. Remaining issues are edge representation and deeper container semantics, not failures of the scoped fix. Given the user's architecture decision, these should be migration inputs to the shared Rust core rather than reasons to keep investing in the Web editor.
