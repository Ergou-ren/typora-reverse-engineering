# Incremental review: position-aware input and caret mapping skeleton, phase 238

Reviewed commit: `1ee286f` (phase 238).
Review date: 2026-12-05.

Evidence inspected directly:

- `platform/macos-spike/Sources/macos-spike/VerticalSlicePrototype.swift`
- `platform/macos-spike/Sources/macos-spike/App.swift` diff shape via git history

Independent local verification:

- Pulled `1ee286f` and ran `platform/macos-spike/Scripts/build-and-test.sh`.
- Result: Swift build passed, `macos-spike self-test: PASS`, and `ffi-roundtrip utf16-utf8 insert-delete-replace inverse projection-idle-expanded custom-surface-marked-text: PASS`.

## Verdict

Phase238 is a real improvement over append-only editing: there is now an explicit input intent type, a caret mapping service skeleton, typed mapping failures, and narrow canonical-position insertion/deletion. The input provenance correction from phase237 is also directionally right: the log no longer claims real event-loop integration.

However, this remains a fragile skeleton, not a trustworthy position-aware editing implementation.

## Positive points

- `VerticalSliceInputIntent` distinguishes insertion, backward/forward deletion, and unsupported input.
- `VerticalSliceCaretMapper` is a real service-shaped interface rather than an incidental helper.
- Visual UTF-16 → visual UTF-8 → canonical UTF-8 conversion is explicit.
- Typed failures cover non-scalar boundaries, hidden syntax boundaries, outside projection, and unsupported selection.
- Range selection remains fail-closed instead of fake-correct.
- External close now performs deterministic teardown rather than only recording an unordered close.
- Thin adapter status is honestly documented as not protocol-v1 lease lifecycle.

## Reservations

1. Machine logs still say `appendOnly=true` for keyDown insertion/deletion even though the path is now intended to be position-aware. This is contradictory and must be fixed.
2. `performIntentAtCaret` does not set a clear successful `lastInputIntent`; final diagnostics can therefore carry stale or ambiguous input state.
3. Caret advancement is naive: insertion advances by inserted UTF-16 length assuming identity visual projection; deletion decrements by one UTF-16 unit even for multi-unit characters. This is unsafe outside narrow ASCII examples.
4. The mapping service uses `caretUTF8Offset:nil`; caret-dependent expanded projections are therefore not represented.
5. Hidden/projection mapping failures are typed, but there is no evidence yet that the fallback behavior matches real editing semantics.
6. The implementation still does not integrate protocol-v1 lease lifecycle.

## Required corrections before relying on phase238 evidence

- Remove or correct `appendOnly=true` for position-aware keyDown paths.
- Set explicit successful input-intent diagnostics for position-aware insertion/deletion.
- Do not mutate caret position by raw ±1/UTF-16 insertion length as a correctness rule; either recompute caret from the new snapshot or mark caret-after-edit as diagnostic-only.
- Keep real event-loop proof separate in phase239.

## Reviewer conclusion

Approve phase238 only as a caret-mapping/input-intent skeleton. It is not yet reliable position-aware editing. The next step must prove real AppKit dispatch honestly or record the dispatch limitation, while avoiding further expansion of editing claims.
