# Custom TextKit/NSView input-surface spike

> **已被取代（2026-12-05）**：本文档属于"macOS 原生 + Rust 共享核心"路线，该路线已被 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md) 取代，仅作为历史记录保留。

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

Phase 18 resolves several of the original phase 17 limitations: marked text is drawn at a TextKit-derived caret rectangle rather than the old fixed `x=8+activeUTF16*4,y=26` approximation; a visible caret is drawn; selection uses per-line rectangles and is painted before glyphs; keyboard movement uses grapheme/Character boundaries instead of UTF-16 code-unit increments; caret conversion errors are logged and no longer silently fall back to canonical offset `0`; selection endpoints are remembered canonically and remapped across expansion/collapse where the projection can represent them.

Remaining limitations:

- Inline marked text is still an overlay rather than a typeset temporary insertion, so complex input-method-owned replacement ranges are not fully represented. Real Pinyin still used `NSNotFound` replacement ranges in the observed evidence. If a commit supplies an unexpected explicit replacement range, the surface now rejects it explicitly instead of silently misapplying it.
- Scrolling/viewport correctness now has narrow evidence: the surface is embedded in `NSScrollView`, the TextKit container uses unbounded height, document height is derived from layout, viewport hit-testing converts through the clip origin, and resize invalidates/recomputes layout. There is still no virtualization or performance optimization.
- Accessibility currently exposes a textual value but not the full attributed-string/range/action contract expected from a product editor.
- Copy and paste now have a narrow two-flavor clipboard contract: visual plain text plus canonical Markdown payload. Rich text/HTML, drag-and-drop, spelling, services, table-aware paste, image paste, and system undo integration remain absent.
- Word/line deletion granularity, command-modified movement, selection menus, and complete keyboard parity are absent.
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

**Custom TextKit/NSView should become the product-direction prototype.** Projected `NSTextView` remains useful as a reference implementation and regression comparison, but phase 17 showed that the custom surface solves two structural blockers that `NSTextView` cannot solve cleanly, and phase 18 hardening keeps that decision intact:

1. explicit mouse/keyboard selection direction is owned by the adapter rather than inferred;
2. IME marked text can be represented without mutating projected visual storage, allowing narrow commit damage.

This is not approval to broaden Markdown parsing or build product UI. The next phase should harden the custom surface itself before feature expansion.

## Next-phase blockers

1. Full VoiceOver certification and advanced accessibility parity.
2. Complex input-method replacement-range semantics; unexpected ranges currently reject explicitly rather than silently corrupting.
3. Word/line deletion granularity, command-modified movement, selection menus, and complete keyboard parity.
4. More realistic caret/selection/inline-marked rendering.
5. Broader real IME coverage for input methods that generate non-`NSNotFound` replacement ranges.
6. Scrolling virtualization/performance and full responsive width/layout policy.


## Phase 18 hardening update

Additional evidence files:

- Automated matrix: `evidence/macos-native-spike/custom-surface-ui-probe-phase18.log`
- Real macOS Pinyin matrix: `evidence/macos-native-spike/custom-surface-real-ime-probe-phase18.log`
- Visible caret screenshot: `evidence/macos-native-spike/custom-visible-caret-phase18.png`
- Inline/candidate marked-text screenshot: `evidence/macos-native-spike/custom-inline-marked-phase18.png`

Validated additions:

1. **Inline geometry and caret.** Probe states now include `caretRect` and `selectionRects`. Strong-content composition records caret geometry on the strong line (`y=52`), emoji-line composition records `y=84`, and document-end input records the final-line caret. The real IME screenshot shows the candidate window adjacent to the composition line rather than at the old fixed overlay location.
2. **Multi-line selection.** Automated selection across a paragraph/hello line boundary records multiple per-line rectangles rather than one full-width bounding box. Real mouse drag evidence records four line rectangles and `forward-mouse` direction while crossing lines.
3. **Canonical selection preservation.** A partial strong selection of `ol` remains semantically intact across delimiter expansion: visual indices shift from `32..34` to `34..36`, while copy still returns exactly `ol`. This exercises canonical endpoint remapping rather than simple clamping.
4. **Unicode-safe editing.** Keyboard movement and collapsed backward/forward deletion use grapheme boundaries. Automated evidence shows backward and forward deletion each remove the whole surrogate-pair emoji. Programmatic composition adjacent to a combining sequence (`e\u{301}`) commits `中` without splitting the cluster.
5. **Paste/delete contract.** Plain pasteboard paste routes through `visual paste text -> canonical core transaction -> reprojection`; multi-line selection backspace deletes one continuous canonical range and inverse undo restores it. Copy remains visual text with no idle hidden `**`.
6. **Boundary IME matrix.** Programmatic strong-start composition inserts inside strong (`**中bold**`); strong-end composition inserts outside strong (`**bold**中`). Real Pinyin validates composition inside strong and document-end cancellation/post-cancel ordinary input.
7. **Fixed-viewport sizing evidence.** A long-content probe exceeding the viewport records bottom hit-testing (`x=24,y=420`) at the expected line boundary. Scrolling itself remains absent and is explicitly not claimed.

