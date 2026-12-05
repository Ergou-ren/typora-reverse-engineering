# Review: Markdown paste hardening phase 5 (`7271905`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commit: [`7271905`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/7271905d5de3491b5f307852cacc8daadf97ad6f) — table selection paste hardening

## Scope

Primary scope is `7271905`: table → second-table selection paste, outside → table selection paste, table → table across a separating paragraph, table-only/table-leading whole-document selection paste, and preservation of unrelated-row whitespace. The phase 4 raw-container follow-ups were handed off separately as phase 6 and are not re-reviewed here.

## Validation performed

On the reviewer's checkout of `main` at `7271905`:

- `npm test`: 11 files, 142/142 tests passed.
- `npm run lint`: exit 0; warnings only.
- `npm run build`: exit 0.
- `npm run smoke`: progressed through the workspace/editor smoke assertions but failed at the final fresh editor page load with `page.waitForSelector` timeout. This appears consistent with the local Vite/page-load starvation described below rather than a phase-specific assertion failure, but it means the reviewer did not independently reproduce the claimed smoke PASS on this checkout.
- `node scripts/token-transaction-matrix.mjs` and `npm run test:editing-feel`: repeated local runs timed out in `page.goto(..., { waitUntil: 'networkidle' })`. One run showed Vite dependency optimization in progress; however, even after `npx vite optimize --force` successfully generated `node_modules/.vite/deps`, the stock token-matrix navigation still timed out. The reviewer therefore did not use those command exits as independent evidence for this commit.
- `npm run test:editor-desktop`: failed before test execution with `Electron debugging endpoint did not start`; `electronLog` was empty in the reviewer environment.
- Reviewer-driven Playwright/Vite probes did run successfully once the page was available. Temporary scripts were removed afterward. They covered the committed control shape plus endpoint variants not covered by the checked-in tests.

## Positive observations

- The main phase 5 target case is fixed in reviewer reproduction: selection from the first table into the second table no longer merges residual second-table text into an irregular row. Both table objects and separator rows survive.
- The across-paragraph variant consumes the separating paragraph while preserving both table skeletons, matching the probe-derived behavior described in the docs.
- Outside → table selection paste now preserves a rectangular table skeleton rather than destroying the table object.
- Unrelated rows are preserved byte-for-byte. In a reviewer probe with padded source rows, the row before the selection start remained `| aa   | bb   |` and the separator remained `| :--- | ---: |`; only the rewritten row was compacted.
- Endpoint suffix logic works in additional reviewer variants: ending after the first `u` of `uu` preserves suffix `u`; ending after all of `uu` leaves that cell empty; ending inside the second-table header preserves the header suffix rather than corrupting the table.
- The Typora probe evidence is much stronger than the earlier keyboard-guessing probes: it records accessibility geometry, caret mode, undo mode, and explicitly separates visible-range selection from unreliable Command+A behavior.
- The whole-document table behavior is explicitly labeled as a product invariant rather than falsely presented as Typora-compatible behavior.

## Findings

### 1. P1 — table → outside mid-paragraph paste still glues the suffix onto the final table row

A reviewer reproduction used this initial document:

```markdown
| aa | bb |
| - | - |
| cc | dd |

after
```

The selection started immediately after `cc` and ended after the first three characters of `after` (so the selected outside suffix `aft` was removed but `er` remained). Pasting `X` produced:

```markdown
| aa | bb |
| - | - |
| ccX |  |er
```

The remaining paragraph suffix `er` is glued directly onto the final pipe-table row. This is malformed/irregular table source and corrupts the structural meaning of the suffix. The relevant implementation path is `transformTableSelectionPasteAt`: when the selection ends outside the table, it computes `suffixStart = Math.max(end, tableEnd)` and concatenates `source.slice(suffixStart)` directly after the rewritten table without inserting or defining a block boundary.

This is not covered by the phase 5 matrix because the tested table → outside cases either end at document end or use shapes where no mid-line suffix remains. It is a structural-corruption bug in the same transform family phase 5 hardens, so it should be fixed before table selection paste is considered closed. It has already been handed off as the primary phase 7 task.

Suggested fix direction: probe Typora for table → outside mid-paragraph behavior. If Typora evidence remains unreliable, choose a safe clone invariant that keeps the table and the non-empty suffix as separate block-level content (or otherwise consumes/owns the suffix explicitly) and document the invariant. Add editing-feel, token, and Electron assertions that the suffix is never concatenated into a table row.

### 2. P2 — endpoint coverage is still narrower than the implemented endpoint logic

The implementation contains nontrivial endpoint behavior for second-table headers, fully consumed cells, and mid-cell suffixes. Reviewer spot checks of those variants happened to produce structurally sane output, but the checked-in assertions primarily use one endpoint shape: after the first character of `uu` in a data row. There are no committed behavioral assertions for:

- endpoint in the second-table header row;
- endpoint exactly at the end of a cell;
- endpoint at a cell boundary or in trailing padding;
- cross-table output followed by another non-table block;
- table → outside with non-empty mid-line suffix (the P1 case above).

Because this logic is positional and whitespace-sensitive, snapshotting only one endpoint shape leaves significant regression space. Phase 7 should expand these cases even if no additional defect is currently proven.

### 3. P3 — local browser-matrix validation is too sensitive to cold Vite/page-load behavior

In the reviewer environment, repeated stock runs of `node scripts/token-transaction-matrix.mjs` and `npm run test:editing-feel` timed out before the first test while waiting for `networkidle`; the shell output showed Vite dependency optimization running while the page load timed out. The smoke command also reached late assertions and then timed out loading a fresh editor page. This does not prove a product regression — the development session reported clean runs, and prior phases have shown similar harness timing sensitivity — but it does mean the browser matrices are not reliable reviewer evidence on a cold or CPU-contended machine.

Suggested fix direction: separate server/dependency warmup from test execution, increase or centralize navigation timeout, or use a less fragile readiness signal than `networkidle` for this large workbench bundle. This is test infrastructure hardening rather than paste semantics.

## Recommended follow-up ordering

1. Fix and probe the P1 table → outside mid-paragraph suffix corruption; this is already assigned as phase 7.
2. Add endpoint-boundary assertions for second-table headers, full-cell endpoints, padding/cell boundaries, and trailing non-table blocks.
3. Harden browser harness startup/readiness so review validation does not depend on cold Vite optimization timing.
4. Only after those are closed, consider table-selection paste hardening complete and move to table editing UI/row-column operations.

## Overall assessment

`7271905` is a substantial improvement over `b31c596`: the previously reproduced second-table corruption is fixed for the main probe shape, outside → table preserves table structure, and unrelated-row whitespace preservation is now implemented and verified. The Typora probe methodology and documentation are also more careful than in earlier phases.

However, the reviewer can still produce malformed table source with a nearby table → outside mid-paragraph selection. That is a structural-corruption bug in the same transform family, so phase 5 should be treated as a useful but incomplete step. The correct next milestone is the already assigned phase 7 boundary-suffix hardening, not table UI work.
