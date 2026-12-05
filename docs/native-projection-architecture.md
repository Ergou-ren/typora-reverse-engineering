# Native projection/text-surface architecture spike

> **已被取代（2026-12-05）**：本文档属于"macOS 原生 + Rust 共享核心"路线，该路线已被 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md) 取代，仅作为历史记录保留。

Phase 14 replaces the phase-13 visual hack with a real projected-storage experiment. The Rust core remains the canonical Markdown authority; the native text view stores only derived visual text.

## Phase 15 input/affinity hardening results

Phase 15 tightened the spike contract in four ways:

1. Partial strong-content deletion no longer inherits a hidden closing delimiter through end-boundary affinity. For idle `hello **bold** after`, visual `7..10` (`old`) maps to canonical `(9,12)`, not `(9,14)`. Visual `6..10` (all visible `bold`) still expands to `(6,14)` so both hidden delimiters are owned. A visual range that crosses into or out of visible strong content without covering all of it returns projection error `-5` (`HiddenSyntaxOwnership`) instead of silently corrupting syntax. This is a conservative spike rule; structural multi-range deletion is future work.
2. Platform UTF conversion rejects surrogate-pair interiors and grapheme-cluster interiors rather than rounding them silently. Valid post-emoji boundaries remain accepted. Grapheme-cluster editing semantics beyond rejection are not implemented.
3. Programmatic IME evidence now covers multi-stage marked text updates, commit in the middle of ordinary text, commit inside strong content, commit after CJK/emoji text, cancellation, non-end replacement ranges, and inverse undo. Marked updates produce no canonical transaction; commit produces exactly one transaction; adapter-initiated cancellation restores canonical/visual state without pollution.
4. A narrow visual-damage measurement prototype records common-prefix/suffix UTF-8 damage bounds for reprojection. It is measurement evidence, not an incremental renderer.

Real hardware/input-method automation is still not proven in this VM. The probe uses AppKit `NSTextInputClient` methods directly. One important platform finding is that programmatic `unmarkText` behaves like finishing/retaining composition in this environment rather than a guaranteed cancellation signal; the spike therefore models cancellation explicitly in the adapter after clearing marked text, and real IME cancellation remains a hard validation gate.

## Source-covering projection contract

`core::Projection` is now a source-covering span stream plus derived visual text:

- every nonempty canonical byte range `[canonical_start, canonical_end)` is covered exactly once, in ascending order;
- the first span starts at byte 0 and the last span ends at the canonical source length;
- all end offsets are exclusive UTF-8 byte offsets;
- every span also has `[visual_start, visual_end)` UTF-8 byte offsets in the projected visual text;
- visible spans copy their canonical bytes unchanged into visual text, so visual and canonical lengths are identical inside a visible span;
- hidden spans have an empty visual range (`visual_start == visual_end`) and no bytes in visual text;
- `block_index == usize::MAX` means bytes not owned by a scanned block, currently inter-block blank lines.

Roles in the narrow slice are:

- `Text` — ordinary visible content;
- `StrongOpen` / `StrongContent` / `StrongClose` — non-nested `**bold**` structure;
- `BlockMarker` — heading/list/quote/fence/indented-code prefix bytes; these are explicitly owned but currently remain visible in the spike;
- `Blank` — whitespace-only blank-line bytes outside block ownership;
- `LineEnding` — newline bytes, including CRLF as a structural line ending while preserving exact `\r\n` bytes.

A caret-dependent projection is computed from a canonical UTF-8 caret offset. Strong delimiters are `HiddenWhenIdle` when the caret is outside the strong construct and `ExpandedAtCaret` when inside it. Reprojection is therefore part of selection/caret handling, not a style-only operation.

The projection is still a narrow-slice contract, not a full Markdown token tree. It is sufficient to test hidden syntax ownership without pretending that the scanner is complete.

## Offset and mapping rules

Core document/edit offsets are canonical UTF-8 byte offsets. AppKit selection offsets are visual UTF-16 offsets. The adapter performs two explicit conversion steps:

```text
visual UTF-16 range
→ visual UTF-8 byte range in projected text
→ canonical UTF-8 byte range through Rust projection mapping
→ Rust edit transaction
→ reprojection
→ canonical UTF-8 caret/selection mapped back to visual UTF-8
→ visual UTF-16 caret/selection restoration
```

At a visual boundary adjacent to hidden syntax, visual-to-canonical mapping prefers the following visible span. Therefore:

- the visual start of `bold` in idle `hello bold` maps after the hidden opening `**`;
- a visible suffix after the strong construct maps after the hidden closing `**`;
- at end of visual strong content with no following visible suffix, the end maps before the hidden closing delimiter.

This is a deterministic spike affinity rule, not final Typora-compatible cursor affinity. Phase 15 adds a heuristic forward/backward active-end model: if selection extension keeps the start fixed, the end is active; if it keeps the end fixed, the start is active. `NSTextView.selectedRange` still does not expose true direction, so this inference is incomplete and must be replaced or validated with real input events. Grapheme-interior positions are rejected rather than rounded.