### Minimal viable editor surface gap

The custom surface is now credible for the narrow correctness matrix and has first scrolling/viewport evidence, but it is still not a minimal viable editor surface. Before product editor features, it still needs full accessibility ranges/actions, paste flavor policy, system undo integration, complete deletion/movement granularity, robust complex IME replacement-range semantics, scrolling virtualization/performance, and more realistic caret/selection rendering.

### Scanner/core expansion recommendation

Do **not** start broad table/nested/full-CommonMark expansion yet. The surface has passed the narrow architecture gate, but one more focused surface-hardening slice is recommended for scrolling/viewport + paste/undo/accessibility contracts. Limited scanner/spec work can be prepared in parallel as backlog design, but implementation should wait until those input-surface contracts stop being product blockers.


## Phase 28 scrolling and hidden-boundary surface evidence

Additional evidence files:

- Automated scroll/hidden-ownership matrix: `evidence/custom-surface-scroll-probe.log`
- Scrolled multi-line selection screenshot: `evidence/screenshots/custom-scrolled-selection.png`

Validated additions:

1. **Scroll viewport geometry.** Long-document projection grows the document to 632px while the viewport remains 498px. Scrolling to y=160 records `scrollOrigin=0,160`; a viewport hit at `(24,24)` maps to visual index 102 near `line 5`, not the unscrolled document-top index. Scrolling to y=420 maps the same viewport point to index 225.
2. **Scrolled mouse selection.** Programmatic viewport mouse down/drag at scroll y=160 creates forward-mouse multi-line selection with document-local per-line rects (`line 5` through `line 7`); copy returns exactly `ne 5\nline 6\nline 7`. The screenshot shows the scrolled selection in the visible viewport.
3. **Resize invalidation.** Resizing the viewport to 620×300 updates the clip bounds and TextKit container width (`container=572`), re-clamps scroll origin, and keeps hit-testing deterministic.
4. **Scrolled IME composition.** Programmatic marked text and commit at a scrolled insertion point inserts at the clicked line (`li中ne 5`) with narrow visual damage; complex replacement-range rejection remains unchanged.
5. **Surface hidden ownership.** The same probe now includes inline-code surface evidence: selecting visible `code` copies `code`, deleting it owns canonical `` `code` `` bytes (`64-70`) rather than only visible content, and inverse undo restores exact source. Existing full/partial/cross-hidden strong evidence remains in the same log.


## Phase 30 clipboard flavor contract

Additional evidence file:

- Automated clipboard matrix: `evidence/custom-surface-clipboard-probe.log`

The custom surface writes two pasteboard flavors on successful copy:

| Flavor | Payload | Contract |
|---|---|---|
| `public.utf8-plain-text` | Currently visible visual text | External apps receive the visual projection. Idle hidden delimiters are absent; intentionally caret-expanded syntax may be present because it is genuinely visible. |
| `net.daringfireball.markdown` | Exact selected canonical UTF-8 bytes | Editor-internal paste prefers this flavor so hidden syntax/destinations survive copy/paste. This de facto Markdown UTI improves interoperability with Markdown-aware apps, but external apps may also write it; the surface treats such payloads as canonical Markdown rather than plain visual text. |

Paste prefers `net.daringfireball.markdown` when present and falls back deterministically to plain text. Both paths insert the payload bytes as exactly one Rust core edit transaction and inverse; there is no normalization, re-serialization, HTML/RTF import, or table-aware paste. Scanner rescan may reclassify the inserted canonical bytes, but paste never rewrites them. Plain text is therefore literal canonical insertion, not a separate Markdown importer.

Hidden ownership is enforced before writing either flavor: full visible strong content copies plain `bold` plus canonical `**bold**`; full visible inline-code content copies plain `code` plus canonical `` `code` ``; a visible link label copies plain `link` plus canonical `[link](dest)`; partial selections clamp without delimiter leakage; unsafe cross-hidden copy is rejected with FFI `-5` and writes no new payload. Cut uses the same copy payload and then performs exactly one delete transaction/inverse. Paste of that payload is exactly one insert transaction/inverse, and the automated probe verifies cut→paste→double-undo roundtrip.

