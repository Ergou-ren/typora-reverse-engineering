# Review: Markdown paste hardening phase 3 (`b31c596`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-271b198ca8bc471491da2f8f37cfaa56`
Reviewed commit: [`b31c596`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/b31c596) — `Harden paste across selections and table-like clipboards`

## Scope

Primary scope is `b31c596`: paste replacement across complex selections, YAML/table boundary handling, and noncanonical pipe-table clipboard handling. The previously reviewed raw-container classifier and whitespace-math delimiter issues from `b49d9bf` are not repeated here; they were handed off separately as part of phase 4.

## Validation performed

On the reviewer's checkout of `main` at `b31c596`:

- `npm test`: 11 files, 142/142 tests passed.
- `npm run lint`: exit 0; warnings only.
- `npm run build`: exit 0.
- `node scripts/token-transaction-matrix.mjs`: exit 0; 82 snapshots, 9 paste assertions passed.
- `npm run test:editing-feel`: 385/385 pass.
- `npm run test:editor-desktop`: PASS.

Additional reviewer-driven browser checks used temporary Playwright/Vite harnesses for table-selection edge cases. Temporary scripts were removed afterward.

## Positive observations

- The evidence set is strong: complex selection, YAML selection, cross-cell, and noncanonical table probes all have reproducible scripts and concrete source outputs.
- The implementation now covers the main probed directions: inline selection, cross-paragraph selection, list/quote/raw-boundary deletion, YAML closing preservation, table-cell replacement, cross-cell replacement within one row, table-to-after boundary crossing, and whole-document replacement in paragraph documents.
- The deliberate deviations are documented clearly: no silent truncation of table-plus-paragraph clipboards, no guessing for missing leading/trailing pipes, and compact table whitespace.
- The checked-in matrix expanded from snapshots toward behavioral assertions and passes cleanly.

## Findings

### 1. P1 — “cross-table-boundary” handling is directional and corrupts structure when the selection reaches a second table

`transformTableSelectionPasteAt` reconstructs only the table containing the selection start (`prototype/src/lib/singleParagraphTokenSpike.ts`, around lines 2669 and 2747). If the selection continues into a second table, the second table is treated as ordinary suffix text. Its unselected prefix is deleted without reconstructing or preserving its structure, producing a merged irregular table row.

Reviewer reproduction:

Initial Markdown:

```markdown
| aa | bb |
| - | - |
| cc | dd |

| xx | yy |
| - | - |
| uu | vv |
```

Select from immediately after `cc` through the first character of `uu`, then paste `X`.

Actual result:

```markdown
| aa | bb |
| - | - |
| ccX |  |u | vv |
```

The blank-line boundary and the second table's header/separator are gone, and the remaining second-table suffix is merged into an irregular row of the first table. Maybe Typora will choose a different structural result, but there is currently no probe establishing that this merged output is intended. At minimum, the current “cross-table-boundary covered” claim is too broad: it covers table → following non-table content, not table → second table.

A related untested direction is outside → table. In a reviewer spot check, selecting from after `before` through part of `dd` and pasting `X` produced plain pipe-like paragraphs and `tables === 0`:

```markdown
beforeXd |
| ee | ff |

after
```

That may or may not match Typora, but it is not pinned by evidence either.

Suggested fix direction: add Typora probes for table → second table, outside → table, and table → table across a separating paragraph before claiming cross-table-boundary completeness. Implement only evidence-backed structure preservation; otherwise document the fallback as an explicit deviation.

### 2. P2 — table selection paste rewrites unrelated rows and loses their original whitespace

`transformTableSelectionPasteAt` rewrites every non-separator row with `formatPipeRow`, including rows whose contents are entirely outside the selection (`prototype/src/lib/singleParagraphTokenSpike.ts`, around lines 2735–2736). This contradicts the source-preservation behavior established for grid paste in phase 2, where unaffected table lines are preserved.

Reviewer reproduction:

Initial Markdown:

```markdown
| aa   | bb   |
| :--- | ---: |
| cc   | dd   |
| ee   | ff   |
```

Select from after `cc` through the first character of `dd`, then paste `X`.

Actual result:

```markdown
| aa | bb |
| :--- | ---: |
| ccX | d |
| ee | ff |
```

The header row and the following `ee/ff` row were not part of the edit, but both lost their original padding. Compact formatting may be an intentional product decision for rows actually rewritten by the operation; it should not rewrite unrelated rows. `formatPipeRow` should be applied only to rows whose cell contents changed, or the deviation should be explicitly broadened and justified.

### 3. P3 — “whole-document selection” coverage does not include table-only or table-leading documents

The whole-document assertions cover a document made only of paragraphs. They do not establish behavior when the document contains a table. In reviewer spot checks, using the harness's whole-document selection on a table-only document and pasting `X` produced:

```markdown
| X |  |
| - | - |
|  |  |
```

The same happened when the original document had `after` text following the table. This may be defensible because the visual selection begins inside the first cell and does not necessarily select the table object itself, but it is different from the paragraph-only mental model of “replace the whole document”. It needs a Typora probe and an explicit product decision before being included in the broad whole-document coverage claim.

## Recommended follow-up ordering

Phase 4 is already correctly focused on the earlier raw-container findings. After that, or within the table portion of phase 4 if convenient:

1. Probe and define table → second table and outside → table paste behavior before further cross-table implementation.
2. Fix unrelated-row whitespace rewriting in `transformTableSelectionPasteAt`.
3. Probe table-only/table-leading whole-document selection paste semantics.
4. Continue escaped-pipe and missing-pipe table evidence work without guessing inconsistent Typora behavior.

## Overall assessment

`b31c596` is a solid evidence-driven milestone for the probed happy paths, especially canonical-range replacement and the decision not to silently truncate mixed table/Markdown clipboards. The main weakness is that table-boundary coverage is narrower than the completion claim suggests: table-to-second-table and outside-to-table behavior are undefined, and the current table-to-second-table output is structurally poor. The implementation also unnecessarily rewrites unaffected table rows, weakening the project's canonical-source-preservation guarantee.
