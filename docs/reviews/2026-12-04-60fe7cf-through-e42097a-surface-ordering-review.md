# Review: scrolling/viewport surface evidence and ordered-list interruption correction phases 28–29

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commits:

- [`60fe7cf`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/60fe7cf993577160fe84ed8f00fffa56b4a58e6f) — custom surface scrolling viewport evidence
- [`e42097a`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/e42097a208d5c3f25c0c9a23ca7ca66ce4957387) — ordered-list paragraph interruption correction

## Scope

Review phase 28 as a custom TextKit/NSView product-integration slice covering scrolling/viewport correctness and surface-level hidden-boundary selection evidence, plus phase 29 as the small scanner correctness correction required by the phase 25–27 cumulative review.

## Validation performed

Reviewer validation at `e42097a`:

- `cargo test`: pass — 9/9 FFI tests and 65/65 spec/projection tests.
- `cargo fmt --check`: pass.
- `cargo clippy --all-targets -- -D warnings`: pass.
- `platform/macos-spike/Scripts/build-and-test.sh`: pass.
- Reviewer independently reran the custom surface automated probe; it completed with `ui-probe=DONE`.
- Reviewer inspected the scroll probe log, scrolled-selection screenshot, surface implementation, ordered-list interruption diff, and oracle updates.

## Positive observations

### Phase 28 — custom surface scrolling/viewport

- The custom surface is now embedded in a real `NSScrollView`, and the TextKit container uses unbounded height. This is materially closer to a real editor than the prior fixed-viewport spike.
- Document height is derived from layout rather than hard-coded content height; the probe shows the document growing to 632px while the viewport remains 498px.
- Scroll offsets are included in hit-testing evidence: at scroll y=160 a viewport point maps to visual index 102, while at scroll y=420 the same viewport point maps to index 225. This directly addresses the previous fixed-viewport uncertainty.
- Scrolled programmatic mouse down/drag exercises the same hit-testing path as the real mouse handlers and produces a multi-line forward selection with correct copy text (`ne 5\nline 6\nline 7`).
- Programmatic IME composition at a scrolled insertion point commits at the correct document location with narrow visual damage.
- Surface-level inline-code ownership evidence is important: selecting visible `code` copies `code`, deletion owns the complete hidden-backtick construct, and inverse undo restores exact canonical bytes.

### Phase 29 — ordered-list interruption correction

- The phase 25–27 review's P1 false positive is fixed: `paragraph\n2. item` no longer creates an ordered list, while `paragraph\n1. item` does.
- The implementation intentionally avoids pretending that line-like paragraph leaves are a full multi-line paragraph AST.
- The oracle matrix now pins `1.` interruption, non-`1` non-interruption, and blank-boundary behavior; executable edit/inverse tests cover rescanning after changing `2.` to `1.`.

## Findings

### 1. P2 — resize evidence is programmatic manipulation, not real live-resize behavior

`probeResizeViewport` directly mutates the scroll view frame, TextKit container width, document frame, and layout. That is useful evidence that the geometry math can be correct, but it is not proof that real window resizing drives the same update path. There is still no clearly implemented automatic responsive layout contract for live user resizing.

Scrolling/viewport should therefore be considered **correct for the narrow probe**, not product-complete responsive layout.

### 2. P2 — width/layout synchronization is manual and magic-number based

The probe computes container width with constants such as `width - 48` and document width as `containerWidth + 8`; the initial surface/container widths also do not naturally fill the scroll viewport. This is acceptable for a spike but is not a robust layout ownership model. A real surface needs one clear owner for viewport width, text container width, insets, document frame width, and live resize invalidation.

### 3. P3 — scrolled mouse evidence is indirect rather than real event-stream evidence

The probe calls `probeViewportMouseDown/Drag`, which then call the same internal handlers used by real mouse events. That is reasonable automated evidence, but it is weaker than actual `NSEvent` stream evidence involving scrolling, drag autoscrolling, and mouse-up state. It should not be overread as full mouse-input product validation.

### 4. P3 — scrolled IME evidence does not advance the replacement-range contract

The scrolled IME probe is programmatic and uses the surface's synthetic marked-range model. It validates insertion geometry, not complex input-method replacement semantics. Real Pinyin was not rerun in this phase, and non-`NSNotFound` replacement behavior remains unobserved/rejected.

### 5. P3 — screenshot generation is not fully reproducible from the probe path

The probe writes `/tmp/custom-scrolled-selection.png`; the repository evidence file exists, but the probe itself does not write directly to the repository evidence path. This is minor but makes evidence regeneration less deterministic.

### 6. P3 — ordered interruption correction is necessarily narrow

`paragraph_open` is a boolean scanner context, not a real paragraph model. That is appropriate for this correction, but it means full interruption behavior across HTML blocks, Setext/thematic breaks, container laziness, and multi-line paragraph structure remains open. The fix should be treated as closing the reviewed false positive, not completing CommonMark interruption semantics.

## Assessment

Phase 28 is accepted as a meaningful custom-surface integration step: scrolling is no longer purely hypothetical, and the hidden-ownership matrix now has surface-level evidence. However, scrolling/viewport is not yet product-complete because real resize behavior, layout ownership, autoscrolling, and true event-stream evidence remain open.

Phase 29 is accepted as a correct narrow regression fix. The ordered-list P1 from the scanner cumulative review is closed. The phase-30 focus on canonical copy/paste flavor is appropriate.
