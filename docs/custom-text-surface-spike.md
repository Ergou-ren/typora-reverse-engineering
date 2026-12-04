# Custom TextKit/NSView input-surface spike

Date: 2026-12-04  
Phase: 17 decision-gate spike

## Scope

This spike implements a minimal custom `NSView` text surface in `platform/macos-spike/Sources/macos-spike/CustomTextKitInputSurface.swift`. It is not a product editor: there is no scrolling virtualization, file IO, menu system, complex typography, or app shell. The purpose is to test whether the product-direction surface can reproduce the narrow projection/editing matrix without inheriting `NSTextView` modal behavior.

The surface owns:

- projected visual text in `NSTextStorage`, laid out through `NSLayoutManager`/`NSTextContainer`;
- canonical Markdown source only through the Rust `CoreDocument` FFI;
- explicit selection state (`anchorUTF16`, `activeUTF16`, `direction`);
- keyboard caret movement, shift extension, mouse down/drag/up hit-testing;
- `NSTextInputClient` marked-text lifecycle;
- pasteboard copy for the current selection and a textual accessibility value;
- inverse-edit undo sufficient to restore canonical source and visual projection.

## Evidence files

- Automated matrix: `evidence/macos-native-spike/custom-surface-ui-probe.log`
- Real macOS Pinyin/input-source matrix: `evidence/macos-native-spike/custom-surface-real-ime-probe.log`
- Real IME candidate screenshot: `evidence/macos-native-spike/custom-real-ime-candidate.png`
- Selection-state screenshot: `evidence/macos-native-spike/custom-selection-state.png`

Evidence levels are distinct:

1. **Real IME**: GUI keyboard input with `com.apple.inputmethod.SCIM.ITABC` selected in the spike process.
2. **Programmatic input-client**: direct `setMarkedText`/`insertText` calls in the automated probe.
3. **Adapter probe**: direct selection/caret helper calls used to expose state transitions.

## What is validated

### Projection-derived visual storage

Idle visual storage is `hello bold` while canonical source remains `hello **bold**`. Automated copy, probe copy, and `accessibilityValue()` all show no idle hidden `**`:

```text
full-strong-copy="bold" probe-copy="bold" accessibility="...hello bold..."
```

When the caret enters strong content, projection expansion is visible and intentional: visual/accessibility text contains `**` because those delimiters are now editable expanded syntax.

### Hidden-syntax ownership

The probe covers deletion/copy ownership with atomic selection state rather than stale post-reprojection coordinates:

- full visible strong content selection copies `bold` and deletes canonical range `31-39`, including both hidden delimiters; inverse undo restores `**bold**`;
- partial end-boundary selection copies `old` and deletes only content bytes, preserving `hello **b**` rather than losing the closing delimiter;
- a selection crossing hidden opening syntax is rejected with Rust FFI error `-5` (`HiddenSyntaxOwnership`) and leaves canonical/visual text unchanged.

This matrix exposed and fixed an adapter bug in the spike: the custom surface initially passed the canonical offset of the active selection endpoint as the projection caret when mapping a range. That made expanded/hidden ownership depend on the endpoint rather than the caret used to generate the projection and could corrupt delimiters. The adapter now passes `currentCaretCanonical`, matching the projection being edited.

### Real IME lifecycle

Real macOS Pinyin evidence covers:

- mouse placement inside strong content, followed by expansion of `**`;
- multi-stage real composition (`z`, then `zh`) with no canonical transaction;
- real candidate commit of `中` inside strong content as exactly one core transaction (`custom-commit-marked 33-33 replacement="中"`);
- document-end composition, Escape cancellation through empty `setMarkedText` with `replacementRange=NSNotFound`, and `custom-cancel-marked` with no canonical transaction;
- post-cancellation ordinary digit input as a normal Rust edit (`custom-edit 66-66 replacement="1"`).

Programmatic evidence supplements this with non-end strong composition and emoji-adjacent composition. Emoji-adjacent input commits after the surrogate-pair emoji without canonical/visual corruption:

```text
emoji-adjacent-commit-state ... "中文 😄中 text"
emoji-adjacent-commit-event=custom-applied-damage mode:narrow utf16:50-50
```

Marked text is overlaid by the custom surface rather than inserted into canonical or committed visual storage. Consequently, composition itself does not dirty the canonical projection, and real IME commits can use narrow damage directly. This is a key architectural advantage over the projected `NSTextView` spike.

