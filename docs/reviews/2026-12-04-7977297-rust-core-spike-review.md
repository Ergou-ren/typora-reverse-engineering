# Review: native shared core architecture + Rust spike phase 12 (`7977297`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commit: [`7977297`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/79772978f7a98410b2519fd60a19d74a4965e33c) — native shared core architecture spike

## Scope

Review the new architecture document, independent Rust crate in `core/`, and initial platform-independent specification corpus in `spec/`. This phase is intentionally a narrow vertical core spike, not a production Markdown parser, not a macOS app, and not an FFI implementation.

## Validation performed

- Reviewer-run `cargo test`: pass, 7/7 integration test groups.
- Reviewer-run `cargo fmt --check`: pass.
- Reviewer-run `cargo clippy --all-targets -- -D warnings`: pass.
- Reviewer temporary edge probes confirmed the current behavior for CRLF, indented/empty ATX headings, and fence closing edge cases; temporary probe file was removed after use.
- Inspected `docs/native-core-architecture.md`, `core/src/lib.rs`, `core/tests/spec_corpus.rs`, and all `spec/` fixtures.
- Web regression was not independently rerun for this review because the commit is additive outside the Web implementation; the development session reports `npm test` 150/150, lint pass, and build pass.

## Positive observations

- The architecture document matches the user's approved direction: shared Rust core plus native platform adaptation layers, macOS first, no Qt, and no browser/WebView final state.
- The core crate is genuinely independent: no external crate dependencies and no DOM/ProseMirror/AppKit/Electron coupling.
- UTF-8 byte offsets are explicit, edit endpoints are validated as UTF-8 boundaries, and malformed ranges return structured errors rather than panicking.
- Canonical roundtrip is inherently strong because the document stores exact source text and serialization returns it unchanged.
- The initial scanner covers the selected vertical slice: paragraphs, ATX headings, unordered list items, quotes, fenced code, and indented code with blank/whitespace-only continuation.
- The edit transaction returns a real inverse edit, and the spec tests verify undo inversion, including one non-ASCII insertion.
- The specification corpus is platform-independent and avoids Web/ProseMirror/DOM concepts, which is the right direction.

## Findings

### 1. P2 — projection is not yet renderer-sufficient

`Projection` currently contains only recognized strong spans. It omits ordinary text spans, block marker/prefix spans, blank lines, whitespace-only lines, and large parts of canonical source coverage. Blocks themselves also skip blank lines. As a result, a native renderer cannot render the document from projection alone; it must combine raw source access with ad-hoc inference around the sparse spans.

This is acceptable for the narrow Rust spike, but the phase-13 macOS spike must not silently bake in an ad-hoc renderer contract. Either the projection should become a source-covering tree, or the architecture should explicitly define a lower-level “source + syntax overlay” rendering contract.

### 2. P2 — CRLF line-ending semantics are currently wrong/undefined

The scanner splits only on `\n` and leaves `\r` in line content. Reviewer probe: parsing `"para\r\n\r\nnext"` produces three `Paragraph` blocks because the CRLF blank line is not recognized as blank. Canonical bytes are still preserved, but scanner semantics are wrong for a common Markdown encoding, especially for a core intended to support Windows later.

The core does not need to normalize CRLF; it should recognize CRLF structurally while preserving original bytes exactly. This needs an explicit spec case and scanner decision.

### 3. P3 — fenced-code closing semantics are too permissive

Reviewer probes confirmed two CommonMark ownership mismatches:

- `"````\ncode\n```\nmore\n"` is scanned as a fenced block closed by the shorter triple-backtick line, followed by a paragraph. A three-backtick line should not close a four-backtick opening fence.
- `"```\ncode\n``` info\nmore\n"` is scanned as closed by ```` ``` info ````. A backtick closing fence with an info string should not close the block.

These are acceptable omissions for the initial narrow slice only if tracked explicitly; they should become corpus cases before broader Markdown parity work.

### 4. P3 — ATX heading recognition is narrower than the documented scanner implies

Reviewer probes confirmed:

- `"  # Hi"` is currently `Paragraph`, although up to three leading spaces are valid before an ATX heading.
- `"#"` is currently `Paragraph`, although an empty ATX heading is valid Markdown.

This may be an intentional narrow-slice omission, but the architecture currently says “ATX headings” without documenting these restrictions. Either implement them or record the exact subset.

### 5. P3 — block granularity is line-like rather than structural Markdown containers

Consecutive paragraph lines, list items, and quote lines are represented as separate per-line blocks, while blank lines have no block representation at all. This is enough for the current tests, but it is not yet a Markdown container/block ownership model. The architecture should clarify whether `Block` means a structural Markdown block, a line leaf, or a temporary scanner artifact before native selection/editing semantics are built on top of it.

### 6. P3 — edit corpus is too shallow to prove command behavior

`spec/edit-cases.txt` contains four single-line pipe-delimited cases. They verify byte replacement and inversion, but not edits inside realistic Markdown structures, newline insertion/deletion, block boundary transitions, whitespace preservation after edits, scanner reclassification, or projection changes after edits. This is fine as a smoke corpus, but it should not be treated as meaningful behavioral migration yet.

### 7. P3 — public API boundary semantics need documentation before FFI stabilization

`Block.end` appears to be an exclusive byte end while `line_end` is an inclusive line index, but this is not documented in the API. Projection visibility also mixes state and interpretation (`HiddenWhenIdle` versus `ExpandedAtCaret`) without a precise rendering contract. These details are manageable inside Rust tests, but must be explicit before freezing a C ABI.

## Recommended follow-up ordering

1. Continue phase 13 macOS spike, but treat projection contract definition as part of the spike rather than an afterthought.
2. Add spec cases for CRLF preservation/scanning, fence closing length/info-string ownership, indented and empty ATX headings, multi-line paragraph/list/quote ownership, and realistic Markdown edits.
3. Do not expand the Rust scanner broadly before the native spike validates FFI, caret/selection conversion, editing, projection rendering, and undo.
4. Keep the Web implementation frozen; use it only to mine additional platform-independent behavioral cases.

## Overall assessment

Phase 12 is accepted as an initial architecture and Rust vertical-slice spike. It successfully establishes the right direction and a clean, testable crate boundary, but it should be understood as a skeleton rather than a validated Markdown core. The most important near-term architectural risk is not FFI mechanics; it is whether projection/block representation can become renderer- and selection-sufficient without sacrificing exact canonical source preservation.