Remaining clipboard gaps: system undo integration, rich HTML/RTF paste, drag-and-drop/services, table-aware TSV/CSV or grid paste, image/file paste, pasteboard datatype negotiation beyond this two-flavor contract, and product-level handling of untrusted external Markdown flavor payloads.


## Phase 31 native undo integration

Additional evidence file:

- Automated undo matrix: `evidence/custom-surface-undo-probe.log`

The custom surface now uses a native `UndoManager` exposed through the responder `undoManager` contract. The custom surface does not keep a parallel inverse stack: ordinary insert/delete/paste/cut and IME commit each register the Rust core inverse exactly once with `groupsByEvent = false` and an explicit undo group. Applying an inverse performs exactly one core edit, registers the returned inverse back with the same undo manager while AppKit is undoing/redoing, and therefore provides byte-exact redo without a second transaction representation.

Keyboard integration is narrow but real product-path wiring: Cmd-Z invokes `undoManager.undo()` and Cmd-Shift-Z invokes `undoManager.redo()` in the custom surface key handling path. Programmatic probe restoration calls the same surface `undo()`/`redo()` methods rather than applying inverses directly. Caret restoration targets the canonical byte boundary after the applied inverse (the end of restored inserted bytes, or the start of a removed range),.

Automated evidence covers ordinary insert undo/redo, selection delete undo/redo, full visible strong deletion owning hidden delimiters undo/redo, cut/paste undo/redo, and IME commit undo/redo as a single `ime-commit` transaction. Cross-hidden rejected edits still create no undo entry. The probe synthesizes Cmd-Z/Cmd-Shift-Z key events and records `custom-undo-register`/`custom-undo-apply` inverse/redo byte ranges plus canonical state and caret positions.

Known undo gaps: no persistent undo history; no selection restoration beyond caret-at-edit-boundary; menu validation/polish is minimal; complex IME replacement ranges remain rejected; accessibility integration is still absent.


## Phase 32 ranged accessibility contract

Additional evidence file:

- Automated accessibility matrix: `evidence/custom-surface-accessibility-probe.log`

Accessibility exposes the current visual projection text using the normal AppKit UTF-16 character contract. It does not expose canonical Markdown byte offsets and does not invent a canonical accessibility coordinate system. Idle hidden strong/link/code syntax is absent from `accessibilityValue`; caret-expanded syntax is visible only when it is part of the current projection. Canonical correctness and hidden ownership remain the responsibility of the editing path: accessibility-driven replacement calls the same `editVisualRange` visual→canonical ownership path as keyboard/paste editing.

Implemented narrow attributes/actions:

| Contract | Behavior |
|---|---|
| role/value | `AXTextArea`; value is visual projection text |
| numberOfCharacters | AppKit UTF-16 storage length |
| selectedText/selectedTextRange | current visual selection |
| insertionPointLineNumber / lineForIndex / rangeForLine | zero-based visual line mapping, fail-safe `NSNotFound` for invalid lines |
| visibleCharacterRange | narrow viewport-derived character range fallback |
| attributedSubstringForRange | attributed substring for valid ranges, `nil` for out-of-bounds ranges |
| setSelectedTextRange | valid visual ranges update caret/selection and post `selectedTextChanged`; invalid ranges ignored fail-safe |
| setSelectedText | replaces through the same canonical ownership edit transaction and posts `valueChanged` |

Automated evidence covers idle hidden syntax non-leakage, emoji UTF-16 substring/line mapping, invalid range fail-safe behavior, accessibility selection mutation, and full visible strong replacement owning hidden delimiters (`custom-edit 31-39`, inverse restoring `**bold**`). Notifications are posted through `NSAccessibility.post`, but this spike does not certify external VoiceOver delivery.

Remaining accessibility blockers: no full VoiceOver manual certification, custom rotors, complex text attribute parity, spelling/services, accessibility-driven structural editing commands, or canonical accessibility offsets.


## Phase 33 complex IME replacement-range contract

Additional evidence files:

- Programmatic range matrix: `evidence/custom-surface-ime-range-probe.log`
- Real Pinyin attempt: `evidence/custom-surface-real-ime-range-probe.log`

The surface renders marked text as an overlay rather than inserting it into `NSTextStorage`. Consequently input-method range coordinates are not plain storage truth. Composition state records the initial canonical replacement byte range, initial visual UTF-16 document range, visual insertion position, and current overlay length. Three range families are distinguished:

