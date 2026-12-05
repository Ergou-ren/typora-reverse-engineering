# Review: undo menu, keyboard parity, insertText ranges, and document lifecycle phases 43–47

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`

Reviewed commits:

- [`3331e59`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/3331e597d0e87627eae1ef3d4acb743faadeebab) — undo menu validation/responder-chain polish
- [`0015bf7`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/0015bf74f51a271b6abe2afa43bd97e99491041c) — keyboard navigation/selection parity
- [`e9d737e`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/e9d737ea7876712b4ffc6353dfc98d878335e09f) — ordinary non-composition `insertText` replacement ranges
- [`e247832`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/e2478324cd88087bd3a00f20eb360d58624ad3e9) — word/option movement and deletion
- [`e747775`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/e747775abee6d2010e1fd57e20b2c0b3fa5717d4) — Markdown document open/save lifecycle

## Scope

This review covers the transition from undo/keyboard micro-correctness into the first native document lifecycle integration. Phase 48 menu wiring and phase 49 architecture migration are outside this review.

## Validation performed

Reviewer inspected the Swift diffs, document lifecycle implementation, machine-assertion logs, and external harness structure. Rust core was unchanged through this surface-only sequence; the clean-worktree Rust validation at `7d9abd0` passed 9/9 FFI tests, 65/65 spec/projection tests, formatting, and clippy.

Reviewer attempted fresh isolated macOS validation during this rapid sequence, but concurrent development builds kept the shared machine busy and the independent fresh probe did not complete in the review window. Therefore this review does not claim a fresh independent `ui-probe=DONE` rerun at these commits. The checked-in evidence at each phase reports `ui-probe=DONE`; that evidence is treated as implementation evidence, not independent reviewer validation.

## Positive observations

### Phase 43 — undo menu/responder architecture

- Replacing lazy pending typing inverses with an immediate mutable undo box is the important architectural correction. It makes Undo enabled while typing is still in progress and causes new typing after undo to invalidate Redo through the real native undo path.
- The mutable box preserves one coalesced typing transaction without relying on every caller remembering to flush invisible state first.
- Menu evidence uses `NSApp.sendAction(..., to:nil, ...)` after making the window key/main and the surface first responder. That is substantially better than direct `surface.undo()` evidence.
- Empty-history disabled/no-op behavior, typing undo/redo, paste undo/redo, hidden deletion undo/redo, and redo invalidation are all machine-asserted.

### Phase 44 — keyboard navigation/selection parity

- Left/right movement uses visible `Character` boundaries rather than UTF-16 arithmetic; emoji behavior is explicitly asserted.
- Selection direction is derived from anchor/active ordering instead of blindly trusting the key direction.
- Movement produces no undo transaction and breaks typing coalescing.
- The hidden-boundary exact-index matrices are valuable regression evidence because they pin the otherwise confusing expansion/reflow behavior.
- Cancelling composition on movement is conservative and safe for the current narrow IME contract.

### Phase 45 — ordinary replacement ranges

- Valid explicit document-storage `replacementRange` is no longer ignored.
- Invalid/out-of-range input fails safe without clamping into a wrong location.
- Explicit replacement ranges finalize typing coalescing before editing, preventing accidental merging across a text-system boundary.
- ASCII, emoji, cross-hidden rejection, invalid range, undo/redo, and explicit zero-length insertion are represented in machine assertions.

### Phase 46 — word movement/deletion

- Word segmentation is performed over visible projection text, which is the correct user-facing coordinate system.
- Deletion uses the same canonical hidden-ownership path rather than introducing a separate text mutation path.
- Full visible strong deletion remains atomic with hidden delimiters; unsafe crossings stay fail-closed.
- The implementation correctly documents that `NSString.enumerateSubstrings(.byWords)` is deterministic spike behavior, not exact macOS parity.

### Phase 47 — document lifecycle

- The canonical boundary is correct: file bytes construct a fresh Rust core; visual projection is never treated as source.
- Saving writes `core.serialize()` as UTF-8 bytes with atomic write semantics and does not normalize whitespace or line endings.
- Invalid UTF-8 is explicitly rejected.
- Document replacement clears undo/composition/selection state rather than pretending to be an undoable edit.
- Dirty state based on exact canonical-byte comparison is simple but coherent for this spike: undoing back to the same canonical bytes makes the document clean.
- The byte matrix covers meaningful preservation cases: trailing spaces, blank lines, Unicode/emoji, mixed CRLF/LF endings, hidden Markdown syntax, empty files, and failed-save target preservation.

## Findings

### 1. P1 — document lifecycle ownership is architecturally misplaced

Phase 47 stores `documentURL` and `savedCanonical` inside `CustomTextKitInputSurface`. That is acceptable as a probe but wrong as product architecture: the text surface is a view/editor component, not the document model or lifecycle owner. Continuing to polish this arrangement would create migration waste. Phase 49's migration toward `NSDocument` or an explicit document controller is therefore the correct priority.

### 2. P2 — mutable undo box is correct but fragile enough to need strict invariants

The immediate mutable undo box solves menu enablement, but it depends on a reference captured by an already-registered undo closure. This is safe only while every non-typing edit and movement boundary reliably finalizes the pending box. Any future mutation path that forgets to finalize could silently corrupt undo granularity. The rule should be treated as an architectural invariant and ideally centralized further.

### 3. P2 — keyboard vertical movement is geometric approximation, not text-system behavior

Up/down movement uses caret rectangle plus line-height hit-testing. This is deterministic in the current fixture, but it does not model wrapped lines, variable line heights, or persistent goal columns. The exact assertions are useful for the narrow fixture but should not be interpreted as full macOS navigation parity.

### 4. P2 — hidden-boundary movement semantics are pinned but not yet product-validated

The exact index matrices pin caret-dependent reprojection, including visual index compression when delimiters hide. That is probably the right hybrid-editor direction, but it has not been validated against Typora behavior or user experience. It remains an intentional prototype semantic rather than a settled compatibility contract.

### 5. P2 — word segmentation is not macOS parity

`NSString.enumerateSubstrings(.byWords)` gives deterministic segmentation, but macOS word movement has additional language/selection/punctuation behavior. This is acceptable for the spike, but the implementation should not be treated as final Typora/macOS-compatible word navigation.

### 6. P2 — document dirty model does not represent document version identity

Exact-byte comparison is coherent for canonical contents, but it cannot distinguish “same bytes reached through a different dirty history” or protect against external file changes. That is acceptable for a single-memory spike but must move into the document/version architecture rather than remain a view concern.

### 7. P3 — evidence volume is becoming difficult to audit

The isolated assertion harness is much better than the old cumulative probe, but it now covers undo, keyboard, IME, clipboard, accessibility, menu, and document lifecycle in one long file. Review cost is rising. Structured output or per-domain evidence files should be considered before the matrix grows further.

### 8. P3 — independent reviewer validation cadence is lagging development cadence

The development loop is producing validated phases faster than this review session can complete fresh isolated builds on the same machine. Review documents are therefore explicit about implementation evidence versus independent rerun evidence. For high-risk architecture migrations, the reviewer should reserve a quiet validation window rather than racing concurrent builds.

## Assessment

Phases 43–47 are accepted as spike-level progress. The undo architecture is materially better after phase 43, keyboard/input behavior is no longer obviously toy-like, and phase 47 establishes the right canonical preservation boundary for real Markdown files.

The most important conclusion is architectural: the project should stop investing in surface-owned document lifecycle polish. The next correct step is the phase-49 document architecture migration spike. Keyboard and word parity can continue later, but document ownership must move out of the view before formal product-shell work begins.
