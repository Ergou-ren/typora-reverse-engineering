# Review: IME ranges, probe hygiene, typing undo, and accessibility phases 33–39

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`

Reviewed commits:

- [`8473cdf`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/8473cdf7745140fa509361f5596401d2b68af664) and [`1d753bb`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/1d753bb3a6dc4166fc212e4a9cd94020792b309e) — complex IME replacement-range state machine and fixture isolation correction
- [`e111aaf`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/e111aaf7d8feddd4846368d05885689e6c9a913b) — isolated probe scenarios and machine assertions
- [`036f314`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/036f31418fa3d17d27fe128179a25c81e7a22e6f) — typing undo coalescing
- [`3a0604c`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/3a0604cf25a3ba3d10df7409ac97b8c4193007fb) — accessibility settability and notification correctness
- [`1db3e7f`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/1db3e7fd24e2606ae54d60894d0dde201d761856) — external AX hierarchy evidence correction
- [`6118f76`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/6118f76f42a72f2e2d0ffba3f620163b71d2133d) — external AX setter roundtrip
- [`7d9abd0`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/7d9abd03b206776834d8080829ed415b2a14254a) — typing undo invocation correction

## Scope

This review covers custom-surface correctness work after the phase-31/32 undo/accessibility review: IME replacement-range modeling, probe fixture isolation, typing undo coalescing, and external accessibility evidence. It does not review phase 40 selection/caret restoration, which was implemented after this checkpoint.

## Validation performed

Reviewer validation at `1d753bb`:

- `cargo test`: pass — 9/9 FFI tests and 65/65 spec/projection tests.
- `cargo fmt --check`: pass.
- `cargo clippy --all-targets -- -D warnings`: pass.
- `platform/macos-spike/Scripts/build-and-test.sh`: pass.
- Reviewer independently reran the custom probe; it completed with `ui-probe=DONE`.

Reviewer validation at `e111aaf`:

- `platform/macos-spike/Scripts/build-and-test.sh`: pass.
- Reviewer independently reran the custom probe; it completed with `ui-probe=DONE` and the new `ASSERT-PASS` scenario matrix.

Reviewer validation in a clean temporary worktree at `7d9abd0`:

- `cargo test`: pass — 9/9 FFI tests and 65/65 spec/projection tests.
- `cargo fmt --check`: pass.
- `cargo clippy --all-targets -- -D warnings`: pass.
- `platform/macos-spike/Scripts/build-and-test.sh`: pass.
- Reviewer independently reran the custom probe; it completed with `ui-probe=DONE` and passing machine assertions.

Reviewer also inspected the Swift implementation, `evidence/custom-surface-ime-range-probe.log`, `evidence/custom-surface-real-ime-range-probe.log`, `evidence/custom-surface-isolated-probe.log`, `evidence/custom-surface-external-accessibility-attempt.log`, `evidence/custom-surface-ax-external-roundtrip.log`, and `experiments/ax_external_roundtrip.swift`.

## Positive observations

### Phase 33 — complex IME replacement ranges

- The new range model correctly distinguishes document-storage coordinates from the virtual marked-text overlay. That removes the previous category error in which overlay text was treated as if it occupied `NSTextStorage` before commit.
- `CompositionState` now preserves the initial canonical replacement range and initial visual document range, so `initial-document` commits can be distinguished from same-location virtual-overlay updates.
- Exact virtual range, contained virtual range, initial document range, `NSNotFound`, and outside-composition ranges have distinct deterministic behavior.
- Cross-hidden composition start still fails closed with Rust FFI `-5`; mismatched/outside composition updates do not mutate canonical bytes.
- Accepted IME commits remain exactly one Rust inverse/undo transaction, rather than separate preedit cleanup plus commit operations.
- The per-scenario `probeReset` correction makes the phase-33 evidence substantially more interpretable than the earlier cumulative log.

### Phase 34 — probe isolation and assertions

- `probeReset` now covers canonical fixture, visual projection, caret/selection, composition state, undo manager, and pasteboard. That closes the major evidence-contamination problem found in the phase-31/32 review.
- `ASSERT-PASS`/`ASSERT-FAIL` plus non-zero exit is the right minimum regression-harness contract. `ui-probe=DONE` is no longer merely a reachability marker.
- The previously misleading cross-hidden paste/delete cases are now reproduced against a fresh baseline and assert no canonical mutation.
- Clipboard, undo/redo, accessibility hidden-syntax non-leakage, and IME virtual-range behavior are all represented in machine-checkable assertions.

### Phases 35 and 39 — typing undo coalescing

- The narrow contract is appropriate: only composition-free, zero-selection, adjacent single-character insertions coalesce; paste/cut/delete/IME never merge.
- ASCII and Unicode/grapheme evidence (`abc`, `中😄`) demonstrates byte-exact single-unit undo/redo.
- Whitespace/newline boundaries are explicit and tested.
- Phase 39 improves the invocation architecture by making the exposed manager a `TypingUndoManager` whose `undo()`/`redo()` flush pending typing before delegating. Direct manager invocation is therefore no longer obviously detached from surface key handling.

### Phases 36–38 — accessibility settability and external evidence

- Advertising selected-text and selected-range settability is the correct response to the phase-32 review finding.
- `accessibilitySetSelectedText` now posts `valueChanged` only after `editVisualRange` succeeds; rejected hidden-crossing edits no longer produce a false success notification.
- Phase 37 corrected the phase-36 hierarchy diagnosis: the text area was present under `AXScrollArea`; the original System Events query path was wrong. This is a good example of evidence correction rather than product speculation.
- Phase 38's AXUIElement helper is genuine external-client evidence: it sets `AXSelectedTextRange`, reads back the range and selected text, and writes `AXSelectedText`.
- The external write produces canonical edit `31-39 replacement="A"` with inverse restoring `**bold**`, proving that the accessibility write path owns the hidden strong delimiters instead of replacing only visible bytes or bypassing the core.

## Findings

### 1. P1 at the phase-39 checkpoint — keyboard arrow movement still did not break typing coalescing

Phase 39 added flushing to `probeSetCaret`, mouse down, and reprojection, but `moveActive`—the actual arrow-key movement path—still did not flush pending typing. Therefore a real sequence such as type `a`, move with arrow keys, move back, then type `b` could still incorrectly merge across a documented movement boundary.

This was reported back to the development session immediately and is being corrected in phase 40. It remains a correctness finding at the reviewed `7d9abd0` checkpoint.

### 2. P2 — real input-method complex replacement streams remain unobserved

The programmatic matrix is useful, but real Pinyin evidence still uses `NSNotFound` for begin/update/commit. Consequently the most interesting `virtual-marked`, `inside-virtual-marked`, and `initial-document` behavior is synthetic rather than observed from a real input method.

This is acceptable for a spike, but the product claim should remain narrow: the state machine is implemented and programmatically tested, not yet validated against a real non-`NSNotFound` IME stream.

### 3. P2 — selected-range/caret-inside-marked-text semantics remain unmodeled

`setMarkedText` receives a `selectedRange` argument, but the implementation does not meaningfully preserve or render the caret/selection position inside the overlay. The current evidence tests composition content and replacement ranges, not candidate editing, caret movement within preedit, or selection inside marked text. This is a real input-method correctness gap.

### 4. P2 — ordinary non-composition `insertText` replacement ranges are still ignored

The phase-33 work models replacement ranges for composition, but ordinary `insertText` replacement-range semantics remain outside the model. That may affect reconversion, correction, and some input-method or system text-substitution paths.

### 5. P2 — external accessibility write evidence covers success but not rejection

The external AX roundtrip proves a successful write through hidden ownership. It does not yet prove that an external invalid/cross-hidden write is rejected cleanly, preserves the document, and emits no misleading success notification. The direct probe covers part of this, but the external matrix remains incomplete.

### 6. P3 — old cumulative probe sections remain potentially confusing

The authoritative `SCENARIO`/`ASSERT-*` sections are now trustworthy, but older cumulative sections remain in the same probe output for geometry and input-history details. Some of those older sections were previously shown to have misleading labels. They are documented as non-authoritative, but a future cleanup should split or clearly demarcate them to prevent accidental regression analysis against stale state.

### 7. P3 — automated probes destructively use the global pasteboard

`probeReset` clears the general pasteboard and clipboard scenarios mutate it. That is acceptable in the controlled spike harness, but it is not suitable for a user-facing test mode or concurrent local development. A future harness should isolate pasteboard use or use a dedicated test pasteboard where possible.

### 8. P3 — typing coalescing has no time or focus boundary evidence

The current narrow contract intentionally omits time-based coalescing and platform parity. Long pauses, focus loss, or app activation changes are not represented in the matrix. This is acceptable as a documented subset, but it is not yet native-platform typing-undo behavior.

## Assessment

Phases 33–39 are accepted as a meaningful custom-surface correctness sequence. The largest structural improvement is not any single feature; it is the transition from cumulative narrative logs to isolated, machine-checkable evidence. That change makes subsequent undo, IME, clipboard, and accessibility claims much more credible.

The IME range model is architecturally correct for the overlay design but still needs real input-method coverage. The accessibility work has now crossed an important threshold: external AXUIElement mutation is real evidence, not just direct method invocation. Typing undo coalescing is directionally right and byte-exact in the tested matrix, but phase 39 still had a real keyboard-movement boundary bug at the reviewed checkpoint; correction was already assigned and should be assessed in the phase-40 review.

Recommended next sequencing remains:

1. finish undo selection/caret restoration correctness;
2. then reassess whether keyboard/navigation parity, IME real-world coverage, or higher-level product integration is the next critical path;
3. do not expand scanner syntax or formal UI until the custom surface's core editing-trust matrix remains stable.