| Range family | Meaning | Behavior |
|---|---|---|
| document-storage range | Existing visual storage coordinates before composition | Valid for composition start and for commit when it exactly matches the initial replacement range |
| selection/`NSNotFound` | Input method delegates replacement targeting | Composition start uses current visual selection; update/commit target the current composition |
| virtual marked-text range | `visualStartUTF16 .. visualStartUTF16 + markedText.utf16.count` | Valid for composition update/commit even though overlay bytes are not in storage |

`setMarkedText` accepts `NSNotFound`, exact virtual marked ranges, exact initial document ranges, and ranges fully inside the virtual composition (spliced into the overlay). Ranges crossing outside composition are rejected without mutating marked text. Composition start across hidden syntax ownership fails closed with FFI `-5` and creates no composition. `insertText` accepts `NSNotFound`, exact virtual marked range, or exact initial document range; mismatches reject explicitly, cancel composition, and perform no canonical mutation. Every accepted commit remains exactly one Rust inverse/undo transaction.

Programmatic evidence covers ASCII composition, document replacement of an existing character, virtual-range update/commit, outside-range rejection, hidden strong boundary rejection, emoji-adjacent composition, and undo/redo. Real macOS Pinyin was rerun with `--use-pinyin` and GUI keystrokes: observed `ni` composition and candidate commit both used `NSNotFound` replacement ranges, so input-method-generated complex replacement ranges remain unobserved even though the programmatic virtual/initial matrix is now covered.

Remaining IME blockers: no full input-method protocol certification, reconversion, exact candidate typography, or observed non-`NSNotFound` real input-method stream.


## Phase 34 probe isolation and assertion contract

Authoritative scenario evidence: `evidence/custom-surface-isolated-probe.log`

The automated custom probe now ends with isolated scenario sections. Each scenario resets the canonical fixture, visual projection, selection/caret, composition state, native undo manager, and pasteboard before running. Scenario output includes machine-checkable `ASSERT-PASS` lines; any failure writes `ASSERT-FAIL` and `ui-probe=FAILED`, then exits non-zero. `ui-probe=DONE` is written only after all assertions pass.

The isolated matrix currently asserts full strong/link/inline-code canonical clipboard payloads, cross-hidden copy/paste/delete fail-closed behavior, ordinary undo/redo byte-exactness, accessibility idle hidden non-leakage, and IME virtual-range update/commit state. This corrects the misleading cumulative cross-hidden evidence noted in review: isolated cross-hidden paste/delete now proves no canonical mutation against a fresh baseline.

Negative validation was performed by temporarily inverting the inline-code payload assertion; the probe wrote `ASSERT-FAIL inline-code-canonical-payload` and exited `1`. The inversion was reverted and the final probe passes.

Remaining evidence gaps: older cumulative log sections remain for detailed geometry/input history and are not the authoritative regression matrix; a future cleanup may split them into per-scenario files.


## Phase 35 typing undo coalescing contract

Continuous composition-free forward adjacent single-character ordinary insertions coalesce into one pending typing inverse. Whitespace, newline, deletion, paste/cut, selection replacement, IME composition/commit, caret movement, undo/redo, and non-adjacent insertion break the unit. Paste, cut, delete, and IME commits are never merged. The pending inverse is flushed deterministically before any non-typing edit, composition start, undo/redo, or fixture reset; undo/redo still use native `UndoManager` plus Rust inverse transactions as the single source of truth.

Isolated assertions cover `abc` and `中😄` each undoing/redoing as one byte-exact unit, whitespace forming boundary units, and single-character paste not coalescing with prior typing. Evidence: `evidence/custom-surface-isolated-probe.log`.


## Phase 36 accessibility settability and external evidence

`selectedText` and `selectedTextRange` are advertised writable through AppKit-style settability methods; insertion/line attributes remain read-only. Accessibility replacement posts `valueChanged` only after the canonical edit succeeds. System Events external attempt is recorded in `evidence/custom-surface-external-accessibility-attempt.log`: the process was visible, but `text area 1` was not exposed in the process AX hierarchy, so external attribute validation remains blocked/unproven; no VoiceOver certification is claimed.


## Phase 37 AX hierarchy evidence

Root cause was an incorrect phase-36 query path, not missing hierarchy exposure: `AXTextArea` is a child of `AXScrollArea`, not the window. System Events now reads role/value/`AXNumberOfCharacters` externally; value matches direct visual projection and contains no idle hidden syntax. Evidence: `evidence/custom-surface-external-accessibility-attempt.log`.


## Phase 38 AX external setter roundtrip