### Explicit selection direction and mouse hit-testing

The custom surface records direction causally:

- keyboard shift extension produced `direction=backward`;
- mouse drags produced both `forward-mouse` and `backward-mouse` events with point/index evidence;
- mouse-up no longer fabricates a direction for a zero-width click.

This directly addresses the `NSTextView` blocker where modal mouse tracking hid drag direction from subclass callbacks.

### Narrow damage application

Ordinary insertion, deletion, undo, caret-dependent expansion/collapse, programmatic IME commit, and real IME commit all record `custom-applied-damage mode:narrow` with UTF-16 storage ranges. caret-only reprojection can still recompute projection, but unchanged content is `no-content-change` and expanded delimiters use bounded visual damage. IME commit does **not** require the `full-storage-diverged` fallback needed by the `NSTextView` spike because marked text is not pre-inserted into visual storage.

## Remaining limitations

This spike validates the risk matrix, not a complete text editor.

- Marked-text drawing is still crude overlay positioning; the candidate window is close enough to appear near the caret after `firstRect` conversion, but inline composition rendering is not product quality.
- Selection drawing uses a single bounding rectangle and is not correct for multi-line or complex selections.
- Hit-testing is basic TextKit hit-testing in a fixed-size container; scrolling, fragmentation, heterogeneous line heights, and large documents are unvalidated.
- Accessibility currently exposes a textual value but not the full attributed-string/range/action contract expected from a product editor.
- Copy is implemented for simple string pasteboard copy; paste, rich text, drag-and-drop, spelling, services, and system undo integration are absent.
- Keyboard selection extension across reprojection boundaries is only clamped, not a complete canonical-selection preservation model.
- Custom layout/rendering is visually minimal; bold and expanded delimiters are distinguishable, but typography is not a Typora-like rendering implementation.

## Decision matrix

| Area | Projected `NSTextView` | Custom TextKit/NSView spike |
|---|---|---|
| Real IME composition/commit | Works, but commit needs storage-divergence fallback because marked text enters storage | Works; marked overlay keeps storage clean and commit applies narrow damage |
| Escape cancellation | Works after empty-marked cancellation handling | Works with the same lifecycle rule; post-cancel ordinary input verified at document end |
| Selection direction | Keyboard direction possible; mouse direction hidden by modal tracking | Explicit keyboard and mouse forward/backward state validated |
| Hidden syntax ownership | Core rules reusable, but storage mutation and selection heuristics remain risky | Core ownership matrix reproduced; unsafe cross-hidden deletion rejects with `-5` |
| Copy/accessibility idle hidden syntax | Correct in probe | Correct in probe; full accessibility contract still missing |
| Damage application | Narrow for ordinary edits; IME commit fallback remains | Narrow even for IME commit because marked text is overlayed |
| Mouse hit-testing | Native and robust, but selection direction opaque | Basic but explicit and observable; geometry/product quality incomplete |
| Implementation cost | Low short-term | High: must reimplement editing/accessibility/selection/layout behaviors |
| Product architecture fit | Useful reference/prototype, poor long-term projection ownership | Correct direction for projection ownership and future widgets/layout |

## Decision

**Custom TextKit/NSView should become the product-direction prototype.** Projected `NSTextView` remains useful as a reference implementation and regression comparison, but the phase 17 evidence shows that the custom surface solves two structural blockers that `NSTextView` cannot solve cleanly:

1. explicit mouse/keyboard selection direction is owned by the adapter rather than inferred;
2. IME marked text can be represented without mutating projected visual storage, allowing narrow commit damage.

This is not approval to broaden Markdown parsing or build product UI. The next phase should harden the custom surface itself before feature expansion.

## Next-phase blockers

1. Correct inline marked-text rendering at the actual caret, including replacement ranges and multi-stage updates.
2. Multi-line selection geometry, visible caret drawing, and accurate hit-testing under reprojection.
3. Canonical-selection preservation across expansion/collapse rather than simple clamping.
4. Paste, keyboard deletion granularity, undo integration, and accessibility ranged attributes/actions.
5. Scrolling/container resizing and larger-document layout invalidation measurements.
6. Real IME coverage near hidden delimiters and Unicode boundaries beyond the current strong/end/emoji cases.