### Structural hidden-syntax ownership

Plain point mapping is not enough for deletion. If idle hidden delimiters are absent from visual storage, selecting exactly the visible word `bold` must not leave dangling `**` bytes. The core therefore exposes `canonical_range_for_visual_range`: when the visual range covers all visible content of an idle-hidden strong construct, the canonical edit range expands to own both hidden delimiters. Partial content selections do not expand. This is validated in Rust, FFI, and Swift integration tests.

## macOS projected `NSTextView` spike

`platform/macos-spike` now uses projected storage:

- idle visual text for `hello **bold**` is `hello bold`;
- `**` is not present in idle `NSTextView` text storage, copy, or accessibility textual representation;
- moving the caret into strong content reprojects the storage to `hello **bold**` with visible delimiters;
- canonical Markdown remains in Rust and still contains `hello **bold**` throughout;
- user edits are never applied by privately editing the visual string and inferring canonical source afterward.

The standard edit path intercepts `NSTextViewDelegate.shouldChangeTextIn`, maps the visual range to canonical bytes, applies a Rust transaction, reprojects, and restores selection. Undo applies the inverse transaction through the same core-authority path and then reprojects.

Selection preservation improved during the spike: non-collapsed selections are mapped through canonical endpoints and restored after reprojection. Phase 15 adds heuristic direction inference for the active end, but true anchor/direction ownership is still limited by `NSTextView.selectedRange` and remains a custom-surface/input-event design concern.

## IME / marked-text result

The spike includes a `ProjectedTextView` subclass that intercepts `setMarkedText` and `insertText`:

- `setMarkedText` records the canonical replacement range and allows the marked text to exist temporarily in visual storage;
- the marked text is not committed to canonical source;
- `insertText` first creates the Rust transaction for the committed string, lets AppKit consume/clear the marked-text state without creating a second canonical edit, then reprojects;
- this avoids the duplicated composition transaction observed in the first implementation.

Automated evidence in `evidence/macos-native-spike/projection-ui-probe.log` shows:

```text
marked-visual      ... textzhong
committed-visual   ... text中
committed-canonical ... text中
undo-visual        ... text
undo-canonical     ... text
```

This is meaningful programmatic input-client evidence. Phase 16 adds real-system IME evidence using the macOS Simplified Chinese input source `com.apple.inputmethod.SCIM.ITABC`, selected inside the spike process with `--use-pinyin`, with keyboard events driven through the GUI rather than direct `setMarkedText` calls. Evidence is in `evidence/macos-native-spike/real-ime-probe.log` and `real-ime-candidate.png`:

- real IME multi-stage composition at document end: marked visual text changed while canonical source and transaction count stayed unchanged;
- real IME commit at document end: one core transaction;
- real IME composition inside strong content: canonical `**` structure was preserved;
- real Escape cancellation: macOS sent empty `setMarkedText` with `replacementRange=NSNotFound`, not a useful unmark-only lifecycle; the spike now treats empty marked text during an active composition as cancellation, clears controller state, and restores canonical/visual state without a transaction;
- post-cancellation ordinary digit input: routed as a normal Rust `edit` transaction, proving that cancellation state did not remain latched;
- keyboard shift-extension: adapter-level direction tracking recorded `backward/keyboard` and `forward/keyboard`.

Classification boundary: explicit non-end replacement ranges and hidden-delimiter boundary cases are still programmatic `NSTextInputClient` evidence rather than real input-method-generated replacement ranges. Real macOS Pinyin generally passes `NSNotFound` replacement ranges in the observed cases.

## Copy/accessibility ownership evidence

The automated UI probe records textual representation directly rather than relying only on screenshots:

- idle visual storage: no `**`;
- idle `accessibilityValue()`: no `**`;
- idle pasteboard copy: no `**`;
- caret-expanded visual/accessibility storage: intentionally contains `**`.

Selecting all moves the active selection endpoint outside the strong construct, so the probe reprojects idle before copying. The expanded-copy line therefore also lacks `**`; this is expected under the current caret/selection visibility rule and documents how selection changes projection state.

## `NSTextView` versus custom TextKit/NSView

Two routes were compared in spike form.

### A. Projected `NSTextView` subclass

Evidence: full GUI probe, editing, selection, pasteboard/accessibility, programmatic marked text, undo.

Advantages:

- native editing, selection, accessibility, pasteboard, and text-system behavior arrive mostly for free;
- projected storage successfully removes idle hidden syntax from copy/accessibility;
- existing delegate/input-client hooks were sufficient for the narrow composition probe.

Limitations:

- full-string replacement after every edit/selection-driven reprojection;
- selection direction/affinity is not represented well;
- input-method-generated complex replacement-range behavior is unproven because observed Pinyin events use `NSNotFound` replacement ranges;
- text storage still performs normal TextKit layout for bytes whose visibility can change, so reprojection is a storage mutation rather than a pure layout operation;
- mouse drag selection direction is not reliably observable: `NSTextView.mouseDown` performs modal drag tracking, the subclass did not receive useful `mouseDragged` callbacks in the probe, and direction fell back to heuristic (`evidence/macos-native-spike/mouse-direction-probe.log`);
- block-level custom layout, inline widgets, applied large-document damage optimization, and scrolling performance are not validated.