`experiments/ax_external_roundtrip.swift` uses AXUIElement as an external client. It sets `AXSelectedTextRange` to 31/4, reads back the same range and selected text `bold`, then sets `AXSelectedText` to `A`. Surface evidence shows canonical edit `31-39` replacing the full strong construct and inverse restoring `**bold**`, proving external text mutation uses the hidden-ownership edit path. Evidence: `evidence/custom-surface-ax-external-roundtrip.log`.


## Phase 39 typing undo invocation correction

Typing coalescing remains a pending inverse architecture, but the exposed undo manager is now a `TypingUndoManager` subclass whose `undo()`/`redo()` always flush pending typing before delegating. Thus surface keyDown, menu/responder-style use of the exposed manager, and direct `undoManager.undo()` share the same correctness path. Caret/selection movement and reprojection explicitly break the typing unit; internal post-edit caret synchronization does not. Isolated assertions cover movement-away/back and direct manager undo/redo byte-exactness.


## Phase 40 undo caret restoration contract

Undo/redo transactions now carry caret metadata alongside the Rust canonical inverse while keeping canonical bytes as the single source of truth. For each transaction, `undoCaret` is the pre-edit caret and `redoCaret` is the post-edit caret. The metadata is registered inside the same native undo operation closure, so surface keyDown, responder-style use, and direct `undoManager.undo()`/`redo()` all share the same path.

Current restoration is a documented caret fallback, not full selection restoration: ordinary insertion, paste, cut, deletion, hidden construct deletion, IME commit, and typing units restore a collapsed caret rather than the complete pre-edit selection. Hidden construct undo therefore restores bytes byte-exactly and places a collapsed caret at a legal visible boundary rather than inside hidden delimiter bytes. If scanner reprojection makes the exact canonical caret unrepresentable, the surface probes nearby canonical boundaries within eight bytes and otherwise falls back to document start; it never synthesizes hidden syntax bytes.

Typing coalescing stores the first pre-edit caret and latest post-edit caret for the merged unit, so `abc` and Unicode typing undo/redo as one unit with correct endpoints. Keyboard arrow movement, mouse movement, accessibility selection mutation, programmatic selection helpers, reprojection, paste/cut/delete, and IME composition all break typing units; internal post-edit caret synchronization does not.

Machine evidence in `evidence/custom-surface-isolated-probe.log` covers ordinary insert, paste, IME, hidden strong deletion, typing `abc`, Unicode `中😄`, arrow movement away/back, direct manager invocation, and byte-exact undo/redo. Remaining undo UX gaps are full pre-edit selection restoration, persistent undo, menu validation polish, and complete platform navigation coalescing parity.


## Phase 41 full pre-edit selection restoration contract

Undo/redo metadata now stores canonical-backed selection snapshots instead of only collapsed carets. Each snapshot records canonical anchor/active endpoints, direction, and a caret fallback. Snapshot endpoints use selection-edge semantics: the lower edge follows the visible span after hidden opening syntax, while the upper edge ends at the visible content span before hidden closing syntax. This preserves the user's visible selection without claiming hidden delimiter bytes for restoration, even though editing ownership may still expand a full-construct deletion to remove those delimiters atomically.

Undo restores the pre-edit snapshot and redo restores the post-edit snapshot. Post-edit snapshots are currently collapsed carets for insertion, deletion replacement, paste replacement, and IME commit. Typing coalescing stores the pre-unit snapshot and latest post-unit endpoint. Collapsed carets remain the degenerate selection case.

Restoration renders the projection using the active canonical endpoint, then maps anchor/active through the current projection. Hidden syntax interiors never become selected bytes: a hidden boundary maps to its nearest visible projection boundary. If an endpoint cannot be represented after scanner reprojection, the surface probes nearby canonical boundaries within eight bytes; if either endpoint remains unmappable it falls back to a legal collapsed caret. This is defensive fail-safe behavior and does not bypass cross-hidden editing ownership.

Machine evidence covers forward full-strong deletion, backward selection deletion, paste-over-selection, ordinary insertion, IME commit, typing `abc`, Unicode `中😄`, arrow movement boundaries, direct manager invocation, and regression assertions for clipboard, hidden ownership, accessibility, and IME. Remaining platform undo parity gaps are persistent undo history, menu validation polish, time-based coalescing, and full navigation/command parity.


## Phase 42 AX external rejection evidence

`experiments/run_ax_external_rejection.sh` drives the custom surface through a separate AXUIElement client and writes `evidence/custom-surface-ax-external-rejection.log`. The external client selects visual range 30/3 (`" bo"`), crossing into visible strong content without covering the whole construct. Its `AXSelectedText` write returns AXError raw value `0`, because AppKit's `setAccessibilitySelectedText` setter is void and does not propagate an application-level rejection through the external API. Direct surface evidence is therefore authoritative for rejection: canonical bytes still contain `**bold**`, transaction count remains zero, the edit fails closed with FFI `-5`, and no `valueChanged` notification is emitted. `selectedTextChanged` is expected because selection itself did change.

