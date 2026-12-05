# Review: shared-core scanner/projection structural expansion phase 19 (`090edd0`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commit: [`090edd0`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/090edd0c17fd9504dcdae10216d6f541c5bd6af5) — scanner structural projection slice

## Scope

Review phase 19 as the first shared-core scanner/projection structural expansion: container metadata for nested unordered lists/quotes, fence and ATX edge semantics, narrow `_emphasis_`, hidden ownership rules, FFI role additions, and adapter compatibility.

## Validation performed

- Reviewer-run `cargo test`: pass — 7/7 FFI tests and 21/21 spec/projection tests.
- Reviewer-run `cargo fmt --check`: pass.
- Reviewer-run `cargo clippy --all-targets -- -D warnings`: pass.
- Reviewer-run `platform/macos-spike/Scripts/build-and-test.sh`: pass.
- Reviewer independently reran the custom surface automated probe; it completed with `ui-probe=DONE` and no conversion errors.
- Reviewer wrote and ran temporary edge probes against the committed Rust crate, then removed the temporary test file.
- Reviewer compared selected edge behavior with the repository's `remark-parse` reference environment.

## Positive observations

- The scanner now has an explicit leaf/container distinction rather than pretending every line is an equivalent flat block. Even though incomplete, this is the right architectural direction.
- `ContainerBlock` exposes canonical byte/line extent metadata, which is necessary for future structural selection/editing.
- Fence semantics are substantially better than the phase 12 skeleton: opening indentation, info-string ownership, closing length, dirty closers, EOF consumption, and literal whitespace-only content are explicit and tested.
- List/quote marker bytes are projected as visible `BlockMarker` spans, preserving the hybrid editor requirement that structural bytes remain owned rather than disappearing implicitly.
- Source-covering projection tests now run across nested/list/fence/ATX/emphasis fixtures.
- `_emphasis_` shares the strong hidden-delimiter ownership matrix in the tested full/partial/crossing cases.
- FFI role values remain small and stable; the custom surface adapter was updated without breaking the existing narrow editing matrix.

## Findings

### 1. P1 — rootless nested list indentation is fabricated and swallows indented code

Reviewer probe of `    - item` at document start produced `UnorderedListItem` with depth 2 and marker ownership of `    - `. The `remark-parse` reference parses this as indented code with content `- item`. Even within the documented two-space nested-list subset, a depth-2 list item should not appear without a parent chain.

The same mechanism also allows skipped nesting levels, e.g. `- parent\n    - grandchild` becomes depth 2 by fabricating the missing depth-1 chain. This is not reliable structural ownership metadata.

### 2. P1 — `_emphasis_` scanning corrupts unsupported double-underscore strong text

Reviewer probe of `__bold__` produced visual text `_bold_` and spans:

- `_` as `EmphasisOpen`
- `_bold` as `EmphasisContent`
- `_` as `EmphasisClose`
- trailing `_` as plain text

The reference parser treats `__bold__` as strong. Since double-underscore strong is intentionally unsupported in this slice, the safe behavior should be conservative literal text, not a malformed emphasis projection. This is exactly the kind of silent inline corruption the core must avoid before adding links.

### 3. P2 — ATX empty closing-sequence edge is incorrect despite the claimed subset

Reviewer probe of `# ###` produced a heading whose content is `###`, with only `# ` as marker. The `remark-parse` reference produces an empty level-1 heading, meaning `###` is the closing sequence. The fixture covers some closing behavior (`## closed ##`) but misses this empty-content case, even though empty headings and closing-sequence ownership are both claimed.

### 4. P2 — container continuation remains heuristic rather than structural parsing

The scanner uses `previous_list_depth`/`previous_quote_depth` line-local heuristics. This is adequate for the happy-path fixture but not for nested container interruption, blank continuation, mixed containers, or list item continuation ownership. Some of this is documented backlog, but the current `ContainerBlock` extents can therefore look more authoritative than they really are.

This should be treated as prototype metadata until container parsing is designed around actual continuation rules.

### 5. P3 — spec coverage still proves the happy path more than edge correctness

The new fixtures are useful, but they mostly encode cases already implemented by the scanner. They do not yet include rootless indentation, skipped list depths, double-underscore strong fallback, empty ATX closing sequences, mixed-container rejection/literals, or delimiter-run adversarial cases. The passing 21/21 count should not be read as Markdown correctness coverage.

## Assessment

Phase 19 is accepted as a useful architectural expansion spike: it establishes container metadata, visible marker ownership, better fence semantics, additional spec corpus, and adapter-compatible inline roles. It is **not** accepted as reliable nested-list or inline delimiter semantics.

The rootless nested-list fabrication and malformed `__bold__` projection should be fixed before or during the inline link slice, because links will add more delimiter ownership complexity on top of the same tokenizer. The ATX empty closing case is smaller but should also become a regression fixture. Broader CommonMark expansion should still not be attempted; the next step should remain narrow, but correctness/conservative-literal behavior is mandatory inside the chosen subset.