### B. Custom TextKit/NSView input surface

Evidence: `CustomTextKitInputSurface` now has automated and real-IME probes. It owns projected `NSTextStorage`, draws through `NSLayoutManager`, implements `NSTextInputClient` marked/commit callbacks explicitly, tracks selection direction/mouse hit-testing itself, applies narrow visual damage, and exposes basic copy/accessibility evidence. The detailed phase 17 decision record is `docs/custom-text-surface-spike.md`.

Advantages:

- input ownership and projection ownership are architecturally clean;
- visual storage never needs to contain canonical hidden syntax;
- custom glyph/layout ownership can eventually represent true zero-width syntax, widgets, and block layout;
- adapter can control exactly when marked text affects canonical state.

Limitations:

- selection geometry, accessibility, scrolling, hit-testing, editing commands, undo integration, and pasteboard behavior must be implemented manually;
- the prototype is intentionally not an editor; although real IME and mouse/keyboard direction are now validated, marked-text rendering, multi-line selection geometry, scrolling, paste, and full accessibility remain incomplete;
- correctness cost is high because many behaviors that `NSTextView` supplies must be recreated.

### Decision evidence

Phase 16 decision was **C — hybrid**. Phase 17 sharpens the product-direction decision: **custom TextKit/NSView is now the preferred product-direction prototype**, while projected `NSTextView` remains a reference/regression comparison. Do not expand editor features until the custom surface blockers listed in `docs/custom-text-surface-spike.md` are addressed.

Evidence supporting short-term `NSTextView` continuation:

- real macOS Pinyin composition/commit/cancellation now works without canonical pollution or latched composition state;
- keyboard shift-extension direction can be tracked causally at adapter level;
- ordinary insertion/deletion now applies narrow `NSTextStorage` damage instead of blind full-string replacement (`applied-visual-damage mode:narrow` in the probe);
- caret expansion/collapse often applies narrow bounds, and unchanged visual projections are `no-content-change` rather than text mutations;
- idle copy/accessibility ownership remains correct.

Evidence preventing `NSTextView` from being accepted as final product architecture:

- composition commits still use `full-storage-diverged` fallback because AppKit mutates marked text outside projection control before the core transaction is applied;
- mouse drag direction is hidden inside `NSTextView` modal mouse tracking and cannot be recovered reliably from subclass callbacks;
- true input-method replacement-range behavior remains unobserved;
- hidden syntax visibility still requires changing text storage rather than layout-only presentation.

Migration boundary: use projected `NSTextView` only while validating core projection/editing semantics. Before implementing product editor features, widgets, complex block layout, or robust large-document editing, build the minimal custom TextKit/NSView input surface slice: projected storage, explicit input-context lifecycle, keyboard/mouse selection state machine, damage application, accessibility, copy/paste. If that slice cannot reproduce the current real IME and copy/accessibility matrix, the architecture must be reconsidered before feature expansion.

## Phase 16 applied damage prototype

`renderFromCore` no longer blindly calls `setAttributedString` for every update. It computes common prefix/suffix visual UTF-8 damage, converts those bounds to UTF-16, applies `NSTextStorage.replaceCharacters` for the narrow replacement, then reapplies attributes. Probe evidence records canonical caret, visual UTF-8 damage, applied UTF-16 storage range, and mode. Ordinary ASCII insertion/deletion and post-cancellation input use narrow damage; unchanged caret-only projections use no content mutation; IME commits currently fall back to full storage because AppKit has already mutated visual storage for marked text. This is a mechanism prototype, not a large-document performance validation.

## FFI/API hardening contract

The C ABI now documents that document handles are neither thread-safe nor reentrant: the adapter must serialize calls on each handle. Projection role and visibility numeric values are stable ABI meanings, not ad-hoc Swift constants. The adapter-level UTF conversion policy is strict rejection for surrogate-pair interiors and grapheme-cluster interiors; unsupported grapheme editing is explicit rather than silent rounding. The ABI remains intentionally small and does not use UniFFI.

## Scanner/specification backlog from reviews

Phase 14 intentionally did not generalize the parser. The following review findings are explicit backlog items for future spec corpus/core work:

- fenced-code closing length and info-string ownership;
- indented/empty ATX heading edge cases;
- line-like versus structural container block representation;
- realistic Markdown edit corpus across block boundaries and reclassification;
- document-start whitespace-only blank representation;
- editable blank regions and nested list/quote/container ownership;
- API documentation for line indices, final caret affinity, true selection direction, and grapheme editing semantics;
- large-document/incremental projection performance.

Implemented in this phase as a small scanner decision: CRLF is recognized structurally as a line ending while canonical `\r\n` bytes round-trip exactly.