The same external client then attempts `AXSelectedTextRange` 999/2. The setter fails closed without changing the previous valid 30/3 selection, mutating canonical bytes, crashing, or clamping into hidden syntax. External and direct observations are separated in the evidence log. Remaining AX gaps are VoiceOver certification, rotor/spelling/services, complex attribute parity, and richer platform error propagation if a future non-void AppKit contract exists.

The phase 38 success roundtrip evidence now includes post-write `AXValue` and character-count summaries so the empty collapsed-caret `AXSelectedText` is not misread as data loss.


## Phase 43 undo menu/responder contract

The custom surface now implements `undo:`/`redo:` responder actions and `NSUserInterfaceValidations`. With the surface as first responder, menu-style `NSMenuItem` actions route through the responder chain to the same `TypingUndoManager` path used by keyDown and direct manager invocation. Validation reports Undo or Redo enabled strictly from `surfaceUndoManager.canUndo/canRedo`; empty history disables both and action delivery is a no-op.

Typing coalescing registration was strengthened for menu correctness: the first ordinary typing character immediately registers a mutable typing undo box with native `UndoManager`, and adjacent characters update that box until a boundary finalizes it. This keeps Undo enabled while typing is in progress, clears stale Redo as soon as new typing occurs, and avoids the earlier invisible lazy-registration state. Boundary finalization only freezes coalescing; it does not register a second inverse. Byte authority remains the Rust inverse transaction, and selection snapshots remain attached to the same undo operation closure.

The automated probe now starts after the window becomes key/main so `NSApp.sendAction(action,to:nil,from:menuItem)` exercises real responder-chain routing rather than direct method invocation. Machine evidence covers empty-history disabled no-op, typing/paste/delete Undo and Redo byte-exactly, enablement transitions, and redo invalidation when new typing follows Undo. Remaining undo gaps are persistent undo history, time-based coalescing, and complete platform navigation/command parity.


## Phase 44 keyboard navigation contract

Left/right arrows move by visible Swift `Character` boundaries in the visual projection, so emoji and composed user-perceived characters are not split and hidden syntax bytes are never exposed as canonical caret positions. Shift-left/right extend selection; direction is derived from canonical-backed anchor/active ordering (`backward` when active is before anchor, `forward` when after) rather than from the last key pressed.

Up/down use deterministic hit-testing from the current caret x coordinate to the adjacent visual line. There is no persistent goal-column memory yet. Home/End move to the logical newline-delimited line start/end; Cmd-Up/Cmd-Down move to document start/end. These are the supported narrow subset, not a complete macOS navigation implementation.

Hidden construct boundaries use caret-dependent reprojection. While the caret is inside a construct, delimiters become visible and arrow indexes step across the expanded projection. When the caret leaves the construct, delimiters hide and the visual index can compress backward even though canonical movement progressed; this is intentional visual reflow, not hidden-interior selection. Machine evidence pins exact strong/link/code sequences so regressions are visible. Movement cancels active IME composition without canonical mutation, breaks typing coalescing, and never creates an undo transaction.

Remaining keyboard gaps include word/option movement and deletion, persistent vertical goal column, wrapped-line Home/End parity, selection-page movement, full macOS command matrix, services, and complete platform navigation semantics.


## Phase 45 ordinary insertText replacement-range contract

When no composition is active, `insertText(_:replacementRange:)` interprets `NSNotFound` as the current selection and a valid document-storage visual UTF-16 range as the exact replacement target. Invalid or out-of-range values are no-ops. Explicit ranges finalize any pending typing unit before editing; they may start a new ordinary typing unit only after the explicit edit completes.

Explicit ranges use the same visual-to-canonical hidden-ownership path as selection editing. Cross-hidden partial constructs fail closed with no canonical mutation, no undo transaction, and no success notification. Successful replacement remains exactly one Rust inverse/native undo transaction with selection snapshot metadata. Active compositions continue to use the separate virtual marked-text contract.

Machine evidence covers ASCII word replacement, emoji replacement, cross-hidden and invalid rejection, explicit-range typing-boundary behavior, and byte-exact undo/redo. Remaining text-system gaps include reconversion, composition-internal caret modeling, candidate typography, real input-method complex replacement streams, services, and full protocol certification.


## Phase 46 word movement contract

