# Review: real IME + applied damage decision gate phase 16 (`49a66b3`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commit: [`49a66b3`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/49a66b324f6498f6c5e8cc915d5068bfbc4b44e6) — real IME and damage text-surface gate

## Scope

Review phase 16 as a native text-surface decision gate: real macOS Pinyin evidence, cancellation correctness, keyboard/mouse selection direction, applied visual damage in `NSTextStorage`, and the resulting hybrid decision about projected `NSTextView` versus custom TextKit/NSView.

## Validation performed

- Reviewer-run `cargo test`: pass — 6/6 FFI tests and 12/12 spec/projection tests.
- Reviewer-run `cargo fmt --check`: pass.
- Reviewer-run `cargo clippy --all-targets -- -D warnings`: pass.
- Reviewer-run `platform/macos-spike/Scripts/build-and-test.sh`: pass; Swift build and command-line integration self-test passed.
- Reviewer inspected `real-ime-probe.log`, `projection-ui-probe.log`, `mouse-direction-probe.log`, and `real-ime-candidate.png`.

## Positive observations

- The real IME evidence is materially stronger than prior phases: the probe selects the actual macOS Simplified Chinese input source, uses GUI-driven keyboard events, and the screenshot shows a real candidate window.
- The real-IME log distinguishes canonical source, visual storage, marked range, transaction count, surface input events, and damage application. That is the right evidence shape.
- The Escape cancellation finding is architecturally important: macOS Pinyin sends empty `setMarkedText` with `replacementRange=NSNotFound`, not a clean unmark-only cancellation. The implementation now treats empty marked text during active composition as cancellation.
- The post-cancel digit input regression is meaningful: ordinary input after cancellation appears as a normal Rust `edit` transaction rather than a stale composition commit.
- Keyboard shift-extension direction is now causally tracked rather than only inferred from range mutation.
- `renderFromCore` now genuinely applies narrow `NSTextStorage.replaceCharacters` damage for ordinary edits instead of always replacing the whole attributed string.
- The hybrid decision is reasonable and evidence-based: projected `NSTextView` can continue for narrow spikes, but custom TextKit/NSView is required before product-direction editing.

## Findings

### 1. P1 — mouse drag selection direction remains a product blocker

The mouse evidence is negative evidence only. `mouse-direction-probe.log` contains a mouse-down anchor but no useful drag direction sequence; the implementation itself acknowledges that `NSTextView` modal mouse tracking hides reliable drag callbacks. This is not a minor missing feature: direction-aware mouse selection is fundamental for a text editor. It strongly supports the custom-surface migration decision, but phase 17 must prove mouse/selection ownership there.

### 2. P2 — IME commit still requires full-storage fallback

Both document-end and strong-content IME commits use `applied-visual-damage mode:full-storage-diverged`. The reason is understood: AppKit mutates marked visual storage before the core transaction. Nevertheless, this means the narrow damage mechanism is not proven for one of the most important editing paths. It also reinforces that `NSTextView` is fighting the projection model during composition.

### 3. P2 — input-method-owned replacement ranges remain unobserved

In the real Pinyin log, replacement ranges are consistently `NSNotFound`. Programmatic probes cover explicit non-end replacement ranges, but no real input-method-generated complex replacement range has been observed. The composition lifecycle is therefore still only partially validated.

### 4. P2 — narrow damage is not yet proven around non-ASCII editing

The visual damage measurement operates on UTF-8 bytes and converts/slices with validation. That is safe, but the successful narrow-damage evidence is mainly ASCII insertion/deletion and delimiter visibility changes. Unicode composition commits fall back to full storage. There is no strong evidence yet for narrow damage around ordinary CJK/emoji insertion, combining sequences, or grapheme-boundary edits.

### 5. P3 — attributes are still reapplied over the full visual range

Even when text damage is narrow, the implementation resets base attributes over the full visual range and reapplies all projection attributes. This is acceptable in the spike, but it means the performance/incremental-layout claim must remain narrow: text mutation is incremental in some paths, attribute/layout invalidation is not yet proven incremental.

### 6. P3 — keyboard direction tracking is still a partial state machine

The implementation tracks shift+arrow direction causally, which is useful. It does not yet cover shift+home/end, command-modified movement, word/line selection, mouse selection, menu selection, or selection after undo/paste. This is appropriate for the spike but reinforces that a real selection state machine belongs in the custom surface.

## Assessment

Phase 16 is accepted as a successful decision gate. It provides credible real-IME evidence for the first time and turns several vague risks into concrete architectural facts:

- cancellation can be handled, but real IME lifecycle is messier than `unmarkText`;
- ordinary narrow damage is possible in projected `NSTextView`;
- IME commit still forces full-storage fallback;
- mouse direction is not reliably available from `NSTextView` subclass callbacks;
- custom TextKit/NSView is therefore the necessary product-direction surface.

The hybrid conclusion is correct. Phase 17 should proceed exactly as a minimal custom TextKit/NSView input-surface spike, and it must reproduce the current matrix before any Markdown parser expansion or product UI work resumes.
