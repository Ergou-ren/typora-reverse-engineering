# Review: undo selection restoration and AX rejection phases 40–42

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`

Reviewed commits:

- [`b37ddb9`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/b37ddb9da9fae61edc62277c8c6b6dcfacaf39dc) — undo collapsed-caret restoration plus arrow-movement correction
- [`1b4f786`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/1b4f78630142304d339f6c8ed3bb98be1eceed94) — full pre-edit selection restoration
- [`a9fd6aa`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/a9fd6aa52e6183eede82f9e821e26313d39917af) — external AX rejection/fail-closed roundtrip

## Scope

This review covers undo selection/caret restoration and the accessibility rejection follow-up. It does not cover phase 43 menu/responder polish or later keyboard/insertText work.

## Validation performed

Reviewer validation context:

- Rust core was unchanged between `7d9abd0` and `a9fd6aa`; the immediately preceding clean-worktree Rust validation at `7d9abd0` passed 9/9 FFI tests, 65/65 spec/projection tests, `cargo fmt --check`, and clippy with warnings denied.
- Reviewer inspected the Swift diffs, isolated-probe assertions, AX rejection harness, helper source, and evidence logs.
- Reviewer attempted a fresh isolated macOS build/probe run at `a9fd6aa`. The environment was concurrently occupied by rapid development-session builds and the fresh validation did not complete within the review window; this review therefore does not overclaim a fresh independent probe pass at `a9fd6aa`. The committed evidence itself ends in `ui-probe=DONE`, and the prior clean validation at `7d9abd0` passed.

## Positive observations

### Phase 40 — caret restoration and movement correction

- The keyboard arrow-movement omission found in phase 39 was fixed in the actual `moveActive` path, not only in probe-only caret helpers.
- Undo metadata is attached to the same native undo operation as the Rust inverse transaction; there is still no parallel byte-level undo stack.
- Caret clamping is deterministic and bounded rather than synthesizing hidden syntax or crashing when a canonical caret is not representable.

### Phase 41 — full selection restoration

- Canonical-backed anchor/active snapshots are the right model. Visual UTF-16 indexes are not stable enough to be the undo source of truth across reprojection.
- Selection-edge handling is thoughtful: the upper endpoint of a visible construct maps to the end of visible content rather than swallowing hidden closing delimiters.
- Forward and backward direction are preserved in the assertion matrix.
- Paste-over-selection, hidden strong deletion, IME commit, typing coalescing, and Unicode endpoints all have machine assertions.
- The redo side is deliberately a post-edit collapsed caret in the current narrow contract; that limitation is explicit rather than hidden.

### Phase 42 — external AX rejection

- The rejection harness separates external AX actions from direct surface observation, which is exactly the evidence structure needed here.
- The external cross-hidden selection `" bo"` is meaningful: it crosses into visible strong content without covering the full construct and triggers the core hidden-ownership rejection.
- Direct evidence shows canonical bytes unchanged, transaction count unchanged, Rust FFI `-5`, and no misleading `valueChanged` notification.
- Invalid range evidence shows the prior selection remains unchanged rather than clamping to a surprising hidden location.
- The documentation correctly states an important platform limitation: `AXUIElementSetAttributeValue` can report success because the AppKit setter is `void`; external status alone is not proof of mutation success or failure.

## Findings

### 1. P2 — restoration assertions are mostly visual-index proxies, not direct canonical endpoint assertions

The probe assertions check visual UTF-16 positions such as `boldStart + 2` and `boldStart + 6`. These are useful regression signals, especially because expansion shifts visual indexes, but they do not directly expose the canonical anchor/endpoints stored in `SelectionSnapshot`. A future probe should expose canonical endpoints in `probeState` or otherwise assert them directly. This matters because the architecture's core claim is canonical-backed selection restoration.

### 2. P2 — restoration uses the active endpoint as the projection caret, which may be wrong for some backward selections

`restoreSelectionSnapshot` renders with `activeCanonical` as the projection caret. That is often correct, but selection expansion visibility is a caret-affinity-sensitive behavior. For backward selections and selections whose semantic focus should remain at the anchor, this may produce a different expansion state than the original editing context. The current assertions pass, but the caret-affinity contract is not yet fully specified.

### 3. P2 — nearest-boundary search is byte-delta based and narrow

The fallback probes ±8 canonical bytes. This is deterministic, but it is not a semantic nearest-visible-boundary search over projection spans. It can fail in larger hidden constructs or non-character-boundary situations and fall back to a caret even when a better visible endpoint exists. Acceptable for the spike, but not final product behavior.

### 4. P2 — post-edit redo selection is still collapsed-only

Redo after a replacement or delete does not restore a post-edit non-empty selection because post-edit state is defined as collapsed. That is documented, but it remains a platform-parity gap. If future macOS behavior requires selection preservation after certain undo/redo operations, the current snapshot model will need richer post-edit snapshots.

### 5. P3 — AX external rejection harness uses a separate real-IME probe surface mode

The rejection script launches `--custom-real-ime-probe` rather than the authoritative isolated-probe mode. That is pragmatic because it needs a live surface, but it means the evidence depends on a long-running fixture rather than the same machine-assertion scenario lifecycle. A future harness should have a dedicated external-test mode with explicit readiness, fixture reset, and shutdown.

### 6. P3 — phase-40/41 validation evidence is strong but crowded

The isolated probe now contains many concerns in one file: undo, keyboard, clipboard, accessibility, IME, menu, and movement. This is still much better than the old cumulative log, but as the matrix grows it will become difficult to audit. Per-scenario files or structured output would improve reviewability.

## Assessment

Phases 40–41 close the main undo selection-restoration gap in a structurally sound way. Canonical-backed snapshots, direction preservation, hidden-edge handling, and byte-exact inverse transactions are all moving in the right direction. The remaining issues are mostly semantic fidelity and evidence precision, not architectural confusion.

Phase 42 closes the accessibility rejection concern that remained after the external success roundtrip. The external evidence is now honest: it proves canonical non-mutation and notification discipline while acknowledging that AppKit's void setter prevents reliable external error propagation.

These phases are accepted as spike-level correctness improvements. The next important review focus should be phase 43's immediate mutable undo box and menu validation architecture, because that change altered the timing model of undo registration and therefore carries higher regression risk than the selection metadata work.
