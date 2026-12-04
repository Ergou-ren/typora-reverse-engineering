# Review: custom TextKit/NSView input-surface phase 17 (`374dd99`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commit: [`374dd99`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/374dd992beb4ebc24ac278702258bd9aa39f6055) — custom TextKit input surface spike

## Scope

Review phase 17 as an architecture decision spike: whether a custom `NSView`/`NSTextInputClient` surface can reproduce the projection/editing matrix while solving the two `NSTextView` blockers — hidden mouse drag direction and composition-induced full-storage replacement.

## Validation performed

- Reviewer-run `cargo test`: pass — 6/6 FFI tests and 12/12 spec/projection tests.
- Reviewer-run `cargo fmt --check`: pass.
- Reviewer-run `cargo clippy --all-targets -- -D warnings`: pass.
- Reviewer-run `platform/macos-spike/Scripts/build-and-test.sh`: pass.
- Reviewer independently reran the automated custom UI probe; it completed with `ui-probe=DONE` and reproduced the committed final canonical/visual state.
- Reviewer inspected `custom-surface-ui-probe.log`, `custom-surface-real-ime-probe.log`, both screenshots, and the custom surface implementation.

## Positive observations

- The central architectural claim is supported: custom hit-testing produces causal `forward-mouse` and `backward-mouse` events. This is real progress over `NSTextView`, where drag direction was hidden by modal mouse tracking.
- Real macOS Pinyin evidence shows multi-stage composition inside expanded strong content, candidate commit as one Rust transaction, Escape cancellation through empty marked text, and ordinary post-cancel input as a normal edit.
- Because marked text is not inserted into visual storage, real IME commit uses `custom-applied-damage mode:narrow`; the `full-storage-diverged` fallback from the `NSTextView` spike is avoided.
- Hidden ownership behavior is reproduced in the custom surface: full strong deletion owns both delimiters, trailing partial deletion preserves the closing delimiter, and unsafe cross-hidden deletion fails closed with FFI `-5`.
- Copy/probe-copy/accessibility all avoid idle hidden `**` in the automated matrix.
- The decision to make custom TextKit/NSView the product-direction prototype is justified, but only as a direction decision — not as evidence that the custom surface is already a viable editor.

## Findings

### 1. P1 — marked-text rendering is geometrically incorrect

`CustomTextKitInputSurface.draw` renders marked text with `NSPoint(x:8+CGFloat(activeUTF16)*4, y:26)`. This is not TextKit geometry, does not use the actual caret or replacement range, and is fixed to one line. The committed real-IME screenshot visibly shows blue `zh` floating near the paragraph area rather than inline at the composition point in `hello **bold**`.

The IME transaction/canonical evidence is valid, but the user-facing composition experience is not. Phase 18 must replace this with real inline geometry before any broader editing claims.

### 2. P1 — selection/caret presentation is not yet functional evidence

There is no visible caret drawing. Selection drawing uses one `boundingRect` filled **after** glyph drawing, so even where present it can cover text rather than sit behind it, and it cannot represent multi-line selection geometry. The committed selection screenshot does not provide convincing visible selection/caret evidence.

The causal direction state is real and valuable, but the surface does not yet demonstrate editor-grade visual selection behavior.

### 3. P1 — caret movement is not Unicode/grapheme safe

`moveActive` increments/decrements `activeUTF16` by one UTF-16 code unit. That can enter the interior of a surrogate pair or grapheme cluster. `canonicalCaret()` then silently falls back to canonical offset `0` when strict conversion throws, because errors are discarded with `try? ... ?? 0`. A Unicode-adjacent left/right movement can therefore potentially jump the caret to document start instead of remaining adjacent.

This is a correctness defect, not merely missing polish. It should be fixed with explicit boundary movement policy and non-silent error handling.

### 4. P2 — selection/projection semantics remain underspecified during drag and reprojection

Mouse drag updates `activeUTF16` but does not recompute canonical state or reproject. Hidden-syntax expansion is still driven by a single caret offset, while real editor semantics need to consider the whole selection intersecting hidden syntax. The current implementation may be adequate for the narrow probe but is not yet a defined canonical-selection model.

Likewise, keyboard extension across expansion/collapse is only clamped. Anchor/active canonical identity is not preserved semantically across reprojection.

### 5. P2 — real input-method replacement ranges remain unobserved

In the real Pinyin log, replacement ranges are still `NSNotFound`. Programmatic probes use adapter-supplied replacement ranges, but there is still no evidence for complex replacement ranges generated by the input method itself. `insertText` also ignores `replacementRange` when committing composition, so this lifecycle dimension remains incomplete.

### 6. P2 — paste and real editing-command integration are absent

The custom surface implements copy and probe deletion, but there is no paste path into core, no forward delete, no word/line deletion granularity, no drag-and-drop, no system undo manager integration, and no menu/keybinding integration. These are correctly listed as remaining work, but they mean the surface is not yet a minimal viable editing surface.

### 7. P3 — damage logging and invalidation remain approximate

The log prints `custom-applied-damage mode:narrow utf16:start-end` for the replaced range but omits the replacement end. More importantly, attributes are still reset over the full visual range after each edit. Narrow text mutation is real, but narrow layout/attribute invalidation is not yet proven.

### 8. P3 — probe transaction count is actually undo-stack depth

`transactions` in probe state is `undoStack.count`; undo operations pop the stack and reduce the count. This is useful as inverse-undo depth but misleading as a transaction count. Future evidence should separate total core transactions from undo depth.

## Assessment

Phase 17 is accepted as a successful **architecture-direction** spike. It provides enough evidence that custom TextKit/NSView is the correct product-direction surface: mouse direction is adapter-owned and observable, and IME marked text can be represented without contaminating projection storage.

It is not accepted as evidence that the custom surface is already usable or correct as an editor. The most important gaps are visible caret/selection, correct marked-text geometry, Unicode-safe movement, canonical-selection preservation, paste/delete integration, and scrolling/container behavior. These must be closed before Markdown scanner expansion or product UI work resumes. The already-assigned phase 18 scope is therefore appropriate.