Option-left/right use `NSString.enumerateSubstrings` word segmentation over visual projection text; shift extends selection, option-backspace/delete remove adjacent word segments through the same canonical ownership edit path. The behavior is deterministic for ASCII punctuation, Chinese, emoji, and mixed text, but intentionally platform-spike simple rather than full macOS parity. Hidden constructs are never partially edited: word deletion either maps to a safe visible range or uses existing full-construct ownership/fail-closed behavior. Movement breaks typing coalescing and creates no transaction; deletion is one inverse transaction with selection snapshots. Remaining gaps are exact macOS word granularity, option-forward-delete parity, services, wrapped-line behavior, and full command matrix.


## Phase 47 Markdown document lifecycle contract

The custom spike now has a narrow surface-owned document binding: canonical source in the Rust core, optional file URL, and last-saved canonical bytes. It is not yet an `NSDocument` or multi-window model. Loading reads exact file bytes, rejects invalid UTF-8, constructs a fresh Rust core from the decoded source, clears undo/composition/selection state, and never treats visual projection text as source. Empty documents are valid, unbound documents; saving an unbound document requires an explicit path.

Saving writes `core.serialize()` as exact UTF-8 bytes using Foundation atomic writes (temporary file plus rename), with no line-ending or whitespace normalization. CRLF, LF, mixed endings, trailing spaces, blank lines, Unicode, emoji, and hidden Markdown syntax round-trip byte-exactly when they are valid UTF-8. A failed atomic save leaves the existing target unchanged and does not advance the saved-byte baseline.

Dirty state is exact canonical comparison against last-saved bytes. Therefore editing makes the document dirty, saving makes it clean, and undoing back to the same canonical bytes makes it clean again; this simple spike does not track separate persistent dirty versions. Loading a document or resetting a fixture is a document replacement, not an undoable edit.

Machine evidence covers load with trailing spaces/blank lines/Unicode/CRLF+LF mixed endings, no-edit byte-identical save, edit-save byte-exactness, dirty/clean transitions across edit/save/undo/redo, invalid UTF-8 rejection, zero-byte empty document save, and read-only-directory save failure preserving the original file. Remaining product integration gaps are real Open/Save menu wiring, multi-document/window management, file watching, conflict resolution, autosave/versioning, and formal UI.


## Phase 48 Open/Save menu wiring contract

The custom spike installs a minimal File menu with Open, Save, and Save As items whose targets are nil so actions resolve through the responder chain. The custom surface owns the narrow document binding and implements `openDocument:`, `saveDocument:`, and `saveDocumentAs:` as first-responder actions. Automated evidence uses `NSApp.sendAction(action,to:nil,from:menuItem)` after the window becomes key/main, so delivery is responder/menu routing rather than direct lifecycle invocation.

Open uses a real `NSOpenPanel` outside probes; the headless probe injects a deterministic path through `probeOpenPanelPath`. Save/Save As similarly use `NSSavePanel` outside probes and `probeSavePanelPath` in automation. This is the current panel evidence level: menu routing is real, while file-panel choice is scripted rather than GUI-driven.

Open is fail-safe for unsaved changes: if canonical bytes differ from last-saved bytes, it does not replace the document and records `custom-open-rejected-unsaved-changes`. No prompt/discard/save dialog exists yet. Opening a clean document is a document replacement that clears undo, composition, selection, and transaction state.

Save validation is deterministic: enabled when the document is dirty or unbound, disabled when a bound document is clean. Save As is always enabled. Save writes through the phase-47 exact canonical atomic lifecycle. This remains a narrow spike, not `NSDocument`; missing pieces are real panel GUI automation, unsaved-changes dialog, multi-document/window architecture, autosave/versioning, file watching, conflict resolution, and formal product shell integration.


## Phase 49 document architecture migration

The document lifecycle owner moved from temporary surface state to `MarkdownDocument`, an `NSDocument` subclass. See `docs/macos-document-architecture.md` for the architecture decision and ownership boundary. The surface remains the editing/projection owner and only bridges responder menu actions to the document. Saving uses the `NSDocument` safe-write path; current canonical bytes remain `core.serialize()` rather than a duplicated document model.


## Phase 50 unsaved-changes decisions

`MarkdownDocument` now owns dirty Open replacement and close decision routing. Dirty actions resolve Save / Don't Save / Cancel before mutation: Cancel preserves state, Don't Save permits replacement/close, Save writes canonical bytes first and blocks replacement/close on failure. The probe injects scripted alert decisions but exercises real document close/Open integration; panel paths remain scripted. `writeSafely` uses `.saveOperation` when writing the current URL and `.saveAsOperation` when an explicit target differs, preserving Save As byte-exact behavior.


## Phase 51 multi-document architecture

