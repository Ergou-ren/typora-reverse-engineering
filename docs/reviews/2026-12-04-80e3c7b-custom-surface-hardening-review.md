# Review: custom surface editing correctness hardening phase 18 (`80e3c7b`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commit: [`80e3c7b`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/80e3c7b708a886f0ab343ef638d1645d53fd0d42) — custom surface editing correctness hardening

## Scope

Review phase 18 as a correctness-hardening pass over the phase 17 custom TextKit/NSView spike: inline marked-text geometry, visible caret, multi-line selection, Unicode-safe movement/deletion, canonical-selection preservation, paste/delete, hidden-boundary IME, and fixed-container sizing evidence.

## Validation performed

- Reviewer-run `cargo test`: pass — 6/6 FFI tests and 12/12 spec/projection tests.
- Reviewer-run `cargo fmt --check`: pass.
- Reviewer-run `cargo clippy --all-targets -- -D warnings`: pass.
- Reviewer-run `platform/macos-spike/Scripts/build-and-test.sh`: pass.
- Reviewer independently reran the custom automated probe; it completed with `ui-probe=DONE` and reproduced the committed final canonical/visual state.
- Reviewer inspected the phase 18 automated/real-IME logs, visible-caret screenshot, inline-marked screenshot, and implementation.

## Positive observations

- The phase 17 fixed-position marked-text hack is gone. Marked text is now drawn from TextKit caret geometry, and probe states expose `caretRect`, `selectionRects`, and `markedAt`.
- The visible-caret screenshot and geometry log are credible for the narrow document. Strong-line composition records `y=52`; emoji/final-line cases record `y=84`.
- Multi-line selection evidence is materially better: automated and real mouse selection produce per-line rectangles, and selection is painted before glyphs.
- Grapheme-aware movement/deletion is implemented with Swift `Character` boundaries. Automated evidence shows whole-emoji backward/forward deletion rather than surrogate-pair corruption.
- Canonical endpoint preservation is now exercised: the `ol` selection shifts visual indices across strong delimiter expansion while preserving copied text.
- Plain paste, collapsed backward/forward delete, and multi-line selection deletion now route through Rust transactions and inverse undo.
- Hidden ownership did not regress: full deletion owns delimiters, trailing partial deletion preserves closing delimiter, and unsafe cross-hidden deletion rejects with FFI `-5`.
- Real macOS Pinyin evidence remains present for inside-strong composition/commit, document-end cancellation, post-cancel ordinary input, and cross-line mouse drag.

## Findings

### 1. P1 — the composition range contract is still not a real `NSTextInputClient` model

Marked text is overlaid rather than present in visual storage, yet `markedRange()` returns a fake range in visual UTF-16 coordinates (`activeUTF16` plus marked length). That range does not correspond to storage contents. The implementation then validates input-method replacement ranges against this synthetic range and rejects mismatches.

This fail-closed behavior is better than silent corruption, but it is not support for complex IME semantics. Real Pinyin still sends only `NSNotFound`; other input methods may use non-`NSNotFound` ranges. Ordinary `insertText` with no active composition also ignores `replacementRange` entirely. This remains a product-blocking IME correctness gap, even though the narrow real-Pinyin path works.

### 2. P2 — copy/paste currently loses canonical Markdown semantics

Copy writes only projected visual plain text. For example, copying visible `bold` and pasting it back cannot preserve the canonical `**bold**` unless a separate canonical Markdown flavor or equivalent policy exists. Plain paste itself is useful, but the current matrix does not establish a copy/paste round-trip contract for Markdown structure.

This is acceptable for the spike but must be explicit before editor feature expansion is considered complete.

### 3. P2 — long-content evidence does not validate real viewport/scrolling behavior

The text container remains fixed at 720×430 and scrolling is unimplemented. In the long-content state, the end caret geometry degrades to `caretRect=4,4,2,12` because the document end is outside the fixed laid-out region. The y=420 hit-test only proves hit-testing within the fixed container, not that content beyond the viewport is editable or correctly positioned.

Scrolling/container resizing remains a hard product blocker, but it does not need to block core scanner work.

### 4. P2 — selection preservation is opportunistic, not a complete affinity model

Canonical endpoints are stored as optional values and restored only when representable in the new projection. This is a useful improvement over clamping, but hidden-delimiter affinity, direction-sensitive selection expansion, and endpoint behavior when syntax disappears remain underspecified. The single `ol` case is positive evidence, not a complete selection model.

### 5. P3 — candidate-window rectangle is still approximate

`firstRect` uses a hard-coded width of roughly 8 points per UTF-16 unit for marked text rather than measuring the attributed marked string. This may misplace or mis-size the IME candidate window for wide characters, longer compositions, or non-monospaced future typography.

### 6. P3 — narrow damage still coexists with full-range attribute refresh

Text mutations are often narrow, but base attributes are still reset over the full visual range after every render. This remains a mechanism prototype rather than fine-grained layout/attribute invalidation.

### 7. P3 — probe transaction count is still undo-stack depth

`transactions` remains `undoStack.count`; undo reduces it. It should not be interpreted as a cumulative core transaction count. This does not invalidate the canonical evidence because edit/commit events are explicit, but future probes should separate the concepts.

## Assessment

Phase 18 is accepted as a successful hardening spike. It closes the most severe phase 17 demonstration defects: marked-text position is now TextKit-derived, caret/selection evidence is visible and multi-line aware, Unicode movement/deletion is substantially safer, paste/delete exist, and canonical endpoint preservation is at least prototyped.

The custom surface is now credible enough for the narrow correctness matrix. I do **not** agree that another broad surface-polishing phase must precede all core work: scrolling, system undo, full accessibility, paste flavors, and complex IME replacement support are product-integration blockers, but they are not necessary to begin expanding the Rust scanner/projection core. Given the user's priority on the Markdown body and shared core, the next phase should move back to scanner/projection structural expansion while keeping these surface gaps documented as pre-product blockers.
