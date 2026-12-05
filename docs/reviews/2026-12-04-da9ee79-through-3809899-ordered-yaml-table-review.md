# Review: ordered lists, YAML front matter, and scanner-only tables phases 25–27

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commits:

- [`da9ee79`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/da9ee79d7caa1006d432e93b53fffc8bde629105) — narrow ordered list container scanning
- [`d049842`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/d0498425d2421c16be7187a5f914b3852f7bade9) — narrow YAML front matter scanning
- [`3809899`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/38098996316948d568df017151dedb290e596272) — scanner-only GFM table blocks

## Scope

Cumulative review of the scanner expansion after the phase-24 container state-machine correction: ordered-list containers, document-start YAML raw metadata, and scanner-only GFM table ownership. This review does not treat tables/YAML as rendered product features; it evaluates canonical scanning/projection ownership only.

## Validation performed

Reviewer validation at `3809899`:

- `cargo test`: pass — 9/9 FFI tests and 63/63 spec/projection tests.
- `cargo fmt --check`: pass.
- `cargo clippy --all-targets -- -D warnings`: pass.
- `platform/macos-spike/Scripts/build-and-test.sh`: pass.
- Reviewer independently reran the custom surface automated probe; it completed with `ui-probe=DONE`.
- Reviewer inspected the ordered/YAML/table implementations, fixtures, tests, and reference oracle scripts/artifacts.
- Reviewer used the repository's `mdast-util-from-markdown` setup to spot-check ordered-list paragraph interruption and table interruption behavior.

## Positive observations

- Ordered lists correctly move beyond the fixed unordered two-column assumption: continuation indentation uses actual marker width (`1. ` vs `12. `), and unordered/ordered chains are distinct container kinds.
- The no-auto-renumber decision is correct for this layer. Canonical source preservation must not rewrite list numbers inside scanner/edit transactions.
- Ordered/unordered nesting and root transitions now have explicit executable coverage rather than ad hoc expectations.
- YAML front matter is appropriately narrow: document-byte-zero only, raw literal metadata, visible delimiters, no invented YAML parser or hidden metadata ownership.
- YAML delimiter edit/inverse matrix covers the important rescan behavior without ABI churn.
- Tables are intentionally scanner-only. The implementation does not pretend that lexical pipe ownership is a rendered grid/widget.
- The table implementation is conservative in the right places: fixed-count rows, escaped pipes, inline-code/strong pipe interactions, and rootless indentation are explicit rather than accidentally half-parsed.
- The table oracle uses the actual GFM table extensions rather than an inferred Markdown baseline. Explicit documented differences are better than silent divergence.

## Findings

### 1. P1 — ordered-list paragraph interruption ignores the start-number rule

The scanner classifies `2. item` as an ordered-list item even when it directly interrupts a paragraph. Reference behavior for:

```markdown
paragraph
2. item
```

keeps the second line inside the paragraph; only a start number of `1` can interrupt a paragraph in this CommonMark edge case. The current scanner is line-local and does not track this interruption condition.

This should be fixed before the ordered-list subset is considered closed. A conservative implementation may either implement the exact narrow rule or fail safe by not allowing non-`1` ordered markers to interrupt an open paragraph.

### 2. P2 — ordered-list tab semantics are accepted before being modeled

The ordered/unordered marker grammar accepts a tab after the marker, but continuation columns are represented as byte/prefix lengths rather than a tab-aware column model. Some simple cases happen to match the reference, but this is not evidence that tab indentation semantics are correct.

Until tab columns are modeled, the safer narrow subset is to reject tabs after list markers or explicitly oracle-pin the accepted cases. At minimum this must remain a prominent correctness limitation.

### 3. P2 — fixed-count and escaped-pipe table behavior intentionally diverges from GFM

This is documented and therefore acceptable as a narrow slice, but it is still a substantial semantic difference:

- GFM absorbs uneven body rows into table topology; the implementation terminates the table and rescans the row as normal Markdown.
- GFM supports escaped pipes in table text; the implementation rejects such rows.

These are the correct kind of conservative fallback for now, but they must not be forgotten when table editing/product behavior begins.

### 4. P2 — table cells are entirely literal, including valid inline markup

Suppressing inline parsing is a defensible scanner-only decision because lexical row splitting cannot yet represent cell-local inline ownership. However, this means even simple `**bold**`, links, or code spans in cells do not project. That is far from Typora behavior and should be a first-order requirement for the future table-widget/model slice, not an incidental backlog item.

### 5. P3 — mixed ordered-list state handling contains an internal inconsistency

`MixedPrefix` carries `outer_list_frame` for ordered or unordered `- > quote` forms, but the state installation condition still checks specifically for an outer `UnorderedList`. Arbitrary mixed continuation is explicitly unsupported, so current user-visible impact is limited; nevertheless this is exactly the kind of inconsistency that will produce incorrect container state when mixed continuation is expanded.

### 6. P3 — YAML unclosed behavior must be revisited when thematic breaks exist

Currently a document-start `---` consumes to EOF when no closing delimiter exists. That is an explicit narrow decision, but once thematic breaks are implemented, a lone document-start `---` becomes ambiguous. The precedence/interaction should be re-specified rather than accidentally inherited.

### 7. P3 — reference oracle artifacts are still not executable differential gates

The ordered/container/table oracle scripts and outputs are valuable review artifacts, but they are not automatically compared in CI/tests. The current executable Rust tests encode expectations manually. That is acceptable at this stage, but the oracle loop will become fragile as the grammar matrix grows.

## Assessment

Phases 25–27 are collectively accepted as a scanner baseline expansion, with one important correction required: the ordered-list paragraph-interruption/start-number rule is a real false positive and should be fixed before further ordered-list behavior is built. YAML is accepted as a narrow raw block. Tables are accepted only as scanner/canonical ownership infrastructure, not as table support in the user-facing Typora sense.

The phase-28 shift to custom surface product integration is appropriate. After that slice, the next scanner correction should prioritize the ordered-list interruption regression rather than adding new syntax surface.