The spike registers documents with `NSDocumentController.shared`. Normal `Open…` opens an independent `MarkdownDocument` with its own window controller, surface, canonical core, file URL, dirty baseline, and undo manager; `New` creates an independent unbound empty document. Machine evidence covers A/B canonical isolation, dirty isolation, independent undo managers, byte-exact save of A without changing B, and per-document close decisions. Programmatic replacement remains available only as an explicit lifecycle fixture API.


## Phase 52 normal Open and close callback correction

Normal `Open…` is now the multi-document path: it creates an independent document or focuses the existing document for the same standardized file URL. It never replaces or prompts away the current dirty document. Programmatic `loadMarkdownDocument(from:)` remains only an explicit fixture/regression replacement API. `MarkdownDocument.canClose` now invokes the standard delegate callback with true/false rather than closing directly; machine evidence covers false on cancel/save failure, true on discard/save success, byte-exact save behavior, and single non-recursive invocation.


## Phase 53 real IME replacement-range observability

Real Pinyin instrumentation now records raw `replacementRange`, current selection, selected range inside the marked text, virtual marked range, commit range class, and cancellation for every real input-method callback. Scenario logs live in `evidence/real-ime-streams/`, with a machine-generated summary in `evidence/real-ime-stream-summary.md`. Covered scenarios include staged `ni`/`nihao`/`zhongwen` composition, space commit, digit candidate selection, Escape cancellation, and an attempted preedit-delete sequence. In all observed real Simplified Chinese Pinyin streams, both `setMarkedText` and `insertText` used `NSNotFound` replacementRange; no non-`NSNotFound` real stream was observed. Therefore explicit document-storage, virtual-marked, initial-document, and invalid range behavior remains programmatically covered but not real-world certified. The preedit-delete key attempt produced no observable deletion callback before commit in this harness, and alternate input methods are not yet covered.


## Phase 54 composition-internal caret/selection

Composition state now preserves the `selectedRange` supplied to `setMarkedText` as a caret/selection relative to the virtual marked text. This state is visual/input-client metadata only: it never becomes canonical document selection and never creates an undo transaction. It affects rendering evidence and `firstRect` geometry, so candidate geometry follows the composition-internal caret rather than always using the composition end. Nonempty marked selection is preserved as visual metadata, but editing operations still replace/commit the composition as a whole; finer composition-internal editing is unsupported. Commit/cancel/reset clear the state deterministically; invalid out-of-range input falls back to a caret at the end of the marked text. Real Pinyin streams still report caret-at-end `NSNotFound` replacement streams, so fine-grained caret evidence is currently programmatic rather than real-world certified.

## Phase 55 table edit ownership

GFM tables remain source-visible scanner-owned blocks: pipes are block markers but no bytes are hidden and cell text has no inline hidden ownership. Rust and surface evidence now cover cell text edit/undo/redo, delimiter hyphen deletion causing deterministic rescan/dissolution without byte loss, interior pipe deletion excluding the irregular body row conservatively, body-row deletion, and byte-exact inverse restoration. Rendered grid widgets, alignment, cell navigation, uneven-row expansion, escaped-pipe semantics, and TSV paste remain outside scope.

## Phase 56 escaped-pipe table scanning

Table row splitting now treats a pipe preceded by an odd-length run of backslashes as escaped rather than as a cell separator; the backslash bytes remain canonical source bytes. This matches the GFM reference oracle for a simple escaped pipe, multiple escaped pipes, delimiter-row escaped pipe, and escaped-backslash-plus-pipe (`\\|` is not an escaped pipe because the first backslash escapes the second). Table cells remain literal scanner-owned text with no inline formatting or hidden ownership. The implementation intentionally remains more conservative than the reference oracle for irregular body rows: fixed-count mismatches end the table rather than projecting missing cells. Deleting the backslash makes the pipe a real delimiter and gracefully rescans/dissolves the table with byte-exact inverse undo.

## Phase 57 irregular table row decision

Decision: adopt GFM-compatible absorption rather than conservative termination. Typora/GFM compatibility is the initial product baseline, and the scanner-only table representation does not need virtual missing-cell projection because all row bytes remain source-visible canonical text. Body rows with fewer cells, extra cells, no pipe, escaped pipes, or missing trailing pipes are absorbed as table rows when the reference oracle absorbs them. No bytes are invented or written into canonical source. Blank lines and structural block starts such as ATX headings, lists, fences, math blocks, and quotes terminate the table so subsequent Markdown is not randomly swallowed. This removes the prior fixed-count conservative divergence; remaining table gaps are rendered grid/layout/cell navigation/auto-align/inline formatting and TSV paste.
