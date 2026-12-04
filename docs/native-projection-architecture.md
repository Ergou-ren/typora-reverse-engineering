# Native projection/text-surface architecture spike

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

This is meaningful programmatic input-client evidence, but it is not proof of real input-method behavior. Phase 15 covers multi-stage updates, strong-content composition, non-end replacement ranges, composition after CJK/emoji, and adapter cancellation. Real IME cancellation, input-source switching, and replacement ranges chosen by an actual input method remain open.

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
- real IME cancellation and input-method-chosen complex replacement-range behavior are still unproven;
- text storage still performs normal TextKit layout for bytes whose visibility can change, so reprojection is a storage mutation rather than a pure layout operation;
- block-level custom layout, inline widgets, applied incremental damage, and large-document performance are not validated; phase 15 only measures visual damage bounds.

### B. Custom TextKit/NSView input surface

Evidence: `CustomTextKitInputSurface` compile-time/prototype probe in the command-line self-test. It owns projected `NSTextStorage`, draws through `NSLayoutManager`, and implements `NSTextInputClient` marked/commit callbacks explicitly.

Advantages:

- input ownership and projection ownership are architecturally clean;
- visual storage never needs to contain canonical hidden syntax;
- custom glyph/layout ownership can eventually represent true zero-width syntax, widgets, and block layout;
- adapter can control exactly when marked text affects canonical state.

Limitations:

- selection geometry, accessibility, scrolling, hit-testing, editing commands, undo integration, and pasteboard behavior must be implemented manually;
- the prototype is intentionally not an editor and does not validate real user interaction;
- correctness cost is high because many behaviors that `NSTextView` supplies must be recreated.

### Decision evidence

Continue with **projected `NSTextView`/custom input subclass for the next narrow native iteration**, while designing the abstraction so a custom TextKit surface can replace it. The reason is not that `NSTextView` is final architecture; it is that phase 14 proved it can expose the critical copy/accessibility/edit/IME ownership questions quickly. A custom surface is the likely long-term direction for true layout control, but building it now would spend the next phase reimplementing editing infrastructure before answering remaining projection semantics.

The next architectural gate is real/native IME behavior plus applied incremental/fine-grained reprojection. Programmatic input-client evidence means projected `NSTextView` can continue for one more narrow spike, but full-string visual replacement remains a scaling/IME-stability risk. If real IME or incremental damage requires fighting the text system, custom TextKit should become the main line.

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
