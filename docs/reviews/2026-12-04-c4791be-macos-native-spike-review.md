# Review: macOS Swift/AppKit native editor spike phase 13 (`c4791be`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commit: [`c4791be`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/c4791beff8e5643c628b36f9acb7a17fbc2ab36e) — macOS native editor spike

## Scope

Review the first vertical native spike: Rust core C ABI, handwritten Swift wrapper, one-window AppKit `NSTextView`, UTF-16/UTF-8 conversion, core-authority edit transactions, minimal inverse undo, and idle-hidden/caret-expanded strong delimiters. This is not a product app shell or final editor architecture.

## Validation performed

- Reviewer-run `cargo test`: pass — 5/5 FFI contract tests plus 7/7 spec corpus test groups.
- Reviewer-run `cargo fmt --check`: pass.
- Reviewer-run `cargo clippy --all-targets -- -D warnings`: pass.
- Reviewer-run `platform/macos-spike/Scripts/build-and-test.sh`: pass; Swift build completed and `macos-spike --self-test` printed PASS.
- Reviewer inspected both GUI screenshots. They do show `hello bold` without visible delimiters in the idle capture and orange visible `**` delimiters in the caret-expanded capture.
- Reviewer inspected FFI Rust exports, C header, Swift wrapper, offset conversion, self-test, architecture documentation, and GUI evidence log.

## Positive observations

- The spike genuinely avoids browser technology: no Qt, WebKit, WKWebView, Electron, or DOM dependency in the native path.
- The FFI boundary is unusually explicit for an early spike: pointer+length UTF-8 strings, opaque document ownership, exact-once buffer free functions, stable numeric error codes, and capacity-based projection writes.
- FFI tests cover invalid UTF-8, invalid edit ranges, non-boundary UTF-8 offsets, insert/delete/replace, inverse replacement bytes, and projection visibility states.
- The Swift wrapper correctly treats Rust as canonical authority for command-line editing operations; inverse transactions restore exact source in the self-test.
- UTF-16/UTF-8 conversion is tested around ASCII, CJK, and emoji, which is the right high-risk area.
- The documentation is honest about what is proven and what is not. In particular, it does not overclaim IME, paste, accessibility, copy behavior, performance, or final `NSTextView` suitability.

## Findings

### 1. P2 — the phase-13 rendering approach is a visual proof, not a viable editor text surface

The spike stores canonical Markdown in `NSTextView` and hides `**` only through transparent color/near-zero font size. The GUI evidence confirms the consequence: accessibility still exposes canonical source containing `hello **bold**` even when the delimiters are visually hidden. Hidden syntax also remains present for layout, selection, copy, and text-storage semantics.

This is not a failure of the phase as scoped; it is the most important negative architectural evidence produced by the spike. The approach must not be carried into product UI. Phase 14 correctly needs to validate projected text storage or a custom TextKit surface.

### 2. P2 — native IME/marked-text behavior remains unproven

The original native-editor risk list includes IME as one of the hardest validation points. Phase 13 validates Unicode offset conversion and core insertion, but not a real or simulated native composition lifecycle. This matters because the current implementation rewrites the full text storage during projection refreshes and selection changes; that design may interact badly with marked text. There is no evidence yet either way.

This is already carried into phase 14 and should remain a hard gate before broader Markdown scanner work.

### 3. P2 — full-string refresh is acceptable proof-of-control but not an editing architecture

Every edit refreshes the full canonical string, rebuilds attributes, and restores selection coarsely. `textViewDidChangeSelection` can also rebuild the full attributed string merely to update caret-expanded delimiters. This validates core authority but does not validate performance, damage tracking, IME stability, scroll preservation, or fine-grained TextKit invalidation.

### 4. P3 — UTF offset conversion is only specified at clean boundaries

The self-test covers valid boundary positions around CJK and emoji. It does not define behavior for UTF-16 positions inside a surrogate pair, positions inside extended grapheme clusters, selection affinity, or bidirectional/grapheme caret movement. AppKit normally avoids some invalid positions, but the adapter contract should state whether conversion clamps, rounds, or rejects them.

### 5. P3 — FFI contract still lacks threading/reentrancy and null-result semantics

The ownership contract is good, but the ABI does not yet document whether document handles are thread-confined, whether concurrent projection/edit calls are forbidden, or how allocation failure is distinguished from invalid input when document creation returns null. `projection_span_count` also uses zero both for invalid input and an empty projection. These are acceptable spike simplifications but must be resolved before ABI stabilization.

### 6. P3 — inverse transactions are not yet an undo model

The inverse edit representation works for isolated insert/delete/replace cases, but there is no grouping, coalescing, redo, selection restoration, IME transaction boundary, or interaction with multi-step structural commands. That is correctly documented; it simply should not be mistaken for completion of the undo architecture.

## Assessment of the main architectural question

Phase 13 successfully proves the easier half of the native path:

- Rust can own canonical source;
- Swift can call it through a small C ABI;
- byte offsets and inverse edits can round-trip;
- AppKit can be driven from core projection data.

It does **not** prove the harder half:

- hidden syntax can be owned correctly by the text layout/copy/accessibility system;
- projected visual positions can be mapped safely to canonical source positions;
- native IME can survive projection refresh;
- `NSTextView` is sufficient for the final editor.

That is a useful spike result, not a failure. The key outcome is directional: the transparent-attribute hack should be abandoned, and the next spike must decide between projected text storage and custom TextKit/input-surface architecture.

## Recommended follow-up ordering

1. Proceed with phase 14 as assigned: source-covering projection plus projected native text storage/custom TextKit evidence.
2. Treat copy/accessibility leakage of hidden delimiters and IME/marked-text survival as hard validation gates.
3. Do not expand Markdown scanner parity, app shell, menus, persistence, or modules until those gates produce an architecture decision.
4. Add offset-conversion edge semantics and FFI threading/reentrancy documentation before stabilizing the ABI.

## Overall assessment

Phase 13 is accepted as a successful initial native integration spike with an important negative rendering result. It validates Rust↔Swift FFI and canonical edit authority, while clearly demonstrating that canonical-text-in-`NSTextView` plus transparent syntax attributes is not a viable final hybrid Markdown editor surface.
