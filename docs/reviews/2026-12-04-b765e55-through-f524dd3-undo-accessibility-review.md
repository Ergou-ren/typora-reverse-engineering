# Review: native undo and ranged accessibility phases 31–32

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commits:

- [`b765e55`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/b765e550e1dafa00697c06d27459517bc71b2c63) — native undo integration
- [`f524dd3`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/f524dd39a7a30ba25d302301df034d487e993594) — ranged accessibility contract

## Scope

Review phase 31 as the custom surface's native undo-manager integration and phase 32 as the first ranged accessibility contract. This is not a VoiceOver certification, typing-coalescing review, or full macOS menu/responder-chain audit.

## Validation performed

Reviewer validation at phase 31 code state:

- `cargo test`: pass — 9/9 FFI tests and 65/65 spec/projection tests.
- `cargo fmt --check`: pass.
- `cargo clippy --all-targets -- -D warnings`: pass.
- `platform/macos-spike/Scripts/build-and-test.sh`: pass.
- Reviewer independently reran the custom probe; it completed with `ui-probe=DONE`.

Reviewer validation at phase 32 code state:

- `platform/macos-spike/Scripts/build-and-test.sh`: pass.
- Reviewer independently reran the custom probe; it completed with `ui-probe=DONE`.
- Rust validation remained green in the same session immediately before this two-phase surface-only slice.

Reviewer also inspected `evidence/custom-surface-undo-probe.log`, `evidence/custom-surface-accessibility-probe.log`, and the Swift implementation.

## Positive observations

### Phase 31 — native undo integration

- The parallel internal inverse stack was removed, avoiding the worst architectural outcome: two divergent undo models.
- Original edits and inverse application both flow through `core.applyEdit`; redo inverses are produced by the core rather than reconstructed in Swift.
- Explicit grouping with `groupsByEvent = false` makes the one-transaction/one-group intent legible.
- Evidence covers ordinary insert, selection delete, hidden strong deletion, cut/paste, and IME commit undo/redo as single transactions.
- Cmd-Z/Cmd-Shift-Z key-event probes exercise the custom surface key handling path rather than calling inverse transactions directly.

### Phase 32 — ranged accessibility contract

- The visual-projection/UTF-16 accessibility contract is the right narrow decision. It avoids inventing a canonical byte coordinate system for accessibility clients.
- The initial evidence correctly shows idle hidden strong/link/code syntax absent from accessibility value.
- Basic line/range/Unicode evidence exists: emoji substring and line mapping are correct in the probe.
- Accessibility-driven replacement of full visible strong content goes through `editVisualRange`, owns the hidden delimiters, and produces the expected canonical inverse. That is the key correctness property for this slice.
- Invalid line/range probes fail closed rather than crashing or returning garbage.

## Findings

### 1. P2 — undo evidence does not prove full menu/responder-chain integration

The probe synthesizes key events and calls `surface.keyDown(with:)`. This validates the surface's keyboard branch, but not the macOS Undo menu, responder-chain lookup, menu validation, or realistic first-responder delivery. The private custom `UndoManager` is exposed through `undoManager`, which is promising, but the evidence should be described as key-path integration rather than full native undo UX proof.

### 2. P2 — accessibility evidence is direct method invocation, not external client verification

The probe calls the same Swift methods whose behavior it asserts. This is useful unit-level evidence, but it does not prove that AppKit exposes the attributes correctly to VoiceOver, Accessibility Inspector, or another external accessibility client. Full client verification remains open and should not be implied by the current logs.

### 3. P2 — accessibility setter discoverability/settability contract is incomplete

The implementation defines `accessibilitySetSelectedTextRange` and `accessibilitySetSelectedText`, but there is no corresponding settability surface (`accessibilityIsSelectedTextRangeSettable` / selected-text settability or equivalent). Even if the methods are dynamically callable, assistive clients may never use them because the object does not advertise the correct writable attributes. This needs a deliberate contract check in the next accessibility iteration.

### 4. P2 — the combined probe log is state-contaminated and some labels are now misleading

In the phase-32 log, after the accessibility replacement/undo sequence, later hidden-ownership cases no longer represent the same states their labels claim. For example, the `cross-hidden-paste-reject` sequence records a successful edit replacing the strong construct with `X`; the later `cross-hidden-delete` sequence is effectively a zero-length/no-content edit. This does not prove a product regression—the earlier phase-30 evidence did reject cross-hidden paste—but it means the combined probe is not a reliable regression matrix unless fixtures are isolated or reset between cases.

Future probes should either reset the document per scenario or assert expected canonical/visual state before each labeled matrix step. `ui-probe=DONE` alone is insufficient evidence when intermediate labels contradict the intended matrix.

### 5. P3 — accessibility notifications can be emitted after failed edits

`accessibilitySetSelectedText` posts `valueChanged` unconditionally after calling `editVisualRange`; if hidden ownership rejects the edit, the notification can lie. This is minor in the current spike but should be corrected as accessibility actions become real product behavior.

### 6. P3 — visible character range remains an approximation

`accessibilityVisibleCharacterRange` uses probe-like point sampling near the viewport edge. That is acceptable as a narrow approximation but not a robust TextKit-visible-glyph-range implementation, especially with horizontal insets, wrapping, or partially visible lines.

## Assessment

Phase 31 is accepted as a real undo architecture improvement: canonical inverse transactions are now native-manager operations rather than a parallel probe stack. Remaining proof gaps are menu/responder-chain integration, typing coalescing, and full selection restoration.

Phase 32 is accepted only as a foundational ranged-accessibility contract. The visual/UTF-16 decision and hidden-syntax non-leakage are correct, and the accessibility-driven edit path is architecturally right. However, external-client verification, settability advertisement, notification accuracy, and probe isolation must be fixed before this can be called product accessibility evidence.

The current phase-33 focus on complex IME replacement-range correctness is appropriate.
